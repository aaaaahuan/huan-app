import { z } from 'zod';
import type { PageSource } from './page-context';
import type { ModelGroup, ModelSelection } from './models';
import type { ExecutionMetrics } from './ai-execution';

export const AI_MODEL_NAME = 'DeepSeek Flash';
export const ownerSchema = z.object({ key: z.string().min(1), instanceId: z.uuid() }).strict();
export const chatQuoteSchema = z.object({ id: z.uuid(), title: z.string().min(1).max(200), text: z.string().min(1).max(6000) }).strict();
export type ChatQuote = z.infer<typeof chatQuoteSchema>;
export const sendSchema = ownerSchema.extend({ requestId: z.uuid(), text: z.string().trim().max(40000),
  quotes: z.array(chatQuoteSchema).max(8).optional()
}).refine(value => !!value.text || !!value.quotes?.length, { message: '请输入问题或添加引用。' });
export type Owner = z.infer<typeof ownerSchema>;
export type SendInput = z.infer<typeof sendSchema>;
export type AIResult<T = undefined> = { ok: true; value: T } | { ok: false; message: string };
export type NoteWrite = { path: string; operation: 'write' | 'edit' };
export interface ChatEntry {
  id: string; question: string; answer: string; quotes?: ChatQuote[];
  model: string;
  status: 'generating' | 'complete' | 'stopped' | 'failed' | 'truncated';
  error?: string; sources: PageSource[]; contextNotice?: string;
  writes: NoteWrite[];
  tools?: string[];
  toolError?: string;
  metrics?: ExecutionMetrics;
}
export interface ConversationState extends Owner {
  revision: number; 
  phase: 'idle' | 'preparing' | 'generating' | 'stopping' | 'blocked';
  draft: string; 
  entries: ChatEntry[];
  error: string;
  lastMetrics?: ExecutionMetrics;
}
export interface AIAPI {
  listModels(): Promise<AIResult<ModelGroup[]>>;
  getSelection(): Promise<AIResult<ModelSelection>>;
  selectModel(selection: ModelSelection): Promise<AIResult<ModelSelection>>;
  get(key: string): Promise<AIResult<ConversationState>>;
  draft(owner: Owner, text: string): Promise<AIResult>;
  send(input: SendInput): Promise<AIResult>;
  stop(owner: Owner): Promise<AIResult>;
  restart(owner: Owner): Promise<AIResult<ConversationState>>;
  testKey(key: string, provider?: 'deepseek' | 'openai'): Promise<AIResult<string>>;
  onState(listener: (state: ConversationState) => void): () => void;
}
