// SPDX-License-Identifier: AGPL-3.0-only
export const widgetGuide=`
Mobile inline charts, not a tool. Prefer for requested interactive visuals. Use normal prose for simple answers. Put each block on its own lines between short explanations:
<mavis-widget version="1" kind="interactive" title="Sine" streaming="complete" theme="app" policy="local-only" capabilities="resize">
<mavis-data name="bunny" type="application/json">{"mode":"sine","values":[1,1,0]}</mavis-data>
<mavis-fallback>y = sin(x)</mavis-fallback>
</mavis-widget>
Use plain fallback, no fences, HTML, JS, network or device access. Short labels for phones, app colors automatic. Never invent sources. Supported modes with optional initial values in order: sine(A,ω,φ radians), pid(Kp,Ki,Kd), rc(kΩ,μF,V), ac(Hz,V,φ radians), projectile(m/s,degrees,g), spring(m,c,k), interest(principal,%,years), matrix(a,b,c,d), force(N,kg). For kind chart/dashboard use mode line,area,bar,pie,radar,scatter,dashboard with series:[{"name":"A","values":[2,4]}], optional labels:["Jan","Feb"]. Max 6 equal series of 256, pie single nonnegative, pie/radar max 24. diagram mode flow has nodes and details string arrays. form mode form has fields (1-8 short labels), capabilities="submitForm". Never request secrets. Optional comma capabilities sendPrompt (prompt), openLink (public HTTPS url), download (numeric data only). User explicitly confirms, no auto-send. Max 8 widgets, 32K JSON each.\n`;

// Context projection only. Keep persisted content untouched. Never parse/execute
// desktop script; only resume after a standalone delimiter.
export function projectWidgets(messages){
 return messages.map(m=>{
  if(m.role!=='assistant'||typeof m.content!=='string'||!m.content.includes('<mavis-widget'))return m;
  let inside=false,fence='';
  const lines=[];
  for(const line of m.content.split('\n')){
   const s=line.trim();
   if(inside){
    if(s==='</mavis-widget>')inside=false;
    else if(s.startsWith('<mavis-fallback>')&&s.endsWith('</mavis-fallback>')&&s.length<=400)
      lines.push(s.slice(16,-17).replace(/[<>]/g,''));
    continue;
   }
   const mark=/^(`{3,}|~{3,})/.exec(s)?.[0];
   if(mark){if(!fence)fence=mark;else if(mark.startsWith(fence))fence='';}
   if(!fence&&s.startsWith('<mavis-widget')){
    lines.push('[Local visualization, definition in original message]');
    inside=!s.endsWith('</mavis-widget>');
   }else lines.push(line);
  }
  return {...m,content:lines.join('\n')};
 });
}

export function widgetHost(db){
 db.exec('CREATE TABLE IF NOT EXISTS bunny_visual_settings (id INTEGER PRIMARY KEY, enabled INTEGER NOT NULL)');
 let enabled=db.prepare('SELECT enabled FROM bunny_visual_settings WHERE id=1').get()?.enabled!==0;
 const tasks=new Map();
 return {
  enabled:()=>enabled,
  set(body){
   if(typeof body?.enabled!=='boolean'||Object.keys(body).length!==1)throw Error('invalid_request');
   db.prepare('INSERT OR REPLACE INTO bunny_visual_settings VALUES(1,?)').run(+body.enabled);
   enabled=body.enabled;
   return {widgetsEnabled:enabled};
  },
  track(id,run){tasks.set(id,run);},
  end(id,run){if(tasks.get(id)===run)tasks.delete(id);},
  preview(run){
   const active=typeof run==='string'?tasks.get(run):run;
   return active?.widgetDraft??null;
  }
 };
}
