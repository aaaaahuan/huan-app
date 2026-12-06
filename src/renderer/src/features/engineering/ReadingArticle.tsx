import { useEffect, useMemo, useState } from 'react';
import { Button } from '@renderer/components/Button';
import { ExternalLink } from '@renderer/components/ExternalLink';
import { MarkdownPreview } from '@renderer/components/MarkdownPreview';
import type { LearningState, LessonProgress } from '@shared/contracts/engineering';
import type { LearningLesson, LessonDeliverable } from '@shared/engineering/course';
import { MALL_CORE_TABLES } from '@shared/engineering/mysql/mall-schema';
import { ConceptSteps } from './ConceptSteps';
import { InlineText } from './InlineText';

const DELIVERABLE_ACTION_LABEL: Record<LessonDeliverable['items'][number]['action'], string> = {
  add: '新增建表',
  evolve: '结构演进',
  index: '索引调优',
  service: '服务实现'
};

type BodySegment =
  | { kind: 'markdown'; text: string }
  | { kind: 'table'; headers: string[]; rows: string[][] };

function parseTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map(cell => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const cells = parseTableRow(line);
  return cells.length > 0 && cells.every(cell => /^:?-{3,}:?$/.test(cell));
}

// 项目未引入 remark-gfm；按块将 Markdown 管道表格解析为原生语义表格，其余段落交由 MarkdownPreview 渲染。
function splitMarkdownSegments(content: string): BodySegment[] {
  const lines = content.split('\n');
  const segments: BodySegment[] = [];
  let mdBuffer: string[] = [];
  let inFence = false;

  const flushMd = () => {
    const text = mdBuffer.join('\n').trim();
    if (text) segments.push({ kind: 'markdown', text });
    mdBuffer = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim().startsWith('```')) {
      inFence = !inFence;
      mdBuffer.push(line);
      continue;
    }
    if (!inFence && line.trim().startsWith('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      flushMd();
      const headers = parseTableRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(parseTableRow(lines[i]));
        i++;
      }
      i -= 1;
      segments.push({ kind: 'table', headers, rows });
      continue;
    }
    mdBuffer.push(line);
  }
  flushMd();
  return segments;
}

