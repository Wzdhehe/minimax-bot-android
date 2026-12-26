# SPDX-License-Identifier: AGPL-3.0-only
from pathlib import Path
import sys
from examples import examples
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'android-node-probe'))
from preview_fixture import fixture,preview_parts
head,tail=preview_parts(3)
head=head.replace('    const slot = modelIds.indexOf(modelId);', """
    if(!web && JSON.parse(payload).request) {
      const q=JSON.parse(payload).request;
      const sys=JSON.stringify(q.system??q.messages.filter(x=>x.role==='system'));
      write('/proc/self/cwd/guide',sys.includes('Mobile inline charts')?'1':'0',{flag:'a'});
    }
    const slot = modelIds.indexOf(modelId);""")
scenario=r"""
            if step==1:
                assert state['widgetsEnabled']
                chunk,rest=example.split('mavis-data',1)
                fd=providers.pop(0)
                raw(fd,[dict(type='content_block_delta',delta=dict(type='text_delta',text=chunk))],False)
                request('bunny/send',dict(text='Plot an interactive sine curve'))
                for _ in range(30):
                    time.sleep(.05)
                    active=request('bunny/progress')['active']
                    if active and active.get('widgetDraft'):break
                assert active and active.get('widgetDraft')==chunk
                fd.sendall(b'data: '+json.dumps(dict(type='content_block_delta',delta=dict(type='text_delta',text='mavis-data'+rest))).encode()+b'\n\ndata: {"type":"message_stop"}\n\ndata: [DONE]\n\n')
                fd.shutdown(socket.SHUT_WR)
                rows=wait_for('completed')['messages']
                assert rows[-1]['text']==example
                action('assignment_create',dict(prompt='Draw an interactive plot',done_when=['present plot']))
                response('Assigned')
                raw(providers[-6],[dict(type='content_block_delta',delta=dict(type='text_delta',text=example))])
                request('bunny/send',dict(text='Delegate the plot to a task'))
                wait_for('completed')
                sid,=[t['id'] for t in request('bunny/spaces',dict(op='list'))['tasks']]
                for _ in range(60):
                    page=request('bunny/task',dict(sessionId=sid))
                    if page['task']['state']=='completed':break
                    time.sleep(.1)
                assert page['widgetsEnabled'] and any(e['payload'].get('text')==example for e in page['events'])
                assert '1' in Path(work,'guide').read_text()
                request('bunny/widgets',dict(enabled=False))
            if step==2:
                assert not state['widgetsEnabled'] and any(m.get('text')==example for m in state['messages'])
                assert not request('bunny/task',dict(sessionId=sid))['widgetsEnabled']
                response('Plain reply')
                request('bunny/send',dict(text='Plain response only'))
                assert wait_for('completed')['messages'][-1]['text']=='Plain reply'
                assert Path(work,'guide').read_text().endswith('0')
"""
exec(compile(head+scenario+tail,str(fixture),'exec'),{'__file__':str(fixture),'example':examples()[11]})
print('PASS: stream through broker, main/task persistence, cold restart, guide disabled')
