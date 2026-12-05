import { Fragment } from 'react';

// 将结构化文案中的行内 `code` 与 **强调** 渲染为语义元素，避免纯文本出现原始反引号。
export function InlineText({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return <>
    {parts.map((part, idx) => {
      if (part.startsWith('`') && part.endsWith('`')) return <code key={idx} className="learning-inline-code">{part.slice(1, -1)}</code>;
      if (part.startsWith('**') && part.endsWith('**')) return <strong key={idx}>{part.slice(2, -2)}</strong>;
      return <Fragment key={idx}>{part}</Fragment>;
    })}
  </>;
}
