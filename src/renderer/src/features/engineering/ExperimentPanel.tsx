import { useEffect, useMemo, useState } from 'react';
import { Button } from '@renderer/components/Button';
import { TextArea } from '@renderer/components/TextArea';
import type { LearningEnvironment, LearningMode, LearningResult, LessonProgress, OpenInTraeResult } from '@shared/contracts/engineering';
import type { LearningLesson } from '@shared/engineering/course';
import { entrySourceFor } from '@shared/engineering/go-entry';
import { InlineText } from './InlineText';

interface ObservedKey {
  key: string;
  type: string;
  ttlText: string;
  ttlTone: 'ttl' | 'persist' | 'gone';
  summary: string;
}

interface ObservedTable {
  name: string;
  engine: string;
  rows: string;
  size: string;
  indexes: string;
}

function splitOutputAndSnapshot(raw: string): { stdout: string; keys: ObservedKey[]; tables: ObservedTable[] } {
  const redisMarker = '[数据观察 · 最多 12 个键]';
  const mysqlMarker = '[数据观察 · InnoDB 表与索引快照]';

  const mysqlIdx = raw.indexOf(mysqlMarker);
  if (mysqlIdx >= 0) {
    const stdout = raw.slice(0, mysqlIdx).trim();
    const lines = raw.slice(mysqlIdx + mysqlMarker.length).trim().split('\n').filter(Boolean);
    const tables: ObservedTable[] = [];
    for (const line of lines) {
      const parts = line.split(' · ');
      if (parts.length < 5) continue;
      tables.push({
        name: parts[0],
        engine: parts[1],
        rows: parts[2],
        size: parts[3],
        indexes: parts.slice(4).join(' · ').replace(/^索引:\s*/, '')
      });
    }
    return { stdout, keys: [], tables };
  }

  const idx = raw.indexOf(redisMarker);
  if (idx < 0) return { stdout: raw.trim(), keys: [], tables: [] };
  const stdout = raw.slice(0, idx).trim();
  const lines = raw.slice(idx + redisMarker.length).trim().split('\n').filter(Boolean);
  const keys: ObservedKey[] = [];
  for (const line of lines) {
    const parts = line.split(' · ');
    if (parts.length < 3) continue;
    const ttlMatch = /PTTL=(-?\d+)\s*ms/.exec(parts[2]);
    const pttl = ttlMatch ? Number(ttlMatch[1]) : -1;
    let ttlText: string;
    let ttlTone: ObservedKey['ttlTone'];
    if (pttl === -1) {
      ttlText = '永不过期 (-1)';
      ttlTone = 'persist';
    } else if (pttl === -2) {
      ttlText = '已不存在 (-2)';
      ttlTone = 'gone';
    } else {
      ttlText = pttl >= 1000 ? `${(pttl / 1000).toFixed(1)}s` : `${pttl}ms`;
      ttlTone = 'ttl';
    }
    keys.push({
      key: parts[0],
      type: parts[1],
      ttlText,
      ttlTone,
      summary: parts.slice(3).join(' · ')
    });
  }
  return { stdout, keys, tables: [] };
}

