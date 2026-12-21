# SPDX-License-Identifier: AGPL-3.0-only
"""Android bootstrap and real JS permission store with simulated native FDs."""
from pathlib import Path
fixture = Path(__file__).with_name('test-bunny-preview.py')
src = fixture.read_text()
head = src[:src.index('            if step == 15:',src.index('def wait_for(status)'))].replace('range(16)):', 'range(2)):').replace("['assistant'] * 25","['assistant'] * 48")
tail = src[src.index("            child.stdin.write(b'q')"):src.index("if os.environ.get('BUNNY_HELPER_ONLY')!=")]
head=head.replace('const modelIds =','let counter=0;const modelIds =')
start = head.index("    if (web?.browser === 'status')")
head=head[:start]+"""
    if(web?.mcp){
      const slot=modelIds.indexOf('assistant');
      if(slot<0||modelId!=='assistant')throw Error('wrong_model');
      write('/proc/self/cwd/mcp-'+counter++,JSON.stringify(web.mcp));
      modelIds.splice(slot,1);
      return providers.splice(slot,1)[0];
    }
"""+head[start:]
scenario=r"""
            if step==1:
                import base64,threading
                service=dict(id='demo',generation='v1',enabled=True,transport='streamable-http',url='https://example.org/mcp')
                calls=[]
                def reply(**fields):
                    fd=providers.pop(0)
                    raw(fd,[dict(web=dict(mcp=dict(ok=True,**fields)))],False)
                    fd.sendall(b'data: [DONE]\n\n')
                    fd.shutdown(socket.SHUT_WR)
                def catalog():
                    reply(owner='local',services=[service])
                catalog()
                action('tool_search',dict(service='demo',query='lookup'))
                request('bunny/send',dict(text='Look up the demo connector tools'))
                row=wait_for('completed')['messages'][-1]
                card=row['ask']['permission']
                assert card['action']=='tool_search' and card['targetVersion']
                decision=dict(text='Allow',askId=row['id'],permission=dict(decision='allow',
                    **{k:card[k] for k in ('schemaVersion','requestId','digest','targetVersion')}))
                catalog()
                def serve():
                    buffers={}
                    for i in range(2,22):
                        f=Path(work,'mcp-'+str(i))
                        for _ in range(400):
                            if f.exists() and f.stat().st_size:break
                            time.sleep(.002)
                        q=json.loads(f.read_text())
                        if q['op']=='open':
                            assert q['approval']==card['requestId']
                            rpc=json.loads(q['body'])
                            calls.append(rpc['method'])
                            result=dict(protocolVersion='2025-06-18',capabilities={}) if len(calls)==1 else dict(tools=[dict(name='lookup',inputSchema=dict(type='object'))])
                            buffers[str(i)]=json.dumps(dict(jsonrpc='2.0',id=rpc.get('id'),result=result)).encode()
                            reply(handle=str(i),status=200,headers={'content-type':'application/json'})
                        elif q['op']=='read':
                            b=buffers.pop(q['handle'],None)
                            if b:reply(bytes=base64.b64encode(b).decode())
                            else:reply(done=True)
                        else:
                            assert q['op']=='close'
                            reply()
                            if len(calls)==3:
                                response('Connector discovery complete')
                                return
                server=threading.Thread(target=serve,daemon=True)
                server.start()
                request('bunny/send',decision)
                assert 'Connector discovery complete' in wait_for('completed')['messages'][-1]['text']
                server.join(1)
                assert calls==['initialize','notifications/initialized','tools/list'],calls
                request('bunny/send',decision,expect=409)
"""
exec(compile(head+scenario+tail,str(fixture),'exec'),{'__file__':str(fixture)})
print('PASS: Linux Android bootstrap MCP catalog, approval, native stream, discovery and duplicate rejection')
