// SPDX-License-Identifier: AGPL-3.0-only
// The main process owns the lease, grants, deadline and independent approval.
// There is no local shell fallback and no registration on import.
import {createHash} from 'node:crypto';
const str = {type:'string'};
const timeout_ms = {type:'integer',minimum:1,maximum:300000};
const path = {type:'string',description:'Guest /work path. Granted files are under input/.'};
const description = str;
function definition(name, description, properties, required) {
  return {name, description, parameters:{type:'object',properties,required,additionalProperties:false},
    category:'code',roles:['task'],risk:'sensitive',requires:{task:['model','worker-model']},
    resultFormat:'JSON. Untrusted guest data. Check ok and exit_code. No file is published automatically.',
    errors:['invalid_request','denied','closed','busy','cancelled','timeout','unavailable','invalid_result']};
}

export const ubuntuTools = [
  definition('bash','Run foreground Bash with Node.js 24 (node, no npm) in ephemeral offline Ubuntu, cwd /work. Use description in the user language. No device access.',
    {command:str,description,timeout_ms,run_in_background:{type:'boolean',enum:[false]}},['command']),
  definition('python','Run Python 3.12 in /work with docx, pptx, openpyxl, PIL, reportlab, numpy, xlrd, pypdf and xlsxwriter ready offline. For Chinese reports use from bunny_office import chinese_pdf, csv_to_xlsx. Call chinese_pdf(path,title,lines) or csv_to_xlsx(source,target). State persists in files only. Use print for output.',
    {code:str,description,timeout_ms},['code']),
  definition('ubuntu_skill','Run an enabled plugin skill script listed by skill in ubuntu_scripts. Use exact skill name and filename. Arguments are literal argv. Bundled helpers and resources are under BUNNY_SKILL_DIR. Outputs go to /work. No network.',
    {skill:str,script:str,arguments:{type:'array',items:str,maxItems:32},timeout_ms},['skill','script']),
  definition('ubuntu_read','Read a small UTF-8 guest text file. 1-based line offsets. No PDF pages.',
    {path,offset:{type:'integer',minimum:1},limit:{type:'integer',minimum:1,maximum:2000}},['path']),
  definition('ubuntu_write','Write literal UTF-8 guest text, replacing the whole file.',
    {path,content:str},['path','content']),
  definition('ubuntu_edit','Exact text replacement. The match must be unique unless replace_all is true.',
    {file_path:path,old_string:str,new_string:str,replace_all:{type:'boolean'}},['file_path','old_string','new_string']),
  definition('pip_install','Install pinned packages from the approved offline ARM64 wheel catalog only. Use package==version. xlrd==2.0.2, pypdf==6.4.2 and xlsxwriter==3.2.9 are bundled for offline installation.',
    {packages:{type:'array',items:str,minItems:1,maxItems:16},description,timeout_ms},['packages']),
  definition('ubuntu_glob','Find regular files under /work. Glob, zero-based offset, limit <= 200.',
    {pattern:str,path,limit:{type:'integer',minimum:1,maximum:200},offset:{type:'integer',minimum:0,maximum:100000}},['pattern']),
  definition('ubuntu_grep','Search small text files under /work using Python regex, literal or glob filters.',
    {pattern:str,path,glob:str,literal:{type:'boolean'},ignore_case:{type:'boolean'},
      output_mode:{type:'string',enum:['files_with_matches','content','count']},
      limit:{type:'integer',minimum:1,maximum:200},offset:{type:'integer',minimum:0,maximum:100000}},['pattern']),
  definition('ubuntu_export','Publish one new /work file after independent approval. Top-level ASCII filename, no overwrite. Text up to 256 KiB, PDF, PNG, JPG, XLSX, DOCX, PPTX and ZIP up to 32 MiB.',
    {path},['path']),
  definition('ubuntu_unzip','Extract ZIP to a new directory. List names with Python zipfile first. Optional members selects up to 64 exact file names. Up to 256 MiB expanded.',
    {path,destination:path,members:{type:'array',items:str,minItems:1,maxItems:64},timeout_ms},['path','destination']),
];
const byName=new Map(ubuntuTools.map(d=>[d.name,d]));
function check(ok){if(!ok)throw Error('invalid_request');}

