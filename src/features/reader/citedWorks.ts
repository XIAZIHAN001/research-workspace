import { CITED_WORK_ROLE_LABEL, normalizeArxivId, normalizeDoi } from '../../domain/papers';
import type { CitedWorkItem, CitedWorkRole } from '../../domain/papers';
import type { DocumentPageText } from '../../services/ai/context';

/**
 * 本地、零 Token 的核心引用识别。
 *
 * 一切都发生在已提取的论文文本上：先找到文末的参考文献区域，把每条文献解析出
 * 编号、标题、年份与外部标识符；再回到正文扫描每条文献被引用的位置——出现次数、
 * 出现页码，以及最多三段引用语境原句。按「引用次数 + 是否出现在正文后半段」加权
 * 排序，返回最可能是核心文献的候选列表。
 *
 * 这个模块不发起任何网络请求，也不消耗 Token：在读者按下「识别核心引用」之前，
 * 连 OpenAlex 都不会被问到。所有外部动作都在 useCitedWorks 里，由显式点击触发。
 */

/** 一条解析出来的参考文献条目。 */
export interface ReferenceEntry {
  /** 正文引用键，如 "[12]"；作者年份型用 "Malkov2014" 这样的短键。 */
  refKey: string;
  /** 规范化后的标题：去尾点、折叠空白。 */
  title: string;
  /** 条目原文中识别到的年份。 */
  year?: number;
  doi?: string;
  arxivId?: string;
  /** 条目原文（截断版），供批量总结时核对。 */
  raw: string;
}

/** 一条候选核心引用：文献本身 + 它在正文中的引用语境。 */
export interface CitedWorkCandidate {
  ref: ReferenceEntry;
  /** 正文中的出现次数（合并引用按展开后的条数计）。 */
  mentionCount: number;
  /** 引用发生的页码，升序去重。 */
  citedPages: number[];
  /** 最多三段引用语境原句；总计不超过 600 字。 */
  contexts: string[];
  /** 排序得分：次数为主，正文后半段（方法/实验区）加权。 */
  score: number;
}

/** References 区域的起始定位：页码（1-based）与该页内的字符偏移。 */
interface ReferencesRegion {
  page: number;
  offset: number;
}

/** 参考文献标题行：References / REFERENCES / 参考文献 / Reference。 */
const REFERENCES_HEADING = /^\s*(references|reference|参考文献)\s*$/im;

/**
 * 宽松版标题匹配：标题词开头的行即视为文献区起点。
 *
 * 真实 PDF 的文字层经常把标题和第一条文献挤在同一行（`References [1] J. Wang…`），
 * 或标题前带页码。旧规则要求整行只有标题，碰到这种行就整份文档识别不出候选；
 * 两级回退先用精确规则（无误报），失败再退到这里。
 */
const REFERENCES_HEADING_LOOSE = /^\s*(?:\d{1,3}\s*)?(references|reference|参考文献)\b[\s:：.]*/i;

/** 返回 Top N 候选，默认 10。 */
export const CITED_WORK_CANDIDATES = 10;
/** 每条文献摘取的语境段数上限。 */
export const MAX_CONTEXTS_PER_WORK = 3;
/** 每条文献语境总字数上限。 */
export const MAX_CONTEXT_CHARS = 600;

/**
 * 在全文中定位 References 区域。
 *
 * 从后往前找第一处独立成行的标题——文末才是参考文献；正文里的「见 References」
 * 或目录里的行不该命中。找不到返回 null：这份文档没有可解析的文献表。
 */
export function locateReferences(pages: readonly DocumentPageText[]): ReferencesRegion | null {
  // 两级回退先在全部页面上各找一遍：精确规则优先（正文里"References"开头的句子
  // 不会误命中），整个文档都没有精确行时才退到宽松规则。
  for (const heading of [REFERENCES_HEADING, REFERENCES_HEADING_LOOSE]) {
    for (const page of [...pages].sort((one, other) => other.page - one.page)) {
      const lines = page.text.split('\n');
      for (let index = lines.length - 1; index >= 0; index -= 1) {
        const line = lines[index] ?? '';
        if (heading.test(line)) {
          return { page: page.page, offset: page.text.indexOf(line) };
        }
      }
    }
  }
  return null;
}

