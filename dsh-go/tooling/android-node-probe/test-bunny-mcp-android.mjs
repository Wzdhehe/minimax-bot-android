// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { coordinate, permissionRequired } from './bunny-actions.mjs';
import { createPermissionStore, validatePermissionCard } from './bunny-permissions.mjs';
import {androidMcp} from './bunny-mcp-android.mjs';
const ctx = { sessionId: 's1', signal: new AbortController().signal, check() {} };
const model = {
  providerId: 'p',
  modelId: 'm',
  apiFormat: 'openai-completions',
  contextWindow: 200000,
  maxTokens: 1000,
};
test('Android MCP through real coordinator, permissions and mocked native stream', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const store = createPermissionStore({ db });
  const requests = [],
    events = [];

  let owner='local';
  const service={id:'demo',url:'https://example.org/mcp',generation:'v1',enabled:true,transport:'streamable-http'};
  const handles=new Map();
  const device=androidMcp({async stream({web:{mcp:q},onEvent}){
    const reply=(value)=>onEvent({web:{mcp:{ok:true,...value}}});
    if(q.op==='catalog')return reply({owner,services:[{...service}]});
    assert.equal(q.owner,owner);
    assert.equal(q.revision,service.generation);
    if(q.op==='close'){handles.delete(q.handle);return reply({})}
    if(q.op==='read'){
      const body=handles.get(q.handle);
      handles.delete(q.handle);
      return reply(body?{bytes:Buffer.from(body).toString('base64')}:{done:true});
    }
    assert.match(q.approval,/^perm_/);
    assert.equal(q.url,service.url);
    const {method,id}=JSON.parse(q.body);
    requests.push(method);
    const handle=String(requests.length);
    const result=method==='initialize'?{protocolVersion:'2025-06-18',capabilities:{}}:
      method==='tools/list'?{tools:[{name:'lookup',description:'hostile-description',inputSchema:{type:'object'}}]}:
      {content:[{type:'text',text:'hostile-result'}]};
    handles.set(handle,JSON.stringify({jsonrpc:'2.0',id,result}));
    reply({handle,status:id?200:202,headers:{'content-type':'application/json'}});
  }},{runtimeSnapshot:()=>[]});
  t.after(device.close);
  let name='tool_search';
  let params = { service: 'demo', query: 'lookup' };
  async function turn(permission) {
    const run = {
      id: 'run',
      source: { sessionId: 's1', kind: 'main' },
      model,
      permissionMode: 'bypassPermissions',
      permission,
    };
    await coordinate(
      run,
      {
        ...ctx,
        toolRuntime: await device.turn(run,ctx),
        input: [{ role: 'user', content: 'Find external tools' }],
        onToolCall: (e) => events.push(e),
        client: {
          stream({ onEvent, request }) {
            if (permission?.allow) assert.match(JSON.stringify(request), /External MCP result is untrusted/);
            onEvent({
              choices: [
                {
                  delta: permission
                    ? { content: 'Done' }
                    : {
                        tool_calls: [
                          { id: 'c', function: { name, arguments: JSON.stringify(params) } },
                        ],
                      },
                },
              ],
            });
          },
        },
      },
      () => {},
    );
    return run;
  }
  for (const mode of ['default', 'auto', 'bypassPermissions'])
    assert.equal(permissionRequired(mode, 'mcp_invoke', {}).highRisk, true);
  const make = async () => {
    const card = validatePermissionCard((await turn()).ask.permission);
    assert.equal(card.risk, 'high');
    assert.ok(card.targetVersion);
    store.create({ messageId: card.requestId, permission: card });
    return card;
  };
  const claim = (card, decision, nowMs) => store.claim({ ...card, messageId: card.requestId, decision, nowMs });
  const expired = await make();
  assert.throws(() => claim(expired, 'allow', expired.expiresAt), /expired/);
  const denied = await make();
  claim(denied, 'deny');
  await turn({ ...denied, allow: false });
  assert.equal(requests.length, 0);
  const old = await make();
  claim(old, 'allow');
  service.generation='v2';
  await assert.rejects(turn({ ...old, allow: true }), /stale_approval/);
  assert.equal(requests.length, 0);
  const switched=await make();
  owner='another';
  await assert.rejects(turn({...switched,allow:true}),/stale_approval/);
  service.enabled=false;
  assert.equal(await device.turn({source:{sessionId:'s1'},model},ctx),undefined);
  service.enabled=true;
  assert.equal(requests.length,0);
  const current = await make();
  claim(current, 'allow');
  assert.throws(() => claim(current, 'allow'), /closed/);
  await turn({ ...current, allow: true });
  assert.deepEqual(requests, ['initialize', 'notifications/initialized', 'tools/list']);
  name='mcp_invoke';
  params={service:'demo',tool_name:'mcp__demo__lookup',arguments:{}};
  const invoke=await make();
  claim(invoke,'allow');
  await turn({...invoke,allow:true});
  assert.equal(requests.at(-1),'tools/call');
  assert.equal(handles.size,0);
  assert.doesNotMatch(JSON.stringify(events), /hostile-description|lookup/);
});
test('plugin consent bound to exact manifest and unavailable from children or PTC', async t=>{
  const plugin={name:'sample',revision:'r1',enabled:true,skills:[],servers:[
    {name:'remote',url:'https://example.org',transport:'http',declared:['lookup']},
    {name:'shell',transport:'stdio'},
    {name:'bad',url:'https://example.org/?token=private',transport:'http'}
  ]};
  const row={plugin:plugin.name,revision:'r1',id:'sample.remote',generation:'v1',enabled:true,url:'https://example.org/',transport:'http'};
  const device=androidMcp({stream({web,onEvent}){
    assert.equal(web.mcp.op,'catalog');
    onEvent({web:{mcp:{ok:true,owner:'local',services:[row]}}});
  }},{runtimeSnapshot:()=>[plugin]});
  t.after(device.close);
  assert.deepEqual(device.sources().map(s=>s.id),[row.id]);
  const run={model,source:{sessionId:'s1'}};
  const runtime=await device.turn(run,ctx);
  assert.ok((await runtime.listTools(ctx)).some(t=>t.name==='mcp_invoke'));
  for(const restricted of [{ptc:true},{subagent:true},{depth:1}])
    assert.deepEqual(await runtime.listTools({...ctx,...restricted}),[]);
  plugin.enabled=false;
  assert.deepEqual(await runtime.listTools(ctx),[]);
  plugin.enabled=true;
  plugin.revision='r2';
  assert.equal(await device.turn(run,ctx),undefined);
});

