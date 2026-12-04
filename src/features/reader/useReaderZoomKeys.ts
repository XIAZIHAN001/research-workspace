import { useEffect } from 'react';
import { readerZoomShortcut, shortcutBlocked } from '../../app/shortcuts';

interface ReaderZoomKeys {
  onZoom: (direction: 'in' | 'out') => void;
  /** Cmd/Ctrl + 0: fit-width from a manual zoom, 100% from fit-width. */
  onToggleFit: () => void;
}

/**
 * The reader's global zoom keys: Cmd/Ctrl + =, -, and 0.
 *
 * A text field or an open dialog keeps its own keys; the reader should not resize the paper
 * while the reader is naming a bookmark or answering a search box.
 */
export function useReaderZoomKeys({ onZoom, onToggleFit }: ReaderZoomKeys): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const action = readerZoomShortcut(event);
      if (action === null || shortcutBlocked(event.target)) return;
      event.preventDefault();
      if (action === 'in') onZoom('in');
      else if (action === 'out') onZoom('out');
      else onToggleFit();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onZoom, onToggleFit]);
}
