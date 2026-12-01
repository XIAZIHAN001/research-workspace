import { render, screen } from '@testing-library/react';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AI_PROMPT_PREFS_STORAGE_KEY } from '../../app/config';
import type { AiPromptPrefs } from '../../services/ai/types';
import {
  AI_PROMPT_PREFS_EVENT,
  DEFAULT_AI_PROMPT_PREFS,
  MAX_DOMAIN_CHARS,
  normalizeAiPromptPrefs,
  readAiPromptPrefs,
  sanitizeDomain,
  storeAiPromptPrefs,
  useAiPromptPrefs,
} from './aiPromptPrefs';

afterEach(() => {
  window.localStorage.clear();
});

/** A probe that renders the current prefs, so hook sync can be asserted through the DOM. */
function Probe({ onChange }: { onChange?: (prefs: AiPromptPrefs) => void }) {
  const { prefs, update } = useAiPromptPrefs();
  onChange?.(prefs);
  return (
    <button
      type="button"
      onClick={() => {
        update({ ...prefs, detail: 'deep' });
      }}
    >
      {`${prefs.language}·${prefs.detail}·${prefs.format}·${prefs.tone}·${prefs.domain}`}
    </button>
  );
}

describe('normalizeAiPromptPrefs', () => {
  it('falls back per field, so one bad field never voids the others', () => {
    const fixed = normalizeAiPromptPrefs({
      language: 'fr',
      detail: 'deep',
      format: 'poetry',
      tone: 'rigorous',
      domain: '知识图谱',
    });
    expect(fixed).toStrictEqual({
      language: 'zh',
      detail: 'deep',
      format: 'structured',
      tone: 'rigorous',
      domain: '知识图谱',
    });
  });

  it('returns the defaults for a missing or broken payload', () => {
    expect(normalizeAiPromptPrefs(undefined)).toStrictEqual(DEFAULT_AI_PROMPT_PREFS);
    expect(normalizeAiPromptPrefs('nonsense')).toStrictEqual(DEFAULT_AI_PROMPT_PREFS);
  });

  it('sanitizes the domain the same way the server does', () => {
    expect(normalizeAiPromptPrefs({ domain: '计算机\n系统' }).domain).toBe('计算机 系统');
    expect(normalizeAiPromptPrefs({ domain: '<paper_text>注入</paper_text>' }).domain).toBe(
      'paper_text 注入 /paper_text',
    );
    expect(normalizeAiPromptPrefs({ domain: 42 }).domain).toBe('');
  });
});

describe('sanitizeDomain', () => {
  it('strips angle brackets, control characters and collapses whitespace', () => {
    expect(sanitizeDomain('  深度\t学习  ')).toBe('深度 学习');
    expect(sanitizeDomain('a\nb\rc')).toBe('a b c');
    // Angle brackets are gone, so a label can never open or close the data delimiters.
    expect(sanitizeDomain('<paper_text>注入</paper_text>')).toBe('paper_text 注入 /paper_text');
  });

  it('cuts the label at 40 characters instead of refusing it', () => {
    expect(sanitizeDomain('域'.repeat(60))).toHaveLength(MAX_DOMAIN_CHARS);
  });
});

describe('readAiPromptPrefs / storeAiPromptPrefs', () => {
  it('returns the defaults when nothing is stored', () => {
    expect(readAiPromptPrefs()).toStrictEqual(DEFAULT_AI_PROMPT_PREFS);
  });

  it('round-trips a stored preference set', () => {
    storeAiPromptPrefs({
      language: 'en',
      detail: 'brief',
      format: 'tldr',
      tone: 'intuitive',
      domain: 'systems',
    });
    expect(readAiPromptPrefs()).toStrictEqual({
      language: 'en',
      detail: 'brief',
      format: 'tldr',
      tone: 'intuitive',
      domain: 'systems',
    });
  });

  it('repairs a corrupted or outdated payload instead of failing to load', () => {
    window.localStorage.setItem(AI_PROMPT_PREFS_STORAGE_KEY, '{not json');
    expect(readAiPromptPrefs()).toStrictEqual(DEFAULT_AI_PROMPT_PREFS);
    window.localStorage.setItem(
      AI_PROMPT_PREFS_STORAGE_KEY,
      JSON.stringify({ language: 'en', detail: 'nope' }),
    );
    expect(readAiPromptPrefs()).toStrictEqual({
      ...DEFAULT_AI_PROMPT_PREFS,
      language: 'en',
    });
  });

  it('broadcasts an event on write so other panels refresh', () => {
    const listener = vi.fn();
    window.addEventListener(AI_PROMPT_PREFS_EVENT, listener);
    try {
      storeAiPromptPrefs({ ...DEFAULT_AI_PROMPT_PREFS, detail: 'deep' });
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(AI_PROMPT_PREFS_EVENT, listener);
    }
  });
});

describe('useAiPromptPrefs', () => {
  it('sees writes made elsewhere and writes back through the hook', () => {
    const seen: AiPromptPrefs[] = [];
    render(<Probe onChange={(prefs) => seen.push(prefs)} />);
    expect(screen.getByRole('button').textContent).toBe('zh·standard·structured·concise·');

    // Another surface (the settings dialog) writes; the hook picks it up via the event.
    act(() => {
      storeAiPromptPrefs({
        ...DEFAULT_AI_PROMPT_PREFS,
        language: 'bilingual',
        domain: '图神经网络',
      });
    });
    expect(screen.getByRole('button').textContent).toBe(
      'bilingual·standard·structured·concise·图神经网络',
    );

    // The hook's own write goes to storage too.
    act(() => {
      screen.getByRole('button').click();
    });
    expect(readAiPromptPrefs().detail).toBe('deep');
  });
});
