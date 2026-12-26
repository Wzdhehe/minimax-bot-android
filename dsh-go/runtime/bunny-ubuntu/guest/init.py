#!/opt/python/bin/python3 -I
# SPDX-License-Identifier: AGPL-3.0-only
"""PID 1 inside a disposable ARM guest. The host treats all replies as untrusted."""
import base64
import hashlib
import re
import ctypes
import json
import os
import resource
import signal
import stat
import subprocess
import sys
import tempfile
import tty
import zipfile
from pathlib import Path

ROOT = Path('/work')
MIB = 1 << 20
MAX_TEXT = 2*MIB

def require(ok, code='invalid_argument'):
    if not ok:
        raise ValueError(code)

def path(value, write=False):
    require(isinstance(value, str) and value and '\0' not in value)
    p = (ROOT/value).resolve()
    require(p != ROOT and ROOT in p.parents, 'outside_workspace')
    require(not write or p.relative_to(ROOT).parts[0] != 'input', 'input_readonly')
    return p

def read_text(p):
    require(p.is_file() and p.stat().st_size <= MAX_TEXT, 'not_small_text')
    data = p.read_bytes()
    require(b'\0' not in data, 'not_text')
    return data.decode()

def file_tool(op, a):
    p = path(a['file_path' if op == 'edit' else 'path'], op != 'read')
    if op == 'read':
        require('pages' not in a, 'pages_unsupported')
        offset, limit = a.get('offset', 1), a.get('limit', 2000)
        require(type(offset) == type(limit) == int and offset >= 1 and 1 <= limit <= 2000)
        lines = read_text(p).splitlines()
        out, size = [], 0
        for i, line in enumerate(lines[offset-1:offset-1+limit], offset):
            row = f'{i}\t{line}\n'
            size += len(row.encode())
            if size > 49152:
                require(out, 'line_too_long')
                break
            out.append(row)
        nxt = offset + len(out)
        return dict(content=''.join(out), next_offset=nxt if nxt <= len(lines) else None)
    if op == 'edit':
        before, old, new = read_text(p), a['old_string'], a['new_string']
        require(isinstance(old, str) and isinstance(new, str) and old and old != new)
        count = before.count(old)
        require(count and (count == 1 or a.get('replace_all') is True), 'match_count')
        require(len(before) + count*(len(new)-len(old)) <= MAX_TEXT)
        text = before.replace(old, new)
    else:
        text = a['content']
    require(isinstance(text, str) and len(text.encode()) <= MAX_TEXT)
    exists = p.exists()
    p.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=p.parent, delete=False) as f:
        f.write(text.encode())
    os.replace(f.name, p)
    return dict(bytes_written=p.stat().st_size, overwritten=exists)

def unzip(a):
    out = path(a['destination'], True)
    require(not out.exists() and out.parent.is_dir())
    with zipfile.ZipFile(path(a['path'])) as z, tempfile.TemporaryDirectory(dir=out.parent) as d:
        members = z.infolist()
        require(len(members) <= 10000, 'zip_entries')
        selected = a.get('members')
        if selected is not None:
            require(isinstance(selected, list) and 1 <= len(selected) <= 64 and
                    all(isinstance(n, str) and 0 < len(n) <= 512 for n in selected)
                    and len(set(selected)) == len(selected), 'zip_selection')
            wanted = set(selected)
            members = [m for m in members if m.filename in wanted]
            require(len(members) == len(wanted) and {m.filename for m in members} == wanted
                    and all(not m.is_dir() for m in members), 'zip_selection')
        total = 0
        for m in members:
            parts = m.filename.rstrip('/').split('/')
            require(not any(x in ('', '.', '..') for x in parts) and '\\' not in m.filename
                    and ':' not in m.filename and not (m.flag_bits & 1)
                    and stat.S_IFMT(m.external_attr >> 16) in (0, stat.S_IFREG, stat.S_IFDIR),
                    'zip_entry')
            dest = Path(d).joinpath(*parts)
            if m.is_dir():
                dest.mkdir(parents=True, exist_ok=True)
                continue
            require(total + m.file_size <= 256*MIB, 'zip_bytes')
            dest.parent.mkdir(parents=True, exist_ok=True)
            with z.open(m) as r, dest.open('xb') as w:
                while chunk := r.read(131072):
                    total += len(chunk)
                    require(total <= 256*MIB, 'zip_bytes')
                    w.write(chunk)
        os.rename(d, out)
    return dict(entries=len(members), bytes=total)

