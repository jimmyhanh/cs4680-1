"""Baseline path and size checks; not a substitute for a secret scanner."""
from pathlib import Path
import subprocess
import sys

MEDIA_SUFFIXES = {'.mp4', '.mov', '.webm', '.wav', '.mp3', '.mkv', '.avi'}
SECRET_NAMES = {'.env', 'id_rsa', 'id_ed25519', 'credentials.json'}
DATABASE_SUFFIXES = {'.sqlite', '.sqlite3', '.db', '.db3'}


def violations(name, size):
    path = Path(name)
    findings = []
    if path.name in SECRET_NAMES or (
        path.name.startswith('.env.') and path.name not in {'.env.example', '.env.sample'}
    ) or path.suffix.lower() in {'.pem', '.p12', '.pfx', '.key'}:
        findings.append('potential credential file; remove and inspect securely')
    if path.suffix.lower() in MEDIA_SUFFIXES:
        findings.append('store generated media outside ordinary Git commits')
    if path.suffix.lower() in DATABASE_SUFFIXES or path.name.lower().endswith(('-wal', '-shm')):
        findings.append('runtime databases must remain outside Git')
    if size > 10 * 1024 * 1024:
        findings.append('file exceeds the 10 MiB repository limit')
    return findings


def main():
    names = subprocess.check_output(['git', 'ls-files', '-z']).decode('utf-8').split('\0')
    failed = False
    for name in filter(None, names):
        path = Path(name)
        if path.is_symlink():
            print(f'{name}: symlinks require a dedicated safety review')
            failed = True
            continue
        for finding in violations(name, path.stat().st_size):
            print(f'{name}: {finding}')
            failed = True
    print('Repository path/size checks: ' + ('FAIL' if failed else 'PASS'))
    return int(failed)


if __name__ == '__main__':
    sys.exit(main())
