import { describe, expect, it } from 'vitest';
import { readerZoomShortcut, shortcutBlocked, togglesSidebar } from './shortcuts';

function key(
  keyValue: string,
  modifiers: Partial<Record<'ctrlKey' | 'metaKey' | 'altKey', boolean>> = {},
) {
  return {
    key: keyValue,
    ctrlKey: modifiers.ctrlKey ?? false,
    metaKey: modifiers.metaKey ?? false,
    altKey: modifiers.altKey ?? false,
  };
}

describe('readerZoomShortcut', () => {
  it('maps both the primary and shifted plus keys to zoom in', () => {
    expect(readerZoomShortcut(key('=', { metaKey: true }))).toBe('in');
    expect(readerZoomShortcut(key('+', { ctrlKey: true }))).toBe('in');
  });

  it('maps minus to zoom out and zero to fit or 100%', () => {
    expect(readerZoomShortcut(key('-', { metaKey: true }))).toBe('out');
    expect(readerZoomShortcut(key('_', { ctrlKey: true }))).toBe('out');
    expect(readerZoomShortcut(key('0', { metaKey: true }))).toBe('fit');
    expect(readerZoomShortcut(key('0', { ctrlKey: true }))).toBe('fit');
  });

  it('declines without a primary modifier, or with Alt held', () => {
    expect(readerZoomShortcut(key('='))).toBeNull();
    expect(readerZoomShortcut(key('=', { metaKey: true, altKey: true }))).toBeNull();
    expect(readerZoomShortcut(key('f', { metaKey: true }))).toBeNull();
  });
});

describe('togglesSidebar', () => {
  it('accepts Cmd/Ctrl + backslash and Cmd/Ctrl + B', () => {
    expect(togglesSidebar(key('\\', { metaKey: true }))).toBe(true);
    expect(togglesSidebar(key('\\', { ctrlKey: true }))).toBe(true);
    expect(togglesSidebar(key('b', { metaKey: true }))).toBe(true);
    expect(togglesSidebar(key('B', { ctrlKey: true }))).toBe(true);
  });

  it('declines plain keys and other modifiers', () => {
    expect(togglesSidebar(key('b'))).toBe(false);
    expect(togglesSidebar(key('b', { metaKey: true, altKey: true }))).toBe(false);
    expect(togglesSidebar(key('k', { metaKey: true }))).toBe(false);
  });
});

describe('shortcutBlocked', () => {
  it('does not block ordinary page targets', () => {
    const button = document.createElement('button');
    document.body.append(button);
    expect(shortcutBlocked(button)).toBe(false);
    button.remove();
  });

  it.each(['input', 'textarea', 'select'])('blocks a %s', (tag) => {
    const field = document.createElement(tag);
    document.body.append(field);
    expect(shortcutBlocked(field)).toBe(true);
    field.remove();
  });

  it('blocks a contenteditable region', () => {
    const region = document.createElement('div');
    region.setAttribute('contenteditable', 'true');
    document.body.append(region);
    expect(shortcutBlocked(region)).toBe(true);
    region.remove();
  });

  it('blocks every shortcut while a dialog is open', () => {
    const dialog = document.createElement('dialog');
    dialog.setAttribute('open', '');
    document.body.append(dialog);
    try {
      expect(shortcutBlocked(document.body)).toBe(true);
    } finally {
      dialog.remove();
    }
  });
});