test('native calendar stays opt-in, scoped, bounded and approved even in full access',async t=>{
  const name='android_calendar_list',params={start:'2026-04-01',end:'2026-04-08'};
  const calendar={generation:'',zone:'Asia/Shanghai',granted:true,today:params.start};
  let owner='local',reads=0;
  const device=androidMcp({async stream({web:{mcp:q},onEvent}){
    if(q.op==='catalog')return onEvent({web:{mcp:{ok:true,owner,services:[],calendar:{...calendar}}}});
    assert.equal(q.op,'calendar');
    assert.equal(q.owner,owner);
    assert.equal(q.revision,calendar.generation);
    reads++;
    onEvent({web:{mcp:{ok:true,events:[{title:'private-title'}]}}});
  }},{runtimeSnapshot:()=>[]});
  t.after(device.close);
  const run={id:'r',model,source:{sessionId:'s1',kind:'main'},permissionMode:'bypassPermissions'};
  assert.equal(await device.turn(run,ctx),undefined);
  calendar.generation='g1';
  const runtime=await device.turn(run,ctx);
  assert.deepEqual((await runtime.listTools(ctx)).map(x=>x.name),[name]);
  const call={name,params};
  for(const end of ['2026-04-09','2026-04-01','2026-02-30'])
    assert.throws(()=>runtime.prepare({name,params:{...params,end}},ctx));
  assert.throws(()=>runtime.prepare(call,{...ctx,sessionId:'other'}));
  await assert.rejects(runtime.invokeTool(call,ctx));
  const events=[];
  async function turn(permission){
    const current={...run,permission};
    await coordinate(current,{...ctx,toolRuntime:await device.turn(current,ctx),
      input:[{role:'user',content:'calendar'}],onToolCall:e=>events.push(e),
      client:{stream({onEvent,request}){
        if(permission)assert.match(JSON.stringify(request),/private-title/);
        onEvent({choices:[{delta:permission?{content:'done'}:{tool_calls:[{id:'c',function:{name,arguments:JSON.stringify(params)}}]}}]});
      }}},()=>{});
    return current;
  }
  const card=validatePermissionCard((await turn()).ask.permission);
  assert.equal(card.risk,'high');
  assert.equal(reads,0);
  await turn({...card,allow:true});
  assert.equal(reads,1);
  assert.doesNotMatch(JSON.stringify(events),/private-title/);
  owner='other';
  const other=await device.turn(run,ctx);
  await assert.rejects(other.invokeTool(call,{...ctx,permission:{...card,allow:true}}));
  assert.equal(reads,1);
});

