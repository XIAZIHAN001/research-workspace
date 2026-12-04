/**
 * What the browser and the local AI service say to each other.
 *
 * The browser sends structure: which paper, which page, which passages, which question. It does
 * not send a system message, a model name, an endpoint or a credential — those live in the
 * service, which is the only thing that holds the key.
 */

/** The kinds of help the reader can ask for at a selection. */
export type AiMode =
  'explain' | 'walkthrough' | 'formula' | 'translate' | 'ask' | 'summarize' | 'draft';

/**
 * 本档请求允许模型花多少推理预算（「思考程度」）。
 *
 * `none` 关闭思考；`low` / `high` / `max` 依次加深。缺省表示跟随服务自己的配置——
 * 页面不需要知道那个默认值是什么（`AiHealth.reasoningEffort` 会把它展示出来）。
 */
export type AiReasoningEffort = 'none' | 'low' | 'high' | 'max';

/**
 * AI 回复偏好：只改变回答的呈现方式，不改变引用校验与防注入规则。
 *
 * 这五个槽位是唯一允许进入 system 消息的自由度：四个是白名单枚举，
 * `domain` 是经过长度与字符消毒的短标签。服务端会逐字段校验并补默认值。
 */
export type AiPromptLanguage = 'zh' | 'en' | 'bilingual';
export type AiPromptDetail = 'brief' | 'standard' | 'deep';
export type AiPromptFormat = 'structured' | 'prose' | 'tldr';
export type AiPromptTone = 'concise' | 'intuitive' | 'rigorous';

export interface AiPromptPrefs {
  /** 输出语言：zh 简体中文（保留关键术语英文原词）/ en / bilingual。 */
  language: AiPromptLanguage;
  /** 详细程度：brief 极简速览 / standard 标准精读 / deep 深度拆解。 */
  detail: AiPromptDetail;
  /** 输出格式：structured 分点结构 / prose 连贯段落 / tldr 先结论后要点。 */
  format: AiPromptFormat;
  /** 讲解风格：concise 精炼直白 / intuitive 通俗多类比 / rigorous 严谨偏推导。 */
  tone: AiPromptTone;
  /** 可选学科角色标签（≤ 40 字，服务端会消毒）；空串表示按论文内容自动匹配。 */
  domain: string;
}

export const AI_MODE_LABEL: Record<AiMode, string> = {
  explain: '解释这段话',
  walkthrough: '逐步讲解原理',
  formula: '解释数学公式',
  translate: '翻译为中文',
  ask: '自由提问',
  summarize: '生成摘要卡',
  draft: '整理笔记草稿',
};

/**
 * The reader's own note attached to a passage, for draft mode only.
 *
 * The passage stays the citation anchor; the note is what the reader wrote about it and never
 * becomes quotable material — the service carries it beside the paper block, not inside it.
 */
export interface AiDraftNote {
  passageId: string;
  note: string;
}

/** One block of原文 the model is allowed to rely on. Exactly one is the reader's selection. */
export interface AiPassage {
  id: string;
  page: number;
  text: string;
  selection: boolean;
}

export interface AiHistoryTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface AiPaperRef {
  id: string;
  title: string;
  page: number;
  pdfSha256: string;
}

/**
 * What the request's paper material covers.
 *
 * `selection` — the reader selected text; `page` — they are asking about the page they read;
 * `document` — the whole paper was extracted locally and attached page by page. The distinction
 * changes how the material is described to the model; citation rules are identical.
 */
export type AiScope = 'selection' | 'page' | 'document';

/** How much of the paper actually travelled with a document-scope request. */
export interface AiDocumentScope {
  pagesSent: number;
  pagesTotal: number;
  charsSent: number;
  /** True when the length cap (or the passage cap) left some pages behind. */
  truncated: boolean;
  /**
   * Client-side detail for the disclosure, set only when the request was assembled by
   * question-keyword recall (a long document where sequential pages would have crowded out
   * the ones the question is actually about). The service drops this field.
   */
  recallPages?: number;
  /** Pages around the reader's current page that recall keeps regardless of the question. */
  neighborhoodPages?: number;
}

export interface AiAskRequest {
  mode: AiMode;
  question: string;
  paper: AiPaperRef;
  passages: AiPassage[];
  history?: AiHistoryTurn[];
  /** Draft mode only: the reader's own notes, each pinned to the passage it belongs to. */
  draftNotes?: AiDraftNote[];
  /** What the reader's own layout check found, stated as a measurement rather than a guess. */
  layoutNotice?: string | null;
  scope?: AiScope;
  /**
   * 允许模型先补一小节领域前置知识（「前置知识补充」），再回答问题本身。
   * 默认 false：回答严格依据论文原文，与既有契约逐字兼容。
   */
  includePrerequisites?: boolean;
  /**
   * 本档请求的思考程度。缺省跟随服务配置；`none` 关闭思考，其余档位依次加深。
   * 只有声明了思考模式的服务会真正用到它。
   */
  reasoningEffort?: AiReasoningEffort;
  /**
   * 本档请求的回复偏好（语言/详细程度/格式/风格/领域视角）。缺省由服务补默认值；
   * 字段值经过服务端白名单校验，非法枚举返回 400。
   */
  promptPrefs?: AiPromptPrefs;
  /**
   * Client-side bookkeeping for the disclosure. The service normalises the request and drops
   * this field; it is never part of the prompt.
   */
  document?: AiDocumentScope;
}

