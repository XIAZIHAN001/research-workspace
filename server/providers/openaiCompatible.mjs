/**
 * The adapter for an OpenAI-compatible chat-completions endpoint.
 *
 * It speaks the contract every provider in the settings list documents
 * (`POST {base}/chat/completions`, `Authorization: Bearer …`, `choices[0].message.content`), with
 * two rules kept from the DeepSeek-only version:
 *
 * - It never reads the request for a URL, a model or a credential. Everything comes from the
 *   process environment, so a page cannot redirect the call or spend another account's credit.
 * - It never puts the key, the prompt or the response body into an error message, a log line or
 *   a thrown value. Failures carry a status code and a category, nothing else.
 *
 * It never retries. A failed call is reported; asking again is the reader's decision.
 *
 * What is deliberately *not* sent: `thinking` and `reasoning_effort`. Those are DeepSeek's own
 * parameters (see `deepseek.mjs`, which supplies them through `dialectBody`). An unknown field is
 * rejected outright by several providers, so the generic adapter sends only the documented
 * chat-completions fields.
 */

import { ProviderError } from '../errors.mjs';
import { tokenCount } from '../tokenUsage.mjs';

/** A reply larger than this is not a chat-completions JSON object we should buffer. */
export const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

/** How long cleanup may wait for a stream to acknowledge a cancellation. */
const CANCEL_SETTLE_MS = 250;

/**
 * Cancels a stream reader or body without letting a stalled cancel block the call.
 *
 * `cancel()` waits for the underlying source. On a dead connection that wait can be unbounded,
 * and awaiting it in cleanup turned a bounded deadline into a permanently pending request. The
 * rejection is swallowed here, so abandoning the cancel later cannot become an unhandled
 * rejection either.
 */
async function cancelQuietly(target, timeoutMs = CANCEL_SETTLE_MS) {
  if (target === null || target === undefined) return;
  let timer;
  const bounded = new Promise((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  const cancelled = Promise.resolve()
    .then(() => target.cancel())
    .catch(() => undefined);
  try {
    await Promise.race([cancelled, bounded]);
  } finally {
    clearTimeout(timer);
  }
}

function abortError() {
  return new DOMException('The request was aborted.', 'AbortError');
}

/**
 * Reads a JSON response with a hard byte ceiling.
 *
 * `response.json()` buffers the whole body before parsing, so a misbehaving endpoint could make
 * the sidecar allocate an arbitrary amount. Reading the stream ourselves stops at the cap and
 * cancels the rest.
 *
 * `signal` is the same deadline/cancellation the request was made with. The body arrives after
 * `fetch` has resolved, so this is what ends a stream that stalls after its headers: aborting
 * cancels the reader, and a pending read settles instead of waiting forever.
 */
async function readJsonResponse(response, maxBytes, signal) {
  const declared = response.headers.get('content-length');
  if (declared !== null && Number(declared) > maxBytes) {
    await cancelQuietly(response.body);
    throw new ProviderError('upstream', '模型服务返回的内容过大，已拒绝读取。', {
      requestSent: true,
    });
  }
  if (response.body === null) {
    throw new ProviderError('upstream', '模型服务返回的内容里没有可用的回答。', {
      requestSent: true,
    });
  }

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  const wasAborted = () => signal?.aborted === true;
  // Cancelling the reader makes a pending `read()` settle, so the loop below ends even when the
  // upstream never sends another byte.
  const onAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    if (wasAborted()) throw abortError();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (wasAborted()) throw abortError();
      total += value.byteLength;
      if (total > maxBytes) {
        await cancelQuietly(reader);
        throw new ProviderError('upstream', '模型服务返回的内容过大，已拒绝读取。', {
          requestSent: true,
        });
      }
      chunks.push(value);
    }
    if (wasAborted()) throw abortError();
  } finally {
    signal?.removeEventListener('abort', onAbort);
    await cancelQuietly(reader);
    try {
      reader.releaseLock();
    } catch {
      // A pending read can still own the lock for a tick after cancellation; the stream is
      // already cancelled, so there is nothing left to release the connection from.
    }
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(merged));
}

/**
 * Status codes mapped to what the reader should do next. `402` is a balance problem rather than
 * a rate limit: waiting does not fix it.
 */
