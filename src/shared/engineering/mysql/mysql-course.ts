import { mysqlLesson, type CourseDefinition, type CourseModuleSummary, type LessonSeed } from '../course';
import { mysqlModule0Foundations } from './m0-foundations';
import { mysqlModule1Storage } from './m1-storage';
import { mysqlModule2Indexing } from './m2-indexing';
import { mysqlModule3MvccTx } from './m3-mvcc-tx';
import { mysqlModule4Locking } from './m4-locking';
import { mysqlModule5Durability } from './m5-durability';
import { mysqlModule6Engineering } from './m6-engineering';
import { mysqlModule7Capstone } from './m7-capstone';

const byId = (list: LessonSeed[], id: string): LessonSeed => {
  const found = list.find((item) => item.id === id);
  if (!found) {
    throw new Error(`Missing MySQL lesson seed: ${id}`);
  }
  return found;
};

// 严格按照「小欢甄选线上级 C 端货架商品后端」Day 1 → Day 100 全链路演进编排（7 阶段 · 30 节）
const seeds: LessonSeed[] = [
  // Stage 01 · 货架领域建模与核心查询（5 节 · Day 1 ~ Day 5）
  ...mysqlModule0Foundations,

  // Stage 02 · 商品状态机与 InnoDB 物理存储（3 节 · Day 12 ~ Day 16）
  byId(mysqlModule1Storage, 'db-draft-publish'),
  byId(mysqlModule1Storage, 'db-uuid-page-split'),
  byId(mysqlModule1Storage, 'db-row-overflow'),

  // Stage 03 · C 端高并发货架读优化与执行计划（6 节 · Day 25 ~ Day 35）
  byId(mysqlModule1Storage, 'db-page-clustered'),
  ...mysqlModule2Indexing,

  // Stage 04 · 价格、订单快照与交易并发（MVCC）（5 节 · Day 45 ~ Day 55）
  byId(mysqlModule3MvccTx, 'db-tx-savepoint'),
  byId(mysqlModule5Durability, 'db-idempotent-upsert'),
  byId(mysqlModule3MvccTx, 'db-mvcc-isolation'),
  byId(mysqlModule3MvccTx, 'db-lost-update-writesew'),
  byId(mysqlModule3MvccTx, 'db-long-tx-purge'),

  // Stage 05 · 爆款秒杀、库存预占与死锁治理（3 节 · Day 60 ~ Day 65）
  ...mysqlModule4Locking,

  // Stage 06 · 生产抗压、CQRS 读宽表与服务器调优（6 节 · Day 80 ~ Day 92）
  byId(mysqlModule5Durability, 'db-batch-fsync'),
  byId(mysqlModule5Durability, 'db-crash-recovery'),
  ...mysqlModule6Engineering,

  // Stage 07 · 小欢甄选 终极毕业双实战（2 节 · Day 100）
  ...mysqlModule7Capstone
];

export const mysqlLessons = seeds.map(mysqlLesson);

mysqlLessons.forEach((item, index) => {
  item.prerequisites = index ? [mysqlLessons[index - 1].id] : [];
});

export const mysqlModules: CourseModuleSummary[] = [
  { name: '01 · 货架领域建模与核心查询', subtitle: 'Day 1~5：SPU/SKU、前后台类目与 JSON 生成列规格、坑位置顶与定时上下架、LEFT JOIN、类目爆款榜' },
  { name: '02 · 商品状态机与 InnoDB 物理存储', subtitle: 'Day 12~16：B 端草稿审核与 C 端发布态版本隔离、随机 UUID 页分裂与 O_DIRECT、SPU 富文本冷热拆表' },
  { name: '03 · C 端高并发货架读优化与执行计划', subtitle: 'Day 25~35：16KB 页与回表、多维联合索引、覆盖索引/ICP、条码函数索引、spus JOIN skus 与缺货倾斜直方图' },
  { name: '04 · 价格、订单快照与交易并发（MVCC）', subtitle: 'Day 45~55：下单商品快照与 SAVEPOINT、支付幂等 Upsert、调价 MVCC 实测、货架并发下架写偏斜、长事务 Purge' },
  { name: '05 · 爆款秒杀、库存预占与死锁治理', subtitle: 'Day 60~65：秒杀行锁真相与乐观锁 CAS、库存预占与 SKIP LOCKED 超时自动回补、多 SKU 购物车死锁根治' },
  { name: '06 · 生产抗压、CQRS 读宽表与服务器调优', subtitle: 'Day 80~92：大促铺货 fsync、真实 SIGKILL 断电恢复、Keyset 瀑布流、SPU 卡片 N+1、自有服务器连接池与 CQRS 宽表' },
  { name: '07 · 小欢甄选 终极毕业双实战', subtitle: 'Day 100：24 并发多 SKU 下单引擎（含财务四方对账）、1.5 万行大表慢 SQL 调优与 12 表架构/my.cnf 生产清单' }
];

export const mysqlCourseVersion = '2026.12.05.1';

export const mysqlCourse: CourseDefinition = {
  id: 'mysql',
  engine: 'mysql',
  sidebarTag: '小欢甄选 · MYSQL 8',
  sidebarTitle: '数据库与商品领域模型实战',
  shortName: '小欢甄选 · 数据库实战',
  eyebrow: '工程学习 · 数据库内核 + 电商商品数据领域模型',
  heroTitle: '借「小欢甄选」货架商城，吃透 MySQL 内核与电商商品数据领域模型',
  intro: '本课程以「吃透 MySQL 8 / InnoDB 底层内核」和「掌握成熟电商商品与货架的数据领域建模」为核心主目标，并把全套 7 阶段 30 节实战落地成一个可真实上线的「小欢甄选」C 端货架商城数据底座。从商品/类目/属性/发布状态机，到货架编排/库存预占/订单快照/CQRS 读宽表与自有服务器调优，每一节都在本机真实 InnoDB 沙箱中量化实证。',
  topbarSummary: `小欢甄选 12 表 · 7 阶段 · ${mysqlLessons.length} 节真库实战`,
  roadmapTitle: '小欢甄选 Day 1 → Day 100 · 数据库与商品领域模型进阶路线',
  pillars: [
    { num: '01', title: '主线一：吃透电商商品数据领域模型', desc: '系统拆解电商四大子域（商品类目属性域、货架编排域、库存预占域、订单快照域）的聚合边界、三层属性模型与草稿/发布/CQRS 演进规律。' },
    { num: '02', title: '主线二：吃透 MySQL / InnoDB 与服务器底层', desc: '从业务真实痛点自然引出 16KB 页、B+Tree 索引、MVCC、行锁/间隙锁/死锁、WAL 断电恢复，以及自有 Linux 服务器 O_DIRECT、Buffer Pool 与连接池核算。' },
    { num: '03', title: '落地载体：搭出可上线的「小欢甄选」货架底座', desc: '问题与设计 → 交互原理推演 → 小练习判断 → 90 组真 InnoDB 沙箱实测；学完可直接把这套 12 表架构与 Go 服务骨架搬上自有服务器运行。' }
  ],
  modules: mysqlModules,
  lessons: mysqlLessons,
  version: mysqlCourseVersion
};
