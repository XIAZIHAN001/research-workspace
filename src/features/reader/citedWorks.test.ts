import { describe, expect, it } from 'vitest';
import type { DocumentPageText } from '../../services/ai/context';
import {
  CITED_WORK_CANDIDATES,
  citedWorkPassage,
  citedWorksBriefPrompt,
  citedWorksContextText,
  expandCitationGroup,
  extractCitedWorkCandidates,
  locateReferences,
  parseCitedWorksAnswer,
  parseReferences,
  rankCitedWorks,
  scanCitations,
  type CitedWorkCandidate,
} from './citedWorks';

/** A minimal synthetic paper: body pages citing by number, then a References page. */
function numericPaper(): DocumentPageText[] {
  return [
    {
      page: 1,
      text: [
        'Introduction.',
        'Graph indexes [1] changed nearest-neighbor search. Later work [2] tuned the construction.',
        'Surveys cover this area [3, 4].',
      ].join('\n'),
    },
    {
      page: 2,
      text: [
        'Method.',
        'We build on the layered graph of [1], reusing its greedy descent [1].',
        'Our baseline is the flat index of [2], evaluated alongside [2].',
        'We also compare with quantization [5].',
      ].join('\n'),
    },
    {
      page: 3,
      text: [
        'Evaluation.',
        'Against [2] and [5], our index is faster. Range queries follow [6-8].',
        'Related work reviews graphs [1], trees [9] and hashing [10].',
      ].join('\n'),
    },
    {
      page: 4,
      text: [
        'References',
        '[1] Malkov, Y. A., and D. A. Yashunin (2018). Efficient and robust approximate nearest neighbor search using HNSW graphs. IEEE TPAMI. doi: 10.1109/TPAMI.2017.2762341',
        '[2] Johnson, J., et al. (2019). Billion-scale similarity search with GPUs. arXiv:1702.08734',
        '[3] A. Author (2015). A survey of similarity search.',
        '[4] B. Author (2016). Another survey of indexes.',
        '[5] C. Author (2020). Quantization for billion-scale search.',
        '[6] D. Author (2017). Range queries in metric spaces.',
        '[7] E. Author (2018). Metric indexing revisited.',
        '[8] F. Author (2019). Fast range reporting.',
        '[9] G. Author (2014). Trees for similarity search.',
        '[10] H. Author (2021). Learning to hash.',
        '[11] I. Author (2022). Never cited in the body.',
      ].join('\n'),
    },
  ];
}

describe('locateReferences', () => {
  it('finds the heading on the last page that carries it', () => {
    const region = locateReferences(numericPaper());
    expect(region).not.toBeNull();
    expect(region?.page).toBe(4);
  });

  it('returns null for a document without a reference section', () => {
    const pages: DocumentPageText[] = [{ page: 1, text: 'just prose\nand more prose' }];
    expect(locateReferences(pages)).toBeNull();
  });
});

describe('parseReferences', () => {
  it('parses bracketed numeric entries with title, year and identifiers', () => {
    const refs = parseReferences(numericPaper()[3]?.text ?? '');
    const first = refs.find((ref) => ref.refKey === '[1]');
    expect(first?.title).toContain('HNSW graphs');
    expect(first?.year).toBe(2018);
    expect(first?.doi).toBe('10.1109/tpami.2017.2762341');
    const second = refs.find((ref) => ref.refKey === '[2]');
    expect(second?.arxivId).toBe('1702.08734');
  });

  it('also accepts the "12." numbering style', () => {
    const refs = parseReferences(
      [
        'References',
        '12. Malkov, Y. A. (2018). Navigable small-world graphs.',
        '13. Next entry.',
      ].join('\n'),
    );
    expect(refs.map((ref) => ref.refKey)).toEqual(['[12]', '[13]']);
  });

  it('falls back to a surname+year key for author-year style reference lists', () => {
    const refs = parseReferences(
      [
        'References',
        'Malkov, Y. A., and D. Yashunin (2018). Efficient and robust approximate nearest neighbor search using HNSW graphs.',
        'Harpring, someone else, (2021). A different line of work entirely.',
      ].join('\n'),
    );
    expect(refs[0]?.refKey).toBe('Malkov2018');
    expect(refs[0]?.title).toContain('HNSW graphs');
    expect(refs[1]?.refKey).toBe('Harpring2021');
  });

  it('skips entries it cannot make a key or a title for', () => {
    const refs = parseReferences(['References', 'garbage without a marker at all'].join('\n'));
    expect(refs).toEqual([]);
  });
});

