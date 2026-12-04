import { useCallback, useEffect, useRef, useState } from 'react';
import { askAi, fetchAiHealth, type AiClientOptions } from '../../services/ai/client';
import { buildAskContext, buildHistory, type DocumentPageText } from '../../services/ai/context';
import type {
  AiAnswer,
  AiAskRequest,
  AiFailure,
  AiHistoryTurn,
  AiMode,
  AiPromptPrefs,
  AiReasoningEffort,
} from '../../services/ai/types';
import type { SelectionAnchor } from './selection';
import type { SelectionFragmentation } from './layout';

/**
 * One reading session's conversation with the assistant.
 *
 * The session is deliberately short-lived and deliberately not persisted. A conversation is
 * scratch work — the reader asks, reads, maybe asks again, and either saves the part that was
 * worth keeping as a note or closes the panel and moves on. Nothing here is written to storage,
 * so browsing twenty answers cannot quietly grow the workspace.
 *
 * A failure is a state of the session, not an exception: it leaves the reader's highlights,
 * notes and reading position exactly where they were, and the panel offers to try again.
 */

export interface AiSource {
  paperId: string;
  title: string;
  pdfSha256: string;
  /** The page this conversation is about. */
  page: number;
  /**
   * The reader's selection, or null when they asked about the page as a whole.
   *
   * A null anchor is a supported starting point, not a missing value: the assistant works
   * without a selection, and says plainly that it was given the page rather than the paper.
   */
  anchor: SelectionAnchor | null;
  /** The page's rendered text, so follow-ups can be built without re-reading the DOM. */
  pageText: string;
  /** The reader's own layout measurement, or null when there is nothing to report. */
  layoutNotice: string | null;
  /**
   * How broken up the selection was in the text layer. Measured once, at the moment of asking,
   * because that is when the rendered page it describes is still on screen.
   */
  fragmentation: SelectionFragmentation | null;
  /**
   * The whole paper's extracted text, page by page, when it is ready.
   *
   * This is what lets a question about one chapter be answered against the whole argument. It is
   * extracted once per document locally; empty means the paper's text layer could not be read, in
   * which case the request falls back to the current page alone.
   */
  documentPages: readonly DocumentPageText[];
  /**
   * The paper's pre-generated knowledge brief, when one exists and matches this file.
   *
   * Passed through to the context builder unchanged; a stale brief (the PDF was replaced) is
   * simply absent here, and the request falls back to page-level context.
   */
  knowledgeBrief?: string;
  /**
   * 核心被引文献的定向精要（紧凑文本），当论文上有一份与当前文件匹配的精要时提供。
   *
   * 与知识背景同样只做透传：过期精要（PDF 已更换）在这里就是缺席，请求退回页级上下文。
   */
  citedWorks?: string;
  /** 本次提问是否允许模型先补一小节领域前置知识。默认关闭，行为与旧契约一致。 */
  includePrerequisites?: boolean;
  /** 本次提问的思考程度；缺省跟随服务配置。 */
  reasoningEffort?: AiReasoningEffort;
  /** 本次提问的回复偏好（语言/详略/格式/风格/领域），由调用方合并好再传入。 */
  promptPrefs?: AiPromptPrefs;
}

/**
 * 提问时刻的偏好快照。
 *
 * 开关是面板级的，但一次追问沿用会话开始时的 source——追问发出前把当前偏好合并
 * 进去，改动才会对追问与重试同样生效，而不是只对下一次全新提问生效。
 */
export interface AiAskPrefs {
  includePrerequisites?: boolean;
  reasoningEffort?: AiReasoningEffort;
  promptPrefs?: AiPromptPrefs;
}

export interface AiTurn {
  /** Identifies the request that created this turn, so a late outcome lands on its own turn. */
  id: number;
  mode: AiMode;
  question: string;
  request: AiAskRequest;
  answer: AiAnswer | null;
  failure: AiFailure | null;
}

export interface AiSession {
  source: AiSource;
  turns: AiTurn[];
}

/** What the reader can do from outside: the parts of the client the hook needs. */
export interface AiClient {
  ask: typeof askAi;
  health: typeof fetchAiHealth;
}

/**
 * The transport every AI feature falls back to: the local AI service through the same origin
 * (or the desktop sidecar). Reader features that take an `AiClient` must use this rather than
 * disabling themselves when none was injected — an undefined client means "use the default",
 * not "the feature does not exist".
 */
export const DEFAULT_AI_CLIENT: AiClient = { ask: askAi, health: fetchAiHealth };

const DEFAULT_CLIENT = DEFAULT_AI_CLIENT;

/**
 * The part of the transport a single request needs.
 *
 * A host that only asks questions (the summary card) should not have to own a health probe,
 * so the narrower shape is what the reader accepts; the full client still satisfies it.
 */
export type AiAskClient = Pick<AiClient, 'ask'>;

/** Follow-up turns carry this much of the conversation back; the rest is dropped. */
const HISTORY_TURNS = 6;

function historyOf(turns: readonly AiTurn[]): AiHistoryTurn[] {
  return buildHistory(
    turns.map((turn) => ({ question: turn.question, answer: turn.answer?.answer ?? null })),
    { maxTurns: HISTORY_TURNS },
  );
}

