// 设置编辑器：草稿与已保存值分离，只有点击保存才请求主进程持久化。
import { useEffect, useRef, useState } from 'react';
import { SYSTEM_PAGES, SYSTEM_PAGE_NAMES, PLATFORMS, PLATFORM_NAMES, type Platform, type SessionModes, type SessionMode, type Settings, type SettingsResult } from '@shared/contracts/settings';
import { Button, IconButton } from '@renderer/components/Button';
import { Tabs } from '@renderer/components/Tabs';
import { SourceCard } from './SourceCard';
import { SessionCard } from './SessionCard';
import { AICard } from './AICard';
import { SelectionActionsCard } from './SelectionActionsCard';
import { SubtitleCard } from './SubtitleCard';
import { Input } from '@renderer/components/Input';
import { TerrainCard } from './TerrainCard';
import './settings.css';

export function SettingsPanel({ onClose, onSaved, initialTab = 'sources' }: {
  onClose(): void; onSaved(): void; initialTab?: 'sources' | 'ai' | 'selection' | 'subtitles' | 'terrain';
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<Settings>();
  const [autoRoot, setAutoRoot] = useState('');
  const [baseline, setBaseline] = useState('');
  // 修订标识原样交回主进程，用于检查用户编辑期间磁盘配置是否已变化。
  const [revision, setRevision] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [fields, setFields] = useState<Partial<Record<Platform, string>>>({});
  const [confirmClose, setConfirmClose] = useState(false);
  const [tab, setTab] = useState<'navigation' | 'sources' | 'sessions' | 'ai' | 'selection' | 'subtitles' | 'terrain'>(initialTab);
  const [keyChange, setKeyChange] = useState<string | null>();
  const [openaiKeyChange, setOpenAIKeyChange] = useState<string | null>();
  const [openaiMessage, setOpenAIMessage] = useState('');
  const [subtitleKeyChange, setSubtitleKeyChange] = useState<string | null>();
  const [aiMessage, setAIMessage] = useState('');
  const [activeModes, setActiveModes] = useState<SessionModes>();
  const [sessionMessage, setSessionMessage] = useState('');
  const dirty = openaiKeyChange !== undefined || keyChange !== undefined || subtitleKeyChange !== undefined || (!!draft && JSON.stringify(draft) !== baseline);

  function accept(result: SettingsResult) {
    if (!result.ok) { setMessage(result.message); return; }
    setDraft(result.settings);
    setBaseline(JSON.stringify(result.settings));
    setRevision(result.revision);
    setMessage('');
  }
  useEffect(() => {
    // 原生 dialog 提供模态焦点管理；清理函数兼容开发模式下的重复挂载。
    const element = dialog.current!;
    element.showModal();
    let cancelled = false;
    void window.huanApp.settings.load().then(
      (result) => { if (!cancelled) accept(result); },
      error => { if (!cancelled) setMessage(String(error)); }
    ).finally(() => { if (!cancelled) setLoading(false); });
    void window.huanApp.terrain.autoRoot().then(value => { if (!cancelled) setAutoRoot(value); }, () => { if (!cancelled) setMessage('无法读取地形默认目录。'); });
    void window.huanApp.browser.sessionModes().then(
      (value) => { if (!cancelled) setActiveModes(value); },
      error => { if (!cancelled) setSessionMessage(String(error)); }
    );
    return () => { cancelled = true; element.close(); };
  }, []);
  useEffect(() => {
    // 退出应用或卸载页面时保护草稿；最终是否放弃由主进程的原生确认框决定。
    if (!dirty && !busy) return;
    const prevent = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', prevent);
    return () => window.removeEventListener('beforeunload', prevent);
  }, [dirty, busy]);

  async function retry() {
    setLoading(true);
    try { accept(await window.huanApp.settings.load()); }
    catch (error) { setMessage(String(error)); }
    finally { setLoading(false); }
  }
  function requestClose() {
    // 关闭按钮、取消和 Escape 复用同一条离开规则。
    if (busy) return;
    if (dirty) setConfirmClose(true);
    else onClose();
  }
  function update(platform: Platform, change: Partial<Settings['sources'][Platform]>) {
    // 只更新当前平台的草稿，并清除它的旧校验提示，不影响其他平台输入。
    setDraft((previous) => previous ? {
      ...previous, sources: { ...previous.sources, [platform]: { ...previous.sources[platform], ...change } }
    } : previous);
    setFields((previous) => ({ ...previous, [platform]: undefined }));
    setMessage('');
  }
  async function choose(platform: Platform) {
    setBusy(true);
    try {
      const result = await window.huanApp.settings.chooseFile();
      if (!result.ok) setMessage(result.message);
      // 取消系统文件选择器不等于清空路径，保留用户之前的输入。
      else if (result.path !== null) update(platform, { path: result.path });
    } catch (error) { setMessage(String(error)); }
    finally { setBusy(false); }
  }
  async function chooseTerrain(target: 'terrain' | 'studio' = 'terrain') {
    setBusy(true);
    try {
      const result = await window.huanApp.settings.chooseDirectory();
      if (!result.ok) setMessage(result.message);
      else if (result.path !== null) setDraft(previous => previous ? { ...previous, [target]: { dataDir: result.path ?? '' } } : previous);
    } catch { setMessage('无法选择目录，请重试。'); }
    finally { setBusy(false); }
  }
  async function save() {
    if (!draft || busy) return;
    setBusy(true);
    setMessage('');
    setFields({});
    try {
      const result = await window.huanApp.settings.save(draft, revision, keyChange, subtitleKeyChange, openaiKeyChange);
      // 保存失败不关闭面板，也不重置草稿，方便修正后重试。
      if (!result.ok) {
        setMessage(result.message); setFields(result.fields ?? {});
        if (result.fields) setTab('sources');
        return;
      }
      setKeyChange(undefined); setSubtitleKeyChange(undefined); setOpenAIKeyChange(undefined); onSaved();
    } catch (error) { setMessage(`未能确认保存结果，输入已保留：${String(error)}`); }
    finally { setBusy(false); }
  }
  function updateMode(platform: Platform, mode: SessionMode) {
    setDraft((previous) => previous ? { ...previous, sessions: { ...previous.sessions, [platform]: mode } } : previous);
  }
  async function testKey(provider: 'deepseek' | 'openai' = 'deepseek') {
    const feedback = provider === 'openai' ? setOpenAIMessage : setAIMessage;
    setBusy(true); feedback('正在测试…');
    try {
      const result = await window.huanApp.ai.testKey((provider === 'openai' ? openaiKeyChange : keyChange) ?? '', provider);
      feedback(result.ok ? result.value : result.message);
    } catch (error) { feedback(String(error)); }
    finally { setBusy(false); }
  }
  async function clearSession(platform: Platform) {
    if (busy || dirty) return;
    setBusy(true);
    setSessionMessage('');
    try {
      // 主进程再显示原生确认框；取消不会关闭页面或清除任何数据。
      const result = await window.huanApp.browser.clearSession(platform);
      if (!result.ok) setSessionMessage(result.message);
      else if (!result.cancelled) setSessionMessage(`${PLATFORM_NAMES[platform]} 的本地会话已清除，收藏保持不变。`);
    } catch (error) { setSessionMessage(String(error)); }
    finally { setBusy(false); }
  }
  return (
    <dialog ref={dialog} className="settings-dialog" aria-labelledby="settings-title"
      onCancel={(event) => { event.preventDefault(); requestClose(); }}>
      <div className="settings-header">
        <div><h2 id="settings-title">设置</h2></div>
        <IconButton icon="close" label="关闭设置" disabled={busy} onClick={requestClose} />
      </div>
      <form className="settings-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <div className="settings-layout">
        <div className="settings-navigation">
        <Tabs<'navigation' | 'sources' | 'sessions' | 'ai' | 'selection' | 'subtitles' | 'terrain'> className="settings-tabs" label="设置分类" orientation="vertical" value={tab} onChange={setTab} disabled={busy || confirmClose}
          options={[{ value: 'navigation', label: '顶部导航' }, { value: 'sources', label: '收藏来源' }, { value: 'sessions', label: '登录与隐私' }, { value: 'ai', label: 'AI 伴读' }, { value: 'selection', label: '划词工具' }, { value: 'subtitles', label: '字幕服务' }, { value: 'terrain', label: '地形与模型' }]} />
        </div>
        <div className="settings-body">
          <div id="navigation-panel" role="tabpanel" aria-labelledby="navigation-tab" hidden={tab !== 'navigation'}>
            <p className="settings-description">选择顶部要展示的 Tab，保存后立即生效。至少保留一个。</p>
            {draft ? <fieldset className="settings-sources" disabled={busy || confirmClose}>
              <legend className="settings-note">显示的页面</legend>
              {SYSTEM_PAGES.map(page => <label key={page} className="source-card source-toggle">
                <input type="checkbox" checked={draft.visibleTabs.includes(page)}
                  disabled={draft.visibleTabs.length === 1 && draft.visibleTabs.includes(page)}
                  onChange={event => { const checked = event.target.checked; setDraft(previous => previous ? {
                    ...previous, visibleTabs: SYSTEM_PAGES.filter(value => value === page ? checked : previous.visibleTabs.includes(value))
                  } : previous); }} />
                {SYSTEM_PAGE_NAMES[page]}
              </label>)}
            </fieldset> : <p>正在读取设置…</p>}
          </div>
          <div id="sources-panel" role="tabpanel" aria-labelledby="sources-tab" hidden={tab !== 'sources'}>
          <p className="settings-description">选择 Obsidian 中各平台的 Markdown 文件。仅手动标记已读/未读时写回“是否已读”列，打开帖子不会改动笔记。</p>
          <p className="settings-note">启动时读取一次；保存后只重读发生变更的来源。帖子按采集日期从新到旧展示，不定时刷新。</p>
          {loading ? <p role="status">正在读取设置…</p> : null}
          {!draft && !loading ? <Button onClick={() => void retry()}>重新读取设置</Button> : null}
          {draft ? <fieldset disabled={busy || confirmClose} className="settings-sources">
            {PLATFORMS.map((platform) => <SourceCard key={platform} platform={platform} source={draft.sources[platform]}
              error={fields[platform]} onChange={(change) => update(platform, change)} onChoose={() => void choose(platform)} />)}
          </fieldset> : null}
          </div>
          <div id="sessions-panel" role="tabpanel" aria-labelledby="sessions-tab" hidden={tab !== 'sessions'}>
            <p className="settings-description">在原始网页中登录，同一平台的收藏复用会话，不同平台相互隔离。</p>
            <p className="settings-note">策略保存后需 Cmd+Q 完全退出并重启才生效，不迁移现有会话。改为仅本次运行不会删除之前保存的数据，如需移除请清除会话。</p>
            {draft ? <fieldset disabled={busy || confirmClose} className="settings-sources">
              {PLATFORMS.map((platform) => <SessionCard key={platform} platform={platform} mode={draft.sessions[platform]}
                activeMode={activeModes?.[platform]} dirty={dirty} onChange={(mode) => updateMode(platform, mode)}
                onClear={() => void clearSession(platform)} />)}
            </fieldset> : <p>请先在收藏来源页加载设置。</p>}
            {dirty ? <p className="settings-note">有未保存修改，请先保存或取消，再清除会话。</p> : null}
            <p className="settings-note">huan-app 网页会话统一存于本机 ~/.local/share/huan/browser-sessions/electron，不上传、不读取密码。清除会话同时移除 Cookie、网站存储及缓存，不影响笔记和收藏。</p>
            {sessionMessage ? <p className="session-feedback" role="status">{sessionMessage}</p> : null}
          </div>
          <div role="tabpanel" id="ai-panel" aria-labelledby="ai-tab" hidden={tab !== 'ai'}>
            {draft ? <fieldset className="settings-sources" disabled={busy || confirmClose}>
              <AICard provider="openai" credentialId={draft.openai.credentialId} value={openaiKeyChange} active={tab === 'ai'} onChange={setOpenAIKeyChange}
                notesPath={draft.notesPath} onNotesPathChange={() => undefined} localModel={draft.localModel} onLocalModelChange={() => undefined}
                onTest={() => void testKey('openai')} message={openaiMessage} />
              <AICard credentialId={draft.ai.credentialId} value={keyChange} active={tab === 'ai'} onChange={setKeyChange}
                notesPath={draft.notesPath} onNotesPathChange={notesPath => setDraft({ ...draft, notesPath })}
                localModel={draft.localModel} onLocalModelChange={change => setDraft(previous => previous ? {
                  ...previous, localModel: { ...previous.localModel, ...change }
                } : previous)}
                onTest={() => void testKey()} message={aiMessage} />
            </fieldset> : <p>正在读取设置…</p>}
          </div>
          <div role="tabpanel" id="selection-panel" aria-labelledby="selection-tab" hidden={tab !== 'selection'}>
            <p className="settings-description">按模块独立配置划选文本后的浮动操作能力，保存后立即生效，无需重启。</p>
            <p className="settings-note">划词工具仅在阅读、工程学习与翻译三个板块启用，不会干扰算法训练、灵感大脑或 3D/地形工作台。</p>
            {draft ? <fieldset className="settings-sources" disabled={busy || confirmClose}>
              <SelectionActionsCard
                value={draft.selectionActions}
                onChange={selectionActions => setDraft(previous => previous ? { ...previous, selectionActions } : previous)}
              />
            </fieldset> : <p>正在读取设置…</p>}
          </div>
          <div role="tabpanel" id="subtitles-panel" aria-labelledby="subtitles-tab" hidden={tab !== 'subtitles'}>
            {draft ? <fieldset className="settings-sources" disabled={busy || confirmClose}>
              <SubtitleCard credentialId={draft.subtitles.credentialId} value={subtitleKeyChange} active={tab === 'subtitles'} onChange={setSubtitleKeyChange} />
            </fieldset> : <p>正在读取设置…</p>}
          </div>
          <div role="tabpanel" id="terrain-panel" aria-labelledby="terrain-tab" hidden={tab !== 'terrain'}>
            {draft ? <fieldset className="settings-sources" disabled={busy || confirmClose}>
              <TerrainCard value={draft.terrain.dataDir} autoRoot={autoRoot}
                onChange={dataDir => { setDraft({ ...draft, terrain: { dataDir } }); setMessage(''); }}
                onChoose={() => void chooseTerrain()} />
              <section className="source-card">
                <h3>3d 工作台</h3>
                <label htmlFor="studio-root">模型目录</label>
                <div className="source-path-row">
                  <Input id="studio-root" value={draft.studio.dataDir} maxLength={4096}
                    onChange={event => setDraft({ ...draft, studio: { dataDir: event.target.value } })} />
                  <Button onClick={() => void chooseTerrain('studio')}>选择目录</Button>
                </div>
                <p className="settings-note">留空使用 huan-model/models/3d-model；保存后重新进入工作台加载。</p>
              </section>
            </fieldset> : <p>正在读取设置…</p>}
          </div>
          {message ? <p role="alert" className="settings-error">{message}</p> : null}
        </div>
        </div>
          {confirmClose ? <div className="discard-prompt" role="alert">
            <p>有未保存的修改，确定放弃吗？</p><div>
              <Button onClick={() => setConfirmClose(false)}>继续编辑</Button>
              <Button onClick={onClose}>放弃修改</Button>
            </div></div> : null}
        <div className="settings-footer"><span role="status">{loading ? '正在读取配置…' : dirty ? '有未保存修改' : '配置仅存本机'}</span><div>
          <Button disabled={busy || confirmClose} onClick={requestClose}>取消</Button>
          <Button type="submit" variant="primary" disabled={!draft || loading || busy || confirmClose}>
            {busy ? '处理中…' : '保存设置'}</Button>
        </div></div>
      </form>
    </dialog>
  );
}
