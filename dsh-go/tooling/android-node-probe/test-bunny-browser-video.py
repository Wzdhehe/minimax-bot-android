# SPDX-License-Identifier: AGPL-3.0-only
"""Real Chromium + a disposable HTTPS course. No device or external service."""
import json, time, os, re, ssl, subprocess, tempfile, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from playwright.sync_api import sync_playwright

src = Path(__file__).resolve().parents[2] / 'app/android/app/src'
asset = (src/'bunny/assets/bunny-browser.js').read_text()
host = next((src/'main/kotlin').rglob('BrowserPage.kt')).read_text()
policy = re.search(r'"Content-Security-Policy" to "([^"]+)"', host)[1]
ranges = []

class Course(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def do_GET(self):
        if self.path == '/clip.webm':
            raw = clip
            start,end = 0,len(raw)-1
            header = self.headers.get('Range')
            if header:
                m = re.fullmatch(r'bytes=(\d+)-(\d*)',header)
                if not m or int(m[1])>end:
                    self.send_error(416)
                    return
                start,end = int(m[1]),min(int(m[2] or end),end)
                ranges.append(header)
            self.send_response(206 if header else 200)
            self.send_header('Content-Type','video/webm')
            self.send_header('Accept-Ranges','bytes')
            if header: self.send_header('Content-Range',f'bytes {start}-{end}/{len(raw)}')
            raw=raw[start:end+1]
        else:
            pages={'/':'<a href="/course">Course</a>', '/course':'<a href="/one">Chapter one</a>',
                   '/one':'<video controls src="/clip.webm"></video><a href="/two">Next chapter</a>',
                   '/two':'<h1>Chapter two</h1><video controls src="/clip.webm"></video>',
                   '/bad':'<video controls src="/missing"></video>',
                   '/private':'<input type=password><video controls src="/clip.webm"></video>'}
            if self.path not in pages:
                self.send_error(404)
                return
            raw=('<!doctype html><style>video,a{display:block;width:320px}</style>'+pages[self.path]).encode()
            self.send_response(200)
            self.send_header('Content-Type','text/html')
            self.send_header('Content-Security-Policy',policy)
        self.send_header('Cache-Control','no-store')
        self.send_header('Content-Length',str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

with tempfile.TemporaryDirectory() as directory, sync_playwright() as pw:
    root=Path(directory)
    def run(*args):
        subprocess.run(args,cwd=root,check=True,stderr=subprocess.PIPE)
    run('ffmpeg','-v','error','-f','lavfi','-i','testsrc2=s=320x180:r=24:d=2','-f','lavfi','-i','anullsrc=r=48000:cl=mono:d=2','-c:a','libopus','-c:v','libvpx','-threads','1','clip.webm')
    clip=(root/'clip.webm').read_bytes()
    run('openssl','req','-new','-x509','-nodes','-newkey','rsa:2048','-days','1','-subj','/CN=localhost',
        '-addext','subjectAltName=DNS:localhost','-keyout','key','-out','cert')
    # Trust only this temporary certificate in the fixture user's NSS database.
    for path in ['.pki/nssdb','.local/share/pki/nssdb']:
        db=root/path
        db.mkdir(parents=True)
        run('certutil','-N','-d','sql:'+str(db),'--empty-password')
        run('certutil','-A','-d','sql:'+str(db),'-t','P,,','-n','fixture','-i','cert')
    ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(root/'cert',root/'key')
    server=ThreadingHTTPServer(('127.0.0.1',0),Course)
    server.socket=ctx.wrap_socket(server.socket,server_side=True)
    threading.Thread(target=server.serve_forever,daemon=True).start()
    base=f'https://localhost:{server.server_port}'
    browser=pw.chromium.launch(args=['--autoplay-policy=user-gesture-required'],executable_path='/usr/bin/chromium',env={**os.environ,'HOME':directory,'XDG_DATA_HOME':directory+'/.local/share'})
    page=browser.new_page(service_workers='block')
    page.set_default_timeout(4000)
    cdp=page.context.new_cdp_session(page)
    epoch=0
    def wait(expression):
        for _ in range(80):
            if page.evaluate(expression): return
            time.sleep(0.05)
        raise AssertionError(expression)
    def command(action='inspect',ref=None,commit=False):
        global epoch
        epoch+=1
        return page.evaluate(asset,dict(epoch=epoch,action=action,input={'ref':ref} if ref else {},commit=commit,committed=page.url))
    def item(kind):
        return next(e for e in command()['elements'] if e['kind']==kind)
    def click():
        ref=item('link')['ref']
        page.goto(command('click',ref,True)['destination'])
    def control(op):
        ref=item('video')['ref']
        assert 'x' in command(op,ref)
        return command(op,ref,True)
    try:
        page.goto(base)
        click()
        click()
        assert page.url==base+'/one'
        wait("document.querySelector('video').readyState>=2")
        assert ranges and item('video')['media']['paused']
        page.evaluate("""() => {window.events=[]; for(const k of ['playing','pause','timeupdate','ended'])
            document.querySelector('video').addEventListener(k,()=>events.push(k))}""")
        control('play')
        wait("document.querySelector('video').currentTime>0.15")
        control('pause')
        paused=item('video')['media']
        assert paused['paused'] and 0<paused['currentTime']<2 and not paused['ended']
        control('play')
        wait("document.querySelector('video').ended")
        end=item('video')['media']
        assert end['ended'] and end['paused'] and end['currentTime']>paused['currentTime']
        assert set(page.evaluate('events'))=={'playing','timeupdate','pause','ended'}
        click()
        assert page.url==base+'/two' and 'Chapter two' in command()['text']
        assert item('video')['media']['paused']
        page.goto(base+'/bad')
        wait("!!document.querySelector('video').error")
        assert item('video')['media']['error']
        page.goto(base+'/private')
        assert command()=={'error':'protected_page'}
        for field in ['<input autocomplete=one-time-code>', '<img alt="CAPTCHA">',
                      '<form><button>Pay now</button></form>', '<input type=password>']:
            page.set_content('<p>Private details</p>'+field)
            for op in ['inspect','locate','play','fill']:
                assert command(op,'e1_1',True)=={'error':'protected_page'}, (field,op)
        # Fresh context, silent audio track and no prior gesture.
        page.close()
        page=browser.new_page(service_workers='block')
        cdp=page.context.new_cdp_session(page)
        page.goto(base+'/two')
        def passive(action,ref=None):
            global epoch
            epoch+=1
            payload=dict(epoch=epoch,action=action,input={'ref':ref} if ref else {},commit=True,committed=page.url)
            return cdp.send('Runtime.evaluate',{'expression':asset+'('+json.dumps(payload)+')',
                'userGesture':False,'returnByValue':True})['result']['value']
        old=passive('inspect')['elements'][0]['ref']
        assert passive('play',old)=={'requested':'play'}
        assert passive('play',old)=={'error':'stale_ref'}
        state=passive('inspect')['elements'][0]['media']
        assert state['paused'] and state['error']=='user_gesture_required',state
        # A real pointer gesture on the browser's native player, then a fresh inspection.
        page.locator('video').click(position={'x':150,'y':50})
        wait("document.querySelector('video').currentTime>0.1")
        epoch+=1
        resumed=page.evaluate(asset,dict(action='inspect',epoch=epoch,committed=page.url,input={},handback=True))
        media=resumed['elements'][0]['media']
        assert media['currentTime']>0 and not media['paused'] and media['error'] is None
        pause=re.search(r'"""(document.querySelectorAll[^\n]+?v=>v.pause\(\)\))"""',host)[1]
        page.evaluate(pause)
        assert item('video')['media']['paused']
        page.route('https://outside.invalid/**',lambda route:route.abort())
        page.set_content('<video controls src="https://outside.invalid/clip.webm"></video>')
        assert not command()['elements']
        page.close()
        assert page.is_closed()
        print('PASS TLS, Range, chapter selection, video playback, pause, progress, ended, next, failure, protected page, close')
    finally:
        browser.close()
        server.shutdown()
        server.server_close()
