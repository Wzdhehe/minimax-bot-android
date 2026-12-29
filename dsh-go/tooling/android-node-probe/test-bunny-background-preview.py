# SPDX-License-Identifier: AGPL-3.0-only
"""Real Preview DB, native socket mocks. No external service or paid model."""
from preview_fixture import fixture, preview_parts
head,tail=preview_parts(4)
scenario=r"""
            if step==1:
                settings=request("bunny/spaces",dict(op="list"))
                request("bunny/spaces",dict(op="settings",slots=2,autoWake=True,autoReview=False,revision=settings["revision"]))
                action('self_reminder',dict(action='set',delay_seconds=5,prompt='Check build',success_marker='build: passed',on_success='Prepare notes'))
                request('bunny/send',dict(text='Check https://example.org/page later, prepare notes on success'))
                row=wait_for('completed')['messages'][-1]
                card=row['ask']['permission']
                assert card['action']=='self_reminder' and card['risk']=='high'
                response('Scheduled')
                action('send_to_user',dict(content=['Scheduled'],end_turn=True))
                request('bunny/send',dict(text='Allow',askId=row['id'],permission=dict(decision='allow',
                    **{k:card[k] for k in ('schemaVersion','requestId','digest','targetVersion')})))
                wait_for('completed')
                at=request('bunny/notifications',dict(online=True))['wake']['networkAtMs']
                assert at and at>time.time()*1000
            if step==2:
                request('bunny/notifications',dict(online=False))
                time.sleep(max(0,at/1000-time.time()+.1))
                assert request('bunny/notifications',dict(online=False,wake=True))['wake']['networkAtMs']==at
                assert not request('bunny/spaces',dict(op='list'))['tasks']
            if step==3:
                target=providers.pop(0)
                raw(target,[dict(web=dict(source='https://example.org/page',untrusted=True,content='Public page\nbuild: passed',contentType='text/plain',truncated=False))],False)
                target.sendall(b'data: [DONE]\n\n')
                target.shutdown(socket.SHUT_WR)
                response(json.dumps(dict(succeeded=True,evidence='build: passed',reply='Passed')))
                raw(providers[-6],[dict(type='content_block_delta',delta=dict(type='text_delta',text='Prepared notes'))])
                for _ in range(3):request('bunny/notifications',dict(online=True,wake=True))
                for _ in range(32):
                    time.sleep(.1)
                    jobs=request('bunny/schedules',dict(op='list'))['items']
                    if jobs[0]['status']!='dispatching' and jobs[0]['status']!='ready':break
                assert jobs[0]['status']=='reminded',jobs[0]['status']
                rows=request('bunny/spaces',dict(op='list'))['tasks']
                assert len(rows)==1,len(rows)
                assert any('#bunny/task/' in m.get('text','') for m in request('bunny/state')['messages'])
                assert any(e['kind']=='chat' and e['id'].startswith('followup-') for e in request('bunny/notifications',{})['events'])
"""
exec(compile(head+scenario+tail,str(fixture),'exec'),{'__file__':str(fixture)})
print('PASS: approved self_reminder, offline restart, duplicate wake, verified success, one continuation, receipt and notification')
