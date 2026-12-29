# SPDX-License-Identifier: AGPL-3.0-only
"""Reuse the socketpair bootstrap with a separate simulated native phone."""
from pathlib import Path

from preview_fixture import fixture, preview_parts

head, tail = preview_parts()
head = head.replace("['worker'] * 6","['worker'] * 12")
head = head.replace('const read = io.', 'const phoneLog=[]; const read = io.')
start = head.index("    if (web?.browser === 'status')")
end = head.index("    if (web?.mmx", start)
head = head[:start]+"""
    if (web?.browser) throw Error('browser_unavailable');
    if (web?.phone) {
      if (modelId==='assistant' && web.phone==='status' && !phoneLog.some(x=>JSON.parse(x).phone==='end')) throw Error('unavailable');
      if (modelId!=='worker' && modelId!=='assistant') throw Error('wrong_role');
      phoneLog.push(JSON.stringify(web)); write('/proc/self/cwd/phone-log', phoneLog.join(String.fromCharCode(10)));
      if (web.phone==='release') throw Error('fixture_end');
      const index=modelIds.indexOf(modelId);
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
                action('assignment_create',dict(prompt='Use Phone Use to tap Search in the selected app'))
                response('Dispatched task mvs_wrong')
                action('send_to_user',dict(content=['Dispatched task mvs_wrong'],end_turn=True))
                workers=providers[-12:]
                def phone(**data):
                    target=workers.pop(0)
                    raw(target,[dict(web=dict(phone=True,**data))],False)
                    target.sendall(b'data: [DONE]\n\n')
                    target.shutdown(socket.SHUT_WR)
                phone(ok=True,app='demo.app',vision=False)
                action('phone_flow',dict(app='demo.app',mode='act',steps=[dict(op='tap',target='Search')]),target=workers.pop(0))
                reply=main('Delegate a background task to tap Search in the selected app using Phone Use.')
                row,=request('bunny/spaces',dict(op='list'))['tasks']
                sid=row['id']
                assert sid in reply and 'mvs_wrong' not in reply,reply
                def wait_task(state):
                    for _ in range(35):
                        detail=request('bunny/task',dict(sessionId=sid))
                        if detail['task']['state']==state: return detail
                        time.sleep(.1)
                    raise AssertionError((state,detail['task']['state']))
                pending=wait_task('waiting_approval')['task']['pendingRequest']
                assert pending['kind']=='permission' and pending['permission']['action']=='phone_flow'
                assert pending['permission']['risk']=='high' and pending['permission']['expiresAt']>0 and pending['expiresAtMs']>0
                assert pending['steps'][0]['question']=='Phone Use · demo.app · act\n1. 点击「Search」\n本次将打开应用并向当前会话模型提供可见文字。只允许这一次？'
                log=Path(work,'phone-log')
                assert [json.loads(line)['phone'] for line in log.read_text().splitlines()]==['status']
                for _ in range(3): phone(ok=True,app='demo.app',screen=['Search'],session='lease')
                phone(ok=True,app='demo.app',vision=False)
                raw(workers.pop(0),[dict(type='content_block_delta',delta=dict(type='text_delta',text='Search tapped'))])
                request('bunny/task/permission',dict(requestId=pending['requestId'],decision='allow'))
                detail=wait_task('completed')
                calls=[json.loads(line) for line in log.read_text().splitlines()]
                assert [c['phone'] for c in calls]==['status','start','step','end','status'],[c['phone'] for c in calls]
                assert calls[1]['approval']==pending['requestId']
                assert calls[2]['session']=='lease' and calls[2]['index']==1
                assert len(request('bunny/spaces',dict(op='list'))['tasks'])==1
                def direct(**data):
                    target=providers.pop(0)
                    raw(target,[dict(web=dict(phone=True,**data))],False)
                    target.sendall(b'data: [DONE]\n\n')
                    target.shutdown(socket.SHUT_WR)
                direct(ok=True,app='demo.app',vision=False)
                action('phone_flow',dict(app='demo.app',mode='act',steps=[dict(op='tap',target='Search')]))
                request('bunny/send',dict(text='Tap Search directly on my phone',directOnly=True))
                row=wait_for('completed')['messages'][-1]
                card=row['ask']['permission']
                assert card['action']=='phone_flow' and card['risk']=='high'
                assert len(log.read_text().splitlines())==6
                decision=dict(text='Allow',askId=row['id'],permission=dict(decision='allow',
                    **{k:card[k] for k in ('schemaVersion','requestId','digest','targetVersion')}))
                for _ in range(3): direct(ok=True,app='demo.app',screen=['Search'],session='main-lease')
                direct(ok=True,app='demo.app',vision=False)
                action('send_to_user',dict(content=['Done directly'],end_turn=True))
                request('bunny/send',decision)
                assert 'Done directly' in wait_for('completed')['messages'][-1]['text']
                request('bunny/send',decision,expect=409)
                calls=[json.loads(line) for line in log.read_text().splitlines()][5:]
                assert [c['phone'] for c in calls]==['status','start','step','end','status'],calls
                assert calls[1]['approval']==card['requestId'] and calls[2]['session']=='main-lease'
                assert len(request('bunny/spaces',dict(op='list'))['tasks'])==1
                assert request('bunny/spaces',dict(op='skydive',enabled=True)) == dict(skydive=True)
                direct(ok=True,app='demo.app',vision=False)
                steps=[dict(op='seek',target='Options'),dict(op='long_press',target='Options'),
                       dict(op='scroll',target='right'),dict(op='expect',target='Details')]
                action('phone_flow',dict(app='demo.app',mode='apply',steps=steps))
                request('bunny/send',dict(text='Find Options, long press, scroll right and verify Details',directOnly=True))
                row=wait_for('completed')['messages'][-1]
                card=row['ask']['permission']
                assert card['action']=='phone_flow' and card['risk']=='high'
                assert card['params']['steps']==steps
                question=row['ask']['steps'][0]['question']
                assert '向下查找（最多滚动3次）「Options」' in question and '长按「Options」' in question
                assert '滚动「right」' in question and '核对「Details」' in question
                decision=dict(text='Allow',askId=row['id'],permission=dict(decision='allow',
                    **{k:card[k] for k in ('schemaVersion','requestId','digest','targetVersion')}))
                for _ in range(6): direct(ok=True,app='demo.app',screen=['Details'],session='batch')
                direct(ok=True,app='demo.app',vision=False)
                action('send_to_user',dict(content=['Verified Details'],end_turn=True))
                request('bunny/send',decision)
                assert 'Verified Details' in wait_for('completed')['messages'][-1]['text']
                request('bunny/send',decision,expect=409)
                calls=[json.loads(line) for line in log.read_text().splitlines()][-8:]
                assert [c['phone'] for c in calls]==['status','start','step','step','step','step','end','status'],calls
                assert calls[1]['approval']==card['requestId'] and calls[1]['plan']['steps']==steps
                assert [c['index'] for c in calls[2:6]]==[1,2,3,4]
                assert len(request('bunny/spaces',dict(op='list'))['tasks'])==1
"""
exec(compile(head+scenario+tail,str(fixture),'exec'),{'__file__':str(fixture)})
print('PASS: delegated and main chat Phone Use, Skydive gestures, separate approvals, no extra task or replay')