export function ReadingArticle({ lesson, progress, onOpenLink, onStateChange }: {
  lesson: LearningLesson;
  progress?: LessonProgress;
  onOpenLink(url: string): void;
  onStateChange(state: LearningState): void;
}) {
  const [selectedOption, setSelectedOption] = useState<number | null>(progress?.quizCorrect ? lesson.answer : null);
  const [quizFeedback, setQuizFeedback] = useState<{ correct: boolean; explanation: string } | null>(
    progress?.quizCorrect ? { correct: true, explanation: lesson.explanation } : null
  );
  const [quizBusy, setQuizBusy] = useState(false);

  useEffect(() => {
    setSelectedOption(progress?.quizCorrect ? lesson.answer : null);
    setQuizFeedback(progress?.quizCorrect ? { correct: true, explanation: lesson.explanation } : null);
  }, [lesson.id, lesson.answer, lesson.explanation, progress?.quizCorrect]);

  const segments = useMemo(() => splitMarkdownSegments(lesson.body), [lesson.body]);

  async function submitAnswer(optionIndex: number) {
    if (quizBusy) return;
    setSelectedOption(optionIndex);
    setQuizBusy(true);
    try {
      const reply = await window.huanApp.engineering.quiz({ lessonId: lesson.id, answer: optionIndex });
      if (reply.ok) {
        setQuizFeedback({ correct: reply.value.correct, explanation: reply.value.explanation });
        onStateChange(reply.value.state);
      }
    } finally {
      setQuizBusy(false);
    }
  }

  return <div className="learning-article-stack">
    <section className="learning-scenario-card" aria-label="业务问题与模块关键设计">
      <div className="learning-scenario-head">
        <span className="learning-eyebrow is-warm">① 业务问题与关键设计</span>
        <h2><InlineText text={lesson.scenario.title} /></h2>
      </div>
      <p className="learning-scenario-problem"><InlineText text={lesson.scenario.problem} /></p>
      <p className="learning-scenario-impact"><strong>设计要点与失控后果：</strong><InlineText text={lesson.scenario.impact} /></p>
    </section>

    {lesson.deliverable ? (
      <section className="learning-deliverable-card" aria-label="本节演进闭环与固定产出">
        <div className="learning-deliverable-head">
          <div>
            <span className="learning-eyebrow">② 本节研发闭环与固定产出</span>
            <p className="learning-deliverable-inherited">
              <strong>继承前序基线：</strong>
              <InlineText text={lesson.deliverable.inherited} />
            </p>
          </div>
          <span className="learning-deliverable-count">
            {lesson.deliverable.mallTables.length} / {MALL_CORE_TABLES.length} 核心表已就位
          </span>
        </div>

        <ul className="learning-deliverable-list">
          {lesson.deliverable.items.map(item => (
            <li key={`${item.action}-${item.target}`} className="learning-deliverable-item">
              <span className={`learning-action-badge is-${item.action}`}>
                {DELIVERABLE_ACTION_LABEL[item.action]}
              </span>
              <code>{item.target}</code>
              <span><InlineText text={item.detail} /></span>
            </li>
          ))}
        </ul>

        <div className="learning-deliverable-meta">
          <div><strong>服务与代码产出：</strong><InlineText text={lesson.deliverable.serviceOutput} /></div>
          <div><strong>沙箱验收标准：</strong><InlineText text={lesson.deliverable.verificationGoal} /></div>
        </div>

        <div className="learning-schema-map" aria-label="小欢甄选 14 表渐进构建图谱">
          {MALL_CORE_TABLES.map(table => {
            const active = lesson.deliverable?.mallTables.includes(table) ?? false;
            const touched = lesson.deliverable?.items.some(item =>
              new RegExp(`\\b${table}\\b`).test(item.target)
            ) ?? false;
            return (
              <span
                key={table}
                className={`learning-schema-chip${active ? ' is-active' : ''}${touched ? ' is-touched' : ''}`}
                title={touched ? `${table}（本节新增或演进）` : active ? `${table}（继承基线表）` : `${table}（后续章节构建）`}
              >
                {table}
              </span>
            );
          })}
        </div>
      </section>
    ) : null}

    <ConceptSteps key={lesson.id} lessonId={lesson.id} />

    <div className="learning-body-flow">
      {segments.map((seg, index) => (
        seg.kind === 'markdown' ? (
          <MarkdownPreview key={index} content={seg.text} onOpenLink={onOpenLink} />
        ) : (
          <div key={index} className="learning-table-wrap">
            <table className="learning-table">
              <thead>
                <tr>{seg.headers.map((header, hi) => <th key={hi}><InlineText text={header} /></th>)}</tr>
              </thead>
              <tbody>
                {seg.rows.map((row, ri) => (
                  <tr key={ri}>
                    {row.map((cell, ci) => <td key={ci}><InlineText text={cell} /></td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ))}
    </div>

    {lesson.pitfalls.length > 0 ? (
      <section className="learning-pitfalls" aria-label="生产避坑清单">
        <span className="learning-eyebrow is-warm">生产避坑清单</span>
        <h2>后端新手最常踩的坑</h2>
        <div className="learning-pitfall-list">
          {lesson.pitfalls.map((item, idx) => (
            <div key={idx} className="learning-pitfall-item">
              <p className="learning-pitfall-wrong"><span>✗ 常见误区</span><InlineText text={item.wrong} /></p>
              <p className="learning-pitfall-right"><span>✓ 工程做法</span><InlineText text={item.right} /></p>
            </div>
          ))}
        </div>
      </section>
    ) : null}

    {lesson.comparison.length > 0 ? (
      <section className="learning-comparison" aria-label="技术选型对比">
        <span className="learning-eyebrow">技术选型取舍</span>
        <h2>什么时候选它，什么时候不选？</h2>
        <div className="learning-comparison-grid">
          {lesson.comparison.map(item => (
            <div key={item.name} className="learning-comparison-card">
              <h3>{item.name}</h3>
              <p className="learning-comp-pro"><strong>擅长：</strong><InlineText text={item.strength} /></p>
              <p className="learning-comp-con"><strong>代价：</strong><InlineText text={item.cost} /></p>
            </div>
          ))}
        </div>
      </section>
    ) : null}

    <section className="learning-quiz-card" aria-label="小练习判断">
      <div className="learning-section-head">
        <span className="learning-eyebrow">② 小练习判断 · 检验设计理解</span>
        {progress?.quizCorrect ? <span className="learning-badge is-success">✓ 已掌握</span> : <span className="learning-muted">选一项即可查看底层解析</span>}
      </div>
      <h2><InlineText text={lesson.question} /></h2>
      <div className="learning-quiz-options" role="group" aria-label="自测选项">
        {lesson.options.map((option, idx) => {
          const isSelected = selectedOption === idx;
          const isCorrectChoice = quizFeedback && idx === lesson.answer;
          const isWrongSelection = quizFeedback && isSelected && !quizFeedback.correct;
          return (
            <Button
              key={option}
              disabled={quizBusy}
              aria-pressed={isSelected}
              className={isCorrectChoice ? 'is-option-correct' : isWrongSelection ? 'is-option-wrong' : ''}
              onClick={() => void submitAnswer(idx)}
            >
              <span className="learning-option-letter">{String.fromCharCode(65 + idx)}</span>
              <span><InlineText text={option} /></span>
            </Button>
          );
        })}
      </div>
      {quizFeedback ? (
        <div className={`learning-quiz-feedback ${quizFeedback.correct ? 'is-correct' : 'is-wrong'}`} aria-live="polite">
          <strong>{quizFeedback.correct ? '✓ 判断准确！' : '× 再想想：正确答案是 ' + String.fromCharCode(65 + lesson.answer)}</strong>
          <p><InlineText text={quizFeedback.explanation} /></p>
        </div>
      ) : null}
    </section>

    {lesson.references.length > 0 ? (
      <section className="learning-references" aria-label="官方权威参考文档">
        <div className="learning-section-head">
          <span className="learning-eyebrow">官方权威参考 · 可溯源核对</span>
          <span className="learning-muted">点击在系统浏览器打开一手文档</span>
        </div>
        <ul className="learning-reference-list">
          {lesson.references.map(item => (
            <li key={item.url}>
              <ExternalLink url={item.url} showIcon onOpen={() => onOpenLink(item.url)}>
                <strong>{item.title}</strong>
                <span className="learning-ref-note"> — {item.note}</span>
              </ExternalLink>
            </li>
          ))}
        </ul>
      </section>
    ) : null}
  </div>;
}
