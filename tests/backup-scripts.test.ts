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
const probe = spawnSync("bash", ["-c", "test -f scripts/backup.sh && date -d '2026-01-01T00:00:00+08:00' +%s && stat -c %Y . && timeout 1 true && gzip -V"], { cwd: repo });
const usable = probe.status === 0;

const HOUR = 3600 * 1000;
const marker = "--\n-- PostgreSQL database dump complete\n--\n";
const tableSql = (n: number) => Array.from({ length: n }, (_, i) => `CREATE TABLE public.t${i} (id integer);\n`).join("");
const dumpText = (tables = 3, withMarker = true) => `-- dump\n${tableSql(tables)}${withMarker ? marker : "COPY public.t0 (id) FROM stdin;\n1\n"}`;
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
      ok) printf -- '-- dump\\nCREATE TABLE public.users (id integer);\\nCREATE TABLE public.agents (id integer);\\nCREATE TABLE drizzle.__migrations (id integer);\\n--\\n-- PostgreSQL database dump complete\\n--\\n' ;;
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
    writeFileSync(join(bin, "flock"), "#!/bin/bash\nexit 0\n");
    chmodSync(join(bin, "flock"), 0o755);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const run = (script: string, env: Record<string, string> = {}, args: string[] = []) => {
    const r = spawnSync("bash", [`scripts/${script}`, ...args], {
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
    const name = "agent-studio-daily-20261213-023001.sql.gz";
    const file = join(dir, name);
    writeFileSync(file, gzipSync(dumpText()));
    writeFileSync(`${file}.counts`, countsText());
    const at = new Date(Date.now() - (over.ageHours ?? 1) * HOUR);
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

    it.skipIf(process.platform === "win32")("ignores a hooks.env that others can write, since it is code run as this user", () => {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(join(dir, "hooks.env"), `NOTIFY_COMMAND='${NOTIFY}'\n`);
      chmodSync(join(dir, "hooks.env"), 0o666);
      expect(backup({ FAKE_DUMP: "cut" }).status).toBe(1);
      expect(notices()).toEqual([]);
      expect(read("backup.log")).toMatch(/ignoring .*hooks\.env/);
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
        expect(check().out).toMatch(/last off-host copy failed: x\.sql\.gz \(status 7\)/);
        writeFileSync(join(dir, "OFFSITE"), `ok ${new Date(Date.now() - 30 * HOUR).toISOString()} x.sql.gz\n`);
        expect(check().out).toMatch(/last good off-host copy was 30 hours ago/);
        writeFileSync(join(dir, "OFFSITE"), `ok ${new Date().toISOString()} x.sql.gz\n`);
        expect(check({ OFFSITE_COMMAND: "true" }).status).toBe(0);
      });
    });

    describe("the restore drill", () => {
      it("fails when it has failed, is more than 35 days old, or never ran", () => {
        healthy({ drillDays: 40 });
        expect(check().out).toMatch(/last good restore drill was 960 hours ago/);
        writeFileSync(join(dir, "DRILL"), `FAIL ${new Date().toISOString()} a table is missing\n`);
        expect(check().out).toMatch(/last restore drill failed: a table is missing/);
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
        const file = healthy({ ageHours: 30 });
        check({ NOTIFY_COMMAND: NOTIFY });
        const fresh = new Date();
        utimesSync(file, fresh, fresh);
        writeFileSync(join(dir, "STATUS"), `ok ${fresh.toISOString()} x
`);
        expect(check({ NOTIFY_COMMAND: "exit 1" }).status).toBe(0);
        expect(existsSync(join(dir, "NOTIFIED"))).toBe(true);
        expect(check({ NOTIFY_COMMAND: NOTIFY }).status).toBe(0);
        expect(existsSync(join(dir, "NOTIFIED"))).toBe(false);
        expect(notices().map((n) => n.split("|")[0])).toEqual(["backup-problem", "backup-recovered"]);
        check({ NOTIFY_COMMAND: NOTIFY });
        expect(notices()).toHaveLength(2);
      });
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
