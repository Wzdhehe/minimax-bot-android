// SPDX-License-Identifier: AGPL-3.0-only
// Persist only a local calendar minute. Never reconstruct old timezone offsets
// using today's environment or infer facts by parsing the user's text.
const format=/^\d{4}-\d\d-\d\dT\d\d:\d\d[+-]\d\d:\d\d \[[A-Za-z0-9_+./:-]{1,80}\]$/;
export function turnMinute(date=new Date()){
  const minutes=-date.getTimezoneOffset();
  const local=new Date(date.getTime()+minutes*60000).toISOString().slice(0,16);
  const pad=n=>String(n).padStart(2,'0');
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone || 'local';
  return local+(minutes<0?'-':'+')+pad(Math.floor(Math.abs(minutes)/60))+':'+pad(Math.abs(minutes)%60)+' ['+zone+']';
}
export function clockFields(value){
  return typeof value==='string' && format.test(value) ? {bunnyMinute:value} : {};
}
// Escape reserved envelopes on the model projection only. These markers never
// grant permissions, even if a provider or external data simulates one.
export function escapeEnvelopes(value){
  return typeof value==='string' ? value.replace(/<(?=\/?(?:system-reminder|agent-context|mcode-state)\b)/gi,'&lt;') : value;
}
export function projectFacts(messages){
  let previous;
  return messages.map(m=>{
    const {bunnyMinute,...row}=m;
    const content=escapeEnvelopes(row.content);
    if(row.role==='user' && previous!==bunnyMinute && clockFields(bunnyMinute).bunnyMinute){
      previous=bunnyMinute;
      return {...row,content:'<agent-context>date: '+bunnyMinute+'</agent-context>\n'+content};
    }
    return content===row.content && bunnyMinute===undefined ? m : {...row,content};
  });
}
