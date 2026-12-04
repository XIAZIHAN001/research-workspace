import { describe, expect, it, vi } from 'vitest';
import {
  cleanAbstract,
  fetchCitedAbstract,
  fetchPaperMetadata,
  restoreOpenAlexAbstract,
} from './metadataFetch';

const CROSSREF_BODY = JSON.stringify({
  message: {
    title: ['Attention Is All You Need'],
    author: [{ given: 'Ashish', family: 'Vaswani' }, { family: 'Shazeer' }],
    issued: { 'date-parts': [[2017, 6]] },
  },
});

const ARXIV_BODY = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>http://arxiv.org/abs/2610.22294v2</id>
    <published>2026-10-28T12:00:00Z</published>
    <title>Multi-Target  Few-Shot
      Prompting</title>
    <author><name>Xue Yi</name></author>
    <author><name>Someone Else</name></author>
  </entry>
</feed>`;

type FetchMock = ReturnType<typeof vi.fn<(input: string, init?: RequestInit) => Promise<Response>>>;

const ok = (body: string): Promise<Response> =>
  Promise.resolve(new Response(body, { status: 200 }));

describe('fetchPaperMetadata', () => {
  it('asks Crossref first when a DOI is given', async () => {
    const fetchImpl: FetchMock = vi.fn(() => ok(CROSSREF_BODY));
    const outcome = await fetchPaperMetadata(
      { doi: '10.5555/3295222', arxivId: '2401.1' },
      fetchImpl,
    );
    expect(fetchImpl.mock.calls[0]?.[0]).toContain('api.crossref.org/works/10.5555/3295222');
    expect(outcome).toStrictEqual({
      status: 'ok',
      metadata: {
        title: 'Attention Is All You Need',
        authors: ['Ashish Vaswani', 'Shazeer'],
        year: 2017,
      },
    });
  });

  it('parses the arXiv Atom answer, collapsing the title whitespace', async () => {
    const fetchImpl: FetchMock = vi.fn(() => ok(ARXIV_BODY));
    const outcome = await fetchPaperMetadata({ doi: null, arxivId: '2610.22294v2' }, fetchImpl);
    expect(fetchImpl.mock.calls[0]?.[0]).toContain('export.arxiv.org/api/query');
    expect(outcome).toStrictEqual({
      status: 'ok',
      metadata: {
        title: 'Multi-Target Few-Shot Prompting',
        authors: ['Xue Yi', 'Someone Else'],
        year: 2026,
      },
    });
  });

  it('says unreachable when the network refuses, and not-found on a 404', async () => {
    const offline: FetchMock = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')));
    expect(await fetchPaperMetadata({ doi: '10.1000/xyz' }, offline)).toStrictEqual({
      status: 'unreachable',
    });
    const missing: FetchMock = vi.fn(() => Promise.resolve(new Response('nope', { status: 404 })));
    expect(await fetchPaperMetadata({ doi: '10.1000/xyz' }, missing)).toStrictEqual({
      status: 'not-found',
    });
  });

  it('distinguishes a rate-limited registry from being offline', async () => {
    const limited: FetchMock = vi.fn(() => Promise.resolve(new Response('', { status: 429 })));
    expect(await fetchPaperMetadata({ doi: '10.1000/xyz' }, limited)).toStrictEqual({
      status: 'busy',
    });
  });

  it('refuses to ask anything without a usable identifier', async () => {
    const fetchImpl = vi.fn();
    expect(await fetchPaperMetadata({ doi: 'not-a-doi', arxivId: '' }, fetchImpl)).toStrictEqual({
      status: 'no-identifier',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('treats an arXiv error entry as a miss rather than garbage metadata', async () => {
    const errorBody = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>http://arxiv.org/abs/9999.99999</id><title>Error</title></entry></feed>`;
    const fetchImpl: FetchMock = vi.fn(() => ok(errorBody));
    expect(await fetchPaperMetadata({ arxivId: '9999.99999' }, fetchImpl)).toStrictEqual({
      status: 'not-found',
    });
  });
});

