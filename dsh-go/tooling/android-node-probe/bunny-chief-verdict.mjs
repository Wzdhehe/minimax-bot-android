// SPDX-License-Identifier: AGPL-3.0-only
export function verdictNotices(state) {
  const notices=(state.recent??[]).filter(r=>!r.claimed && !r.closed &&
    /^[a-zA-Z0-9_-]{1,128}$/.test(r.id) && /^[0-9a-f]{64}$/.test(r.revision) &&
    ['pass','revise','uncertain','partial'].includes(r.verdict)).map(r=>
      '<verdict-notice task="'+r.id+'" revision="'+r.revision+'" source="mobile-review">\n'+
      r.verdict+' · Read the conclusion with assignment_claim_verdict before acceptance. '+
      'A claim is not user approval.\n</verdict-notice>');
  return notices.length ? '\n'+notices.join('\n') : '';
}