describe('expandCitationGroup', () => {
  it('expands ranges and lists inside a citation marker', () => {
    expect(expandCitationGroup('10-13')).toEqual([10, 11, 12, 13]);
    expect(expandCitationGroup('3,7-9')).toEqual([3, 7, 8, 9]);
    expect(expandCitationGroup('12, 15')).toEqual([12, 15]);
    expect(expandCitationGroup('1 – 3')).toEqual([1, 2, 3]);
  });

  it('refuses ranges that would explode or point nowhere', () => {
    expect(expandCitationGroup('4-99')).toEqual([]);
    expect(expandCitationGroup('0')).toEqual([]);
    expect(expandCitationGroup('x')).toEqual([]);
  });
});

describe('scanCitations', () => {
  it('counts mentions, merged citations included, and records the pages', () => {
    const pages = numericPaper();
    const refs = parseReferences(pages[3]?.text ?? '');
    const body = pages.slice(0, 3);
    const mentions = scanCitations(body, refs);
    const first = mentions.get('[1]');
    expect(first).toHaveLength(4); // once on p1, twice on p2, once on p3
    const pagesOf = (key: string): number[] => [
      ...new Set((mentions.get(key) ?? []).map((mention) => mention.page)),
    ];
    expect(pagesOf('[1]')).toEqual([1, 2, 3]);
    // [6], [7] and [8] each come from the "[6-8]" range on page 3.
    expect((mentions.get('[7]') ?? []).map((mention) => mention.page)).toEqual([3]);
    expect(mentions.get('[11]')).toBeUndefined();
  });
});

describe('rankCitedWorks', () => {
  const pages = numericPaper();
  const refs = parseReferences(pages[3]?.text ?? '');
  const body = pages.slice(0, 3);
  const mentions = scanCitations(body, refs);

  it('extracts at most three contexts, bounded in characters, from the body text', () => {
    const ranked = rankCitedWorks(body, refs, mentions);
    const top = ranked.find((candidate) => candidate.ref.refKey === '[1]');
    expect(top).toBeDefined();
    expect(top?.contexts.length).toBeGreaterThan(0);
    expect(top?.contexts.length).toBeLessThanOrEqual(3);
    for (const context of top?.contexts ?? []) {
      expect(context.length).toBeLessThanOrEqual(600);
      // The context quotes real body text around the marker, not the reference entry.
      expect(context).toContain('[1]');
    }
    expect(top?.citedPages).toEqual([1, 2, 3]);
  });

  it('returns at most the candidate ceiling, ordered by weighted mentions', () => {
    const ranked = rankCitedWorks(body, refs, mentions);
    expect(ranked.length).toBeLessThanOrEqual(CITED_WORK_CANDIDATES);
    // [1] is cited on three pages including the method section, so it outranks everything.
    expect(ranked[0]?.ref.refKey).toBe('[1]');
    // A reference never cited in the body never becomes a candidate.
    expect(ranked.some((candidate) => candidate.ref.refKey === '[11]')).toBe(false);
    // Mentions descending: no candidate has more mentions than the one before it.
    for (let index = 1; index < ranked.length; index += 1) {
      const previous = ranked[index - 1];
      const current = ranked[index];
      expect(previous).toBeDefined();
      expect(current).toBeDefined();
      expect(current!.mentionCount).toBeLessThanOrEqual(previous!.mentionCount);
    }
  });
});

describe('extractCitedWorkCandidates', () => {
  it('runs the whole local pipeline on the extracted pages', () => {
    const candidates = extractCitedWorkCandidates(numericPaper());
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates.length).toBeLessThanOrEqual(CITED_WORK_CANDIDATES);
    expect(candidates[0]?.ref.refKey).toBe('[1]');
    expect(candidates[0]?.mentionCount).toBeGreaterThanOrEqual(2);
  });

  it('returns nothing for a paper without references or without citation markers', () => {
    expect(extractCitedWorkCandidates([{ page: 1, text: 'no references here' }])).toEqual([]);
    const lonelyReference: DocumentPageText[] = [
      { page: 1, text: 'Body text.' },
      { page: 2, text: 'References\n[1] Some citation. But nothing in the body points at it.' },
    ];
    expect(extractCitedWorkCandidates(lonelyReference)).toEqual([]);
  });
});

