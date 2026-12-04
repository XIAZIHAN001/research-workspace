/**
 * The request-side boundaries of the local AI service.
 *
 * Every check here is a pure function over a header value, so each one can be tested directly
 * and each one fails with a message an operator can act on. The service refuses anything it
 * does not recognise rather than forwarding it: there is deliberately no code path that takes
 * a URL, a host, a model or a credential from the request.
 */

import { timingSafeEqual } from 'node:crypto';
import {
  PROVIDER_NAMES,
  REASONING_EFFORTS,
  isAllowedBaseUrl,
  isByokBaseUrlLocked,
  isValidModelName,
} from './config.mjs';

/**
 * DNS-rebinding guard.
 *
 * A page on `evil.example` can make the browser resolve `evil.example` to 127.0.0.1 and then
 * talk to this service. It cannot, however, change the `Host` header it sends — that stays
 * `evil.example:8787` — so requiring a loopback `Host` closes that door.
 */
export function checkHost(hostHeader) {
  if (typeof hostHeader !== 'string' || hostHeader === '') {
    return { ok: false, status: 403, message: '请求缺少 Host 头。' };
  }
  // Bracketed IPv6, then host:port, then a bare host.
  const ipv6 = /^\[([^\]]+)\](?::\d+)?$/.exec(hostHeader);
  const hostname = ipv6 !== null ? ipv6[1] : hostHeader.replace(/:\d+$/, '');
  if (hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1') {
    return { ok: true };
  }
  return {
    ok: false,
    status: 403,
    message: `Host ${hostname} 不是本机地址，服务只服务 127.0.0.1。`,
  };
}

/**
 * Origin guard.
 *
 * A browser always sends `Origin` on a cross-origin POST, so a present-but-foreign origin is
 * refused. An absent `Origin` means the caller is not a browser (curl, the test suite, another
 * local process) — and such a caller can already read the environment directly, so refusing it
 * would buy no safety while making the service untestable by hand.
 *
 * Loopback is not automatically trusted: any other local dev server is also loopback, and an
 * un-tokened browser deployment must not let it spend the reader's credit.
 */
export function checkOrigin(originHeader, allowedOrigins) {
  if (originHeader === undefined || originHeader === null || originHeader === '') {
    return { ok: true };
  }
  if (typeof originHeader !== 'string') {
    return { ok: false, status: 403, message: 'Origin 头不是字符串。' };
  }
  if (allowedOrigins.includes(originHeader)) return { ok: true };
  return { ok: false, status: 403, message: `来源 ${originHeader} 不在允许列表里。` };
}

/**
 * The desktop shell's per-launch credential.
 *
 * The Origin and Host checks alone cannot separate the desktop window from any other local
 * page: both are loopback callers. The shell therefore starts the service with a random bearer
 * token and hands it to the webview over Tauri IPC — a page the reader happens to have open
 * has no way to read that token, so discovering the ephemeral port is not enough.
 *
 * An empty expected token means the browser/proxy deployment, where no credential exists and
 * the Origin check is the boundary. The comparison is constant-time so a wrong token cannot be
 * recovered a character at a time.
 */
export function checkSessionToken(authorizationHeader, expectedToken) {
  if (typeof expectedToken !== 'string' || expectedToken === '') return { ok: true };
  if (typeof authorizationHeader !== 'string' || authorizationHeader === '') {
    return { ok: false, status: 401, message: '请求缺少桌面会话凭据。' };
  }
  const match = /^Bearer ([^\s]+)$/.exec(authorizationHeader);
  if (match === null) {
    return { ok: false, status: 401, message: '桌面会话凭据格式不正确。' };
  }
  const provided = Buffer.from(match[1], 'utf8');
  const expected = Buffer.from(expectedToken, 'utf8');
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return { ok: false, status: 401, message: '桌面会话凭据不正确。' };
  }
  return { ok: true };
}

/**
 * Bring-your-own-key headers, parsed and validated.
 *
 * A public web deployment may let a visitor use *their own* model account: the request carries
 * the four `x-ai-*` headers below, the server builds a per-request provider, forwards the call,
 * and keeps nothing. Every value is validated here before anything downstream sees it, and the
 * key is never logged, never echoed and never stored — the only thing that survives the request
 * is the bill the visitor's own provider sends them.
 *
 * All four values are required: provider, base URL and model cannot have safe defaults (the
 * server does not own a preset table), and a partial configuration would look like the
 * server's own provider while spending the visitor's money.
 *
 * @param {import('node:http').IncomingHttpHeaders} headers
 * @param {{ reasoningEffort: string }} config
 * @returns {{ ok: true, value: { provider: string, baseUrl: string, model: string, apiKey: string, reasoningEffort: string } } | { ok: false, status: number, message: string }}
 */