const FAILURE_BY_STATUS = new Map([
  [400, 'invalid-request'],
  [401, 'auth'],
  [402, 'insufficient-balance'],
  [403, 'auth'],
  [422, 'invalid-request'],
  [429, 'rate-limit'],
  [500, 'upstream'],
  [502, 'upstream'],
  [503, 'upstream'],
]);

function categoryForStatus(status) {
  const known = FAILURE_BY_STATUS.get(status);
  if (known !== undefined) return known;
  return status >= 500 ? 'upstream' : 'invalid-request';
}

/** The documented reasons generation can stop early, i.e. the answer is not all there. */
const INCOMPLETE_REASONS = new Set(['length', 'insufficient_system_resource', 'aborted']);

/**
 * A finish_reason that explains itself, for the reader rather than for a log.
 *
 * `insufficient_system_resource` in particular is worth naming: it means the service ran out of
 * capacity part-way through, so the text may be cut off without looking like it.
 */
function incompleteMessage(reason, finishReason) {
  if (reason === 'length') {
    return '模型在写完回答之前就用完了生成预算。思考模式的推理过程占用同一份额度，可以在 server/README.md 里降低推理档位或提高上限。';
  }
  if (finishReason === 'insufficient_system_resource') {
    return '模型服务中途资源不足，这次回答可能不完整。';
  }
  return '模型服务中断了这次生成，回答可能不完整。';
}

