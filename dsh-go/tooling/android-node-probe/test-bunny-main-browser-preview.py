# SPDX-License-Identifier: AGPL-3.0-only
"""Reuse the socketpair bootstrap with a separate simulated native browser."""
from pathlib import Path

from preview_fixture import fixture, preview_parts

head, tail = preview_parts()
head = head.replace("['worker'] * 6","['worker'] * 16")
head = head.replace('const read = io.', 'const browserLog=[]; const read = io.')
start = head.index("    if (web?.browser === 'status')")
end = head.index("    if (web?.phone", start)
head = head[:start]+"""
    if (web?.browser) {
      if (modelId!=='assistant') throw Error('wrong_role');
      browserLog.push(JSON.stringify(web)); write('/proc/self/cwd/browser-log', browserLog.join(String.fromCharCode(10)));
      if (web.browser==='release') throw Error('fixture_end');
      const index=modelIds.indexOf('assistant');
      modelIds.splice(index,1);
      return providers.splice(index,1)[0];
    }
"""+head[end:]
scenario = r"""
            if step==0:
                assert request('bunny/spaces',dict(op='ptc')) == dict(ptc=True)
                assert request('bunny/spaces',dict(op='ptc',enabled=False)) == dict(ptc=False)
                assert request('bunny/spaces',dict(op='skydive')) == dict(skydive=True)
                assert request('bunny/spaces',dict(op='skydive',enabled=False)) == dict(skydive=False)
                assert request('bunny/spaces',dict(op='skydive',enabled=True)) == dict(skydive=True)
            if step==1:
                assert request('bunny/spaces',dict(op='ptc')) == dict(ptc=False)
                assert request('bunny/spaces',dict(op='skydive')) == dict(skydive=True)

                scoped = os.environ.get('BUNNY_BROWSER_SESSION')=='1'
                realm = 'a'*36
                def browser(**data):
                    if scoped and 'enabled' in data: data['accountEpoch']=realm
                    target=providers.pop(0)
                    raw(target,[dict(web=dict(browser=True,**data))],False)
                    target.sendall(b'data: [DONE]\n\n')
                    target.shutdown(socket.SHUT_WR)
                for text in ['今年国考报名时间', '不要使用内置浏览器，查考试公告', '继续']:
                    browser(enabled=True,vision=False)
                    action('send_to_user',dict(content=['Data only'],end_turn=True))
                    request('bunny/send',dict(text=text))
                    assert 'Data only' in wait_for('completed')['messages'][-1]['text']

                browser(enabled=True,vision=False)
                action('skill',dict(name='control-in-app-browser'))
                browser(enabled=True,vision=False)
                action('browser',dict(action='navigate',url='example.com'))
                if scoped: browser(ok=True)
                request('bunny/send',dict(text='用内置浏览器打开 example.com，标题是什么？'))
                row=wait_for('completed')['messages'][-1]
                card=row['ask']['permission']
                assert any(n['id']==row['id'] and n['kind']=='mainPermission' and n['expiresAtMs']==card['expiresAt'] for n in request('bunny/notifications',dict(online=True,wake=True))['pending'])
                assert all('expiresAtMs' not in n for n in request('bunny/notifications',{})['pending'])
                assert card['action']=='browser' and card['risk']=='high' and card['expiresAt']>0,card
                decision=dict(text='Allow',askId=row['id'],permission=dict(decision='allow',
                    **{k:card[k] for k in ('schemaVersion','requestId','digest','targetVersion')}))
                browser(enabled=True,vision=False)
                browser(ok=True,text='ready')
                if scoped:
                    assert '本会话在此站点' in row['ask']['steps'][0]['question']
                    scope=dict(enabled=True, vision=False, owned=True, scope=card['requestId'], site='example.com')
                    browser(**scope)
                    action('browser',dict(action='reload'))
                    browser(ok=True)
                    browser(**scope)
                action('browser',dict(action='inspect'))
                browser(ok=True,text='Example Domain')
                browser(enabled=True,vision=False)
                action('send_to_user',dict(content=['Example Domain'],end_turn=True))
                request('bunny/send',decision)
                assert all(n['id']!=row['id'] for n in request('bunny/notifications',dict(online=False))['pending'])
                assert 'Example Domain' in wait_for('completed')['messages'][-1]['text']
                request('bunny/send',decision,expect=409)
                diag=request('bunny/diagnostics')
                assert any(r['stage']=='approval' and r['status']=='allowed' for r in diag['events']),diag
                assert any(r.get('tool')=='browser' and r['status']=='completed' for r in diag['events'])
                assert 'example.com' not in json.dumps(diag) and card['requestId'] not in json.dumps(diag)
                calls=[json.loads(line) for line in Path(work,'browser-log').read_text().splitlines()]
                if scoped:
                    assert [c['browser'] for c in calls]==['status']*5+['reserve','status','navigate','status','reload','status','inspect','status']
                    reserve,nav,reload,inspect=calls[5],calls[7],calls[9],calls[11]
                    assert reserve['request']==reload['scope']==card['requestId']
                    assert reserve['accountEpoch']==realm and reserve['lease']==nav['lease']==reload['lease']
                    assert 'approval' not in reload and realm not in json.dumps(diag)
                else:
                    assert [c['browser'] for c in calls]==['status']*3+['status','status','status','navigate','inspect','status'],calls
                    nav,inspect=calls[6:8]
                assert nav['approval']==card['requestId'] and nav['session']==inspect['session']=='bunny_main'
                assert nav['lease']==inspect['lease']
                assert not request('bunny/spaces',dict(op='list'))['tasks']
"""
exec(compile(head+scenario+tail,str(fixture),'exec'),{'__file__':str(fixture)})
print('PASS: main chat direct skill, native approval, navigate, inspect, no assignments')
