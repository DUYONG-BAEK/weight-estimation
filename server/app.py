"""weight-mvp 서버.

- 웹 페이지(web/) 정적 서빙
- /api/identify : 사진 + 측정값을 vLLM(Qwen3-VL)에 보내 품목·재질 후보를 받음
- /api/log      : 폰 브라우저의 로그를 받아 logs/client.jsonl에 기록
- /api/result   : 사용자가 확정한 최종 결과(+실측값)를 기록
- 모든 서버 이벤트는 logs/server.jsonl에 JSON 한 줄씩 기록
"""
import base64
import json
import logging
import os
import re
import sys
import time
import uuid
from datetime import datetime
from logging.handlers import RotatingFileHandler
from pathlib import Path

import requests
import uvicorn
from starlette.applications import Starlette
from starlette.concurrency import run_in_threadpool
from starlette.middleware import Middleware
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Mount, Route
from starlette.staticfiles import StaticFiles

from prompt import build_messages, build_prompt_text, build_schema, parse_vlm_output

ROOT = Path(__file__).resolve().parent.parent
WEB_DIR = ROOT / "web"
DATA_DIR = ROOT / "data"
LOG_DIR = Path(os.environ.get("LOG_DIR", ROOT / "logs"))

HOST = os.environ.get("HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT", "8080"))
VLLM_BASE_URL = os.environ.get("VLLM_BASE_URL", "http://localhost:8000/v1").rstrip("/")
VLLM_MODEL = os.environ.get("VLLM_MODEL", "Qwen/Qwen3-VL-8B-Instruct")
VLLM_API_KEY = os.environ.get("VLLM_API_KEY", "EMPTY")
VLLM_TIMEOUT = float(os.environ.get("VLLM_TIMEOUT", "60"))
MAX_BODY_BYTES = 8 * 1024 * 1024
MAX_LOG_BODY_BYTES = 512 * 1024
SAFE_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


# ---------------------------------------------------------------- logging
class JsonFormatter(logging.Formatter):
    def format(self, record):
        entry = {
            "ts": datetime.fromtimestamp(record.created).isoformat(timespec="milliseconds"),
            "level": record.levelname,
            "event": record.getMessage(),
        }
        entry.update(getattr(record, "fields", {}))
        if record.exc_info:
            entry["exc"] = self.formatException(record.exc_info)
        return json.dumps(entry, ensure_ascii=False, default=str)


class ConsoleFormatter(logging.Formatter):
    def format(self, record):
        fields = getattr(record, "fields", {})
        extra = " ".join(f"{k}={v}" for k, v in fields.items())
        line = f"{datetime.fromtimestamp(record.created):%H:%M:%S} {record.levelname:5s} {record.getMessage()} {extra}"
        if record.exc_info:
            line += "\n" + self.formatException(record.exc_info)
        return line


def setup_logging():
    try:
        LOG_DIR.mkdir(parents=True, exist_ok=True)
        (LOG_DIR / ".write_test").touch()
        (LOG_DIR / ".write_test").unlink()
    except PermissionError:
        sys.exit(f"로그 폴더에 쓸 수 없습니다: {LOG_DIR} (uid={os.getuid()}). "
                 "호스트에서 mkdir -p logs 후, .env의 APP_UID/APP_GID를 id -u / id -g 값으로 맞추세요.")
    server = logging.getLogger("weight.server")
    server.setLevel(logging.DEBUG if os.environ.get("DEBUG") else logging.INFO)
    file_handler = RotatingFileHandler(LOG_DIR / "server.jsonl", maxBytes=10_000_000, backupCount=5, encoding="utf-8")
    file_handler.setFormatter(JsonFormatter())
    console = logging.StreamHandler(sys.stdout)
    console.setFormatter(ConsoleFormatter())
    server.handlers[:] = [file_handler, console]
    server.propagate = False

    client = logging.getLogger("weight.client")
    client.setLevel(logging.DEBUG)
    client_handler = RotatingFileHandler(LOG_DIR / "client.jsonl", maxBytes=20_000_000, backupCount=5, encoding="utf-8")
    client_handler.setFormatter(logging.Formatter("%(message)s"))
    client.handlers[:] = [client_handler]
    client.propagate = False
    return server, client


log_server, log_client = setup_logging()


def log(level, event, **fields):
    log_server.log(level, event, extra={"fields": fields})


# ---------------------------------------------------------------- data
def load_catalog():
    categories = json.loads((DATA_DIR / "categories.json").read_text(encoding="utf-8"))["categories"]
    materials = json.loads((DATA_DIR / "materials.json").read_text(encoding="utf-8"))["materials"]
    return {"categories": categories, "materials": materials}


CATALOG = load_catalog()
SCHEMA = build_schema(CATALOG)


def safe_id(value):
    return value if isinstance(value, str) and SAFE_ID.match(value) else uuid.uuid4().hex[:12]


