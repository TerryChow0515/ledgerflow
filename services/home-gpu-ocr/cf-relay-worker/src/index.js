import { DurableObject } from 'cloudflare:workers';
import {
  approvePendingRuleInSql,
  buildApprovedRulePackFromSql,
  checkAndIncrementRateLimit,
  listQueueFromSql,
  rejectRuleInSql,
  submitRulesToSql,
} from './rules-hub.js';

const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MAX_RULE_SUBMIT_BYTES = 16 * 1024;
const HEALTH_TIMEOUT_MS = 2500;
const INFER_TIMEOUT_MS = 75000;

function parseAllowedOrigins(env) {
  return String(
    env.ALLOWED_ORIGINS ||
      'https://terrychow0515.github.io,http://localhost:5173,http://127.0.0.1:5173',
  )
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function buildCorsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = parseAllowedOrigins(env);
  const headers = new Headers({
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  });
  if (origin && allowed.includes(origin)) {
    headers.set('Access-Control-Allow-Origin', origin);
  }
  return headers;
}

function jsonResponse(payload, status, request, env, extraOptions = {}) {
  const headers = buildCorsHeaders(request, env);
  if (extraOptions.publicCors) {
    headers.set('Access-Control-Allow-Origin', '*');
  }
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', extraOptions.cacheControl || 'no-store');
  return new Response(JSON.stringify(payload), { status, headers });
}

async function hashClientIp(request) {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`lf-rule-hub:${ip}`));
  return Array.from(new Uint8Array(buf).slice(0, 12))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function verifyBearerToken(request, env) {
  const expected = String(env.OCR_API_TOKEN || '').trim();
  if (!expected) {
    return { ok: false, status: 503, error: 'Relay OCR_API_TOKEN is not configured' };
  }
  const auth = request.headers.get('Authorization') || '';
  if (!auth.toLowerCase().startsWith('bearer ')) {
    return { ok: false, status: 401, error: 'Missing bearer token' };
  }
  const provided = auth.slice(7).trim();
  const enc = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(provided)),
    crypto.subtle.digest('SHA-256', enc.encode(expected)),
  ]);
  const a = new Uint8Array(hashA);
  const b = new Uint8Array(hashB);
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  if (diff !== 0) {
    return { ok: false, status: 401, error: 'Invalid bearer token' };
  }
  return { ok: true };
}

