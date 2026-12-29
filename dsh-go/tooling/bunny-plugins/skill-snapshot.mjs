// SPDX-License-Identifier: AGPL-3.0-only
import { deflateRawSync, inflateRawSync } from 'node:zlib';

// Keep validated metadata hot. Don't retain the registry, extracted tree or
// expanded base64 documents in an idle plugin. One turn may unpack one entry.
function pack(value) {
  const raw = Buffer.from(JSON.stringify(value));
  if (raw.length > 4 * 1024 * 1024) throw Error("LIMIT");
  return deflateRawSync(raw, {level: 1});
}

export function compactSkill(skill) {
  const {name, description, scripts, resources} = skill;
  const bytes = pack({body:skill.read(), scripts:[...scripts], resources,
    fallback:resources == null ? skill.documents : undefined});
  return hydrate({name,description,bytes,runnable:resources!=null},[...scripts.keys()]);
}

const snapshots=new WeakMap();
export const packedSkill=skill=>snapshots.get(skill);
export const restoreSkill=entry=>hydrate({...entry,bytes:Buffer.from(entry.bytes,"base64")},[]);

function hydrate(entry,files) {
  const {name,description,runnable,bytes}=entry;
  const unpack=()=>JSON.parse(inflateRawSync(bytes,{maxOutputLength:4*1024*1024}).toString());
  const skill={name,description,files,runnable,
    read: () => unpack().body,
    expand() {
      const data = unpack();
      return {name, read:()=>data.body, scripts:new Map(data.scripts),
        resources:data.resources, documents:data.resources ?? data.fallback};
    }};
  snapshots.set(skill,entry);
  return skill;
}

export function capabilities(pkg) {
  return [
    ...pkg.skills.map(s=>s.name),
    ...pkg.skills.flatMap(s=>(s.files??[]).map(f=>s.name+'/'+f)),
    ...(pkg.info.hostRequirements??[]),
    ...(pkg.servers??[]).flatMap(s=>Object.hasOwn(JSON.parse(s.configJson),"tools")
      ? s.declaredTools.map(t=>"MCP "+s.name+"."+t.name) : ["MCP "+s.name+".*"]),
    ...(pkg.info.servers??[]).map(n=>'MCP '+n), ...(pkg.info.unsupported??[]),
  ];
}

export function updatePlan(previous, next) {
  const before = new Set(capabilities(previous));
  const after = new Set(capabilities(next));
  return {
    previous: previous.info.version, version: next.info.version,
    added: [...after].filter(n=>!before.has(n)),
    removed: [...before].filter(n=>!after.has(n)),
    dependencies: [
      ...(next.skills.some(s=>s.runnable && s.files.length) ? ['Ubuntu'] : []),
      ...next.info.servers.map(name=>'MCP '+name),
    ],
    unsupported:[...next.info.unsupported,...next.info.hostRequirements],
  };
}
