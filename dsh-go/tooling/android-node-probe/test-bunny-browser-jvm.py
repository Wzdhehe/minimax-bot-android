# SPDX-License-Identifier: AGPL-3.0-only
"""Extend the repository's pinned JVM broker suite without editing its runner."""
from pathlib import Path
import argparse, os, shutil, subprocess, tempfile

parser=argparse.ArgumentParser()
parser.add_argument('--wiring',action='store_true',help='apply the profile patch only in a disposable source tree')
args=parser.parse_args()
root=Path(__file__).resolve().parents[2]
os.chdir(root.parent)
platform=Path('dsh-go/app/android/app/src')
main=platform/'main/kotlin/io/github/ccch1mneyyy/dsh_app'
test=platform/'test/kotlin/io/github/ccch1mneyyy/dsh_app/bot'
runner=root/'tooling/test-native-model-broker.sh'
embedding=Path(os.environ['FLUTTER_EMBEDDING']).resolve(strict=True)
with tempfile.TemporaryDirectory() as temp:
    folder=Path(temp)
    files=[*(main/'bot').glob('Browser*.kt'), main/'bot/BunnyBrowser.kt',main/'bot/PhoneSafety.kt',*test.glob('Browser*.kt')]
    if args.wiring:
        files.extend(main/'accounts'/name for name in ('Profiles.kt','DeviceSession.kt'))
    for path in files:
        target=folder/path
        target.parent.mkdir(parents=True,exist_ok=True)
        shutil.copyfile(path,target)
    if args.wiring:
        subprocess.run(['git','apply',root.parent/'docs/qa/v8-browser-wiring.patch'],cwd=folder,check=True)
    lines=runner.read_text().splitlines()
    compiler=next(i for i,s in enumerate(lines) if s.startswith('"$compiler" '))
    junit=next(i for i,s in enumerate(lines) if 'org.junit.runner.JUnitCore' in s)
    classes=['io.github.ccch1mneyyy.dsh_app.bot.'+path.stem for path in files if path.name.endswith('Test.kt')]
    assert len(classes)>=4
    lines.insert(junit+1,' '.join(classes)+' '+chr(92))
    lines.insert(compiler+1,' '.join('"$FIXTURE/'+str(path)+'"' for path in files)+' '+chr(92))
    lines.insert(compiler,'classpath="$classpath:$FLUTTER_EMBEDDING"')
    script=folder/'browser-jvm.sh'
    script.write_text('\n'.join('root_dir="$DSH_ROOT"' if s.startswith('root_dir=') else s for s in lines)+'\n')
    subprocess.run(['bash',script],env={**os.environ,'FIXTURE':temp,'DSH_ROOT':str(root),
        'FLUTTER_EMBEDDING':str(embedding)},check=True)
