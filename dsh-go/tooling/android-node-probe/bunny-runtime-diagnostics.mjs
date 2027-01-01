// SPDX-License-Identifier: AGPL-3.0-only
import {createHmac,randomBytes} from 'node:crypto';
// Closed vocabulary at the producer. No request, tool argument, message,
// session key, exception text or provider response is retained.
const codes = new Set((
  'provider_rate_limit provider_quota provider_overloaded provider_timeout provider_network '+
  'provider_rejected provider_request_failed provider_sensitive_response broker_invalid_response '+
  'broker_stream_failed broker_request_invalid broker_unavailable broker_rejected broker_cancelled '+
  'invalid_provider missing_key invalid_endpoint bunny_model_failed bunny_model_timeout '+
  'context_window_too_small request_too_large reply_limit tool_loop_limit stream_interrupted '+
  'bunny_empty_reply stream_event_limit conflicting_stream_event invalid_action unexpected_action invalid_request '+
  'invalid_steps invalid_options invalid_field multiple_actions tool_failed page_dns page_address_blocked page_http page_tls page_connect page_redirect page_unsupported page_rate_limited '+
  'tool_not_allowed version_conflict permission_failed permission_expired permission_denied '+
  'permission_outcome_not_recorded stale_approval invalid_approval ask_state_changed '+
  'browser_disabled browser_busy browser_stopped browser_unavailable browser_timeout '+
  'page_network page_blocked page_timeout page_interrupted protected_page stale_ref '+
  'invalid_browser_action page_changed_or_protected user_control wait_timeout '+
  'web_unavailable search_unavailable bunny_task_busy bunny_task_invalid bunny_task_interrupted '+
  'bunny_model_unavailable bunny_space_conflict bunny_space_invalid code_failed '+
  'bunny_internal_error bunny_settlement_unknown'
).split(' '));
const aliases=new Map([
  ['rate_limit_error','provider_rate_limit'],['rate_limit_exceeded','provider_rate_limit'],
  ['429','provider_rate_limit'],['408','provider_timeout'],['504','provider_timeout'],
  ['overloaded_error','provider_overloaded'],['503','provider_overloaded'],
  ['ETIMEDOUT','provider_timeout'],['ECONNRESET','provider_network'],
  ['EAI_AGAIN','provider_network'],['insufficient_quota','provider_quota'],
]);
const tools=new Set((
  'discover_tools browser phone_flow run_code web_search web_fetch mmx task task_append subagents '+
  'assignment_create assignment_send assignment_stop assignment_cancel bunny_task_space_create '+
  'bunny_task_space_context_write bunny_task_space_update ask_user send_to_user '+
  'cron_create cron_update cron_read cron_delete self_reminder remember work_ledger '+
  'read write edit grep glob deliver_file list_deliverables read_attachment '+
  'python bash pip_install ubuntu_read ubuntu_write ubuntu_edit ubuntu_unzip ubuntu_export '+
  'skill skill_run mcp_invoke tool_search android_calendar_list android_clock_read android_alarm_set android_location_get'
).split(' '));
const results=new Set(['completed','failed','denied','awaiting_approval','awaiting_user','cancelled','aborted','executed']);
function safeCode(e) {
  for (const value of [e?.code,e?.type,e?.status,e?.message,e]) {
    if (codes.has(value)) return value;
    const alias=aliases.get(typeof value==='number'?String(value):value);
    if (alias) return alias;
  }
  return 'unknown';
}
function toolFailure(event) {
  let error=event.error;
  if (!error && typeof event.result==='string' && event.result.length<=8192) {
    try { error=JSON.parse(event.result)?.error; } catch {}
  }
  return safeCode(error);
}
function push(list,row,max) {
  if (list.length>=max) list.shift();
  list.push(row);
}

