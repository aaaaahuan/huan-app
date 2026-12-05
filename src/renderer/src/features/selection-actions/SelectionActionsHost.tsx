import { useEffect, useRef, useState, type RefObject } from 'react';
import type { ChatQuote } from '@shared/contracts/ai';
import {
  SELECTION_QUOTE_MAX_LENGTH,
  SELECTION_TRANSLATE_MAX_LENGTH,
  type ResolvedSelectionActions
} from '@shared/contracts/selection-actions';
import { Button } from '@renderer/components/Button';
import { Phonetic } from '@renderer/features/translation/Phonetic';
import './selection-actions.css';

interface SelectionSnapshot {
  text: string;
  context: string;
  x: number;
  y: number;
  auto: boolean;
  textarea?: HTMLTextAreaElement;
}

export interface SelectionActionsHostProps {
  scope: string;
  containerRef: RefObject<HTMLElement | null>;
  active: boolean;
  actions: ResolvedSelectionActions;
  translateReady: boolean;
  onQuote?(quote: ChatQuote): boolean;
  getQuoteTitle?(): string;
  /** 可选容器选择器：在其内部双击非英文段落时，自动选中完整段落块以便引用或翻译。 */
  blockDoubleClickSelector?: string;
}

const IGNORE_SELECTOR = '[data-selection-bubble],[data-selection-ignore],input,textarea:not([readonly]),[contenteditable="true"],button,select,dialog';
const BLOCK_SELECTOR = 'p,li,pre,blockquote,h2,h3,td';
const isEnglishWordOrPhrase = (text: string) =>
  /[a-zA-Z]/.test(text) && !/[\u3400-\u9fff]/.test(text) && !/https?:|@|[{}<>]/.test(text);

function clampPosition(rect: DOMRect) {
  return {
    x: Math.max(8, Math.min(rect.left, window.innerWidth - 348)),
    y: Math.max(64, Math.min(rect.bottom + 8, window.innerHeight - 260))
  };
}

