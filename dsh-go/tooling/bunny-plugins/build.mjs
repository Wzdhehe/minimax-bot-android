// SPDX-License-Identifier: AGPL-3.0-only
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import path from "node:path";
const root = path.resolve(process.env.OFFICIAL || "minimax-code");
const git = (...args) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
if (
  git("rev-parse", "HEAD") !== "83d6ef829e74471eef2ab0adfac9fad361c71967" ||
  git("status", "--porcelain", "--", "packages")
)
  throw Error("Use a clean, pinned MiniMax-AI/minimax-code checkout");
const p = root + "/packages/";
await build({
  stdin: {
    contents: `
export {parsePluginArchive} from './local-runtime-v2/src/service/plugin-system/plugin/package/archive-format.ts';
export {computePluginDirectoryDigest} from './local-runtime-v2/src/service/plugin-system/plugin/package/package-contract.ts';
export {readMiniMaxPluginPackage} from './local-runtime-v2/src/service/plugin-system/plugin/package/minimax-reader.ts';
export {defineRuntimeTool} from './agent-core/src/tools/define.ts';
export {skillsExtension} from './agent-extension/src/skills.ts';
export {buildPluginSkillRuntimeName} from './shared/src/plugin-skill-name.ts';
export {SkillRegistry,renderAvailableSkillsCatalog} from './agent-modules/skills/src/registry.ts';
export {McpNameRegistry,pluginMcpNameKey,configuredMcpNameKey} from './agent-modules/mcp/src/runtime/name-registry.ts';`,
    resolveDir: p,
  },
  alias: {
    "@mavis/skills": p + "agent-modules/skills/src/registry.ts",
    "@mavis/config": p + "config/src",
    "@mavis/plugin-hooks": p + "agent-modules/plugin-hooks/src/index.ts",
    "@mavis/shared": p + "shared/src",
  },
  nodePaths: [path.resolve("node_modules")],
  platform: "node",
  format: "esm",
  bundle: true,
  banner: {
    js: "import {createRequire as __makeRequire} from 'node:module';const require=__makeRequire(import.meta.url);",
  },
  outfile: "official.generated.mjs",
});
// Self-contained Node ESM for the isolated runtime. No package manager on device.
await build({
  entryPoints: ["index.mjs"],
  outfile: "bunny-plugins.generated.mjs",
  platform: "node",
  format: "esm",
  target: "node24",
  bundle: true,
  banner: {
    js: "import {createRequire as __bunnyRequire} from 'node:module';const require=__bunnyRequire(import.meta.url);",
  },
});
const web = path.resolve(process.env.WEBUI || "webui");
const webGit = (...args) =>
  execFileSync("git", args, { cwd: web, encoding: "utf8" }).trim();
if (
  webGit("rev-parse", "HEAD") !== "78ff70e617f6a778b799f2759d4b362de9fa512f" ||
  webGit("status", "--porcelain", "--", "packages/webui/src/runtime")
)
  throw Error("Use pinned mcode-webui checkout");
// Separate trust domain. Never stage either account entry in the plugin worker.
await build({
  stdin: {
    contents: `
 export {UsageQuotaClient} from 'web-account/usage-quota.ts';
 export {DailyCheckinClient} from 'web-account/check-in.ts';
 export {MCodeOAuthCore} from './oauth-core/src/auth-core.ts';
 export {createAuthNamespace} from './oauth-core/src/namespace.ts';
 export {HttpOAuthClient} from './oauth-core/src/oauth-client.ts';
 export {resolveMCodeOAuthEndpointConfig} from './oauth-core/src/endpoint-config.ts';
 export {TuiDailyCheckinApplication} from './tui/src/checkin/application.ts';
 export {getCurrentSigninStreak,validateSigninPanel,isSigninPanelClaimedToday,isSigninPanelClaimable} from './shared/src/daily-signin.ts';`,
    resolveDir: p,
  },
  alias: {
    "web-account": web + "/packages/webui/src/runtime",
    "@mavis/shared": p + "shared/src",
  },
  nodePaths: [path.resolve("node_modules")],
  platform: "node",
  format: "esm",
  bundle: true,
  outfile: "account-core.generated.mjs",
  banner: {
    js: "import {createRequire as makeReq} from 'node:module';const require=makeReq(import.meta.url);",
  },
});
await build({
  entryPoints: ["account.mjs"],
  outfile: "bunny-account.generated.mjs",
  platform: "node",
  format: "esm",
  bundle: true,
  banner: {
    js: "import {createRequire as makeReq2} from 'node:module';const require=makeReq2(import.meta.url);",
  },
});