export function runtimeDiagnostics(now=Date.now) {
  const events=[], failures=[], samples=[];
  let seq=0, turns=0, previous=0;
  // Event-driven samples, never keep the process awake for diagnostics.
  function sample(force=false) {
    try {
      const atMs=now();
      if (!force && atMs-previous<15000) return;
      const cpu=process.cpuUsage();
      push(samples,{atMs,cpuMs:Math.round((cpu.user+cpu.system)/1000),
        uptimeMs:Math.round(process.uptime()*1000),rssBytes:process.memoryUsage.rss()},32);
      previous=atMs;
    } catch { /* Device counters are optional. */ }
  }
  function add(role,turn,stage,status,fields={}) {
    const row={seq:++seq,atMs:now(),role,turn,stage,status,...fields};
    push(events,row,96);
    if (status==='failed') push(failures,row,24);
    sample();
  }
  // Process-local correlation only. Never retain request IDs in trace memory.
  const salt=randomBytes(32);
  const ticket=id=>typeof id==='string' && id.length>0 && id.length<=256
    ? createHmac('sha256',salt).update(id).digest().readUInt32BE(0) : undefined;
  // Process-local correlation. No raw turn IDs or provider-controlled fields.
  const correlation=id=>typeof id==='string' && id.length>0 && id.length<=256
    ? createHmac('sha256',salt).update('turn:').update(id).digest().readUIntBE(0,6) : undefined;
  const fields=error=>{
    const issue=error?.validation;
    if(!issue) return {};
    return {
      tool:tools.has(issue.tool)?issue.tool:'other',
      field:['steps','steps[].question','steps[].options','steps[].options[].label','steps[].options[].description','content','content[]','end_turn','arguments','index','name','actions','id'].includes(issue.field)?issue.field:'other',
      reason:['expected_array','expected_boolean','invalid_text','limit','extra_field','standalone_required',
        'not_offered','invalid_json','expected_object','unknown_index','duplicate_index','conflicting_call',
        'unavailable'].includes(issue.reason)?issue.reason:'other',
    };
  };
  function begin(run,id) {
    const turnId=correlation(id);
    const turn=++turns,role=run.role==='task'?'task':'assistant';
    const starts=new Map();
    const started=now();
    const dt=t=>Math.max(0,now()-t);
    const approval=ticket(run.permission?.requestId);
    const log=(stage,status,fields)=>add(role,turn,stage,status,{...(turnId!=null?{turnId}:{}),...(approval!=null?{approval}:{}),...fields});
    const mode=['default','auto','bypassPermissions'].includes(run.permissionMode)?run.permissionMode:'unknown';
    log('turn','started',{mode});
    if (run.permission) log('approval',run.permission.allow?'allowed':'denied',{
      ...(Number.isSafeInteger(run.permission.claimedAt)?{queueMs:dt(run.permission.claimedAt)}:{}),
      tool:tools.has(run.permission.action)?run.permission.action:'other'});
    return {
      rejected(error) {
        log('validation','failed',{code:safeCode(error),...fields(error)});
      },
      tool(event) {
        const tool=tools.has(event.name)?event.name:'other';
        if (event.phase==='started') {
          starts.set(event.sequence,now());
          log('tool','started',{tool,step:event.sequence});
        } else if (event.phase==='finished') {
          const start=starts.get(event.sequence);
          starts.delete(event.sequence);
          const status=results.has(event.status)?event.status:'unknown';
          log('tool',status,{tool,step:event.sequence,...(start!=null?{ms:dt(start)}:{}),
            ...(status==='failed'?{code:toolFailure(event)}:{})});
        }
      },
      model() {
        const start=now();
        let retries=0, firstEventMs, code;
        log('model','started');
        return {
          retry(error) {
            log('model','retry',{code:safeCode(error),retries:++retries,ms:dt(start)});
          },
          event(e) {
            firstEventMs??=dt(start);
            if (e?.error || e?.response?.error) code=safeCode(e.error??e.response.error);
          },
          finish(error) {
            log('model',error?'failed':'completed',{ms:dt(start),retries,
              ...(firstEventMs!=null?{firstEventMs}:{}),
              ...(error?{code:code && code!=='unknown'?code:safeCode(error)}:{})});
          },
        };
      },
      finish(status,error) {
        log('turn',results.has(status)?status:'unknown',{ms:dt(started),
          ...(status==='failed'?{code:safeCode(error),...fields(error)}:{})});
      },
    };
  }
  sample(true);
  return {begin,ticket,
    decision(role,id,status) {
      const approval=ticket(id);
      if (approval!=null && ['allowed','denied','queue_cancelled','queue_expired'].includes(status))
        add(role==='task'?'task':'assistant',0,'approval',status,{approval});
    },
    failure(role,error,id) {
      const turnId=correlation(id);
      const prior=turnId==null?null:failures.findLast(r=>r.turnId===turnId && r.stage==='turn');
      const {field,reason,tool}=prior??{};
      add(role==='task'?'task':'assistant',prior?.turn??0,'executor','failed',{
        code:safeCode(error),...(turnId!=null?{turnId}:{}),...(field?{field,reason,tool}:{})});
    },
    snapshot() {
      sample(true);
      return {events:events.slice(),failures:failures.slice(),samples:samples.slice()};
    }};
}
