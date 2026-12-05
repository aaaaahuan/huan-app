import { useEffect, useRef, useState } from 'react';
import type { ChatQuote } from '@shared/contracts/ai';
import type { ReaderState } from '@shared/contracts/browser';
import { isYouTubeUrl } from '@shared/contracts/subtitles';
import { Tabs } from '@renderer/components/Tabs';
import type { ModelSelection } from '@shared/contracts/models';
import { AIChat } from '@renderer/features/ai-chat/AIChat';
import { Subtitles } from '@renderer/features/subtitles/Subtitles';
import './reading-assistant.css';

type ReadingTab = 'reading-chat' | 'reading-subtitles';
export function ReadingAssistant({ collapsed, settingsRevision, modelSelection, modelChanging, quotes, onQuotesChange, quoteFocusToken = 0, onConfigure }: {
  collapsed: boolean; settingsRevision: number; modelSelection?: ModelSelection; modelChanging: boolean;
  quotes?: ChatQuote[]; onQuotesChange?(quotes: ChatQuote[]): void; quoteFocusToken?: number;
  onConfigure(tab: 'ai' | 'subtitles'): void;
}) {
  const [page, setPage] = useState<ReaderState>();
  const [tab, setTab] = useState<ReadingTab>('reading-chat');
  const revision = useRef(-1);
  useEffect(() => {
    if (quoteFocusToken > 0) setTab('reading-chat');
  }, [quoteFocusToken]);
  useEffect(() => {
    let cancelled = false;
    const accept = (next: ReaderState) => {
      if (cancelled || next.revision <= revision.current) return;
      revision.current = next.revision;
      setPage(next);
      // 切换收藏时主进程先发布空 URL；这不是已确认离开 YouTube，不能丢失 Tab 选择。
      if ((next.url && !isYouTubeUrl(next.url)) || next.phase === 'empty') setTab('reading-chat');
    };
    const off = window.huanApp.browser.onState(accept);
    void window.huanApp.browser.get().then(accept).catch(() => undefined);
    return () => { cancelled = true; off(); };
  }, []);
  const youtube = isYouTubeUrl(page?.url ?? '');
  const active = youtube ? tab : 'reading-chat';
  return <aside id="ai-chat" className={`reading-assistant${collapsed ? ' reading-assistant--collapsed' : ''}`} aria-label="伴读面板" hidden={collapsed}>
    {youtube ? <div className="reading-assistant-header">
      <Tabs<ReadingTab> className="reading-tabs" label="伴读视图" value={active} onChange={setTab}
        options={[{ value: 'reading-chat', label: '对话' }, { value: 'reading-subtitles', label: '实时字幕' }]} />
    </div> : null}
    <AIChat tabbed={youtube} collapsed={collapsed || active !== 'reading-chat'} settingsRevision={settingsRevision} selection={modelSelection} modelChanging={modelChanging}
      quotes={quotes} onQuotesChange={onQuotesChange} onConfigure={() => onConfigure('ai')} />
    <Subtitles visible={!collapsed && active === 'reading-subtitles'} hidden={collapsed || active !== 'reading-subtitles'}
      settingsRevision={settingsRevision} onConfigure={() => onConfigure('subtitles')} />
  </aside>;
}
