import { Phonetic } from './Phonetic';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { type TranslationDirection, type TranslationResult, type TranslationStatus } from '@shared/contracts/translation';
import type { ExecutionMetrics as ExecutionMetricsData } from '@shared/contracts/ai-execution';
import { selectedModelName, type ModelSelection } from '@shared/contracts/models';
import type { ResolvedSelectionActions } from '@shared/contracts/selection-actions';
import { Button, IconButton } from '@renderer/components/Button';
import { Select } from '@renderer/components/Select';
import { Icon } from '@renderer/components/Icon';
import { LoadingIndicator } from '@renderer/components/LoadingIndicator';
import { ExecutionMetrics } from '@renderer/components/ExecutionMetrics';
import { SelectionActionsHost } from '@renderer/features/selection-actions/SelectionActionsHost';
import { EnglishStudy } from './EnglishStudy';
import { Vocabulary } from './Vocabulary';
import './translation.css';

const directions = [{ value: 'en-zh', label: '英语' }, { value: 'zh-en', label: '中文' }] as const;
const modelLabels = { unloaded: '未加载', loading: '加载中', ready: '就绪', failed: '服务失败' };

export function Translation({ active, blocked = false, selection, modelChanging, selectionActions }: {
  active: boolean; blocked?: boolean; selection?: ModelSelection; modelChanging: boolean;
  selectionActions: ResolvedSelectionActions;
}) {
  const rootRef = useRef<HTMLElement>(null);
  const [modal, setModal] = useState<'study' | 'vocabulary'>();
  const [direction, setDirection] = useState<TranslationDirection>('en-zh');
  const [draft, setDraft] = useState('');
  const [result, setResult] = useState<TranslationResult>();
  const [lastMetrics, setLastMetrics] = useState<{ value: ExecutionMetricsData; previousDraft: boolean }>();
  const [model, setModel] = useState<TranslationStatus>({ revision: -1, phase: 'unloaded' });
  const [phase, setPhase] = useState<'idle' | 'generating' | 'stopping'>('idle');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [runningSelection, setRunningSelection] = useState<ModelSelection>();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const mounted = useRef(false);
  const request = useRef<{ id: string; cancelled: boolean; draftRevision: number } | undefined>(undefined);
  const draftRevision = useRef(0);
  const modelRevision = useRef(-1);
  const busy = phase !== 'idle';
  const displayedSelection = busy ? runningSelection : selection;
  const offline = displayedSelection?.mode === 'offline';

  useEffect(() => {
    mounted.current = true;
    let disposed = false;
    const accept = (value: TranslationStatus) => {
      if (disposed || value.revision <= modelRevision.current) return;
      modelRevision.current = value.revision; setModel(value);
    };
    const off = window.huanApp.translation.onStatus(accept);
    void window.huanApp.translation.getStatus().then(accept, failure => {
      if (!disposed) setError(String(failure));
    });
    return () => {
      mounted.current = false;
      disposed = true; off();
      const run = request.current;
      if (run) { run.cancelled = true; void window.huanApp.translation.stop(run.id).catch(() => undefined); }
    };
  }, []);

  function stop(leaving = false) {
    const run = request.current;
    if (!run) return;
    run.cancelled = true;
    setPhase('stopping');
    setNotice(leaving ? '' : '已请求停止，正在等待请求结束…');
    void window.huanApp.translation.stop(run.id).catch(failure => {
      if (mounted.current && request.current === run) { setError(String(failure)); setPhase('generating'); }
    });
  }
  const onLeave = useEffectEvent(() => stop(true));
  useEffect(() => {
    if (!active) { onLeave(); setModal(undefined); }
    else textarea.current?.focus();
  }, [active]);

  async function submit() {
    if (!active || !selection || modelChanging || request.current || !draft.trim()) return;
    const run = { id: crypto.randomUUID(), cancelled: false, draftRevision: draftRevision.current };
    request.current = run; setRunningSelection(selection); setPhase('generating'); setError(''); setNotice(''); setResult(undefined); setLastMetrics(undefined);
    try {
      const answer = await window.huanApp.translation.translate({ requestId: run.id, text: draft, direction });
      if (!mounted.current || request.current !== run) return;
      // 统计属于本次请求，停止或编辑原文后仍保留；译文继续遵守取消与草稿版本检查。
      if (answer.metrics) setLastMetrics({ value: answer.metrics, previousDraft: draftRevision.current !== run.draftRevision });
      // 切页或停止后不接纳迟到译文；不将上一请求内容填入新草稿。
      if (run.cancelled) return;
      // 生成期间仍可编辑原文，即使改回原内容，也不能展示旧版本的译文。
      if (draftRevision.current !== run.draftRevision) {
        if (answer.error) setError(answer.error);
        setNotice('原文已修改，请重新翻译。');
        return;
      }
      setResult(answer);
      if (answer.error) setError(answer.error);
      if (answer.warning) setNotice(answer.warning);
      if (answer.status === 'stopped') setNotice('已停止。');
    } catch (failure) {
      if (mounted.current && request.current === run && !run.cancelled) setError(String(failure));
    } finally {
      if (mounted.current && request.current === run) { request.current = undefined; setPhase('idle'); if (run.cancelled) setNotice('已停止。'); }
    }
  }

  function changeDirection(value: TranslationDirection) {
    if (busy) return;
    draftRevision.current++;
    setDirection(value); setResult(undefined); setLastMetrics(undefined); setError(''); setNotice('');
  }
  function swap() {
    if (busy) return;
    if (result?.status === 'complete') setDraft(result.text);
    changeDirection(direction === 'en-zh' ? 'zh-en' : 'en-zh');
  }
  function clear() { draftRevision.current++; setDraft(''); setResult(undefined); setLastMetrics(undefined); setError(''); setNotice(''); textarea.current?.focus(); }

  async function copy() {
    if (!result?.text) return;
    try { await window.huanApp.translation.copy(result.text); setNotice('已复制译文。'); }
    catch (failure) { setError(String(failure)); }
  }

  return <section ref={rootRef} className="translation-page" hidden={!active} aria-labelledby="translation-title">
    <SelectionActionsHost
      scope={`translation:${direction}:${JSON.stringify(selection)}`}
      containerRef={rootRef}
      active={active && !blocked && !modal}
      actions={{ translate: selectionActions.translate, quote: false }}
      translateReady={!!selection && !modelChanging && !blocked}
    />
    <div className="translation-content">
      <header className="translation-heading">
        <h1 id="translation-title">翻译</h1>
        <div className="translation-study-actions"><Button disabled={busy || modelChanging} onClick={() => setModal('study')}>英语学习</Button><Button onClick={() => setModal('vocabulary')}>生词本</Button></div>
        <span className={`translation-model translation-model--${offline ? model.phase : 'ready'}`} role="status">
          <span className="translation-model-dot" />{offline ? '离线' : '在线'} · {displayedSelection ? selectedModelName(displayedSelection) : '读取配置中'}{offline ? ` · ${modelLabels[model.phase]}` : ''}
        </span>
      </header>
      <form onSubmit={event => { event.preventDefault(); void submit(); }}>
        <div className="translation-languages" role="group" aria-label="翻译方向">
          <Select<TranslationDirection> aria-label="原文语言" value={direction} options={directions} disabled={busy} onValueChange={changeDirection} />
          <IconButton icon="swap" label="交换语言" disabled={busy} onClick={swap} />
          <Select<TranslationDirection> aria-label="译文语言" value={direction}
            options={[{ value: 'en-zh', label: '中文' }, { value: 'zh-en', label: '英语' }]} disabled={busy} onValueChange={changeDirection} />
        </div>
        <div className="translation-panels">
          <div className="translation-panel">
            <div className="translation-panel-heading"><label htmlFor="translation-source">原文</label>
              <IconButton icon="close" label="清空原文" disabled={busy || !draft} onClick={clear} /></div>
            <textarea ref={textarea} id="translation-source" placeholder="输入或粘贴需要翻译的文字…" value={draft}
              onChange={event => { draftRevision.current++; setDraft(event.target.value); setResult(undefined); setLastMetrics(undefined); setError(''); setNotice(''); }}
              onKeyDown={event => {
                if (event.metaKey && event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); void submit(); }
              }} />
          </div>
          <div className="translation-panel translation-panel--output" aria-busy={busy}>
            <div className="translation-panel-heading"><label htmlFor="translation-output">译文</label>
              <Button className="translation-copy" disabled={busy || !result?.text} onClick={() => void copy()}>
                <Icon name="copy" />复制</Button></div>
            <textarea id="translation-output" placeholder={busy ? '翻译完成后，译文将显示在这里…' : '译文将显示在这里'} value={result?.text ?? ''} readOnly />
          </div>
        </div>
        <Phonetic value={result?.phonetic} />
        {lastMetrics ? <ExecutionMetrics metrics={lastMetrics.value} label={lastMetrics.previousDraft ? '上次请求用量' : undefined} /> : null}
        <div className="translation-actions">
          <span className="translation-shortcut"><kbd>⌘ Enter</kbd> 翻译 <span aria-hidden="true">·</span> Enter 换行</span>
          <div>{busy ? <Button variant="primary" disabled={phase === 'stopping'} onClick={() => stop()}>{phase === 'stopping' ? '正在停止…' : '停止'}</Button>
            : <Button variant="primary" type="submit" disabled={!selection || modelChanging || !draft.trim()}>翻译</Button>}
          </div>
        </div>
        {busy ? <LoadingIndicator label={phase === 'stopping' ? '正在停止请求…' : offline && model.phase === 'loading' ? '正在加载本地模型…' : '正在翻译…'} /> : null}
        {error ? <pre className="translation-error" role="alert">{error}</pre> : null}
        {offline && model.error && !error.endsWith(model.error) ? <pre className="translation-error" role="alert">{model.error}</pre> : null}
        {notice ? <p className="translation-notice" role="status">{notice}</p> : null}
      </form>
    </div>
    {modal === 'study' ? <EnglishStudy onClose={() => setModal(undefined)} enabled={!!selection && !modelChanging}
      modelKey={JSON.stringify(selection ?? null)} /> : null}
    {modal === 'vocabulary' ? <Vocabulary onClose={() => setModal(undefined)} /> : null}
  </section>;
}
