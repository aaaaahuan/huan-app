import { mysqlLesson, type CourseDefinition, type CourseModuleSummary, type LessonSeed } from '../course';
import { mysqlModule0Foundations } from './m0-foundations';
import { mysqlModule1Storage } from './m1-storage';
import { mysqlModule2Indexing } from './m2-indexing';
import { mysqlModule3MvccTx } from './m3-mvcc-tx';
import { mysqlModule4Locking } from './m4-locking';
import { mysqlModule5Durability } from './m5-durability';
import { mysqlModule6Engineering } from './m6-engineering';
import { mysqlModule7Capstone } from './m7-capstone';

const seeds: LessonSeed[] = [
  // Stage 01 · 货架领域建模与 MVP 建表（5 节 · Day 1 ~ Day 8）
  ...mysqlModule0Foundations,

  // Stage 02 · 商品状态机与 InnoDB 物理存储（3 节 · Day 12 ~ Day 18）
  ...mysqlModule1Storage,

  // Stage 03 · C 端高并发货架读优化与执行计划（5 节 · Day 22 ~ Day 35）
  ...mysqlModule2Indexing,

  // Stage 04 · 交易订单域建模、快照与 MVCC 并发（6 节 · Day 40 ~ Day 55）
  ...mysqlModule3MvccTx,

  // Stage 05 · 爆款秒杀、库存预占与死锁治理（3 节 · Day 60 ~ Day 68）
  ...mysqlModule4Locking,

  // Stage 06 · 生产抗压、CQRS 读宽表与服务器调优（6 节 · Day 75 ~ Day 92）
  ...mysqlModule5Durability,
  ...mysqlModule6Engineering,

  // Stage 07 · 小欢甄选 终极毕业双实战（2 节 · Day 100）
  ...mysqlModule7Capstone
];

export const mysqlLessons = seeds.map(mysqlLesson);

mysqlLessons.forEach((item, index) => {
  item.prerequisites = index ? [mysqlLessons[index - 1].id] : [];
});

export const mysqlModules: CourseModuleSummary[] = [
  { name: '01 · 货架领域建模与 MVP 建表', subtitle: 'Day 1~8：SPU/SKU 建表、前后台类目与 JSON 生成列、shelves/shelf_items 货架编排、LEFT JOIN、类目爆款榜单' },
  { name: '02 · 商品状态机与 InnoDB 物理存储', subtitle: 'Day 12~18：spu_drafts 草稿/审核态发布机、16KB 聚簇索引与回表代价、spu_details 富文本冷热拆表消页溢出' },
  { name: '03 · C 端高并发货架读优化与执行计划', subtitle: 'Day 22~35：联合索引最左前缀、Covering/ICP 零回表、条码函数索引、EXPLAIN FORMAT=TREE 联表、直方图与统计信息' },
  { name: '04 · 交易订单域建模、快照与 MVCC 并发', subtitle: 'Day 40~55：orders 趋势主键消页分裂、order_items 快照与 SAVEPOINT、payment_webhooks 幂等、MVCC/写偏斜/Purge' },
  { name: '05 · 爆款秒杀、库存预占与死锁治理', subtitle: 'Day 60~68：行锁串行退化与乐观锁 CAS、stock_reservations 预占与 SKIP LOCKED 释放、多 SKU 加锁排序根治死锁' },
  { name: '06 · 生产抗压、CQRS 读宽表与服务器调优', subtitle: 'Day 75~92：大促铺货 fsync、SIGKILL 崩溃恢复、Keyset 瀑布流、N+1 批查询、连接池核算、Outbox + shelf_cards_read 宽表' },
  { name: '07 · 小欢甄选 终极毕业双实战', subtitle: 'Day 100：完整 Go HTTP 商城引擎（24 并发下单 + 四方财务对账）、1.5 万行 orders 端到端慢 SQL 调优与 14 表/my.cnf 交付' }
];

export const mysqlCourseVersion = '2026.12.06.1';

export const mysqlCourse: CourseDefinition = {
  id: 'mysql',
  engine: 'mysql',
  sidebarTag: '小欢甄选 · MYSQL 8',
  sidebarTitle: '数据库与电商数据建模实战',
  shortName: '小欢甄选 · 数据库实战',
  eyebrow: '工程学习 · 生产数据库内核 + 电商领域建模（渐进式演进）',
  heroTitle: '从 0 演进「小欢甄选」14 张核心表，吃透 MySQL 8 内核与电商数据模型设计',
  intro: '每节课都沿着「继承前序真实表结构（baseSchema）→ 认识/重构领域模型 → 建表建索引写 Go 服务 → 遭遇瓶颈反过来优化」的闭环推进，产出固定可验收的表变更与服务能力。从 Day 1 建出第一张 `spus/skus` 到 Day 100 收官 14 张生产表与高并发 Go HTTP 服务，全部在真实 InnoDB 沙箱中逐关跑通。',
  topbarSummary: `小欢甄选 14 表 · 7 阶段 · ${mysqlLessons.length} 节渐进实战`,
  roadmapTitle: '小欢甄选 Day 1 → Day 100 · 14 张核心表渐进式架构演进路线',
  pillars: [
    { num: '01', title: '真继承、渐进式模型演进', desc: '每节沙箱自动注入前序课程产出的真实建表基线（schema_base.go），商品/类目/草稿/订单/预占/宽表 14 张表一脉相承，不再出现一次性演示废表。' },
    { num: '02', title: '固定研发闭环与明确产出', desc: '每节严格落实「领域模型拆解 → DDL 建表与索引优化 → Go 服务实现 → 遇压测瓶颈反推优化」，顶部清晰列出本节可交付的表结构与接口产出。' },
    { num: '03', title: '从原理到生产架构总交付', desc: '覆盖 16KB 页、B+Tree、MVCC、行锁/死锁、WAL、CQRS 宽表、Linux O_DIRECT 与连接池核算，第 30 节交付完整 Go HTTP 商城服务与 my.cnf。' }
  ],
  modules: mysqlModules,
  lessons: mysqlLessons,
  version: mysqlCourseVersion
};
