import { useCallback, useRef, useState } from 'react';
import type { ChatQuote } from '@shared/contracts/ai';

export const MAX_CHAT_QUOTES = 8;

export function useChatQuotes(options?: {
  onAdded?(): void;
  onError?(message: string): void;
}) {
  const [quotes, setQuotes] = useState<ChatQuote[]>([]);
  const quotesRef = useRef(quotes);
  quotesRef.current = quotes;
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const addQuote = useCallback((quote: ChatQuote): boolean => {
    const current = quotesRef.current;
    if (current.length >= MAX_CHAT_QUOTES) {
      optionsRef.current?.onError?.(`一次最多附带 ${MAX_CHAT_QUOTES} 段引用，请先发送或移除部分引用。`);
      return false;
    }
    if (current.some(item => item.title === quote.title && item.text === quote.text)) {
      optionsRef.current?.onError?.('这段内容已经在右侧 AI 对话输入框中。');
      return false;
    }
    const next = [...current, quote];
    quotesRef.current = next;
    setQuotes(next);
    optionsRef.current?.onError?.('');
    optionsRef.current?.onAdded?.();
    return true;
  }, []);

  return { quotes, setQuotes, addQuote };
}
