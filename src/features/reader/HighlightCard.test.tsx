import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createAnnotation, type Annotation } from '../../domain/annotation';
import { HighlightCard } from './HighlightCard';

function highlight(note = '这一步为什么成立？', resolvedAt?: number): Annotation {
  const created = createAnnotation(
    {
      paperId: 'paper-1',
      pdfSha256: 'a'.repeat(64),
      page: 3,
      quote: 'The proof reduces the protocol to a polynomial commitment.',
      prefix: '',
      suffix: '',
      rects: [{ x: 0.1, y: 0.2, width: 0.4, height: 0.02 }],
      kind: 'question',
      note,
    },
    () => 'a1',
    1000,
  );
  if (created === null) throw new Error('fixture annotation was refused');
  return resolvedAt === undefined ? created : { ...created, resolvedAt };
}

function setup(annotation = highlight()) {
  const onEdit = vi.fn();
  const onDelete = vi.fn();
  const onDismiss = vi.fn();
  render(
    <HighlightCard
      annotation={annotation}
      spot={{ x: 120, y: 80 }}
      onEdit={onEdit}
      onDelete={onDelete}
      onDismiss={onDismiss}
    />,
  );
  return { onEdit, onDelete, onDismiss };
}

describe('HighlightCard', () => {
  it('shows the kind, page, quote and note', () => {
    setup();
    expect(screen.getByRole('dialog', { name: '高亮：疑问' })).toBeInTheDocument();
    expect(screen.getByText('第 3 页')).toBeInTheDocument();
    expect(screen.getByText(/polynomial commitment/)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '笔记内容' })).toHaveValue('这一步为什么成立？');
  });

  it('saves an edited note and keeps the button quiet while nothing changed', () => {
    const { onEdit } = setup();
    const save = screen.getByRole('button', { name: '保存' });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByRole('textbox', { name: '笔记内容' }), {
      target: { value: '因为承诺绑定了多项式。' },
    });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    expect(onEdit).toHaveBeenCalledWith('a1', { note: '因为承诺绑定了多项式。' });
  });

  it('switches the highlight kind', () => {
    const { onEdit } = setup();
    fireEvent.click(screen.getByRole('button', { name: '理解' }));
    expect(onEdit).toHaveBeenCalledWith('a1', { kind: 'insight' });
  });

  it('resolves and reopens a question', () => {
    const first = setup();
    fireEvent.click(screen.getByRole('button', { name: '标为已解决' }));
    expect(first.onEdit).toHaveBeenCalledWith('a1', { resolvedAt: expect.any(Number) });
    first.onEdit.mockClear();

    render(
      <HighlightCard
        annotation={highlight('已经想通了。', 2000)}
        spot={{ x: 120, y: 80 }}
        onEdit={first.onEdit}
        onDelete={first.onDelete}
        onDismiss={first.onDismiss}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '重新打开' }));
    expect(first.onEdit).toHaveBeenCalledWith('a1', { resolvedAt: null });
  });

  it('asks the reader to confirm deletion through the existing dialog path', () => {
    const { onDelete } = setup();
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    expect(onDelete).toHaveBeenCalledWith(expect.objectContaining({ id: 'a1' }));
  });

  it('closes on Escape and on an outside click, but not from inside the card', () => {
    const { onDismiss } = setup();
    fireEvent.pointerDown(screen.getByRole('dialog'));
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onDismiss).toHaveBeenCalledTimes(1);
    fireEvent.pointerDown(document.body);
    expect(onDismiss).toHaveBeenCalledTimes(2);
  });
});
