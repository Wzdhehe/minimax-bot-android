# SPDX-License-Identifier: AGPL-3.0-only
"""Local-only Chromium fixture for the exact APK command asset. No Android claim."""
import json
from pathlib import Path
from shutil import which
from playwright.sync_api import sync_playwright

asset = Path(__file__).resolve().parents[2] / 'app/android/app/src/bunny/assets/bunny-browser.js'
script = asset.read_text()
markup = """<!doctype html><meta charset=utf-8><title>Public guide</title>
<style>body{margin:0} a,summary,input,select {display:block;width:140px;height:36px}
#cover {position:absolute;top:0;width:160px;height:40px;background:black}</style>
<a href="/hidden">Covered</a><div id=cover></div>
<a href="/next">Read</a><a href="https://other.example/">Outside</a>
<input type=search value="private-input"><select aria-label="Language">
<option>English</option><option value="internal">French</option></select>
<details><summary>More</summary>Revealed</details>
<p>Authorization: Bearer example</p><p>Normal text</p>
<div style="height:1600px"></div>"""
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=which("chromium"))
    page = browser.new_page(viewport={"width":390,"height":700}, service_workers="block")
    # An intercepted redirect need not trigger a second Playwright route.
    # Exercise Chromium redirect semantics on a loopback-only synthetic server.
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    from threading import Thread
    class Fixture(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path=='/start':
                from time import sleep
                sleep(.1)
                self.send_response(302)
                self.send_header('Location','/guide')
            else:
                self.send_response(200)
            self.end_headers()
        def log_message(self,*args): pass
    with ThreadingHTTPServer(('127.0.0.1',0),Fixture) as server:
        Thread(target=server.serve_forever,daemon=True).start()
        try:
            page.goto('http://127.0.0.1:%d/start'%server.server_port)
            assert page.url.endswith('/guide')
        finally:
            server.shutdown()
    page.route("**/*",lambda r:r.fulfill(content_type="text/html",body=markup))
    page.goto("https://fixture.example/guide")
    page.set_default_timeout(4000)
    epoch=0
    def run(action='inspect',commit=False,**data):
        global epoch
        epoch+=1
        return page.evaluate(script,dict(epoch=epoch,action=action,input=data,commit=commit))
    def ref(kind):
        return next(e['ref'] for e in run()['elements'] if e['kind']==kind)
    first=run()
    assert [e['kind'] for e in first['elements']]==['link','search','select','disclosure'],first
    assert 'Normal text' in first['text']
    for hidden in ('Covered','private-input','Bearer','internal','Revealed'):
        assert hidden not in json.dumps(first),hidden
    print('PASS redirect, visibility, occlusion, output minimization')
    old=ref('link')
    page.evaluate("history.pushState({}, '', '/route')")
    assert run('click',True,ref=old)['error']=='stale_ref'
    old=ref('search')
    page.evaluate("setTimeout(()=>document.querySelectorAll('p')[1].append('delayed'),20)")
    page.wait_for_function("document.body.innerText.includes('delayed')")
    assert run('fill',True,ref=old,text='wrong')['error']=='stale_ref'
    assert 'delayed' in run()['text']
    print('PASS SPA, delayed content, mutation during pointer motion')
    box=ref('search')
    pos=run('fill',ref=box,text='guide')
    assert page.evaluate("p=>document.elementFromPoint(p.x*innerWidth,p.y*innerHeight).type",pos)=='search'
    run('fill',True,ref=box,text='guide')
    assert page.locator('input').input_value()=='guide'
    assert run('fill',True,ref=box,text='wrong')['error']=='stale_ref'
    choice=ref('select')
    assert run('select',True,ref=choice,values=['internal'])['error']=='invalid_option'
    run('select_option',True,ref=choice,values=['French'])
    assert page.locator('select').input_value()=='internal'
    run('click',True,ref=ref('disclosure'))
    assert 'Revealed' in run()['text']
    print('PASS coordinates, input, exact label selection, disclosure')
    page.evaluate("window.addEventListener('scroll',()=>document.body.append('lazy-loaded'),{once:true})")
    page.evaluate("window.addEventListener('scrollend',()=>window.scrolled=true,{once:true})")
    run('scroll',True,direction='down')
    page.wait_for_function("window.scrolled && scrollY>100 && document.body.innerText.includes('lazy-loaded')")
    page.evaluate('window.scrollTo(0,0)')
    page.wait_for_function('scrollY===0')
    page.evaluate("document.body.insertAdjacentHTML('beforeend','<input type=password>')")
    assert run()=={'error':'protected_page'}
    page.evaluate("document.querySelector('input[type=password]').remove()")
    target=next(e for e in run()['elements'] if e['label']=='Read')
    dest=run('click',True,ref=target['ref'])['destination']
    assert dest=='https://fixture.example/next'
    page.goto(dest)
    page.wait_for_url('**/next')
    page.go_back()
    page.go_forward()
    assert page.url.endswith('/next')
    print('PASS lazy scroll, protected fields, link navigation and history')
    # Leave only a narrow painted edge, missing all five ordinary hit points.
    page.set_content("""<style>body{margin:0}a{display:block;width:200px;height:60px;
      background:linear-gradient(to right,black 10px,white 10px)}
      div{position:absolute;top:0;left:20px;width:180px;height:60px;background:white}</style>
      <a href="/edge" aria-label="Edge"></a><div></div>""")
    result=run()
    assert not result['elements'] and result['probe']
    import io
    from PIL import Image
    with Image.open(io.BytesIO(page.screenshot())) as im:
        edge=next(x for x in range(1,199) if im.getpixel((x-1,30))!=im.getpixel((x,30)))
    hinted=page.evaluate(script,dict(action='inspect',input={},epoch=500,hints=[[edge/390,30/700]]))
    target=hinted['elements'][0]
    assert target['label']=='Edge'
    assert run('click',ref=target['ref'])['x']==edge/390
    page.evaluate("document.querySelector('div').style.left='0'")
    assert run('click',True,ref=target['ref'])['error']=='stale_ref'
    blocked=page.evaluate(script,dict(action='inspect',input={},epoch=501,hints=[[edge/390,30/700]]))
    assert not blocked['elements']
    print('PASS screenshot edge, DOM hit verification, stale coordinate rejection')
    for raw in ('<label>验证码<input type=search></label>', '<input autocomplete="one-time-code">',
                '<input autocomplete="username">','<input name="captcha">','<input autocomplete="cc-number">'):
        page.set_content(raw)
        assert run()=={'error':'protected_page'}
    page.set_content('<p><span>Authorization:</span><span>private-content</span></p><p>Public</p>')
    assert run()['text'].strip()=='Public'
    print('PASS sensitive fields and split credential label suppression')
    page.set_content("""<div role=tablist><button role=tab aria-controls=one>Intro</button>
      <button role=tab aria-controls=two>Updates</button></div>
      <section role=tabpanel id=one>A page</section><section role=tabpanel id=two hidden>B page</section>
      <button hx-get="/docs?page=2" hx-target="#feed" hx-swap="beforeend">More</button>
      <button hx-get="//private.example/" hx-target="#feed">Outside</button>
      <button hx-get="/submit" hx-target="#feed">Bad</button>
      <section id=feed><p>First</p></section>""")
    tabs=run()['elements']
    assert [e['label'] for e in tabs]==['Intro','Updates','More'],tabs
    run('click',True,ref=tabs[1]['ref'])
    assert run('click',True,ref=tabs[0]['ref'])=={'error':'stale_ref'}
    assert 'B page' in run()['text'] and 'A page' not in run()['text']
    def begin():
        key=ref('fragment')
        assert run('click',True,ref=key)=={'fragment':'https://fixture.example/docs?page=2'}
        return key
    key=begin()
    page.evaluate("document.querySelector('#feed').append(' updated')")
    assert run('fragment',True,ref=key,html='<p>stale</p>')=={'error':'stale_ref'}
    assert run('fragment',True,ref=begin(),html='<input type=password>')=={'error':'protected_page'}
    outside=[]
    page.on('request',lambda req:outside.append(req.url))
    html="""<p onclick="alert(1)">Second<img src="https://outside.example/pixel"></p>
      <script>window.bad=1</script><p hidden>Private</p><a href="/send">no</a>"""
    key=begin()
    assert run('fragment',True,ref=key,html=html)=={'updated':True}
    assert run('fragment',True,ref=key,html=html)=={'error':'stale_ref'}
    page.wait_for_timeout(60)
    assert not outside and not page.evaluate('!!window.bad')
    assert page.locator('#feed p').all_text_contents()==['First','Second']
    assert not page.locator('#feed [onclick],#feed img').count()
    print('PASS tab navigation, late fragment rejection and inert append')
    page.evaluate("document.querySelector('[hx-get]').removeAttribute('hx-swap')")
    assert run('fragment',True,ref=begin(),html='<p>Replacement</p>')=={'updated':True}
    assert page.locator('#feed p').all_text_contents()==['Replacement']
    print('PASS in-place text replacement')
    page.set_content("""<a href="/docs"><svg width="40" height="40"><circle cx="20" cy="20" r="20"/></svg></a>
      <a href="/buy"><svg width="32" height="32"></svg></a>""")
    assert not run()['elements']
    icons=run('locate')
    assert len(icons['icons'])==1 and icons['elements'][0]['label']=='/docs',icons
    key=icons['elements'][0]['ref']
    assert run('click',ref=key)['x']>0
    page.evaluate("document.querySelector('a').href='/other'")
    assert run('click',True,ref=key)=={'error':'stale_ref'}
    page.evaluate("document.body.append(document.createElement('textarea'))")
    assert run('locate')=={'error':'protected_page'}
    print('PASS icon candidate geometry, changed link and form exclusion')
    page.set_content('<input type=search value="not-for-model"><p>Public page</p>')
    def handback():
        return page.evaluate(script,dict(action='inspect',input={},epoch=800,handback=True))
    assert handback()['text'].strip()=='Public page' and page.locator('input').input_value()==''
    page.set_content('<textarea>private</textarea>')
    assert handback()=={'error':'protected_page'}
    print('PASS handback resets public search and blocks private editors')
    # Reuse production CSP, including for the initial response body.
    import re
    kt=next((asset.parents[2]/'main/kotlin').rglob('BrowserPage.kt')).read_text()
    policy=re.search(r'"Content-Security-Policy" to "([^"]+)"',kt)[1]
    guarded=browser.new_page(service_workers='block')
    requests=[]
    def serve(route):
        requests.append(route.request.url)
        route.fulfill(content_type='text/html',headers={'Content-Security-Policy':policy},body="""
          <script>window.ran=true</script><script src="/script.js"></script>
          <iframe src="https://outside.example/frame"></iframe><img src="https://outside.example/pixel">
          <button onclick="window.ran=true">Test</button>""")
    guarded.route('**/*',serve)
    guarded.goto('https://guard.example/')
    guarded.locator('button').click()
    assert not guarded.evaluate('!!window.ran')
    assert requests==['https://guard.example/'],requests
    assert guarded.evaluate(script,dict(action='scroll',input={'direction':'up'},epoch=900))['edge']
    print('PASS production CSP blocks page scripts, handlers, frames and cross-site pixels')
    page.set_content("""<button type=button aria-controls=spec aria-expanded=false>Specifications</button>
      <section id=spec hidden><table><tr><td>Chip</td><td>M1</td></tr>
      </table></section><table><tr><td>Cookie:</td><td>hidden-value</td></tr></table>
      <a href="/docs">Guide</a><a href="/guide">Guide 2</a>""")
    key=ref('accordion')
    assert run('click',True,ref=key)['x']>0
    assert run('click',True,ref=key)['error']=='stale_ref'
    assert run(kind='rows')['rows']==[['Chip','M1']]
    assert "hidden-value" not in run()["text"]
    assert [e['label'] for e in run(kind='semantic',text='gUiDe')['elements']]==['Guide','Guide 2']
    print('PASS accordion, row grouping, sensitive row exclusion and ambiguous labels')
    page.set_content("""<a data-turbo-frame="news" href="/news?page=2">News</a>
      <turbo-frame id="news">Old</turbo-frame>""")
    def turbo():
        key=ref('fragment')
        assert run('click',True,ref=key)=={'fragment':'https://fixture.example/news?page=2','frame':'news'}
        return key
    for bad in ['<p>outside</p>', '<turbo-frame id=news><p>A</p></turbo-frame>'*2]:
        assert run('fragment',True,ref=turbo(),html=bad)=={'error':'fragment_blocked'}
    result=run('fragment',True,ref=turbo(),html='<p>outside</p><turbo-frame id=news><p>New</p></turbo-frame>')
    assert result=={'updated':True} and page.locator('turbo-frame').inner_text()=='New'
    print('PASS isolated Turbo frame selection, duplicate and absent frame rejection')
    page.set_content("""<a href="/docs"><i class="book" style="display:inline-block;width:32px;
        height:32px;background:linear-gradient(red,blue)"></i></a>""")
    icons=run('locate')
    assert len(icons['icons'])==1
    page.evaluate("document.querySelector('i').style.display='none'")
    assert run('click',True,ref=icons['elements'][0]['ref'])=={'error':'stale_ref'}
    print('PASS CSS icon capture candidate and stale action rejection')
    # Run the same readiness predicate that gates Android's URL commit.
    source = next((asset.parents[2] / 'main/kotlin').rglob('BrowserPage.kt')).read_text()
    predicate = source.split('view.evaluateJavascript("""',1)[1].split('"""',1)[0]
    probe = browser.new_page(service_workers='block')
    probe.route('**/*', lambda route: route.abort())
    probe.set_content('<body><img src="https://fixture.example/missing.png"></body>')
    assert not probe.evaluate(predicate)
    probe.set_content('<body>Static article<img src="https://fixture.example/missing.png"></body>')
    assert probe.evaluate(predicate)
    print('PASS empty document vs readable article after failed subresource')
    browser.close()
