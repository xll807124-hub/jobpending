from pathlib import Path
import shutil
import sys

if len(sys.argv) != 4:
    raise SystemExit('Usage: restore_wal.py ARCHIVE_DIR WAL_NAME DESTINATION')
archive = Path(sys.argv[1]).resolve()
name = sys.argv[2]
destination = Path(sys.argv[3])
if '/' in name or '\\' in name or name.startswith('.'):
    raise SystemExit('Invalid WAL name')
source = archive / name
if not source.is_file():
    raise SystemExit(1)
destination.parent.mkdir(parents=True, exist_ok=True)
shutil.copyfile(source, destination)