def search(op, a):
    import fnmatch
    import re
    base = ROOT if a.get('path','.') in ('.','/work') else path(a['path'])
    require(base.is_file() or base.is_dir(), 'not_found')
    pattern = a['pattern']
    require(0 < len(pattern) <= 512)
    limit, offset = a.get('limit',100), a.get('offset',0)
    require(1 <= limit <= 200 and 0 <= offset <= 100000)
    mode = a.get('output_mode','files_with_matches')
    glob = pattern if op == 'glob' else a.get('glob','*')
    require(not glob.startswith('/') and '..' not in glob.split('/'))
    if op == 'grep':
        regex = re.compile(re.escape(pattern) if a.get('literal') else pattern,
                           re.I if a.get('ignore_case') else 0)

    def files():
        if base.is_file():
            yield base
            return
        for folder, dirs, names in os.walk(base,followlinks=False):
            dirs.sort()
            for name in sorted(names):
                p = Path(folder)/name
                if not p.is_symlink() and p.is_file():
                    yield p

    def matches():
        scanned = 0
        for index,p in enumerate(files()):
            require(index < 20000, 'search_limit')
            rel = p.relative_to(ROOT).as_posix()
            key = p.relative_to(base).as_posix() if p != base else p.name
            if not (fnmatch.fnmatchcase(key,glob) or
                    glob.startswith('**/') and fnmatch.fnmatchcase(key,glob[3:])):
                continue
            if op == 'glob':
                yield rel
                continue
            if p.stat().st_size > MAX_TEXT:
                continue
            scanned += p.stat().st_size
            require(scanned <= 16*MIB, 'search_limit')
            try:
                text = read_text(p)
            except ValueError:
                continue
            count = 0
            for number,line in enumerate(text.splitlines(),1):
                if regex.search(line):
                    count += 1
                    if mode == 'content':
                        yield f'{rel}:{number}:{line[:512]}'
                    elif mode == 'files_with_matches':
                        yield rel
                        break
            if mode == 'count' and count:
                yield f'{rel}:{count}'

    rows, size = [], 0
    for i,row in enumerate(matches()):
        if i < offset:
            continue
        size += len(row.encode()) + 1
        if len(rows) == limit or size > 24576:
            return dict(content='\n'.join(rows),next_offset=i)
        rows.append(row)
    return dict(content='\n'.join(rows),next_offset=None)


