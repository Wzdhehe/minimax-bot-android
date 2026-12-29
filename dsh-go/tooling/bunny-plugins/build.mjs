// SPDX-License-Identifier: AGPL-3.0-only
import * as io from "node:fs";
import {createHash} from "node:crypto";
import Ajv from "ajv/dist/2020.js";
import standalone from "ajv/dist/standalone/index.js";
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
// Precompile only the signed-off upstream schema. No runtime codegen from plugin files.
const schema=JSON.parse(git("show","HEAD:schemas/plugins/marketplace-v1.schema.json"));
const validator=new Ajv({code:{esm:true,source:true}});
validator.addSchema(schema);
const marketValidator=standalone(validator,{validateMarketplace:schema.$id});
const readerBuild = await build({
  metafile: true,
  stdin: {
    contents: `
${marketValidator}
export {parsePluginArchive} from './local-runtime-v2/src/service/plugin-system/plugin/package/archive-format.ts';
export {computePluginDirectoryDigest} from './local-runtime-v2/src/service/plugin-system/plugin/package/package-contract.ts';
export {readMiniMaxPluginPackage} from './local-runtime-v2/src/service/plugin-system/plugin/package/minimax-reader.ts';
export {readAgentPluginPackage} from "./local-runtime-v2/src/service/plugin-system/plugin/package/agent-plugin-reader.ts";
export {defineRuntimeTool} from './agent-core/src/tools/define.ts';
export {skillsExtension} from './agent-extension/src/skills.ts';
export {buildPluginSkillRuntimeName} from './shared/src/plugin-skill-name.ts';
export {createLocalMavisCronAdapter,parseOnceRunAtMs} from './agent-tools/src/desktop/local-mavis-cron-adapter.ts';
export {ManagedSkillReceipts} from './shared/src/local-runtime-managed-skills.ts';
export {SkillRegistry,renderAvailableSkillsCatalog} from './agent-modules/skills/src/registry.ts';
export {McpNameRegistry,pluginMcpNameKey,configuredMcpNameKey} from './agent-modules/mcp/src/runtime/name-registry.ts';`,
    resolveDir: p,
  },
  alias: {
    "@mavis/protocol": p + "protocol/src/runtime.ts",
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

// Main credentials and the desktop account entry must never enter the mobile bundle.
const builtIn = (await import("node:fs")).readFileSync(
  p + "local-runtime/assets/skills/code-review/SKILL.md",
  "utf8",
);
const mobileBuild = await build({
  metafile: true,
  entryPoints: ["mobile.mjs"],
  outfile: "mobile.generated.mjs",
  platform: "node",
  bundle: true,
  format: "esm",
  target: "node24",
  legalComments: "eof",
  define: {
    BUNNY_READER: JSON.stringify(createHash("sha256").update(git("rev-parse","HEAD"))
      .update(["archive.mjs","mobile.mjs","skill-snapshot.mjs","projection.mjs","skill-files.mjs","package-lock.json"]
        .map(file=>io.readFileSync(file,"utf8")).join("\0")).digest("hex")),
    BUNNY_CODE_REVIEW: JSON.stringify(builtIn) },
  banner: {
    js: "import{createRequire as makeMobileRequire}from'node:module';const require=makeMobileRequire(import.meta.url);",
  },
  plugins: [
    {
      name: "plugin-scratch",
      setup(b) {
        b.onResolve({ filter: /^node:fs(\/promises)?$/ }, ({ importer }) =>
          /[/\\](archive|official\.generated)\.mjs$/.test(importer)
            ? { path: path.resolve("mobile-fs.mjs") }
            : undefined,
        );
      },
    },
  ],
});

// Collect licenses of the tools actually linked into mobile, independently of OAuth.
const notices = [io.readFileSync("LICENSE-MiniMax", "utf8")];
const roots = new Set();
for (const graph of [readerBuild, mobileBuild]) {
  for (const input of Object.keys(graph.metafile.inputs)) {
    const match = input.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
    if (match) roots.add(match[1]);
  }
}
for (const dir of [...roots].sort()) {
  const pkg = JSON.parse(
    io.readFileSync(path.join(dir, "package.json"), "utf8"),
  );
  notices.push(pkg.name + "@" + pkg.version + " " + pkg.license);
  for (const name of io
    .readdirSync(dir)
    .filter((name) => /^(licen[cs]e|notice)(\.(txt|md))?$/i.test(name))) {
    notices.push(io.readFileSync(path.join(dir, name), "utf8"));
  }
}
io.writeFileSync("mobile-notices.generated.txt", notices.join("\n"));
