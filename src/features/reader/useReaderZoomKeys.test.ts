import { fireEvent, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useReaderZoomKeys } from './useReaderZoomKeys';

function setup() {
  const onZoom = vi.fn();
  const onToggleFit = vi.fn();
  const view = renderHook(() => {
    useReaderZoomKeys({ onZoom, onToggleFit });
  });
  return { onZoom, onToggleFit, view };
}

describe('useReaderZoomKeys', () => {
  it.each(['ctrlKey', 'metaKey'])('zooms in and out with %s', (modifier) => {
    const { onZoom } = setup();
    fireEvent.keyDown(window, { key: '=', [modifier]: true });
    fireEvent.keyDown(window, { key: '+', [modifier]: true });
    expect(onZoom.mock.calls).toStrictEqual([['in'], ['in']]);

    fireEvent.keyDown(window, { key: '-', [modifier]: true });
    expect(onZoom).toHaveBeenLastCalledWith('out');
  });

  it.each(['ctrlKey', 'metaKey'])('toggles fit-width and 100% with %s + 0', (modifier) => {
    const { onToggleFit } = setup();
    fireEvent.keyDown(window, { key: '0', [modifier]: true });
    expect(onToggleFit).toHaveBeenCalledTimes(1);
  });

  it('leaves plain keys and typing alone', () => {
    const { onZoom, onToggleFit } = setup();
    fireEvent.keyDown(window, { key: '=' });
    fireEvent.keyDown(window, { key: '0' });
    expect(onZoom).not.toHaveBeenCalled();
    expect(onToggleFit).not.toHaveBeenCalled();

    const field = document.createElement('input');
    document.body.append(field);
    fireEvent.keyDown(field, { key: '=', metaKey: true });
    expect(onZoom).not.toHaveBeenCalled();
    field.remove();
  });

  it('defers to an open dialog', () => {
    const { onZoom } = setup();
    const dialog = document.createElement('dialog');
    dialog.setAttribute('open', '');
    document.body.append(dialog);
    try {
      fireEvent.keyDown(window, { key: '=', metaKey: true });
      expect(onZoom).not.toHaveBeenCalled();
    } finally {
      dialog.remove();
    }
  });

  it('stops listening when the reader closes', () => {
    const { onZoom, view } = setup();
    view.unmount();
    fireEvent.keyDown(window, { key: '=', metaKey: true });
    expect(onZoom).not.toHaveBeenCalled();
  });
});
