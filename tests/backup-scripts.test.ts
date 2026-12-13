// Runs scripts/backup.sh and scripts/backup-check.sh for real, in a temporary directory, with a stand-in for docker.
// It needs a POSIX bash with GNU coreutils (Linux, or Git Bash on Windows) and is skipped without one.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// Every run starts several processes, which is slow on Windows.
const SLOW = 60_000;

const posix = (p: string) => p.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_, d: string) => `/${d.toLowerCase()}`);
const repo = resolve(__dirname, "..");
const probe = spawnSync("bash", ["-c", 'test -f "$BACKUP_TEST_SCRIPT" && date -d "2026-01-01T00:00:00+08:00" +%s && stat -c %Y . && timeout 1 true && gzip -V'], {
  cwd: repo,
  // The Windows WSL alias can read the working directory, but does not accept the Git Bash paths and environment.
  env: { ...process.env, BACKUP_TEST_SCRIPT: posix(join(repo, "scripts", "backup.sh")) },
});
const usable = probe.status === 0;

const HOUR = 3600 * 1000;
const marker = "--\n-- PostgreSQL database dump complete\n--\n";
const tableSql = (n: number) => Array.from({ length: n }, (_, i) => `CREATE TABLE public.t${i} (id integer);\n`).join("");
const dumpText = (tables = 3, withMarker = true) => `-- dump\n${tableSql(tables)}COPY public.t0 (id) FROM stdin;\n1\n\\.\n${withMarker ? marker : ""}`;
const two = (n: number) => String(n).padStart(2, "0");
// The stamp backup.sh puts in a dump's name: local time, as `date +%Y%m%d-%H%M%S` writes it.
const nameStamp = (d: Date) => `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
const countsText = (tables = 3) => Array.from({ length: tables }, (_, i) => `public.t${i} 1 1\n`).join("");

// Stands in for `docker compose exec -T db psql|pg_dump`: three tables, and a dump that FAKE_DUMP can spoil.
const fakeDocker = `#!/bin/bash
case "$*" in
  *psql*)
    [ "\${FAKE_PSQL:-ok}" = fail ] && exit 1
    [ "\${FAKE_PSQL:-ok}" = empty ] && exit 0
    printf 'public.users 3\\npublic.agents 12\\ndrizzle.__migrations 5\\n' ;;
  *pg_dump*)
    case "\${FAKE_DUMP:-ok}" in
      ok) printf -- '-- dump\\nCREATE TABLE public.users (id integer);\\nCREATE TABLE public.agents (id integer);\\nCREATE TABLE drizzle.__migrations (id integer);\\nCOPY public.users (id) FROM stdin;\\n1\\n\\\\.\\n--\\n-- PostgreSQL database dump complete\\n--\\n' ;;
      cut) printf -- '-- dump\\nCREATE TABLE public.users (id integer);\\nCREATE TABLE public.agents (id integer);\\nCREATE TABLE drizzle.__migrations (id integer);\\nCOPY public.users (id) FROM stdin;\\n1\\n' ;;
      fewer) printf -- '-- dump\\nCREATE TABLE public.users (id integer);\\nCREATE TABLE public.agents (id integer);\\n--\\n-- PostgreSQL database dump complete\\n--\\n' ;;
      fail) printf -- '-- dump\\n'; exit 1 ;;
    esac ;;
