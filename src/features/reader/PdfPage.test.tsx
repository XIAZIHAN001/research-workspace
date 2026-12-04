import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createAnnotation, type Annotation } from '../../domain/annotation';
import { PdfPage } from './PdfPage';
import type { PDFDocumentProxy } from './pdfjs';

const DOC = {
  numPages: 1,
  getPage: async () => ({
    getViewport: ({ scale }: { scale: number }) => ({
      width: 600 * scale,
      height: 800 * scale,
      transform: [scale, 0, 0, -scale, 0, 800 * scale],
    }),
  }),
} as unknown as PDFDocumentProxy;

function highlight(): Annotation {
  const created = createAnnotation(
    {
      paperId: 'paper-1',
      pdfSha256: 'a'.repeat(64),
      page: 1,
      quote: 'The proof reduces the protocol to a polynomial commitment.',
      prefix: '',
      suffix: '',
      rects: [{ x: 0.1, y: 0.2, width: 0.4, height: 0.02 }],
      kind: 'question',
      note: '这一步为什么成立？',
    },
    () => 'a1',
    1000,
  );
  if (created === null) throw new Error('fixture annotation was refused');
  return created;
}

function renderPage(overrides: Partial<Parameters<typeof PdfPage>[0]> = {}) {
  const onAnnotationClick = vi.fn();
  const view = render(
    <PdfPage
      doc={DOC}
      pageNumber={1}
      scale={1}
      active={false}
      placeholder={{ width: 600, height: 800 }}
      annotations={[highlight()]}
      onAnnotationClick={onAnnotationClick}
      {...overrides}
    />,
  );
  return { onAnnotationClick, ...view };
}

describe('PdfPage highlights', () => {
  it('opens the clicked highlight with its viewport position', () => {
    const { onAnnotationClick, container } = renderPage();
    const box = container.querySelector<HTMLElement>('[data-annotation="a1"]');
    if (box === null) throw new Error('highlight box was not drawn');
    fireEvent.click(box, { clientX: 120, clientY: 80 });
    expect(onAnnotationClick).toHaveBeenCalledWith(expect.objectContaining({ id: 'a1' }), {
      x: 120,
      y: 80,
    });
  });

  it('does not let a highlight click become a text selection', () => {
    const onMouseUp = vi.fn();
    const { container } = render(
      <div onMouseUp={onMouseUp}>
        <PdfPage
          doc={DOC}
          pageNumber={1}
          scale={1}
          active={false}
          placeholder={{ width: 600, height: 800 }}
          annotations={[highlight()]}
        />
      </div>,
    );
    const box = container.querySelector<HTMLElement>('[data-annotation="a1"]');
    if (box === null) throw new Error('highlight box was not drawn');
    fireEvent.mouseUp(box);
    expect(onMouseUp).not.toHaveBeenCalled();
  });

  it('leaves the citation spotlight inert', () => {
    const { onAnnotationClick, container } = renderPage({
      annotations: [],
      spotlight: [{ x: 0.1, y: 0.2, width: 0.2, height: 0.02 }],
    });
    const spotlight = container.querySelector<HTMLElement>('[data-spotlight="true"]');
    if (spotlight === null) throw new Error('spotlight was not drawn');
    fireEvent.click(spotlight);
    expect(onAnnotationClick).not.toHaveBeenCalled();
  });

  it('still draws the page when there are no annotations', () => {
    renderPage({ annotations: [], spotlight: null });
    expect(screen.queryByText(/渲染失败/)).toBeNull();
  });
});

describe('PdfPage links', () => {
  it('renders a hotspot for each resolvable link and follows it', async () => {
    const onLinkClick = vi.fn();
    const doc = {
      numPages: 10,
      getDestination: async (name: string) =>
        name === 'chapter-2' ? [{ num: 2, gen: 0 }, { name: 'XYZ' }] : null,
      getPageIndex: async (ref: { num: number }) => ref.num,
      getPage: async () => ({
        getViewport: ({ scale }: { scale: number }) => ({
          width: 600 * scale,
          height: 800 * scale,
          transform: [scale, 0, 0, -scale, 0, 800 * scale],
        }),
        getAnnotations: async () => [
          {
            id: 'web',
            subtype: 'Link',
            rect: [60, 80, 120, 120],
            url: 'https://example.com/a',
          },
          {
            id: 'jump',
            subtype: 'Link',
            rect: [60, 200, 120, 240],
            dest: 'chapter-2',
          },
        ],
      }),
    } as unknown as PDFDocumentProxy;

    render(
      <PdfPage
        doc={doc}
        pageNumber={1}
        scale={1}
        active
        placeholder={{ width: 600, height: 800 }}
        onLinkClick={onLinkClick}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'https://example.com/a' }));
    expect(onLinkClick).toHaveBeenLastCalledWith({ kind: 'url', url: 'https://example.com/a' });

    fireEvent.click(screen.getByRole('button', { name: '第 3 页' }));
    expect(onLinkClick).toHaveBeenLastCalledWith({ kind: 'page', page: 3 });
  });
});
