/** The keyboard vocabulary shared by the reader and the application shell. */

export type ReaderZoomShortcut = 'in' | 'out' | 'fit';

interface ModifierKeyLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey?: boolean;
}

function hasPrimaryModifier(event: ModifierKeyLike): boolean {
  return (event.ctrlKey || event.metaKey) && event.altKey !== true;
}

/**
 * Cmd/Ctrl + = / + zooms in, - zooms out, 0 toggles fit-width and 100%.
 *
 * `=` and `+` are both accepted because the shifted form of the key is what many layouts
 * report once Shift is held; `_` is the shifted form of `-`.
 */
export function readerZoomShortcut(event: ModifierKeyLike): ReaderZoomShortcut | null {
  if (!hasPrimaryModifier(event)) return null;
  if (event.key === '=' || event.key === '+') return 'in';
  if (event.key === '-' || event.key === '_') return 'out';
  if (event.key === '0') return 'fit';
  return null;
}

/** Cmd/Ctrl + \ (or B, which is easier to reach) toggles the workspace sidebar. */
export function togglesSidebar(event: ModifierKeyLike): boolean {
  if (!hasPrimaryModifier(event)) return false;
  return event.key === '\\' || event.key === '|' || event.key.toLowerCase() === 'b';
}

/**
 * True when a shortcut must not fire: a modal dialog owns the keyboard, or the reader is
 * typing in a field. The guards are deliberately shared so the reader and the app agree on
 * what "typing" means.
 */
export function shortcutBlocked(target: EventTarget | null): boolean {
  if (typeof document !== 'undefined' && document.querySelector('dialog[open]') !== null) {
    return true;
  }
  if (!(target instanceof HTMLElement)) return false;
  return target.closest('input, textarea, select, [contenteditable="true"]') !== null;
}
