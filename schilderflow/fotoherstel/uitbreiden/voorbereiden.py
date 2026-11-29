"""Eenmalig en expliciet lokale modelbestanden voorbereiden. Geen foto's verwerken."""
from pathlib import Path
import hashlib
import json
import os
import subprocess
import sys
import urllib.request

ROOT = Path(__file__).resolve().parent
RUNTIME = ROOT / '.runtime'


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def setup():
    RUNTIME.mkdir(exist_ok=True)
    env = {**os.environ, 'PYTHONPATH': str(RUNTIME / 'python')}
    probe = subprocess.run([sys.executable, '-c', 'import onnxruntime,numpy,PIL; assert onnxruntime.__version__=="1.31.0" and numpy.__version__=="2.3.5" and PIL.__version__=="12.0.0"'], env=env, capture_output=True)
    if probe.returncode:
        print('Eenmalig lokale CPU-pakketten voorbereiden...', flush=True)
        subprocess.run([sys.executable, '-m', 'pip', 'install', '--disable-pip-version-check', '--no-cache-dir', '--only-binary=:all:', '--upgrade', '--target', str(RUNTIME / 'python'), '-r', str(ROOT / 'requirements.txt')], check=True)
    item = json.loads((ROOT / 'manifest.json').read_text(encoding='utf-8'))
    path = RUNTIME / item['file']
    if not path.is_file() or digest(path) != item['sha256']:
        print('Model ophalen en controleren (208 MB)...', flush=True)
        temporary = path.with_suffix('.part')
        with urllib.request.urlopen(item['url'], timeout=90) as response, temporary.open('wb') as target:
            while chunk := response.read(1024 * 1024):
                target.write(chunk)
        if temporary.stat().st_size != item['size'] or digest(temporary) != item['sha256']:
            temporary.unlink()
            raise ValueError('Het model wijkt af van de vastgelegde versie.')
        temporary.replace(path)
    print('Lokale voorbereiding klaar. Tijdens gebruik is geen internet nodig.', flush=True)


if __name__ == '__main__':
    try:
        setup()
    except Exception as error:
        print('Voorbereiden mislukt: ' + str(error), file=sys.stderr)
        sys.exit(1)
