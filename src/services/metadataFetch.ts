import { normalizeArxivId, normalizeDoi } from '../domain/papers';

/**
 * Button-triggered metadata lookup: given a DOI or an arXiv id, ask the public registries what
 * they know and hand back title/authors/year for the reader to review in the edit dialog.
 *
 * This is the app's only network read, and it happens only when the reader asks: nothing here
 * runs on a timer, on import, or in the background. A DOI is preferred (the publisher's record
 * is the authoritative one); arXiv answers for preprints.
 */

export interface FetchedMetadata {
  title?: string;
  authors?: string[];
  year?: number;
  /**
   * 被引文献的轻量摘要（~150–250 词），拉取自注册表自带的字段。
   * 永远不是 PDF 正文——本服务从不下载被引论文的文件。
   */
  abstract?: string;
}

/** 摘要的硬上限：再长的字段被截断，而不是原样塞进提示。 */
export const MAX_ABSTRACT_CHARS = 1800;

/** 被引摘要拉取的单篇超时：比元数据查询短，失败宁可降级也不拖住整批。 */
const ABSTRACT_TIMEOUT = 6000;

/**
 * 去掉摘要里的标签与多余空白。
 *
 * Crossref 的 `abstract` 是 JATS XML（`<jats:p>…</jats:p>`），arXiv 的 `<summary>`
 * 是纯文本但可能带换行。统一剥掉所有标签、折叠空白。
 */
export function cleanAbstract(raw: string): string {
  return (
    raw
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      // 标签剥掉后留下的空格不该黏在标点前面：`HNSW ,` 这种读起来很难受。
      .replace(/\s+([,.;:!?。，；：！？])/g, '$1')
      .slice(0, MAX_ABSTRACT_CHARS)
  );
}

export type MetadataFetchOutcome =
  | { status: 'ok'; metadata: FetchedMetadata }
  /** Neither field names a registry record worth asking. */
  | { status: 'no-identifier' }
  /** The request could not be made or did not arrive: offline, blocked or timed out. */
  | { status: 'unreachable' }
  /** The registry is rate-limiting or temporarily unavailable; trying again is reasonable. */
  | { status: 'busy' }
  /** The registry answered that it does not know this identifier. */
  | { status: 'not-found' };

const TIMEOUT = 8000;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export async function fetchPaperMetadata(
  ids: { doi?: string | null; arxivId?: string | null },
  fetchImpl: FetchLike = fetch,
): Promise<MetadataFetchOutcome> {
  const doi = ids.doi == null ? null : normalizeDoi(ids.doi);
  if (doi !== null) return fromCrossref(doi, fetchImpl);
  const arxivId = ids.arxivId == null ? null : normalizeArxivId(ids.arxivId);
  if (arxivId !== null) return fromArxiv(arxivId, fetchImpl);
  return { status: 'no-identifier' };
}

async function request(
  url: string,
  fetchImpl: FetchLike,
  timeout: number = TIMEOUT,
): Promise<'offline' | 'not-found' | 'busy' | string> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeout);
  try {
    const response = await fetchImpl(url, { signal: controller.signal });
    if (response.status === 404) return 'not-found';
    // A rate limit or a maintenance window is not the same as being offline: waiting and
    // retrying is exactly what helps, while "check your connection" would be wrong advice.
    if (response.status === 429 || response.status >= 500) return 'busy';
    if (!response.ok) return 'offline';
    return await response.text();
  } catch {
    return 'offline';
  } finally {
    clearTimeout(timer);
  }
}

async function fromCrossref(doi: string, fetchImpl: FetchLike): Promise<MetadataFetchOutcome> {
  // Crossref addresses the DOI with its slash unencoded; the rest of the charset is already
  // constrained by normalizeDoi.
  const encoded = encodeURIComponent(doi).replace(/%2F/g, '/');
  const body = await request(`https://api.crossref.org/works/${encoded}`, fetchImpl);
  if (body === 'offline') return { status: 'unreachable' };
  if (body === 'busy') return { status: 'busy' };
  if (body === 'not-found') return { status: 'not-found' };
  try {
    const message = (JSON.parse(body) as { message?: Record<string, unknown> }).message;
    if (message === undefined) return { status: 'not-found' };
    const title = firstString(message.title);
    const abstractField = firstString(message.abstract);
    const abstract = abstractField === null ? undefined : cleanAbstract(abstractField);
    const authors = Array.isArray(message.author)
      ? message.author
          .map((author) => {
            if (typeof author !== 'object' || author === null) return '';
            const record = author as Record<string, unknown>;
            const given = firstString(record.given);
            const family = firstString(record.family);
            return [given, family]
              .filter((part) => part !== null)
              .join(' ')
              .trim();
          })
          .filter((name) => name !== '')
      : undefined;
    const year = issuedYear(message.issued);
    if (title === null && authors === undefined && year === undefined) {
      return { status: 'not-found' };
    }
    return {
      status: 'ok',
      metadata: {
        ...(title === null ? {} : { title }),
        ...(authors === undefined ? {} : { authors }),
        ...(year === undefined ? {} : { year }),
        ...(abstract === undefined ? {} : { abstract }),
      },
    };
  } catch {
    return { status: 'not-found' };
  }
}

