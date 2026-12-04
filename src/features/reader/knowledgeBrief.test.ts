import { describe, expect, it } from 'vitest';
import type { DocumentPageText } from '../../services/ai/context';
import {
  briefChunkPrompt,
  briefMergePrompt,
  briefOutlineMap,
  planBriefChunks,
  BRIEF_BLOCK_PAGES,
  BRIEF_SINGLE_REQUEST_PAGES,
} from './knowledgeBrief';

function pages(count: number, chars = 800): DocumentPageText[] {
  return Array.from({ length: count }, (_unused, index) => ({
    page: index + 1,
    text: `page ${String(index + 1)} ${'x'.repeat(chars)}`,
  }));
}

describe('planBriefChunks', () => {
  it('plans one request for a short paper', () => {
    const chunks = planBriefChunks(pages(10));
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.startPage).toBe(1);
    expect(chunks[0]?.endPage).toBe(10);
    expect(chunks[0]?.pages).toHaveLength(10);
  });

  it('chunks a 300-page book into blocks of roughly a chapter each', () => {
    const chunks = planBriefChunks(pages(300));
    expect(chunks.length).toBe(Math.ceil(300 / BRIEF_BLOCK_PAGES));
    expect(chunks[0]?.startPage).toBe(1);
    expect(chunks[0]?.endPage).toBe(BRIEF_BLOCK_PAGES);
    expect(chunks.at(-1)?.endPage).toBe(300);
    // Every page is planned exactly once, in order.
    const planned = chunks.flatMap((chunk) => chunk.pages.map((page) => page.page));
    expect(planned).toEqual(Array.from({ length: 300 }, (_unused, index) => index + 1));
  });

  it('also chunks a short-but-huge document that exceeds the character budget', () => {
    const chunks = planBriefChunks(pages(BRIEF_SINGLE_REQUEST_PAGES, 20_000));
    expect(chunks.length).toBeGreaterThan(1);
  });

  it('ignores blank pages', () => {
    const mixed = [
      ...pages(3),
      { page: 4, text: '   ' },
      ...pages(2).map((page) => ({ ...page, page: page.page + 4 })),
    ];
    const chunks = planBriefChunks(mixed);
    expect(chunks).toHaveLength(1);
    const first = chunks[0];
    expect(first).toBeDefined();
    expect(first?.pages).toHaveLength(5);
    expect(first?.pages.map((page) => page.page)).toEqual([1, 2, 3, 5, 6]);
  });

  it('returns nothing for a document with no extractable text', () => {
    expect(planBriefChunks([{ page: 1, text: '  ' }])).toEqual([]);
    expect(planBriefChunks([])).toEqual([]);
  });
});

describe('prompts', () => {
  it('names the block’s page range in the chunk prompt', () => {
    const chunks = planBriefChunks(pages(60));
    const chunk = chunks[1] ?? chunks[0];
    if (chunk === undefined) throw new Error('no chunk planned');
    const prompt = briefChunkPrompt(chunk);
    expect(prompt).toContain(`第 ${String(chunk.startPage)}–`);
  });

  it('asks the merge step for a structured background with page ranges', () => {
    const prompt = briefMergePrompt();
    expect(prompt).toContain('全文知识背景');
    expect(prompt).toContain('章节脉络');
    expect(prompt).toContain('术语');
  });
});

describe('briefOutlineMap', () => {
  it('lists entries with resolvable pages, nested by depth', () => {
    const map = briefOutlineMap([
      {
        title: '1 引言',
        page: 1,
        children: [{ title: '1.1 背景', page: 2, children: [] }],
      },
      { title: '2 方法', page: 5, children: [] },
      { title: '附录', page: null, children: [] },
    ]);
    expect(map).toBe('1 引言 (p.1)\n  1.1 背景 (p.2)\n2 方法 (p.5)');
  });

  it('returns nothing when no destination resolved', () => {
    expect(briefOutlineMap([{ title: '外部链接', page: null, children: [] }])).toBeUndefined();
    expect(briefOutlineMap([])).toBeUndefined();
  });
});
