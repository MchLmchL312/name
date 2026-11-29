from __future__ import annotations

import argparse
import base64
import contextlib
import io
import json
import threading
import urllib.request
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit


APP_DIR = Path(__file__).resolve().parent
APP_ID = "ptp-collage-werkruimte-v4"
# 8765 is de poort van de workflowserver .
DEFAULT_PORT = 8766
PORT_STATE_PATH = APP_DIR / ".werkruimte-server.json"
MAX_REQUEST_BYTES = 80 * 1024 * 1024
MAX_IMAGE_PIXELS = 40_000_000
_REMBG_SESSIONS: dict[str, object] = {}
_REMBG_LOCK = threading.Lock()


class WorkspaceServer(ThreadingHTTPServer):
    # HTTPServer staat adreshergebruik standaard toe. Op Windows kan daardoor
    # een vernieuwde server naast een oude instantie op dezelfde poort binden,
    # terwijl browserverzoeken bij de oude Python-code blijven uitkomen.
    allow_reuse_address = False


def _decode_data_url(value: str) -> bytes:
    if not isinstance(value, str) or "," not in value:
        raise ValueError("Ongeldige afbeeldingsgegevens.")
    return base64.b64decode(value.split(",", 1)[1], validate=True)


def _open_limited_image(image_bytes: bytes):
    from PIL import Image

    image = Image.open(io.BytesIO(image_bytes))
    width, height = image.size
    if width < 1 or height < 1:
        raise ValueError("De afbeelding heeft geen geldige afmetingen.")
    if width * height > MAX_IMAGE_PIXELS:
        raise ValueError("De afbeelding is te groot voor automatische selectie.")
    return image


def _mask_png_bytes(mask) -> bytes:
    from PIL import Image

    if isinstance(mask, bytes):
        mask_image = Image.open(io.BytesIO(mask))
    elif isinstance(mask, Image.Image):
        mask_image = mask
    else:
        try:
            mask_image = Image.fromarray(mask)
        except Exception as exc:
            raise TypeError("Het segmentatiemodel gaf een onbekend maskertype terug.") from exc
    mask_image = mask_image.convert("L")
    output = io.BytesIO()
    mask_image.save(output, format="PNG")
    return output.getvalue()


def _segment_with_rembg(image_bytes: bytes, mode: str) -> tuple[bytes, str, int, int]:
    try:
        import rembg
    except (ImportError, ModuleNotFoundError) as exc:
        raise RuntimeError(
            "Automatische onderwerpselectie is niet beschikbaar: installeer rembg[cpu]. "
            "Directe lasso en slimme lasso blijven bruikbaar."
        ) from exc

    source = _open_limited_image(image_bytes).convert("RGBA")
    model_name = "u2net_human_seg" if mode == "person" else "u2net"
    try:
        # Sessie-opbouw en inferentie blijven onder één lock: sommige
        # onnxruntime-providers gedragen zich niet goed bij gelijktijdige eerste starts.
        with _REMBG_LOCK:
            session = _REMBG_SESSIONS.get(model_name)
            if session is None:
                session = rembg.new_session(model_name)
                _REMBG_SESSIONS[model_name] = session
            mask = rembg.remove(source, session=session, only_mask=True)
    except Exception as exc:
        raise RuntimeError(
            f"Het lokale model '{model_name}' kon niet worden geladen of uitgevoerd. "
            "Controleer de internetverbinding voor de eenmalige modeldownload."
        ) from exc

    return _mask_png_bytes(mask), f"rembg/{model_name}", source.width, source.height


