import os
import secrets
import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

OCR_API_TOKEN = os.environ.get("OCR_API_TOKEN", "").strip()
OCR_MODEL = os.environ.get("OCR_MODEL", "qwen2.5vl:7b").strip()
OLLAMA_BASE_URL = os.environ.get("OLLAMA_BASE_URL", "http://ollama:11434").rstrip("/")
MAX_BODY_BYTES = 4 * 1024 * 1024  # 4 MB 安全上限（防止濫用記憶體）

raw_origins = os.environ.get(
    "ALLOWED_ORIGINS",
    "https://terrychow0515.github.io,http://localhost:5173,http://127.0.0.1:5173",
)
allowed_origins = [o.strip() for o in raw_origins.split(",") if o.strip()]

app = FastAPI(title="LedgerFlow Home GPU OCR Gateway", docs_url=None, redoc_url=None)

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
    """極速在線探測端點（不記錄任何用戶資料）。"""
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

    return JSONResponse(
        status_code=200 if ollama_ok else 503,
        content={
            "ok": ollama_ok,
            "engine": "ollama",
            "model": OCR_MODEL,
            "modelReady": model_ready,
            "ramOnly": True,
        },
    )


@app.post("/v1/chat/completions")
async def chat_completions(request: Request):
    """
    嚴格 RAM-Only 代理：絕不記錄請求內容／收據圖片／OCR 文字，亦絕不寫入硬碟。
    """
    _verify_bearer(request)

    body_bytes = await request.body()
    if len(body_bytes) > MAX_BODY_BYTES:
        raise HTTPException(status_code=413, detail="Payload exceeds 4MB limit")

    try:
        async with httpx.AsyncClient(timeout=90.0) as client:
            resp = await client.post(
                f"{OLLAMA_BASE_URL}/v1/chat/completions",
                content=body_bytes,
                headers={"Content-Type": "application/json"},
            )
    except httpx.TimeoutException:
        raise HTTPException(status_code=504, detail="Home GPU inference timed out")
    except Exception:
        raise HTTPException(status_code=502, detail="Unable to reach local Ollama engine")
    finally:
        # 顯式解除引用以便即時釋放記憶體 buffer
        del body_bytes

    return JSONResponse(status_code=resp.status_code, content=resp.json())
