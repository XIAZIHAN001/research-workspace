/**
 * The public web entrypoint: one process serving the built front end and the AI service.
 *
 * This exists for the competition's shareable demo deployment, not for the desktop app — the
 * desktop keeps `start.mjs` and its loopback-only listener, and none of this file is referenced
 * by anything the desktop runs.
 *
 * What it changes, and why it is still safe:
 *
 * - it listens on the platform's port on every interface, because a public URL needs it; the AI
 *   service itself is reached only through this same origin;
 * - the Host guard is the deployment platform's own hostname, so the loopback DNS-rebinding
 *   check is replaced by a same-origin check: a browser request passes only when its Origin is
 *   the site's own origin (or absent, for non-browser callers), so a foreign web page cannot
 *   drive the API even though the port is public;
 * - AI_BYOK defaults on, so a visitor may supply their own provider credentials per request
 *   (see parseByokHeaders); without them every call stays on the offline mock provider;
 * - static files are served from dist/ with a path-traversal wall and no directory listing;
 *   nothing here ever renders model output as HTML.
 */

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sendJson } from './guards.mjs';
import { createAiHandler } from './index.mjs';
import { createLogger } from './log.mjs';
import { readConfig } from './config.mjs';

/** The server/ directory; vitest's module runner may not present a file: URL, so fall back. */
const HERE = (() => {
  try {
    return fileURLToPath(new URL('.', import.meta.url));
  } catch {
    return join(process.cwd(), 'server') + sep;
  }
})();

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const STATIC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  // The bundle is hashed; no-cache keeps redeployments instant and costs nothing at demo scale.
  'Cache-Control': 'no-cache',
};

/** Resolves a URL path to a file inside dist/, refusing anything that escapes it. */
function safeStaticPath(distDir, urlPath) {
  const bare = urlPath.split('?')[0].split('#')[0];
  let decoded;
  try {
    decoded = decodeURIComponent(bare);
  } catch {
    // A malformed escape sequence is a bad request, not a path to guess at.
    return null;
  }
  const segments = decoded.split(/[/\\]+/);
  // Hidden files (.env, .git/…) and any bundled server/ directory are never web content, even
  // when a packaging mistake puts them inside dist/.
  if (
    segments.some((segment) => segment === '..' || segment.startsWith('.') || segment === 'server')
  ) {
    return null;
  }
  const joined = normalize(join(distDir, decoded));
  if (joined !== distDir && !joined.startsWith(distDir + sep)) return null;
  return joined;
}

async function serveStatic(response, distDir, urlPath) {
  let target = safeStaticPath(distDir, urlPath);
  if (target !== null) {
    try {
      const info = await stat(target);
      if (info.isDirectory()) target = join(target, 'index.html');
    } catch {
      // Not a file: fall through to the SPA entry below.
      target = join(distDir, 'index.html');
    }
  } else {
    // Traversal attempt: fall back to the entry rather than reflecting the path anywhere.
    target = join(distDir, 'index.html');
  }

  let body;
  try {
    body = await readFile(target);
  } catch {
    sendJson(response, 404, { error: 'not-found', message: '没有这个页面。' });
    return;
  }
  response.writeHead(200, {
    'Content-Type': CONTENT_TYPES[extname(target).toLowerCase()] ?? 'application/octet-stream',
    'Content-Length': body.length,
    ...STATIC_HEADERS,
  });
  response.end(body);
}

/**
 * Same-origin guard for the public deployment.
 *
 * A browser always sends Origin on cross-origin POSTs, so a foreign site cannot drive the API.
 * The site's own origin is reconstructed from the Host header (both schemes, because the
 * platform terminates TLS in front of this process); a missing Origin is not a browser.
 */
function sameOriginGuard(requestedOrigin, hostHeader, allowedOrigins) {
  if (typeof requestedOrigin !== 'string' || requestedOrigin === '') return { ok: true };
  if (typeof hostHeader !== 'string' || hostHeader === '') {
    return { ok: false, status: 403, message: '请求缺少 Host 头。' };
  }
  const self = [`https://${hostHeader}`, `http://${hostHeader}`];
  if (self.includes(requestedOrigin) || allowedOrigins.includes(requestedOrigin)) {
    return { ok: true };
  }
  return { ok: false, status: 403, message: `来源 ${requestedOrigin} 不在允许列表里。` };
}

