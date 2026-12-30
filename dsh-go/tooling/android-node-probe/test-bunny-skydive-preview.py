# SPDX-License-Identifier: AGPL-3.0-only
"""Linux socketpairs, real preview bootstrap, SQLite, synthetic model and surface."""
from preview_fixture import fixture, preview_parts

head, tail = preview_parts(3)
start = head.index("    if (web?.browser === 'status')")
head = head[:start]+"""
    if (web?.phone) {
      if (modelId !== 'worker') throw Error('wrong_role');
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
                workers=providers[-6:]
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
                sky('close',**scope(s))
            if step==2:
                other=request('bunny/skydive',dict(op='open'))
                assert other['selection']['modelId']=='worker'
                assert not other['runId'] and not other['pending'] and other['caption'] is None
                request('bunny/skydive',dict(op='input',**scope(s),**fields,order=2,text='late'),expect=409)
"""
exec(compile(head+scenario+tail,str(fixture),'exec'),{'__file__':str(fixture)})
print('PASS: scoped Skydive role, approval boundary, process restart and stale window')
