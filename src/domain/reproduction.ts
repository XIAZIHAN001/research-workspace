/**
 * 复现助手：把「这篇论文怎么复现」变成一份可执行、可勾选、可追问的计划。
 *
 * 它回答一个读者拿到实现型论文时最现实的三个问题：
 * - **复现环境是什么**：语言/框架、依赖要点、官方代码仓库（论文给出时才填，缺了就说缺）；
 * - **按什么顺序做**：环境 → 数据 → 实现 → 实验 → 评估的步骤清单，每步写清做什么、
 *   关键超参与命令要点（凡论文里有的数值必须引自论文）；
 * - **哪里会踩坑**：每一步可能踩的坑 + 全局的坑预警，提前列出而不是踩到再查。
 *
 * 与「核心引用精要」同型：一次 AI 请求生成整份计划，前端按 JSON 契约解析；解析不出
 * 就报错重来，绝不保存半份计划。每条目的 `done` 是读者自己的进度，随论文持久化。
 */

export const REPRODUCTION_STEP_KINDS = [
  'environment',
  'data',
  'implementation',
  'experiment',
  'evaluation',
  'other',
] as const;
export type ReproductionStepKind = (typeof REPRODUCTION_STEP_KINDS)[number];

export const REPRODUCTION_STEP_KIND_LABEL: Record<ReproductionStepKind, string> = {
  environment: '环境准备',
  data: '数据准备',
  implementation: '方法实现',
  experiment: '实验运行',
  evaluation: '结果对比',
  other: '其它',
};

export function isReproductionStepKind(value: unknown): value is ReproductionStepKind {
  return (
    typeof value === 'string' && (REPRODUCTION_STEP_KINDS as readonly string[]).includes(value)
  );
}

export interface ReproductionStep {
  id: string;
  /** 一眼能看懂的步骤名，如「准备 CIFAR-10 数据集」。 */
  title: string;
  /** 具体做法：做什么、关键命令/超参/伪代码要点，2–5 句。 */
  detail: string;
  kind: ReproductionStepKind;
  /** 这一步最可能踩的坑，0–3 条。 */
  pitfalls: string[];
  /** 读者自己的进度。 */
  done: boolean;
}

export interface ReproductionEnvironment {
  /** 实现语言/框架，如「Python 3.10 + PyTorch 2.1」。 */
  language?: string;
  /** 论文自述的方法框架/模型库，如「基于 HuggingFace Transformers」。 */
  framework?: string;
  /** 依赖与环境要点，最多 10 条。 */
  requirements: string[];
  /** 论文给出的代码仓库链接；论文没给就缺省。 */
  code?: string;
}

export interface PaperReproduction {
  environment: ReproductionEnvironment;
  steps: ReproductionStep[];
  /** 全局坑预警，3–8 条。 */
  pitfalls: string[];
  /** 生成时的文件；换 PDF 后计划保留但标记过期。 */
  pdfSha256?: string;
  provider: string;
  providerLabel: string;
  model: string;
  online: boolean;
  createdAt: number;
}

export const MAX_REPRODUCTION_STEPS = 16;
export const MAX_REPRODUCTION_PITFALLS = 12;
export const MAX_STEP_PITFALLS = 3;
export const MAX_REPRODUCTION_FIELD_CHARS = 900;
export const MAX_REPRODUCTION_REQUIREMENTS = 10;
/** 步骤条目的稳定 id 前缀；解析时按顺序生成，读者勾选后 id 不再变。 */
const STEP_ID_PREFIX = 'rs';

export function makeStepId(index: number): string {
  return `${STEP_ID_PREFIX}${String(index + 1)}`;
}

/**
 * 生成复现计划的任务提示。
 *
 * 输出契约与服务端系统提示（`server/prompt.mjs` 的 ANSWER_CONTRACT）对齐，而不是对抗它：
 * 服务端要求「正文不出现裸 JSON、末尾是引用块」，所以计划放在一个 ```json 围栏代码块里，
 * 而不是要求整条回答只有一个裸 JSON 对象——两种指令打架时模型输出就会变形，两种解析器
 * 都会失败。与引用精要同一铁律：论文没给的信息必须标注「论文未给出」，禁止编造具体
 * 数值、版本号或仓库链接——复现计划的每一个数字读者都会照着敲。
 */
export function reproductionPrompt(currentTitle: string, pageCount: number): string {
  return [
    `下面是论文《${currentTitle}》的 ${String(pageCount)} 页全文提取文本（含参考文献）。`,
    '请为这篇论文产出一份「复现计划」，按以下输出格式作答：',
    '',
    '1. 回答正文的第一部分：一个 ```json 围栏代码块，围栏内是且仅是一个 JSON 对象，结构为：',
    '{',
    '  "environment": { "language": "…", "framework": "…", "requirements": ["…"], "code": "…" },',
    '  "steps": [ { "title": "…", "kind": "implementation", "detail": "…", "pitfalls": ["…"] } ],',
    '  "pitfalls": ["…"]',
    '}',
    '2. 围栏代码块之后不要再写任何说明文字。',
    `3. 最后一行按常规约定输出 ${'<<<CITATIONS>>>'} 引用块（没有可引用的原文时 groundedInText 为 false、citations 为空数组）。`,
    '',
    '字段规则：',
    `- steps 是按复现顺序排列的步骤，6–12 条：环境准备(environment) → 数据准备(data) → 方法实现(implementation) → 实验运行(experiment) → 结果对比(evaluation)，缺哪类就跳过，不要凑数；`,
    '- 每条 step 的 title 是一眼能看懂的步骤名（不超过 80 字），detail 用 2–5 句写清「做什么、怎么做」：凡论文里给出的关键超参数值、公式、伪代码要点、命令，必须照论文原样写进去；',
    '- 每条 step 的 pitfalls 是「这一步最可能踩的坑」，0–3 条，写具体的原因与规避办法，不写空话；',
    '- environment 里只写论文正文/附录/参考文献中确实给出的信息：代码仓库链接(code)论文没给就省略该字段，禁止编造 URL 或版本号；',
    '- 顶层 pitfalls 是全局坑预警（3–8 条）：复现环境、数值一致性、隐藏假设、常见失败点等；',
    '- 论文没有给出的任何信息，写「论文未给出，需要自行确定」并说明查证方向，禁止编造。',
    '',
    'JSON 字段值使用简体中文（术语保留英文原词）。',
  ].join('\n');
}

