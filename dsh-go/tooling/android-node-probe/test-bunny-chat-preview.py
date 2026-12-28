# SPDX-License-Identifier: AGPL-3.0-only
"""Actual preview message store and native broker framing with local sockets."""
from preview_fixture import fixture, preview_parts

head,tail=preview_parts(4)
scenario=r"""
            if step == 1:
                def fail():
                    raw(providers.pop(0),[dict(type='error',error=dict(code='provider_quota',message='private-detail'))])
                fail()
                request('bunny/send',dict(text='测试额度'))
                first=wait_for('failed')['messages'][-1]
                assert first['failure']=='provider_quota' and first['recovery']=='retry',first
                progress=dict(content=['正在核对报价'],end_turn=False)
                action('send_to_user',progress)
                action('send_to_user',progress)
                response('未发布的模型草稿',False)
                turn=request('bunny/send',dict(text='核实价格'))
                for _ in range(40):
                    time.sleep(.05)
                    live=request('bunny/state')
                    if live['active'] and live['active']['progress']==1:
                        break
                assert live['active']['progress']==1 and not live['active'].get('widgetDraft')
                bubble=live['messages'][-1]
                assert bubble['text']=='正在核对报价' and bubble['progress']
                request('bunny/stop',turn)
                assert wait_for('aborted')['messages'][-1]['id']==bubble['id']
                action('assignment_create',dict(prompt='核实手机报价',done_when=['列出来源']))
                fail()
                request('bunny/send',dict(text='派发任务核实手机报价'))
                failed=wait_for('failed')
                assert failed['messages'][-2]['recovery']=='reconcile',failed['messages'][-2:]
                assert '#bunny/task/' in failed['messages'][-1]['text']
                assert 'private-detail' not in str(failed)
            if step == 2:
                rows=request('bunny/state')['messages']
                assert [x['id'] for x in rows if x['text']=='正在核对报价']==[bubble['id']]
                assert not any('未发布的模型草稿' in x['text'] for x in rows)
                assert sum('#bunny/task/' in x['text'] for x in rows)==1
                first_task,=request('bunny/tasks',{})['tasks']
                sid=first_task['sessionId']
                source=next(x for x in rows if x['text']=='派发任务核实手机报价')
                assert first_task['originMessageId']==source['id'] and 'todos' not in first_task,first_task
                linked=request('bunny/tasks',dict(originMessageId=source['id']))
                assert [x['sessionId'] for x in linked['tasks']]==[sid]
                assert not request('bunny/tasks',dict(originMessageId='missing'))['tasks']
                directory=request('bunny/recall',dict(op='directory'))['tasks']
                assert directory[0]['originMessageId']==source['id']
                detail=request('bunny/task',dict(sessionId=sid))['task']
                assert detail['originMessageId']==source['id'] and detail['todos']==[],detail
                origin=request('bunny/recall',dict(op='read',message_id=detail['originHistoryId']))
                assert origin['item']['text']==source['text']
                assert request('bunny/send',dict(text='x',taskRefs=[dict(sessionId='mvs_fake')]),expect=409)['error']=='task_ref_unavailable'
                link='[手机报价](#bunny/task/'+sid+')'
                action('send_to_user',dict(content=[link],end_turn=True))
                request('bunny/send',dict(text='打开原任务',taskRefs=[dict(sessionId=sid)]))
                reply=wait_for('completed')['messages']
                assert reply[-2]['taskRefs']==[dict(sessionId=sid)] and link in reply[-1]['text'],reply[-2:]
            if step == 3:
                words='核对笔记本价格，禁止浏览器'
                action('bunny_task_space_create',dict(name='报价核验',goal='仅核实笔记本价格'))
                request('bunny/send',dict(text=words))
                row=wait_for('completed')['messages'][-1]
                card=row['ask']['permission']
                assert card['action']=='bunny_task_space_create'
                decision=dict(text='Allow',askId=row['id'],permission=dict(decision='allow',
                    **{k:card[k] for k in ('schemaVersion','requestId','digest','targetVersion')}))
                action('assignment_create',dict(content='拒绝这个错误原文',user_words='Allow',request_id='bad'))
                action('assignment_create',dict(content='核对笔记本价格',user_words=words,request_id='valid',
                    done_when=['列出报价']))
                response('已记录')
                # The chief treats plain text as a draft and requests explicit delivery.
                action('send_to_user',dict(content=['已记录'],end_turn=True))
                request('bunny/send',decision)
                current=wait_for('completed')
                project=current['messages'][-1]['dispatchProject']
                board=request('bunny/spaces',dict(op='list'))
                jobs=[t for t in board['tasks'] if t.get('spaceId')==project]
                assert len(jobs)==1 and jobs[0]['id'] in str(current['messages'][-2:]),jobs
                original=next(x for x in current['messages'] if x['text']==words)
                assert jobs[0]['originMessageId']==original['id'],jobs
                assert jobs[0]['sessionId']==jobs[0]['id'] and jobs[0]['todoTotal']==0
                assert request('bunny/send',dict(text='x',taskRefs=[dict(sessionId=jobs[0]['id'])]),expect=409)['error']=='task_ref_unavailable'
"""
exec(compile(head+scenario+tail,str(fixture),'exec'),{'__file__':str(fixture)})
print('PASS: provider failure, progress replay, stop, confirmed dispatch, cold history')
