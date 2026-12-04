import { Check, Highlighter, RotateCcw, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  ANNOTATION_KIND_LABEL,
  ANNOTATION_KINDS,
  MAX_NOTE_LENGTH,
  type Annotation,
  type AnnotationEdit,
  type AnnotationKind,
} from '../../domain/annotation';

interface HighlightCardProps {
  annotation: Annotation;
  /** Where the highlight was clicked, in viewport coordinates. */
  spot: { x: number; y: number };
  onEdit: (id: string, edit: AnnotationEdit) => void;
  onDelete: (annotation: Annotation) => void;
  onDismiss: () => void;
}

const WIDTH = 320;
/** An estimate for the positioning clamp; the card scrolls if it grows past it. */
const HEIGHT = 360;
const EDGE = 8;

/**
 * The compact card a saved highlight opens.
 *
 * It is deliberately not a second notes panel: it shows the kind, the quoted words and the
 * note itself, and every action is one click from there. Edits go through the same
 * `AnnotationEdit` path the outline uses, so the card cannot save anything the rest of the
 * reader does not understand.
 */
export function HighlightCard({
  annotation,
  spot,
  onEdit,
  onDelete,
  onDismiss,
}: HighlightCardProps) {
  const [draft, setDraft] = useState(annotation.note);
  const card = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onDismiss();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [onDismiss]);

  // Clicking outside closes the card, except on another highlight: that click is already
  // opening its own card, and closing here first would make the two actions race.
  useEffect(() => {
    const onPointer = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (card.current?.contains(target) === true) return;
      if (target instanceof Element && target.closest('.pdf-highlight') !== null) return;
      onDismiss();
    };
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [onDismiss]);

  const half = WIDTH / 2;
  const left = Math.min(
    Math.max(spot.x, half + EDGE),
    Math.max(half + EDGE, window.innerWidth - half - EDGE),
  );
  const top = Math.min(Math.max(spot.y + 14, 56), Math.max(56, window.innerHeight - HEIGHT - EDGE));
  const resolved = annotation.resolvedAt !== undefined;
  const changed = draft !== annotation.note;

  const save = (): void => {
    if (!changed) return;
    onEdit(annotation.id, { note: draft });
  };

  const setKind = (kind: AnnotationKind): void => {
    if (kind === annotation.kind) return;
    onEdit(annotation.id, { kind });
  };

  return (
    <div
      ref={card}
      className="highlight-card"
      role="dialog"
      aria-label={`高亮：${ANNOTATION_KIND_LABEL[annotation.kind]}`}
      style={{ left: `${String(left)}px`, top: `${String(top)}px`, width: `${String(WIDTH)}px` }}
    >
      <div className="highlight-card-head">
        <span className="highlight-card-kind">
          <Highlighter size={12} aria-hidden="true" />
          {ANNOTATION_KIND_LABEL[annotation.kind]}
        </span>
        <span className="highlight-card-page">第 {annotation.page} 页</span>
        {annotation.origin === 'assistant' && <span className="kb-badge">AI 辅助</span>}
        <button type="button" className="icon-btn" aria-label="关闭高亮卡片" onClick={onDismiss}>
          <X size={14} aria-hidden="true" />
        </button>
      </div>

      <p className="highlight-card-quote">{annotation.quote}</p>

      <div className="highlight-card-kinds" role="group" aria-label="高亮类型">
        {ANNOTATION_KINDS.map((kind) => (
          <button
            key={kind}
            type="button"
            className="chip"
            aria-pressed={annotation.kind === kind}
            onClick={() => {
              setKind(kind);
            }}
          >
            {ANNOTATION_KIND_LABEL[kind]}
          </button>
        ))}
      </div>

      <textarea
        className="highlight-card-note"
        aria-label="笔记内容"
        value={draft}
        maxLength={MAX_NOTE_LENGTH}
        rows={3}
        placeholder="写点什么…"
        onChange={(event) => {
          setDraft(event.target.value);
        }}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
            event.preventDefault();
            save();
          }
        }}
      />

      <div className="highlight-card-actions">
        <button type="button" className="btn btn-primary" disabled={!changed} onClick={save}>
          <Check size={13} aria-hidden="true" />
          保存
        </button>
        {annotation.kind === 'question' && (
          <button
            type="button"
            className="btn btn-quiet"
            onClick={() => {
              onEdit(annotation.id, { resolvedAt: resolved ? null : Date.now() });
            }}
          >
            {resolved ? (
              <RotateCcw size={13} aria-hidden="true" />
            ) : (
              <Check size={13} aria-hidden="true" />
            )}
            {resolved ? '重新打开' : '标为已解决'}
          </button>
        )}
        <button
          type="button"
          className="btn btn-quiet highlight-card-delete"
          onClick={() => {
            onDelete(annotation);
          }}
        >
          <Trash2 size={13} aria-hidden="true" />
          删除
        </button>
      </div>
    </div>
  );
}
