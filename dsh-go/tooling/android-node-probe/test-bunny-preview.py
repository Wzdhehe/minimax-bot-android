#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Drive the actual preview server through socketpairs, never a TCP listener."""
import http.client
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import tempfile
import time

bundle, addon, wrapper = map(Path, sys.argv[1:])
program = r"""
const io = require('node:fs');
const [root, lib, wrapper, db, desc, http, model] = process.argv.slice(1);
const read = io.readFileSync.bind(io), write = io.writeFileSync.bind(io);
const sockets = JSON.parse(http), providers = JSON.parse(model);
const bindings = {
  mbot_product_bridge: {
    read(key) {
      const files = {runtime:'runtime.mjs',filesystem:'filesystem.mjs',resources:'resources.json'};
      return read(key === 'sqlite-wrapper' ? wrapper : root+'/'+files[key]);
    },
    waitForStop:()=>new Promise(resolve=>process.stdin.once('data',resolve)),
    ready(){ process.stdout.write('R'); return true; },
    failed(phase){ process.stderr.write(phase); },
  },
  mbot_files_bridge: {
    readSync(name){try{return read('/proc/self/cwd/'+name);}catch(e){if(e.code!=='ENOENT')throw e;}},
    replaceSync(name,bytes){write('/proc/self/cwd/'+name,bytes);return 'published';},
  },
  mbot_bot_ingress:{next:()=>sockets.shift()??new Promise(()=>{}),cancel(){}},
  mbot_model_bridge:{open(id,payload){
    const {modelId, providerId} = JSON.parse(payload);
    if(providerId!=='native' || modelId!==['assistant','assistant','worker','assistant','assistant','assistant'][6-providers.length])throw Error();
    return providers.shift();
  },cancel(){}},
  mbot_snapshots_bridge:{},
};
const original = process._linkedBinding.bind(process);
process._linkedBinding = name=>bindings[name]??original(name);
process.argv = ['node',desc,String(process.getuid()),lib,...JSON.parse(db).map(String)];
""" + (Path(__file__).resolve().parents[2] / 'runtime/native-node/bootstrap.cjs').read_text(encoding='utf8')
with tempfile.TemporaryDirectory() as work:
    token = secrets.token_hex(32)
    descriptor = Path(work, 'descriptor')
    Path(work, 'libmbot_sqlite_probe.so').symlink_to(addon.resolve())
    for step in range(3):
        descriptor.write_text(json.dumps(dict(entryPath='/mbot-code/runtime.mjs', port=45123, token=token,
        pinCommit='787f87af8420e55fb7f3c51e254db696e6eb3ab2', broker=None, catalog=dict(
            providers=[] if not step else [dict(providerId='native', enabled=True, name='Test', models=['assistant','worker'],
                            apiFormat='anthropic-messages')]))))
        descriptor.chmod(0o600)
        db = [os.open(Path(work, str(i)), os.O_CREAT | os.O_RDWR, 0o600) for i in range(8)]
        desc = os.open(descriptor, os.O_RDONLY)
        pairs = [socket.socketpair() for _ in range(50)]
        fds = [b.fileno() for a, b in pairs]
        child = subprocess.Popen(['node','-e',program, *map(Path.resolve, (bundle,Path(work),wrapper)),
            json.dumps(db), str(desc), json.dumps(fds[:-6]), json.dumps(fds[-6:])], cwd=work, env={'PATH':os.environ['PATH']},
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, pass_fds=(*db,desc,*fds))
        for fd in [*db,desc]:
            os.close(fd)
        for a,b in pairs:
            b.close()
            a.settimeout(8)
        peers = [a for a,b in pairs]
        providers = peers[-6:]

        def request(path, body=None, anonymous=False):
            with peers.pop(0) as conn:
                method = 'GET' if body is None else 'POST'
                auth = '' if anonymous else 'Authorization: Bearer ' + token + '\r\n'
                data = b'' if body is None else json.dumps(body).encode()
                conn.sendall((f'{method} /{path} HTTP/1.1\r\nHost: 127.0.0.1:45123\r\n{auth}'
                              f'Content-Type: application/json\r\nContent-Length: {len(data)}\r\nConnection: close\r\n\r\n').encode()+data)
                reply = http.client.HTTPResponse(conn)
                reply.begin()
                assert reply.status == (403 if anonymous else 200), (path, reply.status)
                return json.loads(reply.read())

        try:
            assert child.stdout.read(1) == b'R'
            request('api/state', anonymous=True)
            request('api/state')
            state = request('bunny/state')
            if step == 0:
                assert state['models'] == [] and not state['assistant'] and not state['task']
            if step == 1:
                assert not state['messages'] and not state['assistant']

                for role, model in [('assistant','assistant'),('task','worker')]:
                    request('bunny/model', dict(role=role, providerId='native', modelId=model))

                def response(text, finish=True):
                    provider = providers.pop(0)
                    provider.sendall(b'HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nX-Mbot-Broker-Protocol: 1\r\n\r\n'
                                     b'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"' +
                                     text.encode() + b'"}}\n\n')
                    if finish:
                        provider.sendall(b'data: {"type":"message_stop"}\n\ndata: [DONE]\n\n')
                        provider.shutdown(socket.SHUT_WR)

                def wait_for(status):
                    for _ in range(15):
                        time.sleep(.05)
                        state = request('bunny/state')
                        if not state['active']:
                            break
                    assert state.get('terminal') == status, state.get('terminal')
                    return state

                response('OK')
                assert request('bunny/test', dict(providerId='native', modelId='assistant'))['ok']
                def action(name, args):
                    provider = providers.pop(0)
                    event = dict(type='content_block_start', content_block=dict(type='tool_use', name=name, input=args))
                    provider.sendall(b'HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nX-Mbot-Broker-Protocol: 1\r\n\r\ndata: ' +
                                     json.dumps(event).encode()+b'\n\ndata: [DONE]\n\n')
                    provider.shutdown(socket.SHUT_WR)
                action('background_task', dict(prompt='Do this'))
                response('Hello')
                request('bunny/send', dict(text='Hi'))
                wait_for('completed')
                response('partial', False)
                turn = request('bunny/send', dict(text='Cancel'))
                for _ in range(10):
                    time.sleep(.05)
                    active = request('bunny/progress')['active']
                    if active and active['read']:
                        break
                assert active['read'] and 'partial' not in active
                request('bunny/stop', turn)
                wait_for('aborted')
                response('Next')
                request('bunny/send', dict(text='Continue', quote=dict(role='assistant',text='Hello')))
                state = wait_for('completed')
                action('ask_user', dict(steps=[dict(question='Which?',options=[dict(label='One')])]))
                request('bunny/send', dict(text='Ask'))
                row = wait_for('completed')['messages'][-1]
                assert row['ask']['steps'][0]['question'] == 'Which?'
                request('bunny/skip', dict(askId=row['id']))
                state = request('bunny/state')
            if step:
                assert state['messages'][-1]['ask']['status'] == 'skipped'
                assert state['messages'][0]['read'] and state['messages'][3]['quote']['text'] == 'Hello'
                assert state['assistant']['modelId'] == 'assistant' and state['task']['modelId'] == 'worker'
                assert [m['text'] for m in state['messages']] == ['Hi','Hello','Cancel','Continue','Next','Ask','Which?']
            child.stdin.write(b'q')
            child.stdin.flush()
            assert child.wait(timeout=5) == 0
        finally:
            if child.poll() is None:
                child.kill()
                child.wait()
            for a,b in pairs:
                a.close()
print('PASS: Android bootstrap on Linux, empty catalog, probe, delegation, read, quote, Ask, stop, next, restart')
