import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Button } from '@renderer/components/Button';
import type { ChatQuote } from '@shared/contracts/ai';
import type { LearningEnvironment, LearningMode, LearningResult, LearningReply, LearningState, LessonProgress, OpenInTraeResult } from '@shared/contracts/engineering';
import type { LearningLesson } from '@shared/engineering/course';
import { ExperimentPanel } from './ExperimentPanel';

function unwrap<T>(reply: LearningReply<T>): T {
  if (!reply.ok) throw new Error(reply.message);
  return reply.value;
}

export interface LabHandle {
  flush(): Promise<boolean>;
  openInTrae(reset?: boolean): Promise<void>;
}

export const EngineeringLab = forwardRef<LabHandle, {
  lesson: LearningLesson;
  onBusy(value: boolean): void;
  onStateChange(state: LearningState): void;
  onSendQuote(quote: ChatQuote): boolean;
  onTraeOpened?(): void;
}>(function EngineeringLab({ lesson, onBusy, onStateChange, onSendQuote, onTraeOpened }, ref) {
  const [progress, setProgress] = useState<LessonProgress>();
  const [environment, setEnvironment] = useState<LearningEnvironment>();
  const [mode, setMode] = useState<LearningMode>('example');
  const [code, setCode] = useState(lesson.example);
  const [loaded, setLoaded] = useState(false);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState('');
  const lock = useRef(false);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [result, setResult] = useState<LearningResult>();
  const [hints, setHints] = useState(0);
  const [solutionVisible, setSolutionVisible] = useState(false);
  const [resetPending, setResetPending] = useState(false);
  const [traeResult, setTraeResult] = useState<OpenInTraeResult>();
  const currentCode = useRef(code);
  const dirty = useRef(false);
  const revision = useRef(0);
  const cancelled = useRef(false);

  useEffect(() => {
    let disposed = false;
    setLoaded(false);
    setMode('example');
    setHints(0);
    setSolutionVisible(false);
    setResetPending(false);
    setTraeResult(undefined);
    setStatus('');
    void Promise.all([window.huanApp.engineering.load(), window.huanApp.engineering.environment()])
      .then(([data, env]) => {
        if (disposed) return;
        const fullState = unwrap(data);
        onStateChange(fullState);
        const p = fullState.lessons[lesson.id];
        setProgress(p);
        setEnvironment(unwrap(env));
        currentCode.current = p?.exampleCode ?? lesson.example;
        setCode(currentCode.current);
        setResult(p?.results.find(item => item.mode === 'example'));
        dirty.current = false;
        setLoaded(true);
      })
      .catch(err => { if (!disposed) setError(String(err)); });
    return () => { disposed = true; };
  }, [lesson, retry, onStateChange]);

  const save = useCallback(async () => {
    if (!loaded || !dirty.current) return progress;
    const epoch = revision.current;
    const fullState = unwrap(await window.huanApp.engineering.save({
      lessonId: lesson.id,
      mode,
      code: currentCode.current,
      note: progress?.note ?? '',
      read: true
    }));
    const next = fullState.lessons[lesson.id];
    if (epoch === revision.current) {
      dirty.current = false;
      setProgress(next);
      onStateChange(fullState);
      setStatus('草稿已自动保存');
    }
    return next;
  }, [loaded, progress, lesson.id, mode, onStateChange]);

  const openInTrae = useCallback(async (reset = false) => {
    if (lock.current) return;
    lock.current = true;
    cancelled.current = false;
    setBusy('准备 Trae 工程');
    onBusy(true);
    setError('');
    try {
      await save();
      const res = unwrap(await window.huanApp.engineering.openInTrae({
        lessonId: lesson.id,
        mode,
        reset
      }));
      setTraeResult(res);
      setStatus(res.message);
      if (res.launched) onTraeOpened?.();
    } catch (err) {
      setError(String(err));
    } finally {
      lock.current = false;
      setBusy('');
      onBusy(false);
    }
  }, [lesson.id, mode, onBusy, onTraeOpened, save]);

  useImperativeHandle(ref, () => ({
    async flush() {
      if (lock.current) return false;
      lock.current = true;
      try {
        while (dirty.current) await save();
        return true;
      } catch (err) {
        setError(String(err));
        return false;
      } finally {
        lock.current = false;
      }
    },
    openInTrae
  }), [openInTrae, save]);

  useEffect(() => {
    if (!dirty.current || busy) return;
    const timer = setTimeout(() => { void save().catch(err => setError(String(err))); }, 650);
    return () => clearTimeout(timer);
  }, [code, mode, busy, save]);

  useEffect(() => {
    if (!busy) { setElapsed(0); return; }
    const start = Date.now();
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [busy]);

  useEffect(() => {
    const preventLoss = (event: BeforeUnloadEvent) => {
      if (dirty.current || lock.current) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', preventLoss);
    return () => window.removeEventListener('beforeunload', preventLoss);
  }, []);

  function edit(value: string) {
    dirty.current = true;
    revision.current++;
    currentCode.current = value;
    setCode(value);
    setStatus('正在保存草稿…');
  }

  async function guard(label: string, action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    cancelled.current = false;
    setBusy(label);
    onBusy(true);
    setError('');
    try { await action(); }
    catch (err) { setError(String(err)); }
    finally { lock.current = false; setBusy(''); onBusy(false); }
  }

  function sendLabToAI() {
    const modeLabel = mode === 'example' ? '示例模式' : '实战排错挑战';
    const failedChecks = result?.checks.filter(c => !c.passed).map(c => `- [未通过] ${c.label}: ${c.detail}`).join('\n');
    const summaryParts = [
      `【章节】${lesson.title}（${modeLabel}）`,
      mode === 'challenge' ? `【任务】${lesson.task}` : '',
      `【当前代码】\n${currentCode.current.slice(0, 3200)}`,
      failedChecks ? `【未通过验收项】\n${failedChecks}` : '',
      result?.output ? `【运行输出片段】\n${result.output.slice(0, 1400)}` : ''
    ].filter(Boolean);
    const text = summaryParts.join('\n\n').slice(0, 5800);
    if (onSendQuote({ id: crypto.randomUUID(), title: `实验诊断 · ${lesson.title}`, text })) {
      setStatus('已把代码与运行结果添加到右侧 AI 对话框，可直接提问。');
    }
  }

  return <section className="learning-inline-lab">
    {error ? <p className="learning-alert" role="alert">{error}</p> : null}
    {!loaded ? (
      <div className="learning-lab-loading">
        <p>{error ? '实验暂时不可用，正文仍可继续阅读。' : '正在准备实验工作台…'}</p>
        {error ? <Button onClick={() => { setError(''); setRetry(value => value + 1); }}>重试载入</Button> : null}
      </div>
    ) : <>
      <ExperimentPanel
        lesson={lesson}
        code={code}
        mode={mode}
        environment={environment}
        busy={busy}
        elapsed={elapsed}
        result={result}
        progress={progress}
        hints={hints}
        solutionVisible={solutionVisible}
        traeResult={traeResult}
        onCode={edit}
        onHint={() => setHints(value => Math.min(value + 1, lesson.hints.length))}
        onMode={nextMode => {
          if (mode === nextMode) return;
          void guard('切换模式', async () => {
            const p = await save();
            setMode(nextMode);
            const next = nextMode === 'example' ? (p?.exampleCode ?? lesson.example) : (p?.challengeCode ?? lesson.challenge);
            currentCode.current = next;
            setCode(next);
            setHints(0);
            setSolutionVisible(false);
            setResetPending(false);
            setTraeResult(undefined);
            setResult(p?.results.find(item => item.mode === nextMode));
          });
        }}
        onRun={() => void guard(lesson.engine === 'mysql' ? '编译并运行 Go + MySQL' : '编译并运行 Go + Redis', async () => {
          await save();
          if (cancelled.current) return;
          const outcome = unwrap(await window.huanApp.engineering.run({
            lessonId: lesson.id,
            mode,
            code: currentCode.current
          }));
          setResult(outcome);
          const refreshed = unwrap(await window.huanApp.engineering.load());
          onStateChange(refreshed);
          setProgress(refreshed.lessons[lesson.id]);
          setStatus(outcome.outcome === 'passed' ? '全部验收通过，进度已记录！' : '运行完成，请对照验收项排查。');
        })}
        onCancel={() => {
          cancelled.current = true;
          void window.huanApp.engineering.cancel().then(unwrap).catch(err => setError(String(err)));
        }}
        onPrepare={() => void guard('准备实验依赖与模板', async () => setEnvironment(unwrap(await window.huanApp.engineering.prepare())))}
        onDetect={() => void guard('检测环境', async () => setEnvironment(unwrap(await window.huanApp.engineering.environment())))}
        onReset={() => setResetPending(true)}
        onSolution={() => void guard('载入参考解法', async () => {
          await save();
          const refreshed = unwrap(await window.huanApp.engineering.solution(lesson.id));
          onStateChange(refreshed);
          setProgress(refreshed.lessons[lesson.id]);
          setSolutionVisible(true);
        })}
        onApplySolution={() => {
          edit(lesson.solution);
          setStatus('已填入参考解法，可按 ⌘↵ 运行验证。');
        }}
        onAskAI={sendLabToAI}
        onOpenTrae={reset => void openInTrae(reset)}
      />
      {resetPending ? (
        <div className="learning-reset">
          <p>确定将当前代码恢复为本模式的初始模板？未保留的修改会被覆盖。</p>
          <Button disabled={!!busy} onClick={() => { edit(mode === 'example' ? lesson.example : lesson.challenge); setResetPending(false); }}>
            确认重置
          </Button>
          <Button onClick={() => setResetPending(false)}>取消</Button>
        </div>
      ) : null}
      {status ? <p className="learning-muted learning-lab-status" role="status">{status}</p> : null}
    </>}
  </section>;
});
