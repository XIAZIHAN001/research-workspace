import { afterEach, describe, expect, it } from 'vitest';
import {
  BYOK_STORAGE_KEY,
  byokHeaders,
  clearByok,
  isByokActive,
  loadByok,
  saveByok,
  type ByokConfig,
} from './byok';

const CONFIG: ByokConfig = {
  provider: 'deepseek',
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-chat',
  apiKey: 'sk-visitor-key-0000000000',
};

afterEach(() => {
  window.localStorage.removeItem(BYOK_STORAGE_KEY);
});

describe('byok storage', () => {
  it('loads null when nothing is stored', () => {
    expect(loadByok()).toBeNull();
  });

  it('round-trips a saved configuration', () => {
    saveByok(CONFIG);
    expect(loadByok()).toEqual(CONFIG);
    expect(isByokActive()).toBe(true);
  });

  it('returns null for a stored value that is not a config', () => {
    window.localStorage.setItem(BYOK_STORAGE_KEY, '{"kept":true}');
    expect(loadByok()).toBeNull();
    window.localStorage.setItem(BYOK_STORAGE_KEY, '{broken');
    expect(loadByok()).toBeNull();
  });

  it('clear removes the stored configuration', () => {
    saveByok(CONFIG);
    clearByok();
    expect(loadByok()).toBeNull();
    expect(isByokActive()).toBe(false);
  });
});

describe('byokHeaders', () => {
  it('maps a complete config to the four x-ai headers', () => {
    expect(byokHeaders(CONFIG)).toEqual({
      'x-ai-provider': 'deepseek',
      'x-ai-base-url': 'https://api.deepseek.com',
      'x-ai-model': 'deepseek-chat',
      'x-ai-key': 'sk-visitor-key-0000000000',
    });
  });

  it('returns null when any field is blank', () => {
    expect(byokHeaders({ ...CONFIG, apiKey: '' })).toBeNull();
    expect(byokHeaders({ ...CONFIG, model: '  ' })).toBeNull();
  });

  it('returns null when nothing is stored', () => {
    expect(byokHeaders(null)).toBeNull();
    expect(isByokActive()).toBe(false);
  });
});