def _segment_with_grabcut(
    image_bytes: bytes,
    hint_bytes: bytes,
) -> tuple[bytes, str, int, int]:
    try:
        import cv2
        import numpy as np
    except (ImportError, ModuleNotFoundError) as exc:
        raise RuntimeError(
            "Slimme lasso is niet beschikbaar: OpenCV of NumPy ontbreekt. "
            "De directe lasso blijft wel bruikbaar."
        ) from exc

    from PIL import Image

    source = _open_limited_image(image_bytes).convert("RGB")
    hint = _open_limited_image(hint_bytes).convert("L")
    if hint.size != source.size:
        hint = hint.resize(source.size, Image.Resampling.NEAREST)

    rgb = np.asarray(source)
    selected = np.asarray(hint) > 31
    if not selected.any():
        raise ValueError("Teken eerst grof rond het onderwerp.")
    if selected.all():
        raise ValueError("Laat bij een slimme lasso ook enige achtergrond buiten de selectie.")

    height, width = selected.shape
    # De lasso is een harde buitengrens. De smalle binnenrand is waarschijnlijke
    # achtergrond; het midden vormt de sterke voorgrondseed. Zo krijgt GrabCut
    # aan beide kanten van de getekende lijn bruikbare aanwijzingen.
    grabcut_mask = np.full((height, width), cv2.GC_BGD, dtype=np.uint8)
    grabcut_mask[selected] = cv2.GC_PR_FGD

    selected_u8 = selected.astype(np.uint8)
    if hasattr(cv2, "distanceTransform"):
        distance = cv2.distanceTransform(selected_u8, cv2.DIST_L2, 5)
        max_distance = float(distance.max())
        ring_width = min(
            max_distance * 0.22,
            max(3.0, min(width, height) * 0.025),
        )
        probable_background = selected & (distance <= ring_width)
        sure_foreground = distance >= max(ring_width + 1.0, max_distance * 0.55)
    else:
        kernel_size = max(3, min(31, (min(width, height) // 55) | 1))
        kernel = np.ones((kernel_size, kernel_size), dtype=np.uint8)
        inner = cv2.erode(
            selected_u8,
            kernel,
            iterations=1,
        ).astype(bool)
        probable_background = selected & ~inner
        sure_foreground = cv2.erode(
            selected_u8,
            kernel,
            iterations=2,
        ).astype(bool)

    grabcut_mask[probable_background] = cv2.GC_PR_BGD
    background_model = np.zeros((1, 65), np.float64)
    foreground_model = np.zeros((1, 65), np.float64)
    bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)

    if not sure_foreground.any():
        # Ook bij een zeer smalle lasso houden we de polygonale buitengrens in
        # stand. Kies dan één centraal geselecteerd pixel als minimale voorgrondseed.
        ys, xs = np.where(selected)
        center_x = float(xs.mean())
        center_y = float(ys.mean())
        seed_index = np.argmin((xs - center_x) ** 2 + (ys - center_y) ** 2)
        sure_foreground[ys[seed_index], xs[seed_index]] = True

    grabcut_mask[sure_foreground] = cv2.GC_FGD
    cv2.grabCut(
        bgr,
        grabcut_mask,
        None,
        background_model,
        foreground_model,
        5,
        cv2.GC_INIT_WITH_MASK,
    )

    foreground = np.where(
        (grabcut_mask == cv2.GC_FGD) | (grabcut_mask == cv2.GC_PR_FGD),
        255,
        0,
    ).astype(np.uint8)
    return _mask_png_bytes(foreground), "OpenCV GrabCut", width, height


def _segment_payload(payload: dict) -> tuple[bytes, str, int, int]:
    mode = str(payload.get("mode", "")).strip().lower()
    if mode not in {"general", "person", "grabcut"}:
        raise ValueError("Onbekende segmentatiemodus.")
    image_bytes = _decode_data_url(payload.get("image", ""))
    if mode == "grabcut":
        hint_bytes = _decode_data_url(payload.get("hintMask", ""))
        return _segment_with_grabcut(image_bytes, hint_bytes)
    return _segment_with_rembg(image_bytes, mode)


def _inpaint_with_python(image_bytes: bytes, mask_bytes: bytes, radius: int) -> tuple[bytes, str]:
    from PIL import Image, ImageFilter, ImageStat

    image = Image.open(io.BytesIO(image_bytes)).convert("RGBA")
    raw_mask = Image.open(io.BytesIO(mask_bytes)).convert("RGBA")
    mask = raw_mask.getchannel("A")
    if mask.size != image.size:
        mask = mask.resize(image.size, Image.Resampling.NEAREST)
    mask = mask.point(lambda value: 255 if value > 10 else 0)
    if not mask.getbbox():
        raise ValueError("Schilder eerst over het element dat moet verdwijnen.")

    radius = max(1, min(15, int(radius)))
    grow_size = radius * 2 + 1
    expanded_mask = mask.filter(ImageFilter.MaxFilter(grow_size))

    try:
        import cv2
        import numpy as np

        rgba = np.asarray(image).copy()
        bgr = cv2.cvtColor(rgba[:, :, :3], cv2.COLOR_RGB2BGR)
        mask_array = np.asarray(expanded_mask)
        filled_bgr = cv2.inpaint(bgr, mask_array, float(radius), cv2.INPAINT_TELEA)
        rgba[:, :, :3] = cv2.cvtColor(filled_bgr, cv2.COLOR_BGR2RGB)
        result = Image.fromarray(rgba, "RGBA")
        engine = "OpenCV"
    except (ImportError, ModuleNotFoundError):
        try:
            import numpy as np

            bbox = expanded_mask.getbbox()
            padding = max(18, radius * 5)
            left = max(0, bbox[0] - padding)
            top = max(0, bbox[1] - padding)
            right = min(image.width, bbox[2] + padding)
            bottom = min(image.height, bbox[3] + padding)
            box = (left, top, right, bottom)

            work = np.asarray(image.crop(box), dtype=np.float32).copy()
            mask_crop = np.asarray(expanded_mask.crop(box)) > 0
            unknown = mask_crop.copy()

            while unknown.any():
                known = ~unknown
                total = np.zeros_like(work)
                count = np.zeros(unknown.shape, dtype=np.float32)

                total[1:] += work[:-1] * known[:-1, :, None]
                count[1:] += known[:-1]
                total[:-1] += work[1:] * known[1:, :, None]
                count[:-1] += known[1:]
                total[:, 1:] += work[:, :-1] * known[:, :-1, None]
                count[:, 1:] += known[:, :-1]
                total[:, :-1] += work[:, 1:] * known[:, 1:, None]
                count[:, :-1] += known[:, 1:]
                total[1:, 1:] += work[:-1, :-1] * known[:-1, :-1, None]
                count[1:, 1:] += known[:-1, :-1]
                total[:-1, :-1] += work[1:, 1:] * known[1:, 1:, None]
                count[:-1, :-1] += known[1:, 1:]
                total[1:, :-1] += work[:-1, 1:] * known[:-1, 1:, None]
                count[1:, :-1] += known[:-1, 1:]
                total[:-1, 1:] += work[1:, :-1] * known[1:, :-1, None]
                count[:-1, 1:] += known[1:, :-1]

                frontier = unknown & (count > 0)
                if not frontier.any():
                    break
                work[frontier] = total[frontier] / count[frontier][:, None]
                unknown[frontier] = False

            filled_crop = Image.fromarray(np.clip(work, 0, 255).astype("uint8"), "RGBA")
            filled_crop = filled_crop.filter(ImageFilter.GaussianBlur(max(0.8, radius / 3)))
            result = image.copy()
            result.paste(filled_crop, box[:2], expanded_mask.crop(box))
            engine = "Python"
        except (ImportError, ModuleNotFoundError):
            ring = expanded_mask.filter(ImageFilter.MaxFilter(min(31, grow_size + 8)))
            ring_data = Image.new("L", image.size)
            ring_data = Image.eval(ring, lambda value: value)
            # Alleen de rand rondom de schildering gebruiken voor een lokale vulkleur.
            ring_pixels = bytearray(ring_data.tobytes())
            expanded_pixels = expanded_mask.tobytes()
            for index, value in enumerate(expanded_pixels):
                if value:
                    ring_pixels[index] = 0
            ring_data = Image.frombytes("L", image.size, bytes(ring_pixels))
            mean = ImageStat.Stat(image.convert("RGB"), ring_data).mean or [127, 127, 127]
            base = image.copy()
            flat = Image.new("RGBA", image.size, tuple(int(v) for v in mean[:3]) + (255,))
            base.paste(flat, (0, 0), expanded_mask)
            blurred = base.filter(ImageFilter.GaussianBlur(max(2, radius)))
            result = image.copy()
            result.paste(blurred, (0, 0), expanded_mask)
            engine = "Python basis"

    output = io.BytesIO()
    result.save(output, format="PNG")
    return output.getvalue(), engine


class WorkspaceHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(APP_DIR), **kwargs)

    def do_GET(self) -> None:  # noqa: N802 - naam hoort bij BaseHTTPRequestHandler
        if urlsplit(self.path).path == "/__ptp_ping__":
            payload = json.dumps({"app": APP_ID}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            # Zodat de tegel in de Schilder flow app kan zien dat dit de collageserver is.
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return
        super().do_GET()

    def do_POST(self) -> None:  # noqa: N802 - naam hoort bij BaseHTTPRequestHandler
        request_path = urlsplit(self.path).path
        if request_path not in {"/api/inpaint", "/api/segment"}:
            self.send_error(404, "Onbekende bewerking")
            return
        try:
            content_length = int(self.headers.get("Content-Length", "0"))
            if content_length <= 0 or content_length > MAX_REQUEST_BYTES:
                raise ValueError("De afbeelding is te groot voor deze bewerking.")
            payload = json.loads(self.rfile.read(content_length).decode("utf-8"))
            if request_path == "/api/segment":
                result, engine, width, height = _segment_payload(payload)
                response_payload = {
                    "ok": True,
                    "engine": engine,
                    "mask": f"data:image/png;base64,{base64.b64encode(result).decode('ascii')}",
                    "width": width,
                    "height": height,
                }
            else:
                result, engine = _inpaint_with_python(
                    _decode_data_url(payload.get("image", "")),
                    _decode_data_url(payload.get("mask", "")),
                    payload.get("radius", 5),
                )
                response_payload = {
                    "ok": True,
                    "engine": engine,
                    "image": f"data:image/png;base64,{base64.b64encode(result).decode('ascii')}",
                }
            response = json.dumps(response_payload).encode("utf-8")
            self.send_response(200)
        except Exception as exc:
            response = json.dumps({"ok": False, "error": str(exc)}).encode("utf-8")
            self.send_response(400)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(response)))
        self.end_headers()
        self.wfile.write(response)

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, format: str, *args) -> None:
        return