esac
`;

describe.skipIf(!usable)("the backup scripts", { timeout: SLOW }, () => {
  let root: string;
  let dir: string;
  let bin: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "backup-test-"));
    dir = join(root, "backups");
    bin = join(root, "bin");
    mkdirSync(join(root, "studio"));
    mkdirSync(bin);
    writeFileSync(join(root, "studio", ".env"), "SECRETS_KEY=test\n");
    writeFileSync(join(bin, "docker"), fakeDocker);
    chmodSync(join(bin, "docker"), 0o755);
    // Git Bash has no flock; a stand-in that always succeeds is enough because the tests never run two backups at once.
    writeFileSync(join(bin, "flock"), '#!/bin/bash\n[ "${FAKE_FLOCK:-ok}" = busy ] && exit 1\nexit 0\n');
    chmodSync(join(bin, "flock"), 0o755);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const run = (script: string, env: Record<string, string> = {}, args: string[] = []) => {
    const isolated = 'test -x "$BACKUP_PATH_PREFIX/docker" && test -d "$STUDIO_DIR" && test -n "$BACKUP_DIR"'
      + ' || { echo "Backup test fixture is unavailable" >&2; exit 125; }; exec bash "$@"';
    const r = spawnSync("bash", ["-c", isolated, "_", `scripts/${script}`, ...args], {
      cwd: repo,
      encoding: "utf8",
      // Next's types make NODE_ENV a required key of ProcessEnv, so the type check of the production build fails without it.
      env: { NODE_ENV: "test", PATH: process.env.PATH ?? "", HOME: posix(root), BACKUP_DIR: posix(dir), STUDIO_DIR: posix(join(root, "studio")), BACKUP_PATH_PREFIX: posix(bin), ...env },
    });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const backup = (env: Record<string, string> = {}) => run("backup.sh", env);
  const check = (env: Record<string, string> = {}) => run("backup-check.sh", env);
  const read = (name: string) => readFileSync(join(dir, name), "utf8");
  const dumps = () => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".sql.gz")) : []);
  const notices = () => (existsSync(join(dir, "notices")) ? read("notices").split("\n").filter(Boolean) : []);
  // Appends what the hook was told, so a test can see who would have been reached and with what.
  const NOTIFY = 'echo "$BACKUP_EVENT|$BACKUP_MESSAGE" >> "$BACKUP_DIR/notices"';

  // A backup directory in which every check passes; each test then breaks one thing.
  const healthy = (over: { ageHours?: number; drillDays?: number } = {}) => {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const at = new Date(Date.now() - (over.ageHours ?? 1) * HOUR);
    const name = `agent-studio-daily-${nameStamp(at)}.sql.gz`;
    const file = join(dir, name);
    writeFileSync(file, gzipSync(dumpText()));
    writeFileSync(`${file}.counts`, countsText());
    utimesSync(file, at, at);
    writeFileSync(join(dir, "STATUS"), `ok ${at.toISOString()} ${name} 100B\n`);
    const drill = new Date(Date.now() - (over.drillDays ?? 5) * 24 * HOUR);
    writeFileSync(join(dir, "DRILL"), `ok ${drill.toISOString()} ${name} 3 tables, 3 rows\n`);
    return file;
  };

  describe("backup.sh", () => {
    it("takes a dump, records it and tells nobody when all goes well", () => {
      const r = backup({ NOTIFY_COMMAND: NOTIFY });
      expect(r.status, r.out).toBe(0);
      expect(dumps()).toHaveLength(1);
      expect(existsSync(join(dir, `${dumps()[0]}.counts`))).toBe(true);
      expect(read("STATUS")).toMatch(/^ok /);
      expect(read("LAST_OK")).toContain(dumps()[0]);
      expect(notices()).toEqual([]);
      expect(existsSync(join(dir, "OFFSITE"))).toBe(false);
    });

    it.each([
      ["cut", "completion marker", {}],
      ["fewer", "holds 2 tables, the database has 3", {}],
      ["fail", "command failed", {}],
      ["ok", "no tables", { FAKE_PSQL: "empty" }],
      ["ok", "command failed", { FAKE_PSQL: "fail" }],
    ])("a dump that is %s fails the run, keeps the old dump, records why and says so", (mode, reason, extra) => {
      const old = healthy({ ageHours: 30 });
      const r = backup({ FAKE_DUMP: mode, NOTIFY_COMMAND: NOTIFY, ...extra });
      expect(r.status, r.out).toBe(1);
      expect(read("STATUS")).toMatch(new RegExp(`^FAIL .*${reason}`));
      expect(dumps()).toEqual([old.split(/[\\/]/).pop()]);
      expect(readdirSync(dir).filter((f) => f.endsWith(".partial"))).toEqual([]);
      expect(notices()).toHaveLength(1);
      expect(notices()[0]).toMatch(new RegExp(`^backup-failed\\|Studio backup failed on .*${reason}`));
    });

    it("exits 1 and records the failure when the channel is broken or not set, and says nobody was told", () => {
      expect(backup({ FAKE_DUMP: "cut", NOTIFY_COMMAND: "exit 3" }).status).toBe(1);
      expect(read("backup.log")).toMatch(/NOTIFY_COMMAND failed with status 3, so nobody was told/);
      rmSync(join(dir, "backup.log"));
      expect(backup({ FAKE_DUMP: "cut" }).status).toBe(1);
      expect(read("backup.log")).toMatch(/no NOTIFY_COMMAND is set, so nobody was told/);
      expect(read("STATUS")).toMatch(/^FAIL /);
    });

    it("keeps a notification that hangs from holding the run, and logs it", () => {
      const r = backup({ FAKE_DUMP: "cut", NOTIFY_COMMAND: "sleep 5", NOTIFY_TIMEOUT: "1" });
      expect(r.status).toBe(1);
      expect(read("backup.log")).toMatch(/NOTIFY_COMMAND failed with status 124/);
    });

    it("copies a good dump with OFFSITE_COMMAND, giving it the file, and records it apart from STATUS", () => {
      mkdirSync(join(root, "offsite"));
      const r = backup({ OFFSITE_COMMAND: 'cp "$BACKUP_FILE" "$BACKUP_FILE.counts" "$BACKUP_DIR/../offsite/"', NOTIFY_COMMAND: NOTIFY });
      expect(r.status, r.out).toBe(0);
      expect(read("OFFSITE")).toMatch(/^ok .*\.sql\.gz$/m);
      expect(readdirSync(join(root, "offsite")).sort()).toEqual([dumps()[0], `${dumps()[0]}.counts`]);
      expect(notices()).toEqual([]);
    });

    it("fails the run, but not the dump, when the off-host copy fails, and says so", () => {
      const r = backup({ OFFSITE_COMMAND: "exit 7", NOTIFY_COMMAND: NOTIFY });
      expect(r.status, r.out).toBe(1);
      expect(read("STATUS")).toMatch(/^ok /);
      expect(read("OFFSITE")).toMatch(/^FAIL .*status 7/);
      expect(dumps()).toHaveLength(1);
      expect(notices()).toHaveLength(1);
      expect(notices()[0]).toMatch(/^offsite-failed\|/);
    });

    it("reads its hooks from hooks.env in the backup directory", () => {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(join(dir, "hooks.env"), `NOTIFY_COMMAND='${NOTIFY}'\n`, { mode: 0o600 });
      expect(backup({ FAKE_DUMP: "cut" }).status).toBe(1);
      expect(notices()).toHaveLength(1);
    });

    it("evaluates hooks.env once and passes its exported variables to the hook", () => {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(join(dir, "hooks.env"), [
        'echo evaluated >> "$DIR/evaluations"',
        'cd "$DIR"',
        'export COPY_LABEL="copy with spaces"',
        'OFFSITE_COMMAND=\'printf "%s\\n" "$COPY_LABEL" > "$BACKUP_DIR/label"\'',
        "",
      ].join("\n"), { mode: 0o600 });
      const r = backup();
      expect(r.status, r.out).toBe(0);
      expect(read("evaluations")).toBe("evaluated\n");
      expect(read("label")).toBe("copy with spaces\n");
      expect(read("env.latest")).toBe("SECRETS_KEY=test\n");
    });

    it.skipIf(process.platform === "win32")("ignores a hooks.env that others can write, since it is code run as this user", () => {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(join(dir, "hooks.env"), `NOTIFY_COMMAND='${NOTIFY}'\n`);
      chmodSync(join(dir, "hooks.env"), 0o666);
      expect(backup({ FAKE_DUMP: "cut" }).status).toBe(1);
      expect(notices()).toEqual([]);
      expect(read("backup.log")).toMatch(/hooks\.env is ignored/);
    });

    describe("a hooks.env that cannot be used", () => {
      // It is code, and a mistake in it must not stop the backup, its status or its check.
      const broken: [string, string, boolean][] = [
        ["has a syntax error", "NOTIFY_COMMAND='never closed\n", true],
        ["says exit", "NOTIFY_COMMAND=true\nexit 0\n", true],
        ["says exit with a failure", "exit 3\n", true],
        ["never ends", "sleep 30\n", true],
        ["reads a variable that is not set", 'NOTIFY_COMMAND="echo $NOT_SET_ANYWHERE"\n', false],
        ["ends with a command that fails", "NOTIFY_COMMAND=true\n[ -n \"${NOT_SET_ANYWHERE:-}\" ] && X=1\n", false],
      ];
      it.each(broken)("is contained when it %s: the dump is still taken, and the problem is logged when it was not used", (_name, content, unused) => {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        writeFileSync(join(dir, "hooks.env"), content, { mode: 0o600 });
        const r = backup({ HOOKS_LOAD_TIMEOUT: "1" });
        expect(r.status, r.out).toBe(0);
        expect(dumps()).toHaveLength(1);
        expect(read("STATUS")).toMatch(/^ok /);
        if (unused) expect(read("backup.log")).toMatch(/hooks\.env (has a syntax error|did not run to its end)/);
        else expect(read("backup.log")).not.toMatch(/hooks\.env/);
        const s = run("backup.sh", { HOOKS_LOAD_TIMEOUT: "1" }, ["status"]);
        expect(s.out).toMatch(/last run: ok/);
        expect(s.status).toBe(0);
      }, SLOW);
    });

    it("keeps its status honest about age to the second, and refuses a time it cannot read", () => {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const status = (text: string) => writeFileSync(join(dir, "STATUS"), text);
      status(`ok ${new Date(Date.now() - 25.5 * HOUR).toISOString()} x\n`);
      expect(run("backup.sh", {}, ["status"]).status).toBe(0);
      status(`ok ${new Date(Date.now() - 26.5 * HOUR).toISOString()} x\n`);
      const old = run("backup.sh", {}, ["status"]);
      expect(old.status).toBe(1);
      expect(old.out).toMatch(/older than 26 hours/);
      status(`ok ${new Date(Date.now() + HOUR).toISOString()} x\n`);
      const future = run("backup.sh", {}, ["status"]);
      expect(future.status).toBe(1);
      expect(future.out).toMatch(/time is in the future/);
      for (const bad of ["ok\n", "ok yesterday x\n", "ok 2026-13-45T99:00:00Z x\n", ""]) {
        status(bad);
        expect(run("backup.sh", {}, ["status"]).status, JSON.stringify(bad)).toBe(1);
      }
    });

    it("gives the hooks no lock: a copy that leaves a process behind cannot keep later backups out", () => {
      const r = backup({ OFFSITE_COMMAND: 'if { true >&9; } 2>/dev/null; then echo open > "$BACKUP_DIR/fd9"; else echo closed > "$BACKUP_DIR/fd9"; fi' });
      expect(r.status, r.out).toBe(0);
      expect(read("fd9").trim()).toBe("closed");
    });

    it("runs a hook even when hooks.log cannot be written", () => {
      mkdirSync(join(dir, "hooks.log"), { recursive: true });
      expect(backup({ FAKE_DUMP: "cut", NOTIFY_COMMAND: NOTIFY }).status).toBe(1);
      expect(notices()).toHaveLength(1);
    });

    it("kills a hook that ignores the request to stop, once its grace time is over", () => {
      const started = Date.now();
      const hook = 'trap "" TERM; for i in 1 2 3 4 5 6 7 8; do sleep 1; done; echo late > "$BACKUP_DIR/late"';
      const r = backup({ FAKE_DUMP: "cut", NOTIFY_COMMAND: hook, NOTIFY_TIMEOUT: "1", HOOK_KILL_AFTER: "1" });
      expect(r.status).toBe(1);
      expect(existsSync(join(dir, "late"))).toBe(false);
      expect(Date.now() - started).toBeLessThan(8000 + 4000);
    });

    describe("when another backup holds the lock", () => {
      it("gives up and logs it, leaving the status and the running mark of the run that holds it alone", () => {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        writeFileSync(join(dir, "STATUS"), "ok 2026-12-12T02:30:00+08:00 earlier.sql.gz 1B\n");
        writeFileSync(join(dir, "RUNNING"), "1700000000\n");
        const r = backup({ FAKE_FLOCK: "busy", NOTIFY_COMMAND: NOTIFY });
        expect(r.status).toBe(1);
        expect(read("backup.log")).toMatch(/another backup is running/);
        expect(read("STATUS")).toBe("ok 2026-12-12T02:30:00+08:00 earlier.sql.gz 1B\n");
        expect(read("RUNNING")).toBe("1700000000\n");
        expect(notices()).toEqual([]);
        expect(dumps()).toEqual([]);
      });

      it("marks itself as running while it works, and takes the mark away when it ends, also when it fails", () => {
        const seen = 'cp "$BACKUP_DIR/RUNNING" "$BACKUP_DIR/seen-running"';
        expect(backup({ OFFSITE_COMMAND: seen }).status).toBe(0);
        expect(read("seen-running")).toMatch(/^\d+$/m);
        expect(existsSync(join(dir, "RUNNING"))).toBe(false);
        expect(backup({ FAKE_DUMP: "cut" }).status).toBe(1);
        expect(existsSync(join(dir, "RUNNING"))).toBe(false);
      });
    });
  });

  describe("backup-check.sh", () => {
    it("passes a healthy directory, tells nobody, and sends the heartbeat", () => {
      healthy();
      const r = check({ NOTIFY_COMMAND: NOTIFY, HEARTBEAT_COMMAND: 'echo beat >> "$BACKUP_DIR/beats"' });
      expect(r.status, r.out).toBe(0);
      expect(notices()).toEqual([]);
      expect(read("beats")).toBe("beat\n");
    });

    it("sends no heartbeat while anything is wrong, so a service that expects one raises the alarm", () => {
      healthy({ ageHours: 40 });
      expect(check({ HEARTBEAT_COMMAND: 'echo beat >> "$BACKUP_DIR/beats"' }).status).toBe(1);
      expect(existsSync(join(dir, "beats"))).toBe(false);
    });

    it("fails when there is no dump at all, also in a directory that does not exist yet", () => {
      const r = check({ NOTIFY_COMMAND: NOTIFY });
      expect(r.status).toBe(1);
      expect(r.out).toMatch(/there is no dump/);
      expect(notices()).toHaveLength(1);
    });

    it("fails when the newest dump is too old, though everything it says about itself is fine", () => {
      healthy({ ageHours: 27 });
      const r = check({ NOTIFY_COMMAND: NOTIFY });
      expect(r.status).toBe(1);
      expect(r.out).toMatch(/is 27 hours old \(limit 26\)/);
      expect(check({ MAX_AGE_HOURS: "30" }).status).toBe(0);
    });

    describe("a dump that is damaged", () => {
      it("is not valid gzip: a truncated copy fails the check", () => {
        const file = healthy();
        truncateSync(file, Math.floor(statSync(file).size / 2));
        const r = check();
        expect(r.status).toBe(1);
        expect(r.out).toMatch(/not a valid gzip file|completion marker/);
      });

      it("has bytes flipped inside it", () => {
        const file = healthy();
        const bytes = readFileSync(file);
        bytes[Math.floor(bytes.length / 2)] ^= 0xff;
        writeFileSync(file, bytes);
        expect(check().status).toBe(1);
      });

      it("has a wrong checksum, which leaves the text intact and only gzip itself notices", () => {
        const file = healthy();
        const bytes = readFileSync(file);
        bytes[bytes.length - 8] ^= 0xff;
        writeFileSync(file, bytes);
        const r = check();
        expect(r.status).toBe(1);
        expect(r.out).toMatch(/not a valid gzip file/);
      });

      it("is cut before the completion marker", () => {
        const file = healthy();
        writeFileSync(file, gzipSync(dumpText(3, false)));
        expect(check().out).toMatch(/does not end with the completion marker/);
      });

      it("holds no tables", () => {
        const file = healthy();
        writeFileSync(file, gzipSync(`-- dump\n${marker}`));
        expect(check().out).toMatch(/holds no tables/);
      });

      it("has no row counts, or counts for another number of tables", () => {
        const file = healthy();
        rmSync(`${file}.counts`);
        expect(check().out).toMatch(/has no row counts/);
        writeFileSync(`${file}.counts`, countsText(2));
        expect(check().out).toMatch(/holds 3 tables but its row counts list 2/);
        writeFileSync(`${file}.counts`, "");
        expect(check().out).toMatch(/has no row counts/);
      });
    });

    it("fails and says why when the last run failed, even though an older dump is fine", () => {
      healthy();
      writeFileSync(join(dir, "STATUS"), `FAIL ${new Date().toISOString()} the dump does not end with the completion marker\n`);
      const r = check({ NOTIFY_COMMAND: NOTIFY });
      expect(r.status).toBe(1);
      expect(r.out).toMatch(/the last backup run failed: the dump does not end/);
      expect(notices()[0]).toMatch(/completion marker/);
    });

    it("fails when no run ever reported", () => {
      healthy();
      rmSync(join(dir, "STATUS"));
      expect(check().out).toMatch(/backup run has never reported/);
    });

    describe("the off-host copy", () => {
      it("is not asked about until one is set up", () => {
        healthy();
        expect(check().status).toBe(0);
      });

      it("fails when one is set up and has never run, has failed, or is too old", () => {
        healthy();
        expect(check({ OFFSITE_COMMAND: "true" }).out).toMatch(/off-host copy has never reported/);
        writeFileSync(join(dir, "OFFSITE"), `FAIL ${new Date().toISOString()} x.sql.gz (status 7)\n`);
        expect(check({ OFFSITE_COMMAND: "true" }).out).toMatch(/last off-host copy failed: x\.sql\.gz \(status 7\)/);
        writeFileSync(join(dir, "OFFSITE"), `ok ${new Date(Date.now() - 30 * HOUR).toISOString()} x.sql.gz\n`);
        expect(check({ OFFSITE_COMMAND: "true" }).out).toMatch(/last good off-host copy was 30 hours ago/);
        writeFileSync(join(dir, "OFFSITE"), `ok ${new Date().toISOString()} x.sql.gz\n`);
        expect(check({ OFFSITE_COMMAND: "true" }).status).toBe(0);
      });
    });

    describe("the restore drill", () => {
      it("fails when it has failed, is more than 35 days old, or never ran", () => {
        healthy({ drillDays: 40 });
        expect(check().out).toMatch(/last good restore drill was 960 hours ago/);
        writeFileSync(join(dir, "DRILL"), `FAIL ${new Date().toISOString()} a table is missing\n`);
        expect(check().out).toMatch(/last restore drill failed/);
        rmSync(join(dir, "DRILL"));
        expect(check().out).toMatch(/restore drill has never reported/);
      });
    });

    describe("telling someone", () => {
      it("does so once for the same problem, though its age keeps counting up, and again when it is a different one", () => {
        const file = healthy({ ageHours: 30 });
        expect(check({ NOTIFY_COMMAND: NOTIFY }).status).toBe(1);
        const later = new Date(Date.now() - 35 * HOUR);
        utimesSync(file, later, later);
        writeFileSync(join(dir, "STATUS"), `ok ${later.toISOString()} x\n`);
        expect(check({ NOTIFY_COMMAND: NOTIFY }).status).toBe(1);
        expect(notices()).toHaveLength(1);
        writeFileSync(file, gzipSync(dumpText(3, false)));
        utimesSync(file, later, later);
        expect(check({ NOTIFY_COMMAND: NOTIFY }).status).toBe(1);
        expect(notices()).toHaveLength(2);
      });

      it("repeats an unfixed problem after NOTIFY_REPEAT_HOURS", () => {
        healthy({ ageHours: 30 });
        check({ NOTIFY_COMMAND: NOTIFY });
        check({ NOTIFY_COMMAND: NOTIFY });
        expect(notices()).toHaveLength(1);
        check({ NOTIFY_COMMAND: NOTIFY, NOTIFY_REPEAT_HOURS: "0" });
        expect(notices()).toHaveLength(2);
      });

      it("tries again at the next run when the channel was down, and does not count that as told", () => {
        healthy({ ageHours: 30 });
        expect(check({ NOTIFY_COMMAND: "exit 1" }).status).toBe(1);
        expect(existsSync(join(dir, "NOTIFIED"))).toBe(false);
        expect(check({ NOTIFY_COMMAND: NOTIFY }).status).toBe(1);
        expect(notices()).toHaveLength(1);
        expect(read("backup.log")).toMatch(/NOTIFY_COMMAND failed with status 1/);
      });

      it("says when there is no channel, and still fails", () => {
        healthy({ ageHours: 30 });
        expect(check().status).toBe(1);
        expect(read("backup.log")).toMatch(/no NOTIFY_COMMAND is set, so nobody was told/);
      });

      it("says once that all is in order again, and not before the message gets through", () => {
        healthy({ ageHours: 30 });
        check({ NOTIFY_COMMAND: NOTIFY });
        healthy();
        expect(check({ NOTIFY_COMMAND: "exit 1" }).status).toBe(0);
        expect(existsSync(join(dir, "NOTIFIED"))).toBe(true);
        expect(check({ NOTIFY_COMMAND: NOTIFY }).status).toBe(0);
        expect(existsSync(join(dir, "NOTIFIED"))).toBe(false);
        expect(notices().map((n) => n.split("|")[0])).toEqual(["backup-problem", "backup-recovered"]);
        check({ NOTIFY_COMMAND: NOTIFY });
        expect(notices()).toHaveLength(2);
      });
    });

    it("fails for a dump older than the limit to the second, not to the hour", () => {
      healthy({ ageHours: 25.5 });
      expect(check().status).toBe(0);
      rmSync(dir, { recursive: true });
      healthy({ ageHours: 26.5 });
      const r = check();
      expect(r.status).toBe(1);
      expect(r.out).toMatch(/is 26 hours old \(limit 26\)/);
    });

    describe("a dump whose time cannot be trusted", () => {
      it("is judged by the time in its name too, so touching an old dump does not make it new", () => {
        const file = healthy({ ageHours: 80 });
        const now = new Date();
        utimesSync(file, now, now);
        writeFileSync(join(dir, "STATUS"), `ok ${now.toISOString()} x\n`);
        const r = check();
        expect(r.status).toBe(1);
        expect(r.out).toMatch(/is 80 hours old/);
      });

      it("is reported when it is dated in the future, and does not hide the real newest dump", () => {
        healthy();
        const future = new Date(Date.now() + 48 * HOUR);
        const name = `agent-studio-daily-${nameStamp(future)}.sql.gz`;
        writeFileSync(join(dir, name), "not a dump");
        utimesSync(join(dir, name), future, future);
        const r = check();
        expect(r.status).toBe(1);
        expect(r.out).toMatch(new RegExp(`${name} is dated in the future`));
        expect(r.out).not.toMatch(/not a valid gzip file/);
      });
    });

    describe("a dump with nothing in it", () => {
      it("fails when its row counts list rows but it holds no table data", () => {
        const file = healthy();
        writeFileSync(file, gzipSync(`-- dump\n${tableSql(3)}${marker}`));
        const r = check();
        expect(r.status).toBe(1);
        expect(r.out).toMatch(/lists rows in its row counts but holds no table data/);
      });

      it("fails when the dump has a COPY header followed immediately by its terminator", () => {
        const file = healthy();
        writeFileSync(file, gzipSync(dumpText().replace(";\n1\n", ";\n")));
        const r = check();
        expect(r.status).toBe(1);
        expect(r.out).toMatch(/holds no table data/);
      });

      it("passes when the database really had no rows", () => {
        const file = healthy();
        writeFileSync(file, gzipSync(`-- dump\n${tableSql(3)}${marker}`));
        writeFileSync(`${file}.counts`, "public.t0 0 0\npublic.t1 0 0\npublic.t2 0 0\n");
        expect(check().status).toBe(0);
      });
    });

    describe("hooks.env", () => {
      it.skipIf(process.platform === "win32")("is reported as a problem when it is ignored for its permissions, and the docs say to chmod it", () => {
        healthy();
        writeFileSync(join(dir, "hooks.env"), `NOTIFY_COMMAND='${NOTIFY}'\n`);
        chmodSync(join(dir, "hooks.env"), 0o664);
        const r = check();
        expect(r.status).toBe(1);
        expect(r.out).toMatch(/hooks\.env is ignored: it must belong to .* \(chmod 600\)/);
        expect(readFileSync(join(repo, "docs/backup.md"), "utf8")).toMatch(/chmod 600/);
      });

      const unusable: [string, string][] = [
        ["has a syntax error", "NOTIFY_COMMAND='never closed\n"],
        ["says exit", "exit 0\n"],
        ["never ends", "sleep 30\n"],
      ];
      it.each(unusable)("is reported as a problem, and the check goes on, when it %s", (_name, content) => {
        healthy();
        writeFileSync(join(dir, "hooks.env"), content, { mode: 0o600 });
        const r = check({ HOOKS_LOAD_TIMEOUT: "1" });
        expect(r.status).toBe(1);
        expect(r.out).toMatch(/hooks\.env (has a syntax error|did not run to its end)/);
      }, SLOW);

      it("does not stop the check when it reads a variable that is not set or ends with a failing command", () => {
        healthy();
        writeFileSync(join(dir, "hooks.env"), 'NOTIFY_COMMAND="echo $NOT_SET_ANYWHERE"\n[ -n "${NOT_SET_ANYWHERE:-}" ] && X=1\n', { mode: 0o600 });
        const r = check();
        expect(r.status, r.out).toBe(0);
        expect(r.out).not.toMatch(/hooks\.env/);
      });
    });

    it("does not pass on a result file whose time is empty or not a time", () => {
      for (const file of ["STATUS", "DRILL"]) {
        for (const bad of ["ok\n", "ok yesterday x\n", "ok 2026-13-45T99:00:00Z x\n", "ok \n"]) {
          healthy();
          writeFileSync(join(dir, file), bad);
          const r = check();
          expect(r.status, `${file} ${JSON.stringify(bad)}`).toBe(1);
          expect(r.out).toMatch(/has no valid time/);
        }
      }
    });

    it("does not ask about an off-host copy that is no longer set up, whatever an old OFFSITE file says", () => {
      healthy();
      writeFileSync(join(dir, "OFFSITE"), `FAIL ${new Date().toISOString()} x.sql.gz (status 7)\n`);
      expect(check().status).toBe(0);
    });

    it.skipIf(process.platform === "win32")("does not change the mode of a backup directory that already exists", () => {
      healthy();
      chmodSync(dir, 0o750);
      expect(check().status).toBe(0);
      expect(statSync(dir).mode & 0o777).toBe(0o750);
    });

    describe("a backup that seems to be running", () => {
      it("is fine for a while and a problem when the mark is older than MAX_RUN_HOURS, as after a run that was killed", () => {
        healthy();
        writeFileSync(join(dir, "RUNNING"), `${Math.floor(Date.now() / 1000) - 600}\n`);
        expect(check().status).toBe(0);
        writeFileSync(join(dir, "RUNNING"), `${Math.floor(Date.now() / 1000) - 7 * 3600}\n`);
        const r = check();
        expect(r.status).toBe(1);
        expect(r.out).toMatch(/has been running since/);
        writeFileSync(join(dir, "RUNNING"), "garbage\n");
        expect(check().out).toMatch(/running mark in .* is not a time/);
        writeFileSync(join(dir, "RUNNING"), `${Math.floor(Date.now() / 1000) + 3600}\n`);
        expect(check().out).toMatch(/running mark in .* is dated in the future/);
      });
    });

    describe("telling someone, again", () => {
      const told = (secondsAgo: string) => {
        healthy({ ageHours: 30 });
        check({ NOTIFY_COMMAND: NOTIFY });
        const [key] = read("NOTIFIED").trim().split(" ");
        writeFileSync(join(dir, "NOTIFIED"), `${key} ${secondsAgo}\n`);
      };
      const ago = (s: number) => String(Math.floor(Date.now() / 1000) - s);

      it("repeats after a day even when cron started a few seconds early, and not before", () => {
        told(ago(86400 - 5));
        check({ NOTIFY_COMMAND: NOTIFY });
        expect(notices()).toHaveLength(2);
        told(ago(3600));
        const before = notices().length;
        check({ NOTIFY_COMMAND: NOTIFY });
        expect(notices()).toHaveLength(before);
      });

      it("treats a damaged record of the last notice as none, and still tells", () => {
        told("not-a-time");
        const r = check({ NOTIFY_COMMAND: NOTIFY });
        expect(r.status).toBe(1);
        expect(notices()).toHaveLength(2);
      });
    });

    it("does not pass the text of a failed restore drill on to the channel, which may quote a student's data", () => {
      healthy();
      writeFileSync(join(dir, "DRILL"), `FAIL ${new Date().toISOString()} restore failed: ERROR: invalid input syntax for type integer: "secret-student-name"\n`);
      const r = check({ NOTIFY_COMMAND: NOTIFY });
      expect(r.status).toBe(1);
      expect(r.out).toMatch(/last restore drill failed/);
      expect(`${r.out}${notices().join("\n")}${read("backup.log")}`).not.toMatch(/secret-student-name/);
    });

    it("lets an off-host copy made by the real backup run pass the check afterwards", () => {
      mkdirSync(join(root, "offsite"));
      const r = backup({ OFFSITE_COMMAND: 'cp "$BACKUP_FILE" "$BACKUP_DIR/../offsite/"' });
      expect(r.status, r.out).toBe(0);
      writeFileSync(join(dir, "DRILL"), `ok ${new Date().toISOString()} x 3 tables, 3 rows\n`);
      const c = check({ OFFSITE_COMMAND: "true" });
      expect(c.status, c.out).toBe(0);
    });
  });
});
