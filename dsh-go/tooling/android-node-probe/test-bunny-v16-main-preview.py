# SPDX-License-Identifier: AGPL-3.0-only
"""Real bootstrap and SQLite with synthetic profile bindings."""
from preview_fixture import fixture, preview_parts

head, tail = preview_parts(3)
head = head.replace("return 'local|fixture';", """
      try { return read('/proc/self/cwd/profile','utf8'); }
      catch { return 'profile-A|first'; }
""")
scenario = """
            if step==1:
                action('send_to_user',dict(content=['Shared'],end_turn=True))
                request('bunny/send',dict(text='Hi'))
                first=wait_for('completed')
                sid=first['mainSessionId']
                assert first['messages'][-1]['text']=='Shared'
                timeline_ids=[m['id'] for m in first['messages']]
                inbox=request('bunny/task/inbox')
                assert inbox['mainSessionId']==sid and inbox['historyScope']==first['historyScope']
                assert 'profile-A' not in first['historyScope']
                for profile in ('profile-A|rotated','profile-B|second','profile-A|third'):
                    Path(work,'profile').write_text(profile)
                    state=request('bunny/state')
                    assert state['mainSessionId']==sid
                    assert [m['id'] for m in state['messages']]==timeline_ids
                    assert (state['historyScope']==first['historyScope'])==profile.startswith('profile-A')
                    assert state['historyEpoch']!=first['historyEpoch']
                page=request('bunny/history',dict(before=timeline_ids[-1]))
                assert page['before']==timeline_ids[-1] and page['mainSessionId']==sid
                assert page['historyEpoch']==state['historyEpoch']
                action('send_to_user',dict(content=['Working'],end_turn=False))
                response('Pending',False)
                turn=request('bunny/send',dict(text='Next'))
                for _ in range(40):
                    time.sleep(.05)
                    progress=request('bunny/progress')
                    if (progress.get('active') or {}).get('progress')==1:
                        break
                assert progress['active']['progress']==1
                assert progress['active']['historyEpoch']==state['historyEpoch']
                Path(work,'profile').write_text('profile-B|fourth')
                changed=request('bunny/state')
                assert changed['historyEpoch']!=progress['active']['historyEpoch']
                if changed['active']:
                    assert changed['active']['historyEpoch']==progress['active']['historyEpoch']
                    request('bunny/stop',turn)
                    changed=wait_for('aborted')
                timeline_ids=[m['id'] for m in changed['messages']]
            if step==2:
                restored=request('bunny/state')
                assert restored["mainSessionId"]==sid,(len(timeline_ids),len(restored["messages"]))
                assert [m["id"] for m in restored["messages"]]==timeline_ids,(len(timeline_ids),len(restored["messages"]))
"""
exec(compile(head+scenario+tail,str(fixture),'exec'),{'__file__':str(fixture)})
print('PASS: shared device timeline, scope and epoch, cursor echo, restart')
