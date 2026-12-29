# SPDX-License-Identifier: AGPL-3.0-only
from preview_fixture import fixture, preview_parts
head,tail=preview_parts(3)
# Record a single classification byte per real model socket, never payloads.
anchor='    const slot = modelIds.indexOf(modelId);'
assert head.count(anchor)==1
head=head.replace(anchor,r"""
    if(!web && modelId==='assistant'){
      const corrected=payload.includes('correction-B');
      if(corrected && (!payload.includes('progress-A') || payload.includes('uncommitted')))
        throw Error('incorrect_replay');
      write('/proc/self/cwd/model-flags',corrected?'C':'A',{flag:'a'});
    }
"""+anchor)
scenario=r"""
            if step == 1:
                action('send_to_user',dict(content=['progress-A'],end_turn=False))
                response('uncommitted',False)
                turn=request('bunny/send',dict(text='start-A'))
                for _ in range(35):
                    live=request('bunny/state')
                    if (live.get('active') or {}).get('progress')==1 and Path(work,'model-flags').exists() and Path(work,'model-flags').read_text()=='AA': break
                    time.sleep(.05)
                assert live['active']['progress']==1 and live['active']['canSteer']
                assert Path(work,'model-flags').read_text()=='AA'
                steer=dict(id=turn['id'],sessionId=live['active']['sessionId'],requestId='fixture-0001')
                payload=dict(text='correction-B',steer=steer,timezone='Asia/Shanghai')
                receipt=request('bunny/send',payload)
                assert receipt['accepted'] and receipt['id']==turn['id']
                assert request('bunny/send',payload)['duplicate']
                action('send_to_user',dict(content=['answer-B'],end_turn=True))
                result=wait_for('completed')
                assert sum(m['text']=='progress-A' for m in result['messages'])==1
                assert result['messages'][-1]['text']=='answer-B'
                assert Path(work,'model-flags').read_text()=='AAC'
                assert 'uncommitted' not in str(result['messages'])
                assert request('bunny/send',payload)['duplicate']
                request('bunny/send',dict(text='late',steer=dict(steer,requestId='fixture-0002')),expect=409)
            if step == 2:
                assert any(m.get('steering') and m['steering'][0]['text']=='correction-B' for m in state['messages'])
                action('send_to_user',dict(content=['cold-ack'],end_turn=True))
                request('bunny/send',dict(text='cold-followup'))
                assert wait_for('completed')['messages'][-1]['text']=='cold-ack'
                assert Path(work,'model-flags').read_text()=='AACC'
"""
exec(compile(head+scenario+tail,str(fixture),'exec'),{'__file__':str(fixture)})
print('PASS main progress, steering, duplicate, stale and cold restart')
