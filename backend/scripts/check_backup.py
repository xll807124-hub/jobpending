from pathlib import Path
import json
import sys
import time

if len(sys.argv) != 4:
    raise SystemExit('Usage: check_backup.py BASEBACKUP_DIR WAL_ARCHIVE_DIR MAX_AGE_SECONDS')
backup=Path(sys.argv[1]).resolve()
archive=Path(sys.argv[2]).resolve()
try:max_age=int(sys.argv[3])
except ValueError:raise SystemExit('MAX_AGE_SECONDS must be integer')
if max_age<=0:raise SystemExit('MAX_AGE_SECONDS must be positive')
now=time.time()
if not (backup/'backup_label').is_file():
    print(json.dumps({'status':'attention_required','code':'BASE_BACKUP_UNAVAILABLE'}))
    raise SystemExit(2)
segments=[p for p in archive.glob('????????????????????????') if p.is_file()]
if not segments:
    print(json.dumps({'status':'attention_required','code':'WAL_ARCHIVE_UNAVAILABLE'}))
    raise SystemExit(3)
latest=max(segments,key=lambda p:p.stat().st_mtime)
if now-latest.stat().st_mtime>max_age:
    print(json.dumps({'status':'attention_required','code':'WAL_ARCHIVE_STALE','last_segment':latest.name}))
    raise SystemExit(4)
print(json.dumps({'status':'ok','last_segment':latest.name,'wal_age_seconds':round(now-latest.stat().st_mtime,3)}))