def existing_server_url() -> str | None:
    ports = [DEFAULT_PORT]
    try:
        saved_port = int(json.loads(PORT_STATE_PATH.read_text(encoding="utf-8"))["port"])
        if saved_port not in ports:
            ports.insert(0, saved_port)
    except Exception:
        pass

    for port in ports:
        url = f"http://127.0.0.1:{port}"
        try:
            with urllib.request.urlopen(f"{url}/__ptp_ping__", timeout=0.35) as response:
                payload = json.loads(response.read().decode("utf-8"))
                if payload.get("app") == APP_ID:
                    return url
        except Exception:
            continue
    return None


def safe_app_name(value: str) -> str:
    candidate = Path(value).name
    path = APP_DIR / candidate
    if path.suffix.lower() != ".html" or not path.is_file():
        return "collage-embleem.html"
    return candidate


def open_app(url: str, app_name: str) -> None:
    webbrowser.open(f"{url}/{safe_app_name(app_name)}", new=2)


def main() -> None:
    parser = argparse.ArgumentParser(description="Start de collagewerkruimte op localhost.")
    parser.add_argument("--no-browser", action="store_true", help="Open niet automatisch een browsertab.")
    parser.add_argument(
        "--app",
        default="collage-embleem.html",
        help="HTML-app die in de browser moet worden geopend.",
    )
    args = parser.parse_args()
    app_name = safe_app_name(args.app)

    existing = existing_server_url()
    if existing:
        if not args.no_browser:
            open_app(existing, app_name)
        return

    try:
        server = WorkspaceServer(("127.0.0.1", DEFAULT_PORT), WorkspaceHandler)
    except OSError:
        server = WorkspaceServer(("127.0.0.1", 0), WorkspaceHandler)

    host, port = server.server_address
    url = f"http://{host}:{port}"
    try:
        PORT_STATE_PATH.write_text(json.dumps({"port": port}), encoding="utf-8")
    except OSError:
        pass
    if not args.no_browser:
        threading.Timer(0.15, open_app, args=(url, app_name)).start()

    print(f"Werkruimte: {url}/{app_name}")
    print("Laat dit venster open zolang je met de app werkt. Stop met Ctrl+C.")
    with contextlib.suppress(KeyboardInterrupt):
        server.serve_forever(poll_interval=0.25)
    server.server_close()
    try:
        state = json.loads(PORT_STATE_PATH.read_text(encoding="utf-8"))
        if int(state.get("port", -1)) == port:
            PORT_STATE_PATH.unlink(missing_ok=True)
    except Exception:
        pass


if __name__ == "__main__":
    main()
