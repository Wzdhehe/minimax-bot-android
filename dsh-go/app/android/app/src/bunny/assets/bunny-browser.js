// SPDX-License-Identifier: AGPL-3.0-only
// APK-owned function. No page scripts, selectors, expressions or JS bridge.
(function(command) {
  'use strict';
  const {action, input, epoch} = command;
  const reject = error => ({error});
  if (command.detached && (!(innerWidth > 0 && innerHeight > 0) || action === 'play' || action === 'locate')) return reject('browser_suspended');
  const stale = () => reject('stale_ref');
  // The host passes the validated final URL, never a model-supplied field.
  if (command.committed !== undefined &&
      new URL(command.committed).href.split('#')[0] !== location.href.split('#')[0])
    return reject('page_changed_or_protected');
  // Named properties on window can be DOM elements. Do not trust them.
  let state = window.__bunnyPage;
  if (!state || !(state.refs instanceof Map)) {
    state = {refs:new Map()};
    Object.defineProperty(window,'__bunnyPage',{value:state});
    const invalidate = () => { state.refs.clear(); state.pending=null; };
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
  const sensitiveControls=document.querySelectorAll('img[alt],img[src],button,[role=button],[role=dialog],h1,h2');
  const fields = document.querySelectorAll('input,textarea,[contenteditable],iframe,select,form');
  if (privatePage.test(document.title+' '+location.hostname+' '+decodeURIComponent(location.pathname)) || fields.length>512 ||
      sensitiveControls.length>1024 || [...sensitiveControls].some(el=>{
        const label=(nameOf(el)+' '+(el.getAttribute('alt')||'')+' '+el.innerText).normalize('NFKC');
        return /captcha|one.time.code|pay now|验证码|付款|支付|结算|身份验证/i.test(label) ||
          (el.matches('[role=dialog],h1,h2') && privatePage.test(label));
      }) ||
      [...fields].some(el => el.matches('input[type=password],input[autocomplete*="cc-" i],input[type=tel],input[type=email]') ||
          privateField(el))) {
    state.refs.clear();
    return reject('protected_page');
  }
  if(command.handback) {
    state.mediaError=new WeakMap();
    state.refs.clear();
    state.pending=null;
    // Never resume a private/editor session or retain manually entered search text.
    if(document.querySelector('[contenteditable],iframe,input:not([type=search]):not([type=hidden]),textarea') ||
        privatePage.test(document.body.innerText)) return reject('protected_page');
    for(const field of document.querySelectorAll('input[type=search]')) field.value='';
    for(const select of document.querySelectorAll('select')) select.selectedIndex=-1;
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
  const visual=action==='locate' || (action==='click' && state.refs.get(input.ref)?.info.kind==='icon');
  const publicSurface=(visual || action==='inspect' && !command.hints) &&
    !document.querySelector('input,textarea,[contenteditable],iframe,form,select,canvas,video') &&
    !privatePage.test(document.body.innerText.slice(0,32000)) &&
    !secret.test(document.body.innerText.slice(0,32000));
  const mayProbe=action==='inspect' && !command.hints && publicSurface;
  if(visual && (!publicSurface || scrollX || scrollY ||
     (window.visualViewport && (visualViewport.scale!==1 || visualViewport.offsetLeft || visualViewport.offsetTop)) || document.body.innerText.length>32000 ||
     document.querySelector('object,embed,audio,svg text,[role=textbox]') ||
     privatePage.test(location.href) || secret.test(location.href))) return reject('protected_page');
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
  const safeId = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
  function panel(tab) {
    const id=tab.getAttribute('aria-controls');
    const dest=id && safeId.test(id) && document.getElementById(id);
    return dest && dest.matches('[role=tabpanel]') && !dest.contains(tab) ? dest : null;
  }
  function section(id) {
    const dest=document.getElementById(id);
    return dest && dest.matches('div,section,article,turbo-frame') && !dest.closest('form,[contenteditable]') &&
      !dest.querySelector('input,textarea,iframe,select,form,[contenteditable]') ? dest : null;
  }
  // Only a declarative same-site GET with an explicit, local, inert target.
  // Never evaluate trigger expressions or forward form data or site headers.
  function fragment(el,label,pos) {
    const turbo=el.hasAttribute('data-turbo-frame');
    const frame=turbo?el.getAttribute('data-turbo-frame'):'';
    if(turbo && (!safeId.test(frame)||!section(frame)?.matches('turbo-frame') ||
       el.matches('[hx-get],[download],[ping],[data-turbo-method],[data-turbo-confirm]') ||
       secret.test(frame)||privatePage.test(frame))) return null;
    const target=turbo?'#'+frame:el.getAttribute('hx-target')||'';
    const swap=turbo?'innerHTML':el.getAttribute('hx-swap')||'innerHTML';
    const path=el.getAttribute(turbo?'href':'hx-get')||'';
    if(!label || !/^\/(?:docs|guide|help|wiki|about|news|articles|posts|feed|pages|results|more|list)(?:\/[a-z0-9_.-]+)*\/?(?:\?page=\d{1,5})?$/i.test(path) ||
       path.includes('//') || path.includes('..') || privatePage.test(path) || dangerous.test(path) ||
       secret.test(path) || !target.startsWith('#') || !safeId.test(target.slice(1)) ||
       !section(target.slice(1)) || !['innerHTML','beforeend'].includes(swap) ||
       el.closest('form,[hx-confirm],[hx-post],[hx-put],[hx-patch],[hx-delete],[hx-include],[hx-vals],[hx-headers],[contenteditable]')) return null;
    return {kind:'fragment',label,pos,href:new URL(path,location.href).href,id:target.slice(1),swap,frame};
  }
  function render(info,html) {
    const dest=section(info.id);
    if(!dest || (state.loads||0)>=12 || html.length>65536) return reject('fragment_blocked');
    const tpl=document.createElement('template');
    tpl.innerHTML=html;
    let root=tpl.content;
    if(info.frame) {
      const frames=[...root.querySelectorAll('turbo-frame')].filter(el=>el.id===info.frame);
      if(frames.length!==1 || frames[0].matches('[hidden],[src],[aria-hidden=true]')) return reject('fragment_blocked');
      root=frames[0];
    }
    if(root.querySelector('form,input,textarea,select,iframe,[contenteditable]') ||
       privatePage.test(root.textContent) || secret.test(root.textContent)) return reject('protected_page');
    // Never adopt a node or attribute from the remote response.
    const output=document.createDocumentFragment();
    const blocks=root.querySelectorAll('p,h1,h2,h3,h4,li,pre,td');
    if(!blocks.length || blocks.length>128) return reject('fragment_blocked');
    for(const item of blocks) {
      if(item.closest('[hidden],[inert],[aria-hidden=true],noscript,svg,math') ||
         item.querySelector('script,style,noscript,template,[hidden],[inert],[aria-hidden=true],svg,math,p,li,td')) continue;
      const line=clean(item.textContent);
      if(!line) continue;
      const block=document.createElement('p');
      block.textContent=line.slice(0,1000);
      output.append(block);
    }
    if(!output.childNodes.length) return reject('fragment_blocked');
    if(info.swap==='beforeend') dest.append(output);
    else dest.replaceChildren(output);
    state.loads=(state.loads||0)+1;
    return {updated:true};
  }
  const media = el => ({
    currentTime: Number.isFinite(el.currentTime) ? el.currentTime : null,
    duration: Number.isFinite(el.duration) ? el.duration : null,
    paused:el.paused, ended:el.ended, readyState:el.readyState,
    error:el.error ? 'media_unavailable' : el.paused && !el.ended ? state.mediaError?.get(el) || null : null
  });
  function describe(el,pinned=null) {
    if (!el.isConnected || el.closest('[aria-disabled=true],:disabled') || getComputedStyle(el).pointerEvents==='none') return null;
    const pos=point(el,el.getClientRects(),true,pinned);
    if(!pos) return null;
    const label=clean(el.getAttribute('aria-label') || el.placeholder || el.innerText || '').slice(0,90);
    if (dangerous.test(label)) return null;
    if(el.matches('video[controls]')) {
      if(el.mediaKeys || el.srcObject || el.closest('form,[contenteditable]')) return null;
      const url=new URL(el.currentSrc || el.src || el.querySelector('source')?.src);
      if(url.protocol!=='https:' || url.origin!==location.origin || url.username || url.password ||
         privatePage.test(url.pathname) || dangerous.test(url.pathname) || secret.test(url.href)) return null;
      // Keep the source local for stale checks. Never return the URL to the model.
      return {kind:'video',label:label || 'Video',pos,src:url.href};
    }
    if(el.matches('button[hx-get],a[hx-get],a[data-turbo-frame]')) return fragment(el,label,pos);
    if(el.matches('button[type=button][aria-expanded][aria-controls]:not([role=tab])') &&
       !el.closest('form,[contenteditable]') && label) {
      const id=el.getAttribute('aria-controls');
      const dest=safeId.test(id) && section(id);
      const expanded=el.getAttribute('aria-expanded');
      if(dest && !dest.contains(el) && ['true','false'].includes(expanded) &&
         dest.hidden===(expanded==='false') && !privatePage.test(dest.textContent) && !secret.test(dest.textContent))
        return {kind:'accordion',label,pos,id,expanded};
    }
    if(el.matches('button[role=tab]') && label && el.closest('[role=tablist]') && panel(el))
      return {kind:'tab',label,pos,id:panel(el).id};
    if(el.matches('a[href]') && (label || visual)) {
      const url=new URL(el.href,location.href);
      const target=decodeURIComponent(url.href);
      if(url.protocol!=='https:'||url.origin!==location.origin||url.username||url.password||
         el.matches('[download],[ping]')||privatePage.test(target)||dangerous.test(target)||secret.test(target)) return null;
      if(!label) {
        const icon=el.firstElementChild;
        if(!visual || el.children.length!==1 || el.textContent.trim() || el.hasAttribute('aria-label') ||
           !icon?.matches('svg,img,span[class],i[class]') ||
           (icon.matches('span,i') && (icon.childElementCount || getComputedStyle(icon).backgroundImage==='none')) ||
           privatePage.test(nameOf(icon)) || secret.test(nameOf(icon)) || icon.querySelector('foreignObject,image,use,animate,script') ||
           !/^\/(docs|guide|help|wiki|about|news|articles)(\/[a-z0-9_-]+)*\/?$/i.test(url.pathname) ||
           url.search || url.hash || !painted(icon)) return null;
        const r=icon.getBoundingClientRect();
        if(r.width<10||r.height<10||r.width>80||r.height>80||r.top<0||r.left<0||
           r.bottom>innerHeight||r.right>innerWidth) return null;
        for(const u of [.1,.5,.9]) for(const v of [.1,.5,.9]) {
          if(!el.contains(document.elementFromPoint(r.left+r.width*u,r.top+r.height*v))) return null;
        }
        return {kind:'icon',label:url.pathname,href:url.href,pos,
          box:[r.left/innerWidth,r.top/innerHeight,r.right/innerWidth,r.bottom/innerHeight]};
      }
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
  if (['play','pause','click','fragment','fill','select','select_option'].includes(action)) {
    const old=state.refs.get(input.ref);
    if(!old) return stale();
    const {el,info}=old;
    let fresh;
    try { fresh=describe(el,info.pos); } catch { return stale(); }
    if(JSON.stringify(fresh)!==JSON.stringify(info)) return stale();
    if(action==='play' || action==='pause') {
      if(info.kind!=='video') return stale();
      if(!command.commit) return info.pos;
      state.refs.clear();
      state.mediaError ??= new WeakMap();
      state.mediaError.delete(el);
      if(action==='pause') el.pause();
      else {
        if(el.error || el.ended) return reject('media_unavailable');
        el.play().catch(error=>{
          if(el.paused && !el.ended && error.name!=='AbortError')
            state.mediaError.set(el,error.name==='NotAllowedError'?'user_gesture_required':'media_unavailable');
        });
      }
      return {requested:action};
    }
    if(action==='fragment') {
      state.refs.clear();
      if(info.kind!=='fragment' || state.pending!==old || !command.commit) return stale();
      state.pending=null;
      return render(info,input.html);
    }
    if(action==='click' ? !['link','disclosure','tab','fragment','icon','accordion'].includes(info.kind) :
       info.kind!==(action==='fill'?'search':'select')) return stale();
    const choice=input.values?.[0];
    if(info.kind==='select'&&!info.options.includes(choice)) return reject('invalid_option');
    if(command.commit) {
      state.refs.clear();
      if(info.kind==='fragment') {
        state.pending=old;
        state.refs.set(input.ref,old);
        return {fragment:info.href,...(info.frame?{frame:info.frame}:{})};
      }
      if(info.kind==='accordion') {
        const dest=section(info.id);
        const hide=info.expanded==='true';
        el.setAttribute('aria-expanded',String(!hide));
        dest.hidden=hide;
        dest.setAttribute('aria-hidden',String(hide));
        return info.pos;
      }
      if(info.kind==='tab') {
        const group=el.closest('[role=tablist]');
        const tabs=group.querySelectorAll('button[role=tab]');
        if(tabs.length>32 || [...tabs].some(other=>!panel(other))) return stale();
        for(const other of tabs) {
          other.setAttribute('aria-selected',String(other===el));
          panel(other).hidden=other!==el;
          panel(other).setAttribute('aria-hidden',String(other!==el));
        }
        return info.pos;
      }
      if(info.kind==='link'||info.kind==='icon') {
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
    return {x,y,edge:up?target.scrollTop<=0:target.scrollTop+target.clientHeight>=target.scrollHeight-1};
  }
  if(action!=='inspect' && action!=='locate') return reject('invalid_action');
  state.refs.clear();
  state.pending=null;
  const elements=[],icons=[];
  for(const el of [...document.querySelectorAll('video[controls],a[href],input[type=search],select,summary,button[role=tab],button[aria-expanded][aria-controls],button[hx-get],a[hx-get]')].slice(0,1200)) {
    let info;
    try { info=describe(el); } catch { continue; }
    if(!info || (action==='locate' && info.kind!=='icon')) continue;
    if(input.kind==='semantic' && !info.label.toLowerCase().includes(input.text.toLowerCase())) continue;
    if(info.kind==='icon') icons.push(info.box);
    const ref='e'+epoch+'_'+(elements.length+1);
    state.refs.set(ref,{el,info});
    elements.push({ref,kind:info.kind,label:info.label,options:info.options,...(info.kind==='video'?{media:media(el)}:{})});
    if(elements.length===32 || icons.length===6) break;
  }
  if(action==='locate') return {icons,elements,title:'',text:'',aspect:innerWidth/innerHeight};
  const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT),range=document.createRange();
  const rows=new Map();
  let text='';
  for(let i=0;i<6000 && walker.nextNode() && text.length<2600;i++) {
    const n=walker.currentNode,el=n.parentElement;
    if(!el||!n.data.trim()||el.closest('script,style,noscript,textarea,select,[contenteditable],input,output')) continue;
    range.selectNodeContents(n);
    if(!point(el,range.getClientRects())) continue;
    // Do not return a split header value when its prefix sits in a sibling span.
    const record=el.closest('tr,[role=row],[role=listitem]');
    if(record && (privatePage.test(record.textContent)||secret.test(record.textContent))) continue;
    const container=el.closest('p,li,td,pre,code,dd,label');
    if(container && secret.test(container.textContent)) continue;
    const line=clean(n.data);
    if(line) {
      text+=line.slice(0,500)+' ';
      const row=input.kind==='rows' && el.closest('tr,li,[role=row],[role=listitem]');
      if(row && (rows.size<32 || rows.has(row)) && !secret.test(row.textContent) && !privatePage.test(row.textContent)) {
        const parts=rows.get(row)||[];
        if(parts.length<16) parts.push(line.slice(0,160));
        rows.set(row,parts);
      }
    }
  }
  return {probe,...(input.kind==='rows'?{rows:[...rows.values()]}:{}),title:clean(document.title).slice(0,90),text:text.slice(0,2600),elements};
})