export function ExperimentPanel({ lesson, code, mode, environment, busy, elapsed, result, progress, hints, solutionVisible, traeResult,
  onCode, onMode, onRun, onCancel, onReset, onHint, onSolution, onApplySolution, onPrepare, onDetect, onAskAI, onOpenTrae }: {
  lesson: LearningLesson; code: string; mode: LearningMode; environment?: LearningEnvironment; busy: string; elapsed: number;
  result?: LearningResult; progress?: LessonProgress; hints: number; solutionVisible: boolean; traeResult?: OpenInTraeResult;
  onCode(value: string): void; onMode(mode: LearningMode): void; onRun(): void; onCancel(): void; onReset(): void;
  onHint(): void; onSolution(): void; onApplySolution(): void; onPrepare(): void; onDetect(): void; onAskAI(): void;
  onOpenTrae(reset?: boolean): void;
}) {
  const isMysql = lesson.engine === 'mysql';
  const envReady = isMysql ? !!environment?.mysqlReady : !!environment?.ready;
  const envPrepared = isMysql ? !!environment?.mysqlPrepared : !!environment?.prepared;
  const envMessage = isMysql ? environment?.mysqlMessage : environment?.message;
  const engineTitle = isMysql ? 'Go + MySQL (InnoDB) 实战工作台' : 'Go + Redis 实战工作台';
  const parsed = useMemo(() => (result ? splitOutputAndSnapshot(result.output) : null), [result]);
  const [copiedCmd, setCopiedCmd] = useState('');

  useEffect(() => {
    setCopiedCmd('');
  }, [lesson.id]);

  async function copyCommand(cmd: string) {
    try {
      await window.huanApp.translation.copy(cmd);
    } catch {
      try {
        await navigator.clipboard?.writeText(cmd);
      } catch {
        return;
      }
    }
    setCopiedCmd(cmd);
    setTimeout(() => setCopiedCmd(current => (current === cmd ? '' : current)), 1400);
  }

  function handleEditorKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      if (!busy && envPrepared) onRun();
      return;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      const target = event.currentTarget;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      if (event.shiftKey) {
        const lineStart = code.lastIndexOf('\n', start - 1) + 1;
        if (code.slice(lineStart, lineStart + 1) === '\t') {
          const next = code.slice(0, lineStart) + code.slice(lineStart + 1);
          onCode(next);
          requestAnimationFrame(() => {
            target.selectionStart = Math.max(lineStart, start - 1);
            target.selectionEnd = Math.max(lineStart, end - 1);
          });
        }
      } else {
        const next = code.slice(0, start) + '\t' + code.slice(end);
        onCode(next);
        requestAnimationFrame(() => {
          target.selectionStart = target.selectionEnd = start + 1;
        });
      }
    }
  }

  return <section className="learning-lab" aria-label={engineTitle}>
    <header className="learning-lab-heading">
      <div>
        <span className="learning-eyebrow">③ 动手实战 · 真实沙箱</span>
        <h2>{engineTitle}</h2>
      </div>
      <div className="learning-lab-badges">
        {progress?.challengePassed ? <span className="learning-badge is-success">✓ 实战已通关</span> : null}
        {lesson.runtimeOptions?.maxmemory ? <span className="learning-badge is-warm">内存上限 {lesson.runtimeOptions.maxmemory} · {lesson.runtimeOptions.maxmemoryPolicy}</span> : null}
        {lesson.runtimeOptions?.transactionIsolation ? <span className="learning-badge is-warm">隔离级别 {lesson.runtimeOptions.transactionIsolation}</span> : null}
        {lesson.runtimeOptions?.innodbFlushLogAtTrxCommit !== undefined ? <span className="learning-badge is-warm">flush_log={lesson.runtimeOptions.innodbFlushLogAtTrxCommit}</span> : null}
        {lesson.runtimeOptions?.restartBeforeVerify ? <span className="learning-badge is-warm">验收前真实 SIGKILL 断电重启</span> : null}
        <span className="learning-badge">{lesson.kind}</span>
      </div>
    </header>

    <div className={`learning-environment ${envPrepared ? 'is-ready' : ''}`}>
      <div className="learning-env-row">
        <strong>
          {envPrepared
            ? (isMysql ? '● 本机 Go / MySQL (InnoDB) 沙箱已就绪' : '● 本机 Go / Redis 沙箱已就绪')
            : envReady ? '○ 首次使用需准备实验依赖与模板' : '○ 检查运行环境'}
        </strong>
        <div className="learning-env-actions">
          {!envPrepared ? <Button variant="primary" disabled={!!busy || !envReady} onClick={onPrepare}>准备实验依赖</Button> : null}
          <Button variant="text" disabled={!!busy} onClick={onDetect}>重新检测</Button>
        </div>
      </div>
      {!envPrepared ? <p>{envMessage ?? `正在检测本机 Go、${isMysql ? 'MySQL' : 'Redis'} 与 macOS 沙箱…`}</p> : null}
      <details>
        <summary>沙箱隔离与运行环境详情</summary>
        <p>{environment?.go || 'Go 未检测'} · {isMysql ? (environment?.mysql || 'MySQL 未检测') : (environment?.redis || 'Redis 未检测')}</p>
        <p>
          {isMysql
            ? '每次运行都会在临时目录通过 APFS 克隆全新专属 MySQL (InnoDB) 实例（Unix socket 隔离、无 TCP 暴露、开启 performance_schema），程序退出自动销毁。'
            : '每次运行都会在临时目录拉起全新专属 Redis（Unix socket 隔离、无 TCP 暴露、不触碰个人目录），程序退出自动回收。'}
        </p>
      </details>
    </div>

    <div className="learning-mode" role="group" aria-label="实验模式">
      <Button aria-pressed={mode === 'example'} disabled={!!busy} onClick={() => onMode('example')}>
        ① 跑通示例 {progress?.examplePassed ? '✓' : ''}
      </Button>
      <Button aria-pressed={mode === 'challenge'} disabled={!!busy} onClick={() => onMode('challenge')}>
        ② 实战排错挑战 {progress?.challengePassed ? '✓' : ''}
      </Button>
    </div>

    <div className={`learning-task ${mode === 'challenge' ? 'is-challenge' : ''}`}>
      <strong>{mode === 'example' ? '第一步：运行示例，建立直觉' : '实战排错任务'}</strong>
      <p>
        {mode === 'example'
          ? (isMysql
            ? '先读一遍标准实现并运行观察真实 EXPLAIN / 并发输出与 InnoDB 表索引快照，再切换到「② 实战排错挑战」亲手修复真实线上故障。'
            : '先读一遍标准实现并运行观察真实输出与 Redis 键值变化，再切换到「② 实战排错挑战」亲手修复真实线上漏洞。')
          : `${lesson.task}（建议先直接点一次「运行并验收」亲眼复现故障，再动手修复！）`}
      </p>
    </div>

    {lesson.commands.length > 0 ? (
      <details className="learning-commands-card learning-lab-commands" open>
        <summary className="learning-lab-commands-summary">
          <span className="learning-eyebrow">核心命令速查 · 写代码随时复制</span>
          <span className="learning-muted">点击卡片即可复制（可折叠）</span>
        </summary>
        <div className="learning-commands-grid">
          {lesson.commands.map(item => (
            <button
              key={item.cmd}
              type="button"
              className="learning-command-chip"
              onClick={() => void copyCommand(item.cmd)}
              title="点击复制命令"
            >
              <code>{item.cmd}</code>
              <span>{copiedCmd === item.cmd ? '✓ 已复制' : item.desc}</span>
            </button>
          ))}
        </div>
      </details>
    ) : null}

    {isMysql && lesson.baseSchema?.trim() ? (
      <details className="learning-base-schema">
        <summary>
          <span>查看本节自动继承的前置表结构（schema_base.sql · 沙箱已预建，可直接查询/INSERT/ALTER）</span>
        </summary>
        <pre>{lesson.baseSchema}</pre>
      </details>
    ) : null}

    <div className="learning-editor-shell">
      <label className="learning-code-label" htmlFor="learning-go-code">
        <span>run.go · {mode === 'example' ? '标准示例' : '待修复业务代码'}</span>
        <span>支持 Tab 缩进 · ⌘↵ 运行 · 自动保存</span>
      </label>
      <TextArea
        id="learning-go-code"
        className="learning-code"
        value={code}
        onChange={event => onCode(event.target.value)}
        spellCheck={false}
        maxLength={40000}
        disabled={!!busy}
        aria-label="Go 实验代码"
        onKeyDown={handleEditorKeyDown}
      />
    </div>

    <div className="learning-run-actions">
      <Button variant="primary" disabled={!!busy || !envPrepared} onClick={onRun}>
        {busy ? `${busy}… ${elapsed}s` : '运行并验收 ⌘↵'}
      </Button>
      <Button disabled={!!busy} onClick={() => onOpenTrae(false)}>
        打开 Trae 尝试 ↗
      </Button>
      {busy ? <Button onClick={onCancel}>停止运行</Button> : <Button onClick={onReset}>重置模板</Button>}
      <Button variant="text" disabled={!!busy} onClick={onAskAI}>发给右侧 AI 助教诊断 →</Button>
    </div>

    {traeResult ? (
      <div className="learning-trae-banner" role="status">
        <div className="learning-trae-banner-main">
          <strong>{traeResult.launched ? '✓ 已在 Trae 打开零配置实验工程' : '已生成实验工程目录'}</strong>
          <p>{traeResult.message}</p>
          <code>{traeResult.dir}</code>
        </div>
        <div className="learning-trae-banner-actions">
          <Button variant="text" disabled={!!busy} onClick={() => onOpenTrae(true)}>重置 Trae 模板</Button>
        </div>
      </div>
    ) : null}

    {mode === 'challenge' ? (
      <div className="learning-help">
        <div className="learning-help-actions">
          <Button variant="text" disabled={!!busy || hints >= lesson.hints.length} onClick={onHint}>
            查看提示 ({hints}/{lesson.hints.length})
          </Button>
          <Button variant="text" disabled={!!busy || solutionVisible} onClick={onSolution}>
            查看参考解法
          </Button>
          {solutionVisible ? (
            <Button variant="text" disabled={!!busy} onClick={onApplySolution}>
              一键填入参考解法
            </Button>
          ) : null}
        </div>
        {lesson.hints.slice(0, hints).map((hint, idx) => (
          <p key={hint} className="learning-hint-item"><strong>提示 {idx + 1}：</strong><InlineText text={hint} /></p>
        ))}
        {solutionVisible ? (
          <details open className="learning-solution-box">
            <summary>参考解法（run.go）</summary>
            <pre>{lesson.solution}</pre>
          </details>
        ) : null}
      </div>
    ) : null}

    <details className="learning-scaffold">
      <summary>查看公共入口（entry.go：{isMysql ? 'MySQL InnoDB 连接池、超时 context 与验收入口' : 'Redis 连接、超时 context 与验收入口'}）</summary>
      <pre>{entrySourceFor(lesson.engine)}</pre>
    </details>

    <section className="learning-result" aria-label="实验运行与验收结果" aria-live="polite">
      <div className="learning-result-title">
        <h3>运行与验收结果</h3>
        {result ? (
          <span className={`learning-badge ${result.outcome === 'passed' ? 'is-success' : 'is-warning'}`}>
            {result.outcome === 'passed' ? '✓ 全部通过' : result.outcome === 'cancelled' ? '已停止' : '× 尚未通过'}
          </span>
        ) : null}
      </div>
      {result && parsed ? <>
        <p className="learning-muted">
          {result.mode === 'example' ? '示例运行' : '实战挑战'} · 耗时 {(result.durationMs / 1000).toFixed(1)}s · {new Date(result.at).toLocaleTimeString()}
        </p>
        {result.checks.length > 0 ? (
          <ul className="learning-checks">
            {result.checks.map((check, index) => (
              <li key={index} className={check.passed ? 'check-pass' : 'check-fail'}>
                <strong>{check.passed ? '✓' : '×'} {check.label}</strong>
                <span>实际观测：{check.detail}</span>
              </li>
            ))}
          </ul>
        ) : null}

        <div className="learning-output-block">
          <div className="learning-sub-label">程序输出 / EXPLAIN 与诊断信息</div>
          <pre className="learning-output" tabIndex={0}>{parsed.stdout || '程序运行完成，无标准输出。'}</pre>
        </div>

        {parsed.tables.length > 0 ? (
          <div className="learning-keys-snapshot">
            <div className="learning-sub-label">InnoDB 实时表与索引快照（运行结束后实测）</div>
            <div className="learning-table-wrap">
              <table className="learning-table learning-keys-table">
                <thead>
                  <tr><th>表名</th><th>引擎</th><th>估算行数</th><th>物理页占用</th><th>已建索引</th></tr>
                </thead>
                <tbody>
                  {parsed.tables.map(item => (
                    <tr key={item.name}>
                      <td><code>{item.name}</code></td>
                      <td><span className="learning-type-pill">{item.engine}</span></td>
                      <td>{item.rows}</td>
                      <td>{item.size}</td>
                      <td><code>{item.indexes}</code></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}

        {parsed.keys.length > 0 ? (
          <div className="learning-keys-snapshot">
            <div className="learning-sub-label">Redis 实时键值快照（运行结束后实测，最多 12 个键）</div>
            <div className="learning-table-wrap">
              <table className="learning-table learning-keys-table">
                <thead>
                  <tr><th>Key</th><th>类型</th><th>剩余 TTL</th><th>内容摘要</th></tr>
                </thead>
                <tbody>
                  {parsed.keys.map(item => (
                    <tr key={item.key}>
                      <td><code>{item.key}</code></td>
                      <td><span className="learning-type-pill">{item.type}</span></td>
                      <td><span className={`learning-ttl-pill is-${item.ttlTone}`}>{item.ttlText}</span></td>
                      <td>{item.summary || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}
      </> : (
        <p className="learning-muted">
          {isMysql
            ? '点击「运行并验收」后，将展示真实 Go 编译输出、EXPLAIN 计划、逐项状态验收以及本次沙箱 InnoDB 表与索引物理占用快照。'
            : '点击「运行并验收」后，将展示真实 Go 编译输出、逐项状态验收结果以及本次沙箱 Redis 中的实时键值与 TTL 快照。'}
        </p>
      )}
    </section>
  </section>;
}
