// SPDX-License-Identifier: AGPL-3.0-only
// Mobile adapter to MiniMax-AI/minimax-code@787f87af packages/agent-tools/src/core-tools/defs.ts.
// Paths are names in a SQLite library or a grant in the current turn. No host FS.
import { RE2JS } from '../mobile-runtime-bundle/node_modules/re2js/build/index.js';
import { cleanName, cleanFolder } from './bunny-files.mjs';

const str = {type:'string'}, num = {type:'integer'}, flag = {type:'boolean'};
const paging = {offset:num, limit:num};
const root = '/deliverables/';
const searchFields = {pattern:str, path:str, ...paging};
function tool(name, description, properties, required, risk = 'none') {
  return {name, description, parameters:{type:'object',properties,required}, category:'files',
    roles:['assistant','worker','task'],risk,requires:{assistant:['model','not-greeting'],
      worker:['model','worker-model'],task:['model','worker-model']},
    resultFormat:'JSON: ok, path/text or results, truncated and next_offset for paging, or error',
    errors:['invalid_request','invalid_path','permission_denied','file_missing','version_conflict',
      'invalid_pattern','unsupported_media','text_not_unique','text_not_found','invalid_content','search_limit']};
}
export const fileTools = [
  tool('read','Read text at a relative path or /deliverables/path, or a current /attachments/id/name (read only). Lines start at 1. Up to 2000 lines, 24 KiB. Use read_attachment for large files or ZIP entries.',
    {path:str,...paging},['path']),
  tool('write','Write complete text literally to a relative path or /deliverables/path. Creates parents. Read before overwriting; use edit for partial changes. Only write when requested.',
    {path:str,content:str},['path','content'],'write'),
  tool('edit','Replace exact nonempty text in a delivered file. Use file_path from read or glob. Must be unique unless replace_all is true.',
    {file_path:str,old_string:str,new_string:str,replace_all:flag},['file_path','old_string','new_string'],'sensitive'),
  tool('grep','Search authorized text by RE2 pattern (or literal=true). Default root /deliverables; use /attachments for current attachments. Offset skips results. Limit defaults to 100. Context is lines around a matching line.',
    {...searchFields,glob:str,ignoreCase:flag,literal:flag,context:num,
      output_mode:{type:'string',enum:['files_with_matches','content','count']}},['pattern']),
  tool('glob','Find files by *, **/ and ? relative to /deliverables or a specified directory. Use path=/attachments for current attachments. Offset starts at 0, default limit 200. Returns reusable virtual paths.',
    {...searchFields,include_ignored:flag,sort:{type:'string',enum:['none','modified']}},['pattern']),
];
const schemas = new Map(fileTools.map(t => [t.name,t.parameters]));
export const isFileTool = name => schemas.has(name);
const check = (ok,code='invalid_request') => { if (!ok) throw Error(code); };
const bytes = value => Buffer.byteLength(JSON.stringify(value));
const hidden = /^(?:\.env(?:\..*)?|\.ssh|\.aws|\.gnupg|\.git|\.npmrc|\.netrc|id_(?:rsa|ed25519|ecdsa)|.*\.(?:pem|key|p12|pfx|jks|keystore))$/i;
const ignored = /^(?:node_modules|build|dist|target|__pycache__|\.cache|\.gradle|\.venv)$/;
const media = /\.(?:zip|pdf|jpe?g|png|gif|webp|mp[34]|mov|avi|mkv|gz|tar|bin|so|apk)$/i;
function validPath(path) {
  return typeof path === 'string' && path.length <= 740 && !/[\\:\x00-\x1f\u202a-\u202e\u2066-\u2069]/u.test(path) &&
    path.split('/').every(p => p && p !== '.' && p !== '..' && p.trim() === p && !hidden.test(p));
}
function location(value, directory = false) {
  check(typeof value === 'string','invalid_path');
  if (directory && ['.','/deliverables','/deliverables/'].includes(value)) return {path:'',prefix:root};
  const prefix = value === '/attachments' || value.startsWith('/attachments/') ? '/attachments/' : root;
  let path = value.startsWith(prefix) ? value.slice(prefix.length) : value.replace(/^\.\//,'');
  if (directory && value === '/attachments') path = '';
  if (directory && path.endsWith('/')) path = path.slice(0,-1);
  check((directory && ['/attachments','/attachments/'].includes(value)) || validPath(path),'invalid_path');
  return {prefix,path};
}
function validate(name,p) {
  const schema = schemas.get(name);
  check(schema && schema.required.every(k => Object.hasOwn(p,k)));
  for (const [key,value] of Object.entries(p)) {
    const field = schema.properties[key];
    check(Object.hasOwn(schema.properties,key) &&
      (field.type === 'integer' ? Number.isSafeInteger(value) : typeof value === field.type) &&
      (!field.enum || field.enum.includes(value)));
  }
}
function target(store,path) {
  const loc = location(path);
  check(loc.prefix === root,'permission_denied');
  const parts = loc.path.split('/');
  const name = cleanName(parts.pop()), folder = cleanFolder(parts.join('/'));
  return store.targetState({name,folder});
}
export function mutationTarget(store,name,p) {
  validate(name,p);
  const t = target(store,name === 'write' ? p.path : p.file_path);
  check(!media.test(t.name),'unsupported_media');
  check(t.target.length <= 420,'invalid_path');
  if (name === 'edit') {
    check(t.exists,'file_missing');
    check(p.old_string && p.old_string !== p.new_string && !p.new_string.includes('\0'),'invalid_content');
  } else check(p.content && !p.content.includes('\0'),'invalid_content');
  return t;
}
function mutate({store,taskSource},name,p,version,created) {
  const t = mutationTarget(store,name,p);
  check(version === t.version,'version_conflict');
  const row = name === 'write'
    ? store.deliver({folder:t.folder,name:t.name,content:p.content,baseVersion:version,source:taskSource})
    : store.editFile({id:t.id,version,oldText:p.old_string,newText:p.new_string,replaceAll:p.replace_all,source:taskSource});
  if (!created.includes(row.id)) created.push(row.id);
  return {ok:true,path:root + row.path,id:row.id,name:row.name,folder:row.folder,version:row.version,
    size:row.size,bytes_written:row.size,created:row.created === true,overwritten:t.exists};
}
function attachments(files) {
  return (files.attachments?.items ?? []).map(item => ({item,path:item.id + '/' + item.name,
    size:item.size,updated:0})).filter(row => validPath(row.path) && !row.item.name.includes('/'));
}
async function readText(files,row) {
  if (!row.item) return files.store.read(row.id).text;
  const {item} = row;
  check(Number.isSafeInteger(item.size) && item.size >= 0 && item.size <= 1024*1024,'use_read_attachment');
  if (item.kind !== 'reference') {
    const data = files.attachments.store.read(item.id).data;
    check(data.length <= 1024*1024,'use_read_attachment');
    try { return new TextDecoder('utf8',{fatal:true}).decode(data); }
    catch { throw Error('unsupported_media'); }
  }
  const reader = files.attachments.reader;
  check(reader,'local_file_unavailable');
  let offset = 0, text = '';
  while (offset < item.size) {
    const page = await reader.readText(item.id,{offset,limit:32000});
    check(!page.binary,'unsupported_media');
    check(page.nextOffset > offset && page.nextOffset <= item.size,'source_changed');
    text += page.text;
    offset = page.nextOffset;
    if (!page.truncated) break;
  }
  check(offset === item.size,'source_changed');
  return text;
}
function clip(value,limit) {
  return value.slice(0,limit).replace(/[\uD800-\uDBFF]$/,'');
}
function linesOf(text) {
  check(!text.includes('\0'),'unsupported_media');
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}
async function read(files,p) {
  const {path,prefix} = location(p.path);
  const {offset=1,limit=2000} = p;
  check(offset >= 1 && limit > 0);
  const row = prefix === root ? target(files.store,path) : attachments(files).find(r => r.path === path);
  check(row?.id || row?.item,'file_missing');
  check(!media.test(path),'unsupported_media');
  const lines = linesOf(await readText(files,row));
  check(lines.length,'empty_file');
  const out = [];
  // Keep the text verbatim for exact edits; line_numbers parallels text.split('\n').
  const line_numbers = [];
  let remaining = 24*1024 - bytes(prefix+path) - 256, i = offset-1, clipped = false;
  for (; i < lines.length && out.length < Math.min(limit,2000); i++) {
    const line = clip(lines[i],2000);
    remaining -= bytes(line) + 3 + String(i+1).length;
    if (remaining < 0) break;
    if (line.length < lines[i].length) clipped = true;
    line_numbers.push(i+1);
    out.push(line);
  }
  return {ok:true,path:prefix+path,offset,line_numbers,text:out.join('\n'),total_lines:lines.length,
    truncated:clipped || i < lines.length,lines_clipped:clipped,next_offset:i < lines.length ? i+1 : null,
    ...(row.version ? {version:row.version} : {})};
}
function glob(pattern) {
  check(pattern.length && pattern.length <= 256 && !/[\[\]{}\\]/.test(pattern),'invalid_pattern');
  const source = pattern.split(/(\*\*\/|\*\*|\*|\?)/).map(s =>
    s === '**/' ? '(?:.*/)?' : s === '**' ? '.*' : s === '*' ? '[^/]*' : s === '?' ? '[^/]' : RE2JS.quote(s)).join('');
  const matcher = RE2JS.compile('^' + source + '$');
  return path => matcher.test(pattern.includes('/') ? path : path.slice(path.lastIndexOf('/')+1));
}
function compile(p) {
  if (p.literal) {
    const needle = p.ignoreCase ? p.pattern.toLowerCase() : p.pattern;
    return line => (p.ignoreCase ? line.toLowerCase() : line).includes(needle);
  }
  try {
    const re = RE2JS.compile(p.pattern,p.ignoreCase ? RE2JS.CASE_INSENSITIVE : 0);
    check(re.programSize() <= 2048,'invalid_pattern');
    return line => re.test(line);
  } catch { throw Error('invalid_pattern'); }
}
async function search(files,name,p) {
  const grep = name === 'grep';
  const {path,prefix} = location(p.path ?? '.',true);
  const {limit=grep ? 100 : 200,offset=0,context=0,output_mode:mode='files_with_matches'} = p;
  check(limit > 0 && offset >= 0 && context >= 0 && context <= 8);
  check(p.pattern.length > 0 && p.pattern.length <= 256,'invalid_pattern');
  const filter = grep ? (p.glob === undefined ? () => true : glob(p.glob)) : glob(p.pattern);
  const test = grep ? compile(p) : null;
  let examined = 0;
  const narrow = path || /^[^*?]+(?:\/|$)/.test(p.pattern);
  check(!p.include_ignored || narrow,'permission_denied');
  const rows = prefix === root ? files.store.scanPaths(path) : attachments(files);
  if (p.sort === 'modified') rows.sort((a,b)=>b.updated-a.updated);
  const results = [];
  let skipped = 0, scanned = 0, remaining = grep ? 16384 : 24576, partial = false, matches = 0;
  const push = value => {
    if (matches++ < offset) return true;
    remaining -= bytes(value)+1;
    if (results.length >= Math.min(500,limit) || remaining < 0) return false;
    results.push(value);
    return true;
  };
  outer: for (const row of rows) {
    if (!validPath(row.path) || (path && row.path !== path && !row.path.startsWith(path+'/'))) continue;
    const relative = path && row.path !== path ? row.path.slice(path.length+1) : row.path;
    if ((!p.include_ignored && relative.split('/').some(s=>ignored.test(s))) || !filter(relative)) continue;
    const full = prefix+row.path;
    if (!grep) {
      if (!push(full)) break;
      continue;
    }
    if (media.test(full) || !Number.isSafeInteger(row.size) || row.size > 1024*1024) { skipped++; continue; }
    if ((scanned += row.size) > 4*1024*1024) { partial = true; break; }
    let lines;
    try { lines = linesOf(await readText(files,row)); }
    catch { skipped++; continue; }
    let count = 0;
    for (let i=0; i<lines.length; i++) {
      if (++examined > 100000) { partial = true; break outer; }
      if (!test(lines[i])) continue;
      count++;
      if (mode === 'files_with_matches') break;
      if (mode === 'content') {
        const hit = {path:full,line:i+1,text:clip(lines[i],2000)};
        if (lines[i].length > 2000) hit.clipped = true;
        if (context) {
          hit.before = lines.slice(Math.max(0,i-context),i).map(v=>clip(v,200));
          hit.after = lines.slice(i+1,i+1+context).map(v=>clip(v,200));
          if (bytes(hit)>16384) { delete hit.before; delete hit.after; hit.clipped=true; }
        }
        if (!push(hit)) break outer;
      }
    }
    if (count && mode !== 'content' && !push(mode === 'count' ? {path:full,count} : full)) break;
  }
  const more = matches > offset+results.length;
  return {ok:true,results,skipped,truncated:more || partial || skipped>0,next_offset:more ? offset+results.length : null,
    ...(partial ? {reason:'search_limit'} : {})};
}
export async function executeFileTool(name,p,files,created,version) {
  try {
    validate(name,p);
    const result = name === 'read' ? await read(files,p)
      : name === 'grep' || name === 'glob' ? await search(files,name,p)
      : mutate(files,name,p,version,created);
    return JSON.stringify(result);
  } catch (error) {
    const code = error?.message;
    return JSON.stringify({ok:false,error:/^[a-z_]{1,48}$/.test(code ?? '') ? code : 'invalid_request'});
  }
}