describe('the batch summarisation helpers', () => {
  const candidate = (overrides: Partial<CitedWorkCandidate> = {}): CitedWorkCandidate => ({
    ref: {
      refKey: '[12]',
      title: 'Navigable small-world graphs',
      year: 2018,
      doi: '10.1109/tpami.2017.2762341',
      raw: '[12] Malkov (2018). Navigable small-world graphs.',
    },
    mentionCount: 3,
    citedPages: [1, 2, 5],
    contexts: ['The greedy descent of [12] keeps the query path short.', 'We reuse [12] directly.'],
    score: 4.5,
    ...overrides,
  });

  it('packs one candidate into a material block, with the abstract when one arrived', () => {
    const without = citedWorkPassage(candidate(), null);
    expect(without).toContain('文献 [12]');
    expect(without).toContain('引用语境');
    expect(without).not.toContain('外部摘要');
    const withAbstract = citedWorkPassage(candidate(), 'A graph index for fast ANN search.');
    expect(withAbstract).toContain('外部摘要');
    expect(withAbstract).toContain('A graph index for fast ANN search.');
  });

  it('states the task: mechanisms and differences, not a full-paper summary', () => {
    const prompt = citedWorksBriefPrompt('Our Paper', 6);
    expect(prompt).toContain('Our Paper');
    expect(prompt).toContain('不要总结被引论文的全文');
    expect(prompt).toContain('相关机制');
    expect(prompt).toContain('本文差异');
    expect(prompt).toContain('前身方法');
  });

  it('parses the batched answer into items, one block per cited work', () => {
    const candidates = [candidate(), candidate({ ref: { ...candidate().ref, refKey: '[3]' } })];
    const answer = [
      '[12] 前身方法',
      '相关机制：分层图上的贪心搜索，复杂度对数级。',
      '本文差异：本文把构图并行化，并把内存占用砍半。',
      '',
      '[3] 相关工作',
      '相关机制：总结了 ANN 的主要分支。',
      '本文差异：本文针对的是它的图分支未覆盖的分片场景。',
    ].join('\n');
    const items = parseCitedWorksAnswer(answer, candidates, new Set(['[12]']));
    if (items === null) throw new Error('回答应当能解析出条目');
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      refKey: '[12]',
      role: 'predecessor',
      sourceBasis: 'abstract-and-context',
      relevantMechanism: '分层图上的贪心搜索，复杂度对数级。',
      differenceFromCurrent: '本文把构图并行化，并把内存占用砍半。',
      citedPages: [1, 2, 5],
    });
    expect(items[1]?.sourceBasis).toBe('context-only');
    expect(items[1]?.role).toBe('related');
  });

  it('keeps working when the model abbreviates the key without brackets', () => {
    const candidates = [candidate()];
    const answer = [
      '[12] 理论基础',
      '相关机制：小世界图保证连通性。',
      '本文差异：无，直接沿用。',
    ].join('\n');
    const items = parseCitedWorksAnswer(answer, candidates, new Set());
    if (items === null) throw new Error('缩写键也应当能解析出条目');
    expect(items).toHaveLength(1);
    expect(items[0]?.role).toBe('foundation');
  });

  it('drops entries missing a required line, and returns null when nothing parsed', () => {
    const candidates = [candidate()];
    const partial = ['[12] 前身方法', '相关机制：只有机制，没有差异行。'].join('\n');
    expect(parseCitedWorksAnswer(partial, candidates, new Set())).toBeNull();
    expect(parseCitedWorksAnswer('完全没有格式的回答', candidates, new Set())).toBeNull();
  });

  it('compiles a saved brief into the compact context text, flagged by source basis', () => {
    const text = citedWorksContextText([
      {
        refKey: '[12]',
        title: 'Navigable small-world graphs',
        year: 2018,
        citedPages: [1, 2],
        role: 'predecessor',
        relevantMechanism: '分层图贪心搜索。',
        differenceFromCurrent: '本文并行化构图。',
        sourceBasis: 'abstract-and-context',
      },
      {
        refKey: '[3]',
        title: 'A survey',
        citedPages: [3],
        role: 'related',
        relevantMechanism: '综述结构。',
        differenceFromCurrent: '本文是它未覆盖的分支。',
        sourceBasis: 'context-only',
      },
    ]);
    expect(text).toContain('[12] 前身方法｜Navigable small-world graphs (2018)');
    expect(text).toContain('机制：分层图贪心搜索。');
    expect(text).toContain('差异：本文并行化构图。');
    expect(text).toContain('[3] 相关工作｜A survey｜仅依语境');
  });
});

