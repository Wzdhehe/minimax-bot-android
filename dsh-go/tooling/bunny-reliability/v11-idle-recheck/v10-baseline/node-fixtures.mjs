// SPDX-License-Identifier: AGPL-3.0-only
// Synthetic plugin packages and marketplace pages only. No real accounts,
// credentials, user data, external services or paid models are involved.
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";

const requirePlugin = createRequire(new URL("../../bunny-plugins/package.json", import.meta.url));
const { zipSync, strToU8 } = requirePlugin("fflate");

// "items" mapping: N skills in ceil(N/50) packages (max 64 skills/pkg),
// plus N public marketplace catalogue entries in pages of 50 (max 20 pages).
export const FIXTURES = {
  0: { packages: 0, perPackage: 0 },
  10: { packages: 1, perPackage: 10 },
  100: { packages: 2, perPackage: 50 },
  1000: { packages: 20, perPackage: 50 },
};

export function packPlugin(index, count) {
  const files = {};
  const skills = [];
  for (let i = 0; i < count; i++) {
    const root = "skills/item" + i + "/";
    skills.push(root + "SKILL.md");
    files[root + "SKILL.md"] = strToU8(
      "---\nname: item" + i + "\ndescription: Synthetic skill " + i + " of package " + index +
      "\n---\nSynthetic body for item" + i + " package " + index + ". " + "lorem ipsum ".repeat(24)
    );
    files[root + "references/help.md"] = strToU8("synthetic reference " + i + " " + "x".repeat(128));
  }
  files[".minimax-plugin/plugin.json"] = strToU8(JSON.stringify({
    schemaVersion: 1, name: "sample" + index, version: "1.0.0", author: "Test",
    description: "Synthetic package " + index, icon: "icon.png", category: "Other",
    exampleQueries: [], apps: [], mcpServers: [], skills,
  }));
  files["icon.png"] = strToU8("icon");
  return Buffer.from(zipSync(files, { level: 6, mtime: new Date(2000, 0, 1) }));
}

export function catalogPage(start, count, hasMore, nextCursor) {
  return {
    plugins: Array.from({ length: count }, (_, i) => {
      const k = start + i;
      return {
        name: "cat" + k, version: "1.0.0", display_name: "Catalog " + k,
        author: "Test", description: "Synthetic catalogue entry " + k,
        capabilities: { skill_count: 1 },
      };
    }),
    has_more: hasMore,
    next_cursor: nextCursor,
  };
}

export function catalogPages(n) {
  const pages = [];
  if (n === 0) return pages;
  const per = 50;
  const total = Math.ceil(n / per);
  for (let p = 0; p < total; p++) {
    const start = p * per;
    const count = Math.min(per, n - start);
    const hasMore = p + 1 < total;
    pages.push({ cursor: p === 0 ? "" : "p" + p, page: catalogPage(start, count, hasMore, hasMore ? "p" + (p + 1) : "") });
  }
  return pages;
}

export async function prepareFixture(dbPath, n, { enable = true } = {}) {
  const spec = FIXTURES[n];
  if (!spec) throw Error("unknown fixture " + n);
  const db = new DatabaseSync(dbPath);
  const { mobilePlugins } = await import("../../bunny-plugins/mobile.generated.mjs");
  const m = await mobilePlugins(db);
  const installs = [];
  let totalZipBytes = 0;
  for (let i = 0; i < spec.packages; i++) {
    const bytes = packPlugin(i, spec.perPackage);
    totalZipBytes += bytes.length;
    const start = process.hrtime.bigint();
    const { id } = await m.request({ op: "install", kind: "local", bytes: bytes.toString("base64") });
    const installMs = Number(process.hrtime.bigint() - start) / 1e6;
    let enableMs = 0;
    if (enable) {
      const e0 = process.hrtime.bigint();
      await m.request({ op: "enable", id, enabled: true });
      enableMs = Number(process.hrtime.bigint() - e0) / 1e6;
    }
    installs.push({ id, installMs, enableMs, zipBytes: bytes.length });
  }
  const seedStart = process.hrtime.bigint();
  let seeded = 0;
  for (const { cursor, page } of catalogPages(n)) {
    await m.request({ op: "marketPage", cursor, page });
    seeded++;
  }
  const marketSeedMs = Number(process.hrtime.bigint() - seedStart) / 1e6;
  db.close();
  return { n, packages: spec.packages, skills: spec.packages * spec.perPackage, totalZipBytes, installs, marketPages: seeded, marketSeedMs };
}
