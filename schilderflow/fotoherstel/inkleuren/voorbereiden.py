"""Alleen expliciet starten: vaste pakketten en model ophalen. Geen foto's verwerken."""
from pathlib import Path
import hashlib, json, os, subprocess, sys, urllib.request

ROOT = Path(__file__).resolve().parent
RUNTIME = ROOT / '.runtime'


def setup():
    RUNTIME.mkdir(exist_ok=True)
    if sys.version_info < (3, 11):
        raise ValueError('Gebruik Python 3.11 of nieuwer.')
    env = {**os.environ, 'PYTHONPATH': str(RUNTIME / 'python')}
    probe = subprocess.run([sys.executable, '-c', 'import cv2,numpy; assert cv2.__version__=="4.13.0" and numpy.__version__=="2.3.5"'], env=env, capture_output=True)
    if probe.returncode:
        print('Eenmalig OpenCV en NumPy lokaal voorbereiden…', flush=True)
        subprocess.run([sys.executable, '-m', 'pip', 'install', '--disable-pip-version-check', '--no-cache-dir', '--only-binary=:all:', '--upgrade', '--target', str(RUNTIME / 'python'), '-r', str(ROOT / 'requirements.txt')], check=True)
    manifest = json.loads((ROOT / 'manifest.json').read_text(encoding='utf-8'))
    for item in manifest['files']:
        path = (RUNTIME if item['file'].endswith('.caffemodel') else ROOT) / item['file']
        if path.is_file() and hashlib.sha256(path.read_bytes()).hexdigest() == item['sha256']:
            continue
        print('Download en controleer ' + item['file'], flush=True)
        temporary = path.with_suffix(path.suffix + '.part')
        with urllib.request.urlopen(item['url'], timeout=90) as response, temporary.open('wb') as target:
            while chunk := response.read(1024 * 1024):
                target.write(chunk)
        if hashlib.sha256(temporary.read_bytes()).hexdigest() != item['sha256']:
            temporary.unlink()
            raise ValueError('De download wijkt af van de vastgelegde modelversie: ' + item['file'])
        temporary.replace(path)
    # Volledige laadproef; geen internet of voorbeeldfoto nodig.
    from hulp import Colorizer
    Colorizer()
    print('Klaar. Gebruik nu Start inkleurhulp.bat. Na deze voorbereiding is geen internet nodig.')


if __name__ == '__main__':
    try:
        setup()
    except Exception as error:
        print('Voorbereiden mislukt: ' + str(error), file=sys.stderr)
        sys.exit(1)
