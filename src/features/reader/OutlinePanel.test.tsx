import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PaperCitedWorksBrief, PaperSummary } from '../../domain/papers';
import { createAnnotation } from '../../domain/annotation';
import { createBookmark } from '../../domain/bookmark';
import type { CitedWorkCandidate } from './citedWorks';
import { OutlinePanel } from './OutlinePanel';
import type { OutlineEntry, PdfOutlineState } from './usePdfOutline';

const outline: PdfOutlineState = {
  status: 'ready',
  items: [
    {
      id: '0',
      title: '第一章 引言',
      page: 1,
      children: [
        { id: '0.0', title: '1.1 研究背景', page: 2, children: [] },
        { id: '0.1', title: '1.2 方法', page: 3, children: [] },
      ],
    },
  ],
};

function renderPanel(
  state: PdfOutlineState,
  currentPage: number,
  onJump = vi.fn(),
): ReturnType<typeof render> {
  return render(
    <OutlinePanel outline={state} currentPage={currentPage} onJump={onJump} onClose={vi.fn()} />,
  );
}

describe('OutlinePanel', () => {
  it('lists notes from an older file version without a jump, and offers to delete them', () => {
    const onDeleteNote = vi.fn();
    const stale = createAnnotation(
      {
        paperId: 'paper-1',
        pdfSha256: 'a'.repeat(64),
        page: 2,
        quote: '旧文件里的话',
        prefix: '',
        suffix: '',
        rects: [{ x: 0.1, y: 0.2, width: 0.4, height: 0.02 }],
        kind: 'note',
        note: '旧文件里的笔记',
      },
      () => 'a-old',
      1200,
    );
    if (stale === null) throw new Error('fixture annotation was refused');
    render(
      <OutlinePanel
        outline={outline}
        currentPage={2}
        onJump={vi.fn()}
        onClose={vi.fn()}
        elsewhereNotes={[stale]}
        onDeleteNote={onDeleteNote}
      />,
    );
    expect(screen.getByText('另一份 PDF 上的笔记（1）')).toBeTruthy();
    expect(screen.getByText('旧文件里的笔记')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '删除第 2 页的笔记' }));
    expect(onDeleteNote).toHaveBeenCalledWith(stale);
    // 旧文件的行不再是跳转按钮：锚点对不上新文件，跳转只会制造误导。
    expect(screen.queryByRole('button', { name: /旧文件里的笔记/ })).toBeNull();
  });

  it('stays quiet when the PDF has no outline', () => {
    renderPanel({ status: 'ready', items: [] }, 1);
    expect(screen.queryByText(/没有目录/)).toBeNull();
  });

  it('shows a loading message while the outline is read', () => {
    renderPanel({ status: 'loading', items: [] }, 1);
    expect(screen.getByText('正在读取目录…')).toBeTruthy();
  });

  it('marks the chapter containing the current page and jumps from an entry', () => {
    const onJump = vi.fn();
    renderPanel(outline, 3, onJump);
    const current = screen.getByRole('button', { name: /1\.2 方法/ });
    expect(current.getAttribute('aria-current')).toBe('location');
    fireEvent.click(current);
    expect(onJump).toHaveBeenCalledWith(3);
  });

  it('collapses a chapter and hides its children', () => {
    renderPanel(outline, 3);
    fireEvent.click(screen.getByRole('button', { name: '收起「第一章 引言」' }));
    expect(screen.queryByRole('button', { name: /1\.2 方法/ })).toBeNull();
    // The collapsed chapter still carries the current-page mark.
    expect(screen.getByRole('button', { name: /^第一章 引言/ }).getAttribute('aria-current')).toBe(
      'location',
    );
  });

  it('shows entries with no resolvable destination but does not jump from them', () => {
    const items: OutlineEntry[] = [{ id: '0', title: '外部链接', page: null, children: [] }];
    renderPanel({ status: 'ready', items }, 1);
    const row = screen.getByRole('button', { name: /外部链接/ });
    expect(row).toHaveProperty('disabled', true);
  });

  it('lists bookmarks and notes under the chapter that contains them', () => {
    const onJump = vi.fn();
    const onAddBookmark = vi.fn();
    const bookmark = createBookmark(
      { paperId: 'paper-1', page: 3, label: '方法在这里' },
      () => 'b1',
      1000,
    );
    const note = createAnnotation(
      {
        paperId: 'paper-1',
        pdfSha256: 'a'.repeat(64),
        page: 2,
        quote: 'The proof reduces the protocol to a polynomial commitment.',
        prefix: '',
        suffix: '',
        rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.02 }],
        kind: 'question',
        note: '这一步为什么成立？',
      },
      () => 'n1',
      2000,
    );
    if (bookmark === null || note === null) throw new Error('fixtures must be valid');

    render(
      <OutlinePanel
        outline={outline}
        currentPage={3}
        onJump={onJump}
        onClose={vi.fn()}
        bookmarks={[bookmark]}
        annotations={[note]}
        onAddBookmark={onAddBookmark}
        onRenameBookmark={vi.fn()}
        onDeleteBookmark={vi.fn()}
        onJumpToNote={vi.fn()}
        onEditNote={vi.fn()}
        onDeleteNote={vi.fn()}
      />,
    );

    // The row's own title is unique; its aria-label is empty because the row reads as text.
    const bookmarkRow = screen.getByTitle('方法在这里');
    expect(bookmarkRow.closest('.outline-mark')?.getAttribute('data-kind')).toBe('bookmark');
    fireEvent.click(bookmarkRow);
    expect(onJump).toHaveBeenCalledWith(3);

    const noteRow = screen.getByTitle('这一步为什么成立？');
    expect(noteRow.closest('.outline-mark')?.getAttribute('data-kind')).toBe('note');
    expect(screen.getByText('疑问')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '为第 3 页添加书签' }));
    expect(onAddBookmark).toHaveBeenCalledWith('');
  });

  describe('摘要卡 section', () => {
    const summary: PaperSummary = {
      text: '问题：……方法：……结论：……',
      provider: 'mock',
      providerLabel: '本地模拟',
      model: 'mock-1',
      online: false,
      createdAt: 1700000000000,
    };

    it('opens the confirm step with reachable 开始生成/取消 buttons', () => {
      const onGenerateSummary = vi.fn();
      render(
        <OutlinePanel
          outline={outline}
          currentPage={1}
          onJump={vi.fn()}
          onClose={vi.fn()}
          summaryScope={{ pagesSent: 13, pagesTotal: 13, truncated: false }}
          onGenerateSummary={onGenerateSummary}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: '生成' }));
      // These buttons sit outside any directory row: they must NOT ride the hover-only
      // mark-action styling (the regression that hid them and bricked the feature).
      expect(screen.getByRole('button', { name: '开始生成' })).toBeVisible();
      expect(screen.getByRole('button', { name: '取消' })).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: '开始生成' }));
      expect(onGenerateSummary).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', { name: '生成' })).toBeInTheDocument();
    });

    it('keeps 重新生成/移除 reachable once a card exists', () => {
      render(
        <OutlinePanel
          outline={outline}
          currentPage={1}
          onJump={vi.fn()}
          onClose={vi.fn()}
          summary={summary}
          onClearSummary={vi.fn()}
        />,
      );
      expect(screen.getByRole('button', { name: /重新生成/ })).toBeVisible();
      expect(screen.getByRole('button', { name: '移除' })).toBeVisible();
    });
  });

  describe('核心引用 section', () => {
    const candidate = (n: number): CitedWorkCandidate => ({
      ref: {
        refKey: `[${String(n)}]`,
        title: `被引论文 ${String(n)} 的标题`,
        year: 2018,
        raw: `[${String(n)}] Someone (2018). 被引论文 ${String(n)} 的标题.`,
      },
      mentionCount: n,
      citedPages: [1, Math.min(n, 12)],
      contexts: [`第 ${String(n)} 条文献在正文里的引用语境。`],
      score: n,
    });

    const tenCandidates = (): CitedWorkCandidate[] =>
      Array.from({ length: 10 }, (_unused, index) => candidate(index + 1));

    const brief = (): PaperCitedWorksBrief => ({
      items: [
        {
          refKey: '[12]',
          title: 'Navigable small-world graphs',
          year: 2018,
          citedPages: [1, 2, 7],
          role: 'predecessor',
          relevantMechanism: '分层图上的贪心搜索。',
          differenceFromCurrent: '本文把构图并行化。',
          sourceBasis: 'abstract-and-context',
        },
        {
          refKey: '[3]',
          title: 'A survey without an abstract',
          citedPages: [3],
          role: 'related',
          relevantMechanism: '综述了主要分支。',
          differenceFromCurrent: '本文针对图分支。',
          sourceBasis: 'context-only',
        },
      ],
      provider: 'mock',
      providerLabel: '本地模拟',
      model: 'mock-1',
      online: false,
      createdAt: 1700000000000,
    });

    it('offers the local identification from a single compact row', () => {
      const onIdentify = vi.fn();
      render(
        <OutlinePanel
          outline={outline}
          currentPage={1}
          onJump={vi.fn()}
          onClose={vi.fn()}
          onIdentifyCitedWorks={onIdentify}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: '识别核心引用' }));
      expect(onIdentify).toHaveBeenCalledTimes(1);
    });

    it('checks the first six candidates by default and sends the picked keys', () => {
      const onGenerate = vi.fn();
      const onCancel = vi.fn();
      render(
        <OutlinePanel
          outline={outline}
          currentPage={1}
          onJump={vi.fn()}
          onClose={vi.fn()}
          citedWorksCandidates={tenCandidates()}
          onIdentifyCitedWorks={vi.fn()}
          onGenerateCitedWorks={onGenerate}
          onCancelCitedWorks={onCancel}
        />,
      );
      const boxes = screen.getAllByRole('checkbox');
      expect(boxes).toHaveLength(10);
      expect(boxes.filter((box) => (box as HTMLInputElement).checked)).toHaveLength(6);
      expect(screen.getByText(/引用 3 次 · p\.1, 3/)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: '生成精要（已选 6 篇）' }));
      expect(onGenerate).toHaveBeenCalledTimes(1);
      expect(onGenerate.mock.calls[0]?.[0]).toHaveLength(6);
      fireEvent.click(screen.getByRole('button', { name: '取消' }));
      expect(onCancel).toHaveBeenCalledTimes(1);
    });

    it('lets the reader tick a candidate beyond the default six', () => {
      const onGenerate = vi.fn();
      render(
        <OutlinePanel
          outline={outline}
          currentPage={1}
          onJump={vi.fn()}
          onClose={vi.fn()}
          citedWorksCandidates={tenCandidates()}
          onIdentifyCitedWorks={vi.fn()}
          onGenerateCitedWorks={onGenerate}
        />,
      );
      const seventh = screen.getAllByRole('checkbox')[6];
      expect(seventh).toBeDefined();
      expect((seventh as HTMLInputElement).checked).toBe(false);
      fireEvent.click(seventh as HTMLInputElement);
      fireEvent.click(screen.getByRole('button', { name: '生成精要（已选 7 篇）' }));
      expect(onGenerate.mock.calls[0]?.[0]).toContain('[7]');
    });

    it('shows the generated brief with role badges, page jumps and the related-paper action', () => {
      const onJump = vi.fn();
      const onAddCitedWork = vi.fn();
      const onClear = vi.fn();
      render(
        <OutlinePanel
          outline={outline}
          currentPage={1}
          onJump={onJump}
          onClose={vi.fn()}
          citedWorks={brief()}
          onIdentifyCitedWorks={vi.fn()}
          onClearCitedWorks={onClear}
          onAddCitedWork={onAddCitedWork}
        />,
      );
      expect(screen.getByText('前身方法')).toBeTruthy();
      expect(screen.getByText('相关工作')).toBeTruthy();
      expect(screen.getByText(/Navigable small-world graphs/)).toBeTruthy();
      expect(screen.getAllByText('仅依本文语境')).toHaveLength(1);
      // 页码标签回到正文引用处。
      fireEvent.click(screen.getByRole('button', { name: 'p.7' }));
      expect(onJump).toHaveBeenCalledWith(7);
      fireEvent.click(screen.getAllByRole('button', { name: /加入关联论文/ })[0] as HTMLElement);
      expect(onAddCitedWork).toHaveBeenCalledWith(expect.objectContaining({ refKey: '[12]' }));
      fireEvent.click(screen.getByRole('button', { name: '清除' }));
      expect(onClear).toHaveBeenCalledTimes(1);
    });

    it('flags a brief generated from another PDF file', () => {
      render(
        <OutlinePanel
          outline={outline}
          currentPage={1}
          onJump={vi.fn()}
          onClose={vi.fn()}
          citedWorks={brief()}
          citedWorksStale
          onIdentifyCitedWorks={vi.fn()}
        />,
      );
      expect(screen.getByText(/PDF 已更换，建议重新生成/)).toBeTruthy();
    });
  });
});
