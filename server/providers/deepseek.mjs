/**
 * The DeepSeek dialect.
 *
 * DeepSeek's chat-completions endpoint is OpenAI-compatible, with one addition that matters here:
 * `thinking` and `reasoning_effort`. Upstream defaults thinking to *on* at effort `high`, and
 * reasoning tokens are spent from the same budget as the answer, so leaving the pair implicit
 * would make an answer's length depend on someone else's default. Both are therefore sent
 * explicitly, and only for this provider — the generic adapter omits them.
 *
 * Everything else (request shape, error mapping, no retries, no key or prompt in messages) is
 * shared with the other compatible providers in `openaiCompatible.mjs`.
 *
 * This provider is only constructed when `AI_PROVIDER=deepseek` *and* a key is present. Running
 * the app does not enable it.
 */

import { createChatCompletionsProvider } from './openaiCompatible.mjs';
import { REASONING_EFFORTS } from '../config.mjs';

/**
 * DeepSeek 的原生思考档位——即其 API 文档中 `reasoning_effort` 的取值，
 * 原样标定给界面展示，不做中文转译或档位归并。
 */
const DEEPSEEK_REASONING_TIERS = ['none', 'low', 'high', 'max'];

export function createDeepSeekProvider({
  apiKey,
  baseUrl,
  model,
  thinking = 'enabled',
  reasoningEffort = 'low',
  timeoutMs = 60_000,
  fetchImpl = fetch,
}) {
  /**
   * The per-call effort: the ask panel may lower or raise it for one request, bounded to the
   * documented values, with the process configuration as the default. A process-level disabled
   * thinking mode is a wall, not a default — no request may switch it back on, so the effort is
   * forced to `none` whatever the panel asked for.
   */
  const effortFor = (requested) => {
    if (thinking === 'disabled') return 'none';
    return REASONING_EFFORTS.includes(requested) ? requested : reasoningEffort;
  };

  return createChatCompletionsProvider({
    id: 'deepseek',
    label: 'DeepSeek',
    apiKey,
    baseUrl,
    model,
    // Both are sent explicitly; see the note above about upstream's defaults.
    dialectBody: ({ reasoningEffort: requested }) => ({
      thinking: { type: thinking },
      reasoning_effort: effortFor(requested),
    }),
    /** Shown next to the cost warning, so the reader knows what is being paid for. */
    reasoning: thinking === 'disabled' ? '思考模式关闭' : `思考模式 ${reasoningEffort}`,
    reasoningTiers: DEEPSEEK_REASONING_TIERS,
    timeoutMs,
    fetchImpl,
  });
}
