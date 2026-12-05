// 划词操作的共享能力契约与配置结构；由主进程、远端网页注入与渲染进程共同复用。
import { z } from 'zod';

export const SELECTION_ACTION_KINDS = ['translate', 'quote'] as const;
export type SelectionActionKind = typeof SELECTION_ACTION_KINDS[number];

export const SELECTION_ACTION_META: Record<SelectionActionKind, { label: string; description: string }> = {
  translate: {
    label: '翻译',
    description: '划选内容可一键翻译；双击英文单词时自动快速释义并附带音标（最多 2000 字）。'
  },
  quote: {
    label: '添加到对话区',
    description: '将选中的内容作为引用块加入右侧 AI 对话输入框（单段最多 6000 字，单轮最多 8 段）。'
  }
};

export const SELECTION_MODULES = ['reading', 'engineering', 'translation'] as const;
export type SelectionModuleId = typeof SELECTION_MODULES[number];

export interface SelectionModuleDescriptor {
  id: SelectionModuleId;
  label: string;
  description: string;
  capabilities: readonly SelectionActionKind[];
  note?: string;
}

export const SELECTION_MODULE_DESCRIPTORS: Record<SelectionModuleId, SelectionModuleDescriptor> = {
  reading: {
    id: 'reading',
    label: '阅读',
    description: '作用于收藏网页正文、实时字幕及伴读区域。',
    capabilities: ['translate', 'quote']
  },
  engineering: {
    id: 'engineering',
    label: '工程学习',
    description: '作用于教程正文、概念卡片与实验说明，正文支持双击选中整段。',
    capabilities: ['translate', 'quote']
  },
  translation: {
    id: 'translation',
    label: '翻译',
    description: '作用于译文等只读文本区域。',
    capabilities: ['translate'],
    note: '翻译模块没有独立对话区，仅提供快捷划词翻译能力。'
  }
};

export const SELECTION_TRANSLATE_MAX_LENGTH = 2000;
export const SELECTION_QUOTE_MAX_LENGTH = 6000;

export const selectionActionsSettingsSchema = z.object({
  reading: z.object({
    translate: z.boolean().default(true),
    quote: z.boolean().default(true)
  }).strict().default({ translate: true, quote: true }),
  engineering: z.object({
    translate: z.boolean().default(true),
    quote: z.boolean().default(true)
  }).strict().default({ translate: true, quote: true }),
  translation: z.object({
    translate: z.boolean().default(true)
  }).strict().default({ translate: true })
}).strict();

export type SelectionActionsSettings = z.infer<typeof selectionActionsSettingsSchema>;

export interface ResolvedSelectionActions {
  translate: boolean;
  quote: boolean;
}

export function defaultSelectionActionsSettings(): SelectionActionsSettings {
  return {
    reading: { translate: true, quote: true },
    engineering: { translate: true, quote: true },
    translation: { translate: true }
  };
}

export function resolveModuleSelectionActions(
  settings: SelectionActionsSettings,
  moduleId: string
): ResolvedSelectionActions {
  if (moduleId === 'reading') {
    return { translate: settings.reading.translate, quote: settings.reading.quote };
  }
  if (moduleId === 'engineering') {
    return { translate: settings.engineering.translate, quote: settings.engineering.quote };
  }
  if (moduleId === 'translation') {
    return { translate: settings.translation.translate, quote: false };
  }
  return { translate: false, quote: false };
}
