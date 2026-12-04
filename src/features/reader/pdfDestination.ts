import type { PDFDocumentProxy } from './pdfjs';

/**
 * Resolves a PDF destination to a 1-based page number.
 *
 * A destination is either a named string (resolved through `getDestination`) or an explicit
 * array whose first element is the page reference. Both end at `getPageIndex`, which is the
 * only thing that can turn a PDF object reference into a page the reader can scroll to.
 *
 * A number in the array is not treated as a page index: pdf.js normalises destinations to
 * references, and guessing at a numeric index would send the reader to an arbitrary page.
 */
export async function pageOfDestination(
  doc: PDFDocumentProxy,
  dest: string | readonly unknown[] | null,
): Promise<number | null> {
  if (dest === null) return null;
  try {
    const explicit: unknown = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
    if (!Array.isArray(explicit) || explicit.length === 0) return null;
    const first = explicit[0] as Parameters<PDFDocumentProxy['getPageIndex']>[0] | null;
    if (first === null || typeof first !== 'object') return null;
    const index = await doc.getPageIndex(first);
    if (!Number.isInteger(index) || index < 0 || index >= doc.numPages) return null;
    return index + 1;
  } catch {
    return null;
  }
}