def execute(op, a):
    if op in ('grep','glob'):
        return search(op,a)
    if op in ('read','write','edit'):
        return file_tool(op, a)
    if op == 'unzip':
        return unzip(a)
    if op == 'bash':
        require(not a.get('run_in_background'), 'foreground_only')
        argv = ['/bin/bash', '--noprofile', '--norc', '-c', a['command']]
    elif op == 'python':
        argv = [sys.executable, '-B', '-c', a['code']]
    elif op == 'skill':
        sys.path.extend(wheels_on_image())
        # PID 1 runs with -I. Load only the bundled helper after dropping privilege.
        sys.path.insert(0, '/opt/bunny')
        import bunny_skill
        return bunny_skill.run(a, run_process)
    elif op == 'pip_install':
        import re
        import importlib.metadata as metadata
        packages = a['packages']
        require(isinstance(packages, list) and 0 < len(packages) <= 16)
        require(all(re.fullmatch(r'[a-zA-Z0-9][\w.-]{0,79}==[a-zA-Z0-9.]+', x) for x in packages))
        versions = {d.metadata['Name'].lower().replace('_','-'):d.version for d in metadata.distributions()}
        if all(versions.get(pkg.lower().replace('_','-'))==version for pkg,version in
               (item.split('==') for item in packages)):
            return dict(exit_code=0,output='Already installed',stdout='Already installed',stderr='',truncated=False)
        allowed = {'xlrd==2.0.2', 'pypdf==6.4.2', 'xlsxwriter==3.2.9'}
        packages = list(dict.fromkeys(p for p in packages if versions.get(
            p.split('==')[0].lower().replace('_','-')) != p.split('==')[1]))
        require(all(p in allowed for p in packages), 'package_not_allowed')
        argv = [sys.executable, '-I', '-m', 'pip', '--isolated', '--disable-pip-version-check',
                'install','--no-index','--no-cache-dir','--only-binary=:all:', '--no-compile',
                '--find-links=/wheels','--target=/work/site','--upgrade',*packages]
    else:
        raise ValueError('unknown_tool')
    return run_process(argv)

def run_process(argv, skill_dir=None):
    env = os.environ.copy()
    if skill_dir:
        env['BUNNY_SKILL_DIR'] = skill_dir
        env['PYTHONPATH'] = skill_dir + '/scripts:' + skill_dir + ':' + env['PYTHONPATH']

    with tempfile.TemporaryFile() as out, tempfile.TemporaryFile() as err:
        p = subprocess.run(argv, env=env, stdin=subprocess.DEVNULL, stdout=out, stderr=err)
        out.seek(0)
        err.seek(0)
        stdout,stderr = out.read(49153),err.read(16385)
        return dict(exit_code=p.returncode, stdout=stdout[:49152].decode(errors='replace'),
                    stderr=stderr[:16384].decode(errors='replace'),
                    truncated=len(stdout)>49152 or len(stderr)>16384)

def wheels_on_image():
    return sorted(str(p) for p in Path('/wheels').glob('*-none-any.whl'))


def worker(request, result):
    # Only PID 1 owns the UART. Processes do not inherit a terminal or host environment.
    os.setsid()
    devnull = os.open('/dev/null', os.O_RDWR)
    for n in range(3):
        os.dup2(devnull,n)
    for name, val in [('CORE',0),('NOFILE',128),('NPROC',48),('FSIZE',256*MIB),('CPU',270)]:
        resource.setrlimit(getattr(resource, 'RLIMIT_'+name),(val,val))
    require(ctypes.CDLL(None).prctl(38,1,0,0,0)==0)  # no_new_privs
    os.setgroups([])
    os.setgid(1000)
    os.setuid(1000)
    os.umask(0o077)
    os.chdir(ROOT)
    os.environ.clear()
    os.environ.update(PATH='/work/site/bin:/usr/local/bin:/usr/bin:/bin',
                      HOME='/work', PYTHONPATH='/opt/bunny:/work/site', LANG='C.UTF-8',
                      OPENBLAS_NUM_THREADS='1', OMP_NUM_THREADS='1', TMPDIR='/tmp')
    # Pure-Python wheels are directly importable from the signed, read-only
    # image. Explicit pip_install still installs to this task's local site.
    wheels = wheels_on_image()
    if wheels:
        os.environ['PYTHONPATH'] += ':' + ':'.join(wheels)
    try:
        op, a = request['name'], request['args']
        if op == 'export':
            p = path(a['path'])
            require(p.parent == ROOT and p.name == a['path'] and not p.is_symlink(), 'invalid_artifact')
            require(p.is_file() and p.stat().st_size <= 32*MIB, 'artifact_limit')
            with p.open('rb') as src:
                while buf := src.read(65536):
                    result.write(buf)
            return
        data = dict(ok=True, **execute(op, a))
    except Exception as e:
        if request.get('name') == 'export':
            raise
        data = dict(ok=False, error=str(e)[:100] if type(e) == ValueError else type(e).__name__)
    result.write(json.dumps(data, ensure_ascii=False).encode())

