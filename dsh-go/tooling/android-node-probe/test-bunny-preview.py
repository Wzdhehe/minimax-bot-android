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

bundle, addon, wrapper = map(Path, sys.argv[1:])
program = r"""
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const [root, lib, source, db, desc, http, model] = process.argv.slice(1);
const require = createRequire(import.meta.url);
const module = {exports:{}}, addon = {exports:{}};
new Function('require','module','exports',fs.readFileSync(source,'utf8'))(require,module,module.exports);
process.dlopen(addon,lib);
const read = fs.readFileSync.bind(fs), write = fs.writeFileSync.bind(fs);
const files = {readSync(name){try{return read('/proc/self/cwd/'+name);}catch(e){if(e.code!=='ENOENT')throw e;}},
  replaceSync(name,bytes){write('/proc/self/cwd/'+name,bytes);return 'published';}};
const {installMobileFilesystem} = await import(pathToFileURL(root+'/filesystem.mjs'));
const filesystem = installMobileFilesystem({files, metadata:addon.exports.fdVfsMetadata, bunnyMetadata:addon.exports.bunnyFdVfsMetadata});
const {startMobileBotRuntime} = await import(pathToFileURL(root+'/runtime.mjs'));
const sockets = JSON.parse(http);
const controller = new AbortController();
const handle = await startMobileBotRuntime({descriptorFd:Number(desc),ownerUid:process.getuid(),dataFds:JSON.parse(db),
  addon:addon.exports, Database:module.exports,filesystem,
  connections:{next:()=>sockets.shift()??new Promise(()=>{}),cancel(){}},
  models:{open(id,payload){ if(JSON.parse(payload).modelId!=='worker')throw Error(); return Number(model); },cancel(){}},
  signal:controller.signal,onReady(){process.stdout.write('R');}});
process.stdin.once('data',async()=>{controller.abort(); await handle.close();process.exit(0);});
"""
with tempfile.TemporaryDirectory() as work:
    token = secrets.token_hex(32)
    descriptor = Path(work, 'descriptor')
    descriptor.write_text(json.dumps(dict(entryPath='/mbot-code/runtime.mjs', port=45123, token=token,
        pinCommit='787f87af8420e55fb7f3c51e254db696e6eb3ab2', broker=None, catalog=dict(
            providers=[dict(providerId='native', enabled=True, name='Test', models=['assistant','worker'],
                            apiFormat='openai-completions')], defaultProviderId='native', defaultModelId='assistant'))))
    descriptor.chmod(0o600)
    for first in (True, False):
        db = [os.open(Path(work, str(i)), os.O_CREAT | os.O_RDWR, 0o600) for i in range(8)]
        desc = os.open(descriptor, os.O_RDONLY)
        pairs = [socket.socketpair() for _ in range(15)]
        fds = [b.fileno() for a, b in pairs]
        child = subprocess.Popen(['node','--input-type=module','-e',program, *map(Path.resolve, (bundle,addon,wrapper)),
            json.dumps(db), str(desc), json.dumps(fds[:-1]), str(fds[-1])], cwd=work, env={'PATH':os.environ['PATH']},
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, pass_fds=(*db,desc,*fds))
        for fd in [*db,desc]:
            os.close(fd)
        for a,b in pairs:
            b.close()
            a.settimeout(8)
        peers = [a for a,b in pairs]
        provider = peers.pop()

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
            if first:
                assert not state['messages']
                space = request('bunny/space', dict(name='Example'))['id']
                for role, model in [('assistant','assistant'),('task','worker')]:
                    request('bunny/model',dict(role=role,providerId='native',modelId=model))
                provider.sendall(b'HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nX-Mbot-Broker-Protocol: 1\r\n\r\n'
                                 b'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\ndata: [DONE]\n\n')
                provider.shutdown(socket.SHUT_WR)
                request('bunny/send',dict(text='Hi', role='task', spaceId=space))
                import time
                for _ in range(6):
                    time.sleep(.08)
                    state = request('bunny/state')
                    if not state['active']:
                        break
                assert state.get('terminal') == 'completed', state.get('terminal')
            assert state['spaces'][0]['id'] == space
            assert state['assistant']['modelId'] == 'assistant' and state['task']['modelId'] == 'worker'
            assert [m['text'] for m in state['messages']] == ['Hi','Hello']
            child.stdin.write(b'q')
            child.stdin.flush()
            assert child.wait(timeout=5) == 0
        finally:
            if child.poll() is None:
                child.kill()
                child.wait()
            for a,b in pairs:
                a.close()
print('PASS: preview bundle JS, authenticated health, Space, two models, task stream and restart')
