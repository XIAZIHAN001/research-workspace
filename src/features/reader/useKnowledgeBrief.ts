import { useCallback, useEffect, useRef, useState } from 'react';
import type { PaperKnowledgeBrief } from '../../domain/papers';
import { buildAskContext, type DocumentPageText } from '../../services/ai/context';
import type { AiAskRequest } from '../../services/ai/types';
import {
  briefChunkPrompt,
  briefMergePrompt,
  planBriefChunks,
  type BriefChunk,
} from './knowledgeBrief';
import type { AiClient } from './useAiReading';

/**
 * Generating the paper's Knowledge Brief, with visible progress and a hard cancel.
 *
 * A short document is one request; a long one is one request per page block plus a merge, each
 * a separate `ask` call the service already bounds. Every step is an explicit consequence of
 * the reader pressing 生成 — nothing here runs on its own, because on an online provider each
 * request costs money. A cancelled run keeps whatever the paper had before.
 */

export interface BriefProgress {
  phase: 'idle' | 'running' | 'error';
  /** Blocks summarised so far (the merge step counts as the last one). */
  done: number;
  total: number;
  /** What a failed step said, so the panel can show a reason instead of a dead button. */
  notice: string | null;
}

export interface BriefStartInput {
  paperId: string;
  title: string;
  pdfSha256: string;
  pages: readonly DocumentPageText[];
  outlineMap?: string;
  online: boolean;
}

/** Each block summary is capped so the merge request cannot grow without bound. */
const MAX_CHUNK_SUMMARY_CHARS = 1200;

const IDLE: BriefProgress = { phase: 'idle', done: 0, total: 0, notice: null };

export interface KnowledgeBriefApi {
  state: BriefProgress;
  start: (input: BriefStartInput) => void;
  cancel: () => void;
}

export function useKnowledgeBrief(
  client: AiClient | undefined,
  onComplete: (brief: PaperKnowledgeBrief) => void,
): KnowledgeBriefApi {
  const [state, setState] = useState<BriefProgress>(IDLE);
  const controller = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      controller.current?.abort();
      controller.current = null;
    },
    [],
  );

  const cancel = useCallback((): void => {
    controller.current?.abort();
    controller.current = null;
    setState(IDLE);
  }, []);

  const start = useCallback(
    (input: BriefStartInput): void => {
      if (client === undefined || controller.current !== null) return;
      if (input.pages.length === 0) return;

      const chunks = planBriefChunks(input.pages);
      if (chunks.length === 0) return;

      const local = new AbortController();
      controller.current = local;
      setState({ phase: 'running', done: 0, total: chunks.length + 1, notice: null });

      void (async () => {
        try {
          const summaries: { chunk: BriefChunk; text: string }[] = [];
          for (const [index, chunk] of chunks.entries()) {
            const first = chunk.pages[0];
            if (first === undefined) continue;
            // The block's first page is the primary passage; the document list carries the rest,
            // so the block's pages are sent exactly once. 'ask' mode carries the custom
            // instruction — 'summarize' has its own fixed summary-card prompt.
            const request = buildAskContext({
              paperId: input.paperId,
              title: input.title,
              pdfSha256: input.pdfSha256,
              page: first.page,
              pageText: first.text,
              mode: 'ask',
              question: briefChunkPrompt(chunk),
              documentPages: chunk.pages,
            });
            const outcome = await client.ask(request, { signal: local.signal });
            if (local.signal.aborted) return;
            if (!outcome.ok) {
              setState({
                phase: 'error',
                done: index,
                total: chunks.length + 1,
                notice: `第 ${String(chunk.startPage)}–${String(chunk.endPage)} 页：${outcome.failure.message}`,
              });
              return;
            }
            summaries.push({
              chunk,
              text: outcome.answer.answer.slice(0, MAX_CHUNK_SUMMARY_CHARS),
            });
            setState((current) =>
              current.phase === 'running' ? { ...current, done: index + 1 } : current,
            );
          }

          const usable = summaries.filter((entry) => entry.text.trim() !== '');
          if (usable.length === 0) {
            setState({
              phase: 'error',
              done: chunks.length,
              total: chunks.length + 1,
              notice: '各页段没有得到可用的要点，无法合并出知识背景。',
            });
            return;
          }

          const mergeRequest: AiAskRequest = {
            mode: 'ask',
            question: briefMergePrompt(),
            paper: { id: input.paperId, title: input.title, page: 1, pdfSha256: input.pdfSha256 },
            // The merge reads the block summaries, not raw pages. The id pattern and the
            // exactly-one-selection rule are the service's; the first entry carries the mark.
            passages: usable.map((entry, index) => ({
              id: `c${String(index)}`,
              page: entry.chunk.startPage,
              text: entry.text,
              selection: index === 0,
            })),
            scope: 'document',
          };
          const merged = await client.ask(mergeRequest, { signal: local.signal });
          if (local.signal.aborted) return;
          if (!merged.ok) {
            setState({
              phase: 'error',
              done: chunks.length,
              total: chunks.length + 1,
              notice: `合并失败：${merged.failure.message}`,
            });
            return;
          }

          const answer = merged.answer;
          onComplete({
            text: answer.answer,
            ...(input.outlineMap === undefined ? {} : { outlineMap: input.outlineMap }),
            pdfSha256: input.pdfSha256,
            provider: answer.provider,
            providerLabel: answer.providerLabel,
            model: answer.model,
            online: answer.online,
            createdAt: Date.now(),
          });
          controller.current = null;
          setState(IDLE);
        } catch (error) {
          if (local.signal.aborted) return;
          setState((current) =>
            current.phase === 'running'
              ? { ...current, phase: 'error', notice: `生成失败：${String(error)}` }
              : current,
          );
        } finally {
          if (controller.current === local) controller.current = null;
        }
      })();
    },
    [client, onComplete],
  );

  return { state, start, cancel };
}
