from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
import hashlib
import json
import sys

source, output = map(Path, sys.argv[1:])
paths = [
    source / name for name in
    ('README.md', 'CHANGELOG.md', 'BACKLOG.md', 'LICENSE', 'THIRD-PARTY-NOTICES.md', 'serve-offline.mjs',
     'docs/ATOMIC_MASS_DATA.md', 'docs/COMPOUND_DATA_GUIDE.md', 'tools/windows-launcher/BUILD.md')
]
for directory in ('dist', 'data', 'third-party-licenses'):
    paths.extend(p for p in (source / directory).rglob('*') if p.is_file())
approved = json.loads((source/'tools/windows-launcher/approved-dist.json').read_text())
if set(approved) != {p.relative_to(source).as_posix() for p in paths if p.is_relative_to(source/'dist')}:
    raise ValueError('Production resource set does not match the approved manifest')
for name, expected in approved.items():
    if hashlib.sha256((source/name).read_bytes()).hexdigest() != expected:
        raise ValueError(f'Unapproved production bytes: {name}')
with ZipFile(output, 'w', compression=ZIP_DEFLATED, compresslevel=9) as archive:
    for file in sorted(paths, key=lambda file: file.relative_to(source).as_posix()):
        name = file.relative_to(source).as_posix()
        entry = ZipInfo(name, (2026, 12, 8, 0, 0, 0))
        entry.create_system = 3
        entry.external_attr = 0o100644 << 16
        archive.writestr(entry, file.read_bytes(), compress_type=ZIP_DEFLATED, compresslevel=9)
with ZipFile(output) as archive:
    assert archive.testzip() is None
    assert sorted(archive.namelist()) == sorted(p.relative_to(source).as_posix() for p in paths)
print(f'{output.name}: {output.stat().st_size} bytes; {len(paths)} files')
