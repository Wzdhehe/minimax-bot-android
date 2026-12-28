# SPDX-License-Identifier: AGPL-3.0-only
"""Local simulated worker, real preview store / task stop / cold read."""
from preview_fixture import fixture, preview_parts

head,tail=preview_parts(3)
scenario=r"""
            if step==1:
                items=[dict(content='step '+str(i),priority='medium',status=s)
                       for i,s in enumerate(['completed','cancelled','in_progress','pending'])]
                action('assignment_create',dict(prompt='核对合成数据',done_when=['列出来源']))
                action('send_to_user',dict(content=['开始核对'],end_turn=True))
                action('todowrite',dict(todos=items),target=providers[-6])
                request('bunny/send',dict(text='派发核对合成数据'))
                wait_for('completed')
                for _ in range(40):
                    row,=request('bunny/tasks',{})['tasks']
                    if row['todoTotal']==4:break
                    time.sleep(.05)
                assert row['todoTotal']==4 and row['todoCompleted']==1 and row['todoCurrent']=='step 2',row
                sid=row['sessionId']
                detail=request('bunny/task',dict(sessionId=sid))['task']
                assert detail['todos']==items and detail['state']=='running',detail
                request('bunny/task/stop',dict(sessionId=sid,version=detail['interruptVersion'],advance=False))
                for _ in range(40):
                    stopped=request('bunny/task',dict(sessionId=sid))['task']
                    if stopped['state']=='stopped':break
                    time.sleep(.05)
                assert stopped['state']=='stopped' and stopped['todos']==items,stopped
            if step==2:
                task=request('bunny/task',dict(sessionId=sid))['task']
                assert task['todos']==items and task['state']=='stopped',task
                assert task['originMessageId']==row['originMessageId'] and task['originMessageId']
                card,=request('bunny/spaces',dict(op='list'))['tasks']
                assert card['todoCompleted']==1 and card['todoTotal']==4 and 'todos' not in card
"""
exec(compile(head+scenario+tail,str(fixture),'exec'),{'__file__':str(fixture)})
print('PASS: todowrite, task list, stop, cold restore, workbench')