export function createChatCompletionsProvider({
  id,
  label,
  apiKey,
  baseUrl,
  model,
  /**
   * Parameters specific to the provider's dialect. A function rather than a static object so a
   * per-call setting (the reasoning effort from the ask panel) can be honoured without the
   * provider being rebuilt: `null` sends nothing extra, which is right for every plain
   * OpenAI-compatible endpoint — an unknown field is rejected outright by several providers.
   */
  dialectBody = null,
  /** Shown next to the cost warning; `null` when the provider has no thinking switch. */
  reasoning = null,
  /**
   * The provider's own reasoning tiers, in its own vocabulary — declared by the dialect, not
   * translated into a shared scale. Absent for providers whose API has no thinking switch,
   * which is exactly what the interface should then show: nothing.
   */
  reasoningTiers,
  timeoutMs = 60_000,
  maxResponseBytes = MAX_RESPONSE_BYTES,
  fetchImpl = fetch,
}) {
  if (typeof apiKey !== 'string' || apiKey === '') {
    throw new ProviderError('config', `${label} 需要 API Key，但还没有配置。`);
  }

  return {
    name: id,
    model,
    label: `${label} ${model}`,
    reasoning,
    ...(reasoningTiers === undefined ? {} : { reasoningTiers }),

    async complete({ system, messages, maxTokens, signal, temperature = 0.3, reasoningEffort }) {
      // Temperature is per call. The knowledge path asks for 0: it is a classification task and
      // the reader is going to check every relation, so sampling variety buys nothing. 0 does not
      // make the service deterministic — batching and hardware can still change logits — it only
      // removes the deliberate sampling noise.
      const sampling =
        typeof temperature === 'number' &&
        Number.isFinite(temperature) &&
        temperature >= 0 &&
        temperature <= 2
          ? temperature
          : 0.3;
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      const relay = () => {
        controller.abort();
      };
      signal?.addEventListener('abort', relay, { once: true });

      // The deadline and the caller's cancellation must cover the response body as well as the
      // request. Clearing them when `fetch` resolves would leave a stalled stream with neither.
      try {
        // A signal that was already cancelled before this call never fires its event at the
        // listener above. Check the state synchronously, before any network work: an aborted
        // request must not send the paper, and must not spend the reader's credit.
        if (signal?.aborted === true) {
          throw new ProviderError('network', '请求已取消。', { requestSent: false });
        }

        let response;
        try {
          response = await fetchImpl(`${baseUrl}/chat/completions`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
              model,
              messages: [{ role: 'system', content: system }, ...messages],
              max_tokens: maxTokens,
              temperature: sampling,
              stream: false,
              // Deliberately *not* `response_format: json_object`.
              //
              // The answer is plain text ending in a small JSON citation block (see `prompt.mjs`).
              // JSON mode would put the whole LaTeX-heavy answer back inside a JSON string, which
              // is the exact shape that failed on a real reply: the model escaped its own protocol
              // into `answer` and the envelope never closed. The one part that must be JSON is
              // small, and it is checked rather than trusted.
              ...(dialectBody === null ? {} : dialectBody({ reasoningEffort })),
            }),
            signal: controller.signal,
            // Rust's `/models` request already refuses redirects for this exact reason. Following
            // a 307/308 here could replay the paper text to another endpoint.
            redirect: 'error',
          });
        } catch (error) {
          // The message of a fetch failure can contain the URL. Only the category is kept.
          // `requestSent` stays true even for a connection error: fetch had been called, so the
          // local budget cannot claim the provider did no work.
          void error;
          if (timedOut) {
            throw new ProviderError('timeout', `模型在 ${String(timeoutMs)} 毫秒内没有返回。`, {
              requestSent: true,
            });
          }
          if (signal?.aborted === true) {
            throw new ProviderError('network', '请求已取消。', { requestSent: true });
          }
          throw new ProviderError('network', '连接不上模型服务，请检查网络或代理设置。', {
            requestSent: true,
          });
        }

        if (!response.ok) {
          // The body may quote the prompt back, and it is not needed. Cancel the stream instead
          // of buffering an unbounded error page.
          await cancelQuietly(response.body);
          const category = categoryForStatus(response.status);
          const wording = {
            auth: '模型服务拒绝了这次请求（凭据无效或没有权限）。',
            'insufficient-balance': '模型服务账户余额不足，需要充值后才能继续。',
            'rate-limit': '模型服务表示频率或并发受限，请稍后重试。',
            'invalid-request': `模型服务认为这次请求的参数不合法（HTTP ${String(response.status)}），这是应用的配置问题。`,
            upstream: `模型服务返回了错误（HTTP ${String(response.status)}）。`,
            network: '连接模型服务失败。',
            timeout: '模型服务超时。',
            config: '模型服务配置有误。',
          }[category];
          throw new ProviderError(category, wording, { requestSent: true });
        }

        let payload;
        try {
          payload = await readJsonResponse(response, maxResponseBytes, controller.signal);
        } catch (error) {
          if (error instanceof ProviderError) throw error;
          if (timedOut) {
            throw new ProviderError('timeout', `模型在 ${String(timeoutMs)} 毫秒内没有返回。`, {
              requestSent: true,
            });
          }
          if (signal?.aborted === true) {
            throw new ProviderError('network', '请求已取消。', { requestSent: true });
          }
          throw new ProviderError('upstream', '模型服务返回的不是 JSON。', { requestSent: true });
        }

        const choice = Array.isArray(payload?.choices) ? payload.choices[0] : undefined;
        const finishReason =
          typeof choice?.finish_reason === 'string' ? choice.finish_reason : null;
        // `reasoning_content` is the thinking, kept apart from the answer on purpose: it is not
        // the reply and must never be shown or parsed as one.
        const content = choice?.message?.content;
        if (typeof content !== 'string' || content.trim() === '') {
          if (finishReason !== null && INCOMPLETE_REASONS.has(finishReason)) {
            throw new ProviderError('incomplete', incompleteMessage('length', finishReason), {
              requestSent: true,
            });
          }
          if (finishReason === 'content_filter') {
            throw new ProviderError(
              'upstream',
              '模型服务的输出被内容策略拦截了，这次没有得到回答。',
              { requestSent: true },
            );
          }
          throw new ProviderError('upstream', '模型服务返回的内容里没有可用的回答。', {
            requestSent: true,
          });
        }

        const usage = payload?.usage;
        const details = usage?.completion_tokens_details;
        return {
          text: content,
          usage:
            usage === undefined || usage === null
              ? null
              : {
                  promptTokens: tokenCount(usage.prompt_tokens),
                  completionTokens: tokenCount(usage.completion_tokens),
                  /** Present only in thinking mode; the part of the budget spent thinking. */
                  reasoningTokens: tokenCount(details?.reasoning_tokens),
                  cachedPromptTokens: tokenCount(usage.prompt_cache_hit_tokens),
                },
          // `length` is the documented way to learn the answer hit the token ceiling; the other
          // two mean the service stopped it for its own reasons, which also leaves it incomplete.
          truncated: finishReason !== null && INCOMPLETE_REASONS.has(finishReason),
          /** Why generation stopped, verbatim from the provider. Safe to record: an enum, no text. */
          finishReason,
          stopped: finishReason,
        };
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', relay);
      }
    },
  };
}
