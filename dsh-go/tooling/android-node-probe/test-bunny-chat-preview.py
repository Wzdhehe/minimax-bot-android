# SPDX-License-Identifier: AGPL-3.0-only
"""Actual preview message store and native broker framing with local sockets."""
from preview_fixture import fixture, preview_parts

head,tail=preview_parts(3)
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
"""
exec(compile(head+scenario+tail,str(fixture),'exec'),{'__file__':str(fixture)})
print('PASS: provider failure, progress replay, stop, confirmed dispatch, cold history')
