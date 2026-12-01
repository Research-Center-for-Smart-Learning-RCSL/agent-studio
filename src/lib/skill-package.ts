import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

/** Limits OpenAI documents for one skill version. */
export const maxSkillZipBytes = 50 * 1024 * 1024;
export const maxSkillFiles = 500;
export const maxSkillFileBytes = 25 * 1024 * 1024;
const maxSkillMdBytes = 1024 * 1024;
export const maxSkillDescription = 1024;

export class SkillPackageError extends Error {}

// The coverage test reads literals passed to failure(), so these messages get translations.
const failure = (message: string) => new SkillPackageError(message);

type Entry = { path: string; size: number };

function readEntries(bytes: Uint8Array) {
  const entries: Entry[] = [];
  const documents = new Map<string, Uint8Array>();
  let files: Record<string, Uint8Array>;
  try {
    // Only SKILL.md candidates are inflated: sizes come from the directory, so a bomb never expands.
    files = unzipSync(bytes, {
      filter: ({ name, originalSize }) => {
        if (!name.endsWith("/")) entries.push({ path: name, size: originalSize });
        return !name.endsWith("/") && /(^|\/)skill\.md$/i.test(name) && originalSize <= maxSkillMdBytes;
      },
    });
  } catch {
    throw failure("這不是有效的 ZIP 檔");
  }
  for (const [path, data] of Object.entries(files)) documents.set(path, data);
  return { entries, documents };
}

/** The top-level keys of a SKILL.md front matter block, enough to read name and description. */
export function parseFrontmatter(text: string): Record<string, string> | null {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return null;
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (end < 0) return null;
  const fields: Record<string, string> = {};
  let key: string | null = null;
  let block = "";
  let parts: string[] = [];
  const flush = () => {
    if (key === null) return;
    let value = parts.join(block === "|" ? "\n" : " ").trim();
    if (!block) {
      if (/^"(?:[^"\\]|\\.)*"/.test(value)) value = value.slice(1, value.lastIndexOf('"')).replace(/\\(["\\])/g, "$1");
      else if (/^'(?:[^']|'')*'/.test(value)) value = value.slice(1, value.lastIndexOf("'")).replace(/''/g, "'");
      else value = value.replace(/\s+#.*$/, "");
    }
    fields[key] = value;
  };
  for (const line of lines.slice(1, end)) {
    const field = /^([A-Za-z][\w-]*):[ \t]*(.*)$/.exec(line);
    if (field) {
      flush();
      key = field[1];
      const value = field[2].trim();
      block = /^[>|][+-]?$/.test(value) ? value[0] : "";
      parts = block || !value ? [] : [value];
    } else if (key !== null && /^[ \t]/.test(line)) {
      parts.push(line.trim());
    } else if (key !== null && !line.trim() && block === "|") {
      parts.push("");
    }
  }
  flush();
  return fields;
}

export type SkillSummary = { folder: string; name: string; description: string; files: number };

/**
 * Checks an upload against the rules OpenAI and the Agent Skills format document, so a mistake is explained
 * before anything is sent. The original bytes are forwarded, never a repacked archive.
 */
