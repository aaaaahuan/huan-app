import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, IconButton } from '@renderer/components/Button';
import { PanelDivider } from '@renderer/components/PanelDivider';
import { AIChat } from '@renderer/features/ai-chat/AIChat';
import { useChatQuotes } from '@renderer/features/ai-chat/useChatQuotes';
import { SelectionActionsHost } from '@renderer/features/selection-actions/SelectionActionsHost';
import type { CourseId, LearningState } from '@shared/contracts/engineering';
import type { ModelSelection } from '@shared/contracts/models';
import type { ResolvedSelectionActions } from '@shared/contracts/selection-actions';
import { engineeringCourses, findCourseById } from '@shared/engineering/courses';
import { CourseSidebar } from './CourseSidebar';
import { EngineeringLab, type LabHandle } from './EngineeringLab';
import { ReadingArticle } from './ReadingArticle';
import './engineering.css';

export function EngineeringLearning({ active, blocked = false, settingsRevision, modelSelection, modelChanging, selectionActions, onConfigure }: {
  active: boolean;
  blocked?: boolean;
  settingsRevision: number;
  modelSelection?: ModelSelection;
  modelChanging: boolean;
  selectionActions: ResolvedSelectionActions;
  onConfigure(): void;
}) {
  const [learningState, setLearningState] = useState<LearningState>();
  const [courseId, setCourseId] = useState<CourseId>('mysql');
  const [chatWidth, setChatWidth] = useState(360);
  const [maxChatWidth, setMaxChatWidth] = useState(640);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [chatCollapsed, setChatCollapsed] = useState(false);
  const [labBusy, setLabBusy] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState('');
  const { quotes, setQuotes, addQuote } = useChatQuotes({
    onAdded: () => setChatCollapsed(false),
    onError: setError
  });

  const lab = useRef<LabHandle>(null);
  const workspace = useRef<HTMLDivElement>(null);
  const reader = useRef<HTMLElement>(null);
  const drag = useRef<{ x: number; width: number } | undefined>(undefined);
  const navigating = useRef(false);
  const initializedCourse = useRef(false);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    void window.huanApp.engineering.load().then(reply => {
      if (!cancelled && reply.ok) {
        setLearningState(reply.value);
        if (!initializedCourse.current) {
          initializedCourse.current = true;
          if (reply.value.lastCourse) setCourseId(reply.value.lastCourse);
        }
      }
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [active]);

  useEffect(() => {
    if (!active || !workspace.current) return;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      const sideSpace = sidebarCollapsed ? 0 : (width < 1100 ? 210 : 248);
      const max = Math.max(260, Math.min(760, width - sideSpace - 360));
      setMaxChatWidth(max);
      setChatWidth(current => Math.min(current, max));
    });
    observer.observe(workspace.current);
    return () => observer.disconnect();
  }, [active, sidebarCollapsed]);

  const course = useMemo(() => findCourseById(courseId), [courseId]);
  const lesson = course.lessons.find(item => item.id === selected);
  const index = lesson ? course.lessons.indexOf(lesson) : -1;

  const stats = useMemo(() => {
    let challenges = 0;
    let examples = 0;
    let quizzes = 0;
    for (const item of course.lessons) {
      const p = learningState?.lessons[item.id];
      if (p?.challengePassed) challenges++;
      if (p?.examplePassed) examples++;
      if (p?.quizCorrect) quizzes++;
    }
    const lastId = learningState?.lastLessons?.[course.id]
      ?? (course.id === 'redis' ? learningState?.lastLesson : undefined);
    const lastValid = course.lessons.find(item => item.id === lastId);
    return { challenges, examples, quizzes, lastValid };
  }, [course, learningState]);

  const handleStateChange = useCallback((next: LearningState) => {
    setLearningState(next);
  }, []);

  function select(id: string | null) {
    if (labBusy || navigating.current) return;
    navigating.current = true;
    void (async () => {
      try {
        if (lab.current && !(await lab.current.flush())) return;
        setSelected(id);
        reader.current?.scrollTo({ top: 0 });
      } finally {
        navigating.current = false;
      }
    })();
  }

  function switchCourse(nextCourse: CourseId) {
    if (nextCourse === courseId || labBusy || navigating.current) return;
    navigating.current = true;
    void (async () => {
      try {
        if (lab.current && !(await lab.current.flush())) return;
        setCourseId(nextCourse);
        setSelected(null);
        setError('');
        reader.current?.scrollTo({ top: 0 });
      } finally {
        navigating.current = false;
      }
    })();
  }

  async function openLink(url: string) {
    try {
      const result = await window.huanApp.algorithms.openNoteLink(url);
      if (!result.ok) setError(result.message);
    } catch (err) {
      setError(String(err));
    }
  }

  const percent = Math.round((stats.challenges / Math.max(1, course.lessons.length)) * 100);
  const resumeLesson = stats.lastValid ?? course.lessons[0];

  return <div ref={workspace} hidden={!active} className="engineering-system learning-book">
    <SelectionActionsHost
      scope={`engineering:${courseId}:${selected ?? 'overview'}:${JSON.stringify(modelSelection)}`}
      containerRef={workspace}
      active={active && !blocked}
      actions={selectionActions}
      translateReady={!!modelSelection && !modelChanging && !blocked}
      onQuote={addQuote}
      getQuoteTitle={() => lesson?.title || course.sidebarTitle}
      blockDoubleClickSelector="[data-selection-block-dblclick]"
    />
    {!sidebarCollapsed ? (
      <CourseSidebar
        course={course}
        busy={labBusy}
        selected={selected}
        state={learningState}
        onSwitchCourse={switchCourse}
        onSelect={select}
        onHome={() => select(null)}
      />
    ) : null}

    <main className="learning-main" ref={reader}>
      <div className="learning-topbar">
        <div className="learning-topbar-left">
          <IconButton
            className="panel-toggle"
            icon={sidebarCollapsed ? 'expand' : 'collapse'}
            label={sidebarCollapsed ? '展开课程目录' : '收起课程目录'}
            onClick={() => setSidebarCollapsed(value => !value)}
          />
          {lesson ? (
            <div className="learning-topbar-crumb">
              <span>{course.shortName}</span>
              <span>·</span>
              <span>{lesson.module}</span>
              <span>·</span>
              <strong>{index + 1} / {course.lessons.length}</strong>
            </div>
          ) : (
            <div className="learning-topbar-crumb">
              <strong>{course.sidebarTitle}</strong>
              <span>·</span>
              <span>{course.topbarSummary}</span>
            </div>
          )}
        </div>
        <div className="learning-topbar-right">
          {lesson ? <>
            <span className="learning-tag-pill">{lesson.tag}</span>
            <Button
              className="learning-trae-topbar-btn"
              disabled={labBusy}
              onClick={() => void lab.current?.openInTrae(false)}
            >
              打开 Trae 尝试 ↗
            </Button>
          </> : null}
          <Button
            variant="text"
            aria-pressed={!chatCollapsed}
            onClick={() => setChatCollapsed(value => !value)}
          >
            {chatCollapsed ? '打开 AI 助教' : '收起 AI 助教'}
          </Button>
        </div>
      </div>

      {error ? (
        <div className="learning-alert" role="alert">
          <span>{error}</span>
          <Button variant="text" onClick={() => setError('')}>关闭</Button>
        </div>
      ) : null}

      {!lesson ? (
        <article className="learning-overview">
          <div className="learning-overview-courses" role="tablist" aria-label="工程课程切换">
            {engineeringCourses.map(item => {
              const done = item.lessons.filter(l => learningState?.lessons[l.id]?.challengePassed).length;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={item.id === course.id}
                  className={`learning-overview-course-card${item.id === course.id ? ' is-active' : ''}`}
                  onClick={() => switchCourse(item.id)}
                >
                  <div className="learning-overview-course-head">
                    <strong>{item.sidebarTitle}</strong>
                    <span className="learning-badge">{done} / {item.lessons.length}</span>
                  </div>
                  <small>{item.topbarSummary}</small>
                </button>
              );
            })}
          </div>

          <header className="learning-hero">
            <div className="learning-eyebrow">{course.eyebrow}</div>
            <h1>{course.heroTitle}</h1>
            <p className="learning-intro">{course.intro}</p>
            <div className="learning-hero-actions">
              <Button variant="primary" onClick={() => select(resumeLesson.id)}>
                {stats.lastValid ? `继续学习：${resumeLesson.shortTitle} →` : '从第一节实战开始 →'}
              </Button>
              {stats.lastValid && stats.lastValid.id !== course.lessons[0].id ? (
                <Button onClick={() => select(course.lessons[0].id)}>从头开始</Button>
              ) : null}
            </div>
          </header>

          <section className="learning-dashboard" aria-label="学习进度总览">
            <div className="learning-dashboard-metrics">
              <div>
                <span>实战排错通关</span>
                <strong>{stats.challenges} <em>/ {course.lessons.length}</em></strong>
              </div>
              <div>
                <span>标准示例已跑</span>
                <strong>{stats.examples} <em>/ {course.lessons.length}</em></strong>
              </div>
              <div>
                <span>诊断自测掌握</span>
                <strong>{stats.quizzes} <em>/ {course.lessons.length}</em></strong>
              </div>
            </div>
            <div className="learning-progress-bar is-large">
              <span style={{ width: `${percent}%` }} />
            </div>
          </section>

          <section className="learning-pillars" aria-label="学习方式">
            {course.pillars.map(pillar => (
              <div key={pillar.num}>
                <span>{pillar.num}</span>
                <h3>{pillar.title}</h3>
                <p>{pillar.desc}</p>
              </div>
            ))}
          </section>

          <section className="learning-roadmap-section">
            <h2 className="learning-roadmap-title">{course.roadmapTitle}</h2>
            <div className="learning-module-cards">
              {course.modules.map(mod => {
                const items = course.lessons.filter(item => item.module === mod.name);
                const doneInMod = items.filter(item => learningState?.lessons[item.id]?.challengePassed).length;
                return (
                  <section key={mod.name} className="learning-module-card">
                    <header className="learning-module-head">
                      <div>
                        <h3>{mod.name}</h3>
                        <p>{mod.subtitle}</p>
                      </div>
                      <span className={`learning-badge ${doneInMod === items.length ? 'is-success' : ''}`}>
                        {doneInMod} / {items.length} 通关
                      </span>
                    </header>
                    <div className="learning-module-lessons">
                      {items.map(item => {
                        const lessonNum = course.lessons.findIndex(l => l.id === item.id) + 1;
                        const p = learningState?.lessons[item.id];
                        const status = p?.challengePassed ? 'done' : p?.examplePassed ? 'started' : 'todo';
                        return (
                          <Button key={item.id} variant="text" className="learning-roadmap-item" onClick={() => select(item.id)}>
                            <span className="learning-lesson-num">{String(lessonNum).padStart(2, '0')}</span>
                            <span className="learning-roadmap-item-main">
                              <strong>{item.title}</strong>
                              <small>{item.goal}</small>
                            </span>
                            <span className="learning-roadmap-item-meta">
                              <span className="learning-tag-pill">{item.tag}</span>
                              <span className={`learning-status-dot is-${status}`}>
                                {status === 'done' ? '✓' : status === 'started' ? '◐' : '→'}
                              </span>
                            </span>
                          </Button>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>
          </section>
        </article>
      ) : (
        <article className="learning-chapter" key={lesson.id}>
          <header className="learning-chapter-head">
            <div className="learning-chapter-meta">
              <span className="learning-eyebrow">{lesson.module}</span>
              <div className="learning-chapter-badges">
                <span>约 {lesson.minutes} 分钟</span>
                <span>·</span>
                <span>{lesson.kind}</span>
                {learningState?.lessons[lesson.id]?.challengePassed ? (
                  <span className="learning-badge is-success">✓ 实战通关</span>
                ) : null}
              </div>
            </div>
            <h1>{lesson.title}</h1>
            <p className="learning-goal">{lesson.goal}</p>
          </header>

          <div data-selection-block-dblclick>
            <ReadingArticle
              lesson={lesson}
              progress={learningState?.lessons[lesson.id]}
              onOpenLink={url => void openLink(url)}
              onStateChange={handleStateChange}
            />
          </div>

          <EngineeringLab
            ref={lab}
            lesson={lesson}
            onBusy={setLabBusy}
            onStateChange={handleStateChange}
            onSendQuote={addQuote}
            onTraeOpened={() => {
              setSidebarCollapsed(true);
              setChatCollapsed(true);
            }}
          />

          <footer className="learning-next">
            <Button disabled={labBusy || index === 0} onClick={() => select(course.lessons[index - 1].id)}>
              ← 上一节{index > 0 ? `：${course.lessons[index - 1].shortTitle}` : ''}
            </Button>
            <Button variant="primary" disabled={labBusy} onClick={() => select(course.lessons[index + 1]?.id ?? null)}>
              {index === course.lessons.length - 1 ? '完成全部课程 · 返回总览' : `下一节：${course.lessons[index + 1].shortTitle} →`}
            </Button>
          </footer>
        </article>
      )}
    </main>

    {!chatCollapsed ? <>
      <PanelDivider
        label="调整工程学习 AI 对话宽度"
        controls="engineering-chat"
        value={chatWidth}
        min={280}
        max={maxChatWidth}
        direction={-1}
        onStart={x => { drag.current = { x, width: chatWidth }; }}
        onMove={x => {
          if (drag.current) setChatWidth(Math.max(280, Math.min(maxChatWidth, drag.current.width + drag.current.x - x)));
        }}
        onEnd={() => { drag.current = undefined; }}
        onChange={setChatWidth}
      />
      <aside id="engineering-chat" className="learning-chat" style={{ width: chatWidth }} aria-label="工程学习 AI 助教">
        <AIChat
          conversationKey="engineering"
          settingsRevision={settingsRevision}
          selection={modelSelection}
          modelChanging={modelChanging}
          collapsed={false}
          tabbed={false}
          onConfigure={onConfigure}
          quotes={quotes}
          onQuotesChange={setQuotes}
        />
      </aside>
    </> : null}
  </div>;
}