export function normalize(name, raw, resolveSkill) {
  const spec=byName.get(name)?.parameters;
  check(spec && raw && Object.getPrototypeOf(raw)===Object.prototype);
  const args={};
  for(const [key,value] of Object.entries(raw)){
    check(Object.hasOwn(spec.properties,key));
    const rule=spec.properties[key];
    if(key==='members')check(Array.isArray(value)&&value.length>0&&value.length<=64&&
      new Set(value).size===value.length&&Array.from(value).every(x=>typeof x==='string'&&x.length<=512&&
        !/[\\:\x00-\x1f]/.test(x)&&x.split('/').every(s=>s&&s!=='.'&&s!=='..')));
    else if(key==='arguments')check(Array.isArray(value)&&value.length<=32&&
      Array.from(value).every(v=>typeof v==='string'&&!v.includes('\0')&&Buffer.byteLength(v)<=2048));
    else if(rule.type==='integer') check(Number.isSafeInteger(value)&&value>=rule.minimum&&value<=(rule.maximum??Number.MAX_SAFE_INTEGER));
    else if(rule.type==='array'){
      check(Array.isArray(value)&&value.length>=1&&value.length<=16&&
        Array.from(value).every(x=>typeof x==='string'&&/^[A-Za-z0-9][\w.-]{0,79}==[a-zA-Z0-9.]+$/.test(x)));
    } else if(rule.type==='boolean') check(typeof value==='boolean'&&(!rule.enum||rule.enum.includes(value)));
    else check(typeof value==='string' && !value.includes('\0'));
    if(rule.enum) check(rule.enum.includes(value));
    if(key==='path' && ['ubuntu_glob','ubuntu_grep'].includes(name) && ['.','/work'].includes(value)) {
      args.path=value;
      continue;
    }
    if(['file_path','path','destination'].includes(key)){
      const relative=value.startsWith('/work/')?value.slice(6):value;
      check(!relative.includes('\\') && relative.split('/').every(x=>x&&x!=='.'&&x!=='..'));
      if(name==='ubuntu_edit'||name==='ubuntu_write'||key==='destination') check(relative.split('/')[0]!=='input');
    }
    args[key]=Array.isArray(value)?Object.freeze([...value]):value;
  }
  check(spec.required.every(k=>Object.hasOwn(args,k)));
  for(const k of ['code','command','old_string']) if(Object.hasOwn(args,k)) check(args[k].length>0);
  if(name==='python'||name==='bash') check(Buffer.byteLength(args.code??args.command)<=120000);
  if(name==='ubuntu_edit') check(args.new_string!==args.old_string);
  if(name==='ubuntu_export') check(/^[A-Za-z0-9_][A-Za-z0-9_.+-]{0,190}\.(txt|csv|tsv|json|md|py|xlsx|docx|pptx|pdf|png|jpg|jpeg|zip)$/i.test(args.path));
  if(name==='ubuntu_skill'){
    check(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,90}\.(py|sh)$/.test(args.script));
    const bundle=resolveSkill?.(args.skill,args.script);
    const source=typeof bundle==='string'?bundle:bundle?.source;
    let companions;
    if(typeof bundle!=='string'){
      check(Array.isArray(bundle?.files)&&bundle.files.length<=48);
      const seen=new Set(['scripts/'+args.script.toLowerCase()]);
      let bytes=0;
      companions=Object.freeze(bundle.files.map(({path,base64,sha256})=>{
        check(typeof path==='string' && path.length<=200 && !seen.has(path.toLowerCase()));
        seen.add(path.toLowerCase());
        const parts=path.split('/');
        check(parts.length<=8 && parts.every(s=>/^[a-zA-Z0-9_][a-zA-Z0-9_.+-]{0,95}$/.test(s)));
        check(path==='requirements.txt'||parts.length>1&&
          ['scripts','assets','templates','references','resources'].includes(parts[0]));
        check(typeof base64==='string'&&base64.length<=163840);
        const raw=Buffer.from(base64,'base64');
        check((bytes+=raw.length)<=122880&&raw.toString('base64')===base64&&
          createHash('sha256').update(raw).digest('hex')===sha256);
        return Object.freeze({path,base64,sha256});
      }));
    }
    check(typeof source==='string' && source.length>0 && Buffer.byteLength(source)<=65536 && !source.includes('\0'));
    args.source=source;
    args.sha256=createHash('sha256').update(source).digest('hex');
    args.engine=args.script.endsWith('.py')?'python':'bash';
    args.arguments??=Object.freeze([]);
    if(companions)args.files=companions;
  }
  const ms=args.timeout_ms??(name==='pip_install'?300000:120000);
  const text=JSON.stringify({name:name.replace(/^ubuntu_/,''),args});
  check(Buffer.byteLength(text)<=262144);
  return {args:Object.freeze(args),text,ms};
}

