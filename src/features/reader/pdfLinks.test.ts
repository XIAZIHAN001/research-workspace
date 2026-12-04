import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PDFDocumentProxy, PDFPageProxy } from './pdfjs';
import { linkHotspotsFor, normalizedLinkRect, openExternalLink, safeHttpUrl } from './pdfLinks';

const VIEWPORT = {
  width: 600,
  height: 800,
  // The usual PDF transform: x grows right, y is flipped so it grows down from the page top.
  transform: [1, 0, 0, -1, 0, 800],
};

function fakePage(): PDFPageProxy {
  return {
    getViewport: () => VIEWPORT,
  } as unknown as PDFPageProxy;
}

function fakeDoc(): PDFDocumentProxy {
  return {
    numPages: 10,
    getDestination: async (name: string) =>
      name === 'chapter-2' ? [{ num: 2, gen: 0 }, { name: 'XYZ' }] : null,
    getPageIndex: async (ref: { num: number }) => ref.num,
  } as unknown as PDFDocumentProxy;
}

describe('safeHttpUrl', () => {
  it('keeps ordinary web links', () => {
    expect(safeHttpUrl('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(safeHttpUrl('http://example.com')).toBe('http://example.com/');
  });

  it('refuses scripts, files and malformed values', () => {
    expect(safeHttpUrl('javascript:alert(1)')).toBeNull();
    expect(safeHttpUrl('file:///etc/passwd')).toBeNull();
    expect(safeHttpUrl('not a url')).toBeNull();
    expect(safeHttpUrl('')).toBeNull();
    expect(safeHttpUrl(null)).toBeNull();
  });
});

describe('normalizedLinkRect', () => {
  it('turns the PDF rectangle into page fractions', () => {
    const rect = normalizedLinkRect([60, 80, 120, 120], VIEWPORT);
    expect(rect).not.toBeNull();
    expect(rect?.x).toBeCloseTo(0.1);
    expect(rect?.y).toBeCloseTo(0.85);
    expect(rect?.width).toBeCloseTo(0.1);
    expect(rect?.height).toBeCloseTo(0.05);
  });

  it('rejects malformed and degenerate boxes', () => {
    expect(normalizedLinkRect([10, 20], VIEWPORT)).toBeNull();
    expect(normalizedLinkRect([10, 20, 20, 30], { ...VIEWPORT, width: 0 })).toBeNull();
    expect(normalizedLinkRect([10, 20, 10.1, 20.1], VIEWPORT)).toBeNull();
    expect(normalizedLinkRect(null, VIEWPORT)).toBeNull();
  });
});

describe('linkHotspotsFor', () => {
  it('keeps web and resolvable internal links, and drops everything else', async () => {
    const hotspots = await linkHotspotsFor(fakeDoc(), fakePage(), [
      { id: 'web', subtype: 'Link', rect: [60, 80, 120, 120], url: 'https://example.com/a' },
      { id: 'jump', subtype: 'Link', rect: [60, 200, 120, 240], dest: 'chapter-2' },
      { id: 'raw', subtype: 'Link', rect: [60, 300, 120, 340], unsafeUrl: 'http://example.com/' },
      { id: 'bad', subtype: 'Link', rect: [60, 400, 120, 440], url: 'javascript:alert(1)' },
      { id: 'missing', subtype: 'Link', rect: [60, 500, 120, 540], dest: 'nope' },
      { id: 'text', subtype: 'Text', rect: [60, 600, 120, 640], url: 'https://example.com/t' },
      { id: 'tiny', subtype: 'Link', rect: [10, 10, 10.1, 10.1], url: 'https://example.com/t' },
    ]);

    expect(hotspots.map((hotspot) => hotspot.id)).toStrictEqual(['web', 'jump', 'raw']);
    expect(hotspots[0]?.target).toStrictEqual({ kind: 'url', url: 'https://example.com/a' });
    expect(hotspots[0]?.title).toBe('https://example.com/a');
    expect(hotspots[1]?.target).toStrictEqual({ kind: 'page', page: 3 });
    expect(hotspots[1]?.title).toBe('第 3 页');
  });
});

describe('openExternalLink', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('opens a safe web link in a new, detached window', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    openExternalLink('https://example.com/a');
    expect(open).toHaveBeenCalledWith('https://example.com/a', '_blank', 'noopener,noreferrer');
  });

  it('never hands a dangerous scheme to the browser', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    openExternalLink('javascript:alert(1)');
    expect(open).not.toHaveBeenCalled();
  });
});
