# SPDX-License-Identifier: AGPL-3.0-only
"""Count Ubuntu bridge calls before the fixture rejects unknown native tools."""
from preview_fixture import fixture, preview_parts

head, tail = preview_parts()
marker = '    const {web} = JSON.parse(payload);'
assert head.count(marker) == 1
head = head.replace(marker, marker + """
    if (web?.ubuntu) {
      write('/proc/self/cwd/unexpected-ubuntu', '1');
      throw Error('unexpected_ubuntu');
    }
""")
scenario = r"""
            if step == 1:
                for i in range(3):
                    text = 'verified-' + str(i)
                    response(text)
                    request('bunny/send', dict(text='hello ' + str(i)))
                    assert wait_for('completed')['messages'][-1]['text'] == text
                    request('bunny/progress')
                    request('bunny/task/inbox')
            assert not Path(work, 'unexpected-ubuntu').exists()
"""
exec(compile(head + scenario + tail, str(fixture), 'exec'), {'__file__': str(fixture)})
print('PASS: ordinary chat x3, zero Ubuntu bridge calls including run')
