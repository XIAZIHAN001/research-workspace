import { useCallback, useEffect, useState } from 'react';
import { readItem, writeItem } from '../../services/storage';
import { AI_PROMPT_PREFS_STORAGE_KEY } from '../../app/config';
import type {
  AiPromptDetail,
  AiPromptFormat,
  AiPromptLanguage,
  AiPromptPrefs,
  AiPromptTone,
} from '../../services/ai/types';

/**
 * AI 回复偏好：语言、详细程度、输出格式、讲解风格与领域视角。
 *
 * 这是界面层的偏好，不是协议的一部分：随每次提问一起发送，服务端逐字段白名单校验。
 * 读取时逐字段回退到默认值——一份损坏或过期的存储只会损失那一个字段，而不是让整份
 * 偏好失效。写入会广播一个同页事件，让设置弹窗与阅读器 AI 面板保持实时同步。
 */

/** 同页偏好变更事件：写入时派发，订阅方据此刷新（同一窗口的「storage」事件不触发）。 */
export const AI_PROMPT_PREFS_EVENT = 'rw:ai-prompt-prefs';

export const DEFAULT_AI_PROMPT_PREFS: AiPromptPrefs = {
  language: 'zh',
  detail: 'standard',
  format: 'structured',
  tone: 'concise',
  domain: '',
};

export type { AiPromptDetail, AiPromptFormat, AiPromptLanguage, AiPromptPrefs, AiPromptTone };

const LANGUAGES: readonly AiPromptLanguage[] = ['zh', 'en', 'bilingual'];
const DETAILS: readonly AiPromptDetail[] = ['brief', 'standard', 'deep'];
const FORMATS: readonly AiPromptFormat[] = ['structured', 'prose', 'tldr'];
const TONES: readonly AiPromptTone[] = ['concise', 'intuitive', 'rigorous'];

/** 与服务端 `promptTemplates.mjs` 相同的上限：超长被裁掉，而不是被拒绝。 */
export const MAX_DOMAIN_CHARS = 40;

/**
 * 清理领域视角的自由文本：去掉尖括号、换行与控制字符，折叠空白并裁到 40 字。
 * 与服务端的消毒保持同一形状，界面预览和服务端收到的永远一致。
 */
/** 清理领域视角的自由文本：去掉尖括号、换行与控制字符，折叠空白并裁到 40 字。 */
export function sanitizeDomain(raw: string): string {
  return (
    raw
      .replace(/[<>]/g, ' ')
      // `\p{Cc}` 覆盖 C0/C1/DEL，避免把字面控制字符写进正则。
      .replace(/\p{Cc}+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, MAX_DOMAIN_CHARS)
  );
}

/**
 * 把任意形状的存储值修整成一份完整偏好：每个字段独立回退，互不牵连。
 */
export function normalizeAiPromptPrefs(value: unknown): AiPromptPrefs {
  if (typeof value !== 'object' || value === null) return { ...DEFAULT_AI_PROMPT_PREFS };
  const raw = value as Record<string, unknown>;
  const pick = <T extends string>(allowed: readonly T[], candidate: unknown, fallback: T): T =>
    allowed.includes(candidate as T) ? (candidate as T) : fallback;
  return {
    language: pick(LANGUAGES, raw['language'], DEFAULT_AI_PROMPT_PREFS.language),
    detail: pick(DETAILS, raw['detail'], DEFAULT_AI_PROMPT_PREFS.detail),
    format: pick(FORMATS, raw['format'], DEFAULT_AI_PROMPT_PREFS.format),
    tone: pick(TONES, raw['tone'], DEFAULT_AI_PROMPT_PREFS.tone),
    domain: typeof raw['domain'] === 'string' ? sanitizeDomain(raw['domain']) : '',
  };
}

/** 读取持久化的偏好；没有存储或存储损坏时返回默认值，旧用户升级无感知。 */
export function readAiPromptPrefs(): AiPromptPrefs {
  const raw = readItem(AI_PROMPT_PREFS_STORAGE_KEY);
  if (raw === null) return { ...DEFAULT_AI_PROMPT_PREFS };
  try {
    return normalizeAiPromptPrefs(JSON.parse(raw) as unknown);
  } catch {
    return { ...DEFAULT_AI_PROMPT_PREFS };
  }
}

/** 写回偏好并广播变更事件。 */
export function storeAiPromptPrefs(prefs: AiPromptPrefs): void {
  const normalized = normalizeAiPromptPrefs(prefs);
  writeItem(AI_PROMPT_PREFS_STORAGE_KEY, JSON.stringify(normalized));
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(AI_PROMPT_PREFS_EVENT));
  }
}

export interface AiPromptPrefsApi {
  prefs: AiPromptPrefs;
  /** 写入完整偏好（内部会先归一化）。 */
  update: (next: AiPromptPrefs) => void;
}

/**
 * 订阅偏好的 React hook：设置弹窗与 AI 面板各自调用它，写端派发事件，
 * 所有读端（含本组件）同步刷新。
 */
export function useAiPromptPrefs(): AiPromptPrefsApi {
  const [prefs, setPrefs] = useState(() => readAiPromptPrefs());
  useEffect(() => {
    const sync = (): void => {
      setPrefs(readAiPromptPrefs());
    };
    window.addEventListener(AI_PROMPT_PREFS_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(AI_PROMPT_PREFS_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  const update = useCallback((next: AiPromptPrefs): void => {
    storeAiPromptPrefs(next);
  }, []);
  return { prefs, update };
}
