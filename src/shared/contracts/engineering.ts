import { z } from 'zod';

export const courseIdSchema = z.enum(['redis', 'mysql']);
export type CourseId = z.infer<typeof courseIdSchema>;
export const lessonIdSchema = z.string().regex(/^[a-z0-9-]{1,60}$/);
export const learningModeSchema = z.enum(['example', 'challenge']);
export type LearningMode = z.infer<typeof learningModeSchema>;
export const learningDraftSchema = z.object({
  lessonId: lessonIdSchema, mode: learningModeSchema,
  code: z.string().max(40000), note: z.string().max(12000), read: z.boolean()
}).strict();
export const learningRunSchema = z.object({
  lessonId: lessonIdSchema, mode: learningModeSchema, code: z.string().min(1).max(40000)
}).strict();
export const learningCheckSchema = z.object({ label: z.string(), passed: z.boolean(), detail: z.string() });
export const learningResultSchema = z.object({
  id: z.string(), lessonId: lessonIdSchema, mode: learningModeSchema, at: z.string(),
  outcome: z.enum(['passed', 'failed', 'cancelled']), output: z.string(),
  checks: z.array(learningCheckSchema), durationMs: z.number(), codeHash: z.string(),
  versions: z.string()
});
export type LearningResult = z.infer<typeof learningResultSchema>;
export const lessonProgressSchema = z.object({
  read: z.boolean().default(false), note: z.string().default(''),
  exampleCode: z.string().optional(), challengeCode: z.string().optional(),
  solutionSeen: z.boolean().default(false), quizCorrect: z.boolean().default(false),
  examplePassed: z.boolean().default(false), challengePassed: z.boolean().default(false),
  independentPassed: z.boolean().default(false), results: z.array(learningResultSchema).default([])
});
export type LessonProgress = z.infer<typeof lessonProgressSchema>;
export const learningStateSchema = z.object({
  version: z.literal(1),
  lastCourse: courseIdSchema.default('redis'),
  lastLesson: z.string().default('shared-state'),
  lastLessons: z.record(z.string(), z.string()).default({}),
  lessons: z.record(z.string(), lessonProgressSchema).default({})
});
export type LearningState = z.infer<typeof learningStateSchema>;
export interface LearningEnvironment {
  ready: boolean;
  prepared: boolean;
  go: string;
  redis: string;
  mysql: string;
  mysqlReady: boolean;
  mysqlPrepared: boolean;
  sandbox: boolean;
  message: string;
  mysqlMessage: string;
}
export const openInTraeSchema = z.object({
  lessonId: lessonIdSchema,
  mode: learningModeSchema,
  reset: z.boolean().optional()
}).strict();
export interface OpenInTraeResult {
  dir: string;
  file: string;
  created: boolean;
  launched: boolean;
  message: string;
}
export type LearningReply<T> = { ok: true; value: T } | { ok: false; message: string };
export interface EngineeringAPI {
  load(): Promise<LearningReply<LearningState>>;
  save(input: z.infer<typeof learningDraftSchema>): Promise<LearningReply<LearningState>>;
  environment(): Promise<LearningReply<LearningEnvironment>>;
  prepare(): Promise<LearningReply<LearningEnvironment>>;
  run(input: z.infer<typeof learningRunSchema>): Promise<LearningReply<LearningResult>>;
  cancel(): Promise<LearningReply<boolean>>;
  solution(lessonId: string): Promise<LearningReply<LearningState>>;
  quiz(input: { lessonId: string; answer: number }): Promise<LearningReply<{ correct: boolean; explanation: string; state: LearningState }>>;
  openInTrae(input: z.infer<typeof openInTraeSchema>): Promise<LearningReply<OpenInTraeResult>>;
}