def measurement_dir(measurement_id):
    path = LOG_DIR / "measurements" / datetime.now().strftime("%Y%m%d") / measurement_id
    path.mkdir(parents=True, exist_ok=True)
    return path


def write_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def append_jsonl(path, data):
    with path.open("a", encoding="utf-8") as f:
        f.write(json.dumps(data, ensure_ascii=False) + "\n")


class BadRequest(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


async def read_json(request, limit):
    body = await request.body()
    if len(body) > limit:
        raise BadRequest(f"body too large ({len(body)} bytes)", 413)
    try:
        data = json.loads(body)  # sendBeacon은 text/plain으로 보내므로 content-type은 보지 않음
    except json.JSONDecodeError as e:
        raise BadRequest(f"invalid json: {e}")
    if not isinstance(data, dict):
        raise BadRequest("json body must be an object")
    return data


def error_response(request, exc):
    log(logging.WARNING, "bad_request", rid=getattr(request.state, "rid", None), path=request.url.path, error=str(exc))
    return JSONResponse({"error": str(exc)}, status_code=exc.status)


# ---------------------------------------------------------------- middleware
class RequestLogMiddleware(BaseHTTPMiddleware):
    """요청마다 request id를 붙이고, API 호출의 상태 코드와 처리 시간을 기록합니다."""

    async def dispatch(self, request, call_next):
        rid = safe_id(request.headers.get("x-request-id"))
        request.state.rid = rid
        started = time.perf_counter()
        try:
            response = await call_next(request)
        except Exception:
            log_server.exception("unhandled_error", extra={"fields": {"rid": rid, "path": request.url.path}})
            return JSONResponse({"error": "internal error", "rid": rid}, status_code=500)
        ms = round((time.perf_counter() - started) * 1000, 1)
        is_api = request.url.path.startswith("/api/")
        if is_api or response.status_code >= 400:
            log(logging.INFO if response.status_code < 400 else logging.WARNING, "http",
                rid=rid, method=request.method, path=request.url.path, status=response.status_code, ms=ms)
        else:
            log(logging.DEBUG, "static", path=request.url.path, status=response.status_code)
        response.headers["x-request-id"] = rid
        if not is_api:
            response.headers["cache-control"] = "no-store"  # 폰에서 수정한 JS가 바로 반영되도록
        return response


# ---------------------------------------------------------------- vLLM
def call_vllm(payload):
    response = requests.post(
        f"{VLLM_BASE_URL}/chat/completions",
        json=payload,
        headers={"Authorization": f"Bearer {VLLM_API_KEY}"},
        timeout=VLLM_TIMEOUT,
    )
    response.raise_for_status()
    return response.json()


def check_vllm():
    try:
        r = requests.get(f"{VLLM_BASE_URL}/models", headers={"Authorization": f"Bearer {VLLM_API_KEY}"}, timeout=3)
        r.raise_for_status()
        return True, [m.get("id") for m in r.json().get("data", [])]
    except Exception as e:  # noqa: BLE001 — 상태 확인용
        return False, str(e)


# ---------------------------------------------------------------- routes
async def health(request):
    ok, detail = await run_in_threadpool(check_vllm)
    return JSONResponse({"ok": True, "vllm_ok": ok, "vllm": detail, "model": VLLM_MODEL})


async def catalog(request):
    return JSONResponse(CATALOG)


def _validate_identify(body):
    dims = body.get("dims_cm")
    if not (isinstance(dims, list) and len(dims) == 3 and all(isinstance(d, (int, float)) and d > 0 for d in dims)):
        raise BadRequest("dims_cm must be three positive numbers")
    volume = body.get("volume_l")
    if not (isinstance(volume, (int, float)) and volume > 0):
        raise BadRequest("volume_l must be a positive number")
    image = body.get("image")
    if not (isinstance(image, str) and image.startswith("data:image/jpeg;base64,")):
        raise BadRequest("image must be a JPEG data URL")
    try:
        image_bytes = base64.b64decode(image.split(",", 1)[1], validate=True)
    except ValueError:
        raise BadRequest("image is not valid base64")
    return dims, float(volume), image_bytes


async def identify(request):
    rid = request.state.rid
    try:
        body = await read_json(request, MAX_BODY_BYTES)
        dims, volume_l, image_bytes = _validate_identify(body)
    except BadRequest as e:
        return error_response(request, e)

    session_id = safe_id(body.get("session_id"))
    measurement_id = safe_id(body.get("measurement_id"))
    confidence = str(body.get("measure_confidence", "unknown"))
    folder = measurement_dir(measurement_id)
    (folder / "image.jpg").write_bytes(image_bytes)

    box_drawn = body.get("box_drawn") is not False
    measure_mode = "photo" if body.get("measure_mode") == "photo" else "ar"
    prompt_text = build_prompt_text(dims, volume_l, confidence, CATALOG, box_drawn=box_drawn, measure_mode=measure_mode)
    write_json(folder / "request.json", {
        "rid": rid, "session_id": session_id, "measurement_id": measurement_id,
        "dims_cm": dims, "volume_l": volume_l, "measure_confidence": confidence,
        "measure_mode": measure_mode, "measure_stats": body.get("measure_stats"), "box_drawn": box_drawn,
        "image_bytes": len(image_bytes),
        "model": VLLM_MODEL, "prompt_text": prompt_text,
    })
    log(logging.INFO, "identify_start", rid=rid, session=session_id, measurement=measurement_id, mode=measure_mode,
        dims_cm=dims, volume_l=round(volume_l, 3), image_kb=round(len(image_bytes) / 1024, 1))

    payload = {
        "model": VLLM_MODEL,
        "messages": build_messages(body["image"], prompt_text),
        "temperature": 0,
        "max_tokens": 400,
        "response_format": {"type": "json_schema", "json_schema": {"name": "identify", "schema": SCHEMA}},
    }
    started = time.perf_counter()
    try:
        result = await run_in_threadpool(call_vllm, payload)
    except requests.Timeout:
        log(logging.ERROR, "vlm_timeout", rid=rid, measurement=measurement_id, timeout_s=VLLM_TIMEOUT)
        return JSONResponse({"error": "VLM timeout", "rid": rid}, status_code=504)
    except requests.RequestException as e:
        detail = getattr(e.response, "text", "")[:500] if getattr(e, "response", None) is not None else ""
        log(logging.ERROR, "vlm_error", rid=rid, measurement=measurement_id, error=str(e), detail=detail)
        return JSONResponse({"error": "VLM request failed", "rid": rid}, status_code=502)
    latency_ms = round((time.perf_counter() - started) * 1000)

    write_json(folder / "vlm_raw.json", result)
    try:
        text = result["choices"][0]["message"]["content"] or ""
    except (KeyError, IndexError, TypeError):
        text = ""
    parsed, problems = parse_vlm_output(text, CATALOG)
    write_json(folder / "vlm_parsed.json", {**parsed, "problems": problems, "latency_ms": latency_ms})

    usage = result.get("usage") or {}
    top = parsed["candidates"][0] if parsed["candidates"] else {}
    log(logging.INFO if not problems else logging.WARNING, "identify_done", rid=rid, measurement=measurement_id,
        latency_ms=latency_ms, prompt_tokens=usage.get("prompt_tokens"), completion_tokens=usage.get("completion_tokens"),
        top=top.get("category"), top_conf=top.get("confidence"), n=len(parsed["candidates"]),
        size_plausible=parsed["size_plausible"], problems=problems)

    return JSONResponse({"measurement_id": measurement_id, "model": VLLM_MODEL, "latency_ms": latency_ms,
                         "problems": problems, **parsed})


async def client_log(request):
    try:
        body = await read_json(request, MAX_LOG_BODY_BYTES)
    except BadRequest as e:
        return error_response(request, e)
    session_id = safe_id(body.get("session_id"))
    entries = body.get("entries") if isinstance(body.get("entries"), list) else []
    user_agent = request.headers.get("user-agent", "")[:200]
    for entry in entries[:500]:
        if isinstance(entry, dict):
            log_client.info(json.dumps({"session": session_id, "ua": user_agent, **entry}, ensure_ascii=False, default=str))
    return JSONResponse({"ok": True, "received": min(len(entries), 500)})


async def save_result(request):
    try:
        body = await read_json(request, MAX_LOG_BODY_BYTES)
    except BadRequest as e:
        return error_response(request, e)
    measurement_id = safe_id(body.get("measurement_id"))
    record = {"saved_at": datetime.now().isoformat(timespec="seconds"), **body, "measurement_id": measurement_id}
    write_json(measurement_dir(measurement_id) / "result.json", record)
    append_jsonl(LOG_DIR / "results.jsonl", record)
    chosen = body.get("chosen") or {}
    log(logging.INFO, "result_saved", rid=request.state.rid, measurement=measurement_id,
        category=chosen.get("category"), weight_kg=chosen.get("weight_kg"),
        has_ground_truth=bool(body.get("ground_truth")))
    return JSONResponse({"ok": True})


app = Starlette(
    routes=[
        Route("/api/health", health),
        Route("/api/catalog", catalog),
        Route("/api/identify", identify, methods=["POST"]),
        Route("/api/log", client_log, methods=["POST"]),
        Route("/api/result", save_result, methods=["POST"]),
        Mount("/", StaticFiles(directory=WEB_DIR, html=True)),
    ],
    middleware=[Middleware(RequestLogMiddleware)],
)


if __name__ == "__main__":
    log(logging.INFO, "server_start", port=PORT, vllm=VLLM_BASE_URL, model=VLLM_MODEL, log_dir=str(LOG_DIR),
        categories=len(CATALOG["categories"]), materials=len(CATALOG["materials"]))
    uvicorn.run(app, host=HOST, port=PORT, log_level="warning", access_log=False)