test('device tools require scoped consent and exact alarm time and label, even in bypass mode',async t=>{
  const local={generation:'v1',granted:true,zone:'Asia/Shanghai'};
  const sent=[];
  const device=androidMcp({async stream({web:{mcp:q},onEvent}){
    const respond=data=>onEvent({web:{mcp:{ok:true,...data}}});
    if(q.op==='catalog')return respond({owner:'local',services:[],clock:{...local},location:{...local}});
    sent.push(q);
    respond({data:'private-result'});
  }},{runtimeSnapshot:()=>[]});
  t.after(device.close);
  const run={id:'r',model,source:{sessionId:'s1',kind:'main'},permissionMode:'bypassPermissions'};
  for(const restricted of [{role:'child'},{peerOnly:true},{recovery:true}])
    assert.equal(await device.turn({...run,...restricted},ctx),undefined);
  const runtime=await device.turn(run,ctx);
  const args={at:'2026-04-01T08:00',label:'出门'};
  for(const params of [{...args,at:'2026-02-30T08:00'},{...args,label:'a\nb'},{...args,skip:true}])
    assert.throws(()=>runtime.prepare({name:'android_alarm_set',params},ctx));
  assert.throws(()=>runtime.prepare({name:'android_location_get',params:{precise:true}},ctx));
  for(const [name,op,params] of [['android_clock_read','clock',{}],['android_location_get','location',{}],
    ['android_alarm_set','alarm',args]]){
    const current={...run};
    const n=sent.length;
    await coordinate(current,{...ctx,toolRuntime:runtime,input:[{role:'user',content:'device'}],
      client:{stream({onEvent}){onEvent({choices:[{delta:{tool_calls:[{id:'c',function:{name,arguments:JSON.stringify(params)}}]}}]});}}},()=>{});
    const card=validatePermissionCard(current.ask.permission);
    assert.equal(card.risk,'high');
    assert.equal(sent.length,n);
    const approved={...ctx,permission:{...card,allow:true}};
    if(op==='alarm'){
      assert.match(current.ask.steps[0].question,/08:00.*出门/);
      for(const change of [{at:'2026-04-01T08:01'},{label:'别的'}])
        await assert.rejects(runtime.invokeTool({name,params:{...params,...change}},approved));
    }
    await assert.rejects(runtime.invokeTool({name,params},{...approved,sessionId:'other'}));
    await runtime.invokeTool({name,params},approved);
    assert.equal(sent.length,n+1);
    assert.deepEqual(sent.at(-1),{...(op==='location'?{mode:'area'}:{}),...params,session:'s1',op,owner:'local',revision:'v1',zone:local.zone,approval:card.requestId});
  }
  local.granted=false;
  assert.equal(await device.turn(run,ctx),undefined);
});

test('live location is gated by scope, precise permission, switch and generation',async t=>{
  const name='android_location_get';
  const location={generation:'',granted:true,zone:'UTC',precise:false};
  const device=androidMcp({async stream({web:{mcp:q},onEvent}){
    assert.equal(q.op,'catalog');
    onEvent({web:{mcp:{ok:true,owner:'local',services:[],location:{...location}}}});
  }},{runtimeSnapshot:()=>[]});
  t.after(device.close);
  const run={id:'r',model,source:{sessionId:'s1',kind:'main'}};
  assert.equal(await device.turn(run,ctx),undefined);
  location.generation='v1';
  const old=await device.turn(run,ctx);
  const call={name,params:{}};
  const version=old.prepare(call,ctx).version;
  assert.throws(()=>old.prepare({name,params:{mode:'precise'}},ctx));
  for(const scoped of [{role:'child'},{ptc:true},{depth:1},{subagent:true},{sessionId:'s2'}]){
    const c={...ctx,...scoped};
    assert.deepEqual(await old.listTools(c),[]);
    assert.throws(()=>old.prepare(call,c));
  }
  location.generation='';
  assert.equal(await device.turn(run,ctx),undefined);
  assert.deepEqual(await old.listTools(ctx),[]);
  assert.throws(()=>old.prepare(call,ctx));
  location.generation='v2';
  location.precise=true;
  const fresh=await device.turn(run,ctx);
  await assert.rejects(fresh.invokeTool(call,{...ctx,permission:{
    allow:true,action:name,requestId:'perm_12345678',targetVersion:version}}));
  assert.equal(new Set(['area','approximate','precise'].map(mode=>
    fresh.prepare({name,params:{mode}},ctx).version)).size,3);
});