export function useAiReading(client: AiAskClient = DEFAULT_CLIENT) {
  const [session, setSession] = useState<AiSession | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef<AbortController | null>(null);
  /**
   * Identifies the one request allowed to update the session.
   *
   * A cancelled request settles after the reader may already have asked the next question. Its
   * late completion must not pop the new turn or clear the new request's busy state.
   */
  const requestSeq = useRef(0);
  /** Turns carry the request that created them, so a late outcome lands on its own turn. */
  const nextTurnId = useRef(1);

  useEffect(() => {
    return () => {
      requestSeq.current += 1;
      inFlight.current?.abort();
      inFlight.current = null;
    };
  }, []);

  const cancel = useCallback(() => {
    const active = inFlight.current;
    if (active === null) return;
    // Invalidate the late completion first, then remove the blank turn this request added.
    requestSeq.current += 1;
    inFlight.current = null;
    active.abort();
    setSession((current) => {
      if (current === null) return null;
      return { ...current, turns: current.turns.slice(0, -1) };
    });
    setBusy(false);
  }, []);

  const run = useCallback(
    async (source: AiSource, mode: AiMode, question: string, previous: readonly AiTurn[]) => {
      const request = buildAskContext({
        paperId: source.paperId,
        title: source.title,
        pdfSha256: source.pdfSha256,
        page: source.page,
        pageText: source.pageText,
        start: source.anchor?.start,
        end: source.anchor?.end,
        mode,
        question,
        history: historyOf(previous),
        layoutNotice: source.layoutNotice,
        documentPages: source.documentPages,
        knowledgeBrief: source.knowledgeBrief,
        citedWorks: source.citedWorks,
        includePrerequisites: source.includePrerequisites,
        reasoningEffort: source.reasoningEffort,
        promptPrefs: source.promptPrefs,
      });

      const turnId = nextTurnId.current;
      nextTurnId.current += 1;
      const sequence = ++requestSeq.current;
      const blank: AiTurn = { id: turnId, mode, question, request, answer: null, failure: null };
      setSession({ source, turns: [...previous, blank] });
      setBusy(true);

      // An earlier question is aborted, not forgotten: its turn stays until its own outcome
      // arrives (almost always a cancellation), and that outcome must touch only its own turn.
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;

      const options: AiClientOptions = { signal: controller.signal };
      const outcome = await client.ask(request, options);
      // The one request still entitled to touch the session and the busy flag: the newest one,
      // not superseded by a follow-up question and not invalidated by an explicit cancel.
      const isCurrent = requestSeq.current === sequence && inFlight.current === controller;

      if (
        controller.signal.aborted &&
        outcome.ok === false &&
        outcome.failure.kind === 'cancelled'
      ) {
        // A cancelled turn leaves the conversation without it — but only without *it*. A newer
        // question may already sit behind it in the list; slicing the tail would delete that.
        setSession((current) =>
          current === null
            ? null
            : { ...current, turns: current.turns.filter((turn) => turn.id !== turnId) },
        );
      } else {
        // A stale success or failure — superseded before it could finish — must not land
        // anywhere: writing it would overwrite the question that replaced this one.
        if (!isCurrent) return;
        setSession((current) => {
          if (current === null) return null;
          const turns = [...current.turns];
          const index = turns.findIndex((turn) => turn.id === turnId);
          const turn = turns[index];
          if (index === -1 || turn === undefined) return current;
          turns[index] = outcome.ok
            ? { ...turn, answer: outcome.answer }
            : { ...turn, failure: outcome.failure };
          return { ...current, turns };
        });
      }
      if (isCurrent) {
        inFlight.current = null;
        setBusy(false);
      }
    },
    [client],
  );

  /** Starts a new session at a selection. Any previous conversation is dropped, never stored. */
  const ask = useCallback(
    (source: AiSource, mode: AiMode, question = '') => {
      void run(source, mode, question, []);
    },
    [run],
  );

  /** Merges the panel's current preferences into a source captured earlier in the session. */
  const withPrefs = useCallback(
    (source: AiSource, prefs?: AiAskPrefs): AiSource =>
      prefs === undefined
        ? source
        : {
            ...source,
            includePrerequisites: prefs.includePrerequisites,
            reasoningEffort: prefs.reasoningEffort,
            promptPrefs: prefs.promptPrefs,
          },
    [],
  );

  /** Continues the current conversation, sending the earlier turns as context. */
  const followUp = useCallback(
    (question: string, prefs?: AiAskPrefs) => {
      if (session === null) return;
      void run(withPrefs(session.source, prefs), 'ask', question, session.turns);
    },
    [run, session, withPrefs],
  );

  /** Retries the last failed question without adding a turn of its own. */
  const retry = useCallback(
    (prefs?: AiAskPrefs) => {
      if (session === null) return;
      const last = session.turns.at(-1);
      if (last === undefined) return;
      void run(
        withPrefs(session.source, prefs),
        last.mode,
        last.question,
        session.turns.slice(0, -1),
      );
    },
    [run, session, withPrefs],
  );

  const clear = useCallback(() => {
    cancel();
    setSession(null);
  }, [cancel]);

  return { session, busy, ask, followUp, retry, cancel, clear };
}
