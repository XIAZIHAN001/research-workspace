import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseByokHeaders } from './guards.mjs';
import { createServeApp } from './serve-app.mjs';
import { postJson, validAsk } from './testing.mjs';

const CONFIG = { reasoningEffort: 'low' };
const HEADERS = {
  'x-ai-key': 'sk-visitor-key-0000000000',
  'x-ai-provider': 'deepseek',
  'x-ai-base-url': 'https://api.deepseek.com',
  'x-ai-model': 'deepseek-chat',
};

describe('parseByokHeaders', () => {
  it('accepts a complete, well-formed set', () => {
    const parsed = parseByokHeaders(HEADERS, CONFIG);
    expect(parsed.ok).toBe(true);
    expect(parsed.value).toMatchObject({
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-chat',
      apiKey: HEADERS['x-ai-key'],
      reasoningEffort: 'low',
    });
  });

  it('treats an absent set as "keep the server provider" (value null)', () => {
    const parsed = parseByokHeaders({}, CONFIG);
    expect(parsed.ok).toBe(true);
    expect(parsed.value).toBeNull();
  });

  it('refuses a partial set with 400', () => {
    const parsed = parseByokHeaders({ 'x-ai-key': 'sk-visitor-key-0000000000' }, CONFIG);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.status).toBe(400);
      expect(parsed.message).toContain('四个请求头');
    }
  });

  it('refuses an unknown or mock provider with 400', () => {
    for (const provider of ['evil', 'mock']) {
      const parsed = parseByokHeaders({ ...HEADERS, 'x-ai-provider': provider }, CONFIG);
      expect(parsed.ok).toBe(false);
    }
  });

  it('refuses a short or spaced key with 400', () => {
    expect(parseByokHeaders({ ...HEADERS, 'x-ai-key': 'short' }, CONFIG).ok).toBe(false);
    expect(
      parseByokHeaders({ ...HEADERS, 'x-ai-key': 'sk has spaces inside value' }, CONFIG).ok,
    ).toBe(false);
  });

  it('refuses a plain-http non-loopback base URL with 400', () => {
    const parsed = parseByokHeaders(
      { ...HEADERS, 'x-ai-base-url': 'http://evil.example.com/v1' },
      CONFIG,
    );
    expect(parsed.ok).toBe(false);
  });

  it('refuses an invalid model name with 400', () => {
    const parsed = parseByokHeaders({ ...HEADERS, 'x-ai-model': 'bad model; rm -rf' }, CONFIG);
    expect(parsed.ok).toBe(false);
  });

  it('falls back to the configured effort when the effort header is junk', () => {
    const parsed = parseByokHeaders({ ...HEADERS, 'x-ai-effort': 'turbo' }, CONFIG);
    expect(parsed.ok).toBe(true);
    expect(parsed.value?.reasoningEffort).toBe('low');
  });
});

/** A spy provider that records the config BYOK built it with. */
function spyProviderFactory(created) {
  return (config) => {
    created.push(config);
    return {
      name: config.provider,
      label: '访客',
      model: config.model,
      online: true,
      async complete() {
        return {
          text: '回答 [1]',
          finishReason: 'stop',
          truncated: false,
          usage: { promptTokens: 10, completionTokens: 5 },
        };
      },
    };
  };
}

const running = [];
afterEach(async () => {
  while (running.length > 0) await running.pop().close();
});

/** Starts the public web app on an ephemeral port against a throwaway dist directory. */
async function webApp({ created, env = {} } = {}) {
  const dist = await mkdtemp(join(tmpdir(), 'rw-serve-'));
  running.push({
    close: () => rm(dist, { recursive: true, force: true }),
  });
  await writeFile(join(dist, 'index.html'), '<!doctype html><title>RW</title>');
  await mkdir(join(dist, 'assets'));
  await writeFile(join(dist, 'assets', 'app.js'), 'console.log("app")');
  const app = createServeApp({
    env: { AI_LOG_REQUESTS: '0', DIST_DIR: dist, ...env },
    ...(created === undefined ? {} : { createProviderImpl: spyProviderFactory(created) }),
  });
  const server = createServer(app.handler);
  await new Promise((resolveListener) => {
    server.listen(0, '127.0.0.1', resolveListener);
  });
  running.push(server);
  const base = `http://127.0.0.1:${String(server.address().port)}`;
  return { base, app };
}

describe('serve-app: static', () => {
  it('serves index.html and assets with content types', async () => {
    const { base } = await webApp();
    const home = await fetch(`${base}/`);
    expect(home.status).toBe(200);
    expect(home.headers.get('content-type')).toContain('text/html');
    expect(await home.text()).toContain('<title>RW</title>');
    const asset = await fetch(`${base}/assets/app.js`);
    expect(asset.headers.get('content-type')).toContain('text/javascript');
    expect(await asset.text()).toContain('console.log');
  });

  it('falls back to the entry page for unknown paths instead of reflecting the URL', async () => {
    const { base } = await webApp();
    const missing = await fetch(`${base}/no/such/page`);
    expect(missing.status).toBe(200);
    expect(await missing.text()).toContain('<title>RW</title>');
    const traversal = await fetch(`${base}/../../etc/passwd`);
    expect(traversal.status).toBe(200);
    expect(await traversal.text()).toContain('<title>RW</title>');
  });
});