/**
 * 把「正文页」与「参考文献页」分开，并拼出参考文献区域的连续文本。
 *
 * 一篇论文的文献表几乎总是从某一页的中段开始一直排到最后；正文引用扫描只需要
 * References 之前的部分。返回 null 表示没有文献表，整个识别流程就此止步。
 */
function splitBodyAndReferences(
  pages: readonly DocumentPageText[],
): { body: DocumentPageText[]; referenceText: string } | null {
  const ordered = [...pages]
    .filter((page) => page.text.trim() !== '')
    .sort((one, other) => one.page - other.page);
  const region = locateReferences(ordered);
  if (region === null) return null;
  const body: DocumentPageText[] = [];
  let referenceText = '';
  for (const page of ordered) {
    if (page.page < region.page) {
      body.push(page);
      continue;
    }
    if (page.page === region.page) {
      body.push({ page: page.page, text: page.text.slice(0, region.offset) });
      // 标题与第一条文献经常挤在同一行（`References [10] J. Wang…`）：
      // 去掉标题前缀，让第一块以编号开头，否则第一条文献会被丢掉。
      referenceText = page.text.slice(region.offset).replace(REFERENCES_HEADING_LOOSE, '');
      continue;
    }
    referenceText += `\n${page.text}`;
  }
  return { body, referenceText };
}

