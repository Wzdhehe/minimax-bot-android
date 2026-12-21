# SPDX-License-Identifier: AGPL-3.0-only
"""R6 Chief slice. Pinned Linux Preview and local model socket pairs only."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'android-node-probe'))
from preview_fixture import fixture, preview_parts

interrupt = sys.argv[-1] == '--interrupt-edit'
if interrupt:
    sys.argv.pop()
head, tail = preview_parts(steps=5 if interrupt else 4)
# Only the disposable child for the corrected approval gets a fault hook.
# Keep the actual addon, WAL, permission store, scheduler and bundle unchanged.
fault_hook = """
const prepare = module.exports.prototype.prepare;
module.exports.prototype.prepare = function(sql, ...args) {
  const stmt = prepare.call(this, sql, ...args);
  if (sql.includes('UPDATE preview_permission_requests') && sql.includes('outcome=?, result_json=?')) {
    return {run(...values) {
      if (values[0] === 'executed') process.kill(process.pid, 'SIGKILL');
      return stmt.run(...values);
    }};
  }
  return stmt;
};
"""
if interrupt:
    before_spawn = '        child = subprocess.Popen('
    assert head.count(before_spawn) == 1
    head = head.replace(before_spawn, """
        if step == 2:
            original_wrapper = wrapper
            wrapper = Path(work, 'crash-wrapper.cjs')
            wrapper.write_text(original_wrapper.read_text() + fault_hook)
        if step == 3:
            wrapper = original_wrapper
""" + before_spawn)
assert head.count("['worker'] * 6") == 1
head = head.replace("['worker'] * 6", "['worker'] * 10")
# Inspect the real model boundary. Record only booleans from the synthetic rows.
marker = "    const slot = modelIds.indexOf(modelId);"
assert head.count(marker)==1
head = head.replace(marker, """
    const request = JSON.parse(payload).request;
    if (!Array.isArray(request?.messages)) throw Error('missing_messages');
    write('/proc/self/cwd/csv-observations',JSON.stringify({
      modelId, rows:payload.includes('a,17') && payload.includes('b,25'),
      review:payload.includes('whether each cited source actually supports'),
      artifact:payload.includes('2,42'), name:payload.includes('units.csv'),
      tools:Boolean(request.tools?.length),
      summary:payload.includes('Synthesize these background task reports')
    })+'\\n',{flag:'a'});
