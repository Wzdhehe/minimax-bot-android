# SPDX-License-Identifier: AGPL-3.0-only
from pathlib import Path
# Reuse the pinned Linux socket-pair fixture without changing its cases.
# No external model clients. Fail closed if the upstream fixture changes.
fixture = Path(__file__).resolve().with_name('test-bunny-preview.py')
src=fixture.read_text()
head=src[:src.index('            if step == 11:')].replace('range(13):','range(2):')
recovery='''
            if step == 1:
                def board():
                    return request('bunny/spaces',dict(op='list'))
                request('bunny/spaces',dict(op='settings',slots=2,autoWake=True,autoReview=True,autoRework=True,revision=board()['revision']))
                action('assignment_create',dict(prompt='Recover phone research',done_when=['check evidence']))
                response('Assigned task')
                request('bunny/send',dict(text='Delegate recovery for phone C'))
                wait_for('completed')
                sid,=[t['id'] for t in board()['tasks'] if t['state']=='running']
                action('assignment_send',dict(sessionId=sid))
                raw(providers[-6],[dict(type='error',error=dict(type='rate_limit_error',code='rate_limit_exceeded'))])
                time.sleep(3.1)
                page=request('bunny/task',dict(sessionId=sid))
                print('Recovery',page['task']['state'],[(e['type'],e['payload'].get('kind')) for e in page['events']],flush=True)
                assert page['task']['state']=='running',[(m.get('chiefReply'),m.get('failure')) for m in request('bunny/state')['messages']]
                assert len([e for e in page['events'] if e['type']=='message.user'])==2
                response(json.dumps(dict(verdict='pass',reason='Checked')))
                response('Done')
                raw(providers[-5],[dict(type='content_block_delta',delta=dict(type='text_delta',text='Recovered'))])
                time.sleep(2.8)
                assert request('bunny/task',dict(sessionId=sid))['task']['state']=='completed'
                assert board()['usage']['rework']==1
'''
tail=src[src.index("            child.stdin.write(b'q')"):src.index("print('PASS:")]
dependencies='''
            if step == 1:
                def board():
                    return request('bunny/spaces',dict(op='list'))
                request('bunny/spaces',dict(op='settings',slots=2,autoWake=True,autoReview=True,autoRework=True,revision=board()['revision']))
                action('assignment_create',dict(prompt='Investigate phone A',done_when=['check evidence']))
                request('bunny/send',dict(text='分别调研三款手机价格'))
                row=wait_for('completed')['messages'][-1]
                card=row['ask']['permission']
                assert card['action']=='bunny_task_space_create'
                assert not board()['tasks']
                decision=dict(text='Allow',askId=row['id'],permission=dict(decision='allow',
                    **{k:card[k] for k in ('schemaVersion','requestId','digest','targetVersion')}))
                action('assignment_create',dict(prompt='Investigate phone A',done_when=['check evidence']))
                request('bunny/send',decision)
                time.sleep(.6)
                sid,=[t['id'] for t in board()['tasks'] if t['state']=='running']
                action('assignment_create',dict(prompt='Compare the verified result',depends_on=[sid],done_when=['check evidence']))
                response('Waiting for A')
                wait_for('completed')
                assert len(board()['tasks'])==1
                response(json.dumps(dict(verdict='pass',reason='Checked')))
                raw(providers[-6],[dict(type='content_block_delta',delta=dict(type='text_delta',text='1999元 https://shop.example/a'))])
                time.sleep(3)
                print('After release',[(t['state'],t.get('title')) for t in board()['tasks']],flush=True)
                other,=[t['id'] for t in board()['tasks'] if t['state']=='running']
                parent=request('bunny/task',dict(sessionId=sid))['task']
                childTask=request('bunny/task',dict(sessionId=other))['task']
                assert parent['worklineId']==childTask['worklineId']
                assert parent['userWords']=='分别调研三款手机价格',parent['userWords']
                assert 'shop.example/a' in childTask['goal']
                response(json.dumps(dict(verdict='pass',reason='Checked')))
                response('Done')
                raw(providers[-5],[dict(type='content_block_delta',delta=dict(type='text_delta',text='1999元 https://shop.example/a'))])
                time.sleep(3)
                assert request('bunny/task',dict(sessionId=other))['task']['state']=='completed'
                assert any(m.get('chiefReply')=='Done' for m in request('bunny/state')['messages'])
'''
for label,scenario in [('controlled recovery', recovery), ('project and dependencies', dependencies)]:
    exec(compile(head+scenario+tail,str(fixture),'exec'),{'__file__':str(fixture)})
    print('PASS:', label)
