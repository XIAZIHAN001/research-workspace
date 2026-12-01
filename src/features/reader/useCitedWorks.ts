import { useCallback, useEffect, useRef, useState } from 'react';
import type { PaperCitedWorksBrief } from '../../domain/papers';
import { fetchCitedAbstract } from '../../services/metadataFetch';
import type { AiAskRequest } from '../../services/ai/types';
import {
  citedWorkPassage,
  citedWorksBriefPrompt,
  parseCitedWorksAnswer,
  type CitedWorkCandidate,
} from './citedWorks';
import type { AiClient } from './useAiReading';

/**
 * 生成「核心引用定向精要」，分两步、可随时取消。
 *
 * 第一步为勾选的文献并行拉取轻量摘要（最多 3 个并发、单篇 6 秒超时，由
 * metadataFetch 保证）；任何一篇失败都只降级为 context-only，绝不阻塞整批。
 * 第二步把每篇的引用语境与摘要打包成**一次** AI 请求，让模型按固定格式输出
 * 每篇的角色、相关机制与本文差异——不是逐篇调用，一次批量请求就是全部 Token。
 *
 * 与 Knowledge Brief 一样，每一步都是「生成精要」这个显式点击的后果：识别候选
 * 是纯本地的，不在这里；这个 hook 只在读者确认后才开始花 Token。
 */

export interface CitedWorksProgress {
  phase: 'idle' | 'fetching' | 'summarizing' | 'error';
  /** 已拿到结果的文献数（拉取阶段按完成数推进）。 */
  done: number;
  /** 勾选的文献总数。 */
  total: number;
  /** 失败时的一句话原因，面板据此提示而不是静默失败。 */
  notice: string | null;
}

export interface CitedWorksStartInput {
  paperId: string;
  title: string;
  pdfSha256: string;
  /** 读者勾选的候选（默认前 6、上限 10，由面板决定）。 */
  candidates: readonly CitedWorkCandidate[];
}

/** 批量请求的总上下文上限：一次请求把 Token 花在刀刃上。 */
export const MAX_CITED_WORKS_BATCH_CHARS = 12_000;

/** 摘要拉取的并发上限。 */
const ABSTRACT_CONCURRENCY = 3;

const IDLE: CitedWorksProgress = { phase: 'idle', done: 0, total: 0, notice: null };

export interface CitedWorksApi {
  state: CitedWorksProgress;
  start: (input: CitedWorksStartInput) => void;
  cancel: () => void;
}

export function useCitedWorks(
  client: AiClient | undefined,
  onComplete: (brief: PaperCitedWorksBrief) => void,
): CitedWorksApi {
  const [state, setState] = useState<CitedWorksProgress>(IDLE);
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
    (input: CitedWorksStartInput): void => {
      if (client === undefined || controller.current !== null) return;
      const selected = input.candidates.filter((candidate) => candidate.contexts.length > 0);
      if (selected.length === 0) return;

      const local = new AbortController();
      controller.current = local;
      setState({ phase: 'fetching', done: 0, total: selected.length, notice: null });

      void (async () => {
        try {
          // 第一步：并行拉摘要。并发池固定 3，任何一篇失败都记 null 并继续。
          const abstracts = new Array<string | null>(selected.length).fill(null);
          let done = 0;
          let next = 0;
          const worker = async (): Promise<void> => {
            for (;;) {
              const index = next;
              next += 1;
              if (index >= selected.length || local.signal.aborted) return;
              const candidate = selected[index] ?? null;
              if (candidate !== null) {
                abstracts[index] = await fetchCitedAbstract({
                  doi: candidate.ref.doi ?? null,
                  arxivId: candidate.ref.arxivId ?? null,
                  title: candidate.ref.title,
                });
              }
              done += 1;
              if (local.signal.aborted) return;
              setState((current) =>
                current.phase === 'fetching' ? { ...current, done } : current,
              );
            }
          };
          await Promise.all(
            Array.from({ length: Math.min(ABSTRACT_CONCURRENCY, selected.length) }, () => worker()),
          );
          if (local.signal.aborted) return;

          // 第二步：单次批量请求。总上下文按上限截断——装不下的条目从末尾丢掉，
          // 而不是把每条的语境悄悄砍半。
          const withAbstract = new Set<string>();
          const passages: AiAskRequest['passages'] = [];
          let totalChars = 0;
          for (const [index, candidate] of selected.entries()) {
            const abstract = abstracts[index]?.trim() ?? '';
            if (abstract !== '') withAbstract.add(candidate.ref.refKey);
            const text = citedWorkPassage(candidate, abstract === '' ? null : abstract);
            if (totalChars + text.length > MAX_CITED_WORKS_BATCH_CHARS) break;
            totalChars += text.length;
            passages.push({
              id: `c${String(index)}`,
              page: candidate.citedPages[0] ?? 1,
              text,
              selection: index === 0,
            });
          }
          if (passages.length === 0) {
            setState({
              phase: 'error',
              done,
              total: selected.length,
              notice: '候选文献的语境超出单次请求上限，请减少勾选数量。',
            });
            return;
          }

          setState({ phase: 'summarizing', done, total: selected.length, notice: null });
          const request: AiAskRequest = {
            mode: 'ask',
            question: citedWorksBriefPrompt(input.title, passages.length),
            paper: {
              id: input.paperId,
              title: input.title,
              page: passages[0]?.page ?? 1,
              pdfSha256: input.pdfSha256,
            },
            passages,
            scope: 'document',
          };
          const outcome = await client.ask(request, { signal: local.signal });
          if (local.signal.aborted) return;
          if (!outcome.ok) {
            setState({
              phase: 'error',
              done,
              total: selected.length,
              notice: `生成失败：${outcome.failure.message}`,
            });
            return;
          }

          const items = parseCitedWorksAnswer(outcome.answer.answer, selected, withAbstract);
          if (items === null) {
            setState({
              phase: 'error',
              done,
              total: selected.length,
              notice: '回答里没有解析出任何一条精要，请重试或减少勾选数量。',
            });
            return;
          }

          onComplete({
            items,
            pdfSha256: input.pdfSha256,
            provider: outcome.answer.provider,
            providerLabel: outcome.answer.providerLabel,
            model: outcome.answer.model,
            online: outcome.answer.online,
            createdAt: Date.now(),
          });
          controller.current = null;
          setState(IDLE);
        } catch (error) {
          if (local.signal.aborted) return;
          setState((current) =>
            current.phase === 'idle'
              ? current
              : { ...current, phase: 'error', notice: `生成失败：${String(error)}` },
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
