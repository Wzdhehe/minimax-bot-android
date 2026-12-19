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
    browser.close()
