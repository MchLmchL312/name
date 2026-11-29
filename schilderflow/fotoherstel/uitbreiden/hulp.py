"""Optionele lokale aanvulhulp. Elke berekening draait in een tijdelijk CPU-proces."""
from pathlib import Path
import argparse
import base64
import ctypes
import hashlib
import io
import json
import secrets
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / '.runtime' / 'python'))
APP_ID = 'schilderflow-uitbreidhulp-v1'
MODEL_ID = 'lama-carve-fp32-1faef530'
PORT = 8768
RAW_SIZE = 512 * 512 * 4


def validate_rect(rect):
    if not isinstance(rect, list) or len(rect) != 4 or any(type(v) is not int for v in rect):
        raise ValueError('Ongeldige positie van het oorspronkelijke beeld.')
    x, y, w, h = rect
    if x < 0 or y < 0 or w < 8 or h < 8 or x + w > 512 or y + h > 512 or w * h > 512 * 512 * .99:
        raise ValueError('Kies een groter bronbeeld en voeg minstens een kleine rand toe.')
    return rect


def input_hash(raw, rect):
    return hashlib.sha256(raw + json.dumps(rect, separators=(',', ':')).encode()).hexdigest()


def verify_installation():
    item = json.loads((ROOT / 'manifest.json').read_text(encoding='utf-8'))
    path = ROOT / '.runtime' / item['file']
    if not path.is_file():
        raise ValueError('Gebruik eerst Uitbreidhulp voorbereiden.bat.')
    with path.open('rb') as stream:
        if hashlib.file_digest(stream, 'sha256').hexdigest() != item['sha256']:
            raise ValueError('Het aanvulmodel is beschadigd. Voer de voorbereiding opnieuw uit.')
    for name, version in [('onnxruntime', '1.31.0'), ('numpy', '2.3.5'), ('PIL', '12.0.0')]:
        # Alleen metadata lezen; het zware model en de runtime blijven buiten het luisterproces.
        from importlib.metadata import version as package_version
        if package_version('Pillow' if name == 'PIL' else name) != version:
            raise ValueError('Andere pakketversie. Voer de voorbereiding opnieuw uit.')


def available_memory():
    if sys.platform != 'win32':
        return None
    class Memory(ctypes.Structure):
        _fields_ = [('length', ctypes.c_ulong), ('load', ctypes.c_ulong)] + [(n, ctypes.c_ulonglong) for n in ['total', 'available', 'pageTotal', 'pageAvailable', 'virtualTotal', 'virtualAvailable', 'extended']]
    memory = Memory()
    memory.length = ctypes.sizeof(memory)
    if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(memory)):
        return None
    return memory.available


def predict(raw, rect):
    import numpy as np
    import onnxruntime as ort
    from PIL import Image
    validate_rect(rect)
    if len(raw) != RAW_SIZE:
        raise ValueError('De invoer moet precies 512 bij 512 beeldpunten bevatten.')
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    options.inter_op_num_threads = 1
    options.enable_cpu_mem_arena = False
    options.enable_mem_pattern = False
    options.log_severity_level = 3
    session = ort.InferenceSession(str(ROOT / '.runtime' / 'lama_fp32.onnx'), sess_options=options, providers=['CPUExecutionProvider'])
    rgba = np.frombuffer(raw, dtype=np.uint8).reshape(512, 512, 4)
    if not np.all(rgba[:, :, 3] == 255):
        raise ValueError('De modelinvoer moet op een ondoorzichtige ondergrond staan.')
    image = rgba[:, :, :3].astype(np.float32).transpose(2, 0, 1)[None] / 255
    mask = np.ones((1, 1, 512, 512), dtype=np.float32)
    x, y, w, h = rect
    mask[:, :, y:y+h, x:x+w] = 0
    result = session.run(None, {'image': image, 'mask': mask})[0]
    if result.shape != (1, 3, 512, 512) or not np.isfinite(result).all():
        raise ValueError('Het model gaf geen geldig beeld terug.')
    pixels = np.clip(np.rint(result[0].transpose(1, 2, 0)), 0, 255).astype(np.uint8)
    buffer = io.BytesIO()
    Image.fromarray(pixels).save(buffer, format='PNG')
    png = buffer.getvalue()
    return {'schemaVersion': 1, 'modelId': MODEL_ID, 'width': 512, 'height': 512,
            'inputHash': input_hash(raw, rect), 'sha256': hashlib.sha256(png).hexdigest(),
            'dataUrl': 'data:image/png;base64,' + base64.b64encode(png).decode('ascii')}