/** 折叠空白后的条目文本。 */
function clean(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** 从一条参考文献原文里提取年份（第一个 19xx/20xx）。 */
function extractYear(raw: string): number | undefined {
  const match = /((?:19|20)\d{2})/.exec(raw);
  const year = match === null ? null : Number(match[1]);
  return year !== null && year >= 1900 && year <= 2100 ? year : undefined;
}

const NUMERIC_START = /^\s*[(（[]?(\d{1,3})[\]）.)]\s+/;

/** 把一条参考文献原文解析成条目；解析不出键或标题的原文返回 null。 */
function parseOne(raw: string): ReferenceEntry | null {
  let refKey = '';
  let rest = raw;
  const numeric = NUMERIC_START.exec(raw);
  if (numeric !== null) {
    refKey = `[${numeric[1] ?? ''}]`;
    rest = raw.slice(numeric[0].length);
  } else {
    const year = extractYear(raw);
    if (year !== undefined) {
      const surname = /^[A-Z][A-Za-z'’.-]+/.exec(raw)?.[0] ?? '';
      if (surname !== '') refKey = `${surname}${String(year)}`;
    }
  }
  if (refKey === '') return null;
  const title = extractTitle(rest);
  if (title === '') return null;
  const entry: ReferenceEntry = { refKey, title, raw: clean(raw).slice(0, 400) };
  const year = extractYear(raw);
  if (year !== undefined) entry.year = year;
  // 捕获后先剥掉句尾标点：句子句号经常黏在标识符末尾（"…2762341."）。
  const doi = normalizeDoi(
    (/(?:doi[:\s]+|https?:\/\/doi\.org\/)(10\.\S+)/i.exec(raw)?.[1] ?? '').replace(/[.,;:]+$/, ''),
  );
  if (doi !== null) entry.doi = doi;
  const arxiv = normalizeArxivId(
    (/(?:arxiv[:\s]+|https?:\/\/arxiv\.org\/(?:abs|pdf)\/)(\S+)/i.exec(raw)?.[1] ?? '').replace(
      /[.,;:]+$/,
      '',
    ),
  );
  if (arxiv !== null) entry.arxivId = arxiv;
  return entry;
}

/**
 * 兜底切分：文字层偶尔丢掉全部换行，把整段文献表排成一行——按行分组拿不到几条。
 * 这时改用 `[n]` 编号边界直接在原文上切块。
 */
function splitByNumericMarkers(referenceText: string): string[] {
  const markers = [...referenceText.matchAll(/\[(\d{1,3})\]/g)];
  if (markers.length < 3) return [];
  const chunks: string[] = [];
  for (const [index, marker] of markers.entries()) {
    const start = marker.index ?? 0;
    const next = markers[index + 1];
    const end = next === undefined ? referenceText.length : (next.index ?? referenceText.length);
    chunks.push(referenceText.slice(start, end));
  }
  return chunks;
}

/**
 * 解析参考文献区域，支持两类常见格式：
 *
 * - 数字编号型：`[12] Malkov, Y. A., ...` 或 `12. Malkov, Y. A., ...`
 * - 作者年份型（尽力）：`Malkov, Y. A., and D. Yashunin (2018). Efficient and robust...`
 *
 * 解析是尽力而为的：解析不出标题的条目被跳过而不是造一个假标题；DOI 与 arXiv id
 * 复用领域层的规范化函数，解析不出来就留空。按行分组拿不到 3 条时，退化成按
 * `[n]` 编号边界切分（应对文字层丢换行的真实 PDF）。
 */
export function parseReferences(referenceText: string): ReferenceEntry[] {
  const lines = referenceText.split('\n');
  const entries: string[] = [];
  let current: string[] = [];
  const flush = (): void => {
    const raw = current.join(' ').trim();
    if (raw !== '') entries.push(raw);
    current = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    const startsNumeric = NUMERIC_START.test(line);
    // 作者年份型：以「姓, 名缩写」或「姓, 名缩写, ... (年)」开头的大写姓行。
    const startsAuthorYear =
      !startsNumeric &&
      /^[A-Z][A-Za-z'’.-]+,\s+[A-Z]\.|^[A-Z][A-Za-z'’.-]+,\s+[^,]+,\s+\(/.test(trimmed);
    if (startsNumeric || startsAuthorYear) flush();
    current.push(trimmed);
  }
  flush();

  const parsed = entries.map(parseOne).filter((entry): entry is ReferenceEntry => entry !== null);
  if (parsed.length >= 3) return parsed;

  const fallback = splitByNumericMarkers(referenceText)
    .map(parseOne)
    .filter((entry): entry is ReferenceEntry => entry !== null);
  return fallback.length > parsed.length ? fallback : parsed;
}

/**
 * 从条目正文里提取标题。
 *
 * 常见结构是「作者. 标题. 期刊, 年份.」——取第一个句号后的第一句，去掉末尾标点。
 * 作者年份型则是「作者 (2018). 标题...」。解析不出就退回整段前 120 字，让排序与
 * 展示仍然可用，只是标题粗糙一点。
 */
function extractTitle(rest: string): string {
  // IEEE 风格把篇名放进引号：`J. Wang, …, "Fast neighborhood graph search…," in Proc…`。
  // 引号里通常是最干净的标题，优先于句号切分——后者会把 "J. Wang" 之后的一切都当标题。
  const quoted = /"([^"]{8,200})"|“([^“”]{8,200})”/.exec(rest);
  const quotedTitle = quoted?.[1] ?? quoted?.[2];
  if (quotedTitle !== undefined) {
    return clean(quotedTitle.replace(/[.,;:\s]+$/, '')).slice(0, 200);
  }
  const afterYearDot = /^(?:[^.()]{2,80})?\(\s*(?:19|20)\d{2}\s*\)\s*\.\s*(.+)$/.exec(rest);
  if (afterYearDot?.[1] !== undefined) {
    return clean(afterYearDot[1].replace(/[.,;]+$/, '')).slice(0, 200);
  }
  const firstDot = rest.indexOf('. ');
  if (firstDot > 0 && firstDot < 220) {
    return clean(rest.slice(firstDot + 2).replace(/[.,;]+$/, '')).slice(0, 200);
  }
  return clean(rest).slice(0, 120);
}

/** 展开正文引用标记里的编号列表：`[12, 15]`、`[10-13]`、`[3,7-9]`。 */
export function expandCitationGroup(body: string): number[] {
  const numbers: number[] = [];
  for (const group of body.split(',')) {
    const range = /^\s*(\d{1,3})\s*[-–]\s*(\d{1,3})\s*$/.exec(group);
    if (range !== null) {
      const start = Number(range[1]);
      const end = Number(range[2]);
      if (start >= 1 && end >= start && end - start <= 30) {
        for (let n = start; n <= end; n += 1) numbers.push(n);
        continue;
      }
    }
    const single = /^\s*(\d{1,3})\s*$/.exec(group);
    if (single !== null && Number(single[1]) >= 1) numbers.push(Number(single[1]));
  }
  return numbers;
}

/** 正文里的一处引用命中。 */
interface Mention {
  refKey: string;
  page: number;
  index: number;
}

/**
 * 在正文里扫描每条文献的引用位置。
 *
 * 数字型直接匹配 `[12]` / `[12, 15]` / `[10-13]`；作者年份型匹配「Surname (2018)」
 * 或「Surname et al. (2018)」。上标式的裸数字（无方括号）不匹配——误报太多。
 */
export function scanCitations(
  body: readonly DocumentPageText[],
  refs: readonly ReferenceEntry[],
): Map<string, Mention[]> {
  const mentions = new Map<string, Mention[]>();
  const add = (refKey: string, mention: Mention): void => {
    const list = mentions.get(refKey) ?? [];
    list.push(mention);
    mentions.set(refKey, list);
  };

  const numericRefs = new Map(
    refs
      .filter((ref) => /^\[\d+\]$/.test(ref.refKey))
      .map((ref) => [Number(ref.refKey.slice(1, -1)), ref.refKey]),
  );
  const authorYearRefs = refs.filter((ref) => /^\[\d+\]$/.test(ref.refKey) === false);

  for (const page of body) {
    const text = page.text;
    for (const match of text.matchAll(/\[([\d,\s\u2013-]+)\]/g)) {
      const group = match[1] ?? '';
      for (const n of expandCitationGroup(group)) {
        const refKey = numericRefs.get(n);
        if (refKey !== undefined && match.index !== undefined) {
          add(refKey, { refKey, page: page.page, index: match.index });
        }
      }
    }
    for (const ref of authorYearRefs) {
      const surname = /^([A-Z][A-Za-z'’.-]+)/.exec(ref.refKey)?.[1];
      if (surname === undefined || ref.year === undefined) continue;
      const pattern = new RegExp(
        `${surname}(?:\\s+et\\s+al\\.?)?\\s*[,;]?\\s*\\(\\s*${String(ref.year)}\\s*\\)`,
        'g',
      );
      for (const match of text.matchAll(pattern)) {
        if (match.index !== undefined) {
          add(ref.refKey, { refKey: ref.refKey, page: page.page, index: match.index });
        }
      }
    }
  }
  return mentions;
}

/** 从命中位置截一段语境：前后各约 200 字，右侧优先收在句末边界上。 */
function contextAround(text: string, index: number, matchLength: number): string {
  const radius = 200;
  let start = Math.max(0, index - radius);
  let end = Math.min(text.length, index + matchLength + radius);
  const leftDot = text.lastIndexOf('.', index - 1);
  if (leftDot > start && leftDot < index) start = leftDot + 1;
  const rightDot = /[.。!?！？]/.exec(text.slice(index + matchLength, end));
  if (rightDot?.index !== undefined) {
    end = index + matchLength + rightDot.index + 1;
  }
  return clean(text.slice(start, end));
}

/**
 * 汇总每条文献的引用数据并加权排序。
 *
 * 得分 = 出现次数 + 后半段加权：在正文后半段（通常是方法与实验区）出现的引用更
 * 可能是核心文献，而 Related Work 一节的集中引用是背景性的。同分时按首次出现的
 * 页码早者优先（早期引用往往奠定框架）。
 */
export function rankCitedWorks(
  body: readonly DocumentPageText[],
  refs: readonly ReferenceEntry[],
  mentions: ReadonlyMap<string, Mention[]>,
): CitedWorkCandidate[] {
  const lastBodyPage = body.at(-1)?.page ?? 1;
  const midBodyPage = Math.max(1, Math.floor(lastBodyPage / 2));

  const candidates: CitedWorkCandidate[] = [];
  for (const ref of refs) {
    const hits = mentions.get(ref.refKey) ?? [];
    if (hits.length === 0) continue;
    const pages = [...new Set(hits.map((hit) => hit.page))].sort((one, other) => one - other);
    const laterPages = pages.filter((page) => page > midBodyPage).length;
    const contexts: string[] = [];
    let contextChars = 0;
    for (const hit of hits.slice(0, MAX_CONTEXTS_PER_WORK)) {
      const pageText = body.find((page) => page.page === hit.page)?.text ?? '';
      if (pageText === '') continue;
      const context = contextAround(pageText, hit.index, ref.refKey.length);
      if (context === '' || contextChars + context.length > MAX_CONTEXT_CHARS) continue;
      contexts.push(context);
      contextChars += context.length;
    }
    candidates.push({
      ref,
      mentionCount: hits.length,
      citedPages: pages,
      contexts,
      score: hits.length + laterPages * 0.5,
    });
  }

  return candidates
    .sort(
      (one, other) =>
        other.score - one.score ||
        (one.citedPages[0] ?? 999) - (other.citedPages[0] ?? 999) ||
        one.ref.refKey.localeCompare(other.ref.refKey),
    )
    .slice(0, CITED_WORK_CANDIDATES);
}

/**
 * 一站式入口：从已提取的全文里识别核心引用候选。
 *
 * 没有参考文献表、或正文里一条都没引用到时返回空数组——调用方据此提示，
 * 而不是发起一个必然失败的总结请求。
 */
export function extractCitedWorkCandidates(
  pages: readonly DocumentPageText[],
): CitedWorkCandidate[] {
  const split = splitBodyAndReferences(pages);
  if (split === null) return [];
  const refs = parseReferences(split.referenceText);
  if (refs.length === 0) return [];
  const mentions = scanCitations(split.body, refs);
  return rankCitedWorks(split.body, refs, mentions);
}

/** 批量总结的任务提示：明确「不要总结全文」，只写与本文直接相关的部分。 */
export function citedWorksBriefPrompt(currentTitle: string, count: number): string {
  return [
    `下面是论文《${currentTitle}》的 ${String(count)} 条核心被引文献。`,
    '每条文献给出了它在本文中的引用语境（引用原句），部分文献附有外部摘要。',
    '请不要总结被引论文的全文。对每一条文献，严格按以下格式输出（顺序与输入一致）：',
    '',
    '[refKey] 角色定位',
    '相关机制：只写与当前论文直接衔接的核心机制，2–3 句。',
    '本文差异：当前论文相对它的改进、沿用或差异，1–2 句。',
    '',
    '角色定位必须是以下之一：前身方法 / 理论基础 / 主要基线 / 复用组件 / 相关工作。',
    '没有提供外部摘要的文献，严格只依据本文引用语境作答，禁止凭空补充细节；',
    '语境不足以判断的方面就直说，不要编造。',
    '不要输出引用编号块，也不要输出 JSON。',
  ].join('\n');
}

/** 批量请求里一条文献的材料块（作为 passage 文本）。 */
export function citedWorkPassage(candidate: CitedWorkCandidate, abstract: string | null): string {
  const lines = [
    `文献 ${candidate.ref.refKey}：${candidate.ref.title}`,
    candidate.ref.year === undefined ? '' : `年份：${String(candidate.ref.year)}`,
    `在本文中的引用语境：`,
    ...candidate.contexts.map((context) => `- ${context}`),
  ];
  if (abstract !== null && abstract.trim() !== '') {
    lines.push('外部摘要：', abstract.trim());
  }
  return lines.filter((line) => line !== '').join('\n');
}

/** 角色中文标签 → 领域枚举。 */
const ROLE_BY_LABEL: Record<string, CitedWorkRole> = {
  前身方法: 'predecessor',
  理论基础: 'foundation',
  主要基线: 'baseline',
  复用组件: 'component',
  相关工作: 'related',
};

/** 从模型的角色行里认出五种角色之一；认不出时按相关工作处理。 */
function resolveRole(text: string): CitedWorkRole {
  for (const [label, role] of Object.entries(ROLE_BY_LABEL)) {
    if (text.includes(label)) return role;
  }
  return 'related';
}

/**
 * 解析批量总结的回答。
 *
 * 期待的结构是每条文献一小节：`[refKey] 角色` 行 + 「相关机制：」行 + 「本文差异：」行。
 * 模型偶尔会漏掉一行或换一种编号写法——能救的字段救回来，救不回来的条目跳过；
 * 一条都解析不出返回 null，调用方报错而不是保存半份精要。
 *
 * `withAbstract` 是成功拉取到外部摘要的 refKey 集合：决定每条目的 `sourceBasis`。
 */
export function parseCitedWorksAnswer(
  answer: string,
  candidates: readonly CitedWorkCandidate[],
  withAbstract: ReadonlySet<string> = new Set<string>(),
): CitedWorkItem[] | null {
  const byKey = new Map(candidates.map((candidate) => [candidate.ref.refKey, candidate]));
  const items: CitedWorkItem[] = [];
  let current: { refKey: string; role?: string; mechanism?: string; difference?: string } | null =
    null;

  const flush = (): void => {
    if (current === null) return;
    const candidate = byKey.get(current.refKey);
    if (
      candidate !== undefined &&
      current.mechanism !== undefined &&
      current.difference !== undefined &&
      current.mechanism.trim() !== '' &&
      current.difference.trim() !== ''
    ) {
      items.push({
        refKey: candidate.ref.refKey,
        title: candidate.ref.title,
        ...(candidate.ref.year === undefined ? {} : { year: candidate.ref.year }),
        ...(candidate.ref.doi === undefined ? {} : { doi: candidate.ref.doi }),
        ...(candidate.ref.arxivId === undefined ? {} : { arxivId: candidate.ref.arxivId }),
        citedPages: candidate.citedPages,
        role: resolveRole(current.role ?? ''),
        relevantMechanism: current.mechanism.trim(),
        differenceFromCurrent: current.difference.trim(),
        sourceBasis: withAbstract.has(candidate.ref.refKey)
          ? 'abstract-and-context'
          : 'context-only',
      });
    }
    current = null;
  };

  for (const rawLine of answer.split('\n')) {
    const line = rawLine.trim();
    const head = /^\[(\S+?)\]\s*(.*)$/.exec(line);
    if (head !== null) {
      flush();
      const bare = head[1] ?? '';
      current = {
        refKey: byKey.has(`[${bare}]`) ? `[${bare}]` : bare,
        role: head[2]?.trim() || undefined,
      };
      continue;
    }
    if (current === null) continue;
    if (/^相关机制[:：]/.test(line)) {
      current.mechanism = line.replace(/^相关机制[:：]\s*/, '');
      continue;
    }
    if (/^本文差异[:：]/.test(line)) {
      current.difference = line.replace(/^本文差异[:：]\s*/, '');
    }
  }
  flush();

  return items.length === 0 ? null : items;
}

/**
 * 把已保存的精要压成问答上下文里的一段紧凑文本。
 *
 * 读者之后追问「本文和 [12] 的区别是什么」时，模型凭这段就能作答——每条文献
 * 一小块：编号、角色、标题（年份）、机制与差异。没有外部摘要依据的条目带上
 * 「仅依语境」的标记，让模型知道这些结论只来自引用语境。
 */
export function citedWorksContextText(items: readonly CitedWorkItem[]): string {
  return items
    .map((item) => {
      const year = item.year === undefined ? '' : ` (${String(item.year)})`;
      const basis = item.sourceBasis === 'context-only' ? '｜仅依语境' : '';
      return [
        `${item.refKey} ${CITED_WORK_ROLE_LABEL[item.role]}｜${item.title}${year}${basis}`,
        `机制：${item.relevantMechanism}`,
        `差异：${item.differenceFromCurrent}`,
      ].join('\n');
    })
    .join('\n');
}
