# LedgerFlow 屋企電腦 GPU OCR 伺服器安裝包（C3）

專為 **Windows ＋ Docker Desktop ＋ NVIDIA RTX 4070 Ti SUPER（16 GB VRAM）** 設計，月費 **HK$0**。

- **嚴格 RAM-Only 零寫盤**：閘道停用 access log，絕不儲存或記錄收據圖片、文字或個人資料。
- **打機零影響**：預設 `OLLAMA_KEEP_ALIVE=5m`，閒置 5 分鐘自動卸載模型，釋放 100% 顯存。
- **關機自動離線降級**：電腦關機時，手機端 LedgerFlow 會喺 2.5 秒內探測到離線並自動退回本機離線 OCR（或你設定嘅雲端備援 Key），唔會卡住記帳；開機後 Docker 自動復活。

## 3 步快速啟動

```powershell
cd c:\Users\User\Desktop\ledgerflow\services\home-gpu-ocr
copy .env.example .env
# 編輯 .env，將 OCR_API_TOKEN 改成你自訂嘅長隨機密碼

# 啟動 GPU 推論引擎 + RAM-Only 安全閘道 + 臨時 HTTPS Tunnel（零設定測試）
docker compose --profile quick up -d

# 首次下載 Qwen2.5-VL 7B 視覺模型（約 6GB，一次下載永久離線用）
docker compose exec ollama ollama pull qwen2.5vl:7b

# 睇臨時 HTTPS 網址（https://xxxx.trycloudflare.com）
docker compose logs cloudflared-quick
```

## 固定永久 HTTPS 網址（推薦日常出街用）

1. 登入 Cloudflare Zero Trust → **Networks → Tunnels → Create a tunnel**。
2. 複製 Tunnel Token 填入 `.env` 嘅 `CLOUDFLARE_TUNNEL_TOKEN`。
3. 喺 Public Hostname 指向 `http://ocr-gateway:8080`（例如 `https://ocr.yourdomain.com`）。
4. 改用以下指令啟動（開機自動重連、網址永久不變）：

```powershell
docker compose --profile tunnel up -d
```

## 連接到手機 LedgerFlow

1. 打開 LedgerFlow → **設定 → OCR 智慧分級與社群規則學習中心**。
2. 展開 **「屋企電腦 GPU 伺服器（C3）」**並開啟。
3. 填入你的 HTTPS 網址、`.env` 內嘅 `OCR_API_TOKEN` 及模型名 `qwen2.5vl:7b`。
4. 按 **「儲存設定」→「測試屋企 GPU 連線」**，見到 `在線` 即可！