export function parseByokHeaders(headers, config) {
  const key = headerValue(headers['x-ai-key']);
  const provider = headerValue(headers['x-ai-provider']);
  const baseUrl = headerValue(headers['x-ai-base-url']);
  const model = headerValue(headers['x-ai-model']);
  const effort = headerValue(headers['x-ai-effort']);

  if (key === undefined && provider === undefined && baseUrl === undefined && model === undefined) {
    // No BYOK attempt at all: the caller keeps the server-configured provider.
    return { ok: true, value: null };
  }
  if (key === undefined || provider === undefined || baseUrl === undefined || model === undefined) {
    return {
      ok: false,
      status: 400,
      message:
        '自带 key 模式需要同时提供 x-ai-key、x-ai-provider、x-ai-base-url 和 x-ai-model 四个请求头。',
    };
  }
  if (!PROVIDER_NAMES.includes(provider) || provider === 'mock') {
    return {
      ok: false,
      status: 400,
      message: `未知的提供方：${provider}。可选：${PROVIDER_NAMES.filter((name) => name !== 'mock').join(' / ')}。`,
    };
  }
  if (!/^[\x21-\x7e]{8,512}$/.test(key)) {
    return {
      ok: false,
      status: 400,
      message: 'API Key 格式不正确：8 到 512 个可见字符，不含空格。',
    };
  }
  if (!isAllowedBaseUrl(baseUrl)) {
    return {
      ok: false,
      status: 400,
      message: 'API 地址必须是 https，或者本机（127.0.0.1 / localhost）的 http 地址。',
    };
  }
  // A locked (public) deployment pins the endpoint to the provider's own published one: a
  // visitor-chosen host would let the server be driven at arbitrary addresses — an SSRF —
  // regardless of whose key pays for it. Providers without a preset (`custom`) have nothing to
  // pin, so a locked deployment refuses them outright.
  if (config.byokLockBaseUrl === true && isByokBaseUrlLocked(provider, baseUrl)) {
    return {
      ok: false,
      status: 400,
      message: `当前部署把每个提供方的 API 地址固定为官方端点：x-ai-base-url 必须与 ${provider} 的官方端点一致，未提供固定端点的提供方不可用。`,
    };
  }
  if (!isValidModelName(model)) {
    return { ok: false, status: 400, message: '模型名称不合法，最长 128 个字符。' };
  }
  const reasoningEffort =
    effort === undefined
      ? config.reasoningEffort
      : REASONING_EFFORTS.includes(effort)
        ? effort
        : config.reasoningEffort;
  return { ok: true, value: { provider, baseUrl, model, apiKey: key, reasoningEffort } };
}

/** First value of a header, trimmed; undefined when absent or blank. */
function headerValue(value) {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed === '' ? undefined : trimmed;
}

/** Only the known endpoints exist; there is no passthrough of any kind. */
export function checkPath(pathname) {
  if (
    pathname === '/api/ai/health' ||
    pathname === '/api/ai/ask' ||
    pathname === '/api/ai/difficulties' ||
    pathname === '/api/ai/knowledge'
  ) {
    return { ok: true };
  }
  return { ok: false, status: 404, message: '没有这个接口。' };
}

export function checkMethod(method, pathname) {
  const expected = pathname === '/api/ai/health' ? 'GET' : 'POST';
  if (method === expected) return { ok: true };
  return { ok: false, status: 405, message: `${pathname} 只接受 ${expected}。` };
}

/** JSON response helper. No HTML is ever produced, and no model output is ever served as HTML. */
export function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    // The service is not a browser-facing document; nothing should ever be framed or sniffed.
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  });
  response.end(body);
}

export class BodyTooLarge extends Error {}

/**
 * Reads a JSON body, refusing anything over the cap.
 *
 * The cap is enforced while the bytes arrive rather than after: a client that ignores the
 * advertised limit should not be able to make the service buffer an arbitrary amount.
 */
export function readJsonBody(request, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new BodyTooLarge(`请求体超过 ${String(maxBytes)} 字节。`));
        // The rest is drained and thrown away rather than buffered, so an oversized body costs
        // no more memory than the cap — and the caller can still read the reply.
        request.removeAllListeners('data');
        request.resume();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (raw.trim() === '') {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('请求体不是合法 JSON。'));
      }
    });
    request.on('error', reject);
    // A client can close the connection mid-body. Without this, `readJsonBody` would wait for
    // an `end` that never comes and the handler would hold a concurrency slot forever.
    request.on('close', () => {
      if (!request.complete) reject(new Error('客户端已断开连接。'));
    });
  });
}

/** A sliding-window counter: a runaway client should hit a wall, not a bill. */
export class RateLimiter {
  #hits = [];

  constructor(perMinute) {
    this.perMinute = perMinute;
  }

  take(now = Date.now()) {
    this.#hits = this.#hits.filter((at) => now - at < 60_000);
    if (this.#hits.length >= this.perMinute) {
      return { ok: false, retryAfterMs: 60_000 - (now - this.#hits[0]) };
    }
    this.#hits.push(now);
    return { ok: true };
  }
}

/**
 * A rate limiter per caller, inside the process-wide one.
 *
 * The caller key is provided by the handler (a hashed BYOK key, or the remote address). Slots
 * are bounded: once the map is full a brand-new caller is simply not tracked individually and
 * still hits the process-wide limiter, so the map itself cannot grow without bound.
 */
export class PerCallerRateLimits {
  #callers = new Map();

  constructor(perMinute, maxCallers) {
    this.perMinute = perMinute;
    this.maxCallers = maxCallers;
  }

  take(callerKey, now = Date.now()) {
    let limiter = this.#callers.get(callerKey);
    if (limiter === undefined) {
      if (this.#callers.size >= this.maxCallers) return { ok: true };
      limiter = new RateLimiter(this.perMinute);
      this.#callers.set(callerKey, limiter);
    }
    const outcome = limiter.take(now);
    if (outcome.ok) {
      // Re-inserting makes the map behave like a least-recently-used list without a list.
      this.#callers.delete(callerKey);
      this.#callers.set(callerKey, limiter);
    }
    return outcome;
  }
}

/** Bounds how many model calls can be in flight at once, so a burst cannot fan out. */
export class ConcurrencyGate {
  #active = 0;

  constructor(limit) {
    this.limit = limit;
  }

  get active() {
    return this.#active;
  }

  tryEnter() {
    if (this.#active >= this.limit) return false;
    this.#active += 1;
    return true;
  }

  leave() {
    this.#active = Math.max(0, this.#active - 1);
  }
}
