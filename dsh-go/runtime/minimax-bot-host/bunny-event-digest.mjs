// SPDX-License-Identifier: AGPL-3.0-only
// Bounded, extractive projection. Never read tool payloads, hidden reasoning or attachments.
import {sensitive} from './bunny-preferences.mjs';
const safe = value => typeof value==='string' && !sensitive(value) &&
  !/[\p{Cf}\0]|bearer\s|password|api.?key|cookie|secret|token\s*[:=]|密码|密钥|验证码|sk-|github_pat_/iu.test(value)
  ? Array.from(value.replace(/\s+/gu,' ').trim()).slice(0,145).join('') : '';
const states={stopped:'已停止',completed:'已完成',failed:'失败，待核查',aborted:'已停止',cancelled:'已取消'};
export function digestEvents(db,space,scope) {
  const bins={'约定':[], '最新进展':[], '进展':[], '已定事项':[], '待定问题':[], '下一步':[]};
  const reports=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bunny_task_reports'").get()
    ? db.prepare('SELECT report_key,meta_json FROM bunny_task_reports WHERE session_id=? AND dedupe_key=? LIMIT 1') : null;
  const recent=db.prepare(`SELECT session_id,max(created_at_ms) stamp FROM bunny_task_events
    GROUP BY session_id ORDER BY stamp DESC,session_id`).all();
  const events=db.prepare(`SELECT seq,type,payload_json,round_id,dedupe_key FROM bunny_task_events WHERE session_id=?
    AND type IN ('message.assistant','message.user','request.created','request.resolved','task.ended','round.started')
    ORDER BY seq DESC LIMIT 64`);
  const title=db.prepare("SELECT seq,payload_json FROM bunny_task_events WHERE session_id=? AND type='task.created' ORDER BY seq LIMIT 1");
  const link=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bunny_chief_links'").get()
    ?db.prepare("SELECT child FROM bunny_chief_links WHERE old=? AND project=? AND status='done'"):null;
  let count=0;
  for(const {session_id:id} of recent){
    if(scope(id)!==space) continue;
    if(++count>32) break;
    const created=title.get(id);
    const label=safe(JSON.parse(created?.payload_json??'{}').title).slice(0,48)||'任务';
    const seen=new Set();
    const add=(heading,value,seq,report)=>{
      const line=safe(value);
      if(!line || seen.has(heading+line) || bins[heading].length>=20) return;
      seen.add(heading+line);
      bins[heading].push({line:'- '+label+' · '+line,task:id,seq,report});
    };
    const successor=link?.get(id,space)?.child;
    if(successor && scope(successor)===space){
      add('进展','已由 '+successor+' 接手',created?.seq);
      continue;
    }
    const resolved=new Set();
    let progress=false, userSource=false, status=false, closed=false;
    // Only typed events determine status. Free text is evidence, never
    // a decision, a resolved question, a command or permission to proceed.
    function summarize(row,event){
      // Match recordTaskEnded's delivery key even when reports arrive out of order.
      const key=event.dedupe_key ?? ('task.ended:'+row.state+':'+(event.round_id ?? id));
      const report=reports?.get(id,key);
      if(!report) return;
      let meta;
      try { meta=JSON.parse(report.meta_json); } catch { return; }
      if(typeof meta?.finalReply!=='string' || meta.state!==row.state) return;
      // These names describe a past report. Never infer live file access from them.
      if (Array.isArray(meta.artifacts)) {
        for (const artifact of meta.artifacts.slice(0,3)) {
          const name=artifact?.name;
          if (!safe(name) || /[\\/:?#\r\n]/u.test(name)) continue;
          add('进展','报告交付物 · '+name,undefined,report.report_key);
        }
      }
      progress=true;
      const units=meta.finalReply.slice(0,600).split(/[\n。；]|(?<=\.)\s+/u).map(x=>x.trim()).filter(Boolean);
      let count=0;
      for(const unit of units){
        if(!safe(unit) || /https?:\/\/\S*[?#]|^\s*[`>]/iu.test(unit)) continue;
        add('最新进展','报告摘录 · '+unit,undefined,report.report_key);
        if(++count===5) break;
      }
    }
    for(const row of events.all(id)){
      const data=JSON.parse(row.payload_json);
      if(row.type==='request.resolved') {resolved.add(data.requestId); continue;}
      if(row.type==='request.created'){
        if(!closed && !resolved.has(data.requestId))
          add('待定问题',data.kind==='permission'?'等待权限确认':data.steps?.[0]?.question||'等待用户答复',row.seq);
        continue;
      }
      if(row.type==='task.ended' || row.type==='round.started'){
        if(status) continue;
        status=true;
        closed=row.type==='task.ended';
        if(closed) summarize(data,row);
        const state=closed?states[data.state]:'进行中';
        if(state) add('进展',state,row.seq);
        if(data.state==='failed') add('待定问题','执行失败，需核查原因',row.seq);
        continue;
      }
      if(typeof data.text!=='string' || data.quote || data.file) continue;
      if(row.type==='message.user' && !userSource) {
        // Avoid copying previously private chat text into the project or
        // sending it through the separate progress-ranking opt-in.
        add('进展','用户补充（查看原消息）',row.seq);
        userSource=true;
      } else if(row.type==='message.assistant' && !progress) {
        progress=true;
        const line=data.text.trim();
        if(safe(line) && !/https?:\/\/\S*[?#]/iu.test(line)) add('进展','回复摘录 · '+line,row.seq);
      }
    }
    if(created && label!=='任务') add('进展','任务已创建',created.seq);
  }
  return bins;
}
