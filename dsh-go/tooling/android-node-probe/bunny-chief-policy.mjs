// SPDX-License-Identifier: AGPL-3.0-only
// Charge only actual stream admissions. A rework is a separate unit counted
// atomically with its queue insertion. No prompts, model keys or file names.
export function createChiefMeter(db,settings,now=Date.now) {
  db.exec(`CREATE TABLE IF NOT EXISTS bunny_chief_usage(
    day TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY(day,kind))`);
  const day=()=>new Date(now()).toISOString().slice(0,10);
  const rows=db.prepare('SELECT kind,n FROM bunny_chief_usage WHERE day=?');
  const increment=db.prepare(`INSERT INTO bunny_chief_usage VALUES(?,?,1)
    ON CONFLICT(day,kind) DO UPDATE SET n=n+1`);
  // Streams are already counted under main. Keep a separate breakdown
  // without adding calls or token counts to the main request total.
  db.exec('CREATE TABLE IF NOT EXISTS bunny_helper_usage(day TEXT,role TEXT,calls INTEGER,input INTEGER,output INTEGER,cached INTEGER,retries INTEGER,PRIMARY KEY(day,role))');
  const add=db.prepare(`INSERT INTO bunny_helper_usage VALUES(?,?,1,?,?,?,?)
    ON CONFLICT(day,role) DO UPDATE SET calls=calls+1,input=input+excluded.input,
    output=output+excluded.output,cached=cached+excluded.cached,retries=retries+excluded.retries`);
  function helperUsage(role,usage,cached,retries) {
    if(!['explore','verifier'].includes(role)) return;
    const count=x=>Number.isSafeInteger(x)&&x>0?x:0;
    const input=count(usage?.inputTokens);
    add.run(day(),role,input,count(usage?.outputTokens),Math.min(input,count(cached)),count(retries));
  }
  function stats() {
    const result={total:0,main:0,task:0,wake:0,review:0,autoReview:0,compact:0,rework:0};
    for (const {kind,n} of rows.all(day())) {
      result[kind]=n;
      if (kind!=='rework') result.total+=n;
    }
    const helpers=db.prepare('SELECT role,calls,input,output,cached,retries FROM bunny_helper_usage WHERE day=? ORDER BY role').all(day());
    if(helpers.length) result.helpers=helpers;
    return result;
  }
  function allowed(kind) {
    if (!['wake','autoReview','rework'].includes(kind)) return true;
    const config=settings();
    return Boolean(kind==='wake'?config.auto_wake:config.auto_review &&
      (kind!=='rework'||config.auto_rework));
  }
  function charge(kind) {
    if (!allowed(kind)) throw Error('chief_automation_disabled');
    increment.run(day(),kind);
  }
  return {stats,allowed,charge,helperUsage};
}

// Review selectively only when expressly enabled. Ambiguity favors review.
export function needsReview(task,events,files) {
  if (!task || files.length || events.length>=100 || !events.length) return true;
  if (events.some(e=>e.truncated || e.type==='artifact.delivered' ||
      e.payload?.permission || e.payload?.kind==='permission' || e.payload?.status==='failed' ||
      (e.type==='tool.started' && !['read','grep','glob','list_deliverables','read_attachment'].includes(e.payload?.name)))) return true;
  const brief=[task.goal,task.userWords,...(task.doneWhen??[]),
    ...events.filter(e=>e.type==='message.user').map(e=>e.payload?.text)].join(' ');
  return /发布|部署|删除|修改|交易|付款|隐私|医疗|法律|合同|财务|投资|安全|复核|验收|建议|决策|代码|\b(publish|deploy|delete|edit|payment|medical|legal|contract|financial|invest|security|review|verify|recommend|decide|code)\b/i.test(brief);
}

// Use only successful, round-scoped delivery events whose current file
// record still belongs to this task. Never resolve a model-supplied path.
export function reportFiles(db,files) {
  const ids=db.prepare(`SELECT DISTINCT f.id FROM bunny_task_reports r
    JOIN bunny_task_events e ON e.session_id=r.session_id
      AND r.dedupe_key='task:ended:round:'||e.round_id AND e.type='artifact.delivered'
    JOIN preview_files f ON f.id=json_extract(e.payload_json,'$.artifactId') AND f.source='task:'||r.session_id
    WHERE r.report_key=? AND r.session_id=? AND r.state='completed'
    ORDER BY e.seq LIMIT 10`);
  return (key,id)=>files.filesMeta(ids.all(key,id).map(row=>row.id));
}