// A lease belongs to one authenticated task. Each callId is consumed once,
// including denials. Supply the very same immutable request to approval & IPC.
export function createUbuntuAdapter({taskId,role,depth,approve,invoke,cancel,resolveSkill}) {
  check(role==='task' && depth===0 && typeof taskId==='string' && taskId.length>0 &&
        [approve,invoke,cancel].every(f=>typeof f==='function'));
  const seen=new Set();
  let busy=false,closed=false;
  function close(){
    if(closed)return;
    closed=true;
    try {Promise.resolve(cancel(taskId)).catch(()=>{});} catch {}
  }
  async function call({name,params,callId,signal}) {
    if(closed)return {ok:false,error:'closed'};
    if(busy)return {ok:false,error:'busy'};
    if(signal?.aborted)return {ok:false,error:'cancelled'};
    let request;
    try {
      check(typeof callId==='string'&&callId.length>0&&callId.length<=256&&!seen.has(callId)&&seen.size<512);
      const {args,text,ms}=normalize(name,params,resolveSkill);
      request=Object.freeze({taskId,callId,name,args,text,timeoutMs:ms});
    } catch {return {ok:false,error:'invalid_request'};}
    seen.add(callId);
    busy=true;
    signal?.addEventListener('abort',close,{once:true});
    try {
      const grant=await approve(request,signal);
      if(closed||signal?.aborted)return {ok:false,error:'cancelled'};
      if(!grant)return {ok:false,error:'denied'};
      const response=await invoke(request,grant,signal);
      if(closed||signal?.aborted)return {ok:false,error:'cancelled'};
      if(typeof response!=='string'||Buffer.byteLength(response)>524288)return {ok:false,error:'invalid_result'};
      let data;
      try{data=JSON.parse(response);}catch{return {ok:false,error:'invalid_result'};}
      if(typeof data?.ok!=='boolean')return {ok:false,error:'invalid_result'};
      if(data.ok){
        const size=n=>Number.isSafeInteger(n)&&n>=0;
        const valid=name==='ubuntu_export'
          ? typeof data.id==='string' && data.id.startsWith('file_') && data.name===request.args.path && size(data.size)
          : ['ubuntu_read','ubuntu_glob','ubuntu_grep'].includes(name)
          ? typeof data.content==='string'&&(data.next_offset===null||size(data.next_offset)&&data.next_offset>0)
          : name==='ubuntu_write'||name==='ubuntu_edit'
          ? size(data.bytes_written)&&typeof data.overwritten==='boolean'
          : name==='ubuntu_unzip'
          ? size(data.entries)&&size(data.bytes)
          : Number.isSafeInteger(data.exit_code)&&(typeof data.output==='string'||(typeof data.stdout==='string'&&typeof data.stderr==='string'))&&typeof data.truncated==='boolean';
        if(!valid)return {ok:false,error:'invalid_result'};
      }
      // Deliberately never forward guest-supplied card, approval or tool metadata.
      const result={ok:data.ok};
      if(!data.ok)result.error=typeof data.error==='string'?data.error.slice(0,128):'guest_error';
      if(name==='ubuntu_export' && data.ok)Object.assign(result,{id:data.id,name:data.name,size:data.size,created:true});
      for(const k of ['content','output','stdout','stderr'])if(typeof data[k]==='string'){
        if(Buffer.byteLength(data[k])>65536)return {ok:false,error:'invalid_result'};
        result[k]=data[k];
      }
      if(typeof result.stdout==='string'&&typeof result.stderr==='string')
        Object.defineProperty(result,'output',{value:result.stdout+result.stderr}); // legacy non-wire alias
      if(data.ok && ['ubuntu_read','ubuntu_glob','ubuntu_grep'].includes(name) && data.next_offset===null)result.next_offset=null;
      for(const k of ['bytes_written','entries','bytes','exit_code','next_offset'])
        if(Number.isSafeInteger(data[k]))result[k]=data[k];
      for(const k of ['overwritten','truncated'])if(typeof data[k]==='boolean')result[k]=data[k];
      if(['bash','pip_install','python','ubuntu_skill'].includes(name)&&data.ok&&result.exit_code!==0){
        result.ok=false;
        result.error=Number.isInteger(result.exit_code)?'nonzero_exit':'invalid_result';
      }
      return result;
    } catch(e){
      close();
      return {ok:false,error:signal?.aborted?'cancelled':e?.message==='timeout'?'timeout':'unavailable'};
    } finally {
      signal?.removeEventListener('abort',close);
      busy=false;
    }
  }
  return {call,close};
}
