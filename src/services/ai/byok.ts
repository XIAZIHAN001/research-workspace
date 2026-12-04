/**
 * Bring-your-own-key for the public web demo.
 *
 * The desktop app never uses this module: its keys live in the system credential store and
 * travel through Tauri. A visitor on the public deployment, though, has no shell to hold a
 * credential for them — so the demo lets them type their own provider credentials, keeps them
 * in *their* browser's localStorage, and attaches them to every model call as request headers.
 * The service validates the headers, builds a per-request provider, forwards the call and
 * keeps nothing; the server's own (offline mock) provider stays in charge whenever these
 * headers are absent.
 */

import { isDesktopApp } from '../desktop/aiService';
import type { AiHealth } from './types';

export interface ByokConfig {
  provider: string;
  baseUrl: string;
  model: string;
  apiKey: string;
}

export const BYOK_STORAGE_KEY = 'rw.ai.byok';
/** The key itself lives in sessionStorage only: closing the tab forgets it. */
export const BYOK_SESSION_KEY = 'rw.ai.byok.key';

/** Presets the settings form fills in when a provider is picked. `model` is a suggestion. */
export const BYOK_DEFAULT_PROVIDER = 'deepseek';
export const BYOK_DEFAULT_PRESET = {
  label: 'DeepSeek',
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-chat',
} as const;
export const BYOK_PROVIDER_PRESETS: Record<
  string,
  { label: string; baseUrl: string; model: string }
> = {
  deepseek: BYOK_DEFAULT_PRESET,
  openai: { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  moonshot: {
    label: 'Moonshot',
    baseUrl: 'https://api.moonshot.cn/v1',
    model: 'kimi-k2-0905-preview',
  },
  zhipu: { label: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4.6' },
  dashscope: {
    label: '通义千问',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
  },
  custom: { label: '自定义（OpenAI 兼容）', baseUrl: '', model: '' },
};

/**
 * Reads the visitor's stored configuration, or null when none is stored here.
 *
 * The provider/endpoint/model metadata survives reloads in localStorage; the key itself is read
 * from sessionStorage and is gone once this tab closes, so a shared or long-lived browser never
 * holds the visitor's key on disk indefinitely.
 */
export function loadByok(
  storage: Pick<Storage, 'getItem'> | null = safeLocal(),
  session: Pick<Storage, 'getItem'> | null = safeSession(),
): ByokConfig | null {
  try {
    const raw = storage?.getItem(BYOK_STORAGE_KEY) ?? null;
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof (parsed as ByokConfig).provider === 'string' &&
      typeof (parsed as ByokConfig).baseUrl === 'string' &&
      typeof (parsed as ByokConfig).model === 'string'
    ) {
      const metadata = parsed as Pick<ByokConfig, 'provider' | 'baseUrl' | 'model'>;
      let apiKey = '';
      try {
        apiKey = session?.getItem(BYOK_SESSION_KEY) ?? '';
      } catch {
        apiKey = '';
      }
      return {
        provider: metadata.provider,
        baseUrl: metadata.baseUrl,
        model: metadata.model,
        apiKey,
      };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Persists the configuration. Returns true when the key itself was actually stored; false means
 * only the metadata survived (session storage unavailable), and the caller must say so instead
 * of reporting an unconditional success.
 */
export function saveByok(
  config: ByokConfig,
  storage: Pick<Storage, 'setItem'> | null = safeLocal(),
  session: Pick<Storage, 'setItem'> | null = safeSession(),
): boolean {
  let keyStored = false;
  try {
    session?.setItem(BYOK_SESSION_KEY, config.apiKey);
    keyStored = true;
  } catch {
    // Session storage unavailable: the form still works for this page view.
  }
  try {
    storage?.setItem(
      BYOK_STORAGE_KEY,
      JSON.stringify({
        provider: config.provider,
        baseUrl: config.baseUrl,
        model: config.model,
      }),
    );
  } catch {
    // Storage unavailable (private mode): the form still works for this page view.
  }
  return keyStored;
}

/** Removes both halves. Returns false when something could not be removed — say so upstream. */
export function clearByok(
  storage: Pick<Storage, 'removeItem'> | null = safeLocal(),
  session: Pick<Storage, 'removeItem'> | null = safeSession(),
): boolean {
  let ok = true;
  try {
    session?.removeItem(BYOK_SESSION_KEY);
  } catch {
    ok = false;
  }
  try {
    storage?.removeItem(BYOK_STORAGE_KEY);
  } catch {
    ok = false;
  }
  return ok;
}

/**
 * The headers a model call carries in BYOK mode, or null when the request should stay on the
 * server's own provider. Never set inside the desktop app — the shell owns credentials there.
 */
export function byokHeaders(config: ByokConfig | null = loadByok()): Record<string, string> | null {
  if (isDesktopApp()) return null;
  if (config === null) return null;
  const { provider, baseUrl, model, apiKey } = config;
  if (
    provider.trim() === '' ||
    baseUrl.trim() === '' ||
    model.trim() === '' ||
    apiKey.trim() === ''
  ) {
    return null;
  }
  return {
    'x-ai-provider': provider.trim(),
    'x-ai-base-url': baseUrl.trim(),
    'x-ai-model': model.trim(),
    'x-ai-key': apiKey.trim(),
  };
}

/** True when the visitor's stored credentials would be attached to a model call right now. */
export function isByokActive(config: ByokConfig | null = loadByok()): boolean {
  return byokHeaders(config) !== null;
}

/**
 * A stable fingerprint of the currently active BYOK configuration.
 *
 * Every authorisation and cache decision must describe the *same* configuration the requests
 * will actually use. When the visitor edits their key, endpoint or model, this value changes,
 * and whatever was granted for the previous configuration no longer applies. null on the
 * desktop app and whenever no usable credentials are present.
 */
export function byokInstanceKey(config: ByokConfig | null = loadByok()): string | null {
  const headers = byokHeaders(config);
  if (headers === null) return null;
  const seed = [
    headers['x-ai-provider'],
    headers['x-ai-base-url'],
    headers['x-ai-model'],
    headers['x-ai-key'],
  ].join('\n');
  // djb2 over the config: enough to tell configurations apart, short enough to sit in an id.
  let hash = 5381;
  for (let index = 0; index < seed.length; index += 1) {
    hash = ((hash * 33) ^ seed.charCodeAt(index)) >>> 0;
  }
  return hash.toString(36);
}

/**
 * The health report a BYOK visitor should see and gate on.
 *
 * Without this, the service's own health says "offline mock" while the requests actually carry
 * the visitor's key to a paid endpoint — automatic features would skip the cost confirmation
 * and their caches would be keyed by the wrong model. The overlay makes the effective provider,
 * model and instance (health id + config fingerprint) match what a call will really do, so
 * "online" means online and a config change re-arms every confirmation.
 */
export function applyByokToHealth(health: AiHealth | null): AiHealth | null {
  if (isDesktopApp() || health === null) return health;
  const config = loadByok();
  const instanceKey = byokInstanceKey(config);
  if (instanceKey === null || config === null) return health;
  const preset = BYOK_PROVIDER_PRESETS[config.provider];
  return {
    ...health,
    provider: config.provider,
    label: `${preset?.label ?? config.provider} ${config.model}`,
    model: config.model,
    online: true,
    instanceId: `${health.instanceId}:${instanceKey}`,
  };
}

/** sessionStorage can throw on access; every caller wants null rather than an exception. */
function safeSession(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** localStorage can throw on access; every caller wants null rather than an exception. */
function safeLocal(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
