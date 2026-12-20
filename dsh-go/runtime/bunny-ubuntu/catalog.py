# SPDX-License-Identifier: AGPL-3.0-only
"""Build-host download broker. No guest URL, credentials or redirects."""
import hashlib
import json
import os
from pathlib import Path
import tempfile
import urllib.request
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def obtain(folder, key, offline=False):
    item = json.loads((HERE / 'catalog.json').read_text())[key]
    url, size = item['url'], item['bytes']
    parts = urlsplit(url)
    if (parts.scheme != 'https' or parts.netloc not in {'files.pythonhosted.org', 'raw.githubusercontent.com'}
            or parts.query or parts.fragment or not 0 < size <= 24 << 20
            or Path(key).name != key or key in ('.', '..')):
        raise ValueError('invalid_catalog')
    folder.mkdir(exist_ok=True, parents=True)
    dest = folder / key

    def verify(path):
        if (path.is_symlink() or not path.is_file() or path.stat().st_size != size or
                hashlib.sha256(path.read_bytes()).hexdigest() != item['sha256']):
            raise ValueError('unapproved input '+key)
    if dest.exists() or offline:
        verify(dest)
        return dest
    with tempfile.NamedTemporaryFile(dir=folder, delete=False) as f:
        temp = Path(f.name)
    try:
        with urllib.request.build_opener(NoRedirect()).open(url, timeout=60) as resp, temp.open('wb') as f:
            if resp.geturl() != url or resp.status != 200:
                raise ValueError('unexpected_response')
            while chunk := resp.read(65536):
                if f.tell()+len(chunk) > size:
                    raise ValueError('catalog_size')
                f.write(chunk)
        verify(temp)
        os.replace(temp, dest)
    finally:
        temp.unlink(missing_ok=True)
    return dest
