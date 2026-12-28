# SPDX-License-Identifier: AGPL-3.0-only
"""Real Preview and SQLite, synthetic read-only host binding. No network."""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'android-node-probe'))
from preview_fixture import fixture, preview_parts

head,tail=preview_parts(2)
assert "return 'local|fixture';" in head
head=head.replace("return 'local|fixture';", """
      try {return read('/proc/self/cwd/profile','utf8');}
      catch {return 'profile-A|first';}
""")
scenario=r"""
            import io,zipfile
            def switch(identity):
                Path(work,'profile').write_text(identity)
                plugin_session.clear()
            def op(operation,**fields):
                return request('bunny/plugins',dict(op=operation,**fields))
            def package(version,text):
                buf=io.BytesIO()
                with zipfile.ZipFile(buf,'w') as z:
                    z.writestr('plugin.json',json.dumps(dict(name='portable',version=version,description='test',
                      **{'$schema':'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json'})))
                    z.writestr('skills/notes/SKILL.md','---\nname: notes\ndescription: data\n---\n'+text)
                return base64.b64encode(buf.getvalue()).decode()
            key='plugin:portable'
            if step==0:
                assert op('install',kind='local',bytes=package('1.0.0','A_ONLY'))==dict(id=key)
                assert op('enable',id=key,enabled=True)=={}
                assert 'A_ONLY' in op('view',name='portable:notes')['content']
                assert op('list',owner='profile-B')==dict(pluginError='INVALID_ACTION')
                old=plugin_session[0]
                # A download is held by the old admin while the profile switches.
                late=package('2.0.0','A_LATE')
                switch('profile-B|second')
                assert not op('list')['items']
                assert op('install',kind='local',bytes=late,pluginSession=old)==dict(pluginError='ACCOUNT_CHANGED')
                assert op('install',kind='local',bytes=package('2.0.0','B_ONLY'))==dict(id=key)
                assert op('enable',id=key,enabled=True)=={}
                assert 'B_ONLY' in op('view',name='portable:notes')['content']
                assert op('delete',id=key,pluginSession=old)==dict(pluginError='ACCOUNT_CHANGED')
                switch('local|logout')
                assert not op('list')['items']
                switch('profile-A|third')
                assert op('delete',id=key,pluginSession=old)==dict(pluginError='ACCOUNT_CHANGED')
                assert 'A_ONLY' in op('view',name='portable:notes')['content']
                switch('bad')
                assert op('list',pluginSession=old)==dict(pluginError='ACCOUNT_CHANGED')
                switch('profile-A|fourth')
            else:
                assert 'A_ONLY' in op('view',name='portable:notes')['content']
                switch('profile-B|restored')
                assert 'B_ONLY' in op('view',name='portable:notes')['content']
                switch('profile-A|fifth')
                assert op('list')['items'][0]['version']=='1.0.0'
                assert 'A_ONLY' in op('view',name='portable:notes')['content']
"""
exec(compile(head+scenario+tail,str(fixture),'exec'),{'__file__':str(fixture)})
print('PASS: dual profile, stale download, logout, ABA, invalid host, restart')
