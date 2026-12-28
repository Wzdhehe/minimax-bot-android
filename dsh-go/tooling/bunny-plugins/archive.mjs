// SPDX-License-Identifier: AGPL-3.0-only
import { mkdtemp, mkdir, writeFile, rm, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import {referenceIndex} from './skill-files.mjs';
import {skillResources} from "./ubuntu-resources.mjs";
import { fromBufferPromise } from "yauzl";
import {
  validateMarketplace,
  readMiniMaxPluginPackage,
  readAgentPluginPackage,
  SkillRegistry,
  buildPluginSkillRuntimeName,
} from "./official.generated.mjs";

export function check(condition, code = "INVALID_PACKAGE") {
  if (!condition) throw Error(code);
}

// Never give package files executable modes or load JS from the extraction tree.
async function extract(data, dir, files, skillsOnly=false, select) {
  check(Buffer.isBuffer(data) && data.length <= 8 * 1024 * 1024);
  const zip = await fromBufferPromise(data, {
    lazyEntries: true,
    strictFileNames: true,
  });
  const seen = new Set();
  let size = 0;
  try {
    check(zip.entryCount <= 512);
    for await (const e of zip.eachEntry()) {
      const folder = e.fileName.endsWith("/");
      const name = e.fileName.replace(/\/$/, "");
      const key = name.normalize("NFC").toLowerCase();
      const mode = (e.externalFileAttributes >>> 16) & 0xf000;
      // Standalone imports never materialize a tree. Keep unrelated names
      // for root/duplicate checks but never open an unrelated link or file.
      const skip=skillsOnly && !folder && !name.endsWith("/SKILL.md");
      check(
        !seen.has(key) &&
          name.length <= 512 &&
          !/[\x00-\x1f:\\]/.test(name) &&
          name.split("/").every((x) => x && x !== "." && x !== "..") &&
          (!mode || mode === (folder ? 0x4000 : 0x8000) || (skip && mode===0xa000)) &&
          !e.isEncrypted(),
      );
      seen.add(key);
      if (folder) continue;
      check(
        e.uncompressedSize <= 4 * 1024 * 1024 &&
          (size += e.uncompressedSize) <= 16 * 1024 * 1024,
      );
      // Directory discovery needs names, not skill bodies. Selection still
      // validates the exact bytes (including CRC) before parsing or importing.
      if(skip || (select && !select(name))){files.set(name,null);continue;}
      const chunks = [];
      let length = 0;
      for await (const part of await zip.openReadStreamPromise(e)) {
        check((length += part.length) <= e.uncompressedSize);
        chunks.push(part);
      }
      const bytes = Buffer.concat(chunks);
      check(length === e.uncompressedSize && crc32(bytes) === e.crc32);
      if (files) { files.set(name, bytes); continue; }
      const file = path.join(dir, name);
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(file, bytes, { flag: "wx", mode: 0o600 });
    }
  } finally {
    zip.close();
  }
  if (files) return;
  const entries = await readdir(dir, { withFileTypes: true });
  return entries.length === 1 &&
    entries[0].isDirectory() &&
    entries[0].name !== ".minimax-plugin"
    ? path.join(dir, entries[0].name)
    : dir;
}

import { computePluginDirectoryDigest } from "./official.generated.mjs";
import { crc32 } from "node:zlib";
export async function parsePackage(data, store, digest) {
  const dir = await mkdtemp(path.join(store, ".read-"));
  try {
    const root = await extract(data, dir);
    if (digest)
      check(
        (await computePluginDirectoryDigest(root)).contentDigest === digest,
        "TREE_MISMATCH",
      );
    const names = await readdir(root);
    const agent = !digest && !names.includes(".minimax-plugin") && names.includes("plugin.json");
    const pkg = agent ? await readAgentPluginPackage(root, {dataDir: dir}) : await readMiniMaxPluginPackage(root, {
      source: "LOCAL_MINIMAX",
    });
    const registry = new SkillRegistry([
      {
        id: pkg.name,
        kind: "user",
        rootPath: path.join(root, "skills"),
        external: true,
      },
    ]);
    const entries = pkg.skills.length ? (await registry.refresh()).entries : [];
    // Keep only bounded literal script sources. No imports or host execution.
    const skills = await Promise.all(pkg.skills.map(async (skill) => {
      const entry = entries.find((e) => e.skillDir === skill.skillRoot);
      check(entry && skill.content.length <= 131072, "INVALID_SKILL");
      const name = buildPluginSkillRuntimeName(pkg.name, skill.name);
      const scripts = new Map();
      const dir = path.join(skill.skillRoot, "scripts");
      let files = [];
      try {
        files = await readdir(dir, { withFileTypes: true });
      } catch (e) {
        if (!["ENOTDIR", "ENOENT"].includes(e.code)) throw e;
      }
      for (const f of files.sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
        if (scripts.size === 16) break;
        if (!f.isFile() || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,90}\.(py|sh)$/.test(f.name)) continue;
        const raw = await readFile(path.join(dir, f.name));
        if (!raw.length || raw.length > 65536 || raw.includes(0)) continue;
        let text;
        try { text = new TextDecoder("utf8", {fatal:true}).decode(raw); }
        catch { continue; }
        scripts.set(f.name, text);
      }
      const resources=await skillResources(skill.skillRoot,{readdir,readFile});
      return {
        scripts,
        resources,
        documents:resources??await referenceIndex(skill.skillRoot,{readdir,readFile}),
        name,
        read: () => registry.readByLocationUri(entry.locationUri),
        firstDescriptionLine: skill.description
          .split("\n")[0]
          .replace(/[<>]/g, " "),
        description: skill.description.replace(/[<>\r\n]/g, " ").slice(0, 512),
        locationUri:
          "skill://" +
          encodeURIComponent(pkg.name) +
          "/" +
          encodeURIComponent(skill.name),
        sourceExternal: true,
      };
    }));
    const rejected = new Set();
    const servers = pkg.mcpServers.filter(s => {
      const t = s.resolvedServer.transport;
      let reason;
      if (t.type === "stdio") reason = "stdio";
      else if (!["http","streamable-http","sse"].includes(t.type)) reason = "MCP_TRANSPORT";
      else if (Object.keys(t.headers ?? {}).length) reason = "MCP_HEADERS";
      else if (!/^[a-zA-Z0-9_.-]{1,128}$/.test(pkg.name+"."+s.name) ||
          s.declaredTools.some(tool=>!/^[a-zA-Z0-9_.-]{1,128}$/.test(tool.name))) reason = "MCP_NAME";
      else {
        try {
          const url = new URL(t.url);
          // Match the static portion of Android PublicWeb.host. DNS and
          // actual account/service consent remain native checks.
          if (url.protocol !== "https:" || url.port || url.username || url.password || url.search || url.hash ||
              !/^[a-z0-9.-]+[.][a-z]{2,63}$/.test(url.hostname) ||
              /[.](local|internal|localhost|home[.]arpa|onion)$/.test(url.hostname)) reason = "MCP_ENDPOINT";
        } catch { reason = "MCP_ENDPOINT"; }
      }
      if (reason) rejected.add(reason);
      return !reason;
    });
    const unsupported = [
      "agents",
      "hooks",
      "apps",
      "hostBindings",
      "miniapp",
    ].filter((k) => (Array.isArray(pkg[k]) ? pkg[k].length : pkg[k]));
    unsupported.push(...rejected);
    return {
      skills,
      servers,
      hooks: (pkg.hooks??[]).map(h=>({event:h.event,order:h.declarationOrder})),
      info: {
        name: pkg.name,
        title: pkg.displayName || pkg.name,
        version: pkg.version ?? (agent ? "0.0.0" : undefined),
        description: (pkg.description ?? "").slice(0, 512),
        skills: skills.map((s) => s.name),
        servers: servers.map((s) => s.name),
        unsupported,
        // The official reader checks schema, positive capability versions
        // and required Skill references. This is metadata, never a binding.
        hostRequirements: (pkg.hostBindings ?? []).map(b =>
          b.logicalToolName + " → " + b.hostCapability.id + " v" + b.hostCapability.version +
          " (" + b.requiredSkills.join(", ") + ")"),
        diagnostics: (pkg.diagnostics || []).map((d) => d.code),
      },
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Use the same ZIP limits, CRC and file-type checks before listing or selecting a subtree.
import { zipSync } from "fflate";
export async function repository(data, kind, subdir, selected) {
  check(kind === "local" || kind === "user");
  const files = new Map();
  const relative=[subdir,selected].filter(x=>x && x!==".").join("/");
  await extract(data, null, files, kind==="user",name=>{
    const path=name.slice(name.indexOf("/")+1);
    if(kind==="user")return selected!==undefined && path===(relative?relative+"/":"")+"SKILL.md";
    if(selected!==undefined)return true;
    return path.endsWith(".minimax-plugin/marketplace.json") || path.endsWith(".minimax-plugin/plugin.json");
  });
  const wrapper = files.keys().next().value?.split("/")[0];
  check(wrapper && [...files.keys()].every(k => k.startsWith(wrapper + "/")));
  const base = wrapper + "/" + (subdir ? subdir + "/" : "");
  const paths = new Map();
  const catalog=kind==="local" && files.get(base+".minimax-plugin/marketplace.json");
  if(catalog){
    const read=(bytes)=>{
      check(bytes && bytes.length<=262144,"INVALID_CATALOG");
      return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
    };
    const index=read(catalog);
    check(validateMarketplace(index),"INVALID_CATALOG");
    for(const entry of index.plugins){
      const key=base+entry.path+"/.minimax-plugin/plugin.json";
      check(!paths.has(entry.path) && entry.path==="plugins/"+entry.name &&
        read(files.get(key)).name===entry.name,"INVALID_CATALOG");
      paths.set(entry.path,key);
    }
    check(paths.size,"NO_MATCH");
    // A third-party catalog can describe targets, never force installation.
    if(selected===undefined)return {items:[...paths.keys()],targets:Object.fromEntries(
      index.plugins.map(p=>[p.path,p.deliveryTargets]))};
  } else for (const key of files.keys()) {
    if (!key.startsWith(base)) continue;
    const rel = key.slice(base.length);
    const suffix = kind === "user" ? "SKILL.md" :
      rel.endsWith(".minimax-plugin/plugin.json") ? ".minimax-plugin/plugin.json" : "plugin.json";
    if (rel !== suffix && !rel.endsWith("/" + suffix)) continue;
    const dir = rel.slice(0,-suffix.length).replace(/\/$/,"");
    if (dir.split("/").some(x=>x.startsWith("."))) continue;
    paths.set(dir || ".", key);
  }
  check(paths.size, "NO_MATCH");
  if (selected === undefined) return { items: [...paths.keys()].sort() };
  check(paths.has(selected));
  if (kind === "user") return files.get(paths.get(selected));
  const prefix = base + (selected === "." ? "" : selected + "/");
  const tree = Object.create(null);
  for (const [key, bytes] of files) {
    if (!key.startsWith(prefix)) continue;
    const name = key.slice(prefix.length);
    check(!name.split("/").some(x=>["__proto__","constructor","prototype"].includes(x)));
    tree[name] = bytes;
  }
  const bytes = Buffer.from(zipSync(tree,{level:1,mtime:new Date(2000,0,1)}));
  check(bytes.length <= 8388608,"LIMIT");
  return bytes;
}