def handle(request, send):
    require(os.getpid() == 1 and os.uname().machine == 'aarch64')
    with tempfile.TemporaryFile() as result:
        pid = os.fork()
        if pid == 0:
            try:
                worker(request, result)
                result.flush()
                os._exit(0)
            except BaseException:
                os._exit(1)
        _, code = os.waitpid(pid, 0)
        # Private guest PID namespace. Remove orphaned descendants between calls.
        os.kill(-1, signal.SIGKILL)
        try:
            while True:
                os.waitpid(-1,0)
        except ChildProcessError:
            pass
        if code != 0:
            send(b'ERROR\n')
            return
        result.seek(0)
        while buf := result.read(12288):
            send(b'='+base64.b64encode(buf)+b'\n')
        send(b'END\n')

def receive_input(header, stream, send):
    # Only the host can send a control frame between reaped foreground workers.
    match = re.fullmatch(rb'@([A-Za-z0-9_][A-Za-z0-9_.+-]{0,199}) ([0-9]{1,9}) ([a-f0-9]{64})\n', header)
    require(match, 'invalid_header')
    name, size, expected = match.groups()
    left = int(size)
    require(0 < left <= 192*MIB, 'input_limit')
    directory = ROOT/'input'
    digest = hashlib.sha256()
    with tempfile.NamedTemporaryFile(dir=directory) as tmp:
        while left:
            send(b'ACK\n')
            line = stream.readline(2048)
            require(line.startswith(b'+') and line.endswith(b'\n'))
            data = base64.b64decode(line[1:-1], validate=True)
            require(0 < len(data) <= min(left,768))
            tmp.write(data)
            digest.update(data)
            left -= len(data)
        require(digest.hexdigest().encode() == expected, 'digest_mismatch')
        tmp.flush()
        os.fchmod(tmp.fileno(), 0o444)
        os.link(tmp.name, directory/name.decode('ascii'))  # exclusive, never overwrite
    send(b'IMPORTED\n')


def main():
    require(os.getpid()==1 and os.uname().machine=='aarch64')
    libc = ctypes.CDLL(None)
    for name, target in [(b'devtmpfs',b'/dev'),(b'proc',b'/proc')]:
        require(libc.mount(name, target, name, 0, None)==0)
    # Linux rootfs is tmpfs, normally limited to half of RAM. Allow the
    # reviewed image, staged inputs and up to 256 MiB extracted data to coexist.
    require(libc.mount(None,b'/',None,32,b'size=800m,nr_inodes=48000')==0, 'rootfs_limit')
    os.chmod('/',0o755)
    os.makedirs('/work/input',exist_ok=True)
    os.chmod('/work',0o1777)
    os.chmod('/tmp',0o1777)
    # A small tmpfs for native libraries using POSIX shared memory.
    os.makedirs('/dev/shm',exist_ok=True)
    require(libc.mount(b'tmpfs',b'/dev/shm',b'tmpfs',6,b'size=32m,nr_inodes=1024')==0)
    fd = os.open('/dev/ttyAMA0',os.O_RDWR|os.O_NOCTTY)
    tty.setraw(fd)
    def send(buf):
        while buf:
            buf = buf[os.write(fd,buf):]
    stream = os.fdopen(fd,'rb',closefd=False)
    send(b'BUNNY2\n')
    while True:
        payload = bytearray()
        while True:
            line = stream.readline(2048)
            if not payload and line.startswith(b'@'):
                receive_input(line, stream, send)
                continue
            if line == b'!\n':
                break
            require(line.startswith(b'+') and line.endswith(b'\n'))
            payload.extend(base64.b64decode(line[1:-1],validate=True))
            require(len(payload)<=262144)
            send(b'ACK\n')
        handle(json.loads(payload),send)

if __name__=='__main__':
    main()
