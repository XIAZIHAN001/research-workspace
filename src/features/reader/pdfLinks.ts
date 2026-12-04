import type { NormalizedRect } from '../../domain/annotation';
import { pageOfDestination } from './pdfDestination';
import type { PDFDocumentProxy, PDFPageProxy } from './pdfjs';

/** Where a link goes: another page in this file, or a web page outside it. */
export type PdfLinkTarget = { kind: 'page'; page: number } | { kind: 'url'; url: string };

/** One clickable rectangle on a page. The rectangle is a fraction of the page box. */
export interface PdfLinkHotspot {
  id: string;
  rect: NormalizedRect;
  target: PdfLinkTarget;
  /** The tooltip: the URL for a web link, or the destination page for a jump. */
  title: string;
}

/** The slice of a pdf.js annotation this module reads. */
interface RawLinkAnnotation {
  id?: unknown;
  subtype?: unknown;
  rect?: unknown;
  url?: unknown;
  unsafeUrl?: unknown;
  dest?: string | readonly unknown[] | null;
}

/** Only these protocols are ever handed to the browser or the system. */
export function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Opens a web link without navigating the reading webview.
 *
 * A browser opens a tab; the desktop shell hands the URL to the system (or a new window).
 * Assigning `location.href` here would replace the whole workspace and lose the open paper.
 * `noopener,noreferrer` keeps the destination from reaching back into this window.
 */
export function openExternalLink(url: string): void {
  const safe = safeHttpUrl(url);
  if (safe === null) return;
  window.open(safe, '_blank', 'noopener,noreferrer');
}

function isRawLink(entry: unknown): entry is RawLinkAnnotation {
  return (
    typeof entry === 'object' &&
    entry !== null &&
    (entry as { subtype?: unknown }).subtype === 'Link'
  );
}

interface ViewportLike {
  width: number;
  height: number;
  /** pdf.js's PDF-to-viewport affine matrix. */
  transform: readonly number[];
}

/**
 * Converts a pdf.js annotation rectangle to the page box's 0–1 space.
 *
 * The viewport transform already carries the scale, rotation and the PDF y-axis flip, so
 * applying it to the four corners and taking their bounds is exactly what pdf.js's own
 * `convertToViewportRectangle` does — without depending on a method its type declarations
 * leave out.
 */
export function normalizedLinkRect(rect: unknown, viewport: ViewportLike): NormalizedRect | null {
  if (!Array.isArray(rect) || rect.length < 4) return null;
  const values = rect.slice(0, 4);
  if (!values.every((value) => typeof value === 'number' && Number.isFinite(value))) return null;
  if (viewport.width <= 0 || viewport.height <= 0 || viewport.transform.length < 6) return null;
  const [a, b, c, d, e, f] = viewport.transform;
  if (a === undefined || b === undefined || c === undefined || d === undefined) return null;
  if (e === undefined || f === undefined) return null;
  const [x1, y1, x2, y2] = values as [number, number, number, number];
  const corners = [
    { x: x1, y: y1 },
    { x: x1, y: y2 },
    { x: x2, y: y1 },
    { x: x2, y: y2 },
  ].map((point) => ({
    x: a * point.x + c * point.y + e,
    y: b * point.x + d * point.y + f,
  }));
  const xs = corners.map((point) => point.x);
  const ys = corners.map((point) => point.y);
  const left = Math.min(1, Math.max(0, Math.min(...xs) / viewport.width));
  const right = Math.min(1, Math.max(0, Math.max(...xs) / viewport.width));
  const top = Math.min(1, Math.max(0, Math.min(...ys) / viewport.height));
  const bottom = Math.min(1, Math.max(0, Math.max(...ys) / viewport.height));
  const width = right - left;
  const height = bottom - top;
  if (width <= 0.002 || height <= 0.002) return null;
  return { x: left, y: top, width, height };
}

/**
 * Builds the clickable link hotspots of one page.
 *
 * Web links keep their URL; internal links are resolved to a 1-based page through the same
 * destination logic the outline uses. An annotation whose target cannot be resolved is not
 * made clickable — a link that quietly does nothing is worse than plain text.
 */
export async function linkHotspotsFor(
  doc: PDFDocumentProxy,
  page: PDFPageProxy,
  annotations: readonly unknown[],
): Promise<PdfLinkHotspot[]> {
  const viewport = page.getViewport({ scale: 1 });
  const hotspots: PdfLinkHotspot[] = [];
  for (const [index, entry] of annotations.entries()) {
    if (!isRawLink(entry)) continue;
    const rect = normalizedLinkRect(entry.rect, viewport);
    if (rect === null) continue;
    const url = safeHttpUrl(entry.url) ?? safeHttpUrl(entry.unsafeUrl);
    if (url !== null) {
      hotspots.push({
        id: typeof entry.id === 'string' ? entry.id : `link-${String(index)}`,
        rect,
        target: { kind: 'url', url },
        title: url,
      });
      continue;
    }
    const pageNumber = await pageOfDestination(doc, entry.dest ?? null);
    if (pageNumber === null) continue;
    hotspots.push({
      id: typeof entry.id === 'string' ? entry.id : `link-${String(index)}`,
      rect,
      target: { kind: 'page', page: pageNumber },
      title: `第 ${String(pageNumber)} 页`,
    });
  }
  return hotspots;
}
