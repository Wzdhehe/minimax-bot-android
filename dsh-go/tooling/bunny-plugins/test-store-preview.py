# SPDX-License-Identifier: AGPL-3.0-only
"""Use Preview's real bootstrap, bearer endpoint and SQLite across process restarts."""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'android-node-probe'))
from preview_fixture import fixture, preview_parts

head, tail = preview_parts(3)
scenario = r"""
            import base64, zipfile, io
            def store(op, **fields):
                return request('bunny/plugins',dict(op=op, **fields))
            def sample_package(version, text):
                archive=io.BytesIO()
                with zipfile.ZipFile(archive, 'w') as z:
                    z.writestr('plugin.json', json.dumps(dict(
                        name='portable', version=version,description='Test',
                        **{'$schema':'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json'})))
                    z.writestr('skills/notes/SKILL.md','---\nname: notes\ndescription: test\n---\n'+text)
                return base64.b64encode(archive.getvalue()).decode()
            key='plugin:portable'
            if step==0:
                assert store('install',kind='local',bytes=sample_package('1.0.0','initial'))==dict(id=key)
                assert store('enable',id=key,enabled=True)=={}
                assert store('marketPage',cursor='',page=dict(plugins=[dict(name='portable',version='2.0.0')]))=={}
            if step==1:
                assert store('marketPage',cursor='')['page']['plugins'][0]['name']=='portable'
                assert store('list')['items'][0]['enabled']
                args=dict(kind='local',name='portable',previous='1.0.0',bytes=sample_package('2.0.0','updated'))
                args['expectedRevision']=store('previewUpdate',**args)['revision']
                assert store('install',**{**args,'bytes':sample_package('2.0.0','different')})==dict(pluginError='CONFLICT')
                assert 'initial' in store('view',name='portable:notes')['content']
                assert store('install',**args)==dict(id=key)
            if step==2:
                assert not store('list')['items'][0]['enabled']
                assert 'updated' in store('view',name='portable:notes')['content']
                assert store("list")["items"][0]["canRollback"] is True
                plan=store("previewRollback",id=key)
                assert plan["version"]=="1.0.0",plan
                assert store("rollback",id=key,expectedRevision=plan["revision"])==dict(id=key)
                assert not store("list")["items"][0].get("canRollback")
                assert not store("list")["items"][0]["enabled"]
                assert "initial" in store("view",name="portable:notes")["content"]
                assert store('delete',id=key)=={}
                assert not store('list')['items']
"""
exec(compile(head+scenario+tail,str(fixture),'exec'),{'__file__':str(fixture)})
print('PASS: Android Preview store, offline page, update, restart, removal')