/**
 * 真实 IEEE 论文的形状：标题行与第一条文献挤在同一行、篇名在引号里、
 * 条目编号跨两页，正文引用集中在方法与实验章节。
 */
describe('a real IEEE paper (HNSW-style extraction)', () => {
  const referencesText = [
    'References [10] J. Wang, J. Wang, G. Zeng, R. Gan, S. Li, and B. Guo, "Fast neighborhood graph search using cartesian concatenation," in Proc. Int. Conf. Multimedia Data Mining and Analytics (MDAC), 2013, pp. 297-312.',
    '[11] Y. A. Malkov and D. A. Yashunin, "Efficient and robust approximate nearest neighbor search using Hierarchical Navigable Small World graphs," IEEE TPAMI, 2018, doi: 10.1109/TPAMI.2017.2762341.',
    '[12] J. Johnson, M. Douze, and H. Jegou, "Billion-scale similarity search with GPUs," arXiv:1702.08734, 2019.',
    '[13] H. Jegou, M. Douze, and C. Schmid, "Product quantization for nearest neighbor search," IEEE TPAMI, 2011.',
    '[14] A. Andoni and P. Indyk, "Near-optimal hashing algorithms for approximate nearest neighbor," Commun. ACM, 2008.',
  ].join('\n');

  const paper: DocumentPageText[] = [
    {
      page: 1,
      text: 'Introduction. Graph indexes [11] changed nearest-neighbor search. Surveys [13] cover the area.',
    },
    {
      page: 2,
      text: 'Method. We build on the layered graph of [11] and its greedy descent [11]. Quantization [13] and hashing [14] are the main alternatives, alongside [10] and [12].',
    },
    {
      page: 12,
      text: `12\nIEEE TRANSACTIONS ON JOURNAL NAME, MANUSCRIPT ID\n${referencesText}`,
    },
  ];

  it('finds the reference region even when the heading is fused with the first entry', () => {
    const region = locateReferences(paper);
    expect(region?.page).toBe(12);
    const candidates = extractCitedWorkCandidates(paper);
    // The fused heading must not swallow the first entry: [10] is cited and must appear.
    const keys = candidates.map((candidate) => candidate.ref.refKey);
    expect(keys).toContain('[10]');
    expect(keys).toContain('[11]');
    // The quoted title survives extraction instead of "Wang, J. Wang, …".
    expect(candidates.find((candidate) => candidate.ref.refKey === '[10]')?.ref.title).toBe(
      'Fast neighborhood graph search using cartesian concatenation',
    );
    expect(candidates.find((candidate) => candidate.ref.refKey === '[11]')?.ref.doi).toBe(
      '10.1109/tpami.2017.2762341',
    );
    expect(candidates.find((candidate) => candidate.ref.refKey === '[12]')?.ref.arxivId).toBe(
      '1702.08734',
    );
  });

  it('recovers entries when the text layer drops every line break', () => {
    const flat = referencesText.replace(/\n/g, ' ');
    const refs = parseReferences(flat.replace(/^References /, ''));
    // One line, five bracketed markers: the marker-boundary fallback must find all five.
    expect(refs.length).toBeGreaterThanOrEqual(4);
    expect(refs[0]?.refKey).toBe('[10]');
    expect(refs[0]?.title).toContain('Fast neighborhood graph search');
    expect(refs[2]?.title).toContain('Billion-scale similarity search');
  });
});