export class OcrRelayDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.pending = new Map();
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  _getActiveSocket() {
    const sockets = this.ctx.getWebSockets();
    return sockets.length > 0 ? sockets[sockets.length - 1] : null;
  }

  _rejectAllPending(reason) {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
      this.pending.delete(id);
    }
  }

  async _sendRpc(message, timeoutMs) {
    const ws = this._getActiveSocket();
    if (!ws) {
      throw new Error('home_gpu_offline');
    }
    const id = crypto.randomUUID();
    const payload = JSON.stringify({ ...message, id });

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('home_gpu_timeout'));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        ws.send(payload);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error('home_gpu_send_failed'));
      }
    });
  }

  async webSocketMessage(_ws, message) {
    if (typeof message !== 'string') return;
    let data;
    try {
      data = JSON.parse(message);
    } catch {
      return;
    }
    if (!data || typeof data.id !== 'string') return;
    const entry = this.pending.get(data.id);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.pending.delete(data.id);
    entry.resolve(data);
  }

  async webSocketClose() {
    if (this.ctx.getWebSockets().length <= 1) {
      this._rejectAllPending('home_gpu_offline');
    }
  }

  async webSocketError() {
    if (this.ctx.getWebSockets().length <= 1) {
      this._rejectAllPending('home_gpu_offline');
    }
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      const headers = buildCorsHeaders(request, this.env);
      if (url.pathname === '/v1/rules/pack' || url.pathname === '/v1/rules/submit') {
        headers.set('Access-Control-Allow-Origin', '*');
      }
      return new Response(null, { status: 204, headers });
    }

    // 0a. 公開 24/7 社群規則包（所有手機／瀏覽器免 GitHub 免費同步已批准規則）
    if (url.pathname === '/v1/rules/pack' && request.method === 'GET') {
      const pack = buildApprovedRulePackFromSql(this.ctx.storage.sql);
      return jsonResponse(pack, 200, request, this.env, {
        publicCors: true,
        cacheControl: 'public, max-age=60',
      });
    }

    // 0b. 公開匿名規則投稿（雙層 PII 防火牆 ＋ IP 雜湊限流 15 次/小時 → 入待審區）
    if (url.pathname === '/v1/rules/submit' && request.method === 'POST') {
      const bodyText = await request.text();
      if (new TextEncoder().encode(bodyText).byteLength > MAX_RULE_SUBMIT_BYTES) {
        return jsonResponse(
          { error: 'Submission exceeds 16KB limit' },
          413,
          request,
          this.env,
          { publicCors: true },
        );
      }
      const clientHash = await hashClientIp(request);
      const rl = checkAndIncrementRateLimit(this.ctx.storage.sql, clientHash);
      if (!rl.allowed) {
        return jsonResponse(
          { error: '已達每小時投稿上限（15 次），請稍後再試' },
          429,
          request,
          this.env,
          { publicCors: true },
        );
      }
      let parsed;
      try {
        parsed = JSON.parse(bodyText);
      } catch {
        return jsonResponse({ error: 'Invalid JSON payload' }, 400, request, this.env, {
          publicCors: true,
        });
      }
      const incomingRules = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray(parsed.rules)
          ? parsed.rules
          : null;
      if (!incomingRules) {
        return jsonResponse(
          { error: 'Payload must contain a rules array' },
          400,
          request,
          this.env,
          { publicCors: true },
        );
      }
      const result = submitRulesToSql(this.ctx.storage.sql, incomingRules);
      return jsonResponse(result, 200, request, this.env, { publicCors: true });
    }

    // 0c. 管理員審批介面（必須攜帶正確 OCR_API_TOKEN，嚴防假數據污染全體用戶）
    if (url.pathname === '/v1/rules/pending' && request.method === 'GET') {
      const auth = await verifyBearerToken(request, this.env);
      if (!auth.ok) return jsonResponse({ error: auth.error }, auth.status, request, this.env);
      return jsonResponse(listQueueFromSql(this.ctx.storage.sql), 200, request, this.env);
    }

    if (url.pathname === '/v1/rules/approve' && request.method === 'POST') {
      const auth = await verifyBearerToken(request, this.env);
      if (!auth.ok) return jsonResponse({ error: auth.error }, auth.status, request, this.env);
      let body = null;
      try {
        body = JSON.parse(await request.text());
      } catch {
        return jsonResponse({ error: 'Invalid JSON payload' }, 400, request, this.env);
      }
      const id = typeof body?.id === 'string' ? body.id.trim() : '';
      if (!id) return jsonResponse({ error: 'Missing rule id' }, 400, request, this.env);
      const approved = approvePendingRuleInSql(this.ctx.storage.sql, id);
      if (!approved) {
        return jsonResponse({ error: 'Pending rule not found' }, 404, request, this.env);
      }
      return jsonResponse({ ok: true, rule: approved }, 200, request, this.env);
    }

    if (url.pathname === '/v1/rules/reject' && request.method === 'POST') {
      const auth = await verifyBearerToken(request, this.env);
      if (!auth.ok) return jsonResponse({ error: auth.error }, auth.status, request, this.env);
      let body = null;
      try {
        body = JSON.parse(await request.text());
      } catch {
        return jsonResponse({ error: 'Invalid JSON payload' }, 400, request, this.env);
      }
      const id = typeof body?.id === 'string' ? body.id.trim() : '';
      if (!id) return jsonResponse({ error: 'Missing rule id' }, 400, request, this.env);
      const res = rejectRuleInSql(this.ctx.storage.sql, id, Boolean(body?.fromApproved));
      return jsonResponse(res, 200, request, this.env);
    }

    // 1. Home PC GPU 閘道主動連入 WebSocket 反向隧道（須通過 Bearer Token 驗證）
    if (url.pathname === '/ws/connect') {
      const auth = await verifyBearerToken(request, this.env);
      if (!auth.ok) {
        return jsonResponse({ error: auth.error }, auth.status, request, this.env);
      }
      if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') {
        return jsonResponse({ error: 'Expected WebSocket upgrade' }, 426, request, this.env);
      }

      // 關閉舊連線，確保永遠只有最新一條屋企電腦連線接收請求
      for (const oldWs of this.ctx.getWebSockets()) {
        try {
          oldWs.close(1000, 'Replaced by new home GPU connection');
        } catch {
          // ignore
        }
      }

      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      this.ctx.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }

    // 2. 手機端 2.5s 極速健康探測：電腦關機時 50ms 內即時回報 503 離線
    if (url.pathname === '/health' && request.method === 'GET') {
      if (!this._getActiveSocket()) {
        return jsonResponse(
          {
            ok: false,
            online: false,
            reason: 'home_gpu_offline',
            via: 'cloudflare-worker-relay',
          },
          503,
          request,
          this.env,
        );
      }
      try {
        const reply = await this._sendRpc({ type: 'health' }, HEALTH_TIMEOUT_MS);
        const body =
          reply.body && typeof reply.body === 'object' ? reply.body : { ok: reply.status === 200 };
        return jsonResponse(
          { ...body, via: 'cloudflare-worker-relay' },
          reply.status || 200,
          request,
          this.env,
        );
      } catch (err) {
        return jsonResponse(
          {
            ok: false,
            online: false,
            reason: err instanceof Error ? err.message : 'home_gpu_offline',
            via: 'cloudflare-worker-relay',
          },
          503,
          request,
          this.env,
        );
      }
    }

    // 3. 轉發 OpenAI 相容推論請求至屋企 GPU（RAM-only 零落盤、零紀錄內容）
    if (url.pathname === '/v1/chat/completions' && request.method === 'POST') {
      const auth = await verifyBearerToken(request, this.env);
      if (!auth.ok) {
        return jsonResponse({ error: auth.error }, auth.status, request, this.env);
      }
      if (!this._getActiveSocket()) {
        return jsonResponse(
          { error: 'Home GPU OCR server is currently offline' },
          503,
          request,
          this.env,
        );
      }
      const bodyText = await request.text();
      if (new TextEncoder().encode(bodyText).byteLength > MAX_BODY_BYTES) {
        return jsonResponse({ error: 'Payload exceeds 4MB limit' }, 413, request, this.env);
      }
      try {
        const reply = await this._sendRpc(
          { type: 'chat_completions', bodyText },
          INFER_TIMEOUT_MS,
        );
        const status = typeof reply.status === 'number' ? reply.status : 200;
        const headers = buildCorsHeaders(request, this.env);
        headers.set('Content-Type', 'application/json; charset=utf-8');
        headers.set('Cache-Control', 'no-store');
        const out =
          typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body ?? {});
        return new Response(out, { status, headers });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'home_gpu_error';
        const status = msg === 'home_gpu_timeout' ? 504 : 503;
        return jsonResponse({ error: msg }, status, request, this.env);
      }
    }

    return jsonResponse({ error: 'Not found' }, 404, request, this.env);
  }
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: buildCorsHeaders(request, env) });
    }
    const stub = env.OCR_RELAY.get(env.OCR_RELAY.idFromName('primary'));
    return stub.fetch(request);
  },
};