/** 从回答里提取 JSON 对象：先试围栏代码块，再试首个平衡大括号切片。 */
export function extractJsonObject(answer: string): Record<string, unknown> | null {
  const text = answer.trim();
  if (text === '') return null;
  const candidates: string[] = [];
  const fenced = /```(?:json)?\s*([\s\S]*?)\s*```/.exec(text);
  if (fenced !== null) candidates.push(fenced[1] ?? '');
  const start = text.indexOf('{');
  if (start >= 0) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = start; index < text.length; index += 1) {
      const ch = text[index] ?? '';
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          candidates.push(text.slice(start, index + 1));
          break;
        }
      }
    }
  }
  candidates.push(text);
  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // 试下一个候选。
    }
  }
  return null;
}

function boundedString(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.trim() !== '' && value.length <= max
    ? value.trim()
    : null;
}

/**
 * A field that is only ellipsis, dots or punctuation is the prompt's own example echoed back,
 * not content. Accepting it once produced a "valid" plan made of `…` — so such entries are
 * rejected exactly like missing fields.
 */
function isPlaceholder(value: string): boolean {
  return value.replace(/[\s.…。．·*_—–-]+/gu, '') === '';
}

/** A non-empty, bounded, non-placeholder string, or null. */
function meaningfulString(value: unknown, max: number): string | null {
  const text = boundedString(value, max);
  if (text === null || isPlaceholder(text)) return null;
  return text;
}

function boundedList(
  value: unknown,
  maxItems: number,
  maxChars: number,
  rejectPlaceholders = false,
): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    const item = boundedString(entry, maxChars);
    if (item === null) continue;
    if (rejectPlaceholders && isPlaceholder(item)) continue;
    if (!out.includes(item)) out.push(item);
    if (out.length >= maxItems) break;
  }
  return out;
}

/**
 * 解析模型的回答为一份复现计划。
 *
 * 契约失败能救则救（围栏、切片），条目缺字段跳过；一条步骤都解析不出返回 null，
 * 调用方报错重试而不是保存半份计划。
 */
export function parseReproductionAnswer(answer: string): {
  environment: ReproductionEnvironment;
  steps: ReproductionStep[];
  pitfalls: string[];
} | null {
  const object = extractJsonObject(answer);
  if (object === null) return null;

  const rawEnvironment =
    typeof object.environment === 'object' && object.environment !== null
      ? (object.environment as Record<string, unknown>)
      : {};
  const environment: ReproductionEnvironment = {
    requirements: boundedList(
      rawEnvironment.requirements,
      MAX_REPRODUCTION_REQUIREMENTS,
      200,
      true,
    ),
  };
  const language = meaningfulString(rawEnvironment.language, 160);
  if (language !== null) environment.language = language;
  const framework = meaningfulString(rawEnvironment.framework, 160);
  if (framework !== null) environment.framework = framework;
  const code = meaningfulString(rawEnvironment.code, 300);
  if (code !== null) environment.code = code;

  const rawSteps = Array.isArray(object.steps) ? object.steps : [];
  const steps: ReproductionStep[] = [];
  for (const entry of rawSteps) {
    if (typeof entry !== 'object' || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const title = meaningfulString(record.title, 80);
    const detail = meaningfulString(record.detail, MAX_REPRODUCTION_FIELD_CHARS);
    if (title === null || detail === null) continue;
    const kind = isReproductionStepKind(record.kind) ? record.kind : 'other';
    steps.push({
      id: makeStepId(steps.length),
      title,
      detail,
      kind,
      pitfalls: boundedList(record.pitfalls, MAX_STEP_PITFALLS, 300, true),
      done: false,
    });
    if (steps.length >= MAX_REPRODUCTION_STEPS) break;
  }

  const pitfalls = boundedList(object.pitfalls, MAX_REPRODUCTION_PITFALLS, 400, true);
  if (steps.length === 0) return null;
  return { environment, steps, pitfalls };
}

/**
 * 复现计划在追问时的上下文形态：每个步骤一小块，让「就这一步再问一句」时
 * 模型握着整份计划而不是只有孤零零的一条。
 */
export function reproductionContextText(plan: PaperReproduction): string {
  const lines = ['复现计划：'];
  const env = plan.environment;
  const envParts = [env.language, env.framework].filter((part) => part !== undefined);
  if (envParts.length > 0) lines.push(`- 环境：${envParts.join('；')}`);
  if (env.code !== undefined) lines.push(`- 代码：${env.code}`);
  for (const step of plan.steps) {
    lines.push(
      `- [${step.done ? '已完成' : '未完成'}] ${step.title}（${REPRODUCTION_STEP_KIND_LABEL[step.kind]}）：${step.detail}`,
    );
    for (const pitfall of step.pitfalls) lines.push(`  · 坑：${pitfall}`);
  }
  if (plan.pitfalls.length > 0) {
    lines.push('- 全局坑预警：', ...plan.pitfalls.map((pitfall) => `  · ${pitfall}`));
  }
  return lines.join('\n');
}
