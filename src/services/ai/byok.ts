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

export interface ByokConfig {
  provider: string;
  baseUrl: string;
  model: string;
  apiKey: string;
}

export const BYOK_STORAGE_KEY = 'rw.ai.byok';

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

/** Reads the visitor's own credentials, or null when none are stored here. */
export function loadByok(
  storage: Pick<Storage, 'getItem'> | null = safeLocal(),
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
      typeof (parsed as ByokConfig).model === 'string' &&
      typeof (parsed as ByokConfig).apiKey === 'string'
    ) {
      return parsed as ByokConfig;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveByok(
  config: ByokConfig,
  storage: Pick<Storage, 'setItem'> | null = safeLocal(),
): void {
  try {
    storage?.setItem(BYOK_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Storage unavailable (private mode): the form still works for this page view.
  }
}

export function clearByok(storage: Pick<Storage, 'removeItem'> | null = safeLocal()): void {
  try {
    storage?.removeItem(BYOK_STORAGE_KEY);
  } catch {
    // Nothing to undo.
  }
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

/** localStorage can throw on access; every caller wants null rather than an exception. */
function safeLocal(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
