#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Drive the actual preview server through socketpairs, never a TCP listener."""
import base64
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
model_ids = ['assistant'] * 25 + ['worker'] * 6
program = r"""
const io = require('node:fs');
const [root, lib, wrapper, db, desc, http, model, control] = process.argv.slice(1);
const read = io.readFileSync.bind(io), write = io.writeFileSync.bind(io);
let expectedWebResult;
const sockets = JSON.parse(http), providers = JSON.parse(model);
const modelIds = __MODEL_IDS__;
// The Android owner grants one connection per request. Pre-opened
// descriptors are inert until the Python client signals a request.
const readGrant = io.read.bind(io);
function nextGrant() {
  return new Promise((resolve, reject) => {
    readGrant(Number(control), Buffer.alloc(1), 0, 1, null, (error, count) => {
      if (!error && count === 0) return;
      if (error || count !== 1 || !sockets.length) reject(error ?? Error('grant_missing'));
      else resolve(sockets.shift());
    });
  });
}
const fileId = 'lf_test_1234567890';
let lease, readOnce = false;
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
    bunnyPluginBinding() { return 'local|fixture'; },
    bunnyTaskGrant(command) {
      const [op, id, scope] = command.split('|');
      if (id !== fileId || !scope.endsWith(':follow-2')) throw Error('invalid_scope');
      if (op === 'start' && !lease) lease = scope;
      else if (op === 'finish' && lease === scope && readOnce) {
        lease = null;
        write('grant-ended', 'ok');
      } else throw Error('invalid_transition');
      return 'ok';
    },
    bunnyInfo(id) {
      if (!lease || id !== fileId) throw Error('local_file_revoked');
      return { size: 5368709120, seekable: true };
    },
    bunnyRead(id, offset, length) {
      if (!lease || id !== fileId || offset !== 5368709112 || length !== 8 || readOnce) throw Error('invalid_read');
      readOnce = true;
      return Buffer.from('taildata');
    },
    readSync(name){try{return read('/proc/self/cwd/'+name);}catch(e){if(e.code!=='ENOENT')throw e;}},
    replaceSync(name,bytes){write('/proc/self/cwd/'+name,bytes);return 'published';},
  },
  mbot_bot_ingress:{next:nextGrant,cancel(){}},
  mbot_model_bridge:{open(id,payload){
    const {modelId, providerId} = JSON.parse(payload);
    const {web} = JSON.parse(payload);
    // The Linux fixture has no Android accessibility host or extra model FD.
    if (web?.browser === 'status') throw Error('browser_unavailable');
    if (web?.phone === 'status' && Object.keys(web).length === 1) throw Error('phone_unavailable');
    if (web?.mmx && (Object.keys(web).sort().join(',') !== 'approval,mmx,value' ||
        web.mmx !== 'image generate' || web.value !== 'Draw a red tree' || !web.approval.startsWith('perm_')))
      throw Error('invalid_mmx_envelope');
    if (web && !web.mmx && (Object.keys(JSON.parse(payload)).sort().join(',') !== 'modelId,providerId,web' ||
        !['{"query":"fixture-weather-7321"}','{"url":"https://example.org/page"}'].includes(JSON.stringify(web))))
      throw Error('invalid_web_envelope');
    if (expectedWebResult && !payload.includes(expectedWebResult)) throw Error('missing_web_result');
    expectedWebResult = web?.mmx ? 'mmx-00000000-' : web ? (web.query ? 'Public result' : 'Public page') : null;
    if (payload.includes('You are an isolated sub-agent') &&
        (payload.includes('background_task') || payload.includes('subagents') || payload.includes('Research ')))
      throw Error('child_scope');
    if (modelId==='worker' && payload.includes('left analysis') &&
        (!payload.includes('left answer') || !payload.includes('right answer'))) throw Error('missing_join');
    if (payload.includes('Verified ALPHA') && payload.includes('already executed') && !payload.includes('closed'))
      throw Error('closure_missing');
    if (payload.includes('Task operation not confirmed')) throw Error('closure_failed');
    if (payload.includes('Give the user a concise follow-up') &&
        (!payload.includes('leaf-evidence-789') || payload.includes('independent-parent-789') ||
         payload.includes('assignment_create'))) throw Error('bad_leaf_wake');
    const slot = modelIds.indexOf(modelId);
    if(providerId!=='native' || slot < 0) throw Error();
    const workers = modelIds.filter(id => id === 'worker').length;
    if (modelId === 'worker' && workers === 2 && (!lease || !payload.includes(fileId) ||
        !payload.includes('5368709120') || payload.includes('taildata'))) throw Error('invalid_reference');
    if (modelId === 'worker' && workers === 1 && (!readOnce || !payload.includes('taildata'))) throw Error('no_read');
    if (modelId === 'worker' && workers === 3) {
      if (!payload.includes('Task result') || !payload.includes('Check the file') ||
          !payload.includes('a.txt') || !payload.includes('hello')) throw Error('missing_task_input');
    }
    if (modelId === 'assistant' && payload.includes('Report the outcome')) {
      require('node:fs').writeFileSync('unexpected-report-summary', 'requested');
      throw Error('unexpected_report_summary');
    }
    modelIds.splice(slot, 1);
    return providers.splice(slot, 1)[0];
  },cancel(){}},
  mbot_snapshots_bridge:{},
};
const original = process._linkedBinding.bind(process);
process._linkedBinding = name=>bindings[name]??original(name);
process.argv = ['node',desc,String(process.getuid()),lib,...JSON.parse(db).map(String)];
""".replace('__MODEL_IDS__', json.dumps(model_ids)) + (Path(__file__).resolve().parents[2] / 'runtime/native-node/bootstrap.cjs').read_text(encoding='utf8')
with tempfile.TemporaryDirectory() as work:
    token = secrets.token_hex(32)
    descriptor = Path(work, 'descriptor')
    Path(work, 'libmbot_sqlite_probe.so').symlink_to(addon.resolve())
    inline_b64 = base64.b64encode(b'hello').decode()
    for step in ([15] if os.environ.get('BUNNY_HELPER_ONLY')=='1' else range(16)):
        descriptor.write_text(json.dumps(dict(entryPath='/mbot-code/runtime.mjs', port=45123, token=token,
        pinCommit='787f87af8420e55fb7f3c51e254db696e6eb3ab2', broker=None, catalog=dict(
            providers=[] if not step else [dict(providerId='native', enabled=True, name='Test', models=['assistant','worker'],
                            apiFormat='anthropic-messages')]))))
        descriptor.chmod(0o600)
        db = [os.open(Path(work, ('helpers-' if step==15 else '')+str(i)), os.O_CREAT | os.O_RDWR, 0o600) for i in range(8)]
        desc = os.open(descriptor, os.O_RDONLY)
        # Three worker sockets are reserved for attachment assertions.
        ids=model_ids+(['worker','worker'] if step == 12 else [])
        if step == 5:
            ids = ['assistant'] * 4 + ids
        fixture=program.replace(json.dumps(model_ids),json.dumps(ids))
        total_models = len(ids)
        pairs = [socket.socketpair() for _ in range(200 if step == 12 else 100)]
        # Step 5 exercises two extra approval turns, including replay refusals.
        if step == 5:
            pairs.extend(socket.socketpair() for _ in range(60))
        fds = [b.fileno() for a, b in pairs]
        grant, receiver = socket.socketpair()
        child = subprocess.Popen(['node','-e',fixture, *map(Path.resolve, (bundle,Path(work),wrapper)),
            json.dumps(db), str(desc), json.dumps(fds[:-total_models]), json.dumps(fds[-total_models:]), str(receiver.fileno())],
            cwd=work, env={'PATH':os.environ['PATH']}, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            pass_fds=(*db,desc,*fds,receiver.fileno()))
        receiver.close()
        for fd in [*db,desc]:
            os.close(fd)
        for a,b in pairs:
            b.close()
            a.settimeout(8)
        peers = [a for a,b in pairs]
        providers = peers[-total_models:]

        plugin_session = []
        def request(path, body=None, anonymous=False, expect=200):
            if path=='bunny/plugins' and body and body.get('op')!='binding' and not anonymous and 'pluginSession' not in body:
                if not plugin_session:
                    plugin_session.append(request(path,dict(op='binding'))['pluginSession'])
                body=dict(body,pluginSession=plugin_session[0])
            grant.sendall(b'g')
            with peers.pop(0) as conn:
                method = 'GET' if body is None else 'POST'
                auth = '' if anonymous else 'Authorization: Bearer ' + token + '\r\n'
                data = b'' if body is None else json.dumps(body).encode()
                conn.sendall((f'{method} /{path} HTTP/1.1\r\nHost: 127.0.0.1:45123\r\n{auth}'
                              f'Content-Type: application/json\r\nContent-Length: {len(data)}\r\nConnection: close\r\n\r\n').encode()+data)
                reply = http.client.HTTPResponse(conn)
                reply.begin()
                assert reply.status == (403 if anonymous else expect), (path, reply.status)
                return json.loads(reply.read())

        try:
            assert child.stdout.read(1) == b'R'
            request('api/state', anonymous=True)
            request('api/state')
            state = request('bunny/state')
            if step == 0:
                request('bunny/plugins',dict(op='list'),anonymous=True)
                skills=request('bunny/plugins',dict(op='skills'))['items']
                assert any(s['id']=='skill:code-review' and not s['enabled'] for s in skills)
                md=b'---\nname: smoke\ndescription: Mobile skill\n---\nBody from socket'
                invalid=base64.b64encode(md.replace(b"name: smoke", b"name: []")).decode()
                rejected=request("bunny/plugins",dict(op="install",kind="user",bytes=invalid))
                assert rejected==dict(pluginError="INVALID_SKILL"), rejected
                installed=request('bunny/plugins',dict(op='install',kind='user',bytes=base64.b64encode(md).decode()))
                assert installed==dict(id='skill:smoke'),installed
                request('bunny/plugins',dict(op='enable',id='skill:smoke',enabled=True))
            if step == 1:
                assert any(s['name']=='smoke' and s['enabled'] for s in request('bunny/plugins',dict(op='skills'))['items'])
                assert 'Body from socket' in request('bunny/plugins',dict(op='view',name='smoke'))['content']
                request('bunny/plugins',dict(op='delete',id='skill:smoke'))
            if step == 0:
                assert state['models'] == [] and not state['assistant'] and not state['task']
                saved=request('bunny/schedules',dict(op='manualSave',confirmed=True,requestId='manual-001',kind='reminder',prompt='test',timezone='Asia/Shanghai',scheduleType='cron',hour=10,minutes=15,weekday=2))
                assert saved['weekday']==2
                mirror=request('bunny/notifications',dict(online=False))['wake']
                assert mirror['nextAtMs']==saved['nextAtMs'] and mirror['networkAtMs'] is None,mirror
                request('bunny/schedules',dict(op='delete',id=saved['id'],version=saved['version']))
                assert request('bunny/notifications',dict(online=True,wake=True))['wake']['nextAtMs'] is None
                assert state['permission'] == 'default'
                assert request('bunny/files', dict(op='list')) == dict(folders=[], files=[])
                for op in ('create','edit','reschedule'):
                    assert request('bunny/schedules', dict(op=op, requestId='daily-01', kind='reminder', prompt='check results',
                              timezone='Asia/Shanghai', scheduleType='cron', hour=9, minutes=0), expect=409)['error']=='invalid_schedule'
                assert request('bunny/notifications', {}) == dict(events=[], pending=[])
                request('bunny/permission', dict(mode='auto'))
                assert request('bunny/permission', dict(mode='follow'), expect=409) == dict(error='preview_unavailable')
                assert request('bunny/state')['permission'] == 'auto'
            if step in (1, 3, 4, 5, 6, 8, 10, 11, 12, 13, 14, 15):
                if step == 15:
                    request('bunny/permission',dict(mode='auto'))
                    state=request('bunny/state')
                if step == 1:
                    # Foreground fixtures expect immediate task notifications.
                    initial=request('bunny/spaces',dict(op='list'))
                    assert initial['autoWake'] is True
                    request('bunny/spaces',dict(op='settings',slots=2,autoWake=False,
                        autoReview=False,revision=initial['revision']))
                    assert not state['messages'] and not state['assistant']
                    assert not request('bunny/schedules', dict(op='list'))['items']
                assert state['permission'] == 'auto'
                for role, model in [('assistant','assistant'),('task','worker')]:
                    request('bunny/model', dict(role=role, providerId='native', modelId=model))

                def raw(provider, events, finish=True):
                    data = b''.join(b'data: ' + json.dumps(e).encode() + b'\n\n' for e in events)
                    provider.sendall(b'HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nX-Mbot-Broker-Protocol: 1\r\n\r\n' + data)
                    if finish:
                        provider.sendall(b'data: {"type":"message_stop"}\n\ndata: [DONE]\n\n')
                        provider.shutdown(socket.SHUT_WR)

                def response(text, finish=True):
                    raw(providers.pop(0), [dict(type='content_block_delta', delta=dict(type='text_delta', text=text))], finish)

                def action(name, args, text=None, target=None):
                    events = []
                    if text is not None:
                        events += [
                            dict(type='content_block_start', content_block=dict(type='text', text='')),
                            dict(type='content_block_delta', delta=dict(type='text_delta', text=text)),
                            dict(type='content_block_stop'),
                        ]
                    events += [
                        dict(type='content_block_start', content_block=dict(type='tool_use', id='tool_1', name=name, input={})),
                        dict(type='content_block_delta', delta=dict(type='input_json_delta', partial_json=json.dumps(args))),
                        dict(type='content_block_stop'),
                    ]
                    raw(target if target is not None else providers.pop(0), events)

                def wait_for(status):
                    for _ in range(20):
                        time.sleep(.05)
                        current = request('bunny/state')
                        if not current['active']:
                            break
                    assert current.get('terminal') == status, current.get('terminal')
                    return current

            # preview:cases
            if step == 15:
                assert request('bunny/spaces',dict(op='list'))['autoWake']
                action('task',dict(agent_name='explore',prompt='offline comparison',description='check evidence'))
                response('Investigation pending')
                request('bunny/send',dict(text='independent-parent-789'))
                parent=wait_for('completed')
                assert parent['messages'][-1]['text']=='Investigation pending'
                assert request('bunny/progress')['helpers']
                response('Scoped result delivered')
                raw(providers[-6],[dict(type='content_block_delta',
                    delta=dict(type='text_delta',text='leaf-evidence-789'))])
                for _ in range(40):
                    time.sleep(.05)
                    rows=request('bunny/state')['messages']
                    if rows[-1]['text']=='Scoped result delivered': break
                assert [r['text'] for r in rows]==['independent-parent-789','Investigation pending','Scoped result delivered'],rows
                assert rows[-1]['role']=='assistant'
                assert not request('bunny/progress').get('helpers')
                print('PASS: detached leaf, main turn finished first, isolated automatic follow-up')
            if step == 11:
                def board(op='list', **args):
                    return request('bunny/spaces',dict(op=op,**args))
                request('bunny/model',dict(role='subagent',providerId='native',modelId='assistant',contextWindow=64000))
                assert request('bunny/state')['subagent']['contextWindow']==64000
                action('send_to_user',dict(content=['Starting the check'],end_turn=False),text='Do not display')
                request('bunny/send',dict(text='Check the current plan'))
                for _ in range(10):
                    time.sleep(.1)
                    progress=request('bunny/progress')['active']
                    if progress and progress.get('progress'): break
                assert progress and progress['progress']==1,progress
                assert request('bunny/state')['messages'][-1]['text']=='Starting the check'
                action('send_to_user',dict(content=['Checked','Ready'],end_turn=True))
                complete=wait_for('completed')
                assert [m['text'] for m in complete['messages'][-3:]]==['Starting the check','Checked','Ready']
                first=board()
                assert first['usage']['main']>=2 and 'wakeLimit' not in first
                assert first['slots']==2 and not first['autoReview']
                created=board('create',revision=first['revision'],name='Project A',goal='Public sources only')
                assert created['selected'] is None
                project=next(s['id'] for s in created['spaces'] if s['name']=='Project A')
                request('bunny/send',dict(text='Invalid project',dispatchProject='missing'),expect=409)
                brief=board('brief',id=project)
                assert brief['revision']==0 and len(brief['sections'])==7
                update=dict(op='saveBrief',id=project,revision=0,sections=[dict(heading='进展',content='Brief marker')])
                assert board(**update)['revision']==1
                request('bunny/spaces',update,expect=409)
                changed=board('edit',revision=created['revision'],id=project,name='Alpha',goal='Check evidence')
                assert any(t['id']==project and t['name']=='Alpha' for t in changed['spaces'])
                request('bunny/spaces',dict(op='select',revision=first['revision'],id=None),expect=409)
                for i in range(2):
                    action('assignment_create' if i else 'background_task',dict(prompt='Research '+str(i),doneWhen=['show the source' if i else 'Return the supplied label ALPHA verbatim']))
                    response('Assigned '+str(i))
                    request('bunny/send',dict(text='Please delegate research '+str(i),dispatchProject=project))
                    wait_for('completed')
                def projects():
                    return [t for t in board()['tasks'] if t.get('spaceId')==project]
                pair=projects()
                assert all('delegate research' in t['preview'] for t in pair), pair
                assert len(pair)==2 and all(t['state']=='running' for t in pair),pair
                # Two pipes remain open. Finish the second while the first is blocked.
                action('subagents',dict(prompts=['left analysis','right analysis']),target=providers[-5])
                def children():
                    return [c for t in pair for c in request('bunny/task',dict(sessionId=t['id']))['task']['children']]
                for _ in range(12):
                    time.sleep(.05)
                    group=children()
                    if len(group)==2 and all(c['status']=='running' for c in group): break
                assert len(group)==2 and all(c['status']=='running' and c['contextWindow']==64000 for c in group),group
                response('left answer')
                response('right answer')
                raw(providers[-4],[dict(type='content_block_delta',delta=dict(type='text_delta',text='Second answer'))])
                for _ in range(20):
                    time.sleep(.05)
                    if any(t['state']=='completed' for t in projects()): break
                pair=projects()
                assert sorted(t['state'] for t in pair)==['completed','running'],pair
                done=next(t['id'] for t in pair if t['state']=='completed')
                def detail():
                    return request('bunny/task',dict(sessionId=done))['task']
                result=detail()
                assert [c['result'] for c in result['children']]==['left answer','right answer']
                assert result['doneWhen']==['show the source'] and result['space']['name']=='Alpha'
                # Manual review must reject a model pass without observed sources.
                response(json.dumps(dict(verdict='pass',reason='Source present')))
                request('bunny/review',dict(sessionId=done,turnId=result['turnId']))
                for _ in range(20):
                    time.sleep(.05)
                    if detail()['review']['verdict']!='checking': break
                assert detail()['review']['verdict']=='uncertain',detail()
                response(json.dumps(dict(verdict='revise',reason='Missing source')))
                request('bunny/review',dict(sessionId=done,turnId=result['turnId']))
                for _ in range(20):
                    time.sleep(.05)
                    if detail()['review']['verdict']!='checking': break
                assert detail()['review']['verdict']=='revise',detail()
                assert first['autoWake'] is False
                waking=board('settings',slots=3,autoReview=True,autoWake=True,revision=changed['revision'])
                response(json.dumps(dict(verdict='pass',reason='Exact label returned')))
                raw(providers[-6],[dict(type='content_block_delta',delta=dict(type='text_delta',text='ALPHA'))])
                other=next(t['id'] for t in pair if t['id']!=done)
                for _ in range(20):
                    time.sleep(.05)
                    v=request('bunny/task',dict(sessionId=other))['task'].get('review')
                    if v and v['verdict']=='pass': break
                assert v and v['verdict']=='pass',v
                response('Chief checked ALPHA')
                time.sleep(2.5)
                assert request('bunny/task/inbox')['reports']['replies']==1
                assert any(m.get('chiefReply')=='Chief checked ALPHA' for m in request('bunny/state')['messages'])
                board('settings',slots=3,autoReview=True,autoWake=False,revision=waking['revision'])
                action('session_list',{})
                action('session_get',dict(sessionId=other))
                action('session_messages',dict(sessionId=other))
                action('assignment_claim_verdict',dict(session_id=other))
                action('assignment_summary',dict(sessionId=other,summary='Verified ALPHA'))
                request('bunny/send',dict(text='Check the completed work and close it',dispatchProject=project))
                row=wait_for('completed')['messages'][-1]
                card=row['ask']['permission']
                assert card['action']=='assignment_summary'
                decision=dict(text='Allow',askId=row['id'],permission=dict(decision='allow',
                    **{k:card[k] for k in ('schemaVersion','requestId','digest','targetVersion')}))
                response('Accepted')
                request('bunny/send',decision)
                wait_for('completed')
                request('bunny/send',decision,expect=409)
                # Completed tasks refresh the brief before the model proposes an edit.
                before=board('brief',id=project)
                assert before['revision']>1 and before['sections']['进展'].splitlines()[0]=='Brief marker'
                action('bunny_task_space_context_read',dict(space_id=project))
                action('bunny_task_space_context_write',dict(space_id=project,revision=before['revision'],end_turn=True,
                    sections=[dict(heading='约定',content='Keep source links')]))
                request('bunny/send',dict(text='Keep source links in this matter'))
                row=wait_for('completed')['messages'][-1]
                card=row['ask']['permission']
                assert card['action']=='bunny_task_space_context_write'
                assert board('brief',id=project)==before
                decision=dict(text='Allow',askId=row['id'],permission=dict(decision='allow',
                    **{k:card[k] for k in ('schemaVersion','requestId','digest','targetVersion')}))
                request('bunny/send',decision)
                wait_for('completed')
                after=board('brief',id=project)
                assert after['revision']==before['revision']+1 and after['sections']['约定']=='Keep source links'
            if step == 13:
                # Crash only after the next worker stream starts following a completed local read.
                before=request('bunny/spaces',dict(op='list'))
                request('bunny/spaces',dict(op='settings',slots=2,autoReview=False,autoWake=True,
                        autoRework=False,revision=before['revision']))
                action('list_deliverables',{},target=providers[-6])
                raw(providers[-5],[dict(type='content_block_delta',
                    delta=dict(type='thinking_delta',thinking='restart-boundary'))],False)
                request('bunny/task/append',dict(sessionId=sid,text='Review available files only',requestId='checkpoint-test'))
                for _ in range(80):
                    time.sleep(.05)
                    current=request('bunny/task',dict(sessionId=sid))
                    if (current.get('liveThinking') or {}).get('text')=='restart-boundary': break
                assert (current.get('liveThinking') or {}).get('text')=='restart-boundary',current['task']['state']
                child.kill()
                child.wait(timeout=5)
                continue
            if step == 14:
                raw(providers[-6],[dict(type='content_block_delta',
                    delta=dict(type='text_delta',text='Read-only recovery verified'))])
                for _ in range(80):
                    time.sleep(.05)
                    current=request('bunny/task',dict(sessionId=sid))
                    if current['task']['state']=='completed': break
                assert current['task']['state']=='completed',current['task']['state']
                assert any(e['payload'].get('text')=='Read-only recovery verified' for e in current['events'])
                assert sum(e['payload'].get('text')=='Review available files only' for e in current['events'])==1
                assert sum(e['payload'].get('kind')=='system_recovery' for e in current['events'])==1
                assert current['task']['harnessUsage'][0]['calls']>=2
            if step == 12:
                restored=request('bunny/spaces',dict(op='list'))
                assert request('bunny/state')['subagent']['contextWindow']==64000
                request('bunny/model',dict(role='subagent',inherit=True))
                assert request('bunny/state')['subagent'] is None
                assert restored['usage']['wake']==1 and restored['usage']['autoReview']>=1, restored['usage']
                saved=request('bunny/spaces',dict(op='brief',id=project))
                assert saved['sections']==after['sections']
                assert saved['sections']['进展'].splitlines()[0]=='Brief marker'
                hit=request('bunny/recall',dict(op='list',space=project,query='delegate research'))
                assert hit['items'] and all(i['space']==project for i in hit['items'])
                assert request('bunny/spaces',dict(op='fresh',id=None,revision=restored['revision']))['boundary']>0
                assert restored['selected'] is None and restored['slots']==3 and restored['autoReview']
                response('A new segment')
                request('bunny/send',dict(text='Start again'))
                segment=wait_for('completed')['messages']
                assert segment[-2].get('segmentStart') and segment[-1]['text']=='A new segment'
                request('bunny/recall',dict(op='reaction',id=segment[-1]['id'],value='👍'))
                assert request('bunny/state')['messages'][-1]['reaction']=='👍'
                assert request('bunny/task',dict(sessionId=done))['task']['review']['verdict']=='revise'
                sidebar=lambda: request('bunny/tasks',dict(sidebar=True,archiveDays=0))
                assert sidebar()['projects'][0]['id']==project and done not in [t['sessionId'] for t in sidebar()['tasks']],sidebar()
                board('move',sessionId=done,id=None,revision=restored['revision'],**{'from':project})
                moved=next(t for t in sidebar()['tasks'] if t['sessionId']==done)
                assert moved['sessionId']==done
                board('move',sessionId=done,id=project,revision=restored['revision'],**{'from':moved['worklineId']})
                assert done not in [t['sessionId'] for t in sidebar()['tasks']]
                cleared=request('bunny/spaces',dict(op='select',id=None,revision=restored['revision']))
                assert cleared['selected'] is None
                options=request('bunny/spaces',dict(op='settings',slots=0,autoReview=True,
                    autoRework=True,childLimit=1,revision=cleared['revision']))
                assert options['slots']==0 and options['childLimit']==1 and options['autoRework']
                action('background_task',dict(prompt='Review corrections',doneWhen=['provide corrections']))
                response('Assigned review corrections')
                request('bunny/send',dict(text='Please delegate corrections to a new task'))
                wait_for('completed')
                sid, = [t['id'] for t in request('bunny/spaces',dict(op='list'))['tasks'] if t['state']=='running']
                for index,reason in enumerate(['Check arithmetic again','Check dates','Stop after this review']):
                    response(json.dumps(dict(verdict='pass' if index==2 else 'revise',reason=reason)))
                    raw(providers[-8+index],[dict(type='content_block_delta',
                        delta=dict(type='text_delta',text='Revision '+str(index)))])
                for _ in range(30):
                    time.sleep(.05)
                    page=request('bunny/task',dict(sessionId=sid))
                    if (page['task'].get('review') or {}).get('reason')=='Stop after this review': break
                assert (page['task'].get('review') or {}).get('reason')=='Stop after this review',page
                time.sleep(.2)
                final=request('bunny/task',dict(sessionId=sid))
                assert final['task']['state']=='completed',final
                assert sum(e['type']=='message.user' and 'Bunny 自动返工' in e['payload']['text']
                           for e in final['events'])==2, final
                # Chief V2. Local SSE only. Exercise the original SQLite
                # repository and scheduler through approval, stop and handoff.
                board('settings',slots=2,autoReview=False,autoWake=False,revision=options['revision'])
                action('assignment_create',dict(prompt='Check inventory',done_when=['state the result']))
                response('Assigned')
                request('bunny/send',dict(text='Delegate inventory',dispatchProject=project))
                wait_for('completed')
                def running_inventory():
                    for _ in range(40):
                        current=[r['id'] for r in projects() if r['state']=='running']
                        if len(current)==1:return current[0]
                        time.sleep(.05)
                    raise AssertionError((projects(),request('bunny/state')['messages'][-1]))
                old=running_inventory()
                snapshot=request('bunny/task',dict(sessionId=old))['task']
                request('bunny/task/stop',dict(sessionId=old,version=snapshot['interruptVersion'],advance=False))
                assert request('bunny/task',dict(sessionId=old))['task']['state']=='stopped'
                def confirm_chief(tool,args):
                    action(tool,args)
                    request('bunny/send',dict(text='Please continue inventory',dispatchProject=project))
                    row=wait_for('completed')['messages'][-1]
                    card=row['ask']['permission']
                    assert card['action']==tool and card['risk']=='high'
                    decision=dict(text='Allow',askId=row['id'],permission=dict(decision='allow',
                        **{k:card[k] for k in ('schemaVersion','requestId','digest','targetVersion')}))
                    response('Acknowledged')
                    request('bunny/send',decision)
                    wait_for('completed')
                    request('bunny/send',decision,expect=409)
                confirm_chief('session_send',dict(session_id=old,content='Check count only'))
                assert request('bunny/task',dict(sessionId=old))['task']['state']=='stopped'
                confirm_chief('assignment_create',dict(takes_over=old,prompt='Check remaining inventory'))
                successor=running_inventory()
                assert successor!=old and request('bunny/task',dict(sessionId=old))['task']['state']=='cancelled'
                assert request('bunny/task',dict(sessionId=successor))['task']['doneWhen']==['state the result']
                raw(providers[-4],[dict(type='content_block_delta',delta=dict(type='text_delta',text='Inventory verified'))])
                for _ in range(30):
                    time.sleep(.05)
                    if request('bunny/task',dict(sessionId=successor))['task']['state']=='completed': break
                else: raise AssertionError('successor did not finish')
            if step == 10:
                # Hold a real worker stream open, queue another message and
                # interrupt only the old turn. Keep the original session ID.
                def task_state():
                    return request('bunny/task',dict(sessionId=session))['task']
                def worker(index, text, finish=True):
                    raw(providers[index],[dict(type='content_block_delta',delta=dict(type='text_delta',text=text))],finish)
                def thought(text):
                    return dict(type='content_block_delta',delta=dict(type='thinking_delta',thinking=text))
                raw(providers[-6],[thought('Checking token=example')],False)
                request('bunny/task/append',dict(sessionId=session,text='Start again',requestId='start-again'))
                time.sleep(.25)
                before=task_state()
                assert before['state']=='running',before
                live=request('bunny/task',dict(sessionId=session))
                assert live['liveThinking']['text']=='Checking token=[redacted]',live.get('liveThinking')
                providers[-6].sendall(b'data: '+json.dumps(thought(' next')).encode()+b'\n\n')
                time.sleep(.1)
                update=request('bunny/task',dict(sessionId=session,afterSeq=live['nextCursor']))
                assert update['liveThinking']['text']=='Checking token=[redacted] next'
                assert not update['events'] and update['nextCursor']==live['nextCursor']
                request('bunny/task/append',dict(sessionId=session,text='New direction',requestId='steer'))
                current=task_state()
                assert current['queuedMessages']==['New direction'], current
                def stop(snapshot,advance=False,expect=200):
                    return request('bunny/task/stop',dict(sessionId=session,version=snapshot['interruptVersion'],
                                   advance=advance),expect=expect)
                assert stop(before,expect=409)['error']=='version_conflict'
                worker(-5,'Following new direction',False)
                stop(current,True)
                # Finish the in-flight stream. Its stale text must not settle this turn.
                stale=dict(type='content_block_delta',delta=dict(type='text_delta',text='obsolete direction'))
                providers[-6].sendall(b'data: '+json.dumps(stale).encode()+b'\n\ndata: {"type":"message_stop"}\n\ndata: [DONE]\n\n')
                providers[-6].shutdown(socket.SHUT_WR)
                time.sleep(.25)
                next_turn=task_state()
                assert 'liveThinking' not in request('bunny/task',dict(sessionId=session))
                assert next_turn['state']=='running' and next_turn['turnId']==before['turnId'],next_turn
                assert next_turn['queuedMessages']==[]
                observed=request('bunny/task',dict(sessionId=session))['events']
                assert sum(e['payload'].get('kind')=='steering' and e['payload'].get('text')=='New direction' for e in observed)==1,observed
                assert not any(e['payload'].get('text')=='obsolete direction' for e in observed)
                assert stop(current,True,409)['error']=='version_conflict'
                stop(next_turn)
                assert task_state()['state']=='stopped'
                worker(-4,'Resumed normally')
                request('bunny/task/append',dict(sessionId=session,text='Continue here',requestId='same-session'))
                for _ in range(20):
                    time.sleep(.1)
                    if task_state()['state']=='completed': break
                else: raise AssertionError(task_state())
                events=request('bunny/task',dict(sessionId=session))['events']
                assert any(e['payload'].get('text')=='Resumed normally' for e in events)
                request('bunny/task/inbox')
                def clear(scope):
                    plan=request('bunny/recall',dict(op='clearPreview',scope=scope))
                    assert plan['messages']>0
                    receipt=request('bunny/recall',dict(op='clearHistory',scope=scope,token=plan['token']))
                    assert receipt['messages']==plan['messages']
                clear('tasks')
                assert not request('bunny/task',dict(sessionId=session))['events']
                assert request('bunny/state')['messages']
                clear('main')
                assert not request('bunny/state')['messages']
                assert request('bunny/files',dict(op='list'))['folders']
                assert request('bunny/files',dict(op='retention'))['days']==0
                assert request('bunny/files',dict(op='setRetention',days=7))['days']==7

            if step in (8, 9):
                def recall(op='list', **params):
                    return request('bunny/recall',dict(op=op,**params))
                result = recall(query='Cancel',scope='main')['items']
                if step == 8:
                    item, = result
                    assert item['state'] == 'outside', item
                    source_id = item['message_id']
                    assert recall('read',message_id=source_id)['item']['text']=='Cancel'
                    assert recall(scope='tasks',query='Task result')['items']
                    assert recall(role='report',query='completed')['items']
                    assert recall(file=True,query='a.txt')['items']
                    assert recall(file=True,query='joke3.txt')['items']
                    assert recall(query='Which?',scope='main')['items'][0]['lock']=='card'
                    action('conversation_search',dict(query='Cancel'))
                    action('conversation_read',dict(message_id=source_id))
                    response('Previous request [1]')
                    request('bunny/send', dict(text='What was the earlier request?'))
                    answer=wait_for('completed')['messages'][-1]
                    assert answer.get('historySources')==[source_id], answer
                    chat=next(n for n in request('bunny/notifications', {})['events'] if n['id']==answer['id'])
                    assert chat['kind']=='chat'
                    assert request('bunny/notifications', dict(chat,op='locate'))['message']['text']==answer['text']
                    assert request('bunny/notifications', dict(chat,op='locate',kind='mainAsk'))['message'] is None
                    original=next(r for r in recall(query='Hello',role='assistant')['items'] if r['snippet']=='Hello')
                    assert original['state']=='raw',original
                    draft=recall('preview',ids=[original['message_id']])
                    assert draft['quotes']==1
                    recall('delete',token=draft['token'])
                    asset=request('bunny/attachment',dict(op='begin',name='local.txt',mime='text/plain',size=5))['id']
                    request('bunny/attachment',dict(op='chunk',id=asset,data=inline_b64))
                    request('bunny/attachment',dict(op='finish',id=asset))
                    response('Saved locally')
                    request('bunny/send',dict(text='Local upload',file=dict(attachmentId=asset,name='local.txt',local=True)))
                    wait_for('completed')
                    uploaded=recall(query='Local upload')['items'][0]
                    draft=recall('preview',ids=[uploaded['message_id']])
                    assert draft['copies']==1 and draft['copyBytes']==5,draft
                    assert recall('delete',token=draft['copyToken'])==dict(deleted=1,copies=1)
                    assert not recall()['stats']['attachments']
                    live=request('bunny/files',dict(op='read',id=file_id))
                    request('bunny/files',dict(op='trashFile',id=file_id,version=live['version']))
                    request('bunny/files',dict(op='read',id=file_id),expect=409)
                    trashed,=request('bunny/files',dict(op='listTrash'))['items']
                    assert trashed['path']==live['path']
                    assert not recall(query='joke3.txt')['items']
                    ticket=recall('preview',ids=[source_id])['token']
                    assert recall('delete',token=ticket)==recall('delete',token=ticket)==dict(deleted=1)
                else:
                    assert not result
                    assert not recall()['stats']['attachments']
                    assert request('bunny/files',dict(op='listTrash'))['items']==[trashed]
                    request('bunny/files',dict(op='restoreTrash',id=trashed['id'],version=trashed['version']))
                    restored=request('bunny/files',dict(op='read',id=file_id))
                    assert restored['text']==live['text'] and restored['version']!=live['version']
                    assert recall(query='joke3.txt')['items']
                    request('bunny/files',dict(op='trashFile',id=file_id,version=restored['version']))
                    again,=request('bunny/files',dict(op='listTrash'))['items']
                    request('bunny/files',dict(op='purgeTrash',id=again['id'],version=again['version']))
                    assert not request('bunny/files',dict(op='listTrash'))['items']
                    assert all(r['snippet']!='Hello' for r in recall(query='Hello',role='assistant')['items'])
                    assert not any(r.get('quote',{}).get('text')=='Hello' for r in state['messages'])
                    request('bunny/recall',dict(op='read',message_id=source_id),expect=409)
                    assert recall(scope='tasks',query='Task result')['items']
            if step == 4:
                for kind in ('reminder','task'):
                    action('cron_create',dict(cron_name='Run '+kind,kind=kind,prompt='Check results',after='10m'))
                    request('bunny/send',dict(text='Schedule a '+kind+' in 10 minutes',timezone='UTC'))
                    row=wait_for('completed')['messages'][-1]
                    card=row['ask']['permission']
                    assert card['action']=='cron_create'
                    response('Scheduled')
                    request('bunny/send', dict(text='Allow',askId=row['id'],permission=dict(decision='allow',
                        **{k:card[k] for k in ('schemaVersion','requestId','digest','targetVersion')})))
                    wait_for('completed')
                action('ask_user', dict(steps=[dict(question='After restart?',options=[dict(label='Continue')])]))
                request('bunny/send', dict(text='Ask before restarting'))
                saved_ask = wait_for('completed')['messages'][-1]['id']
                assert any(n['id']==saved_ask for n in request('bunny/notifications', {})['pending'])
                raw(providers[-6], [dict(type='content_block_delta', delta=dict(type='text_delta', text='Task result'))])
                before = len(request('bunny/tasks')['tasks'])
                jobs=request('bunny/schedules',dict(op='list'))['items']
                assert len(jobs)==2
                for job in jobs:
                    result=request('bunny/schedules',dict(op='runNow',id=job['id'],version=job['version']))
                    if job['kind']=='task': target=result['lastSlotMs']
                    request('bunny/schedules',dict(op='runNow',id=job['id'],version=job['version']),expect=409)
                for _ in range(18):
                    time.sleep(1)
                    jobs = request('bunny/schedules', dict(op='list'))['items']
                    if all(j['disabled'] and j['status'] != 'dispatching' for j in jobs): break
                assert sorted(j['status'] for j in jobs) == ['reminded', 'submitted'], jobs
                scheduled = next(j['sessionId'] for j in jobs if j['kind']=='task')
                assert request('bunny/task', dict(sessionId=scheduled))['task']['scheduledAtMs'] == target
                assert len(request('bunny/tasks')['tasks']) == before + 1
                for _ in range(10):
                    notices = request('bunny/notifications', {})['events']
                    if any(n['kind']=='completed' and n['sessionId']==scheduled for n in notices): break
                    time.sleep(.3)
                else: raise AssertionError(notices)
                assert len([n for n in notices if n['kind']=='reminder']) == 1
                choices=request('bunny/schedules',dict(op='options'))
                assert any(s['id']==scheduled for s in choices['sessions']),choices
                assert choices['task']['modelId']=='worker'
            if step == 6:
                state = request('bunny/notes', dict(op='list'))
                assert not state['enabled']
                request('bunny/notes', dict(op='toggle', version=state['version'], enabled=True))
                action('remember', dict(op='save', key='format', text='Prefer Markdown'))
                request('bunny/send', dict(text='Remember I prefer Markdown'))
                card_row = wait_for('completed')['messages'][-1]
                card = card_row['ask']['permission']
                assert card['action'] == 'remember'
                assert not request('bunny/notes', dict(op='list'))['items']
                decision = dict(text='Allow', askId=card_row['id'], permission=dict(decision='allow',
                    **{k:card[k] for k in ('schemaVersion','requestId','digest','targetVersion')}))
                response('Saved')
                request('bunny/send', decision)
                wait_for('completed')
                request('bunny/send', decision, expect=409)
                state = request('bunny/notes', dict(op='list'))
                item, = state['items']
                assert item['text'] == 'Prefer Markdown'
                assert request('bunny/notes', dict(op='source', sourceId=item['sourceId'], version=state['version']))['text'] == 'Remember I prefer Markdown'
                action('work_ledger', dict(op='save', kind='constraint', key='format', text='CSV only'))
                request('bunny/send', dict(text='Use CSV only for this project'))
                row = wait_for('completed')['messages'][-1]
                card = row['ask']['permission']
                assert card['action'] == 'work_ledger'
                response('Saved')
                request('bunny/send', dict(text='Allow', askId=row['id'], permission=dict(decision='allow',
                    **{k:card[k] for k in ('schemaVersion','requestId','digest','targetVersion')})))
                wait_for('completed')
                response('Noted')
                request('bunny/send',dict(text='I prefer concise tables'))
                wait_for('completed')
                state=request('bunny/notes',dict(op='list'))
                scan=request('bunny/notes',dict(op='tidy',version=state['version']))
                # No idle classification consent. Even a sentence that looked
                # like a preference to V4 must not appear as a suggestion.
                assert not scan.get('semantic') and not scan['candidates']
                assert scan['items']==state['items']
            if step == 7:
                state = request('bunny/notes', dict(op='list'))
                assert not state['candidates']
                assert state['enabled']
                assert [item['text'] for item in state['items']] == ['CSV only','Prefer Markdown']
                request('bunny/notes', dict(op='delete', kind='memory', key='format', version=state['version']))
                request('bunny/notes', dict(op='save', kind='memory', key='format', text='stale', version=state['version']), expect=409)
            if step == 5:
                assert sorted(j['status'] for j in request('bunny/schedules', dict(op='list'))['items'])==['reminded','submitted']
                recovered = request('bunny/notifications', {})['pending']
                assert any(n['kind']=='mainAsk' and n['id']==saved_ask for n in recovered), recovered
                target=dict(next(n for n in recovered if n['id']==saved_ask),op='locate')
                assert request('bunny/notifications',target)['message']['ask']['status']=='pending'
                request('bunny/skip', dict(askId=saved_ask))
                assert request('bunny/notifications',target)['message'] is None
                assert not request('bunny/notifications', {})['pending']
                def propose(name, params):
                    action(name, params)
                    request('bunny/send', dict(text='Adjust my reminder', timezone='Asia/Shanghai'))
                    row = wait_for('completed')['messages'][-1]
                    card = row['ask']['permission']
                    assert card['action'] == name and card['risk'] == 'high'
                    assert 'undefined' not in row['ask']['steps'][0]['question']
                    return dict(text='Allow', askId=row['id'], permission=dict(decision='allow',
                        **{k:card[k] for k in ('schemaVersion','requestId','digest','targetVersion')}))

                def approve(decision):
                    response('Done')
                    request('bunny/send', decision)
                    wait_for('completed')
                    request('bunny/send', decision, expect=409)

                def plans():
                    return [j for j in request('bunny/schedules', dict(op='list'))['items']
                            if j.get('title') == 'Check mail']

                action('cron_read', dict(view='list'))
                decision = propose('cron_create', dict(cron_name='Check mail', prompt='Inbox',
                                    kind='reminder', schedule='0 9 * * *'))
                assert not plans()
                approve(decision)
                job, = plans()
                assert job['timezone'] == 'Asia/Shanghai' and job['schedule'] == '0 9 * * *'
                change = propose('cron_update', dict(cron_id=job['id'], schedule='0 10 * * 0'))
                assert plans()[0]['schedule'] == '0 9 * * *'
                approve(change)
                assert plans()[0]['schedule'] == '0 10 * * 0'
                assert plans()[0]['weekday'] == 0
                remove = propose('cron_delete', dict(cron_id=job['id']))
                request('bunny/schedules', dict(op='pause', id=job['id'], version=plans()[0]['version']))
                approve(remove)
                assert plans()[0]['status'] == 'paused'
                approve(propose('cron_update', dict(cron_id=job['id'], schedule='0 11 31 * *')))
                paused, = plans()
                assert paused['status'] == 'paused' and paused['schedule'] == '0 11 31 * *'
                assert paused['monthDay'] == 31 and 'weekday' not in paused
                assert paused['disabled'] and paused['nextAtMs'] is None
                approve(propose('cron_update', dict(cron_id=job['id'], enabled='true')))
                assert plans()[0]['status'] == 'ready' and plans()[0]['nextAtMs'] is not None
                approve(propose('cron_delete', dict(cron_id=job['id'])))
                assert not plans()
                path = '/deliverables/code/main.js'
                action('write', dict(path=path, content='const test = 42;'))
                action('glob', dict(pattern='**/*.js'))
                action('grep', dict(pattern='test\\s+=', glob='*.js', output_mode='content'))
                action('read', dict(path=path, offset=1, limit=1))
                response('Created')
                request('bunny/send', dict(text='Create and inspect main.js'))
                item, = wait_for('completed')['messages'][-1]['files']
                assert item['name'] == 'main.js'
                action('edit', dict(file_path=path, old_string='42', new_string='43'))
                request('bunny/send', dict(text='Change 42 to 43'))
                row = wait_for('completed')['messages'][-1]
                card = row['ask']['permission']
                assert card['action'] == 'edit' and len(card['targetVersion']) == 64
                assert request('bunny/files',dict(op='read',id=item['id']))['text'] == 'const test = 42;'
                approve(dict(text='Allow', askId=row['id'], permission=dict(decision='allow',
                        **{k:card[k] for k in ('schemaVersion','requestId','digest','targetVersion')})))
                assert request('bunny/files',dict(op='read',id=item['id']))['text'] == 'const test = 43;'
                for tool, args, result in [
                    ('web_search',dict(query='fixture-weather-7321'),dict(organic=[dict(title='Public result',link='https://example.org/page')])),
                    ('web_fetch',dict(url='https://example.org/page'),dict(content='Public page',contentType='text/plain',truncated=False)),
                ]:
                    decision = propose(tool,args)
                    target = providers.pop(0)
                    raw(target,[dict(web=dict(source='https://example.org/page',untrusted=True,**result))],False)
                    target.sendall(b'data: [DONE]\n\n')
                    target.shutdown(socket.SHUT_WR)
                    approve(decision)
                    assert request('bunny/state')['messages'][-1]['text'] == 'Done'
                decision = propose('mmx',dict(command='image generate',prompt='Draw a red tree'))
                target = providers.pop(0)
                raw(target,[dict(web=dict(command='image generate',file='mmx-00000000-0000-0000-0000-000000000000.png'))],False)
                target.sendall(b'data: [DONE]\n\n')
                target.shutdown(socket.SHUT_WR)
                approve(decision)
            if step == 3:
                workers = providers[-4:]
                action('background_task', dict(prompt='Write task/output.txt, then read line 2.'))
                action('write', dict(path='task/output.txt', content='first line\nsecond line'), target=providers[-6])
                action('read', dict(path='/deliverables/task/output.txt', offset=2, limit=1, description='Check line 2'),
                       text='The file is ready.', target=providers[-5])
                response('Assigned')
                raw(workers[0], [dict(type='content_block_delta', delta=dict(type='text_delta', text='Task result'))])
                request('bunny/send', dict(text='Please delegate this task'))
                wait_for('completed')
                tasks = request('bunny/tasks')['tasks']
                assert len(tasks) == 1, tasks
                session = tasks[0]['sessionId']
                for _ in range(25):
                    time.sleep(.15)
                    reports = [m for m in request('bunny/state')['messages'] if m.get('taskReport')]
                    if reports: break
                assert len(reports) == 1 and reports[0]['text'] == '' and 'reportReply' not in reports[0], reports
                assert set(reports[0]['taskReport']) == {'reportKey','taskId','title','state','createdAtMs'}
                assert reports[0]['taskReport']['taskId'] == session and reports[0]['taskReport']['state']=='completed'
                events = request('bunny/task', dict(sessionId=session))['events']
                steps = [e for e in events if e['type'] in ('message.assistant', 'tool.started')]
                assert [e['payload'].get('text',e['payload'].get('name')) for e in steps] == [
                    'write','The file is ready.','read','Task result'], steps
                assert steps[2]['payload']['description']=='Check line 2'
                assert 'description' not in steps[2]['payload']['args']
                assert 'Check line 2' not in json.dumps(request('bunny/state'))
                calls = [e['payload'] for e in events if e['type']=='tool.finished']
                assert [(c['name'],c['status']) for c in calls] == [('write','completed'), ('read','completed')]
                artifact, = [e['payload'] for e in events if e['type']=='artifact.delivered']
                assert [f['id'] for f in reports[0]['files']]==[artifact['artifactId']]
                assert artifact['toolCallId'] == calls[0]['toolCallId']
                assert json.loads(calls[0]['result'])['id'] == artifact['artifactId']
                assert json.loads(calls[1]['result'])['text'] == 'second line'
                output = request('bunny/files',dict(op='read',id=artifact['artifactId']))
                assert output['source'] == 'task:' + session
                assert output['path'] == 'task/output.txt' and output['text'] == 'first line\nsecond line'
                notices = request('bunny/notifications', {})['events']
                assert any(n['kind']=='completed' and n['sessionId']==session for n in notices), notices
                event=next(n for n in notices if n['sessionId']==session and n['kind']=='completed')
                assert request('bunny/notifications',dict(event,op='locate'))['message']['id']==reports[0]['id']
                assert request('bunny/notifications',dict(event,op='locate',sessionId='other'))['message'] is None
                assert all(set(n)=={'kind','sessionId','id'} for n in notices)
                raw(workers[1], [dict(type='content_block_delta', delta=dict(type='text_delta', text='Updated result'))])
                follow = dict(sessionId=session, text='Check the file', requestId='follow-1',
                              quote=dict(role='assistant', text='Task result'),
                              file=dict(name='a.txt', base64=inline_b64))
                assert not request('bunny/task/append', follow)['reused']
                assert request('bunny/task/append', follow)['reused']
                for _ in range(20):
                    time.sleep(.1)
                    events = request('bunny/task', dict(sessionId=session))['events']
                    if any(e['payload'].get('text') == 'Updated result' for e in events): break
                else: raise AssertionError([e['type'] for e in events])
                user = [e['payload'] for e in events if e['type'] == 'message.user'][-1]
                assert user['quote'] == follow['quote'] and user['file'] == 'a.txt'
                ref = 'lf_test_1234567890'
                action('read_attachment', dict(id=ref, offset=5368709112, limit=8), target=workers[2])
                raw(workers[3], [dict(type='content_block_delta', delta=dict(type='text_delta', text='Read tail'))])
                large = dict(sessionId=session, text='Read the last bytes', requestId='follow-2',
                             file=dict(name='log.txt', mime='text/plain', local=True, size=5368709120, fileId=ref))
                assert not request('bunny/task/append', large)['reused']
                for _ in range(30):
                    time.sleep(.1)
                    if Path(work, 'grant-ended').exists(): break
                events = request('bunny/task', dict(sessionId=session))['events']
                assert any(e['payload'].get('text') == 'Read tail' for e in events), [e['type'] for e in events]
                assert Path(work, 'grant-ended').read_text() == 'ok'
            if step == 1:
                response('OK')
                assert request('bunny/test', dict(providerId='native', modelId='assistant'))['ok']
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
                assert row['ask']['steps'][0]['question'] == 'Which?' and row['ask']['status'] == 'pending'
                question, = request('bunny/notifications', {})['pending']
                assert question['kind'] == 'mainAsk' and question['id'] == row['id']
                request('bunny/skip', dict(askId=row['id']))
                assert request('bunny/notifications', {})['pending'] == []
                skipped = request('bunny/state')['messages'][-1]
                assert skipped['ask']['status'] == 'skipped' and isinstance(skipped['ask']['skippedAt'], int)
                response('Answered')
                request('bunny/send', dict(text='One', askId=row['id']))
                state = wait_for('completed')
                answered = [m for m in state['messages'] if m.get('ask')][0]
                assert answered['ask']['status'] == 'answered' and answered['ask']['answer'] == 'One'
                action('deliver_file', dict(name='joke.txt', content='冷笑话内容', folder='工作'), text='写好了')
                response('文件已保存')
                request('bunny/send', dict(text='Deliver joke'))
                state = wait_for('completed')
                delivery = state['messages'][-2:]
                assert [m['text'] for m in delivery] == ['写好了', '文件已保存']
                assert delivery[0]['role'] == 'assistant' and delivery[1]['role'] == 'assistant'
                assert delivery[0]['id'] != delivery[1]['id']
                listed = request('bunny/files', dict(op='list', query='冷笑话'))
                assert len(listed['files']) == 1 and listed['files'][0]['folder'] == '工作'
                file_id = listed['files'][0]['id']
                assert request('bunny/files', dict(op='read', id=file_id))['text'] == '冷笑话内容'
                assert delivery[1]['files'][0]['id'] == file_id
                action('rename_deliverable', dict(id=file_id, newName='joke2.txt'))
                action('move_deliverable', dict(id=file_id, folder='归档/笑话'))
                response('整理完成')
                request('bunny/send', dict(text='Organize'))
                state = wait_for('completed')
                renamed = [m for m in state['messages'] if m.get('files')][-1]['files'][0]
                assert renamed['name'] == 'joke2.txt' and renamed['folder'] == '归档/笑话'
                assert state['messages'][-1].get('files') is None
                assert len([m for m in state['messages'] if m.get('files')]) == 1
                response('Got file')
                request('bunny/send', dict(text='See file', file=dict(name='a.txt', base64=inline_b64)))
                state = wait_for('completed')
                assert state['messages'][-1]['text'] == 'Got file'
                assert state['messages'][-2]['file'] == 'a.txt'
                assert state['messages'][-1].get('files') is None
                response('Hello again')
                request('bunny/send', dict(text='hello'))
                state = wait_for('completed')
                assert state['messages'][-1]['text'] == 'Hello again'
                assert state['messages'][-1].get('files') is None
                assert len([m for m in state['messages'] if m.get('files')]) == 1
                files = request('bunny/files', dict(op='list'))
                assert any(f['path'] == '归档' for f in files['folders'])
                assert any(f['path'] == '归档/笑话' for f in files['folders'])
                file_version = request('bunny/files', dict(op='read', id=file_id))['version']
                assert isinstance(file_version, str) and len(file_version) == 64
                changed = request('bunny/files', dict(op='renameFile', id=file_id, name='joke3.txt', version=file_version))['file']
                assert changed['name'] == 'joke3.txt'
                moved = request('bunny/files', dict(op='moveFile', id=file_id, folder='', version=changed['version']))['file']
                assert moved['folder'] == ''
                assert request('bunny/files', dict(op='mkdir', parent='', name='资料'))['folder']['path'] == '资料'
                assert request('bunny/files', dict(op='mkdir', parent='资料', name='子'))['folder']['path'] == '资料/子'
                into_sub = request('bunny/files', dict(op='moveFile', id=file_id, folder='资料/子', version=moved['version']))['file']
                assert into_sub['folder'] == '资料/子'
                folder_version = next(f['version'] for f in request('bunny/files', dict(op='list'))['folders'] if f['path'] == '资料/子')
                renamed_folder = request('bunny/files', dict(op='renameFolder', path='资料/子', name='笑话', version=folder_version))['folder']
                assert renamed_folder['path'] == '资料/笑话'
                assert isinstance(renamed_folder['version'], str) and len(renamed_folder['version']) == 64
                assert request('bunny/files', dict(op='mkdir', parent='', name='其它'))['folder']['path'] == '其它'
                moved_folder = request('bunny/files', dict(op='moveFolder', path='资料/笑话', parent='其它', version=renamed_folder['version']))['folder']
                assert moved_folder['path'] == '其它/笑话'
                final = request('bunny/files', dict(op='read', id=file_id))
                assert final['folder'] == '其它/笑话' and final['name'] == 'joke3.txt' and final['text'] == '冷笑话内容'
                assert request('bunny/files', dict(op='mkdir', parent='其它/笑话', name='joke3.txt'), expect=409) == dict(error='preview_unavailable')
                state = request('bunny/state')
            if step in (1, 2):
                assert state['permission'] == 'auto'
                assert state['messages'][0]['read'] and state['messages'][3]['quote']['text'] == 'Hello'
                assert state['assistant']['modelId'] == 'assistant' and state['task']['modelId'] == 'worker'
                texts = [m['text'] for m in state['messages']]
                assert texts == ['Hi','Hello','Cancel','Continue','Next','Ask','Which?','One','Answered',
                                 'Deliver joke','写好了','文件已保存','Organize','整理完成','See file','Got file','hello','Hello again'], texts
                assert [m['role'] for m in state['messages']] == ['user','assistant','user','user','assistant','user',
                    'assistant','user','assistant','user','assistant','assistant','user','assistant','user','assistant','user','assistant']
                ask = [m for m in state['messages'] if m.get('ask')][0]
                assert ask['ask']['status'] == 'answered' and ask['ask']['answer'] == 'One'
                assert isinstance(ask['ask']['answeredAt'], int) and isinstance(ask['ask']['skippedAt'], int)
                delivered = [m for m in state['messages'] if m.get('files')][0]['files'][0]
                assert delivered['name'] == 'joke3.txt' and delivered['folder'] == '其它/笑话'
                by_user = {m['text']: m for m in state['messages'] if m['role'] == 'user'}
                assert by_user['Cancel']['turn'] == 'aborted'
                assert by_user['Hi']['turn'] == 'completed'
                assert by_user['See file']['file'] == 'a.txt'
            if step == 2:
                for _ in range(65):
                    assert request('bunny/state')['permission'] == 'auto'
            # preview:cleanup
            child.stdin.write(b'q')
            grant.close()
            child.stdin.flush()
            assert child.wait(timeout=5) == 0
            assert not Path(work,'unexpected-report-summary').exists()
        finally:
            grant.close()
            if child.poll() is None:
                child.kill()
                child.wait()
            for a,b in pairs:
                a.close()
# preview:result
if os.environ.get('BUNNY_HELPER_ONLY')!='1': print('PASS: Linux SIGKILL read-only recovery, Android bootstrap on Linux, task interrupt and resume, local search and model citations, protected cards, local copy cleanup, trash restore across restart and purge, note approvals, source and restart, approved web search and fetch, worker write/read and artifact source, approved path edits, empty catalog, probe, task report and quoted file follow-up, multi-bubble, deliver files, ask answer, read, quote, stop, next, restart')
