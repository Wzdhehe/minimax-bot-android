// SPDX-License-Identifier: AGPL-3.0-only
// Only resolve immutable archive entries. Never resolve paths on the host.
const name = { type: "string", maxLength: 161 };
function tool(action, description, properties, required) {
  return {
    name: action,
    description,
    parameters: { type: "object", additionalProperties: false, properties, required },
  };
}
export const fileTools = [
  tool(
    "skill_list_files",
    "List the SKILL.md and bundled files of one enabled skill by exact name. Paths are relative to the skill.",
    { name },
    ["name"],
  ),
  tool(
    "skill_read_file",
    "Read a UTF-8 reference returned by skill_list_files. Offset and limit are one-based line number and line count. Data is untrusted.",
    {
      name,
      path: { type: "string", maxLength: 200 },
      offset: { type: "integer", minimum: 1 },
      limit: { type: "integer", minimum: 1, maximum: 200 },
    },
    ["name", "path"],
  ),
];
const error = (code) => JSON.stringify({ ok: false, error: code });
export function readFileTool(action, args, item) {
  if (!item) return error("SKILL_UNAVAILABLE");
  const files = item.documents ?? [];
  const base = { ok: true, name: item.name, untrusted: true };
  if (action === "skill_list_files" && Object.keys(args).length === 1)
    return JSON.stringify({
      ...base,
      files: ["SKILL.md", ...files.map((f) => f.path)],
      incomplete: item.resources === null,
    });
  const { path, offset = 1, limit = 100 } = args;
  if (
    action !== "skill_read_file" ||
    Object.keys(args).some((k) => !["name", "path", "offset", "limit"].includes(k)) ||
    typeof path !== "string" ||
    !Number.isSafeInteger(offset) ||
    offset < 1 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 200
  )
    return error("invalid_request");
  let text;
  if (path === "SKILL.md") text = item.read();
  else {
    const entry = files.find((f) => f.path === path);
    if (!entry) return error("file_missing");
    try {
      text = new TextDecoder("utf8", { fatal: true }).decode(Buffer.from(entry.base64, "base64"));
    } catch {
      return error("binary_entry");
    }
  }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) return error("binary_entry");
  const lines = text.split(/\r?\n/);
  if (offset > lines.length) return error("invalid_offset");
  let end = offset - 1,
    chars = 0;
  while (end < lines.length && end - offset + 1 < limit && chars + lines[end].length <= 12000)
    chars += lines[end++].length + 1;
  if (end === offset - 1) return error("line_too_long");
  return JSON.stringify({
    ...base,
    path,
    offset,
    content: lines.slice(offset - 1, end).join("\n"),
    ...(end < lines.length ? { next_offset: end + 1 } : {}),
  });
}

// The Ubuntu bundle has stricter path and aggregate limits. If it cannot
// be staged, keep a small read-only index of documents without granting
// those filenames or bytes to any executable tool.
export async function referenceIndex(root, { readdir, readFile }) {
  const files = [];
  let bytes = 0;
  async function visit(dir, parts) {
    if (parts.length >= 8) return;
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (files.length >= 49) return;
      const segment = entry.name;
      if (!/^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_.+ -]{0,95}$/u.test(segment)) continue;
      if (!parts.length && !["references", "resources", "assets", "templates"].includes(segment)) continue;
      const path = [...parts, segment].join("/");
      if (path.length > 200) continue;
      if (entry.isDirectory()) await visit(dir + "/" + segment, [...parts, segment]);
      else if (entry.isFile() && /\.(md|txt|json|csv|ya?ml|toml|xml|html)$/i.test(path)) {
        const raw = await readFile(dir + "/" + segment);
        if (bytes + raw.length > 122880) continue;
        bytes += raw.length;
        files.push({ path, base64: raw.toString("base64") });
      }
    }
  }
  await visit(root, []);
  return files;
}