async function fromArxiv(arxivId: string, fetchImpl: FetchLike): Promise<MetadataFetchOutcome> {
  const body = await request(
    `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(arxivId)}`,
    fetchImpl,
  );
  if (body === 'offline') return { status: 'unreachable' };
  if (body === 'busy') return { status: 'busy' };
  if (body === 'not-found') return { status: 'not-found' };
  try {
    const xml = new DOMParser().parseFromString(body, 'application/xml');
    const entry = xml.querySelector('entry');
    if (entry === null) return { status: 'not-found' };
    const rawTitle = entry.querySelector('title')?.textContent ?? '';
    const title = rawTitle.replace(/\s+/g, ' ').trim();
    // arXiv answers an error entry with the id echoed and no real title; that is a miss.
    if (title === '' || title.toLowerCase().includes('error')) return { status: 'not-found' };
    const authors = [...entry.querySelectorAll('author > name')]
      .map((node) => (node.textContent ?? '').trim())
      .filter((name) => name !== '');
    const published = entry.querySelector('published')?.textContent ?? '';
    const yearMatch = /(\d{4})/.exec(published);
    const year = yearMatch === null ? undefined : Number(yearMatch[1]);
    const abstractField = entry.querySelector('summary')?.textContent ?? '';
    const abstract = abstractField.trim() === '' ? undefined : cleanAbstract(abstractField);
    return {
      status: 'ok',
      metadata: {
        title,
        ...(authors.length === 0 ? {} : { authors }),
        ...(year === undefined ? {} : { year }),
        ...(abstract === undefined ? {} : { abstract }),
      },
    };
  } catch {
    return { status: 'not-found' };
  }
}

/**
 * 把 OpenAlex 的 `abstract_inverted_index` 还原成正常摘要。
 *
 * 它的编码是 `{ "word": [3, 17], ... }`——每个词出现的位置数组。还原就是把每个
 * (词, 位置) 对按位置排进数组，空位用空格补。纯函数，方便单测。
 */
export function restoreOpenAlexAbstract(
  inverted: Record<string, readonly number[]>,
): string | null {
  const slots = new Map<number, string>();
  let max = -1;
  for (const [word, positions] of Object.entries(inverted)) {
    if (!Array.isArray(positions)) continue;
    for (const position of positions) {
      if (!Number.isInteger(position) || position < 0 || position > 2000) continue;
      slots.set(position, word);
      if (position > max) max = position;
    }
  }
  if (max < 0) return null;
  const words: string[] = [];
  for (let index = 0; index <= max; index += 1) {
    words.push(slots.get(index) ?? '');
  }
  const text = cleanAbstract(words.join(' '));
  return text === '' ? null : text;
}

/** 两个标题的词重叠度（Jaccard）：防止 OpenAlex 按标题搜索时张冠李戴。 */
function titleOverlap(one: string, other: string): number {
  const words = (text: string): Set<string> =>
    new Set(
      text
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter((word) => word.length >= 2),
    );
  const a = words(one);
  const b = words(other);
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  return shared / Math.max(a.size, b.size);
}

/** 标题匹配的最低重叠度：低于它宁可返回无摘要，也不要错误的摘要。 */
const MIN_TITLE_OVERLAP = 0.5;

/**
 * 为一条核心被引文献拉取轻量摘要。
 *
 * 有 DOI 走 Crossref（很多出版社随记录返回 abstract）；有 arXiv id 走 arXiv 的
 * `<summary>`；两者都没有或都没命中时，用 OpenAlex 按标题搜索兜底——免费且限额宽，
 * 但按标题搜索可能找错论文，所以标题词重叠度不足时拒绝采用。
 *
 * 任何一步失败（离线、超时、未命中）都返回 null：单篇拿不到摘要只降级为
 * context-only，绝不阻塞整批。
 */
export async function fetchCitedAbstract(
  ids: { doi?: string | null; arxivId?: string | null; title?: string | null },
  fetchImpl: FetchLike = fetch,
): Promise<string | null> {
  const outcome = await fetchPaperMetadata(
    { doi: ids.doi ?? null, arxivId: ids.arxivId ?? null },
    fetchImpl,
  );
  if (outcome.status === 'ok' && outcome.metadata.abstract !== undefined) {
    return outcome.metadata.abstract;
  }

  const title = ids.title?.trim() ?? '';
  if (title === '') return null;
  const body = await request(
    `https://api.openalex.org/works?search=${encodeURIComponent(title)}&per-page=1`,
    fetchImpl,
    ABSTRACT_TIMEOUT,
  );
  if (body === 'offline' || body === 'not-found') return null;
  try {
    const parsed = JSON.parse(body) as { results?: Array<Record<string, unknown>> };
    const work = parsed.results?.[0];
    if (work === undefined) return null;
    const foundTitle = firstString(work.title) ?? firstString(work.display_name) ?? '';
    if (foundTitle === '' || titleOverlap(title, foundTitle) < MIN_TITLE_OVERLAP) return null;
    const inverted = work.abstract_inverted_index;
    if (typeof inverted !== 'object' || inverted === null || Array.isArray(inverted)) return null;
    return restoreOpenAlexAbstract(inverted as Record<string, readonly number[]>);
  } catch {
    return null;
  }
}

function firstString(value: unknown): string | null {
  if (typeof value === 'string') return value.replace(/\s+/g, ' ').trim() || null;
  if (Array.isArray(value)) {
    const first = value[0];
    return typeof first === 'string' ? first.replace(/\s+/g, ' ').trim() || null : null;
  }
  return null;
}

function issuedYear(value: unknown): number | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const parts = (value as Record<string, unknown>)['date-parts'];
  if (!Array.isArray(parts)) return undefined;
  const first = parts[0];
  if (!Array.isArray(first) || typeof first[0] !== 'number') return undefined;
  return first[0];
}
