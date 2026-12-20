# SPDX-License-Identifier: AGPL-3.0-only
import sys, zipfile
from pathlib import Path
root=Path(sys.argv[1])
with zipfile.ZipFile(root/'bad.zip','w') as z:
    z.writestr('../outside','bad')
with zipfile.ZipFile(root/'big.zip','w',zipfile.ZIP_STORED) as z:
    z.writestr("subset/test.txt", "small")
    with z.open("data.bin","w") as f:
        for _ in range(64):
            f.write(bytes(1<<20))
