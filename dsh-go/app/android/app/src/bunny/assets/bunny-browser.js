// SPDX-License-Identifier: AGPL-3.0-only
// Only this APK-owned function runs. No JS bridge or model-supplied expressions.
(function(command) {
  'use strict';
  const {action, input, epoch} = command;
  const visible = el => {
    const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    return s.visibility === 'visible' && s.opacity !== '0' && r.width > 1 && r.height > 1 &&
      r.top < innerHeight && r.bottom > 0 && r.left < innerWidth && r.right > 0;
  };
  const clean = text => text.replace(/\s+/g,' ').trim().slice(0,90);
  const sensitive = /password|passcode|checkout|payment|sign[ -]?in|log[ -]?in|delete|purchase|submit|验证码|密码|支付|转账|登录|删除|购买|提交|确认/i;
  if ([...document.querySelectorAll('input[type=password],input[autocomplete^=cc-],input[autocomplete=one-time-code]')].some(visible))
    return {error:'protected_page'};
  function describe(el) {
    if (!visible(el)) return null;
    if (el.matches('a[href]')) {
      const url = new URL(el.href, location.href);
      const label = clean(el.innerText || el.getAttribute('aria-label') || '');
      if (!label || url.origin !== location.origin || url.username || url.password ||
          sensitive.test(label+' '+url.pathname) || el.hasAttribute('download')) return null;
      return {kind:'link',label,href:url.href};
    }
    if (el.matches('input[type=search]:not(:disabled):not([readonly])')) {
      const label = clean(el.placeholder || el.getAttribute('aria-label') || 'Search');
      if (!sensitive.test(label)) return {kind:'search',label};
    }
    return null;
  }
  if (action === 'click' || action === 'fill') {
    const old = window.__bunnyRefs?.get(input.ref);
    if (!old || !old.el.isConnected) return {error:'stale_ref'};
    const {el,info} = old;
    const current = describe(el);
    if (JSON.stringify(current)!==JSON.stringify(info) ||
        info.kind !== (action==='click'?'link':'search')) return {error:'stale_ref'};
    const rect=el.getBoundingClientRect();
    const x=(Math.max(0,rect.left)+Math.min(innerWidth,rect.right))/2;
    const y=(Math.max(0,rect.top)+Math.min(innerHeight,rect.bottom))/2;
    if (!el.contains(document.elementFromPoint(x,y))) return {error:'obscured'};
    if (command.commit) {
      if (action==='fill') {
        el.value=input.text;
        el.dispatchEvent(new Event('input',{bubbles:true}));
      } else el.click();
    }
    return {x:x/innerWidth,y:y/innerHeight};
  }
  if (action==='scroll') {
    window.scrollBy({top:innerHeight*(input.direction==='up'?-.75:.75),behavior:'smooth'});
    return {};
  }
  const refs=new Map(), elements=[];
  window.__bunnyRefs=refs;
  for (const el of document.querySelectorAll('a[href],input[type=search]')) {
    let info;
    try { info=describe(el); } catch { continue; }
    if (!info) continue;
    const ref='e'+epoch+'_'+(refs.size+1);
    refs.set(ref,{el,info});
    elements.push({ref,kind:info.kind,label:info.label});
    if (elements.length===32) break;
  }
  const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
  const range=document.createRange();
  let text='';
  for(let i=0;i<6000 && walker.nextNode() && text.length<2600;i++) {
    const n=walker.currentNode;
    if (!n.data.trim() || n.parentElement.closest('script,style,textarea,select,[contenteditable]') ||
        !visible(n.parentElement)) continue;
    range.selectNodeContents(n);
    const r=range.getBoundingClientRect();
    if (r.bottom>0 && r.top<innerHeight) text+=n.data.trim().slice(0,500)+' ';
  }
  return {title:clean(document.title),text:text.slice(0,2600),elements};
})