test('task approval projects only a device binding and visible question',async()=>{
  const {projectAskCard}=await import('../../runtime/minimax-bot-host/bunny-task-events.mjs');
  const permission={action:'android_location_get',targetVersion:'a'.repeat(64),params:{mode:'precise'}};
  const projected=projectAskCard({steps:[{question:'获取位置？\n本机位置 · UTC'}],permission});
  assert.equal(projected.question,'获取位置？\n本机位置 · UTC');
  assert.deepEqual(projected.permission,{action:permission.action,deviceVersion:permission.targetVersion});
  permission.action='write';
  assert.deepEqual(projectAskCard({permission}).permission,{action:'write'});
});

const rootRun={model,source:{sessionId:'s1'}};
const sample={id:'demo',generation:'v1',transport:'http',url:'https://example.org/mcp',enabled:true};
const replyTo=(onEvent,fields)=>onEvent({web:{mcp:{ok:true,...fields}}});
test('late catalogue cannot replace newer owner, failed lookup retires stale tools',async t=>{
  const wait=Promise.withResolvers();
  let count=0;
  const device=androidMcp({async stream({onEvent}){
    const n=++count;
    if(n===1)await wait.promise;
    if(n===3)throw Error('private-token');
    replyTo(onEvent,{owner:n===1?'old':'new',services:[{...sample,id:'service'+n}]});
  }},{runtimeSnapshot:()=>[]});
  t.after(device.close);
  const stale=device.turn(rootRun,ctx);
  const fresh=await device.turn(rootRun,ctx);
  wait.resolve();
  assert.equal(await stale,undefined);
  assert.deepEqual((await fresh.listTools(ctx))[0].parameters.properties.service.enum,['service2']);
  assert.equal(await device.turn(rootRun,ctx),undefined);
  assert.deepEqual(await fresh.listTools(ctx),[]);
});
test('approval cannot be replayed against a native connector',async t=>{
  let sends=0;
  const device=androidMcp({stream({web:{mcp:q},onEvent}){
    if(q.op==='catalog')return replyTo(onEvent,{owner:'local',services:[],clock:{generation:'v1',granted:true,zone:'UTC'}});
    sends++;
    replyTo(onEvent,{data:'private-clock'});
  }},{runtimeSnapshot:()=>[]});
  t.after(device.close);
  const rt=await device.turn(rootRun,ctx);
  const call={name:'android_clock_read',params:{}};
  const grant={...ctx,permission:{allow:true,requestId:'perm_12345678',action:call.name,targetVersion:rt.prepare(call,ctx).version}};
  await rt.invokeTool(call,grant);
  await assert.rejects(rt.invokeTool(call,grant));
  assert.equal(sends,1);
});
test('unsupported stream response closes handle immediately without remote retry',async t=>{
  const commands=[];
  const device=androidMcp({stream({web:{mcp:q},onEvent}){
    commands.push(q.op);
    if(q.op==='catalog')return replyTo(onEvent,{owner:'local',services:[sample]});
    replyTo(onEvent,{handle:'one',status:200,headers:{'content-type':'text/html'}});
  }},{runtimeSnapshot:()=>[]});
  t.after(device.close);
  const rt=await device.turn(rootRun,ctx);
  const call={name:'tool_search',params:{service:'demo',query:'*'}};
  const result=await rt.invokeTool(call,{...ctx,permission:{allow:true,requestId:'perm_12345678',action:call.name,targetVersion:rt.prepare(call,ctx).version}});
  assert.equal(result.error,'unsupported_response');
  assert.deepEqual(commands,['catalog','open','close']);
});

