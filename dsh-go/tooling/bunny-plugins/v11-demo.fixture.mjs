// SPDX-License-Identifier: AGPL-3.0-only
import {zipSync,strToU8} from 'fflate';

// Synthetic only. The endpoint is reserved; tests inject a local transport.
export function demoZip({version='1.0.0',skill=true,server=true,tools=['echo'],
  body='PRIVATE_FIXTURE_BODY',description='整理章节',url='https://example.org/mcp'}={}){
  const json=value=>strToU8(JSON.stringify(value));
  const files={
    '.minimax-plugin/plugin.json':json({schemaVersion:1,name:'v11-demo',version,
      author:'Fixture',description,category:'Other',exampleQueries:[],apps:[],icon:'icon.png',
      skills:skill?['skills/outline/SKILL.md']:[],mcpServers:server?['demo.mcp.json']:[]}),
    'icon.png':strToU8('fixture'),
  };
  if(skill)files['skills/outline/SKILL.md']=strToU8('---\nname: outline\ndescription: 整理章节\n---\n'+body);
  if(server)files['demo.mcp.json']=json({schemaVersion:1,mcpServers:{api:{
    type:'streamable-http',url,tools:tools.map(name=>({name,inputSchema:{type:'object'}}))}}});
  return Buffer.from(zipSync(files,{level:0,mtime:new Date(2000,0,1)}));
}
export const demoInstall=options=>({op:'install',kind:'local',bytes:demoZip(options).toString('base64')});
export const selectItem=({kind,id,revision,name})=>({kind,id,revision,...(kind==='skill'?{name}:{})});
