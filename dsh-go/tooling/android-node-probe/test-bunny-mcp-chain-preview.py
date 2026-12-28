# SPDX-License-Identifier: AGPL-3.0-only
"""Android bootstrap and real JS permission store with simulated native FDs."""
from pathlib import Path
from preview_fixture import fixture, preview_parts

head, tail = preview_parts()
head = head.replace("['assistant'] * 25","['assistant'] * 68")
# Extra approval turns need separate HTTP sockets in addition to the model FDs.
head=head.replace("range(200 if step == 12 else 100)", "range(180)")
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
                import base64,threading,zipfile,io
                def manage(**fields):
                    return request('bunny/plugins',fields)
                def package(version,commit):
                    blob=io.BytesIO()
                    with zipfile.ZipFile(blob,'w') as z:
                        z.writestr('repo/.minimax-plugin/marketplace.json',json.dumps(dict(schemaVersion=1,plugins=[
                            dict(name='demo',path='plugins/demo',deliveryTargets=['desktop'])])))
                        root='repo/plugins/demo/'
                        z.writestr(root+'.minimax-plugin/plugin.json',json.dumps(dict(schemaVersion=1,name='demo',
                            version=version,author='Test',description='Inspect files',icon='icon.png',category='Other',
                            exampleQueries=[],apps=[],mcpServers=['remote.mcp.json'],skills=['skills/review/SKILL.md'])))
                        z.writestr(root+'remote.mcp.json',json.dumps(dict(schemaVersion=1,mcpServers=dict(
                            api=dict(type='streamable-http',url='https://example.org/mcp')))))
                        z.writestr(root+'icon.png',b'icon')
                        z.writestr(root+'skills/review/SKILL.md','---\nname: review\ndescription: Inspect data\n---\nTest.')
                    return dict(op='repository',kind='local',host='github.com',repo='test/demo',
                        commit=commit*40,subdir='',bytes=base64.b64encode(blob.getvalue()).decode())
                for version,sha in [('1.0.0','a'),('2.0.0','b')]:
                    pkg=package(version,sha)
                    index=manage(**pkg)
                    assert index.get('items')==['plugins/demo'],index
                    pkg['path']=index['items'][0]
                    plan=manage(**pkg)
                    assert plan.get('version')==version,plan
                    if sha=='b':
                        assert plan['previous']=='1.0.0'
                        pkg['expectedRevision']=plan['revision']
                    receipt=manage(**pkg,confirm=plan['digest'])
                    assert receipt['id']=='plugin:demo',receipt
                    installed=manage(op='list')['items'][0]
                    assert not installed['enabled'] and installed['git']['commit']==sha*40
                    manage(op='enable',id=receipt['id'],enabled=True)
                    sources=manage(op='mcpSources')['items']
                    assert len(sources)==1 and sources[0]['revision']==installed['revision']
                    if sha=='a': previous=sources[0]
                assert sources[0]['revision']!=previous['revision']
                service=dict(**sources[0],generation='v1',enabled=True)
                calls=[]
                def reply(**fields):
                    fd=providers.pop(0)
                    raw(fd,[dict(web=dict(mcp=dict(ok=True,**fields)))],False)
                    fd.sendall(b'data: [DONE]\n\n')
                    fd.shutdown(socket.SHUT_WR)
                def catalog():
                    reply(owner='local',services=[service])
                catalog()
                action('tool_search',dict(service=service['id'],query='lookup'))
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
                        if q['op']=='catalog':
                            catalog()
                            if len(calls)==3:
                                action('send_to_user',dict(content=['Connector discovery complete'],end_turn=True))
                                return
                        elif q['op']=='open':
                            assert q['service']=='demo.api' and q['revision']=='v1'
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
                server=threading.Thread(target=serve,daemon=True)
                server.start()
                request('bunny/send',decision)
                assert 'Connector discovery complete' in wait_for('completed')['messages'][-1]['text']
                server.join(1)
                assert calls==['initialize','notifications/initialized','tools/list'],calls
                request('bunny/send',decision,expect=409)
                import os
                # Optional integration after the store adapter is available.
                if os.getenv('BUNNY_V11_COMPOSER')=='1':
                    catalog()
                    items=request('bunny/composerCatalog',{})['items']
                    skill=next(r for r in items if r['kind']=='skill' and r['id']=='plugin:demo')
                    refs=[{k:skill[k] for k in ('kind','name','id','revision')}]
                    assert request('bunny/composerCatalog',dict(role='task'),expect=409)['error']=='composer_reselect'
                    for _ in range(4):catalog()  # admission, device, coordinator, model
                    action('skill',dict(name=skill['name']))
                    catalog()
                    catalog()
                    action('send_to_user',dict(content=['Selected review complete'],end_turn=True))
                    catalog()
                    request('bunny/send',dict(text='Review',selections=refs))
                    messages=wait_for('completed')['messages']
                    assert 'Selected review complete' in messages[-1]['text']
                    assert any(row.get('selections')==refs for row in messages)
                manage(op='enable',id='plugin:demo',enabled=False)
                if os.getenv('BUNNY_V11_COMPOSER')=='1':
                    catalog()
                    assert request('bunny/send',dict(text='Retry',selections=refs),expect=409)['error']=='composer_reselect'
                assert manage(op='mcpSources')['items']==[]
                manage(op='delete',id='plugin:demo')
                assert not manage(op='list')['items']
                local=dict(granted=True,generation='revision1',zone='UTC',today='2026-03-01')
                reply(owner='local',services=[],calendar=local)
                action('android_calendar_list',dict(start='2026-03-01',end='2026-03-02'))
                request('bunny/send',dict(text='Check my calendar today'))
                row=wait_for('completed')['messages'][-1]
                card=row['ask']['permission']
                assert card['action']=='android_calendar_list' and card['targetVersion']
                decision=dict(text='Allow',askId=row['id'],permission=dict(decision='allow',
                    **{k:card[k] for k in ('schemaVersion','requestId','digest','targetVersion')}))
                reply(owner='local',services=[],calendar=local)
                reply(events=[dict(title='private-calendar-entry',start='2026-03-01T08:00Z')])
                action('send_to_user',dict(content=['Calendar checked'],end_turn=True))
                request('bunny/send',decision)
                transcript=wait_for('completed')['messages']
                assert 'Calendar checked' in transcript[-1]['text'],transcript[-1]
                assert 'private-calendar-entry' not in json.dumps(transcript)
                reads=[q for q in (json.loads(f.read_text()) for f in Path(work).glob('mcp-[0-9]*')) if q['op']=='calendar']
                assert len(reads)==1 and reads[0]['approval']==card['requestId'],reads
                request('bunny/send',decision,expect=409)
                for name,op,args in [('android_clock_read','clock',{}),
                        ('android_location_get','location',{}),
                        ('android_alarm_set','alarm',dict(at='2026-03-02T07:15',label='coffee'))]:
                    reply(owner='local',services=[],clock=local,location=local)
                    action(name,args)
                    request('bunny/send',dict(text='Check device '+op))
                    row=wait_for('completed')['messages'][-1]
                    card=row['ask']['permission']
                    assert card['action']==name and card['targetVersion']
                    decision=dict(text='Allow',askId=row['id'],permission=dict(decision='allow',
                        **{k:card[k] for k in ('schemaVersion','requestId','digest','targetVersion')}))
                    reply(owner='local',services=[],clock=local,location=local)
                    reply(data='private-device-result')
                    action('send_to_user',dict(content=['Checked '+op],end_turn=True))
                    request('bunny/send',decision)
                    transcript=wait_for('completed')['messages']
                    assert 'Checked '+op in transcript[-1]['text'],transcript[-1]
                    assert 'private-device-result' not in json.dumps(transcript)
                    request('bunny/send',decision,expect=409)
                    calls=[q for q in (json.loads(f.read_text()) for f in Path(work).glob('mcp-[0-9]*')) if q['op']==op]
                    assert len(calls)==1 and calls[0]['approval']==card['requestId'],calls
                    assert all(calls[0][k]==v for k,v in args.items())
"""
exec(compile(head+scenario+tail,str(fixture),'exec'),{'__file__':str(fixture)})
print('PASS: Linux Android bootstrap MCP catalog, approval, native stream, discovery, calendar, clock, alarm, location and duplicate rejection')