class Engine:
    def __init__(self):
        self.lock = threading.Lock()
        self.state = threading.Lock()
        self.process = None
        self.cancelled = threading.Event()

    def cancel(self):
        self.cancelled.set()
        with self.state:
            if self.process and self.process.poll() is None:
                self.process.kill()  # Alleen het zelf gestarte rekenproces.

    def expand(self, raw, rect):
        memory = available_memory()
        if memory is not None and memory < 1536 * 1024 * 1024:
            raise ValueError('Er is minder dan 1,5 GB vrij geheugen. Sluit enkele programma’s of tabbladen en probeer opnieuw. Stop ook een ongebruikte inkleurhulp.')
        self.cancelled.clear()
        flags = subprocess.CREATE_NO_WINDOW if sys.platform == 'win32' else 0
        process = subprocess.Popen([sys.executable, str(Path(__file__).resolve()), '--worker', json.dumps(rect)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=flags)
        with self.state:
            self.process = process
            if self.cancelled.is_set():
                process.kill()
        try:
            output, _ = process.communicate(raw, timeout=180)
            if self.cancelled.is_set():
                raise ValueError('Aanvullen geannuleerd. Het oorspronkelijke beeld blijft behouden.')
            if process.returncode:
                raise ValueError('Aanvullen is mislukt. Sluit ongebruikte programma’s en probeer opnieuw; je foto blijft behouden.')
            result = json.loads(output)
            if result.get('inputHash') != input_hash(raw, rect) or result.get('modelId') != MODEL_ID:
                raise ValueError('De aanvulrespons past niet bij de invoer.')
            return result
        except subprocess.TimeoutExpired:
            process.kill()
            process.communicate()
            raise ValueError('Aanvullen duurde langer dan drie minuten en is gestopt. Je foto blijft behouden.')
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()
            with self.state:
                self.process = None


def make_server(engine, port=PORT):
    token = secrets.token_urlsafe(24)
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def allowed(self):
            return self.headers.get('Host') in (f'127.0.0.1:{port}', f'localhost:{port}') and self.headers.get('Origin') in (None, 'null')

        def reply(self, code, payload):
            data = json.dumps(payload, separators=(',', ':')).encode()
            self.send_response(code)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Cache-Control', 'no-store')
            if self.headers.get('Origin') == 'null':
                self.send_header('Access-Control-Allow-Origin', 'null')
                self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
                self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-SF-Token, X-SF-Rect')
                self.send_header('Access-Control-Allow-Private-Network', 'true')
            self.end_headers()
            try:
                self.wfile.write(data)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass

        def do_OPTIONS(self):
            self.reply(200 if self.allowed() else 403, {})

        def do_GET(self):
            if not self.allowed():
                return self.reply(403, {'error': 'Open de lokale Schilder Flow-app.'})
            if self.path != '/api/health':
                return self.reply(404, {'error': 'Onbekende route.'})
            memory = available_memory()
            self.reply(200, {'app': APP_ID, 'protocol': 1, 'modelId': MODEL_ID, 'ready': True, 'token': token,
                             'busy': engine.lock.locked(), 'freeMiB': None if memory is None else memory // 1048576})

        def do_POST(self):
            if not self.allowed() or not secrets.compare_digest(self.headers.get('X-SF-Token', ''), token):
                return self.reply(403, {'error': 'Controleer de verbinding opnieuw vanuit Schilder Flow.'})
            if self.path in ('/api/cancel', '/api/stop'):
                engine.cancel()
                self.reply(200, {'cancelled': True})
                if self.path == '/api/stop':
                    threading.Thread(target=self.server.shutdown, daemon=True).start()
                return
            if self.path != '/api/expand':
                return self.reply(404, {'error': 'Onbekende route.'})
            try:
                if self.headers.get('Content-Type') != 'application/octet-stream' or int(self.headers.get('Content-Length', '0')) != RAW_SIZE:
                    return self.reply(400, {'error': 'Ongeldige aanvulinvoer.'})
                rect = validate_rect(json.loads(self.headers.get('X-SF-Rect', 'null')))
                self.connection.settimeout(15)
                raw = self.rfile.read(RAW_SIZE)
                if len(raw) != RAW_SIZE:
                    raise ValueError('De beeldinvoer is niet volledig ontvangen.')
                if not engine.lock.acquire(blocking=False):
                    return self.reply(409, {'error': 'De uitbreidhulp rekent nog. Wacht even en probeer opnieuw.'})
                try:
                    started = time.perf_counter()
                    result = engine.expand(raw, rect)
                    self.reply(200, {'result': result, 'seconds': round(time.perf_counter() - started, 3)})
                finally:
                    engine.lock.release()
            except (ValueError, TimeoutError) as error:
                self.reply(400, {'error': str(error)})
            except Exception:
                self.reply(500, {'error': 'Aanvullen is mislukt. De oorspronkelijke foto blijft behouden.'})
    return ThreadingHTTPServer(('127.0.0.1', port), Handler)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--worker')
    parser.add_argument('--port', type=int, default=PORT)
    args = parser.parse_args()
    try:
        if args.worker:
            result = predict(sys.stdin.buffer.read(RAW_SIZE + 1), validate_rect(json.loads(args.worker)))
            sys.stdout.buffer.write(json.dumps(result, separators=(',', ':')).encode())
        else:
            verify_installation()
            server = make_server(Engine(), args.port)
            print(f'Uitbreidhulp gereed op deze computer, poort {args.port}.', flush=True)
            server.serve_forever(poll_interval=.2)
            server.server_close()
    except Exception as error:
        print('Uitbreidhulp: ' + str(error), file=sys.stderr)
        sys.exit(1)