describe('serve-app: same-origin boundary', () => {
  it("lets the site's own origin through and refuses a foreign one", async () => {
    const { base } = await webApp();
    const host = new URL(base).host;
    const own = await postJson(`${base}`, '/api/ai/ask', validAsk(), {
      Origin: `https://${host}`,
    });
    expect(own.status).toBe(200);
    const foreign = await postJson(`${base}`, '/api/ai/ask', validAsk(), {
      Origin: 'https://evil.example',
    });
    expect(foreign.status).toBe(403);
  });

  it('accepts Origin-less (non-browser) callers, like the desktop tests do', async () => {
    const { base } = await webApp();
    const response = await postJson(`${base}`, '/api/ai/ask', validAsk());
    expect(response.status).toBe(200);
  });
});

describe('serve-app: BYOK', () => {
  it('keeps the offline mock when the request carries no credentials', async () => {
    const { base } = await webApp();
    const response = await postJson(`${base}`, '/api/ai/ask', validAsk());
    const body = await response.json();
    expect(body.provider).toBe('mock');
    expect(body.online).toBe(false);
  });

  it('builds a per-request provider from validated headers and forwards the call', async () => {
    const created = [];
    const { base } = await webApp({ created, env: { AI_BYOK: '1' } });
    const response = await postJson(`${base}`, '/api/ai/ask', validAsk(), HEADERS);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.provider).toBe('deepseek');
    expect(body.online).toBe(true);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-chat',
      apiKey: HEADERS['x-ai-key'],
    });
    expect(body.answer).toContain('回答');
  });

  it('refuses malformed credentials with 400 before reserving anything', async () => {
    const created = [];
    const { base } = await webApp({ created, env: { AI_BYOK: '1' } });
    const response = await postJson(`${base}`, '/api/ai/ask', validAsk(), {
      'x-ai-key': HEADERS['x-ai-key'],
    });
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error).toBe('bad-byok');
    expect(created).toHaveLength(0);
  });

  it('ignores BYOK headers entirely when the deployment has not enabled it', async () => {
    const created = [];
    const { base } = await webApp({ created, env: { AI_BYOK: '0' } });
    const response = await postJson(`${base}`, '/api/ai/ask', validAsk(), HEADERS);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.provider).toBe('mock');
    expect(created).toHaveLength(0);
  });

  it('reports byok availability in health', async () => {
    const { base } = await webApp({ env: { AI_BYOK: '1' } });
    const body = await (await fetch(`${base}/api/ai/health`)).json();
    expect(body.byok).toBe(true);
    expect(body.provider).toBe('mock');
  });

  it('pins the base URL to the provider preset and refuses any other host with 400', async () => {
    const created = [];
    const { base } = await webApp({ created, env: { AI_BYOK: '1' } });
    for (const evil of ['https://evil.example/v1', 'http://127.0.0.1:9000']) {
      const response = await postJson(`${base}`, '/api/ai/ask', validAsk(), {
        ...HEADERS,
        'x-ai-base-url': evil,
      });
      expect(response.status).toBe(400);
      const body = await response.json();
      expect(body.error).toBe('bad-byok');
    }
    expect(created).toHaveLength(0);
  });

  it('refuses the custom provider entirely while the base URL is locked', async () => {
    const created = [];
    const { base } = await webApp({ created, env: { AI_BYOK: '1' } });
    const response = await postJson(`${base}`, '/api/ai/ask', validAsk(), {
      'x-ai-key': HEADERS['x-ai-key'],
      'x-ai-provider': 'custom',
      'x-ai-base-url': 'https://relay.visitor.example/v1',
      'x-ai-model': 'whatever',
    });
    expect(response.status).toBe(400);
    expect(created).toHaveLength(0);
  });

  it('keeps anonymous requests on the offline mock even when the deployer configured a paid key', async () => {
    const { base } = await webApp({
      env: {
        AI_BYOK: '1',
        AI_PROVIDER: 'deepseek',
        AI_API_KEY: 'sk-deployer-key-000000',
      },
    });
    const response = await postJson(`${base}`, '/api/ai/ask', validAsk());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.provider).toBe('mock');
    expect(body.online).toBe(false);
  });

  it('caps one BYOK caller per minute even though the process-wide limit is higher', async () => {
    const created = [];
    const { base, app } = await webApp({ created, env: { AI_BYOK: '1' } });
    expect(app.config.budget.requests).toBeGreaterThan(10);
    const statuses = [];
    for (let index = 0; index < 12; index += 1) {
      const response = await postJson(`${base}`, '/api/ai/ask', validAsk(), HEADERS);
      statuses.push(response.status);
    }
    expect(statuses.filter((status) => status === 429).length).toBeGreaterThan(0);
    expect(statuses.filter((status) => status === 200).length).toBeGreaterThan(0);
  });
});