/** A citation that survived the service's check: the page came from our own record. */
export interface AiCitation {
  n: number;
  passageId: string;
  page: number;
  quote: string;
  selection: boolean;
}

/**
 * How the model's output came back.
 *
 * The service decides this, not the interface, because only the service sees the raw reply.
 * `provider-error` is never attached to an answer — it is the status of a call that produced no
 * output at all — but it belongs to the same vocabulary so there is one list to reason about.
 */
export type AiOutputStatus = 'valid' | 'recovered' | 'malformed' | 'incomplete' | 'provider-error';

/**
 * Numbers and enums about one reply: lengths, counts, the provider's own stop reason.
 *
 * Nothing here is paper text, prompt text or a credential, which is what makes it safe to show
 * behind a disclosure the reader has to open.
 */
export interface AiDiagnostics {
  rawChars: number;
  /** Which parsing rule produced the answer, or null when the contract was followed. */
  recovery: string | null;
  citationEntries: number;
  citationsAccepted: number;
  citationsRejected: number;
  finishReason: string | null;
  truncated: boolean;
}

export interface AiAnswer {
  provider: string;
  providerLabel: string;
  model: string;
  /** True when the answer came from a paid service, so the interface can say so. */
  online: boolean;
  mode: AiMode;
  /** How the reply was read; the panel's wording depends on it. */
  status: AiOutputStatus;
  answer: string;
  /** The model's own claim about whether the text it was given sufficed. Null when unknown. */
  groundedInText: boolean | null;
  citations: AiCitation[];
  warnings: string[];
  diagnostics: AiDiagnostics | null;
  usage: AiUsage | null;
}

/**
 * What the call cost, as the provider reported it.
 *
 * `reasoningTokens` is a subset of `completionTokens`, not an addition to it: in thinking mode
 * the reasoning comes out of the same generation budget as the answer.
 */
export interface AiUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  reasoningTokens?: number | null;
  cachedPromptTokens?: number | null;
}

export type AiFailureKind =
  | 'offline'
  | 'timeout'
  | 'cancelled'
  | 'busy'
  | 'rate-limit'
  /** The account is out of credit: waiting will not help. */
  | 'insufficient-balance'
  /** The service itself rejected the parameters we built — a defect on our side, not the reader's. */
  | 'invalid-request'
  /** Generation stopped early (usually the token budget, which thinking spends from too). */
  | 'incomplete'
  | 'auth'
  | 'upstream'
  | 'bad-request'
  /** The session's own spending cap was reached before the call was made. */
  | 'budget-exceeded'
  | 'unknown';

export interface AiFailure {
  kind: AiFailureKind;
  message: string;
}

export interface AiBudget {
  /** Attempts allowed in this service session, including failed ones. */
  requests: number;
  /** Generation ceiling per call, reasoning included. */
  tokensPerRequest: number;
  /** Upper-bound prompt-plus-completion tokens for the whole session. */
  tokensPerSession: number;
}

/**
 * What this service process has spent so far.
 *
 * `exactTokens` is false when the provider omitted usage, or when a request was sent but failed
 * without returning usage; the reservation's upper bound is recorded instead, and
 * `estimatedRequests` counts how many calls contributed such an estimate. `estimatedCostCny` is
 * an estimate from the price table, not a bill; `costKnown` is false when the model has no price
 * row at all, in which case the estimate is unreliable.
 */
export interface AiUsageTotals {
  requests: number;
  promptTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  estimatedCostCny: number;
  costKnown: boolean;
  unknownCostRequests: number;
  exactTokens: boolean;
  /** Calls whose token figures include a conservative bound rather than a reported usage. */
  estimatedRequests: number;
}

export interface AiPricing {
  model: string;
  known: boolean;
  currency: string;
  asOf: string;
  source: string;
  basis?: string;
  usdCny?: number;
  perMillionUsd?: {
    inputCacheHit: number;
    inputCacheMiss: number;
    output: number;
  };
  note: string;
}

export interface AiHealth {
  ok: boolean;
  provider: string;
  label: string;
  model: string;
  /** Identifies this service process; changes on every restart. */
  instanceId?: string;
  /** What the provider will spend per call, in its own terms; null for the offline provider. */
  reasoning: string | null;
  /**
   * The service's configured default reasoning effort, and the values the ask panel may pick
   * for one request. Present together; the panel hides the switch when the provider has no
   * thinking mode (`reasoning === null`).
   */
  reasoningEffort?: string;
  reasoningEfforts?: readonly string[];
  online: boolean;
  budget?: AiBudget;
  usage?: AiUsageTotals;
  pricing?: AiPricing;
  limits: {
    passages: number;
    passageChars: number;
    totalContextChars: number;
    questionChars: number;
    requestsPerMinute: number;
    /** The generation ceiling in force, reasoning included. */
    answerTokens: number;
  };
}
