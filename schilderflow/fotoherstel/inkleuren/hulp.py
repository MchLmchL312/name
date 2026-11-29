"""Optionele inkleurhulp, uitsluitend op deze computer. Geen netwerkclients of foto-opslag."""
from pathlib import Path
import argparse, base64, hashlib, json, secrets, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / '.runtime' / 'python'))
APP_ID = 'schilderflow-inkleurhulp-v1'
MODEL_ID = 'zhang-eccv16-v2-21e61293'
PORT = 8767


class Colorizer:
    def __init__(self):
        import cv2
        import numpy as np
        if cv2.__version__ != '4.13.0' or np.__version__ != '2.3.5':
            raise ValueError('Andere pakketversie. Voer Inkleurhulp voorbereiden.bat opnieuw uit.')
        self.cv, self.np = cv2, np
        manifest = json.loads((ROOT / 'manifest.json').read_text(encoding='utf-8'))
        for item in manifest['files']:
            path = (ROOT / '.runtime' if item['file'].endswith('.caffemodel') else ROOT) / item['file']
            if not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != item['sha256']:
                raise ValueError('Modelbestand ontbreekt of is beschadigd: ' + item['file'])
        cv2.setNumThreads(2)
        self.net = cv2.dnn.readNetFromCaffe(str(ROOT / 'colorization_deploy_v2.prototxt'), str(ROOT / '.runtime' / 'colorization_release_v2.caffemodel'))
        points = np.load(ROOT / 'pts_in_hull.npy', allow_pickle=False).T.reshape(2, 313, 1, 1).astype(np.float32)
        self.net.getLayer(self.net.getLayerId('class8_ab')).blobs = [points]
        self.net.getLayer(self.net.getLayerId('conv8_313_rh')).blobs = [np.full((1, 313), 2.606, dtype=np.float32)]
        self.net.setPreferableBackend(cv2.dnn.DNN_BACKEND_OPENCV)
        self.net.setPreferableTarget(cv2.dnn.DNN_TARGET_CPU)

    def predict(self, raw):
        np = self.np
        if len(raw) != 224 * 224 * 4:
            raise ValueError('De inkleurinvoer moet precies 224 × 224 lichtheidswaarden bevatten.')
        lightness = np.frombuffer(raw, dtype='<f4').reshape(224, 224)
        if not np.isfinite(lightness).all() or lightness.min() < 0 or lightness.max() > 100:
            raise ValueError('Ongeldige lichtheidswaarden in de inkleurinvoer.')
        self.net.setInput(self.cv.dnn.blobFromImage(lightness - 50))
        output = self.net.forward()[0].transpose(1, 2, 0).astype('<f4')
        if output.shape != (56, 56, 2) or not np.isfinite(output).all() or np.abs(output).max() > 160:
            raise ValueError('Het model gaf geen geldig kleurvoorstel terug.')
        return {'schemaVersion': 1, 'modelId': MODEL_ID, 'inputHash': hashlib.sha256(raw).hexdigest(),
                'width': 56, 'height': 56, 'abHash': hashlib.sha256(output.tobytes()).hexdigest(), 'ab': base64.b64encode(output.tobytes()).decode('ascii')}


def make_server(engine, port=PORT):
    token, lock = secrets.token_urlsafe(24), threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass  # Geen verzoekinhoud, beelden of tokens loggen.

        def allowed(self):
            host = self.headers.get('Host', '')
            origin = self.headers.get('Origin')
            return host in (f'127.0.0.1:{port}', f'localhost:{port}') and origin in (None, 'null')

        def reply(self, code, payload):
            data = json.dumps(payload, separators=(',', ':')).encode()
            self.send_response(code)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Cache-Control', 'no-store')
            if self.headers.get('Origin') == 'null':
                self.send_header('Access-Control-Allow-Origin', 'null')
                self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
                self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-SF-Token')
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
                return self.reply(403, {'error': 'Alleen een lokaal geopende Schilder Flow-pagina is toegestaan.'})
            if self.path != '/api/health':
                return self.reply(404, {'error': 'Onbekende route.'})
            self.reply(200, {'app': APP_ID, 'protocol': 1, 'ready': True, 'modelId': MODEL_ID,
                             'token': token, 'busy': lock.locked()})

        def do_POST(self):
            if not self.allowed() or not secrets.compare_digest(self.headers.get('X-SF-Token', ''), token):
                return self.reply(403, {'error': 'Open Fotoherstel en controleer de verbinding opnieuw.'})
            if self.path == '/api/stop':
                self.reply(200, {'stopped': True})
                threading.Thread(target=self.server.shutdown, daemon=True).start()
                return
            if self.path != '/api/colorize':
                return self.reply(404, {'error': 'Onbekende route.'})
            try:
                size = int(self.headers.get('Content-Length', '0'))
                if size != 224 * 224 * 4 or self.headers.get('Content-Type') != 'application/octet-stream':
                    return self.reply(400, {'error': 'Ongeldige inkleurinvoer.'})
                if not lock.acquire(blocking=False):
                    return self.reply(409, {'error': 'De inkleurhulp rekent nog. Wacht even en probeer opnieuw.'})
                try:
                    self.connection.settimeout(15)
                    raw = self.rfile.read(size)
                    started = time.perf_counter()
                    result = engine.predict(raw)
                    self.reply(200, {'proposal': result, 'seconds': round(time.perf_counter() - started, 3)})
                finally:
                    lock.release()
            except (ValueError, TimeoutError) as error:
                self.reply(400, {'error': str(error)})
            except Exception:
                self.reply(500, {'error': 'Inkleuren is mislukt. Je bron blijft behouden. Herstart de inkleurhulp.'})

    return ThreadingHTTPServer(('127.0.0.1', port), Handler)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=PORT)
    args = parser.parse_args()
    try:
        server = make_server(Colorizer(), args.port)
        print(f'Inkleurhulp gereed op deze computer, poort {args.port}.', flush=True)
        server.serve_forever(poll_interval=.2)
        server.server_close()
    except Exception as error:
        print('Inkleurhulp kan niet starten: ' + str(error) + '\nGebruik Inkleurhulp voorbereiden.bat. Bij een bezette poort: sluit geen onbekende dienst af.', file=sys.stderr)
        sys.exit(1)
