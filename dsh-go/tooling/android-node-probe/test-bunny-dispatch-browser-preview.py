# SPDX-License-Identifier: AGPL-3.0-only
"""Reuse the socketpair bootstrap with a separate simulated native browser."""
from pathlib import Path

from preview_fixture import fixture, preview_parts

head, tail = preview_parts()
head = head.replace("['worker'] * 6","['worker'] * 20")
head = head.replace('const read = io.', 'const browserLog=[]; const read = io.')
start = head.index("    if (web?.browser === 'status')")
end = head.index("    if (web?.phone", start)
head = head[:start]+"""
    if (web?.browser) {
      if (modelId==='assistant' && web.browser==='status') throw Error('browser_unavailable');
      if (modelId!=='worker') throw Error('wrong_role');
      browserLog.push(JSON.stringify(web)); write('/proc/self/cwd/browser-log', browserLog.join(String.fromCharCode(10)));
      if (web.browser==='release') throw Error('fixture_end');
      const index=modelIds.indexOf('worker');
      modelIds.splice(index,1);
      return providers.splice(index,1)[0];
    }
"""+head[end:]
scenario = r"""
            if step==1:
                def main(text):
                    request('bunny/send',dict(text=text))
                    return wait_for('completed')['messages'][-1]['text']
                action('send_to_user',dict(content=['Earlier conversation'],end_turn=True))
                main('Hello')
                response('Dispatched — task mvs_invented')
                action('send_to_user',dict(content=['Dispatched — task mvs_invented'],end_turn=True))
                assert '未取得' in main('为什么没有派发任务？')
                action('assignment_create',dict(prompt='Use browser to open example.com and inspect the title'))
                response('Dispatched — task mvs_wrong')
                action('send_to_user',dict(content=['Dispatched — task mvs_wrong'],end_turn=True))
                workers=providers[-20:]
                scoped = os.environ.get('BUNNY_BROWSER_SESSION')=='1'
                realm='b'*36
                def browser(**data):
                    if scoped and 'enabled' in data: data['accountEpoch']=realm
                    target=workers.pop(0)
                    raw(target,[dict(web=dict(browser=True,**data))],False)
                    target.sendall(b'data: [DONE]\n\n')
                    target.shutdown(socket.SHUT_WR)
                browser(enabled=True,vision=False)
                action('skill',dict(name='control-in-app-browser'),target=workers.pop(0))
                browser(enabled=True,vision=False)
                action('browser',dict(action='navigate',url='example.com',input={}),target=workers.pop(0))
                if scoped: browser(ok=True)
                reply=main('请派发任务，用内置浏览器打开 example.com，页面标题是什么？')
                row,=request('bunny/spaces',dict(op='list'))['tasks']
                sid=row['id']
                assert sid in reply and 'mvs_invented' not in reply and 'mvs_wrong' not in reply,reply
                def wait_task(state):
                    for _ in range(35):
                        detail=request('bunny/task',dict(sessionId=sid))
                        if detail['task']['state']==state: return detail
                        time.sleep(.1)
                    raise AssertionError((state,detail['task']['state']))
                pending=wait_task('waiting_approval')['task']['pendingRequest']
                assert any(n['id']==pending['requestId'] and n['kind']=='permission' and n['expiresAtMs']>0 for n in request('bunny/notifications',dict(online=True,wake=True))['pending'])
                assert pending['kind']=='permission' and pending['permission']['action']=='browser'
                log=Path(work,'browser-log')
                assert [json.loads(line)['browser'] for line in log.read_text().splitlines()]==['status','status']+(['reserve'] if scoped else [])
                browser(enabled=True,vision=False)
                browser(ok=True,text='ready')
                if scoped:
                    scope=dict(enabled=True,vision=False,owned=True,activeLease=True,
                               site='example.com',scope=pending['requestId'])
                    browser(**scope)
                    action('browser',dict(action='click',input=dict(ref='e1_1')),target=workers.pop(0))
                    browser(ok=True)
                    browser(**scope)
                action('browser',dict(action='inspect'),target=workers.pop(0))
                browser(ok=True,text='Example Domain')
                browser(enabled=True,vision=False)
                raw(workers.pop(0),[dict(type='content_block_delta',delta=dict(type='text_delta',text='Example Domain'))])
                request('bunny/task/permission',dict(requestId=pending['requestId'],decision='allow'))
                detail=wait_task('completed')
                assert all(n['id']!=pending['requestId'] for n in request('bunny/notifications',dict(online=True))['pending'])
                calls=[json.loads(line) for line in log.read_text().splitlines()]
                operations=[c for c in calls if c['browser'] not in ('status','release')]
                if scoped:
                    reserve,nav,click,inspect=operations
                    assert reserve['browser']=='reserve' and click['browser']=='click'
                    assert reserve['request']==click['scope']==pending['requestId']
                    assert reserve['accountEpoch']==realm and reserve['lease']==nav['lease']==click['lease']
                    assert 'approval' not in click
                else:
                    nav,inspect=operations
                assert nav['browser']=='navigate' and nav['input']==dict(url='https://example.com')
                assert nav['approval']==pending['requestId'] and inspect['browser']=='inspect'
                assert nav['session']==inspect['session']==sid and nav['lease']==inspect['lease']
                assert 'Example Domain' in json.dumps(detail)
                assert len(request('bunny/spaces',dict(op='list'))['tasks'])==1
"""
exec(compile(head+scenario+tail,str(fixture),'exec'),{'__file__':str(fixture)})
print('PASS: old chat, real assignment receipt, one approval, simulated navigate and inspect')
