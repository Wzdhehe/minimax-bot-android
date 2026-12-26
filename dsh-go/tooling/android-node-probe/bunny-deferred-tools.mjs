// SPDX-License-Identifier: AGPL-3.0-only
// Portable replacement for provider-specific tool references. Keep MCP's
// service-scoped tool_search independent, including all existing consent steps.
import {createHash} from 'node:crypto';
const optional=new Set(['rename_folder','move_folder','bunny_task_model_list','bunny_task_model_set',
  'bunny_task_space_update','assignment_replan','mcp_resources_list','mcp_resources_read',
  'mcp_resource_templates_list','mcp_prompts_list','mcp_prompts_get']);
export function discoveryCache(){
  const sessions=new Map();
  return {
    clear(id){sessions.delete(id);},
    open(id,scope){
      let state=sessions.get(id);
      if(!state || scope!==state.scope){
        sessions.delete(id);
        if(sessions.size>=32) sessions.delete(sessions.keys().next().value);
        state={scope,loaded:new Map()};
        sessions.set(id,state);
      }
      return state.loaded;
    }
  };
}
const compare=(a,b)=>a.name<b.name?-1:a.name>b.name?1:0;
export function disclose(tools,loaded){
  if(!loaded) return {tools};
  const ordered=tools.slice().sort(compare);
  const pool=ordered.filter(t=>optional.has(t.name));
  // Store only names and schema fingerprints. A cache hit never adds a tool
  // absent from the freshly authorized directory.
  const ids=new Map(pool.map(t=>[t.name,createHash('sha256').update(JSON.stringify(t)).digest('hex')]));
  for(const [name,key] of loaded) if(ids.get(name)!==key) loaded.delete(name);
  if(!pool.length) return {tools:ordered};
  const lookup={name:'discover_tools',
    description:'Load optional tools for the next request. Call alone with select:name[,name] or keyword. Available: '+pool.map(t=>t.name).join(', '),
    parameters:{type:'object',properties:{query:{type:'string',maxLength:256}},required:['query'],additionalProperties:false}};
  return {
    tools:[...ordered.filter(t=>!ids.has(t.name)),lookup,...pool.filter(t=>loaded.has(t.name))],
    search(params){
      const q=typeof params?.query==='string'?params.query.trim().toLowerCase():'';
      if(!q || q.length>256 || Object.keys(params).length!==1) return {ok:false,error:'invalid_query'};
      const exact=q.startsWith('select:')?q.slice(7).split(',').map(s=>s.trim()):null;
      const names=pool.filter(t=>exact?exact.includes(t.name):(t.name+' '+t.description).toLowerCase().includes(q)).map(t=>t.name);
      for(const n of names) loaded.set(n,ids.get(n));
      return {ok:true,loaded:names};
    }
  };
}