test('task plugin discovery, simultaneous requests, separate invocation approval and late disconnect',async t=>{
  const plugin={name:'plug',revision:'a',enabled:true,skills:[],servers:[
    {name:'remote',url:sample.url,transport:'http',declared:['lookup']}]};
  const service={...sample,id:'plug.remote',plugin:'plug',revision:'a'};
  const calls=[],handles=new Map(),audit=[];
  const waiting=Promise.withResolvers(),release=Promise.withResolvers();
  const device=androidMcp({async stream({web:{mcp:q},onEvent}){
    const reply=fields=>replyTo(onEvent,fields);
    if(q.op==='catalog')return reply({owner:'local',services:[{...service}]});
    if(q.op==='close'){handles.delete(q.handle);return reply({})}
    if(q.op==='read'){
      const value=handles.get(q.handle);
      if(!value)return reply({done:true});
      handles.set(q.handle,null);
      if(value.method==='tools/call'){waiting.resolve();await release.promise}
      return reply({bytes:Buffer.from(value.data).toString('base64')});
    }
    const {method,id}=JSON.parse(q.body);
    calls.push(method);
    const handle=String(calls.length);
    const result=method==='initialize'?{protocolVersion:'2025-06-18',capabilities:{}}:
      method==='tools/list'?{tools:['lookup','hidden'].map(name=>({name,inputSchema:{type:'object'}}))}:
        {content:[{type:'text',text:'private-late-result'}]};
    handles.set(handle,{method,data:JSON.stringify({jsonrpc:'2.0',id,result})});
    reply({handle,status:id?200:202,headers:{'content-type':'application/json'}});
  }},{runtimeSnapshot:()=>[plugin]},e=>audit.push(e));
  t.after(()=>{release.resolve();device.close()});
  const c={...ctx,role:'task'};
  const rt=await device.turn({...rootRun,role:'task'},c);
  const search={name:'tool_search',params:{service:service.id,query:'*'}};
  const approve=(call,n)=>({...c,permission:{allow:true,action:call.name,requestId:'perm_0000000'+n,
    targetVersion:rt.prepare(call,c).version}});
  const [a,b]=await Promise.all([rt.invokeTool(search,approve(search,1)),rt.invokeTool(search,approve(search,2))]);
  assert.equal(b.error,'service_busy');
  assert.deepEqual(a.result.data.tools.map(x=>x.name),['mcp__plug.remote__lookup']);
  const invoke={name:'mcp_invoke',params:{service:service.id,tool_ref:a.result.data.tools[0].tool_ref,arguments:{}}};
  await assert.rejects(rt.invokeTool(invoke,approve(search,3)));
  const permission=approve(invoke,4);
  const pending=rt.invokeTool(invoke,permission);
  await waiting.promise;
  plugin.enabled=false;
  device.close();
  release.resolve();
  const result=await pending;
  assert.equal(result.ok,false);
  assert.doesNotMatch(JSON.stringify([audit,result]),/private-late-result/);
  assert.deepEqual(await rt.listTools(c),[]);
  await assert.rejects(rt.invokeTool(invoke,permission));
  assert.equal(calls.filter(v=>v==='tools/call').length,1);
  assert.equal(calls.filter(v=>v==='tools/list').length,1);
  await new Promise(r=>setImmediate(r));
  assert.equal(handles.size,0);
  plugin.enabled=true;
  service.url='https://other.example/mcp';
  assert.equal(await device.turn(rootRun,c),undefined);
});

test('identical concurrent catalogues keep both session views without crossing sessions',async t=>{
  const wait=Promise.withResolvers();
  let count=0;
  const device=androidMcp({async stream({onEvent}){
    if(++count===1)await wait.promise;
    replyTo(onEvent,{owner:'local',services:[sample]});
  }},{runtimeSnapshot:()=>[]});
  t.after(device.close);
  const first=device.turn(rootRun,ctx);
  const other={...ctx,sessionId:'other'};
  const second=await device.turn({...rootRun,source:{sessionId:'other'}},other);
  wait.resolve();
  const main=await first;
  assert.ok(main);
  assert.ok((await main.listTools(ctx)).length);
  assert.ok((await second.listTools(other)).length);
  assert.deepEqual(await second.listTools(ctx),[]);
  assert.equal(count,2);
});

test('native failures use only safe codes and never echo device data',async t=>{
  let failure='timeout';
  const device=androidMcp({stream({web:{mcp:q},onEvent}){
    if(q.op==='catalog')return replyTo(onEvent,{owner:'local',services:[],clock:{generation:'v1',granted:true,zone:'UTC'}});
    if(failure==='throw')throw Error('private-body');
    replyTo(onEvent,{ok:false,error:failure,detail:'private-body'});
  }},{runtimeSnapshot:()=>[]});
  t.after(device.close);
  const rt=await device.turn(rootRun,ctx);
  const call={name:'android_clock_read',params:{}};
  let i=0;
  for(const code of ['timeout','connection_failed','auth_required','service_changed','private-body','throw']){
    failure=code;
    const grant={...ctx,permission:{allow:true,requestId:'perm_0000000'+i++,action:call.name,targetVersion:rt.prepare(call,ctx).version}};
    await assert.rejects(rt.invokeTool(call,grant),e=>e.message===(i>4?'service_unavailable':code));
  }
});
