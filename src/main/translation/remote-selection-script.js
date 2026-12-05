/* global clearTimeout, setTimeout, getSelection, document, innerWidth, innerHeight, window */
(() => {
  if (globalThis.huanSelection) return;
  const TRANSLATE_MAX = 2000;
  const QUOTE_MAX = 6000;
  const state = globalThis.huanSelection = {
    token: 0,
    pending: null,
    pendingQuote: null,
    host: null,
    expanded: false,
    config: { translate: true, quote: true }
  };
  let timer;
  const close = () => {
    clearTimeout(timer);
    state.token++;
    state.pending = null;
    state.expanded = false;
    state.host?.remove();
    state.host = null;
  };
  const configure = next => {
    if (!next || typeof next !== 'object') return;
    const translate = !!next.translate;
    const quote = !!next.quote;
    if (state.config.translate === translate && state.config.quote === quote) return;
    state.config = { translate, quote };
    close();
  };
  const english = text => /[a-zA-Z]/.test(text) && !/[\u3400-\u9fff]/.test(text) && !/https?:|@|[{}<>]/.test(text);
  function capture(event) {
    if (!event.isTrusted) return;
    const cfg = state.config;
    if (!cfg.translate && !cfg.quote) { close(); return; }
    if (event.composedPath().includes(state.host) || event.target?.closest?.('input,textarea,[contenteditable="true"],button,select')) return;
    clearTimeout(timer);
    const auto = event.type === 'dblclick';
    timer = setTimeout(() => {
      const currentCfg = state.config;
      if (!currentCfg.translate && !currentCfg.quote) { close(); return; }
      const selection = getSelection();
      const text = selection?.toString().trim();
      const maxLen = currentCfg.quote ? QUOTE_MAX : TRANSLATE_MAX;
      if (!text || text.length > maxLen || !selection.rangeCount) {
        close();
        return;
      }
      if (auto && !currentCfg.quote && (!currentCfg.translate || !english(text))) {
        close();
        return;
      }
      const rect = selection.getRangeAt(0).getBoundingClientRect();
      close();
      let token = state.token;
      const host = state.host = document.createElement('div');
      host.style.cssText = `position:fixed;z-index:2147483647;left:${Math.max(8, Math.min(rect.left, innerWidth - 336))}px;top:${Math.max(8, Math.min(rect.bottom + 8, innerHeight - 260))}px;`;
      const shadow = host.attachShadow({ mode: 'closed' });
      const style = document.createElement('style');
      style.textContent = ':host{all:initial}section{font:13px system-ui,-apple-system,sans-serif;color:#24302b;background:#fff;border:1px solid #e4e7e5;border-radius:10px;padding:4px;box-shadow:0 4px 20px #0002;max-width:calc(100vw - 20px)}nav{display:flex;align-items:center;gap:4px;flex-wrap:wrap}button{font:inherit;color:#24302b;border:1px solid transparent;border-radius:6px;background:#f4f6f4;padding:5px 10px;cursor:pointer;line-height:1.4}button:hover:not(:disabled){background:#e6efe9;color:#2c6244}button:disabled{opacity:.48;cursor:not-allowed}p{white-space:pre-wrap;line-height:1.6;max-height:180px;overflow:auto;margin:8px 5px;user-select:text}';
      shadow.append(style);
      const section = document.createElement('section');
      const nav = document.createElement('nav');
      const phonetic = document.createElement('p');
      const output = document.createElement('p');
      const contextual = document.createElement('p');
      contextual.hidden = true;
      contextual.style.cssText = 'background:#f4f6f4;border-radius:6px;padding:8px 10px';
      phonetic.hidden = true;
      phonetic.setAttribute('aria-label', 'IPA');
      phonetic.setAttribute('lang', 'en-fonipa');
      phonetic.style.color = '#61736a';
      output.hidden = true;
      section.append(nav, phonetic, output, contextual);
      shadow.append(section);

      function button(label, action) {
        const btn = document.createElement('button');
        btn.textContent = label;
        btn.onclick = action;
        nav.append(btn);
        return btn;
      }

      let translateBtn = null;
      const stopButton = document.createElement('button');
      stopButton.textContent = '停止';
      stopButton.hidden = true;
      const closeButton = document.createElement('button');
      closeButton.textContent = '×';
      closeButton.setAttribute('aria-label', '关闭');
      closeButton.hidden = true;
      closeButton.onclick = close;

      const submit = () => {
        if (state.token !== token || !currentCfg.translate || text.length > TRANSLATE_MAX) return;
        state.expanded = true;
        closeButton.hidden = false;
        stopButton.hidden = false;
        section.style.width = '320px';
        section.style.padding = '8px';
        output.hidden = false;
        phonetic.hidden = true;
        phonetic.textContent = '';
        contextual.hidden = true;
        output.textContent = '翻译中…';
        if (translateBtn) translateBtn.disabled = true;
        state.pending = {
          token,
          text,
          context: selection.anchorNode?.parentElement?.textContent?.slice(0, 2000) ?? text,
          trigger: auto ? 'double-click' : 'manual'
        };
      };

      stopButton.onclick = () => {
        state.token++;
        token = state.token;
        state.pending = null;
        output.textContent = '已停止，可重试。';
        if (translateBtn) translateBtn.disabled = text.length > TRANSLATE_MAX;
        stopButton.hidden = true;
      };

      if (currentCfg.translate) {
        translateBtn = button('翻译', submit);
        if (text.length > TRANSLATE_MAX) {
          translateBtn.disabled = true;
          translateBtn.title = '选中内容超过 2000 字，暂不支持划词翻译';
        }
      }
      if (currentCfg.quote) {
        button('添加到对话区', () => {
          if (state.token !== token) return;
          state.pendingQuote = { text, title: document.title.slice(0, 500) };
          getSelection()?.removeAllRanges();
          close();
        });
      }
      nav.append(stopButton, closeButton);

      host.addEventListener('mousedown', e => {
        if (e.composedPath()[0]?.tagName === 'BUTTON') e.preventDefault();
      });
      document.documentElement.append(host);
      state.finish = (expected, result) => {
        if (state.token !== expected || !host.isConnected) return;
        if (translateBtn) translateBtn.disabled = text.length > TRANSLATE_MAX;
        stopButton.hidden = true;
        output.hidden = false;
        phonetic.textContent = result.phonetic || '';
        phonetic.hidden = !result.phonetic;
        contextual.textContent = result.contextualText || '';
        contextual.hidden = !result.contextualText;
        output.textContent = result.text || result.error || '翻译未完成，可重试。';
        if (result.warning) output.textContent += '\n' + result.warning;
      };
      if (auto && currentCfg.translate && english(text) && text.length <= TRANSLATE_MAX) submit();
    }, auto ? 0 : 220);
  }
  document.addEventListener('mouseup', capture);
  document.addEventListener('dblclick', capture);
  document.addEventListener('pointerdown', e => { if (!e.composedPath().includes(state.host)) close(); });
  document.addEventListener('selectionchange', () => {
    if (!state.host || state.expanded) return;
    const selection = getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount || !selection.toString().trim()) close();
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  document.addEventListener('scroll', e => { if (!e.composedPath().includes(state.host)) close(); }, true);
  document.addEventListener('visibilitychange', () => { if (document.hidden) close(); });
  window.addEventListener('resize', close);
  window.addEventListener('blur', close);
  state.close = close;
  state.configure = configure;
})();