export function inspectSkillZip(bytes: Uint8Array): SkillSummary {
  if (bytes.length === 0) throw failure("ZIP 檔是空的");
  if (bytes.length > maxSkillZipBytes) throw failure("ZIP 檔不可超過 50 MB");
  const { entries, documents } = readEntries(bytes);
  if (entries.length === 0) throw failure("ZIP 檔裡沒有任何檔案");
  if (entries.length > maxSkillFiles) throw failure("一個 skill 最多 500 個檔案");
  for (const { path, size } of entries) {
    if (path.includes("\\") || path.startsWith("/") || /^[A-Za-z]:/.test(path) || path.split("/").includes("..")) {
      throw failure("ZIP 檔含有不安全的檔案路徑");
    }
    if (size > maxSkillFileBytes) throw failure("單一檔案不可超過 25 MB");
  }
  const junk = entries.find(({ path }) => path.startsWith("__MACOSX/") || /(^|\/)\.DS_Store$/.test(path));
  if (junk) throw failure("ZIP 檔含有 __MACOSX 或 .DS_Store 這類系統檔，請重新壓縮（macOS 可在終端機用 zip -r -X）");
  if (entries.some(({ path }) => !path.includes("/"))) throw failure("所有檔案都必須放在同一個資料夾裡，ZIP 的最上層只能有這一個資料夾");
  const folders = new Set(entries.map(({ path }) => path.split("/")[0]));
  if (folders.size !== 1) throw failure("所有檔案都必須放在同一個資料夾裡，ZIP 的最上層只能有這一個資料夾");
  const folder = [...folders][0];

  const candidates = entries.filter(({ path }) => /(^|\/)skill\.md$/i.test(path));
  if (candidates.length === 0) throw failure("找不到 SKILL.md，請把它放在資料夾的最上層");
  if (candidates.length > 1) throw failure("一個 skill 只能有一個 SKILL.md");
  const skillPath = candidates[0].path;
  if (skillPath.split("/").length !== 2) throw failure("SKILL.md 必須直接放在資料夾的最上層");
  const raw = documents.get(skillPath);
  if (!raw) throw failure("SKILL.md 不可超過 1 MB");

  const fields = parseFrontmatter(strFromU8(raw));
  if (!fields) throw failure("SKILL.md 開頭需要以 --- 包住的 YAML 欄位，並包含 name 與 description");
  const { name = "", description = "" } = fields;
  if (!name || name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
    throw failure("name 需為 1 至 64 個小寫英文字母、數字或連字號，且不可以連字號開頭、結尾或連續出現");
  }
  if (name !== folder) throw failure("name 必須與資料夾名稱相同");
  if (!description) throw failure("缺少 description");
  if (description.length > maxSkillDescription) throw failure("description 不可超過 1024 個字元");
  return { folder, name, description, files: entries.length };
}

export type SkillBundle = { files: Entry[]; skillMd: string | null; truncated: boolean };

/** What a downloaded skill holds, for the viewer. It reads leniently: the archive is already in OpenAI. */
export function readSkillBundle(bytes: Uint8Array): SkillBundle {
  const { entries, documents } = readEntries(bytes);
  const shallowest = [...documents.keys()].sort((a, b) => a.split("/").length - b.split("/").length)[0];
  const tooLarge = entries.some(({ path, size }) => /(^|\/)skill\.md$/i.test(path) && size > maxSkillMdBytes);
  return {
    files: entries.sort((a, b) => a.path.localeCompare(b.path)),
    skillMd: shallowest ? strFromU8(documents.get(shallowest)!) : null,
    truncated: !shallowest && tooLarge,
  };
}

const exampleName = "example-skill";

const exampleFiles: Record<string, string> = {
  "SKILL.md": `---
name: ${exampleName}
description: Counts the words in a text file and summarizes it. Use when the user asks how long a document is or wants a quick summary.
---

# Example skill

When the user attaches a text file and asks for its length or a summary:

1. Run \`python scripts/count_words.py <path>\` to count the words.
2. Read \`references/style.md\` and write the summary in that style.
3. Report the word count first, then the summary.

Keep this file short. Put long reference material in \`references/\` and scripts in \`scripts/\`; the model reads them only when needed.
`,
  "scripts/count_words.py": `import sys

path = sys.argv[1]
with open(path, encoding="utf-8") as handle:
    print(len(handle.read().split()))
`,
  "references/style.md": `# Summary style

- Two or three sentences.
- Plain language, no bullet points.
- Mention the main topic first.
`,
};

/** A minimal valid package people can unpack, edit and upload again. */
export function exampleSkillZip(): Uint8Array {
  const files = Object.fromEntries(Object.entries(exampleFiles).map(([path, text]) => [`${exampleName}/${path}`, strToU8(text)]));
  return zipSync(files, { mtime: new Date(Date.UTC(2026, 0, 1)) });
}

export const exampleSkillFilename = `${exampleName}.zip`;
