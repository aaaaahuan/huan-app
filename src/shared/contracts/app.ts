import type { EngineeringAPI } from './engineering';
import type { StudioAPI } from './studio';
import type { IdeasAPI } from './ideas';
// 应用级通信契约：类型供两端编译使用，Zod 用于实际数据的运行时校验。
import type { TerrainAPI } from './terrain';
import { z } from 'zod';
import type { SettingsAPI } from './settings';
import type { BookmarksAPI } from './bookmarks';
import type { BrowserAPI } from './browser';
import type { AIAPI } from './ai';
import type { SubtitlesAPI } from './subtitles';
import type { TranslationAPI } from './translation';
import type { AlgorithmsAPI } from './algorithms';

export const appStatusSchema = z.object({
  state: z.literal('ready'), appName: z.literal('huan-app'), version: z.string().min(1)
});
export type AppStatus = z.infer<typeof appStatusSchema>;
export interface HuanAppAPI { engineering: EngineeringAPI; studio: StudioAPI; ideas: IdeasAPI; terrain: TerrainAPI; app: { getStatus(): Promise<AppStatus> }; settings: SettingsAPI; bookmarks: BookmarksAPI; browser: BrowserAPI; ai: AIAPI; subtitles: SubtitlesAPI; translation: TranslationAPI; algorithms: AlgorithmsAPI }
