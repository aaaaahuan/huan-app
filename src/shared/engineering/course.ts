export type CourseId = 'redis' | 'mysql';
export type CourseEngine = 'redis' | 'mysql';

export interface LessonScenario {
  title: string;
  problem: string;
  impact: string;
}

export interface LessonCommand {
  cmd: string;
  desc: string;
}

export interface LessonPitfall {
  wrong: string;
  right: string;
}

export interface LessonComparison {
  name: string;
  strength: string;
  cost: string;
}

export interface LessonReference {
  title: string;
  note: string;
  url: string;
}

export interface LessonSchemaChange {
  action: 'add' | 'evolve' | 'index' | 'service';
  target: string;
  detail: string;
}

export interface LessonDeliverable {
  inherited: string;
  items: LessonSchemaChange[];
  serviceOutput: string;
  verificationGoal: string;
  mallTables: string[];
}

export interface LessonRuntimeOptions {
  // Redis 专属沙箱参数
  maxmemory?: string;
  maxmemoryPolicy?: string;
  // MySQL (InnoDB) 专属沙箱参数
  innodbFlushLogAtTrxCommit?: 0 | 1 | 2;
  transactionIsolation?: 'READ-COMMITTED' | 'REPEATABLE-READ';
  lockWaitTimeout?: number;
  innodbDeadlockDetect?: boolean;
  // 通用：是否在 verify 前对引擎进程执行真实 SIGKILL 模拟断电重启
  restartBeforeVerify?: boolean;
}

export interface LearningLesson {
  id: string;
  courseId: CourseId;
  engine: CourseEngine;
  module: string;
  tag: string;
  shortTitle: string;
  title: string;
  minutes: number;
  kind: '真实实验' | '综合实战';
  goal: string;
  scenario: LessonScenario;
  commands: LessonCommand[];
  body: string;
  pitfalls: LessonPitfall[];
  comparison: LessonComparison[];
  references: LessonReference[];
  example: string;
  challenge: string;
  solution: string;
  verify: string;
  task: string;
  hints: string[];
  question: string;
  options: string[];
  answer: number;
  explanation: string;
  source: string;
  prerequisites: string[];
  runtimeOptions?: LessonRuntimeOptions;
  baseSchema?: string;
  deliverable?: LessonDeliverable;
}

export interface LessonSeed extends Omit<LearningLesson, 'courseId' | 'engine' | 'example' | 'challenge' | 'solution' | 'prerequisites'> {
  imports?: string[];
  example: string;
  challenge: string;
  solution: string;
}

export interface CourseModuleSummary {
  name: string;
  subtitle: string;
}

export interface CoursePillar {
  num: string;
  title: string;
  desc: string;
}

export interface CourseDefinition {
  id: CourseId;
  engine: CourseEngine;
  sidebarTag: string;
  sidebarTitle: string;
  shortName: string;
  eyebrow: string;
  heroTitle: string;
  intro: string;
  topbarSummary: string;
  roadmapTitle: string;
  pillars: CoursePillar[];
  modules: CourseModuleSummary[];
  lessons: LearningLesson[];
  version: string;
}

function redisProgram(body: string, imports: string[] = []) {
  if (body.startsWith('package main\n')) return body;
  return `package main\n\nimport (\n\t"context"\n\t"fmt"\n\t"github.com/redis/go-redis/v9"\n${imports.map(name => `\t${name.startsWith('_ ') ? name : JSON.stringify(name)}\n`).join('')})\n\n// run 由实验入口调用；ctx 带超时，rdb 指向本次专属 Redis。\n// 返回错误会停止实验并展示原因。每次运行都从空数据开始。\nfunc run(ctx context.Context, rdb *redis.Client) error {\n${body}\n}\n`;
}

function mysqlProgram(body: string, imports: string[] = [], hasBaseSchema = false) {
  if (body.startsWith('package main\n')) return body;
  const deduped = imports.filter(name => name !== 'context' && name !== 'database/sql' && name !== 'fmt');
  const schemaHint = hasBaseSchema
    ? '\n// 前序章节已建成的「小欢甄选」基线表结构会在启动时自动载入 lab 库，本节可直接查询、扩展或 ALTER 重构。'
    : '';
  return `package main\n\nimport (\n\t"context"\n\t"database/sql"\n\t"fmt"\n\t_ "github.com/go-sql-driver/mysql"\n${deduped.map(name => `\t${name.startsWith('_ ') ? name : JSON.stringify(name)}\n`).join('')})\n\n// run 由实验入口调用；ctx 带超时，db 指向本次专属 MySQL (InnoDB) 数据库 lab。\n// 可通过 db.BeginTx / db.Conn 发起真实多并发连接事务。每次运行均从全新实例开始。${schemaHint}\nfunc run(ctx context.Context, db *sql.DB) error {\n${body}\n}\n`;
}

export function lesson(seed: LessonSeed): LearningLesson {
  return {
    ...seed,
    courseId: 'redis',
    engine: 'redis',
    prerequisites: [],
    example: redisProgram(seed.example, seed.imports),
    challenge: redisProgram(seed.challenge, seed.imports),
    solution: redisProgram(seed.solution, seed.imports)
  };
}

export function mysqlLesson(seed: LessonSeed): LearningLesson {
  const hasBase = Boolean(seed.baseSchema?.trim());
  return {
    ...seed,
    courseId: 'mysql',
    engine: 'mysql',
    prerequisites: [],
    example: mysqlProgram(seed.example, seed.imports, hasBase),
    challenge: mysqlProgram(seed.challenge, seed.imports, hasBase),
    solution: mysqlProgram(seed.solution, seed.imports, hasBase)
  };
}
