# SPDX-License-Identifier: AGPL-3.0-only
"""Exercise both persisted role selectors and inspect the native bridge, offline."""
from preview_fixture import fixture, preview_parts

head, tail = preview_parts(3)
head = head.replace("models=['assistant','worker']", "models=['ds1214']")
head = head.replace("providerId='native'", "providerId='bunny-subscription'")
head = head.replace("['assistant'] * 25 + ['worker'] * 6", "['ds1214'] * 6")
head = head.replace("providerId!=='native'", """providerId!=='bunny-subscription' ||
        modelId!=='ds1214' || JSON.parse(payload).request.model!=='ds1214'""")
head = head.replace("if step in (1, 3,", "if step in (1, 2, 3,")
head = head.replace("in [('assistant','assistant'),('task','worker')]:",
                    "in ([('assistant','ds1214'),('task','ds1214')] if step == 1 else []):")
scenario = """
            if step == 2:
                for role in ('assistant','task'):
                    assert state[role]['providerId']=='bunny-subscription'
                    assert state[role]['modelId']=='ds1214'
                action('assignment_create',dict(prompt='Check fixture',done_when=['Return fixture result']))
                # Chief and worker can consume their sockets in either order.
                response('fixture result')
                response('fixture result')
                request('bunny/send',dict(text='Delegate the fixture check'))
                wait_for('completed')
                for _ in range(40):
                    tasks=request('bunny/spaces',dict(op='list'))['tasks']
                    if tasks and tasks[0]['state']=='completed':
                        break
                    time.sleep(.05)
                assert tasks and tasks[0]['state']=='completed', tasks
"""
exec(compile(head+scenario+tail, str(fixture), 'exec'), {'__file__': str(fixture)})
print('PASS subscription: assistant + task persisted, restarted, serialized ds1214')
