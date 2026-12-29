# SPDX-License-Identifier: AGPL-3.0-only
"""HTTP decisions against the real Preview with synthetic sockets and a cold restart."""
from preview_fixture import fixture, preview_parts

head, tail = preview_parts(3)
head=head.replace("return 'local|fixture';", '''
      try { return read('/proc/self/cwd/profile','utf8'); }
      catch { return 'profile-A|first'; }
''')
scenario = """
            def pending_ids():
                items=request('bunny/permission',dict(op='pending'))['requests']
                assert all('params' not in item and 'accountScope' not in item for item in items)
                return {item['requestId']:item for item in items}

            if step == 1:
                state=request('bunny/notes',dict(op='list'))
                request('bunny/notes',dict(op='toggle',version=state['version'],enabled=True))
                action('remember',dict(op='save',key='format',text='Prefer Markdown'))
                request('bunny/send',dict(text='Remember I prefer Markdown'))
                row=wait_for('completed')['messages'][-1]
                card=row['ask']['permission']
                assert card['action']=='remember'
                rid=card['requestId']
                current=pending_ids()[rid]
                assert current['askId']==row['id'] and current['digest']==card['digest']
                assert current['expiresAt']==card['expiresAt'] and current['kind']=='main'
                query=dict(op='receipt',requestId=rid,askId=row['id'])
                assert not request('bunny/permission',query)['accepted']
                decision=dict(text='Allow',askId=row['id'],acknowledge=True,permission=dict(decision='allow',
                    **{k:card[k] for k in ('schemaVersion','requestId','digest','targetVersion')}))
                action('send_to_user',dict(content=['Saved'],end_turn=True))
                accepted=request('bunny/send',decision)
                assert accepted['accepted'] and accepted['outcome']=='claimed'
                wait_for('completed')
                assert rid not in pending_ids()
                request('bunny/send',decision,expect=409)
            if step == 2:
                receipt=request('bunny/permission',query)
                assert receipt['accepted'] and receipt['outcome']=='executed'
                assert rid not in pending_ids()
                request('bunny/permission',dict(query,askId='unrelated'),expect=409)
                item,=request('bunny/notes',dict(op='list'))['items']
                assert item['text']=='Prefer Markdown'
                assert receipt['status']=='completed' and receipt['originRunId']==current['runId']
                for identity in ('profile-B|second','profile-A|third'):
                    Path(work,'profile').write_text(identity)
                    request('bunny/permission',query,expect=409)
"""
exec(compile(head+scenario+tail,str(fixture),'exec'),{'__file__':str(fixture)})
print('PASS: pending metadata, accepted, duplicate, durable receipt, wrong owner')

head,tail=preview_parts()
busy="""
            if step == 1:
                action('assignment_create',dict(prompt='Write a fixture',done_when=['verify contents']))
                action('send_to_user',dict(content=['Started'],end_turn=True))
                for index,text in enumerate(['first','second']):
                    action('write',dict(path='task/owned.txt',content=text),target=providers[-6+index])
                request('bunny/send',dict(text='Delegate a file test'))
                wait_for('completed')
                task,=request('bunny/tasks',{})['tasks']
                sid=task['sessionId']
                def wait_task(state):
                    for _ in range(40):
                        page=request('bunny/task',dict(sessionId=sid))
                        if page['task']['state']==state: return page
                        time.sleep(.05)
                    raise AssertionError(page['task']['state'])
                pending=wait_task('waiting_approval')['task']['pendingRequest']
                item,=request('bunny/permission',dict(op='pending'))['requests']
                assert item['sessionId']==sid and item['version']==pending['version']
                assert item['requestId']==pending['requestId'] and item['turnId']
                response('In progress',False)
                turn=request('bunny/send',dict(text='Keep this turn running'))
                body={k:item[k] for k in ('requestId','sessionId','version','turnId','digest','targetVersion')}
                body['decision']='allow'
                request('bunny/task/permission',dict(body,turnId='wrong'),expect=409)
                raw(providers[-4],[dict(type='content_block_delta',delta=dict(type='text_delta',text='Done'))])
                assert request('bunny/task/permission',body)['accepted']
                request('bunny/task/permission',body,expect=409)
                wait_task('completed')
                receipt=request('bunny/permission',dict(op='receipt',sessionId=sid,requestId=item['requestId']))
                assert receipt['outcome']=='executed'
                assert request('bunny/state')['active']['id']==turn['id']
                request('bunny/stop',turn)
                wait_for('aborted')
"""
exec(compile(head+busy+tail,str(fixture),'exec'),{'__file__':str(fixture)})
print('PASS: task approval while main stream stays open, stale turn, replay, receipt')
