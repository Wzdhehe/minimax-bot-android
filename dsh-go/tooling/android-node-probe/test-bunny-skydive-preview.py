# SPDX-License-Identifier: AGPL-3.0-only
"""Linux socketpairs, real preview bootstrap, SQLite, synthetic model and surface."""
from preview_fixture import fixture, preview_parts

head, tail = preview_parts(3)
head = head.replace("apiFormat='anthropic-messages')]))))","""apiFormat='anthropic-messages'),
              dict(providerId='bunny-subscription',enabled=True,name='Fixture',models=['DeepSeek-Flash'],
                apiFormat='anthropic-messages',modelSettings=[dict(modelId='DeepSeek-Flash',effortOptions=['none','high'],
                  modalities=dict(input=['text','image'],output=['text']))])]))))""")
head = head.replace("['worker'] * 6","['worker'] * 6 + ['DeepSeek-Flash'] * 2")
head = head.replace("if(providerId!=='native' || slot < 0)","""
    if(providerId==='bunny-subscription'){
      const req=JSON.parse(payload).request;
      if(modelId!=='DeepSeek-Flash' || req?.model!==modelId || req.thinking?.type!=='disabled' ||
         !req.tools?.some(t=>t.name==='phone_flow' && t.input_schema?.properties?.screenshot))
        throw Error('invalid_sky_request');
    }else if(providerId!=='native' || slot < 0)""")
start = head.index("    if (web?.browser === 'status')")
head = head[:start]+"""
    if (web?.phone) {
      if (modelId !== 'worker' && modelId !== 'DeepSeek-Flash') throw Error('wrong_role');
      const slot = modelIds.indexOf(modelId);
      modelIds.splice(slot,1);
      return providers.splice(slot,1)[0];
    }
"""+head[start:]
scenario = r"""
            if step == 1:
                def sky(op, **data):
                    return request('bunny/skydive',dict(op=op,**data))
                opened=sky('open')
                assert opened['selection']['modelId']=='assistant'
                def scope(s):
                    return {k:s[k] for k in ('sessionId','runId','revision')}
                s=sky('select',**scope(opened),selection=dict(modelId='worker',providerId='native'))
                assert s['selection']['modelId']=='worker'
                assert request('bunny/state')['assistant']['modelId']=='assistant'
                workers=providers[-8:-2]
                def phone(**data):
                    target=workers.pop(0)
                    raw(target,[dict(web=dict(phone=True,**data))],False)
                    target.sendall(b'data: [DONE]\n\n')
                    target.shutdown(socket.SHUT_WR)
                phone(app='test.fixture',vision=False)
                action('phone_flow',dict(app='test.fixture',mode='act',steps=[dict(op='expect',target='A')]),target=workers.pop(0))
                fields=dict(app='test.fixture',targetId='one',pageId='first')
                s=sky('input',**scope(s),**fields,order=1,text='fixture')
                while s['pending']:
                    s=sky('watch',**scope(s),seq=s['seq'])
                assert s['approval']['read'] and not s['runId']
                assert not request('bunny/state')['messages']
                sky('deny',**scope(s),commandId=s['approval']['commandId'])
                s=sky('select',**scope(s),selection=dict(providerId='bunny-subscription',modelId='DeepSeek-Flash',effort='none'))
                assert s['selection']['effort']=='none'
                raw(providers[-2],[dict(web=dict(phone=True,app='test.fixture',vision=True))],False)
                providers[-2].sendall(b'data: [DONE]\n\n')
                providers[-2].shutdown(socket.SHUT_WR)
                s=sky('input',**scope(s),**fields,order=2,text='question')
                assert s['pending']
                # Withhold the Skydive reply until the main user turn completes.
                action('send_to_user',dict(content=['Parallel reply'],end_turn=True))
                request('bunny/send',dict(text='Parallel fixture'))
                chat=wait_for('completed')
                assert chat['messages'][-1]['text']=='Parallel reply'
                assert sky('watch',**scope(s),seq=-1)['pending']
                raw(providers[-1],[dict(type='content_block_delta',delta=dict(type='text_delta',text='visible'))])
                while s['pending']:
                    s=sky('watch',**scope(s),seq=s['seq'])
                assert s['caption']['text']=='visible' and s['caption']['final'] and not s['runId']
                assert request('bunny/state')['task']['modelId']=='worker'
                sky('select',**scope(s),selection=dict(modelId='worker',providerId='native'))
                sky('close',**scope(s))
            if step==2:
                other=request('bunny/skydive',dict(op='open'))
                assert other['selection']['modelId']=='worker'
                assert not other['runId'] and not other['pending'] and other['caption'] is None
                request('bunny/skydive',dict(op='input',**scope(s),**fields,order=2,text='late'),expect=409)
"""
exec(compile(head+scenario+tail,str(fixture),'exec'),{'__file__':str(fixture)})
print('PASS: scoped Skydive role, approval boundary, process restart and stale window')
