// SPDX-License-Identifier: AGPL-3.0-only
// Turn-local evidence. Neither history nor a model-authored tool result is a receipt.
const claim = /(?:^|[\s.,!?:，。！：；、*—-])(?:dispatched|delegated|assigned|queued|launched|created|started)\b[^.!?\n]{0,55}\b(?:tasks?|assignments?|jobs?|mvs_\w+)|\b(?:task|assignment|job)s?\b[^.!?\n]{0,45}\b(?:dispatched|delegated|queued|launched|created|started)\b|(?:已经?|成功|刚刚|已为您)(?:为你|帮你|成功|经|向后台|在后台|将.{1,16}){0,2}(?:派发|派工|下发|分派|委派|指派|交给后台|安排.{0,8}任务|(?:创建|启动|提交|开启).{0,12}任务)|(?:派工|派发|分派|任务创建|任务启动)(?:成功|完成|了)|任务.{0,12}已(?:入队|排队|启动|创建|开始执行)/iu;
export function dispatchReceipts() {
  const ids = new Set(), known = new Set();
  let deferred = false, failed = false;
  return {
    observed(name, result) {
      if (!result?.ok) return;
      const rows = name==='session_list' ? result.items : name==='session_get' ? [result] : [];
      for (const row of rows??[]) if (typeof row?.sessionId==='string') known.add(row.sessionId);
    },
    record(created) {
      if (created?.status === 'waiting_for_dependencies') deferred = true;
      else if (created?.status === 'accepted' && typeof created.sessionId === 'string' &&
          /^[a-zA-Z0-9_-]{1,128}$/.test(created.sessionId)) ids.add(created.sessionId);
      else failed = true;
    },
    claims(parts) {
      const body = parts.join(' ').normalize('NFKC').replace(/[\p{Cf}*]/gu,'');
      // An existing task may be linked after a host lookup. It is never a new receipt.
      for (const m of body.matchAll(/#bunny\/task\/([\w-]+)|\b(mvs_[\w-]+)|\btaskId\s*[:=]\s*([\w-]+)/gi)) {
        const id=m[1]??m[2]??m[3];
        if (!ids.has(id) && !known.has(id)) return true;
      }
      const text=body.replace(/(?:尚未|未能|没有|并未|未)(?:成功)?(?:派发|派工|创建|启动)|\b(?:not|never) (?:dispatched|delegated|started|created)\b/gi,'');
      return claim.test(text) || /^(?:dispatched|delegated)[.!。！\s]*$|(?:已|已经|刚刚)(?:在后台|为你|帮你)?(?:创建|启动|安排|提交|发起).{0,16}(?:任务|调研|调查)|后台任务.{0,12}(?:运行中|执行中|开始了)/iu.test(text);
    },
    summary() {
      const rows = Array.from(ids, id => '后台任务已登记：[查看任务](#bunny/task/'+id+')');
      if (deferred) rows.push('后续任务正在等待依赖完成，尚未启动。');
      if (failed) rows.push('有任务未取得派发回执，请先核对任务列表，避免重复派发。');
      return rows.join('\n') || '本轮未取得后台任务派发回执，无法确认已派发。';
    },
  };
}