describe('cited-work abstracts', () => {
  it('keeps the Crossref abstract and strips the JATS tags', async () => {
    const body = JSON.stringify({
      message: {
        title: ['A Paper With An Abstract'],
        abstract:
          '<jats:p>We propose <jats:italic>HNSW</jats:italic>, a graph-based index.</jats:p>\n<jats:p>It answers queries in logarithmic time.</jats:p>',
      },
    });
    const fetchImpl: FetchMock = vi.fn(() => ok(body));
    const outcome = await fetchPaperMetadata({ doi: '10.1000/abc' }, fetchImpl);
    expect(outcome.status).toBe('ok');
    if (outcome.status === 'ok') {
      expect(outcome.metadata.abstract).toBe(
        'We propose HNSW, a graph-based index. It answers queries in logarithmic time.',
      );
    }
  });

  it('reads the arXiv <summary> as the abstract', async () => {
    const body = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>http://arxiv.org/abs/2401.12345v1</id>
    <title>Efficient And Robust</title>
    <author><name>Y. Malkov</name></author>
    <published>2024-01-05T00:00:00Z</published>
    <summary>
      We study navigable small-world graphs
      and their query performance.
    </summary>
  </entry>
</feed>`;
    const fetchImpl: FetchMock = vi.fn(() => ok(body));
    const outcome = await fetchPaperMetadata({ arxivId: '2401.12345' }, fetchImpl);
    expect(outcome.status).toBe('ok');
    if (outcome.status === 'ok') {
      expect(outcome.metadata.abstract).toBe(
        'We study navigable small-world graphs and their query performance.',
      );
    }
  });

  it('restores an OpenAlex inverted index into readable prose', () => {
    expect(restoreOpenAlexAbstract({ We: [0], propose: [1], graphs: [3] })).toBe(
      'We propose graphs',
    );
    // Position gaps become spaces; positions that are not integers are ignored.
    expect(restoreOpenAlexAbstract({})).toBeNull();
    expect(restoreOpenAlexAbstract({ word: [-1, 9999] })).toBeNull();
  });

  it('truncates an abstract to the hard ceiling and cleans the raw text', () => {
    expect(cleanAbstract('  a<br/>b\tc  ')).toBe('a b c');
    expect(cleanAbstract('x'.repeat(2000))).toHaveLength(1800);
  });

  it('asks OpenAlex by title when the registries have no abstract, and accepts a good match', async () => {
    const title = 'Efficient and robust approximate nearest neighbor search';
    const crossref = JSON.stringify({ message: { title: [title] } }); // no abstract field
    const openalex = JSON.stringify({
      results: [
        {
          title,
          abstract_inverted_index: { Hierarchical: [0], navigable: [1], graphs: [2] },
        },
      ],
    });
    const fetchImpl: FetchMock = vi.fn((input: string) =>
      ok(String(input).includes('openalex') ? openalex : crossref),
    );
    expect(await fetchCitedAbstract({ doi: '10.1000/hnsw', arxivId: null, title }, fetchImpl)).toBe(
      'Hierarchical navigable graphs',
    );
    expect(fetchImpl.mock.calls.some((call) => String(call[0]).includes('api.openalex.org'))).toBe(
      true,
    );
  });

  it('refuses an OpenAlex result whose title barely matches, rather than risking the wrong paper', async () => {
    const crossref = JSON.stringify({ message: { title: ['Completely Unrelated Survey'] } });
    const openalex = JSON.stringify({
      results: [
        {
          title: 'A Totally Different Paper About Birds',
          abstract_inverted_index: { Birds: [0], fly: [1] },
        },
      ],
    });
    const fetchImpl: FetchMock = vi.fn((input: string) =>
      ok(String(input).includes('openalex') ? openalex : crossref),
    );
    expect(
      await fetchCitedAbstract(
        { doi: null, arxivId: null, title: 'Efficient and robust nearest neighbor search' },
        fetchImpl,
      ),
    ).toBeNull();
  });

  it('never asks anything when the candidate has neither identifier nor title', async () => {
    const fetchImpl: FetchMock = vi.fn();
    expect(
      await fetchCitedAbstract({ doi: null, arxivId: null, title: '  ' }, fetchImpl),
    ).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