""" + marker)
scenario = r"""
            if step == 1:
                def board():
                    return request('bunny/spaces',dict(op='list'))
                request('bunny/spaces',dict(op='settings',slots=2,autoWake=True,autoReview=True,
                                            autoRework=False,revision=board()['revision']))
                csv = 'part,units\na,17\nb,25\n'
                goal = 'Delegate the CSV sum and save units.csv.'
                total = 'rows,units\n2,42\n'
                final = 'Checked 2 rows, 42 units. See units.csv.'
                asset=request('bunny/attachment',dict(op='begin',name='parts.csv',mime='text/csv',size=len(csv)))['id']
                request('bunny/attachment',dict(op='chunk',id=asset,data=base64.b64encode(csv.encode()).decode()))
                request('bunny/attachment',dict(op='finish',id=asset))
                action('read_attachment',dict(id=asset,offset=0,limit=100))
                action('assignment_create',dict(prompt=goal+'\n'+csv,done_when=['Save the row count and sum to units.csv']))
                response('Assigned')
                request('bunny/send',dict(text=goal,file=dict(attachmentId=asset,name='parts.csv',local=True)))
                wait_for('completed')
                task, = request('bunny/tasks')['tasks']
                sid = task['sessionId']
                def pending(previous=None):
                    for _ in range(50):
                        page=request('bunny/task',dict(sessionId=sid))
                        item=page['task'].get('pendingRequest')
                        if item and item['requestId']!=previous:
                            assert item['kind']=='permission' and item['permission']['action']=='edit'
                            inbox,=request('bunny/task/inbox')['requests']
                            assert inbox['request']['requestId']==item['requestId']
                            return item['requestId']
                        time.sleep(.05)
                    raise AssertionError((page['task']['state'],page['events'][-3:]))
                def approve(rid,expect=200):
                    return request('bunny/task/permission',dict(requestId=rid,decision='allow'),expect=expect)
                def race(rid):
                    # Write both requests before reading either response. Each UI
                    # caller has a one-shot socket and the same immutable request.
                    data=json.dumps(dict(requestId=rid,decision='allow')).encode()
                    wire=(f'POST /bunny/task/permission HTTP/1.1\r\nHost: 127.0.0.1:45123\r\n'
                          f'Authorization: Bearer {token}\r\nContent-Type: application/json\r\n'
                          f'Content-Length: {len(data)}\r\nConnection: close\r\n\r\n').encode()+data
                    sockets=[peers.pop(0),peers.pop(0)]
                    status=[]
                    for conn in sockets:
                        conn.sendall(wire)
                    grant.sendall(b'gg')
                    for conn in sockets:
                        with conn:
                            reply=http.client.HTTPResponse(conn)
                            reply.begin()
                            status.append(reply.status)
                            result=json.loads(reply.read())
                            if reply.status==409:
                                assert result['error']=='bunny_task_request_closed',result
                    assert sorted(status)==[200,409],status
                def contents():
                    return request('bunny/files',dict(op='read',id=key))
                draft='rows,units\n2,pending\n'
                action('write',dict(path='units.csv',content=draft),target=providers[-10])
                action('edit',dict(file_path='units.csv',old_string='wrong',new_string='42'),target=providers[-9])
                first=pending()
                file,=request('bunny/files',dict(op='list'))['files']
                key=file['id']
                original=contents()
                assert original['text']==draft
                action('edit',dict(file_path='units.csv',old_string='pending',new_string='42'),target=providers[-8])
                race(first)
                approve(first,409)
                second=pending(first)
                assert contents()['version']==original['version'] and contents()['text']==draft
                assert not request('bunny/task/inbox')['reports']['replies']
                child.kill()
                assert child.wait(timeout=5)==-9
                continue
            if step == 2:
                assert pending()==second
                assert contents()['version']==original['version'] and contents()['text']==draft
                approve(first,409)
                if interrupt:
                    try:
                        approve(second)
                    except (ConnectionResetError, http.client.RemoteDisconnected):
                        pass
                    assert child.wait(timeout=5) == -9
                    continue
                response(json.dumps(dict(verdict='pass',reason='17 plus 25 is 42 across two rows')))
                response(final)
                raw(providers[-10],[dict(type='content_block_delta',delta=dict(type='text_delta',text='Saved units.csv with 2 rows, 42 units'))])
                race(second)
                approve(second,409)
                for _ in range(50):
                    time.sleep(.1)
                    if request('bunny/task/inbox')['reports']['replies']: break
                page = request('bunny/task',dict(sessionId=sid))
                assert page['task']['state']=='completed',page['task']['state']
                assert page['task']['review']['verdict']=='pass', page['task'].get('review')
                edits=[e['payload'] for e in page['events'] if e['type']=='tool.finished' and e['payload']['name']=='edit']
                assert [e['status'] for e in edits]==['awaiting_approval','failed','awaiting_approval','completed']
                failure=json.loads(edits[1]['result'])
                assert failure['ok'] is False and failure['error'],failure
                outcomes=[e['payload']['outcome'] for e in page['events'] if e['type']=='round.ended' and e['payload'].get('outcome')]
                assert outcomes==['failed','executed'],outcomes
                version=contents()['version']
                assert version!=original['version']
                artifacts = [e['payload'] for e in page['events'] if e['type']=='artifact.delivered']
                assert artifacts and {a['artifactId'] for a in artifacts}=={key},artifacts
                def verify():
                    task, = request('bunny/tasks')['tasks']
                    assert task['sessionId']==sid
                    output = request('bunny/files',dict(op='read',id=key))
                    file,=request('bunny/files',dict(op='list'))['files']
                    assert file['id']==key and output['version']==version
                    assert output['source']=='task:'+sid and output['text']==total
                    report, = [m for m in request('bunny/state')['messages'] if m.get('taskReport')]
                    assert report['taskReport']['taskId']==sid
                    assert report['chiefReply']==final, report.get('chiefReply')
                    assert [f['id'] for f in report['files']]==[key]
                    assert request('bunny/task/inbox')['reports']['replies']==1
                    observations=[json.loads(line) for line in Path(work,'csv-observations').read_text().splitlines()]
                    assert len([o for o in observations if o['modelId']=='worker'])==4,observations
                    assert observations[0]['tools'] and not observations[0]['rows']
                    assert observations[1]['rows'] and observations[1]['modelId']=='assistant',observations
                    assert any(o['rows'] and o['modelId']=='worker' for o in observations),observations
                    review,=[o for o in observations if o['review']]
                    assert review['artifact'] and review['name'] and not review['tools'],observations
                    summary,=[o for o in observations if o['summary']]
                    assert summary['name'],observations
                    usage = board()['usage']
                    assert usage['wake']==1 and usage['autoReview']==1, usage
                verify()
                child.kill()
                assert child.wait(timeout=5)==-9
                continue
            if interrupt and step in (3, 4):
                page=request('bunny/task',dict(sessionId=sid))
                assert page['task']['state']=='failed',page['task']['state']
                outcomes=[e['payload'].get('outcome') for e in page['events']]
                assert outcomes.count('needs_review')==1 and 'executed' not in outcomes,outcomes
                assert [f['id'] for f in request('bunny/files',dict(op='list'))['files']]==[key]
                assert not request('bunny/task/inbox')['requests']
                approve(second,409)
                output=contents()
                assert output['text']==total and output['source']=='task:'+sid
                assert output['version']!=original['version']
                if step==3:
                    interrupted_version=output['version']
                    child.kill()
                    assert child.wait(timeout=5)==-9
                    continue
                time.sleep(2.5)
                assert contents()['version']==interrupted_version
                observations=[json.loads(line) for line in Path(work,'csv-observations').read_text().splitlines()]
                assert sum(o['modelId']=='worker' for o in observations)==3,observations
                assert not any(o['review'] for o in observations)
                assert not any(m.get('chiefReply') for m in request('bunny/state')['messages'])
            elif step == 3:
                # After the wake coalescing window any replay would consume a new model call.
                time.sleep(2.5)
                verify()
"""
exec(compile(head+scenario+tail,str(fixture),'exec'),{'__file__':str(fixture),'interrupt':interrupt,'fault_hook':fault_hook})
if interrupt:
    print('PASS: R6 interrupted CSV edit needs review after two restarts')
else:
    print('PASS: R6 Chief CSV dispatch, approval races, failed edit, SIGKILL while waiting, corrected edit, one summary and restart')
