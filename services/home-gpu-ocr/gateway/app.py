import asyncio
import json
import os
import secrets
from contextlib import asynccontextmanager

import httpx
import websockets
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

OCR_API_TOKEN = os.environ.get("OCR_API_TOKEN", "").strip()
OCR_MODEL = os.environ.get("OCR_MODEL", "qwen2.5vl:7b").strip()
OLLAMA_BASE_URL = os.environ.get("OLLAMA_BASE_URL", "http://ollama:11434").rstrip("/")
RELAY_WS_URL = os.environ.get("RELAY_WS_URL", "").strip()
MAX_BODY_BYTES = 4 * 1024 * 1024  # 4 MB 安全上限（防止濫用記憶體）

raw_origins = os.environ.get(
    "ALLOWED_ORIGINS",
    "https://terrychow0515.github.io,http://localhost:5173,http://127.0.0.1:5173",
)
allowed_origins = [o.strip() for o in raw_origins.split(",") if o.strip()]


async def _get_health_payload() -> tuple[int, dict]:
    """極速在線探測（不記錄任何用戶資料）。"""
    model_ready = False
    ollama_ok = False
    try:
        async with httpx.AsyncClient(timeout=1.5) as client:
            resp = await client.get(f"{OLLAMA_BASE_URL}/api/tags")
            if resp.status_code == 200:
                ollama_ok = True
                data = resp.json()
                models = [m.get("name", "") for m in data.get("models", []) if isinstance(m, dict)]
                target_base = OCR_MODEL.split(":")[0]
                model_ready = any(
                    name == OCR_MODEL or name.startswith(f"{target_base}:")
                    for name in models
                )
    except Exception:
        ollama_ok = False

    return (
        200 if ollama_ok else 503,
        {
            "ok": ollama_ok,
            "engine": "ollama",
            "model": OCR_MODEL,
            "modelReady": model_ready,
            "ramOnly": True,
        },
    )


async def _forward_chat_completions(body_bytes: bytes) -> tuple[int, dict]:
    """嚴格 RAM-Only 代理：絕不記錄請求內容／收據圖片／OCR 文字，亦絕不寫入硬碟。"""
    if len(body_bytes) > MAX_BODY_BYTES:
        return 413, {"error": "Payload exceeds 4MB limit"}

    try:
        async with httpx.AsyncClient(timeout=90.0) as client:
            resp = await client.post(
                f"{OLLAMA_BASE_URL}/v1/chat/completions",
                content=body_bytes,
                headers={"Content-Type": "application/json"},
            )
            return resp.status_code, resp.json()
    except httpx.TimeoutException:
        return 504, {"error": "Home GPU inference timed out"}
    except Exception:
        return 502, {"error": "Unable to reach local Ollama engine"}
    finally:
        del body_bytes


async def _handle_relay_rpc(ws, raw_msg: str) -> None:
    try:
        msg = json.loads(raw_msg)
    except Exception:
        return
    if not isinstance(msg, dict) or not isinstance(msg.get("id"), str):
        return

    req_id = msg["id"]
    req_type = msg.get("type")
    if req_type == "health":
        status, payload = await _get_health_payload()
        await ws.send(json.dumps({"id": req_id, "status": status, "body": payload}))
    elif req_type == "chat_completions":
        body_text = msg.get("bodyText", "")
        if not isinstance(body_text, str):
            await ws.send(
                json.dumps({"id": req_id, "status": 400, "body": {"error": "Invalid bodyText"}})
            )
            return
        body_bytes = body_text.encode("utf-8")
        del body_text
        status, payload = await _forward_chat_completions(body_bytes)
        await ws.send(json.dumps({"id": req_id, "status": status, "body": payload}))


async def _relay_client_loop() -> None:
    backoff = 1.0
    while True:
        try:
            async with websockets.connect(
                RELAY_WS_URL,
                additional_headers={"Authorization": f"Bearer {OCR_API_TOKEN}"},
                max_size=6 * 1024 * 1024,
                ping_interval=20,
                ping_timeout=10,
            ) as ws:
                print("[relay] Connected to Cloudflare Worker reverse tunnel", flush=True)
                backoff = 1.0
                async for raw_msg in ws:
                    if isinstance(raw_msg, str):
                        asyncio.create_task(_handle_relay_rpc(ws, raw_msg))
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            print(f"[relay] Disconnected ({type(exc).__name__}), retrying in {backoff:.0f}s", flush=True)
            await asyncio.sleep(backoff)
            backoff = min(10.0, backoff * 1.5)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    relay_task = None
    if RELAY_WS_URL and OCR_API_TOKEN:
        relay_task = asyncio.create_task(_relay_client_loop())
    try:
        yield
    finally:
        if relay_task:
            relay_task.cancel()
            try:
                await relay_task
            except asyncio.CancelledError:
                pass


app = FastAPI(
    title="LedgerFlow Home GPU OCR Gateway",
    docs_url=None,
    redoc_url=None,
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
    max_age=600,
)


def _verify_bearer(request: Request) -> None:
    if not OCR_API_TOKEN:
        raise HTTPException(status_code=503, detail="Server OCR_API_TOKEN is not configured")
    auth = request.headers.get("authorization", "")
    if not auth.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Missing bearer token")
    token = auth[7:].strip()
    if not secrets.compare_digest(token, OCR_API_TOKEN):
        raise HTTPException(status_code=401, detail="Invalid bearer token")


@app.get("/health")
async def health():
    status, payload = await _get_health_payload()
    return JSONResponse(status_code=status, content=payload)


@app.post("/v1/chat/completions")
async def chat_completions(request: Request):
    _verify_bearer(request)
    body_bytes = await request.body()
    status, payload = await _forward_chat_completions(body_bytes)
    if status in (413, 502, 504):
        raise HTTPException(status_code=status, detail=payload.get("error", "Gateway error"))
    return JSONResponse(status_code=status, content=payload)
