// SPDX-License-Identifier: AGPL-3.0-only
// APK-owned function. No page scripts, selectors, expressions or JS bridge.
(function(command) {
  'use strict';
  const {action, input, epoch} = command;
  const reject = error => ({error});
  const stale = () => reject('stale_ref');
  // Named properties on window can be DOM elements. Do not trust them.
  let state = window.__bunnyPage;
  if (!state || !(state.refs instanceof Map)) {
    state = {refs:new Map()};
    Object.defineProperty(window,'__bunnyPage',{value:state});
    const invalidate = () => state.refs.clear();
    state.observer = new MutationObserver(invalidate);
    state.observer.observe(document,{subtree:true,attributes:true,characterData:true,childList:true});
    for (const name of ['popstate','hashchange','pagehide','resize','input','change'])
      window.addEventListener(name,invalidate,true);
  }
  if (state.observer.takeRecords().length || state.url !== location.href) state.refs.clear();
  state.url = location.href;
  const privatePage = /password|passcode|passwd|checkout|payment|sign[ _-]?in|log[ _-]?in|captcha|one.time.code|credit.card|banking|bank.account|verification.code|authenticator|passkey|security.code|user.name|身份验证|短信码|银行卡号|(?:^|[^a-z])(?:otp|cvv|cvc|2fa|iban|pwd)(?:$|[^a-z])|验证码|密码|支付|转账|登录|银行|银行卡|付款|收银台/i;
  const dangerous = /delete|purchase|submit|send|logout|signout|unsubscribe|confirm|remove|删除|购买|提交|确认|退出|注销|发送/i;
  const secret = /authorization|cookie|localstorage|sessionid|bearer|token|api[ _-]?key|secret|sk-[a-z0-9]|[a-z0-9_-]{32,}|[0-9]{6,}|[^\s]+@[^\s]+/i;
  const clean = text => {
    const s = text.normalize('NFKC').replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g,' ').replace(/\s+/g,' ').trim();
    return secret.test(s) || privatePage.test(s) ? '' : s;
  };
  const nameOf = el => ['name','id','autocomplete','placeholder','aria-label','title','src']
    .map(k=>el.getAttribute(k)||'').join(' ').normalize('NFKC');
  if (!document.body) return reject('not_ready');
  const privateField = el => {
    const name=nameOf(el)+' '+[...(el.labels||[])].map(l=>l.innerText).join(' ');
    return privatePage.test(name) || secret.test(name) && el.type!=='hidden' ||
      /(?:^|\s)(?:username|current-password|new-password|one-time-code|cc-\S+)(?:$|\s)/i.test(el.autocomplete||'');
  };
  const fields = document.querySelectorAll('input,textarea,[contenteditable],iframe,select,form');
  if (privatePage.test(document.title+' '+location.hostname+' '+decodeURIComponent(location.pathname)) || fields.length>512 ||
      [...fields].some(el => el.matches('input[type=password],input[autocomplete*="cc-" i],input[type=tel],input[type=email]') ||
          privateField(el))) {
    state.refs.clear();
    return reject('protected_page');
  }
  const painted = el => {
    if (!el || el.closest('[hidden],[inert],[aria-hidden=true]')) return false;
    for(let p=el;p;p=p.parentElement) {
      const s=getComputedStyle(p);
      if (s.visibility!=='visible'||+s.opacity<.1||s.display==='none'||s.contentVisibility==='hidden') return false;
    }
    return true;
  };
  const probe=[];
  const mayProbe=action==='inspect' && !command.hints &&
    !document.querySelector('input,textarea,[contenteditable],iframe,form,select,canvas,video') &&
    !privatePage.test(document.body.innerText.slice(0,32000)) &&
    !secret.test(document.body.innerText.slice(0,32000));
  function point(el,rects,interactive=false,pinned=null) {
    if (!painted(el)) return null;
    for(const r of rects) {
      const l=Math.max(0,r.left),t=Math.max(0,r.top),w=Math.min(innerWidth,r.right)-l,h=Math.min(innerHeight,r.bottom)-t;
      if(w<=1||h<=1) continue;
      for(const [u,v] of [[.5,.5],[.2,.5],[.8,.5],[.5,.25],[.5,.75]]) {
        const x=l+w*u,y=t+h*v,hit=document.elementFromPoint(x,y);
        if(hit && (interactive?el.contains(hit):el===hit)) return {x:x/innerWidth,y:y/innerHeight};
      }
      if(!interactive) continue;
      for(const [nx,ny] of pinned?[[pinned.x,pinned.y]]:(command.hints||[])) {
        const x=nx*innerWidth, y=ny*innerHeight;
        if(x>=l && y>=t && x<l+w && y<t+h && el.contains(document.elementFromPoint(x,y)))
          return {x:nx,y:ny};
      }
      if(mayProbe && probe.length<8) probe.push([l/innerWidth,t/innerHeight,(l+w)/innerWidth,(t+h)/innerHeight]);
    }
    return null;
  }
  function describe(el,pinned=null) {
    if (!el.isConnected || el.closest('[aria-disabled=true],:disabled') || getComputedStyle(el).pointerEvents==='none') return null;
    const pos=point(el,el.getClientRects(),true,pinned);
    if(!pos) return null;
    const label=clean(el.getAttribute('aria-label') || el.placeholder || el.innerText || '').slice(0,90);
    if (dangerous.test(label)) return null;
    if(el.matches('a[href]') && label) {
      const url=new URL(el.href,location.href);
      const target=decodeURIComponent(url.href);
      if(url.protocol!=='https:'||url.origin!==location.origin||url.username||url.password||
         el.matches('[download],[ping]')||privatePage.test(target)||dangerous.test(target)||secret.test(target)) return null;
      return {kind:'link',label,href:url.href,pos};
    }
    if(el.matches('details > summary:first-of-type') && label) return {kind:'disclosure',label,pos};
    if(el.matches('input[type=search]:not([readonly])')) return {kind:'search',label:label||'Search',pos};
    if(el.matches('select:not([multiple])') && el.options.length<=30) {
      const options=[...el.options].filter(o=>!o.matches(':disabled,[hidden]')).map(o=>o.label.trim());
      if (!options.length || new Set(options).size!==options.length ||
          options.some(o=>!o||o.length>80||clean(o)!==o||dangerous.test(o))) return null;
      return {kind:'select',label:clean(el.getAttribute('aria-label')||'Select'),options,pos};
    }
    return null;
  }
  if (['click','fill','select','select_option'].includes(action)) {
    const old=state.refs.get(input.ref);
    if(!old) return stale();
    const {el,info}=old;
    let fresh;
    try { fresh=describe(el,info.pos); } catch { return stale(); }
    if(JSON.stringify(fresh)!==JSON.stringify(info)) return stale();
    if(action==='click' ? !['link','disclosure'].includes(info.kind) :
       info.kind!==(action==='fill'?'search':'select')) return stale();
    const choice=input.values?.[0];
    if(info.kind==='select'&&!info.options.includes(choice)) return reject('invalid_option');
    if(command.commit) {
      state.refs.clear();
      if(info.kind==='link') {
        // The host fetches the checked GET. Never dispatch link pings or target windows.
        return {destination:info.href};
      } else if(info.kind==='disclosure') el.click();
      else {
        if(info.kind==='search') el.value=input.text;
        else el.selectedIndex=[...el.options].findIndex(o=>!o.matches(':disabled,[hidden]')&&o.label.trim()===choice);
        el.dispatchEvent(new Event('input',{bubbles:true}));
        el.dispatchEvent(new Event('change',{bubbles:true}));
      }
    }
    return info.pos;
  }
  if(action==='scroll') {
    const up=input.direction==='up', x=.5,y=up?.28:.72;
    let el=document.elementFromPoint(x*innerWidth,y*innerHeight);
    while(el && el!==document.scrollingElement) {
      if(/auto|scroll/.test(getComputedStyle(el).overflowY) &&
         (up?el.scrollTop>0:el.scrollTop+el.clientHeight<el.scrollHeight-1)) break;
      el=el.parentElement;
    }
    const target=el||document.scrollingElement;
    if(command.commit) {
      state.refs.clear();
      target.scrollBy({top:target.clientHeight*(up?-.75:.75),behavior:'smooth'});
    }
    return {x,y};
  }
  if(action!=='inspect') return reject('invalid_action');
  state.refs.clear();
  const elements=[];
  for(const el of [...document.querySelectorAll('a[href],input[type=search],select,summary')].slice(0,1200)) {
    let info;
    try { info=describe(el); } catch { continue; }
    if(!info) continue;
    const ref='e'+epoch+'_'+(elements.length+1);
    state.refs.set(ref,{el,info});
    elements.push({ref,kind:info.kind,label:info.label,options:info.options});
    if(elements.length===32) break;
  }
  const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT),range=document.createRange();
  let text='';
  for(let i=0;i<6000 && walker.nextNode() && text.length<2600;i++) {
    const n=walker.currentNode,el=n.parentElement;
    if(!el||!n.data.trim()||el.closest('script,style,noscript,textarea,select,[contenteditable],input,output')) continue;
    range.selectNodeContents(n);
    if(!point(el,range.getClientRects())) continue;
    // Do not return a split header value when its prefix sits in a sibling span.
    const container=el.closest('p,li,td,pre,code,dd,label');
    if(container && secret.test(container.textContent)) continue;
    const line=clean(n.data);
    if(line) text+=line.slice(0,500)+' ';
  }
  return {probe,title:clean(document.title).slice(0,90),text:text.slice(0,2600),elements};
})
