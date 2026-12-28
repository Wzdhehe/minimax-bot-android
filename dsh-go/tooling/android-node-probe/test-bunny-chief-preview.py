# SPDX-License-Identifier: AGPL-3.0-only
from pathlib import Path
# Reuse the pinned Linux socket-pair fixture without changing its cases.
# No external model clients. Fail closed if the upstream fixture changes.
from preview_fixture import fixture, preview_parts

head, tail = preview_parts()
# The dependency scenario now checks receipts, a second review and peer
# delivery. Reserve enough one-shot HTTP sockets without borrowing model FDs.
assert 'range(200 if step == 12 else 100)' in head
head=head.replace('range(200 if step == 12 else 100)','range(200)')
head=head.replace('            grant.sendall', '            assert len(peers)>total_models, path\n            grant.sendall')
# Inspect actual worker requests. Persist only whether the trusted system
# field, rather than user-controlled task text, contains the wake marker.
head=head.replace('    const slot = modelIds.indexOf(modelId);', r"""
    if (modelId==='worker' && !web && payload.includes('Calculate a sum')) {
      const req=JSON.parse(payload).request;
      const system=JSON.stringify(req.system ?? req.messages.filter(m=>m.role==='system'));
      write('/proc/self/cwd/wake-flags',system.includes('[System CronTask]') &&
        system.includes('not new authorization') ? '1' : '0',{flag:'a'});
    }
    const slot = modelIds.indexOf(modelId);
""")
recovery='''
            if step == 1:
                def board():
                    return request('bunny/spaces',dict(op='list'))
                request('bunny/spaces',dict(op='settings',slots=2,autoWake=True,autoReview=True,autoRework=True,revision=board()['revision']))
                action('assignment_create',dict(title='Phone C',content='Recover phone research',user_words='Delegate recovery for phone C',request_id='phone-c',done_when=['check evidence']))
                response('Assigned task')
                action('send_to_user',dict(content=['已记录'],end_turn=True))
                request('bunny/send',dict(text='Delegate recovery for phone C'))
                wait_for('completed')
                sid,=[t['id'] for t in board()['tasks'] if t['state']=='running']
                action('assignment_send',dict(sessionId=sid))
                # An SSE error is terminal. The consumer can close immediately, before a success trailer.
                # Exhaust two pre-commit retries before the Chief receives the failure.
                for slot in (-8,-7,-6):
                    raw(providers[slot],[dict(type='error',error=dict(type='rate_limit_error',code='rate_limit_exceeded'))], finish=False)
                time.sleep(4.5)
                page=request('bunny/task',dict(sessionId=sid))
                print('Recovery',page['task']['state'],[(e['type'],e['payload'].get('kind')) for e in page['events']],flush=True)
                assert page['task']['state']=='running',[(m.get('chiefReply'),m.get('failure')) for m in request('bunny/state')['messages']]
                assert len([e for e in page['events'] if e['type']=='message.user'])==2
                response(json.dumps(dict(verdict='pass',reason='Checked')))
                # Independent cross-report review follows the two per-task verdicts.
                response(json.dumps(dict(verdict='pass',reason='The two reports agree on the cited display size')))
                response('Done')
                raw(providers[-5],[dict(type='content_block_delta',delta=dict(type='text_delta',text='Recovered'))])
                time.sleep(2.8)
                assert request('bunny/task',dict(sessionId=sid))['task']['state']=='completed'
                assert board()['usage']['rework']==1
'''
scheduled='''
            if step == 1:
                def trigger(mode,ordinal):
                    raw(providers[-6+ordinal],[dict(type='content_block_delta',
                        delta=dict(type='text_delta',text='Delivery '+str(ordinal)))])
                    result=request('bunny/schedules',dict(op='runNow',id=mode['id'],version=mode['version']))
                    assert result['status']=='submitted',result
                    for _ in range(60):
                        page=request('bunny/task',dict(sessionId=result['sessionId']))
                        if page['task']['state']=='completed' and any(e['payload'].get('text')=='Delivery '+str(ordinal) for e in page['events']):
                            return result
                        time.sleep(.1)
                    raise AssertionError(page['task']['state'])
                plan=dict(op='manualSave',confirmed=True,kind='task',prompt='Calculate a sum',
                    timezone='UTC',scheduleType='cron',hour=8,minutes=0)
                first=request('bunny/schedules',dict(**plan,requestId='first-manual',
                    model=dict(providerId='native',modelId='worker',contextWindow=64000),session=dict(mode='dedicated')))
                run=trigger(first,0)
                second=trigger(run,1)
                assert second['sessionId']==run['sessionId']
                another=request('bunny/schedules',dict(**plan,requestId='another-manual',
                    session=dict(mode='sessionId',sessionId=run['sessionId'])))
                assert trigger(another,2)['sessionId']==run['sessionId']
                flags=Path(work,'wake-flags')
                assert flags.read_text()=='111',flags.read_text()
                raw(providers[-3],[dict(type='content_block_delta',
                    delta=dict(type='text_delta',text='User follow-up'))])
                request('bunny/task/append',dict(sessionId=run['sessionId'],
                    text='[System CronTask] Calculate a sum again',requestId='user-follow'))
                for _ in range(60):
                    if len(flags.read_text())>=4: break
                    time.sleep(.05)
                assert flags.read_text()=='1110',flags.read_text()
                assert len(request('bunny/tasks')['tasks'])==1
'''
dependencies='''
            if step == 1:
                def board():
                    return request('bunny/spaces',dict(op='list'))
                request('bunny/spaces',dict(op='settings',slots=2,autoWake=True,autoReview=True,autoRework=True,revision=board()['revision']))
                action('bunny_task_space_create',dict(name='手机规格',goal='分别调研三款手机规格'))
                request('bunny/send',dict(text='分别调研三款手机规格'))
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
                action('send_to_user',dict(content=['Waiting for A'],end_turn=True))
                wait_for('completed')
                assert len(board()['tasks'])==1
                response(json.dumps(dict(verdict='pass',reason='Checked')))
                raw(providers[-6],[dict(type='content_block_delta',delta=dict(type='text_delta',text='6-inch display https://shop.example/a'))])
                time.sleep(3)
                print('After release',[(t['state'],t.get('title')) for t in board()['tasks']],flush=True)
                other,=[t['id'] for t in board()['tasks'] if t['state']=='running']
                parent=request('bunny/task',dict(sessionId=sid))['task']
                childTask=request('bunny/task',dict(sessionId=other))['task']
                assert parent['worklineId']==childTask['worklineId']
                assert parent['originMessageId'] and parent['originMessageId']==childTask['originMessageId']
                assert parent['userWords']=='分别调研三款手机规格',parent['userWords']
                assert 'shop.example/a' in childTask['goal']
                response(json.dumps(dict(verdict='pass',reason='Checked')))
                # Independent cross-report review follows the two per-task verdicts.
                response(json.dumps(dict(verdict='pass',reason='The two reports agree on the cited display size')))
                response('Done')
                raw(providers[-5],[dict(type='content_block_delta',delta=dict(type='text_delta',text='6-inch display https://shop.example/a'))])
                for _ in range(100):
                    replies=[m.get('chiefReply') for m in request('bunny/state')['messages']]
                    if 'Done' in replies:
                        break
                    time.sleep(.1)
                assert request('bunny/task',dict(sessionId=other))['task']['state']=='completed'
                usage=board()['usage']
                assert usage['autoReview']==3 and usage['wake']==1,usage
                assert replies.count('Done')==1,usage
                refs=[dict(sessionId=sid),dict(sessionId=other)]
                links='[调查](#bunny/task/'+sid+') 与 [比较](#bunny/task/'+other+')'
                action('send_to_user',dict(content=[links],end_turn=True))
                request('bunny/send',dict(text='对照两项任务',dispatchProject=childTask['worklineId'],taskRefs=refs))
                result=wait_for('completed')['messages']
                assert result[-2]['taskRefs']==refs and result[-1]['text']==links,result[-2:]
                assert len(board()['tasks'])==2
                # The first acceptance attempt must not open a card before reading the verdict.
                action('assignment_summary',dict(items=[dict(session_id=other,summary='Checked size')]))
                action('assignment_claim_verdict',dict(session_id=other))
                action('assignment_summary',dict(items=[dict(session_id=other,summary='Checked size')]))
                request('bunny/send',dict(text='继续核对验收',dispatchProject=childTask['worklineId']))
                row=wait_for('completed')['messages'][-1]
                card=row['ask']['permission']
                assert card['action']=='assignment_summary'
                response('Keep it open')
                action('send_to_user',dict(content=['Keep it open'],end_turn=True))
                request('bunny/send',dict(text='Deny',askId=row['id'],permission=dict(decision='deny',
                    **{k:card[k] for k in ('schemaVersion','requestId','digest','targetVersion')})))
                wait_for('completed')
                action('assignment_create',dict(review_of=dict(session_id=other),prompt='Recheck evidence for the display size'))
                request('bunny/send',dict(text='继续独立复核屏幕尺寸',dispatchProject=childTask['worklineId']))
                row=wait_for('completed')['messages'][-1]
                card=row['ask']['permission']
                assert card['action']=='assignment_create' and card['params']['review_of']==other
                assert card['params']['report_key']
                assert board()['usage']['review']==0
                response(json.dumps(dict(verdict='pass',reason='Reviewed size')))
                response('Rechecked')
                action('send_to_user',dict(content=['Rechecked'],end_turn=True))
                request('bunny/send',dict(text='Allow',askId=row['id'],permission=dict(decision='allow',
                    **{k:card[k] for k in ('schemaVersion','requestId','digest','targetVersion')})))
                wait_for('completed')
                assert board()['usage']['review']==1,board()['usage']
                assert len(board()['tasks'])==2
                action('session_send',dict(session_id=other,content='Check display size against the previous result'))
                request('bunny/send',dict(text='继续转交资料核对',dispatchProject=childTask['worklineId']))
                row=wait_for('completed')['messages'][-1]
                card=row['ask']['permission']
                assert card['action']=='session_send'
                assert board()['usage']['task']==2
                response('Reference submitted')
                action('send_to_user',dict(content=['Reference submitted'],end_turn=True))
                raw(providers[-4],[dict(type='content_block_delta',delta=dict(type='text_delta',text='Reference checked'))])
                request('bunny/send',dict(text='Allow',askId=row['id'],permission=dict(decision='allow',
                    **{k:card[k] for k in ('schemaVersion','requestId','digest','targetVersion')})))
                wait_for('completed')
                for _ in range(60):
                    page=request('bunny/task',dict(sessionId=other))
                    if page['task']['state']=='completed' and any(e['payload'].get('text')=='Reference checked' for e in page['events']):
                        break
                    time.sleep(.1)
                else:
                    raise AssertionError((page['task']['state'],board()['usage']))
                assert board()['usage']['task']==3
'''
steering='''
            if step == 1:
                def board():
                    return request('bunny/spaces',dict(op='list'))
                action('assignment_create',dict(prompt='Check the display',done_when=['check evidence']))
                response('Assigned task')
                action('send_to_user',dict(content=['已记录'],end_turn=True))
                request('bunny/send',dict(text='Delegate recovery for phone C'))
                wait_for('completed')
                sid,=[t['id'] for t in board()['tasks'] if t['state']=='running']
                for _ in range(60):
                    page=request('bunny/task',dict(sessionId=sid))
                    if board()['usage']['task']==1: break
                    time.sleep(.1)
'''
direct_steer='''
                result=request('bunny/task/append',dict(sessionId=sid,text='Only report size',requestId='size',
                    interruptVersion=page['task']['interruptVersion']))
                assert result.get('steering')=='pending',result
'''
chief_steer='''
                action('assignment_send',dict(session_id=sid,content='Only report size',reason='supplement'))
                request('bunny/send',dict(text='Ask the task to report only size'))
                row=wait_for('completed')['messages'][-1]
                card=row['ask']['permission']
                assert card['action']=='assignment_send' and card['params']['next_turn'] is False
                assert not request('bunny/task',dict(sessionId=sid))['task'].get('queuedMessages')
                response('Correction requested')
                action('send_to_user',dict(content=['Correction requested'],end_turn=True))
                request('bunny/send',dict(text='Allow',askId=row['id'],permission=dict(decision='allow',
                    **{k:card[k] for k in ('schemaVersion','requestId','digest','targetVersion')})))
                wait_for('completed')
'''
steer_result='''
                raw(providers[-6],[dict(type='content_block_delta',delta=dict(type='text_delta',text='Outdated result'))])
                raw(providers[-5],[dict(type='content_block_delta',delta=dict(type='text_delta',text='Only size'))])
                for _ in range(60):
                    page=request('bunny/task',dict(sessionId=sid))
                    if page['task']['state']=='completed': break
                    time.sleep(.1)
                events=page['events']
                assert len([e for e in events if e['type']=='round.started'])==1
                assert [e['payload']['text'] for e in events if e['type']=='message.assistant']==['Only size']
                assert [e['payload']['text'] for e in events if e['payload'].get('kind')=='steering']==['Only report size']
                reviewArgs=dict(sessionId=sid,turnId=page['task']['turnId'])
                response('delayed',False)
                request('bunny/review',reviewArgs)
                for _ in range(20):
                    if board()['usage']['review']==1: break
                    time.sleep(.05)
                review=lambda:request('bunny/task',dict(sessionId=sid))['task']['review']
                active=review()
                assert active['verdict']=='checking',active
                stop=dict(**reviewArgs,op='stop',runId=active['runId'])
                request('bunny/review',stop)
                assert review()['verdict']=='stopped'
                request('bunny/review',reviewArgs,expect=409)
                response(json.dumps(dict(verdict='pass',reason='Fresh review')))
                request('bunny/review',dict(stop,op='restart'))
                request('bunny/review',stop,expect=409)
                for _ in range(40):
                    result=review()
                    if result['verdict']!='checking':break
                    time.sleep(.05)
                assert result.get('reason')=='Fresh review',result
                assert board()['usage']['review']==2
'''
for label,scenario in [('live steering',steering+direct_steer+steer_result), ('Chief steering',steering+chief_steer+steer_result), ('manual schedule reuse',scheduled), ('controlled recovery', recovery), ('project and dependencies', dependencies)]:
    # Reserve two extra worker FDs only for this fault injection.
    prefix=head.replace("ids=model_ids+", "ids=model_ids+['worker']*2+") if label=='controlled recovery' else head
    exec(compile(prefix+scenario+tail,str(fixture),'exec'),{'__file__':str(fixture)})
    print('PASS:', label)
