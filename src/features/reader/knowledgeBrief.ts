import type { DocumentPageText } from '../../services/ai/context';

/**
 * Planning the Knowledge Brief generation run.
 *
 * A short paper is one request. A long one cannot be: its text does not fit a single context
 * budget, so the pages are planned into consecutive blocks of roughly a chapter's worth each,
 * summarised block by block, and merged into one background document. These helpers are pure so
 * the planning is testable without a document or a model.
 */

/** Pages per extraction block, when a document has to be chunked at all. */
export const BRIEF_BLOCK_PAGES = 20;

/** Total characters above which a document is chunked even when its page count is small. */
export const BRIEF_CHUNK_CHARS = 240_000;

/** A document at or below these limits is summarised in a single request. */
export const BRIEF_SINGLE_REQUEST_PAGES = 24;

export interface BriefChunk {
  /** First and last 1-based page of the block, for prompts and the progress counter. */
  startPage: number;
  endPage: number;
  pages: readonly DocumentPageText[];
}

export function planBriefChunks(
  pages: readonly DocumentPageText[],
  options: { blockPages?: number; singlePages?: number; chunkChars?: number } = {},
): BriefChunk[] {
  const blockPages = options.blockPages ?? BRIEF_BLOCK_PAGES;
  const singlePages = options.singlePages ?? BRIEF_SINGLE_REQUEST_PAGES;
  const chunkChars = options.chunkChars ?? BRIEF_CHUNK_CHARS;
  const usable = pages.filter((page) => page.text.trim() !== '');
  if (usable.length === 0) return [];
  const totalChars = usable.reduce((sum, page) => sum + page.text.length, 0);
  if (usable.length <= singlePages && totalChars <= chunkChars) {
    return [{ startPage: usable[0]?.page ?? 1, endPage: usable.at(-1)?.page ?? 1, pages: usable }];
  }
  const chunks: BriefChunk[] = [];
  for (let index = 0; index < usable.length; index += blockPages) {
    const block = usable.slice(index, index + blockPages);
    chunks.push({
      startPage: block[0]?.page ?? 1,
      endPage: block.at(-1)?.page ?? 1,
      pages: block,
    });
  }
  return chunks;
}

/** The question one block-summaries request carries. */
export function briefChunkPrompt(chunk: BriefChunk): string {
  return (
    `请概括这份论文第 ${String(chunk.startPage)}–${String(chunk.endPage)} 页的内容要点：` +
    '这一段讨论的问题、使用的方法或论证、出现的关键术语与符号。' +
    '直接输出要点条目，不要寒暄，不要评价。'
  );
}

/** The question the final merge request carries. */
export function briefMergePrompt(): string {
  return (
    '下面是这篇论文各页段的要点摘录。请把它们合并成一份「全文知识背景」，1500–2500 字，' +
    '依次包含：1）全文主旨与核心问题；2）章节脉络地图（每章标注页码范围，如「3 方法 (pp.12-24)」）；' +
    '3）关键术语与符号表；4）核心方法与主要结论。只依据提供的要点，不要编造章节或页码。' +
    '直接输出背景内容本身。'
  );
}

interface OutlineNodeLike {
  title: string;
  page: number | null;
  children: readonly OutlineNodeLike[];
}

/**
 * A compact chapter map from the PDF outline, embedded in the brief.
 *
 * Only entries with a resolvable page are listed — a destination that went nowhere would teach
 * the model a page number that does not exist. Depth is capped so a deeply nested outline stays
 * a map rather than a table of contents.
 */
export function briefOutlineMap(items: readonly OutlineNodeLike[]): string | undefined {
  const lines: string[] = [];
  const walk = (nodes: readonly OutlineNodeLike[], depth: number): void => {
    if (depth > 2) return;
    for (const node of nodes) {
      if (node.page !== null) {
        lines.push(`${'  '.repeat(depth)}${node.title} (p.${String(node.page)})`);
      }
      walk(node.children, depth + 1);
    }
  };
  walk(items, 0);
  if (lines.length === 0) return undefined;
  return lines.slice(0, 80).join('\n');
}