/** 通用解耦划词操作浮层：由各业务模块按配置挂载，统一提供翻译与引用入对话区能力。 */
export function SelectionActionsHost({
  scope,
  containerRef,
  active,
  actions,
  translateReady,
  onQuote,
  getQuoteTitle,
  blockDoubleClickSelector
}: SelectionActionsHostProps) {
  const canTranslate = actions.translate;
  const canQuote = actions.quote && !!onQuote;
  const enabled = active && (canTranslate || canQuote);

  const [selected, setSelected] = useState<SelectionSnapshot>();
  const [result, setResult] = useState('');
  const [contextualText, setContextualText] = useState('');
  const [phonetic, setPhonetic] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const runRef = useRef<string | undefined>(undefined);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const selectedRef = useRef<SelectionSnapshot | undefined>(undefined);
  const expandedRef = useRef(false);
  const translateReadyRef = useRef(translateReady);
  const onQuoteRef = useRef(onQuote);
  const getQuoteTitleRef = useRef(getQuoteTitle);

  selectedRef.current = selected;
  translateReadyRef.current = translateReady;
  onQuoteRef.current = onQuote;
  getQuoteTitleRef.current = getQuoteTitle;

  const expanded = busy || !!result || !!contextualText || !!phonetic || !!error;
  expandedRef.current = expanded;

  function cancelLookup() {
    const id = runRef.current;
    runRef.current = undefined;
    if (id) void window.huanApp.translation.stop(id).catch(() => undefined);
    setBusy(false);
  }

  function close() {
    clearTimeout(timerRef.current);
    cancelLookup();
    setResult('');
    setContextualText('');
    setPhonetic('');
    setError('');
    setSelected(undefined);
  }

  async function translate(snapshot: SelectionSnapshot) {
    if (!canTranslate || !translateReadyRef.current || snapshot.text.length > SELECTION_TRANSLATE_MAX_LENGTH) return;
    cancelLookup();
    const id = crypto.randomUUID();
    runRef.current = id;
    setBusy(true);
    setError('');
    setResult('');
    setContextualText('');
    setPhonetic('');
    try {
      const response = await window.huanApp.translation.lookup({
        requestId: id,
        direction: 'en-zh',
        text: snapshot.text,
        source: {
          module: scope,
          context: snapshot.context,
          trigger: snapshot.auto ? 'double-click' : 'manual'
        }
      });
      if (runRef.current !== id) return;
      if (response.status === 'complete') {
        setResult(response.text);
        setPhonetic(response.phonetic ?? '');
        setContextualText(response.contextualText ?? '');
        if (response.warning) setError(response.warning);
      } else {
        setError(response.error ?? '翻译已停止，可重试。');
      }
    } catch (failure) {
      if (runRef.current === id) setError(String(failure));
    } finally {
      if (runRef.current === id) {
        runRef.current = undefined;
        setBusy(false);
      }
    }
  }

  function handleQuote() {
    const snapshot = selectedRef.current;
    if (!snapshot || !canQuote || !onQuoteRef.current) return;
    if (snapshot.text.length > SELECTION_QUOTE_MAX_LENGTH) return;
    const title = (getQuoteTitleRef.current?.().trim() || '选中内容').slice(0, 200);
    if (onQuoteRef.current({ id: crypto.randomUUID(), title, text: snapshot.text })) {
      close();
      if (snapshot.textarea) {
        snapshot.textarea.setSelectionRange(snapshot.textarea.selectionEnd, snapshot.textarea.selectionEnd);
      } else {
        window.getSelection()?.removeAllRanges();
      }
    }
  }

  useEffect(() => {
    close();
    if (!enabled) return;

    function readCurrentSelection(target: Element, auto: boolean): SelectionSnapshot | undefined {
      const root = containerRef.current;
      if (!root || !root.contains(target)) return undefined;

      if (target instanceof HTMLTextAreaElement && target.readOnly) {
        const text = target.value.slice(target.selectionStart, target.selectionEnd).trim();
        if (!text) return undefined;
        const pos = clampPosition(target.getBoundingClientRect());
        return { text, context: target.value.slice(0, 2000), ...pos, auto, textarea: target };
      }

      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || !selection.rangeCount) return undefined;
      if (!root.contains(selection.anchorNode) || !root.contains(selection.focusNode)) return undefined;
      const text = selection.toString().trim();
      if (!text) return undefined;
      const rect = selection.getRangeAt(0).getBoundingClientRect();
      const context = selection.anchorNode?.parentElement?.textContent?.slice(0, 2000) ?? text.slice(0, 2000);
      return { text, context, ...clampPosition(rect), auto };
    }

    function openSnapshot(snapshot: SelectionSnapshot, autoTranslate: boolean) {
      cancelLookup();
      setResult('');
      setContextualText('');
      setPhonetic('');
      setError('');
      setSelected(snapshot);
      if (autoTranslate && canTranslate && translateReadyRef.current && snapshot.text.length <= SELECTION_TRANSLATE_MAX_LENGTH) {
        void translate(snapshot);
      }
    }

    function onMouseUp(event: MouseEvent) {
      const root = containerRef.current;
      if (!(event.target instanceof Element) || !root?.contains(event.target)) return;
      if (event.target.closest(IGNORE_SELECTOR)) return;
      const target = event.target;
      clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        const snapshot = readCurrentSelection(target, false);
        if (!snapshot) {
          close();
          return;
        }
        if (!canQuote && snapshot.text.length > SELECTION_TRANSLATE_MAX_LENGTH) {
          close();
          return;
        }
        openSnapshot(snapshot, false);
      }, 220);
    }

    function onDoubleClick(event: MouseEvent) {
      const root = containerRef.current;
      if (!(event.target instanceof Element) || !root?.contains(event.target)) return;
      if (event.target.closest(IGNORE_SELECTOR)) return;
      clearTimeout(timerRef.current);

      const nativeSnapshot = readCurrentSelection(event.target, true);
      // 双击英文单词且启用了翻译时，优先保留单词选区并自动翻译。
      if (
        nativeSnapshot &&
        canTranslate &&
        nativeSnapshot.text.length <= SELECTION_TRANSLATE_MAX_LENGTH &&
        isEnglishWordOrPhrase(nativeSnapshot.text)
      ) {
        openSnapshot(nativeSnapshot, true);
        return;
      }

      // 在支持整段双击选中的正文区域（如工程学习）中，双击非英文内容自动扩展为整段，方便一键引用或翻译。
      if (blockDoubleClickSelector && canQuote && event.target.closest(blockDoubleClickSelector)) {
        const block = event.target.closest(BLOCK_SELECTOR);
        if (block && root.contains(block)) {
          const text = block.textContent?.trim() ?? '';
          if (text) {
            const selection = window.getSelection();
            if (selection) {
              const range = document.createRange();
              range.selectNodeContents(block);
              selection.removeAllRanges();
              selection.addRange(range);
            }
            const rect = block.getBoundingClientRect();
            const pos = clampPosition(rect);
            openSnapshot({ text, context: text.slice(0, 2000), x: Math.max(8, Math.min(event.clientX, window.innerWidth - 348)), y: pos.y, auto: false }, false);
            return;
          }
        }
      }

      if (nativeSnapshot && (canQuote || nativeSnapshot.text.length <= SELECTION_TRANSLATE_MAX_LENGTH)) {
        openSnapshot(nativeSnapshot, false);
        return;
      }
      close();
    }

    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Element && !event.target.closest('[data-selection-bubble]')) {
        close();
      }
    }

    function onSelectionChange() {
      const current = selectedRef.current;
      if (!current || expandedRef.current) return;
      if (current.textarea) {
        if (current.textarea.selectionStart === current.textarea.selectionEnd) close();
        return;
      }
      const selection = window.getSelection();
      const root = containerRef.current;
      if (!selection || selection.isCollapsed || !selection.rangeCount || !selection.toString().trim()) {
        close();
        return;
      }
      if (!root?.contains(selection.anchorNode) || !root.contains(selection.focusNode)) {
        close();
      }
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') close();
    }

    function onScroll(event: Event) {
      if (event.target instanceof Element && event.target.closest('[data-selection-bubble]')) return;
      close();
    }

    function onVisibilityChange() {
      if (document.hidden) close();
    }

    document.addEventListener('mouseup', onMouseUp);
    document.addEventListener('dblclick', onDoubleClick);
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('selectionchange', onSelectionChange);
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('scroll', onScroll, true);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);

    return () => {
      close();
      document.removeEventListener('mouseup', onMouseUp);
      document.removeEventListener('dblclick', onDoubleClick);
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('selectionchange', onSelectionChange);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
    // 选区监听按作用域和能力开关重建；切页、切模型或关闭配置时自动清理在途请求。
  }, [scope, enabled, canTranslate, canQuote, blockDoubleClickSelector, containerRef]);

  if (!enabled || !selected) return null;

  const tooLongForTranslate = selected.text.length > SELECTION_TRANSLATE_MAX_LENGTH;
  const tooLongForQuote = selected.text.length > SELECTION_QUOTE_MAX_LENGTH;

  return (
    <aside
      data-selection-bubble
      className={`selection-actions-bubble${expanded ? ' expanded' : ''}`}
      style={{ left: selected.x, top: selected.y }}
      aria-label="划词操作"
      onMouseDown={event => {
        if (event.target instanceof Element && event.target.closest('button')) {
          event.preventDefault();
        }
      }}
    >
      <div className="selection-actions-bar">
        {canTranslate ? (
          <Button
            disabled={!translateReady || busy || tooLongForTranslate}
            title={
              tooLongForTranslate
                ? `选中内容超过 ${SELECTION_TRANSLATE_MAX_LENGTH} 字，暂不支持划词翻译`
                : !translateReady
                  ? '请先选择可用模型'
                  : undefined
            }
            onClick={() => void translate(selected)}
          >
            翻译
          </Button>
        ) : null}
        {canQuote ? (
          <Button
            disabled={tooLongForQuote}
            title={tooLongForQuote ? `请将选区缩小到 ${SELECTION_QUOTE_MAX_LENGTH} 字以内` : undefined}
            onClick={handleQuote}
          >
            添加到对话区
          </Button>
        ) : null}
        {busy ? <Button onClick={cancelLookup}>停止</Button> : null}
        {result ? (
          <Button
            onClick={() => {
              void window.huanApp.translation.copy(result).catch(failure => setError(String(failure)));
            }}
          >
            复制
          </Button>
        ) : null}
        {expanded ? (
          <Button variant="text" className="selection-actions-close" onClick={close} aria-label="关闭划词工具">
            ×
          </Button>
        ) : null}
      </div>

      {canQuote && tooLongForQuote ? (
        <p className="selection-actions-error">请将选区缩小到 {SELECTION_QUOTE_MAX_LENGTH} 字以内。</p>
      ) : null}
      {canTranslate && !translateReady && !expanded ? (
        <p className="selection-actions-hint">请先选择可用模型以使用翻译。</p>
      ) : null}
      {busy ? <p className="selection-actions-hint" role="status">翻译中…</p> : null}
      {error ? <p className="selection-actions-error" role="alert">{error}</p> : null}
      <Phonetic value={phonetic} />
      {result ? <div className="selection-actions-result" role="status">{result}</div> : null}
      {contextualText ? <div className="selection-actions-contextual" role="status">{contextualText}</div> : null}
    </aside>
  );
}
