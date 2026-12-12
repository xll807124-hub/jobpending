from pathlib import Path
import argparse
import json
import shutil
import time

parser=argparse.ArgumentParser()
parser.add_argument('root')
parser.add_argument('--keep-seconds',type=int,required=True)
parser.add_argument('--apply',action='store_true')
args=parser.parse_args()
root=Path(args.root).resolve(strict=True)
if args.keep_seconds<1 or not (root/'.gap-backup-rotation-root').is_file():
    raise SystemExit('Invalid rotation root or retention')
now=time.time()
backup_dirs=sorted((p for p in root.iterdir() if p.is_dir() and p.name.startswith('backup-') and not p.is_symlink()),key=lambda p:p.stat().st_mtime,reverse=True)
if not backup_dirs:
    raise SystemExit('No backup copies found')
kept=backup_dirs[0]
results=[]
for item in backup_dirs:
    resolved=item.resolve(strict=True)
    if resolved.parent!=root:
        raise SystemExit('Backup path escapes rotation root')
    expired=now-item.stat().st_mtime>=args.keep_seconds and item!=kept
    results.append({'name':item.name,'decision':'remove' if expired else 'keep'})
    if expired and args.apply:shutil.rmtree(item)
print(json.dumps({'applied':args.apply,'copies':results},ensure_ascii=False))
