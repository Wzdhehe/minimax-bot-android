// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from "node:crypto";
import semver from "semver";
import { parsePluginArchive } from "./official.generated.mjs";
import { check } from "./archive.mjs";

// Input is the typed PluginRegistryClient projection. Tokens and signed URLs stay native.
export function marketplace(port, installed, commit) {
  const valid = (n) =>
    typeof n === "string" &&
    n.length <= 80 &&
    /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/.test(n);
  function project(item) {
    check(valid(item.name), "INVALID_CATALOG");
    const {
      name,
      displayName,
      version,
      author,
      description,
      tags,
      capabilities,
      unavailableReason,
    } = item;
    const current = installed().find((p) => p.name === name);
    const action =
      unavailableReason || !semver.valid(version)
        ? "unavailable"
        : !current
          ? "install"
          : !current.market
            ? "local"
            : semver.gt(version, current.version)
              ? "update"
              : "installed";
    return {
      name,
      title: displayName || name,
      version,
      author,
      description,
      tags: tags || [],
      capabilities,
      unavailableReason,
      action,
    };
  }
  async function detail(name) {
    check(valid(name) && port?.getMarketplace, "NO_CATALOG");
    const { plugin } = await port.getMarketplace({
      source: 1,
      pluginName: name,
    });
    check(plugin?.summary?.name === name, "INVALID_DETAIL");
    const summary = project(plugin.summary);
    return {
      ...summary,
      skills: (plugin.skills || []).map((x) => x.name),
      servers: (plugin.mcpServers || []).map((x) => x.name),
    };
  }
  return {
    async catalog(keyword = "") {
      check(port?.listMarketplace, "NO_CATALOG");
      const entries = new Map(),
        tags = new Map(),
        seen = new Set();
      let cursor;
      do {
        check(!seen.has(cursor) && seen.size < 64, "INVALID_CURSOR");
        seen.add(cursor);
        const page = await port.listMarketplace({
          source: 1,
          limit: 50,
          keyword,
          cursor,
        });
        check(!page.cursorResetRequired, "RELOAD_REQUIRED");
        for (const t of page.tagDefinitions || [])
          tags.set(t.key, t.displayName);
        for (const entry of page.plugins) {
          entries.set(entry.name, project(entry));
          for (const t of entry.tags || [])
            if (!tags.has(t.key)) tags.set(t.key, t.displayName);
        }
        cursor = page.nextCursor;
        check(!page.hasMore || cursor, "INVALID_CURSOR");
      } while (cursor);
      return {
        plugins: [...entries.values()],
        tags: [...tags].map(([key, displayName]) => ({ key, displayName })),
      };
    },
    detail,
    async install(name, version) {
      const summary = await detail(name);
      check(
        summary.version === version &&
          ["install", "update"].includes(summary.action),
        "REVIEW_REQUIRED",
      );
      const previous = installed().find((p) => p.name === name)?.version;
      check(port.downloadAuthorized, "LOGIN_REQUIRED");
      const {
        bytes,
        package: ref,
        expiresAtMs,
      } = await port.downloadAuthorized({ name, version });
      check(
        ref?.name === name &&
          ref.version === version &&
          expiresAtMs > Date.now(),
        "STALE_DOWNLOAD",
      );
      check(bytes instanceof Uint8Array && bytes.byteLength <= 8388608);
      const copy = Buffer.from(bytes);
      check(
        createHash("sha256").update(copy).digest("hex") === ref.archiveSha256,
        "ARCHIVE_MISMATCH",
      );
      check(
        parsePluginArchive(copy).digest.contentDigest === ref.contentDigest,
        "TREE_MISMATCH",
      );
      return commit({ ...ref }, copy, previous);
    },
  };
}