/** A public deployment answers for whatever hostname the platform routes to it. */
function anyHostGuard() {
  return { ok: true };
}

function readConfigForDeployment(env = process.env) {
  return readConfig(
    {
      ...env,
      // The platform injects PORT; the service's own spelling is AI_PORT.
      AI_PORT: env.PORT ?? env.AI_PORT ?? '8000',
      // A public demo defaults to the offline mock, and BYOK stays available.
      AI_BYOK: env.AI_BYOK ?? '1',
    },
    {
      allowEphemeralPort: false,
      // The public entrypoint answers anonymous strangers, so the server's own provider is
      // forced to the offline mock: a deployer's paid key in the environment must never end up
      // paying for a visitor's calls. Visitors who want a real model use BYOK and pay for it
      // with their own key.
      forceOffline: true,
    },
  );
}

/**
 * The front end's directory: the built `dist/` beside this server directory, or an explicit
 * DIST_DIR. The repo root is deliberately not a candidate — a stray index.html there once made
 * the whole source tree the static root — and there is no fallback layout where the server code
 * itself lives inside the served directory.
 */
function resolveDistDir(env = process.env) {
  if (typeof env.DIST_DIR === 'string' && env.DIST_DIR !== '') return resolve(env.DIST_DIR);
  return resolve(join(HERE, '..', 'dist'));
}

export function createServeApp({ env = process.env, log, createProviderImpl } = {}) {
  const config = readConfigForDeployment(env);
  const distDir = resolveDistDir(env);
  const logger = log ?? createLogger({ enabled: config.logRequests });
  const { handler: aiHandler, health } = createAiHandler({
    config,
    log: logger,
    hostGuard: anyHostGuard,
    originGuard: sameOriginGuard,
    ...(createProviderImpl === undefined ? {} : { createProviderImpl }),
  });

  const handler = (request, response) => {
    let url;
    try {
      url = new URL(request.url ?? '/', 'http://deploy.local');
    } catch {
      // A malformed request target is the caller's mistake; never a path to serve.
      sendJson(response, 400, { error: 'bad-request', message: '请求地址不合法。' });
      return;
    }
    if (!existsSync(join(distDir, 'index.html'))) {
      // Before the front end has been built into this image, only the API exists.
      aiHandler(request, response);
      return;
    }
    if (url.pathname.startsWith('/api/ai/')) {
      aiHandler(request, response);
      return;
    }
    void serveStatic(response, distDir, request.url ?? '/');
  };

  return { handler, config, health, distDir };
}

/** Starts the process directly (`node server/serve-app.mjs`). */
function main() {
  const { handler, config, health, distDir } = createServeApp();
  // Without a build there is no site to serve — starting would put the API alone on a public
  // port and make the missing front end look like an outage. Refuse instead.
  if (!existsSync(join(distDir, 'index.html'))) {
    process.stderr.write(
      `没有找到前端构建产物（${join(distDir, 'index.html')}）。先运行 npm run build，或用 DIST_DIR 指定构建目录，再启动。\n`,
    );
    process.exit(1);
  }
  const server = createServer(handler);
  const port = config.port;
  server.listen(port, '0.0.0.0', () => {
    process.stdout.write(
      `RW web demo listening on 0.0.0.0:${String(port)} — provider ${health.provider} (mock/online), BYOK ${health.byok ? 'enabled' : 'off'}, dist ${distDir}\n`,
    );
  });
  server.headersTimeout = config.timeoutMs + 10_000;
  server.requestTimeout = config.timeoutMs + 20_000;
}

/**
 * Runs the server only when this file *is* the entry, never when imported (the tests import
 * createServeApp). The comparison goes through realpath: on macOS /var is a symlink to
 * /private/var, and a naive string compare of argv[1] against import.meta.url then never
 * matches — the process would exit 0 without ever listening.
 */
function isDirectRun() {
  if (process.argv[1] === undefined) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectRun()) main();
