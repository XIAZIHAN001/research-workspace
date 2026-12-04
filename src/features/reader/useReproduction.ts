import { useCallback, useEffect, useRef, useState } from 'react';
import type { PaperReproduction } from '../../domain/reproduction';
import { parseReproductionAnswer, reproductionPrompt } from '../../domain/reproduction';
import type { AiAskRequest } from '../../services/ai/types';
import type { DocumentPageText } from '../../services/ai/context';
import type { AiClient } from './useAiReading';

/**
 * 生成「复现助手」的一次性请求：整篇论文 → 一份复现计划。
 *
 * 与 Knowledge Brief / 核心引用精要同一个原则：生成永远是一次显式点击的后果。
 * 全文按页打包为 passages（scope document，总量按上限从尾部截断——方法与实验
 * 部分价值最高），模型按 JSON 契约输出，前端解析；解析不出就报错重试，
 * 绝不保存半份计划。
 */

export interface ReproductionProgress {
  phase: 'idle' | 'generating' | 'error';
  /** 失败时的一句话原因，面板据此提示而不是静默失败。 */
  notice: string | null;
  /** 本次请求实际打包的页数与字符数；生成中可见，重新生成时同样更新。 */
  pagesSent?: number;
  charsSent?: number;
}

export interface ReproductionStartInput {
  paperId: string;
  title: string;
  pdfSha256: string;
  /** 已提取的全文页文本；由阅读器持有，这里只消费。 */
  pages: readonly DocumentPageText[];
}

/** 一次请求允许携带的全文总量（字符）：装不下就从尾部丢，不悄悄砍每页。 */
export const MAX_REPRODUCTION_CONTEXT_CHARS = 80_000;
/** 单页 passage 的上限，与 server 端 document 段落上限一致。 */
const MAX_PAGE_PASSAGE_CHARS = 12_000;

const IDLE: ReproductionProgress = { phase: 'idle', notice: null };

export interface ReproductionApi {
  state: ReproductionProgress;
  start: (input: ReproductionStartInput) => void;
  cancel: () => void;
}

export function useReproduction(
  client: AiClient | undefined,
  onComplete: (plan: PaperReproduction) => void,
): ReproductionApi {
  const [state, setState] = useState<ReproductionProgress>(IDLE);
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
    (input: ReproductionStartInput): void => {
      if (client === undefined || controller.current !== null) return;
      const usable = input.pages.filter((page) => page.text.trim() !== '');
      if (usable.length === 0) {
        setState({ phase: 'error', notice: '这一篇没有可分析的提取文本，先确认 PDF 能正常阅读。' });
        return;
      }

      const local = new AbortController();
      controller.current = local;
      setState({ phase: 'generating', notice: null });

      void (async () => {
        try {
          // 全文按页打包；总量超上限时从尾部丢——方法与实验通常在前部，
          // 砍尾比把每页悄悄砍半更能保住「照着做」所需要的细节。
          const passages: AiAskRequest['passages'] = [];
          let total = 0;
          for (const page of usable) {
            const text = page.text.slice(0, MAX_PAGE_PASSAGE_CHARS);
            if (total + text.length > MAX_REPRODUCTION_CONTEXT_CHARS) break;
            total += text.length;
            passages.push({
              id: `pg${String(page.page)}`,
              page: page.page,
              text,
              selection: passages.length === 0,
            });
          }
          if (passages.length === 0) {
            setState({
              phase: 'error',
              notice: '全文超出单次请求上限，无法生成复现计划。',
            });
            return;
          }
          setState({
            phase: 'generating',
            notice: null,
            pagesSent: passages.length,
            charsSent: total,
          });

          const request: AiAskRequest = {
            mode: 'ask',
            question: reproductionPrompt(input.title, passages.length),
            paper: {
              id: input.paperId,
              title: input.title,
              page: 1,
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
              notice: `生成失败：${outcome.failure.message}`,
            });
            return;
          }

          const parsed = parseReproductionAnswer(outcome.answer.answer);
          if (parsed === null) {
            setState({
              phase: 'error',
              notice: '回答里没有解析出有效的复现计划，请重试一次。',
            });
            return;
          }

          onComplete({
            ...parsed,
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
