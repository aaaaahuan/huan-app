import { lesson, type CourseDefinition, type CourseModuleSummary, type LessonSeed } from './course';
import { module1Basics } from './modules/m1-basics';
import { module2Structures } from './modules/m2-structures';
import { module3Cache } from './modules/m3-cache';
import { module4Concurrency } from './modules/m4-concurrency';
import { module5OpsAsync } from './modules/m5-ops-async';
import { module6Capstone } from './modules/m6-capstone';

// 教材与 Go/Redis 真实实验一起版本管理；每次运行都启动隔离的专属 Redis 实例。
const seeds: LessonSeed[] = [
  ...module1Basics,
  ...module2Structures,
  ...module3Cache,
  ...module4Concurrency,
  ...module5OpsAsync,
  ...module6Capstone
];

export const redisLessons = seeds.map(lesson);

redisLessons.forEach((item, index) => {
  item.prerequisites = index ? [redisLessons[index - 1].id] : [];
});

export type { CourseModuleSummary };

export const redisModules: CourseModuleSummary[] = [
  { name: '01 · 接入与容错', subtitle: '跨实例共享边界、Key 命名规范与错误处理' },
  { name: '02 · 数据结构建模', subtitle: 'String、Hash、Set、ZSet、Bitmap 与 HyperLogLog 高频场景' },
  { name: '03 · 缓存与数据一致性', subtitle: 'Cache Aside、更新失效顺序与穿透/击穿/雪崩防护' },
  { name: '04 · 高并发与分布式锁', subtitle: '原子操作、事务真相、Lua 限流与锁安全释放' },
  { name: '05 · 性能与可靠性', subtitle: 'Pipeline、大 Key、LRU 内存淘汰、RDB 重启与 Streams' },
  { name: '06 · 综合实战', subtitle: 'Go + SQLite + Redis 端到端抗并发文章服务' }
];

export const courseVersion = '2026.11.27.3';

export const redisCourse: CourseDefinition = {
  id: 'redis',
  engine: 'redis',
  sidebarTag: 'REDIS · GO 后端实战',
  sidebarTitle: '实战通关 Redis',
  shortName: 'Redis 实战',
  eyebrow: '工程学习 · 问题驱动实战',
  heroTitle: '用 Go 真正掌握 Redis 后端开发',
  intro: '告别枯燥八股文。每节课从一个真实的线上故障或高并发业务需求切入，直接在本机隔离的真实 Redis + Go + SQLite 沙箱里跑通示例、复现 Bug、动手修复并完成验收。',
  topbarSummary: `6 阶段 · ${redisLessons.length} 节真实 Go/Redis 实验`,
  roadmapTitle: '6 阶段实战路线图',
  pillars: [
    { num: '01', title: '问题切入，拒绝背概念', desc: '从多实例状态割裂、验证码重放、超卖、缓存雪崩到分布式锁误删，每个知识点都带着线上病因来。' },
    { num: '02', title: '真 Go · 真 Redis · 真故障', desc: '每节均配本机隔离沙箱：包含真实 SQLite 回源、4MB 真实 LRU 内存淘汰、SIGKILL 强杀 RDB 重启与 HTTP 综合服务。' },
    { num: '03', title: '划词引用 + Trae 一键分屏', desc: '正文支持划词翻译与引用追问 AI，点击「打开 Trae 尝试」自动左右分屏，零配置本地排错。' }
  ],
  modules: redisModules,
  lessons: redisLessons,
  version: courseVersion
};
