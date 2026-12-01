import { describe, expect, it } from 'vitest';
import {
  extractJsonObject,
  makeStepId,
  parseReproductionAnswer,
  reproductionPrompt,
  reproductionContextText,
  REPRODUCTION_STEP_KIND_LABEL,
  type PaperReproduction,
} from './reproduction';

describe('reproductionPrompt', () => {
  it('states the paper, the page count and the JSON contract', () => {
    const prompt = reproductionPrompt('A Study', 12);
    expect(prompt).toContain('A Study');
    expect(prompt).toContain('12 页');
    expect(prompt).toContain('"environment"');
    expect(prompt).toContain('"steps"');
    expect(prompt).toContain('"pitfalls"');
    // 契约的核心：禁止编造。
    expect(prompt).toContain('论文未给出');
    expect(prompt).toContain('禁止编造');
  });
});

describe('extractJsonObject', () => {
  it('parses a fenced JSON block', () => {
    const text = '以下是计划：\n```json\n{"steps":[]}\n```';
    expect(extractJsonObject(text)).toEqual({ steps: [] });
  });

  it('parses the first balanced object from prose', () => {
    const text = '好的 {"a":{"b":"}"}} 完毕';
    expect(extractJsonObject(text)).toEqual({ a: { b: '}' } });
  });

  it('returns null when there is no object at all', () => {
    expect(extractJsonObject('抱歉，我做不到。')).toBeNull();
    expect(extractJsonObject('')).toBeNull();
  });
});

describe('parseReproductionAnswer', () => {
  const VALID = {
    environment: {
      language: 'Python 3.10',
      framework: 'PyTorch 2.1',
      requirements: ['torch>=2.1', 'numpy'],
      code: 'https://github.com/example/repo',
    },
    steps: [
      {
        title: '准备环境',
        kind: 'environment',
        detail: '安装依赖并验证 CUDA 可用。',
        pitfalls: ['驱动版本不匹配会导致 CUDA 不可用。'],
      },
      {
        title: '跑训练脚本',
        kind: 'experiment',
        detail: 'python train.py --seed 42。',
        pitfalls: [],
      },
    ],
    pitfalls: ['随机种子不一致会让结果对不上。'],
  };

  it('parses a valid plan and assigns stable step ids', () => {
    const parsed = parseReproductionAnswer(JSON.stringify(VALID));
    expect(parsed).not.toBeNull();
    expect(parsed?.steps).toHaveLength(2);
    expect(parsed?.steps[0]?.id).toBe('rs1');
    expect(parsed?.steps[1]?.id).toBe('rs2');
    expect(parsed?.steps[0]?.kind).toBe('environment');
    expect(parsed?.steps[0]?.pitfalls).toHaveLength(1);
    expect(parsed?.steps[1]?.done).toBe(false);
    expect(parsed?.environment.code).toBe('https://github.com/example/repo');
    expect(parsed?.pitfalls).toHaveLength(1);
  });

  it('recovers a fenced answer and tolerates junk steps', () => {
    const text = '```json\n' + JSON.stringify(VALID) + '\n```';
    expect(parseReproductionAnswer(text)?.steps).toHaveLength(2);
    const junk = JSON.parse(JSON.stringify(VALID)) as typeof VALID;
    (junk.steps as Array<unknown>).splice(0, 0, 'not-an-object', { title: '' });
    expect(parseReproductionAnswer(JSON.stringify(junk))?.steps).toHaveLength(2);
  });

  it('defaults an unknown kind to other', () => {
    const plan = JSON.parse(JSON.stringify(VALID)) as typeof VALID;
    plan.steps[0]!.kind = 'weird';
    const parsed = parseReproductionAnswer(JSON.stringify(plan));
    expect(parsed?.steps[0]?.kind).toBe('other');
  });

  it('returns null when there are no usable steps', () => {
    expect(parseReproductionAnswer('{"steps":[],"pitfalls":[]}')).toBeNull();
    expect(parseReproductionAnswer('模型摆烂了')).toBeNull();
  });
});

describe('reproduction helpers', () => {
  it('makes ordered step ids', () => {
    expect(makeStepId(0)).toBe('rs1');
    expect(makeStepId(11)).toBe('rs12');
  });

  it('labels every step kind in Chinese', () => {
    for (const label of Object.values(REPRODUCTION_STEP_KIND_LABEL)) {
      expect(label.length).toBeGreaterThan(0);
    }
  });

  it('renders the plan as compact context text for follow-up questions', () => {
    const plan: PaperReproduction = {
      environment: { language: 'Python 3.10', requirements: [], code: 'https://github.com/x/y' },
      steps: [
        {
          id: 'rs1',
          title: '准备数据',
          kind: 'data',
          detail: '下载并解压数据集。',
          pitfalls: ['下载链接经常失效。'],
          done: true,
        },
      ],
      pitfalls: ['种子不一致'],
      provider: 'deepseek',
      providerLabel: 'DeepSeek',
      model: 'deepseek-chat',
      online: true,
      createdAt: 0,
    };
    const text = reproductionContextText(plan);
    expect(text).toContain('复现计划');
    expect(text).toContain('[已完成] 准备数据');
    expect(text).toContain('坑：下载链接经常失效');
    expect(text).toContain('代码：https://github.com/x/y');
    expect(text).toContain('全局坑预警');
  });
});
