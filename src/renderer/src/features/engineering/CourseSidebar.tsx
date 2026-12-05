import { useMemo, useState } from 'react';
import { Button } from '@renderer/components/Button';
import { IconInput } from '@renderer/components/Input';
import type { CourseId, LearningState } from '@shared/contracts/engineering';
import type { CourseDefinition } from '@shared/engineering/course';
import { engineeringCourses } from '@shared/engineering/courses';

export function CourseSidebar({ course, selected, busy, state, onSwitchCourse, onSelect, onHome }: {
  course: CourseDefinition;
  selected: string | null;
  busy: boolean;
  state?: LearningState;
  onSwitchCourse(courseId: CourseId): void;
  onSelect(id: string): void;
  onHome(): void;
}) {
  const [query, setQuery] = useState('');

  const completedCount = useMemo(
    () => course.lessons.filter(item => state?.lessons[item.id]?.challengePassed).length,
    [course.lessons, state]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return course.lessons;
    return course.lessons.filter(item =>
      item.shortTitle.toLowerCase().includes(q)
      || item.title.toLowerCase().includes(q)
      || item.tag.toLowerCase().includes(q)
      || item.module.toLowerCase().includes(q)
      || item.commands.some(c => c.cmd.toLowerCase().includes(q) || c.desc.toLowerCase().includes(q))
    );
  }, [course.lessons, query]);

  const percent = Math.round((completedCount / Math.max(1, course.lessons.length)) * 100);

  return <aside className="learning-sidebar" aria-label={`${course.sidebarTitle}课程目录`}>
    <div className="learning-sidebar-top">
      <div className="learning-course-switcher" role="tablist" aria-label="选择工程实战课程">
        {engineeringCourses.map(item => (
          <Button
            key={item.id}
            role="tab"
            aria-selected={item.id === course.id}
            className={`learning-course-tab${item.id === course.id ? ' is-active' : ''}`}
            disabled={busy}
            onClick={() => {
              setQuery('');
              onSwitchCourse(item.id);
            }}
          >
            {item.id === 'redis' ? 'Redis' : 'MySQL 内核'}
          </Button>
        ))}
      </div>
      <Button className="learning-home-link" variant="text" disabled={busy} onClick={onHome}>
        ← 课程总览
      </Button>
      <div className="learning-course-label">{course.sidebarTag}</div>
      <h2>{course.sidebarTitle}</h2>
      <div className="learning-sidebar-progress" aria-label={`已完成 ${completedCount} / ${course.lessons.length} 节实战`}>
        <div className="learning-sidebar-progress-meta">
          <span>实战进度</span>
          <strong>{completedCount} / {course.lessons.length}</strong>
        </div>
        <div className="learning-progress-bar">
          <span style={{ width: `${percent}%` }} />
        </div>
      </div>
      <div className="learning-sidebar-search">
        <IconInput
          icon="search"
          type="search"
          value={query}
          placeholder="搜索课题、SQL/命令或场景…"
          aria-label="搜索课程章节或命令"
          onChange={event => setQuery(event.target.value)}
        />
      </div>
    </div>

    <nav className="learning-sidebar-nav">
      {course.modules.map(mod => {
        const items = filtered.filter(item => item.module === mod.name);
        if (!items.length) return null;
        return <section key={mod.name}>
          <h3>{mod.name}</h3>
          {items.map(item => {
            const p = state?.lessons[item.id];
            const lessonIndex = course.lessons.findIndex(l => l.id === item.id) + 1;
            const status = p?.challengePassed ? 'done' : p?.examplePassed ? 'started' : 'todo';
            const statusTitle = status === 'done' ? '实战挑战已通关' : status === 'started' ? '示例已跑通' : '未开始';
            return <Button
              key={item.id}
              className="learning-lesson-link"
              title={item.title}
              disabled={busy}
              aria-current={selected === item.id ? 'page' : undefined}
              onClick={() => onSelect(item.id)}
            >
              <span className="learning-lesson-num">{String(lessonIndex).padStart(2, '0')}</span>
              <span className="learning-lesson-title">{item.shortTitle}</span>
              <span className={`learning-status-dot is-${status}`} title={statusTitle} aria-label={statusTitle}>
                {status === 'done' ? '✓' : status === 'started' ? '◐' : '○'}
              </span>
            </Button>;
          })}
        </section>;
      })}
      {filtered.length === 0 ? <p className="learning-sidebar-empty">未找到匹配「{query}」的章节或命令。</p> : null}
    </nav>
  </aside>;
}
