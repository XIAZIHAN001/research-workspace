import {
  AlignLeft,
  ArrowUp,
  BookOpenCheck,
  Brain,
  Check,
  ChevronDown,
  Copy,
  Lightbulb,
  Library,
  Loader2,
  Sparkles,
  TriangleAlert,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { describeContext, PASSAGE_IDS } from '../../services/ai/context';
import { isByokActive, loadByok } from '../../services/ai/byok';
import { segmentAnswer } from '../../services/ai/render';
import {
  AI_MODE_LABEL,
  type AiAnswer,
  type AiCitation,
  type AiHealth,
  type AiPromptDetail,
  type AiReasoningEffort,
} from '../../services/ai/types';
import { providerDisplayLabel } from '../ai/providerLabel';
import { AiMath } from './AiMath';
import { prefersReducedMotion, useAnswerReveal } from './useAnswerReveal';
import type { AiSession, AiTurn } from './useAiReading';
import type { BriefProgress } from './useKnowledgeBrief';

/** The passages that restate what the reader is looking at; document pages are the rest. */
const PRIMARY_PASSAGE_IDS: readonly string[] = Object.values(PASSAGE_IDS);

interface AiPanelProps {
  session: AiSession | null;
  busy: boolean;
  /** Null until the local service has been asked; the panel says so rather than guessing. */
  health: AiHealth | null;
  /** The page the reader is on now, used when there is no conversation yet. */
  currentPage: number;
  /** Starts a conversation about the page rather than about a selection. */
  onAskAboutPage: (question: string) => void;
  onFollowUp: (question: string) => void;
  onRetry: () => void;
  onCancel: () => void;
  onClear: () => void;
  /** False for a whole-page conversation: a note has to be anchored to text. */
  canSaveNote: boolean;
  onSaveNote: (turn: AiTurn) => void;
  onJumpToCitation: (citation: AiCitation) => void;
  onClose: () => void;
  /**
   * True once the whole paper's text has been extracted locally.
   *
   * The panel says what will be sent before the first question, and "the page" and "the whole
   * paper" are different promises. Optional so an embedder without extraction still renders.
   */
  documentReady?: boolean;
  /**
   * The paper's knowledge brief, when one has been generated.
   *
   * `fresh` is false when the PDF was replaced after the brief was written; a stale brief is
   * never sent, and the row says so instead of pretending the background is current.
   */
  brief?: { fresh: boolean; createdAt: number };
  /** The generation run's progress; present whenever the reader can generate or update. */
  briefProgress?: BriefProgress;
  /** False while the paper's text is still being extracted, so generation cannot start yet. */
  briefStartable?: boolean;
  /** True on an online provider, so the row can say the run costs money before it starts. */
  briefOnline?: boolean;
  onGenerateBrief?: () => void;
  onCancelBrief?: () => void;
  /**
   * 「补前置知识」开关：开启后回答前先用 2–4 句补全论文默认读者懂、但正文未展开的
   * 领域前置概念。默认关闭，行为与旧契约一致；偏好由父层持久化。
   */
  includePrerequisites?: boolean;
  onTogglePrerequisites?: () => void;
  /**
   * 「思考程度」档位：undefined 表示跟随服务自己的配置。仅在服务声明了思考模式时
   * 显示切换；档位与默认值都来自服务的 health。
   */
  reasoningEffort?: AiReasoningEffort;
  onReasoningEffort?: (next: AiReasoningEffort | undefined) => void;
  /**
   * 本会话生效的详细程度（面板快捷切换的临时覆盖，或全局偏好）。undefined 表示跟随服务默认。
   */
  detail?: AiPromptDetail;
  onDetailChange?: (next: AiPromptDetail) => void;
}

const MAX_QUESTION = 1000;

/** 详细程度档位：菜单选项与触发器共用一套文案。 */
const DETAIL_OPTIONS: readonly { value: AiPromptDetail; label: string; title: string }[] = [
  { value: 'brief', label: '极简', title: '速览：直给核心结论，每个要点 1–2 句' },
  { value: 'standard', label: '标准', title: '标准精读：结构完整，详略得当' },
  { value: 'deep', label: '深度', title: '深度拆解：展开原理推导、隐含前提与设计权衡' },
];

/**
 * Composer 操作栏里的一个胶囊下拉。
 *
 * 触发器标明它调节的是什么（`name`，如「思考」「详细」）与当前取值；菜单向上弹出
 * （Composer 在面板最底部，向下弹会被视口裁掉），点击外部或 Esc 关闭。
 * 档位文案由调用方传入——思考档位直接展示提供方 API 的原生取值，不做转译。
 */
function ComposerMenu({
  icon,
  name,
  ariaLabel,
  options,
  activeValue,
  onSelect,
}: {
  icon: ReactNode;
  /** 触发器上标出的调节项名称，如「思考」「详细」。 */
  name: string;
  ariaLabel: string;
  options: readonly { value: string; label: string; title?: string }[];
  activeValue: string | null;
  onSelect: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement | null>(null);
  const active = options.find((option) => option.value === activeValue);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent): void => {
      if (root.current !== null && !root.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="ai-menu-anchor" ref={root}>
      <button
        type="button"
        className="ai-composer-trigger"
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        title={`${ariaLabel}：当前 ${active?.label ?? '—'}`}
        onClick={() => {
          setOpen(!open);
        }}
      >
        {icon}
        <span className="ai-composer-trigger-name">{name}</span>
        <span className="ai-composer-trigger-value">{active?.label ?? '—'}</span>
        <ChevronDown size={11} aria-hidden="true" />
      </button>
      {open && (
        <div className="ai-composer-menu" role="menu" aria-label={ariaLabel}>
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              role="menuitemradio"
              aria-checked={option.value === activeValue}
              title={option.title}
              onClick={() => {
                onSelect(option.value);
                setOpen(false);
              }}
            >
              <span>{option.label}</span>
              {option.value === activeValue && <Check size={13} aria-hidden="true" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The one-row status of the paper's knowledge brief.
 *
 * Every state is one quiet line with one action: nothing generated says so and offers to
 * generate; a run in flight shows the block counter and offers to cancel; a finished brief
 * shows its date and offers to update. A stale brief (the PDF was replaced) is labelled as
 * such — the row never presents out-of-date context as current.
 */
function BriefRow({
  brief,
  progress,
  startable,
  online,
  onGenerate,
  onCancel,
}: {
  brief?: { fresh: boolean; createdAt: number };
  progress?: BriefProgress;
  startable: boolean;
  online: boolean;
  onGenerate?: () => void;
  onCancel?: () => void;
}) {
  if (onGenerate === undefined) return null;
  const running = progress?.phase === 'running';

  const { status, action } = ((): { status: string; action: string | null } => {
    if (running) {
      return {
        status: `正在生成 ${String(progress?.done ?? 0)}/${String(progress?.total ?? 0)}`,
        action: '取消',
      };
    }
    if (brief !== undefined && brief.fresh) {
      return {
        status: `已生成 ${new Date(brief.createdAt).toLocaleDateString('zh-Hans-CN')}`,
        action: '更新',
      };
    }
    if (brief !== undefined) {
      return { status: 'PDF 已更换，背景需要重新生成', action: '重新生成' };
    }
    return startable
      ? { status: '未生成', action: '生成' }
      : { status: '等待论文文字提取…', action: null };
  })();

  const hint = !online
    ? '本地模拟，不产生费用'
    : running
      ? '在线生成中，可能产生费用'
      : '在线生成，可能产生费用';

  return (
    <div className="ai-brief" data-state={running ? 'running' : 'idle'}>
      <Library size={13} aria-hidden="true" />
      <span className="ai-brief-status">{status}</span>
      <span className="ai-brief-hint">{hint}</span>
      {action !== null && (
        <button
          type="button"
          className="btn btn-quiet"
          onClick={() => {
            if (running) onCancel?.();
            else onGenerate();
          }}
        >
          {running && <Loader2 size={12} className="spin" aria-hidden="true" />}
          {action}
        </button>
      )}
      {progress?.phase === 'error' && progress.notice !== null && (
        <p className="ai-brief-error" role="alert">
          {progress.notice}
        </p>
      )}
    </div>
  );
}

/**
 * The openers offered before a conversation exists.
 *
 * They are questions, not modes: each one produces a normal answer with normal citation
 * checking. Once the paper's text has been extracted the whole document is attached first, so
 * "this page" is a starting point rather than the only thing the model has seen.
 */
const OPENERS: readonly { label: string; question: string }[] = [
  {
    label: '这一页讲了什么',
    question: '用几句话说明这一页在讲什么，以及它在整篇论文里的位置。',
  },
  {
    label: '核心方法是什么',
    question: '这一页提出的核心方法或结论是什么？关键步骤有哪些？',
  },
  {
    label: '哪里容易卡住',
    question: '这一页里哪些地方最容易让读者卡住？分别简要说明为什么。',
  },
];

/** Renders an answer as text, mathematics and verified citations. */
function AnswerBody({
  answer,
  citations,
  onJump,
  animate,
  onRevealed,
  onGrow,
}: {
  answer: string;
  citations: AiCitation[];
  onJump: (citation: AiCitation) => void;
  /** True for an answer that has just arrived: it is written out rather than dropped in. */
  animate: boolean;
  onRevealed: () => void;
  onGrow: () => void;
}) {
  const reveal = useAnswerReveal(answer, animate, onGrow);
  const paragraphs = segmentAnswer(reveal.text, citations);

  // The turn's own notes, actions and citations wait for the text: they hang off an answer the
  // reader has not finished receiving yet.
  const typing = reveal.typing;
  useEffect(() => {
    if (animate && !typing) onRevealed();
  }, [animate, typing, onRevealed]);

  return (
    <>
      <div className="ai-answer-body">
        {paragraphs.map((paragraph, index) => (
          // Paragraphs have no identity of their own; the index is the paragraph's position and
          // never changes for a given answer, which is the whole of what the key needs to be.
          <p key={index}>
            {paragraph.pieces.map((piece, position) => {
              if (piece.kind === 'math') {
                return <AiMath key={position} latex={piece.latex} display={piece.display} />;
              }
              if (piece.kind === 'text') {
                // 模型的 `**加粗**` 强调渲染为 <strong>；普通文本保持 span。
                return piece.bold === true ? (
                  <strong key={position}>{piece.text}</strong>
                ) : (
                  <span key={position}>{piece.text}</span>
                );
              }
              return (
                <button
                  key={position}
                  type="button"
                  className="ai-citation"
                  title={`第 ${String(piece.citation.page)} 页：${piece.citation.quote}`}
                  onClick={() => {
                    onJump(piece.citation);
                  }}
                >
                  {/* 只有编号：正文里「[11] 第 12 页」一整枚徽章会把句子割得七零八落，
                      也经常在自己内部换行。页码在提示框与下方引用列表里。 */}
                  [{piece.citation.n}]
                </button>
              );
            })}
          </p>
        ))}
      </div>
      {typing && (
        <div className="ai-typing">
          <span className="ai-caret" aria-hidden="true" />
          {/* Nobody should have to wait for an animation to read. */}
          <button type="button" className="btn btn-quiet" onClick={reveal.skip}>
            跳过
          </button>
        </div>
      )}
    </>
  );
}

/**
 * The answer body, or a plain statement that there is none.
 *
 * An empty answer can arrive several ways — the model thought until the budget ran out, or
 * returned JSON without an `answer` field — and in every one of them an empty box would look
 * like a panel that failed to load. This says what happened instead.
 */
function AnswerOrNothing({
  answer,
  citations,
  onJump,
  animate,
  onRevealed,
  onGrow,
}: {
  answer: string;
  citations: AiCitation[];
  onJump: (citation: AiCitation) => void;
  animate: boolean;
  onRevealed: () => void;
  onGrow: () => void;
}) {
  if (answer.trim() === '') {
    return <p className="ai-warn">这次没有得到可显示的回答正文。</p>;
  }
  return (
    <AnswerBody
      answer={answer}
      citations={citations}
      onJump={onJump}
      animate={animate}
      onRevealed={onRevealed}
      onGrow={onGrow}
    />
  );
}

/**
 * Whatever can be shown of one answer, or a plain statement that nothing can.
 *
 * A reply the service could not read is not shown at all — not as JSON, not as its protocol
 * fields, not as escaped text. The reader gets a sentence saying so and a manual retry; the raw
 * output stays on the service, where it is a diagnostic rather than an answer.
 */
function AnswerSurface({
  answer,
  onJump,
  onRetry,
  animate,
  onRevealed,
  onGrow,
}: {
  answer: AiAnswer;
  onJump: (citation: AiCitation) => void;
  onRetry: () => void;
  animate: boolean;
  onRevealed: () => void;
  onGrow: () => void;
}) {
  if (answer.status === 'malformed') {
    return (
      <div className="ai-failure" role="alert">
        <p>
          模型这次返回的内容没法还原成回答：它不是一段可以直接读的文字，也没有可用的正文。原始输出没有显示出来。
        </p>
        <button type="button" className="btn" onClick={onRetry}>
          重试
        </button>
      </div>
    );
  }
  return (
    <AnswerOrNothing
      answer={answer.answer}
      citations={answer.citations}
      onJump={onJump}
      animate={animate}
      onRevealed={onRevealed}
      onGrow={onGrow}
    />
  );
}

/**
 * The things worth saying about an answer that are not its text.
 *
 * Kept in one place so the translation layout and the ordinary one say the same things: a reply
 * that was cut off, a reply with no citable block, and — whenever there is mathematics in it —
 * the reminder that the formula is the model's own typesetting and not something extracted from
 * the PDF.
 */
function AnswerStatusNotes({ answer }: { answer: AiAnswer }) {
  return (
    <>
      {answer.status === 'incomplete' && (
        <p className="ai-warn" role="status">
          <TriangleAlert size={13} aria-hidden="true" />
          模型没有写完就停了，下面是已经生成的部分。它不完整，不要把它当成完整的回答。
        </p>
      )}
      {answer.status === 'recovered' && answer.diagnostics?.recovery === 'prose' && (
        <p className="ai-warn">
          <TriangleAlert size={13} aria-hidden="true" />
          这次模型没有给出引用块，所以没有可校验的引用；回答正文照常显示。
        </p>
      )}
    </>
  );
}

/** How each recovery rule is named to a reader who opened the details. */
const RECOVERY_LABEL: Record<string, string> = {
  'escaped-envelope': '按转义结构还原',
  'field-salvage': '逐字段还原',
  'legacy-json': '旧格式 JSON',
  'sentinel-broken-block': '引用块无法解析',
  'sentinel-no-block': '没有引用块',
  prose: '没有引用块',
};

const STATUS_LABEL: Record<AiAnswer['status'], string> = {
  valid: '按约定返回',
  recovered: '已还原',
  malformed: '无法还原',
  incomplete: '被截断',
  'provider-error': '请求失败',
};

function finishReasonLabel(reason: string | null): string {
  if (reason === null) return '未提供';
  if (reason === 'stop') return '正常结束';
  if (reason === 'length') return '达到长度上限';
  if (reason === 'insufficient_system_resource') return '模型服务资源不足';
  if (reason === 'aborted') return '被中断';
  if (reason === 'content_filter') return '被内容策略拦截';
  return reason;
}

/**
 * The reply's own statistics, behind a disclosure the reader has to open.
 *
 * Numbers and enums only — no prompt, no paper text, no model output — so opening this cannot
 * leak anything the reader was not already looking at.
 */
function Diagnostics({ answer }: { answer: AiAnswer }) {
  const diagnostics = answer.diagnostics;
  // Tolerated rather than assumed: an older service process does not send this, and a stale
  // process is exactly the situation the details are meant to help diagnose.
  if (diagnostics === null || diagnostics === undefined) return null;
  return (
    <details className="ai-diagnostics">
      <summary>技术细节</summary>
      <dl>
        <dt>解析状态</dt>
        <dd>
          {STATUS_LABEL[answer.status] ?? answer.status}
          {/* A reply that followed the contract has no recovery rule to name, and `sentinel`
              is our word for it, not the reader's. */}
          {answer.status === 'valid' || diagnostics.recovery === null
            ? ''
            : `（${RECOVERY_LABEL[diagnostics.recovery] ?? diagnostics.recovery}）`}
        </dd>
        <dt>结束原因</dt>
        <dd>{finishReasonLabel(diagnostics.finishReason)}</dd>
        <dt>返回长度</dt>
        <dd>{diagnostics.rawChars} 字符</dd>
        <dt>引用</dt>
        <dd>
          {diagnostics.citationEntries} 条，通过 {diagnostics.citationsAccepted}，丢弃{' '}
          {diagnostics.citationsRejected}
        </dd>
      </dl>
    </details>
  );
}

/**
 * What the assistant is doing while the request is out.
 *
 * The service answers in one piece, so there is no reasoning stream to show — and inventing
 * one would be worse than showing nothing. These are the local stages of the exchange itself,
 * named plainly, holding at the last one until the answer arrives. The sparkle mark carries
 * the animation; the stages say what is happening, so the card is not just motion.
 */
const THINKING_STAGES = [
  '读取这一页的原文',
  '梳理问题与上下文',
  '组织回答的要点',
  '核对引用与措辞',
] as const;

function ThinkingChain({ onCancel }: { onCancel: () => void }) {
  const [stage, setStage] = useState(0);

  useEffect(() => {
    // The last stage is held rather than looped: a progress card that jumps back to the start
    // reads as a stalled job, which is exactly the impression this card exists to avoid.
    const timer = window.setInterval(() => {
      setStage((current) => Math.min(current + 1, THINKING_STAGES.length - 1));
    }, 1700);
    return () => {
      window.clearInterval(timer);
    };
  }, []);

  return (
    <div className="ai-thinking" role="status" aria-live="polite">
      <span className="ai-thinking-mark" aria-hidden="true">
        <Sparkles size={16} />
        <i className="ai-orbit ai-orbit-a" />
        <i className="ai-orbit ai-orbit-b" />
      </span>
      <div className="ai-thinking-copy">
        <p className="ai-thinking-stage" key={stage}>
          {THINKING_STAGES[stage]}
          <span className="ai-thinking-dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
        </p>
        <span className="ai-thinking-track" aria-hidden="true">
          <i style={{ width: `${((stage + 1) / THINKING_STAGES.length) * 100}%` }} />
        </span>
      </div>
      <button type="button" className="btn btn-quiet" onClick={onCancel}>
        取消
      </button>
    </div>
  );
}

export function AiPanel({
  session,
  busy,
  health,
  onAskAboutPage,
  onFollowUp,
  onRetry,
  onCancel,
  onClear,
  canSaveNote,
  onSaveNote,
  onJumpToCitation,
  onClose,
  brief,
  briefProgress,
  briefStartable = false,
  briefOnline = false,
  onGenerateBrief,
  onCancelBrief,
  includePrerequisites = false,
  onTogglePrerequisites,
  reasoningEffort,
  onReasoningEffort,
  detail,
  onDetailChange,
}: AiPanelProps) {
  const [question, setQuestion] = useState('');
  const [showRange, setShowRange] = useState(false);
  const [showTranslation, setShowTranslation] = useState(true);
  const [saved, setSaved] = useState<number | null>(null);
  /**
   * The answer whose reveal has finished.
   *
   * Compared by identity rather than by turn: a retry replaces the answer at the same position,
   * and it has to be written out again rather than inheriting the previous run's finished state.
   * Seeded from whatever the panel opens with, so reopening a conversation does not replay it.
   */
  const [revealedAnswer, setRevealedAnswer] = useState<AiAnswer | null>(
    () => session?.turns.at(-1)?.answer ?? null,
  );
  const bottom = useRef<HTMLDivElement | null>(null);
  /** False once the reader scrolls up, so the typewriter does not drag them back down. */
  const stickToBottom = useRef(true);

  const lastIndex = session === null ? -1 : session.turns.length - 1;
  const lastAnswer = session === null ? null : (session.turns.at(-1)?.answer ?? null);

  const markRevealed = useCallback(
    (index: number, answer: AiAnswer) => {
      if (index !== lastIndex) return;
      setRevealedAnswer((current) => (current === answer ? current : answer));
    },
    [lastIndex],
  );

  /** A malformed or empty reply has no text to write out; it is shown at once. */
  const readable = (answer: AiAnswer): boolean =>
    answer.status !== 'malformed' && answer.answer.trim() !== '';

  const animates = (index: number, answer: AiAnswer): boolean =>
    index === lastIndex && answer !== revealedAnswer && readable(answer) && !prefersReducedMotion();

  /** Finished turns show their notes, citations and actions; a turn still typing does not. */
  const finished = (answer: AiAnswer | null): boolean => {
    if (answer === null || answer !== lastAnswer) return true;
    if (!readable(answer) || prefersReducedMotion()) return true;
    return answer === revealedAnswer;
  };

  /**
   * Keeps a growing answer in view while it writes, unless the reader has scrolled away.
   * Yanking somebody back down mid-read is worse than a few extra lines below the fold.
   *
   * This runs on every animation frame while the answer is being written out, so it moves the
   * scroll container directly. `scrollIntoView` recomputes every scrollable ancestor and
   * re-runs scroll anchoring each time, which is what made the typewriter visibly stutter.
   */
  const growBottom = useCallback(() => {
    if (!stickToBottom.current) return;
    const area = bottom.current?.parentElement;
    if (area === null || area === undefined) return;
    area.scrollTop = area.scrollHeight;
  }, []);

  // A new answer is the thing the reader is waiting for; keep it in view.
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [session?.turns.length, busy]);

  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  // 一到四行自动撑高：每次内容变化先放回 auto 再量 scrollHeight，封顶后交给滚动。
  useEffect(() => {
    const area = inputRef.current;
    if (area === null) return;
    area.style.height = 'auto';
    area.style.height = `${String(Math.min(area.scrollHeight, 92))}px`;
  }, [question]);

  const submitQuestion = (): void => {
    const trimmed = question.trim();
    // With no conversation yet, the first question is about the page — the assistant is not
    // something the reader has to unlock by selecting text first.
    if (trimmed === '' || busy) return;
    setQuestion('');
    if (session === null) onAskAboutPage(trimmed);
    else onFollowUp(trimmed);
  };

  /** Openers for a reader who has just opened the panel and is not sure what to ask. */
  const QUICK = OPENERS;

  // 公开演示的 BYOK：访客自带 Key 时，状态行如实标出（而不是显示服务器的 mock）。
  const byokConfig = isByokActive() ? loadByok() : null;
  const providerNote =
    byokConfig !== null
      ? `自带 Key · ${byokConfig.model}`
      : health === null
        ? '未连接'
        : health.online
          ? `在线 · ${health.model}`
          : '本地模拟';
  const providerDetail =
    byokConfig !== null
      ? `自带 Key 模式：调用经服务转发到 ${byokConfig.baseUrl}（你的 Key 仅保存在本浏览器，服务不保存）。`
      : health === null
        ? '还没有连上本地 AI 服务（npm run ai:serve）。'
        : health.online
          ? `在线模式：${health.model}${health.reasoning === null ? '' : ` · ${health.reasoning}`}，会调用在线模型，可能产生费用。`
          : '本地模拟：不会发起任何在线调用。';

  // 思考程度只在服务真的有思考模式时出现；档位列表与服务默认值都来自 health。
  const effortOptions =
    health?.reasoning != null && onReasoningEffort !== undefined
      ? (health.reasoningEfforts ?? ['none', 'low', 'high', 'max'])
      : null;
  const activeEffort = reasoningEffort ?? health?.reasoningEffort ?? null;

  return (
    <aside className="ai-panel" aria-label="AI 精读助手">
      {/* 顶部单行：左侧状态点与模型名，右侧清空/关闭。面板标签条上已有「AI 助手」，
          面板内不再重复一个二级标题。 */}
      <div className="ai-head">
        <p className="ai-provider" data-online={health?.online === true} title={providerDetail}>
          {providerNote}
        </p>
        <div className="ai-head-actions">
          {session !== null && (
            <button type="button" className="ai-head-clear" onClick={onClear}>
              清空
            </button>
          )}
          <button type="button" className="icon-btn" aria-label="关闭 AI 面板" onClick={onClose}>
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      </div>

      <BriefRow
        brief={brief}
        progress={briefProgress}
        startable={briefStartable}
        online={briefOnline}
        onGenerate={onGenerateBrief}
        onCancel={onCancelBrief}
      />

      {session === null ? (
        <div className="ai-scroll">
          <div className="ai-quick" role="group" aria-label="可以这样问">
            {QUICK.map((entry) => (
              <button
                key={entry.label}
                type="button"
                className="chip"
                onClick={() => {
                  onAskAboutPage(entry.question);
                }}
              >
                {entry.label}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div
          className="ai-scroll"
          onScroll={(event) => {
            const area = event.currentTarget;
            stickToBottom.current = area.scrollHeight - area.scrollTop - area.clientHeight < 48;
          }}
        >
          <section className="ai-source" aria-label="本次的原文范围">
            <button
              type="button"
              className="ai-range-toggle"
              aria-expanded={showRange}
              onClick={() => {
                setShowRange((value) => !value);
              }}
            >
              第 {session.source.page} 页
              {session.source.anchor === null
                ? '整页'
                : `，选中 ${String(session.source.anchor.quote.length)} 字`}
              {session.turns[0]?.request.scope === 'document' && '（整篇论文）'} —— 查看会发送的范围
            </button>
            {/* Said before anything is sent, not buried inside the disclosure: if the selection
                is a formula broken into single glyphs, the reader should know that the model is
                about to be handed the fragments. */}
            {session.source.fragmentation?.notice != null && (
              <p className="ai-warn ai-source-warn">
                <TriangleAlert size={13} aria-hidden="true" />
                {session.source.fragmentation.notice}
              </p>
            )}
            {showRange && (
              <div className="ai-range">
                {session.turns[0] !== undefined && (
                  <p className="ai-range-summary">{describeContext(session.turns[0].request)}</p>
                )}
                {session.turns[0]?.request.layoutNotice != null && (
                  <p className="ai-warn">
                    <TriangleAlert size={13} aria-hidden="true" />
                    {session.turns[0].request.layoutNotice}
                  </p>
                )}
                {session.turns[0]?.request.scope === 'document' && (
                  <p className="ai-range-note">
                    整篇论文已按页发送
                    {session.turns[0].request.document != null
                      ? `（${String(session.turns[0].request.document.pagesSent)}/${String(session.turns[0].request.document.pagesTotal)} 页${session.turns[0].request.document.truncated ? '，超长部分未发送' : ''}）`
                      : ''}
                    ；这里只展开提问所依据的原文，引用会标出页码。
                  </p>
                )}
                {session.turns[0]?.request.passages
                  .filter(
                    (passage) =>
                      session.turns[0]?.request.scope !== 'document' ||
                      PRIMARY_PASSAGE_IDS.includes(passage.id),
                  )
                  .map((passage) => (
                    <div key={passage.id} className="ai-range-part">
                      <span className="ai-range-label">
                        {passage.id === PASSAGE_IDS.brief
                          ? '全文知识背景'
                          : passage.id === PASSAGE_IDS.selection
                            ? '选中的原文'
                            : passage.id === PASSAGE_IDS.page
                              ? '这一页的原文'
                              : passage.id === PASSAGE_IDS.before
                                ? '同页上文'
                                : passage.id === PASSAGE_IDS.after
                                  ? '同页下文'
                                  : `第 ${String(passage.page)} 页`}
                      </span>
                      <p>{passage.text}</p>
                    </div>
                  ))}
              </div>
            )}
          </section>

          {session.turns.map((turn, index) => {
            const answer = turn.answer;
            return (
              <section
                // A turn is identified by its position in this session, which never changes.
                key={index}
                className="ai-turn"
                data-turn={index}
              >
                <p className="ai-turn-mode">{AI_MODE_LABEL[turn.mode]}</p>

                {index > 0 && turn.question !== '' && (
                  <p className="ai-question">{turn.question}</p>
                )}

                {turn.mode === 'translate' && turn.answer !== null && (
                  <div className="ai-parallel">
                    <div className="ai-original">
                      <span className="ai-range-label">英文原文</span>
                      <p>{session.source.anchor?.quote ?? ''}</p>
                    </div>
                    <div className="ai-translation" data-hidden={!showTranslation}>
                      <div className="ai-translation-head">
                        <span className="ai-range-label">中文译文</span>
                        <button
                          type="button"
                          className="btn btn-quiet"
                          aria-pressed={showTranslation}
                          onClick={() => {
                            setShowTranslation((value) => !value);
                          }}
                        >
                          {showTranslation ? '隐藏译文' : '显示译文'}
                        </button>
                      </div>
                      {showTranslation && (
                        <AnswerSurface
                          answer={turn.answer}
                          onJump={onJumpToCitation}
                          onRetry={onRetry}
                          animate={answer !== null && animates(index, answer)}
                          onRevealed={() => {
                            if (answer !== null) markRevealed(index, answer);
                          }}
                          onGrow={growBottom}
                        />
                      )}
                    </div>
                  </div>
                )}

                {turn.answer !== null && turn.mode !== 'translate' && (
                  <AnswerSurface
                    answer={turn.answer}
                    onJump={onJumpToCitation}
                    onRetry={onRetry}
                    animate={answer !== null && animates(index, answer)}
                    onRevealed={() => {
                      if (answer !== null) markRevealed(index, answer);
                    }}
                    onGrow={growBottom}
                  />
                )}

                {turn.answer !== null && finished(turn.answer) && (
                  <AnswerStatusNotes answer={turn.answer} />
                )}

                {turn.answer !== null && finished(turn.answer) && (
                  <>
                    {turn.answer.groundedInText === false && (
                      <p className="ai-warn" role="status">
                        <TriangleAlert size={13} aria-hidden="true" />
                        模型自己认为提供的原文不足以完整回答这个问题。这是它的自述，不是被核对过的事实，
                        请注意分辨哪些是补充内容。
                      </p>
                    )}
                    {turn.answer.warnings.map((warning) => (
                      <p className="ai-warn" key={warning}>
                        <TriangleAlert size={13} aria-hidden="true" />
                        {warning}
                      </p>
                    ))}
                    <Diagnostics answer={turn.answer} />
                    <p className="ai-foot">
                      出处：第 {session.source.page} 页 ·{' '}
                      {providerDisplayLabel(turn.answer.providerLabel)}
                      {turn.answer.usage?.completionTokens != null &&
                        ` · 输出 ${String(turn.answer.usage.completionTokens)} tokens`}
                      {turn.answer.usage?.reasoningTokens != null &&
                        `（其中推理 ${String(turn.answer.usage.reasoningTokens)}）`}
                    </p>
                    {/* Nothing to save or copy when there is no answer text to speak of. */}
                    {turn.answer.status !== 'malformed' && (
                      <div className="ai-turn-actions">
                        <button
                          type="button"
                          className="btn btn-quiet"
                          disabled={!canSaveNote}
                          title={
                            canSaveNote
                              ? undefined
                              : '整页提问没有可锚定的原文；选中一段再提问即可保存为笔记'
                          }
                          onClick={() => {
                            onSaveNote(turn);
                            setSaved(index);
                          }}
                        >
                          {saved === index ? (
                            <Check size={14} aria-hidden="true" />
                          ) : (
                            <BookOpenCheck size={14} aria-hidden="true" />
                          )}
                          {saved === index ? '已保存为笔记' : '保存为笔记'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-quiet"
                          onClick={() => {
                            void navigator.clipboard?.writeText(turn.answer?.answer ?? '');
                          }}
                        >
                          <Copy size={14} aria-hidden="true" />
                          复制
                        </button>
                      </div>
                    )}
                    {turn.answer.citations.length > 0 && (
                      <>
                        <ul className="ai-citations">
                          {turn.answer.citations.map((citation) => (
                            <li key={citation.n}>
                              <button
                                type="button"
                                onClick={() => {
                                  onJumpToCitation(citation);
                                }}
                              >
                                [{citation.n}] 第 {citation.page} 页
                              </button>
                              <span>{citation.quote}</span>
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                  </>
                )}

                {turn.failure !== null && (
                  <div className="ai-failure" role="alert">
                    <p>{turn.failure.message}</p>
                    <button type="button" className="btn" onClick={onRetry}>
                      重试
                    </button>
                  </div>
                )}
              </section>
            );
          })}

          {busy && <ThinkingChain onCancel={onCancel} />}
          <div ref={bottom} />
        </div>
      )}

      {/* 一体式 Composer：上半是无边框输入域（Enter 提问、Shift+Enter 换行），
          下半是单行紧凑操作栏——左侧思考/详细/前置，右侧圆形发送。 */}
      <div className="ai-composer">
        <textarea
          ref={inputRef}
          className="ai-composer-input"
          value={question}
          rows={1}
          maxLength={MAX_QUESTION}
          disabled={busy}
          aria-label={session === null ? '就这一页提问' : '继续追问'}
          placeholder={
            session === null
              ? '就这一页提个问题…'
              : session.source.anchor === null
                ? '就这一页继续追问…'
                : '就这段原文继续追问…'
          }
          onChange={(event) => {
            setQuestion(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              submitQuestion();
            }
          }}
        />
        <div className="ai-composer-bar">
          <div className="ai-composer-tools">
            {effortOptions !== null && onReasoningEffort !== undefined && (
              <ComposerMenu
                ariaLabel="思考强度"
                name="思考"
                icon={<Brain size={13} aria-hidden="true" />}
                options={effortOptions.map((value) => ({ value, label: value }))}
                activeValue={activeEffort}
                onSelect={(value) => {
                  onReasoningEffort(value as AiReasoningEffort);
                }}
              />
            )}
            {onDetailChange !== undefined && (
              <ComposerMenu
                ariaLabel="详细程度"
                name="详细"
                icon={<AlignLeft size={13} aria-hidden="true" />}
                options={DETAIL_OPTIONS.map(({ value, label, title }) => ({
                  value,
                  label,
                  title,
                }))}
                activeValue={detail ?? null}
                onSelect={(value) => {
                  onDetailChange(value as AiPromptDetail);
                }}
              />
            )}
            {onTogglePrerequisites !== undefined && (
              <button
                type="button"
                className="ai-composer-chip"
                aria-pressed={includePrerequisites}
                title="补前置知识：开启后先简明补充论文未展开的领域前置概念"
                onClick={onTogglePrerequisites}
              >
                <Lightbulb size={13} aria-hidden="true" />
                前置
              </button>
            )}
          </div>
          <button
            type="button"
            className="ai-composer-send"
            aria-label="提问"
            disabled={busy || question.trim() === ''}
            onClick={submitQuestion}
          >
            <ArrowUp size={15} aria-hidden="true" />
          </button>
        </div>
      </div>
    </aside>
  );
}
