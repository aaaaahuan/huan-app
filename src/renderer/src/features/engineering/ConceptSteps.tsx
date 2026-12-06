import { useState } from 'react';
import { Button } from '@renderer/components/Button';

interface VisualStep {
  action: string;
  lanes: { label: string; value: string; tone?: 'neutral' | 'ok' | 'warn' | 'danger' }[];
  why: string;
}

const flows: Record<string, { title: string; subtitle: string; steps: VisualStep[] }> = {
  'cache-aside': {
    title: '一次请求如何走过 Cache Aside 缓存与数据库？',
    subtitle: '点击步骤观察命中与未命中回源的数据流向',
    steps: [
      {
        action: '第 1 次 GET 文章 42',
        lanes: [
          { label: '应用服务', value: '先查 Redis: cache:article:42' },
          { label: 'Redis', value: '返回 redis.Nil（正常未命中）', tone: 'warn' },
          { label: 'SQLite', value: '尚未访问（0 次）' }
        ],
        why: '缓存副本初始为空，返回 redis.Nil 属于正常业务未命中，不是服务故障。'
      },
      {
        action: '回源查库并带 TTL 回填',
        lanes: [
          { label: '应用服务', value: '执行 SQL 查询并 SET ... EX 60' },
          { label: 'Redis', value: '写入 cache:article:42 (TTL 60s)', tone: 'ok' },
          { label: 'SQLite', value: '执行 1 次主键查询', tone: 'warn' }
        ],
        why: '权威数据来自 SQLite；回填缓存必须设置 TTL，防止冷数据永久占用内存。'
      },
      {
        action: '第 2~5 次 GET 文章 42',
        lanes: [
          { label: '应用服务', value: '查 Redis 直接命中并返回' },
          { label: 'Redis', value: 'HIT → "Redis 缓存实战"', tone: 'ok' },
          { label: 'SQLite', value: '零压力（累计仍仅 1 次）', tone: 'ok' }
        ],
        why: '高频热点读流量被 Redis 挡下，数据库只承担首次回源与过期重建。'
      }
    ]
  },
  'cache-invalidation': {
    title: '为什么「先删缓存再更库」极易产生脏数据？',
    subtitle: '对比错误的失效顺序，看并发读如何把旧数据塞回缓存',
    steps: [
      {
        action: '初始状态',
        lanes: [
          { label: '写请求 A', value: '准备把标题改为「新版」' },
          { label: 'Redis', value: 'cache:42 = 「初版」' },
          { label: 'SQLite', value: 'id=42 title = 「初版」' }
        ],
        why: '更新前缓存与数据库保持一致。'
      },
      {
        action: '错误顺序：A 先删缓存',
        lanes: [
          { label: '写请求 A', value: 'DEL cache:42 成功，正准备写 DB' },
          { label: 'Redis', value: 'cache:42 已空', tone: 'warn' },
          { label: 'SQLite', value: '仍是「初版」（尚未提交）' }
        ],
        why: '数据库写操作耗时通常远大于读操作，此时缓存已被提前清空。'
      },
      {
        action: '并发读 B 瞬间插队',
        lanes: [
          { label: '读请求 B', value: '未命中 → 读 DB 拿到「初版」→ 回填 Redis', tone: 'danger' },
          { label: 'Redis', value: '被重新写入「初版」!', tone: 'danger' },
          { label: 'SQLite', value: '仍是「初版」' }
        ],
        why: '因为 A 还没提交 SQL，B 读到旧值并立刻塞进了 Redis。'
      },
      {
        action: 'A 提交 DB，脏数据形成',
        lanes: [
          { label: '写请求 A', value: 'UPDATE SQLite = 「新版」完成' },
          { label: 'Redis', value: '长期停留「初版」（脏数据！）', tone: 'danger' },
          { label: 'SQLite', value: '已更新为「新版」', tone: 'ok' }
        ],
        why: '正确做法是反过来：「先提交 SQLite，再 DEL 缓存」，并配合理 TTL + 删除失败重试兜底。'
      }
    ]
  },
  'cache-disasters': {
    title: '穿透、击穿、雪崩：三种流量如何打向数据库？',
    subtitle: '先识别病因，才能对症下药',
    steps: [
      {
        action: '缓存穿透（不存在的 ID）',
        lanes: [
          { label: '流量特征', value: '高频请求 id=999999（DB 里根本没有）', tone: 'danger' },
          { label: 'Redis', value: '永远 Miss → 必须写短 TTL "__NULL__" 负缓存', tone: 'warn' },
          { label: '对症方案', value: '参数校验 + 15s 负缓存 + 布隆过滤器', tone: 'ok' }
        ],
        why: '不存在的数据默认不会写缓存，每次请求都会直穿到数据库。'
      },
      {
        action: '缓存击穿（单个爆款过期）',
        lanes: [
          { label: '流量特征', value: 'item:1 过期瞬间涌入 500 个同键并发读', tone: 'danger' },
          { label: 'Redis', value: '单键瞬间 Miss，若不合并则 500 次查库', tone: 'warn' },
          { label: '对症方案', value: 'Singleflight / 互斥锁双检合并成 1 次回源', tone: 'ok' }
        ],
        why: '随机 TTL 对单个热点无效！必须把同键并发回源收口为 1 次。'
      },
      {
        action: '缓存雪崩（大批 Key 同秒过期）',
        lanes: [
          { label: '流量特征', value: '预热的 5000 个 Key 都在 00:00:00 到期', tone: 'danger' },
          { label: 'Redis', value: '全盘大面积 Miss 或实例宕机', tone: 'warn' },
          { label: '对症方案', value: 'TTL 随机抖动（base + rand）+ 高可用与限流降级', tone: 'ok' }
        ],
        why: '写入缓存时给 TTL 加上随机偏移，打散批量过期时间点。'
      }
    ]
  },
  'atomic-race': {
    title: '单线程 Redis，为什么两次更新只加了一次？',
    subtitle: '把两条命令之间的并发缝隙摊开来看',
    steps: [
      {
        action: '起点',
        lanes: [
          { label: '请求 A', value: '准备 +1' },
          { label: '请求 B', value: '准备 +1' },
          { label: 'Redis views', value: '0' }
        ],
        why: '两个并发请求都希望把阅读量加 1，正确结果应该是 2。'
      },
      {
        action: 'A 与 B 先后 GET',
        lanes: [
          { label: '请求 A', value: '读到旧值 = 0', tone: 'warn' },
          { label: '请求 B', value: '也读到旧值 = 0', tone: 'warn' },
          { label: 'Redis views', value: '0' }
        ],
        why: 'GET 返回到 Go 局部变量后，Redis 不会替 A 锁住键，B 同样读到 0。'
      },
      {
        action: 'A 与 B 各自 SET 1',
        lanes: [
          { label: '请求 A', value: 'SET views 1' },
          { label: '请求 B', value: 'SET views 1（覆盖 A！）', tone: 'danger' },
          { label: 'Redis views', value: '1（丢失 1 次更新！）', tone: 'danger' }
        ],
        why: '竞争发生在 GET 和 SET 两条命令的间隙里。'
      },
      {
        action: '改用单条 INCR',
        lanes: [
          { label: '请求 A', value: 'INCR views → 1', tone: 'ok' },
          { label: '请求 B', value: 'INCR views → 2', tone: 'ok' },
          { label: 'Redis views', value: '2（零竞争窗口）', tone: 'ok' }
        ],
        why: 'INCR 在 Redis 主线程一条命令内完成读+加+写，彻底闭合间隙。'
      }
    ]
  },
  'lua-ratelimit': {
    title: '固定窗口临界突发 vs 滑动窗口精准拦截',
    subtitle: '为什么 10 秒限 3 次，固定窗口可能在 0.2 秒内放过 6 次？',
    steps: [
      {
        action: '固定窗口 00:09.9',
        lanes: [
          { label: '窗口 1 [0s~10s)', value: '连发 3 次全部放行 (count=3/3)', tone: 'warn' },
          { label: '窗口 2 [10s~20s)', value: '尚未开始' },
          { label: '结果', value: '已放行 3 次' }
        ],
        why: '攻击者刻意等到当前窗口最后 100 毫秒才打满 3 次额度。'
      },
      {
        action: '固定窗口 00:10.1',
        lanes: [
          { label: '窗口 1 [0s~10s)', value: '已过期清零' },
          { label: '窗口 2 [10s~20s)', value: '又连发 3 次全部放行 (count=3/3)', tone: 'danger' },
          { label: '结果', value: '0.2 秒内瞬间涌入 6 次（2 倍突发！）', tone: 'danger' }
        ],
        why: '固定窗口按死板边界重置计数，在窗口交界处会被钻空子。'
      },
      {
        action: '滑动窗口（ZSet + Lua）',
        lanes: [
          { label: '动态区间 [now-10s, now]', value: 'ZREMRANGEBYSCORE 清理过期点' },
          { label: '当前窗口内记录数', value: 'ZCARD = 3（已达上限）', tone: 'ok' },
          { label: '结果', value: '00:10.1 的请求被精准拦截！', tone: 'ok' }
        ],
        why: '滑动窗口永远检查「此刻往前推一个窗口长度」内的真实请求数，无边界突发漏洞。'
      }
    ]
  },
  'distributed-lock': {
    title: '锁过期后，旧节点为什么会把新节点的锁误删？',
    subtitle: '逐步追踪分布式锁的经典连环事故',
    steps: [
      {
        action: '节点 A 拿到 5s 租约锁',
        lanes: [
          { label: '节点 A', value: 'SET lock tokenA NX PX 5000 → 成功', tone: 'ok' },
          { label: 'Redis lock', value: 'tokenA (TTL 5s)' },
          { label: '节点 B', value: '等待中' }
        ],
        why: '节点 A 正常持锁开始执行账单任务。'
      },
      {
        action: 'A 卡顿 7s，锁提前过期被 B 抢走',
        lanes: [
          { label: '节点 A', value: 'GC/慢查询卡顿中…', tone: 'warn' },
          { label: 'Redis lock', value: '过期后被 B 写入 tokenB', tone: 'warn' },
          { label: '节点 B', value: '成功拿到锁并开始执行！', tone: 'ok' }
        ],
        why: '租约到期不会杀掉 A，只是 Redis 里的键过期了，B 合法拿到了新锁。'
      },
      {
        action: '错误解锁：A 醒来直接 DEL',
        lanes: [
          { label: '节点 A', value: '执行 DEL lock（未校验 token！）', tone: 'danger' },
          { label: 'Redis lock', value: '被清空（B 的锁遭误删！）', tone: 'danger' },
          { label: '节点 B / C', value: 'B 还在跑，C 立马抢到锁并并发扣款！', tone: 'danger' }
        ],
        why: '直接 DEL 等于把别人正在用的门锁砸开，引发连环并发灾难。'
      },
      {
        action: '正确解锁：Lua 校验 token 再 DEL',
        lanes: [
          { label: '节点 A', value: 'Lua 传入 tokenA → 与 tokenB 不符 → 返回 0', tone: 'ok' },
          { label: 'Redis lock', value: '仍安全归属 tokenB', tone: 'ok' },
          { label: '最终兜底', value: 'DB 唯一约束/版本号防旧节点 A 脏写库', tone: 'ok' }
        ],
        why: 'Lua 原子比对避免误删，数据库唯一约束守住业务正确性最后底线。'
      }
    ]
  },
  'perf-memory': {
    title: '200 条命令：为什么 Pipeline 能把耗时砍掉一个数量级？',
    subtitle: '看清 RTT 网络往返与 4MB 内存上限淘汰机制',
    steps: [
      {
        action: '逐条串行发送',
        lanes: [
          { label: 'Go 客户端', value: '发 1 条 → 等回包 → 再发下 1 条' },
          { label: '网络往返 (RTT)', value: '200 轮往返等待（约 200ms）', tone: 'danger' },
          { label: 'Redis 执行', value: '实际算力仅占不到 2ms' }
        ],
        why: '99% 的耗时全浪费在客户端和服务端之间一来一回的等待上。'
      },
      {
        action: 'Pipeline 分批打包',
        lanes: [
          { label: 'Go 客户端', value: '每批打包 60 条一次发出，再批量读回包', tone: 'ok' },
          { label: '网络往返 (RTT)', value: '仅 3 轮往返（约 3ms）', tone: 'ok' },
          { label: '注意事项', value: '单批大小受控，不提供事务隔离' }
        ],
        why: 'Pipeline 大幅削减 RTT 次数，但记得控制单批条数避免撑大缓冲区。'
      },
      {
        action: '灌入 5.7MB 触发 4MB 上限',
        lanes: [
          { label: '当前策略', value: 'maxmemory=4mb · allkeys-lru', tone: 'warn' },
          { label: 'Redis 行为', value: '自动驱逐最久未访问的旧键腾出空间', tone: 'warn' },
          { label: '观测指标', value: 'INFO stats 中 evicted_keys > 0', tone: 'ok' }
        ],
        why: '若策略是默认的 noeviction，此时新写入会直接收到 OOM 报错而不是淘汰旧键。'
      }
    ]
  },
  'persistence-streams': {
    title: 'RDB 断电边界 & Streams 消费确认流转',
    subtitle: '看懂重启丢什么、以及为什么 XACK 必须在业务成功之后',
    steps: [
      {
        action: 'XADD + XREADGROUP 拉取任务',
        lanes: [
          { label: 'Stream 日志', value: '新增消息 msg-1（持久化条目）' },
          { label: 'Pending 列表', value: '登记 msg-1（待确认 = 1）', tone: 'warn' },
          { label: 'Worker', value: '拿到任务，开始发邮件 / 写库' }
        ],
        why: '拉取消息不代表任务完成；若 Worker 此时崩溃，msg-1 仍在 Pending 中可被认领恢复。'
      },
      {
        action: '业务成功后 XACK',
        lanes: [
          { label: 'Stream 日志', value: 'msg-1 依然保留（ACK ≠ 删除）' },
          { label: 'Pending 列表', value: '清零（待确认 = 0）', tone: 'ok' },
          { label: '幂等底线', value: '若在写库后、ACK 前崩溃，重试靠业务幂等去重' }
        ],
        why: 'ACK 只表示消费组确认完成，控制流体积需要配合 MAXLEN 裁剪。'
      },
      {
        action: 'SAVE 生成 RDB 后继续写入',
        lanes: [
          { label: '磁盘 dump.rdb', value: '包含 jobs:email 与 snap:before', tone: 'ok' },
          { label: '仅在内存', value: 'snap:after（写在 SAVE 之后）', tone: 'warn' },
          { label: 'AOF 状态', value: '本实验关闭 AOF 以演示纯 RDB 边界' }
        ],
        why: '写入返回 OK 仅代表进入内存，不代表已经落入 RDB 快照。'
      },
      {
        action: 'SIGKILL 强杀并重启',
        lanes: [
          { label: 'snap:before & Stream', value: '完整恢复！', tone: 'ok' },
          { label: 'snap:after', value: '彻底丢失（存在=0）', tone: 'danger' },
          { label: '生产建议', value: '开启 AOF (everysec) + RDB 混合持久化' }
        ],
        why: '通过真实强杀重启，你可以直观确认持久化策略决定的真实恢复点。'
      }
    ]
  },
  'db-category-specs': {
    title: '前后台类目映射 + JSON 虚拟生成列索引如何秒筛多维 SKU？',
    subtitle: '追踪「极客数码馆 (901) + 颜色=black + 容量=256G」的查询路径',
    steps: [
      {
        action: '1. 前台运营类目映射后台物理类目',
        lanes: [
          { label: '前台馆 categories(901)', value: '极客数码馆（运营随时可增删改，不碰商品行）', tone: 'ok' },
          { label: 'category_mappings', value: '901 → 101(智能手机) & 102(降噪耳机)', tone: 'ok' },
          { label: '解耦收益', value: '后台货品财务/库存统计与前台营销频道完全独立' }
        ],
        why: '成熟电商绝不把商品直接绑死在前台专题馆，而是通过 M:N 映射表把前台频道与后台标准类目解耦。'
      },
      {
        action: '2. JSON 存全量规格 + VIRTUAL 生成列建联合索引',
        lanes: [
          { label: '聚簇数据页 (skus)', value: '只存 attrs JSON，VIRTUAL 生成列占 0 字节主表空间！', tone: 'ok' },
          { label: '二级索引 idx_cat_specs', value: '物理持久化 (backend_cat_id, spec_color, spec_storage) B+Tree', tone: 'ok' },
          { label: '查询命中', value: '毫秒级 Index lookup，彻底消灭逐行 parse JSON 全表扫！', tone: 'ok' }
        ],
        why: '既有文档型灵活扩展能力，又享受关系型多列联合 B+Tree 索引与 ALGORITHM=INSTANT 秒级加列！'
      }
    ]
  },
  'db-draft-publish': {
    title: 'B 端改草稿如何绝不伤 C 端？双表版本隔离与原子发布',
    subtitle: '追踪 小欢甄选 商品从草稿编辑、审核到原子发布的完整生命周期',
    steps: [
      {
        action: '1. B 端在 spu_drafts 编辑与提审',
        lanes: [
          { label: 'C 端线上表 spus', value: '稳定对外展示 v1（小欢甄选降噪耳机 v1）', tone: 'ok' },
          { label: 'B 端草稿表 spu_drafts', value: '草稿 1 (pending_audit) 改图调价中，C 端完全不可见', tone: 'warn' },
          { label: '隔离效果', value: '未过审半成品绝无可能泄露到 C 端货架！', tone: 'ok' }
        ],
        why: '在售商品必须支持“边卖边改新版本”，因此草稿审核流和线上发布态必须物理分表。'
      },
      {
        action: '2. 审核通过 → 单事务 CAS 原子发布切换',
        lanes: [
          { label: '锁定过审草稿', value: "SELECT ... WHERE id=2 AND audit_status='approved' FOR UPDATE", tone: 'ok' },
          { label: '乐观基线更新 spus', value: 'SET title=v2, published_version=2 WHERE published_version=1', tone: 'ok' },
          { label: '归档草稿', value: "UPDATE spu_drafts SET audit_status='published' → COMMIT", tone: 'ok' }
        ],
        why: '若另一运营抢先发布了 v2，基于 v1 改的草稿会因 published_version 不匹配被安全拦下，绝不静默覆盖！'
      }
    ]
  },
  'db-joins-null': {
    title: '货架商品卡 LEFT JOIN：把右表条件写进 WHERE 会发生什么？',
    subtitle: '追踪 3 款 小欢甄选 商品（在售耳机、售罄键盘、预售手表）在 ON vs WHERE 下的命运',
    steps: [
      {
        action: '1. 左表 spus 与右表 skus 原始数据',
        lanes: [
          { label: 'spus（主表 3 款）', value: '1: 耳机 | 2: 键盘 | 3: 预售手表' },
          { label: 'skus（规格表）', value: '耳机有 2 个在售 SKU；键盘只有 1 个下架 SKU；手表暂无 SKU' },
          { label: '业务目标', value: '3 款商品全展示，键盘与手表在售 SKU 数为 0', tone: 'ok' }
        ],
        why: 'C 端货架即使售罄或预售也要保留卡片占位（显示“补货中/敬请期待”），不能直接消失。'
      },
      {
        action: '2. 常见错法：LEFT JOIN ... WHERE k.on_sale = 1',
        lanes: [
          { label: '先做 LEFT JOIN', value: '手表配成 (手表, k.on_sale=NULL)；键盘配成 (键盘, k.on_sale=0)', tone: 'warn' },
          { label: '再执行 WHERE', value: 'NULL = 1 结果是 UNKNOWN → 手表被踢掉！键盘也被踢掉！', tone: 'danger' },
          { label: '惨案结果', value: '货架只剩 1 款耳机，LEFT JOIN 悄悄退化成 INNER JOIN！', tone: 'danger' }
        ],
        why: 'WHERE 是在整张大表拼完之后执行的总过滤器，会把所有右表为 NULL 的行全部删光！'
      },
      {
        action: '3. 正确写法：把条件放进 ON + COUNT(k.id)',
        lanes: [
          { label: 'ON s.id = k.spu_id AND k.on_sale = 1', value: '匹配前先过滤右表，没配上照样保留左表商品并补 NULL', tone: 'ok' },
          { label: 'COUNT(k.id) vs COUNT(*)', value: 'COUNT(*) 会把补 NULL 的行误算成 1；COUNT(k.id) 忽略 NULL 准确算 0！', tone: 'ok' },
          { label: 'COALESCE(MIN(price), 0)', value: '把 NULL 最低价安全兜底成 0，避免 Go Scan 报错', tone: 'ok' }
        ],
        why: '记住黄金口诀：左表过滤放 WHERE，右表过滤放 ON，聚合判空用 COUNT(右表主键) + COALESCE！'
      }
    ]
  },
  'db-groupby-window': {
    title: 'SQL 逻辑执行顺序 & 窗口函数如何 1 条 SQL 算出每个类目 Top-2？',
    subtitle: '打破“从上往下写就从上往下执行”的错觉，看清窗口函数的分组切块魔力',
    steps: [
      {
        action: '1. FROM → WHERE（先把下架商品挡在门外）',
        lanes: [
          { label: '1. FROM spus', value: '读入全部商品（含下架商品 status=0）' },
          { label: '2. WHERE status = 1', value: '先过滤掉下架商品，绝不让它混进销量排行', tone: 'ok' },
          { label: '常见坑', value: '此时 SELECT 里的别名还没诞生，WHERE 里不能引用 SELECT 别名！', tone: 'warn' }
        ],
        why: 'SQL 真正的第一步永远是 FROM 和 WHERE，而不是写在第一行的 SELECT。'
      },
      {
        action: '2. WINDOW（按类目切块，但不折叠明细行！）',
        lanes: [
          { label: 'PARTITION BY backend_cat_id', value: '把数据按后台类目 101 / 102 切成独立小分组' },
          { label: 'ORDER BY sales_count DESC, id ASC', value: '每个类目内部按销量降序贴上排名号 rn = 1, 2, 3…', tone: 'ok' },
          { label: '对比 GROUP BY', value: 'GROUP BY 会把同组多行压成 1 行；窗口函数保留每一款商品细节！', tone: 'ok' }
        ],
        why: '窗口函数让你既能拿到类目内排名，又能同时保留每款商品的 id、标题和销量。'
      },
      {
        action: '3. 外层 CTE 过滤 rn <= 2',
        lanes: [
          { label: 'WITH ranked AS (...)', value: '把带 rn 的结果装进可读性极高的公共表表达式（CTE）' },
          { label: 'WHERE rn <= 2', value: '精准切出每个类目的爆款前 2 名！', tone: 'ok' },
          { label: '为什么不能直接放内层 WHERE？', value: '因为 WHERE 执行顺序早于 WINDOW，必须包一层 CTE 或子查询', tone: 'warn' }
        ],
        why: '吃透 FROM→WHERE→GROUP BY→HAVING→SELECT/WINDOW→ORDER BY→LIMIT，所有复杂报表 SQL 迎刃而解。'
      }
    ]
  },
  'db-page-clustered': {
    title: '新华字典类比：二级索引查找为什么会产生“回表”？',
    subtitle: '追踪 小欢甄选 WHERE sku_code = \'SKU-001500\' 在两棵 B+Tree 之间的跳跃路径',
    steps: [
      {
        action: '1. 查偏旁目录（二级索引 uk_sku_code）',
        lanes: [
          { label: 'uk_sku_code 目录树', value: '按 sku_code 二分 3 步定位到叶节点', tone: 'ok' },
          { label: '叶节点存的内容', value: '(sku_code="SKU-001500", 主键 id=1500)', tone: 'warn' },
          { label: '缺少的商品列', value: 'price_cents / stock 不在二级索引里' }
        ],
        why: 'InnoDB 二级索引叶子不存完整商品行，只存「索引列 + 主键值 id」。'
      },
      {
        action: '2. 拿主键翻正文（回表查聚簇索引）',
        lanes: [
          { label: '聚簇索引 PRIMARY', value: '拿 id=1500 再查一次主键 B+Tree', tone: 'warn' },
          { label: '16KB 正文数据页', value: '取出完整商品行 (id, spu_id, sku_code, price_cents, stock)', tone: 'ok' },
          { label: '代价特征', value: '点查 1 个商品极快；命中几千行会触发大量随机页 I/O' }
        ],
        why: '如果只需要 id 和 sku_code，根本无需第 2 步（即覆盖索引 Covering Index）！'
      }
    ]
  },
  'db-composite-leftmost': {
    title: '货架多维筛选列序生死线：范围列在前 vs 等值列在前',
    subtitle: '对比 skus(price_cents, backend_cat_id, on_sale) 与 (backend_cat_id, on_sale, price_cents) 的 B+Tree 排布',
    steps: [
      {
        action: '1. 错误列序：(price_cents, backend_cat_id, on_sale)',
        lanes: [
          { label: '范围条件 price_cents BETWEEN 5000 AND 30000', value: '50~300 元区间混杂了全商城所有类目和下架 SKU', tone: 'danger' },
          { label: '后续列 backend_cat_id / on_sale', value: '在 B+Tree 叶子上完全无序！最左前缀在此当场截断！', tone: 'danger' },
          { label: '结果', value: '被迫扫几千行再逐行过滤 + 额外 FileSort 排序', tone: 'danger' }
        ],
        why: '就像按价格排好顺序的传单，要找“50~300 元内的耳机”只能把整个价格区间从头翻到尾。'
      },
      {
        action: '2. 黄金列序：(backend_cat_id, on_sale, price_cents)',
        lanes: [
          { label: '等值锁死 cat=102, on_sale=1', value: '两次二分直接空降极小连续区间', tone: 'ok' },
          { label: '范围/排序列 price_cents', value: '在此区间内严格递增有序，扫完边界即停！', tone: 'ok' },
          { label: '免费赠品', value: '天然满足 ORDER BY price_cents ASC，彻底消灭 Using filesort！', tone: 'ok' }
        ],
        why: '记住铁律：等值过滤列（=）放前面，范围/排序列（BETWEEN, >, ORDER BY）放最后！'
      }
    ]
  },
  'db-covering-icp': {
    title: '只看目录不翻正文：skus 覆盖索引与索引下推（ICP）',
    subtitle: '对比回表翻 220B spec_desc 正文 vs 联合覆盖索引零回表的 I/O 差距',
    steps: [
      {
        action: '1. 普通索引 idx_cat_sale(backend_cat_id, on_sale) 统计货盘',
        lanes: [
          { label: '二级索引命中', value: '找到几百条符合 backend_cat_id=102 AND on_sale=1 的主键' },
          { label: '随机回表几百次', value: '拿着每个 id 去聚簇页翻整行（顺带把 220B spec_desc 读进内存）', tone: 'danger' },
          { label: 'I/O 成本', value: '触碰上百个分散的 16KB 聚簇数据页', tone: 'danger' }
        ],
        why: '明明只算在售 SKU 货值 SUM(price_cents * stock)，却为回表白白读入大段规格描述！'
      },
      {
        action: '2. 升级覆盖索引 idx_cover(backend_cat_id, on_sale, price_cents, stock)',
        lanes: [
          { label: '二级索引叶子', value: '目录页里直接存齐 (cat, on_sale, price_cents, stock, id)', tone: 'ok' },
          { label: '回表次数', value: '0 次！（EXPLAIN 显示 Covering index scan）', tone: 'ok' },
          { label: 'I/O 成本', value: '顺序扫 1~2 个极薄索引页直接算出总额', tone: 'ok' }
        ],
        why: '把聚合和列表展示字段追加进联合索引尾部（严禁 SELECT *），能让类目货盘与价格筛选飞起来！'
      }
    ]
  },
  'db-deep-pagination': {
    title: '货架瀑布流第 501 页：spus OFFSET 10000 灾难 vs Keyset 游标',
    subtitle: '直观感受为什么翻越深越慢，以及 WHERE id > last_id 为何恒定毫秒级',
    steps: [
      {
        action: '1. 传统页码：FROM spus LIMIT 20 OFFSET 10000',
        lanes: [
          { label: 'InnoDB 扫描', value: '从第 1 款商品老老实实扫到第 10,020 款', tone: 'danger' },
          { label: 'Server 层丢弃', value: '把辛辛苦苦读出的前 10,000 行全部扔掉！', tone: 'danger' },
          { label: '并发副作用', value: '翻页期间上新商品时，下一页还会重复/漏款', tone: 'warn' }
        ],
        why: 'B+Tree 节点不记录子树行数，OFFSET N 永远是 O(N) 线性扫描加丢弃！'
      },
      {
        action: '2. Keyset 游标：WHERE id > 10000 ORDER BY id LIMIT 20',
        lanes: [
          { label: 'B+Tree 定位', value: '3 次页比较精准空降到 id=10001！', tone: 'ok' },
          { label: '顺链读取', value: '沿着叶页指针顺手读 20 款商品立刻停止', tone: 'ok' },
          { label: '复杂度与一致性', value: '恒定 O(log Total + 20)，上新也不重复/不漏行！', tone: 'ok' }
        ],
        why: '前端无限下拉货架一定要传入上一页最后一条游标 (last_sort_val, last_id)，告别 OFFSET！'
      }
    ]
  },
  'db-outbox-migration': {
    title: 'CQRS 货架宽表投影（Outbox）& 零停机扩展新列（Expand-Contract）',
    subtitle: 'B 端范式写库如何安全同步到 C 端单表读宽表，以及滚动发版 0 宕机加列',
    steps: [
      {
        action: '1. B 端写库 + Outbox 同事务落盘 → 异步投影 shelf_cards_read',
        lanes: [
          { label: 'B 端 ACID 事务', value: 'UPDATE skus 调价 + INSERT outbox_events(pending) → COMMIT', tone: 'ok' },
          { label: 'Relay 异步投影', value: 'SKIP LOCKED 拉事件 → 幂等 Upsert C 端宽表 shelf_cards_read', tone: 'ok' },
          { label: 'C 端读收益', value: '刷货架只查 1 张宽表（零 6 表 JOIN），轻松扛大促千倍读 QPS！', tone: 'ok' }
        ],
        why: '绝不在 DB 事务内直接调 MQ/ES！用本地发件箱兜底，靠 Relay 幂等投影实现最终一致。'
      },
      {
        action: '2. Expand-Contract 零停机扩展 spus.display_badge',
        lanes: [
          { label: 'Step 1 Expand', value: 'ALTER TABLE spus ADD display_badge NULL, ALGORITHM=INSTANT', tone: 'ok' },
          { label: 'Step 2 Dual-Write & Backfill', value: '新代码双写 + 后台每批 LIMIT 500 分批回填历史行', tone: 'warn' },
          { label: 'Step 3-4 Switch & Contract', value: '旧节点全部下线切读新列后，再低峰安全清理旧列 legacy_tag', tone: 'ok' }
        ],
        why: '滚动发布期间新旧代码并存，任何直接删改列的操作都会让线上旧实例瞬间雪崩！'
      }
    ]
  },
  'db-mvcc-isolation': {
    title: 'RC vs RR：ReadView 创建时机如何改变并发读结果？',
    subtitle: '逐步看懂同一条 Undo 版本链在两种隔离级别下的不同可见性',
    steps: [
      {
        action: '1. 事务 A 首次快照读',
        lanes: [
          { label: '事务 A (trx=101)', value: '执行 SELECT → 拍下 ReadView(m_ids=[101,102])', tone: 'ok' },
          { label: '数据行 id=1', value: 'balance=100 (DB_TRX_ID=90 < min_trx_id)', tone: 'ok' },
          { label: '事务 B (trx=102)', value: '准备修改 balance=200' }
        ],
        why: '90 < 101，说明该版本在 A 之前早已提交，A 读到 100。'
      },
      {
        action: '2. 事务 B 更新并提交',
        lanes: [
          { label: '数据行最新版本', value: 'balance=200 (DB_TRX_ID=102)', tone: 'warn' },
          { label: 'Undo 历史版本链', value: '指向旧版本 balance=100 (DB_TRX_ID=90)' },
          { label: '事务 B', value: '已 COMMIT（从活跃事务表移除）', tone: 'ok' }
        ],
        why: '旧版本并未被立刻删除，而是通过 DB_ROLL_PTR 保留在 Undo 链中。'
      },
      {
        action: '3. 事务 A 第二次普通 SELECT',
        lanes: [
          { label: 'READ COMMITTED', value: '新建 ReadView → 102 不在活跃表 → 看到 200', tone: 'warn' },
          { label: 'REPEATABLE READ', value: '复用旧 ReadView(102∈m_ids) → 沿 Undo 回溯看到 100', tone: 'ok' },
          { label: '当前读 FOR UPDATE', value: '不走 ReadView，永远加锁读最新已提交值 200' }
        ],
        why: 'RC 与 RR 的代码差异几乎只在于：是每条 SELECT 重建 ReadView，还是整个事务复用首次 ReadView！'
      }
    ]
  },
  'db-lost-update-writesew': {
    title: '货架 Write Skew 写偏斜：为什么 RR 也会让首页主推货架开天窗？',
    subtitle: '两位运营分别下架不同主键的商品，快照隔离完全无法察觉跨行约束被击穿',
    steps: [
      {
        action: '1. 运营 A 和运营 B 同时发起下架',
        lanes: [
          { label: '运营 A (Tx1)', value: 'SELECT COUNT(*) WHERE on_sale=1 → 快照返回 2', tone: 'warn' },
          { label: '运营 B (Tx2)', value: 'SELECT COUNT(*) WHERE on_sale=1 → 快照返回 2', tone: 'warn' },
          { label: 'shelf_items (货架 1)', value: 'id=1(耳机, on_sale=1), id=2(键盘, on_sale=1)' }
        ],
        why: '普通 SELECT 是不加锁的快照读，两人同时看到首页货架还有 2 款在售品。'
      },
      {
        action: '2. 各自下架不同主键并提交',
        lanes: [
          { label: '运营 A (Tx1)', value: 'UPDATE id=1 SET on_sale=0 → 锁 id=1 → COMMIT', tone: 'danger' },
          { label: '运营 B (Tx2)', value: 'UPDATE id=2 SET on_sale=0 → 锁 id=2 → COMMIT', tone: 'danger' },
          { label: '最终结果', value: '首页货架在售品 = 0！（C 端首屏开天窗）', tone: 'danger' }
        ],
        why: 'Tx1 锁 id=1，Tx2 锁 id=2，两把行锁毫无交集，RR 放行了两个提交！'
      },
      {
        action: '3. 升级为当前读 FOR UPDATE（或锁父表 shelves）',
        lanes: [
          { label: '运营 A (Tx1)', value: 'SELECT ... WHERE on_sale=1 ORDER BY id FOR UPDATE → 下架耳机提交', tone: 'ok' },
          { label: '运营 B (Tx2)', value: '等待 A 放锁后重读 → 看到仅剩 1 款 → 拒绝下架！', tone: 'ok' },
          { label: '最终结果', value: '首页货架严格保留 1 款在售爆品', tone: 'ok' }
        ],
        why: '用 FOR UPDATE 或锁父行 shelves(id=1) 把前置检查和后续修改纳入同一串行临界区，彻底消灭写偏斜。'
      }
    ]
  },
  'db-gap-nextkey-skip': {
    title: '两段式库存预占 & 8 并发 Worker 如何用 SKIP LOCKED 秒级回补超时单？',
    subtitle: '追踪买家弃单后，预占库存从 reserved_stock 安全回归可售 stock 的无阻塞流水线',
    steps: [
      {
        action: '1. 下单预占：可售库存挪入预占库存',
        lanes: [
          { label: 'skus 表', value: 'stock = stock - qty, reserved_stock = reserved_stock + qty', tone: 'warn' },
          { label: 'stock_reservations', value: "写入预占凭据 (status='held', expire_at=NOW()+15m)", tone: 'ok' },
          { label: '支付成功路径', value: "改 status='confirmed' 且 reserved_stock - qty（正式核销）" }
        ],
        why: '两段式预占防止未支付订单既不扣库存引发超卖、又不会因弃单把库存永久锁死。'
      },
      {
        action: '2. 15 分钟未支付：普通 FOR UPDATE 串行堵塞',
        lanes: [
          { label: 'Worker 1', value: '锁定第 1 条超时预占单 id=1，处理 25ms', tone: 'warn' },
          { label: 'Worker 2~8', value: '全部死等 id=1 放锁，8 并发退化成单线程！', tone: 'danger' },
          { label: '大促后果', value: '超时库存回收严重积压，爆款迟迟不释放回货架', tone: 'danger' }
        ],
        why: '默认 FOR UPDATE 遇到已被锁定的记录会原地阻塞等待。'
      },
      {
        action: '3. 升级 FOR UPDATE SKIP LOCKED 零阻塞并行回补',
        lanes: [
          { label: '8 个并发 Worker', value: '自动跳过已锁定行，瞬间各自抢到 id=1..8 并行处理！', tone: 'ok' },
          { label: '单事务原子回补', value: "status='released' + stock+qty + reserved_stock-qty → COMMIT", tone: 'ok' },
          { label: '结果', value: '零重复回补、零锁超时、24 件弃单库存瞬时回归货架！', tone: 'ok' }
        ],
        why: 'SKIP LOCKED 是 MySQL 8 / PostgreSQL 构建高并发任务队列与超时关单引擎的王牌武器。'
      }
    ]
  },
  'db-deadlock-order': {
    title: '多 SKU 购物车 AB-BA 死锁是如何形成的，有序加锁为何能根治它？',
    subtitle: '对比买家 A [SKU1, SKU2] 与买家 B [SKU2, SKU1] 的环路死锁 vs 主键升序加锁',
    steps: [
      {
        action: '1. 乱序加锁：各自握住第一把 SKU 行锁',
        lanes: [
          { label: '买家 A ([1, 2])', value: '已锁定 SKU 1（耳机）', tone: 'warn' },
          { label: '买家 B ([2, 1])', value: '已锁定 SKU 2（键盘）', tone: 'warn' },
          { label: '等待图', value: '暂无环路' }
        ],
        why: '两笔并发多 SKU 购物车直接按前端传来的原始数组顺序加锁。'
      },
      {
        action: '2. 互相请求对方持有的 SKU 锁',
        lanes: [
          { label: '买家 A ([1, 2])', value: '等待 SKU 2（被买家 B 占用）', tone: 'danger' },
          { label: '买家 B ([2, 1])', value: '等待 SKU 1（被买家 A 占用）', tone: 'danger' },
          { label: 'InnoDB 死锁检测', value: '发现 TxA↔TxB 环路 → 立即回滚一方报 Error 1213！', tone: 'danger' }
        ],
        why: '死锁检测器毫秒级介入，强行回滚修改 Undo 行数较少的事务。'
      },
      {
        action: '3. 进事务前统一按 sku_id 升序加锁 (min → max)',
        lanes: [
          { label: '买家 A ([1, 2])', value: '先锁 SKU 1 → 再锁 SKU 2 → 扣库提交', tone: 'ok' },
          { label: '买家 B ([2, 1])', value: '排序后同样先等 SKU 1 → 待 A 提交后顺利执行', tone: 'ok' },
          { label: '结果', value: '零死锁、零回滚、双 SKU 库存严格守恒', tone: 'ok' }
        ],
        why: '所有事务只允许沿 sku_id 递增方向申请锁，等待图永不成环！'
      }
    ]
  },
  'db-crash-recovery': {
    title: 'SIGKILL 断电瞬间，InnoDB 如何靠 Redo + Doublewrite + Undo 自愈？',
    subtitle: '看清内存脏页尚未刷盘时，数据库如何守住 ACID 持久性',
    steps: [
      {
        action: '1. 事务提交与未提交并存',
        lanes: [
          { label: '已提交订单', value: 'Redo Log 已 fsync 落盘，数据页可能仍在 Buffer Pool 脏页中', tone: 'ok' },
          { label: '未提交订单', value: 'Undo Log 已记录，尚未写 COMMIT 标记', tone: 'warn' },
          { label: 'Doublewrite', value: '刷脏页前先写双写区防 16KB 半页损坏' }
        ],
        why: 'WAL 原则保证：只要 COMMIT 返回成功，对应 Redo Log 一定先于数据页安全落盘。'
      },
      {
        action: '2. 遭遇 SIGKILL 意外断电',
        lanes: [
          { label: '内存 Buffer Pool', value: '瞬间清空丢失！', tone: 'danger' },
          { label: '磁盘 Redo / Undo', value: '已 fsync 的顺序日志完好保留', tone: 'ok' },
          { label: '可能受损的数据页', value: '由 Doublewrite 完好副本自动修复' }
        ],
        why: '进程强杀模拟了最恶劣的掉电现场，不走任何优雅关机刷盘流程。'
      },
      {
        action: '3. mysqld 重启自动崩溃恢复',
        lanes: [
          { label: '阶段一：Redo 前滚', value: '从 Checkpoint 重放 Redo → 已提交订单 100% 恢复', tone: 'ok' },
          { label: '阶段二：Undo 回滚', value: '扫描未提交活跃事务 → 抹除半途脏修改', tone: 'ok' },
          { label: '对外服务', value: '数据回到绝对一致状态', tone: 'ok' }
        ],
        why: '这就是关系型数据库真正可靠的核心基石：前滚已提交、回滚未提交。'
      }
    ]
  },
  'db-schema-types': {
    title: '为什么小欢甄选把商品拆成 spus + skus，且金额必须存整数分？',
    subtitle: '从 DOUBLE 浮点误差与大宽表冗余，走向主明细领域拆表与精准定长数据类型',
    steps: [
      {
        action: '1. 踩坑原罪：单张大表 + DOUBLE(10,2) 价格',
        lanes: [
          { label: '0.1 + 0.2 二进制精度丢损', value: '促销券满减后变成 19.8999999998，财务对账永久差 1 分！', tone: 'danger' },
          { label: '1 款手机 12 种色容配重复存 12 份标题', value: '改一次商品标题锁住全部 12 行规格，极其脆弱！', tone: 'danger' }
        ],
        why: '商品域第一准则：SPU 管“共用描述与归类”，SKU 管“独立规格/价格/可售库存”，钱用 INT UNSIGNED 分！'
      },
      {
        action: '2. 生产级 MVP：spus（1）→ skus（N）',
        lanes: [
          { label: 'spus 主表', value: 'spu_code / title / subtitle / status（聚合商品骨架）', tone: 'ok' },
          { label: 'skus 售卖表', value: 'sku_code UNIQUE / price_cents BIGINT|INT UNSIGNED / stock', tone: 'ok' },
          { label: '字符集与排序规则', value: 'utf8mb4mb4 + DATETIME(3) 毫秒时间，零精度失真', tone: 'ok' }
        ],
        why: 'Day 1 建出干净的 spus/skus 边界，后续货架、订单、库存预占全围绕这两张核心表生长！'
      }
    ]
  },
  'db-row-overflow': {
    title: '6KB 详情 HTML 塞进 spus 的代价 vs 冷热垂直拆表（spu_details）',
    subtitle: '揭开 InnoDB 16KB 聚簇页里“列表页也被富文本拖死”的物理真相',
    steps: [
      {
        action: '1. 胖行灾难：detail_html (TEXT 6KB) 直接放进 spus',
        lanes: [
          { label: '单页只能塞 2~3 款商品', value: '本来 1 页 16KB 能放 80 行卡片，被详情图链接直接占满！', tone: 'danger' },
          { label: '全表膨胀数倍 + 溢出页链', value: 'C 端货架根本不读 detail_html，却被迫拉全页污染 Buffer Pool', tone: 'danger' }
        ],
        why: 'InnoDB 按 16KB 数据页整页换入内存！冷字段留在热表里就是在绑架整个货架缓存命中率。'
      },
      {
        action: '2. 冷热垂直拆分：spus（热瘦表）+ spu_details（冷详情表）',
        lanes: [
          { label: 'spus 瘦身 + ALGORITHM=COPY 重建', value: '剥离 detail_html 并收缩聚簇页，表体积立降 >85%！', tone: 'ok' },
          { label: 'spu_details(spu_id PK, detail_html)', value: '只在点进商品详情页时按主键点查一次', tone: 'ok' }
        ],
        why: '注意 MySQL 8 DROP COLUMN 默认是 INSTANT 元数据操作，只有重建表页（COPY/OPTIMIZE）才会真正释放物理空间！'
      }
    ]
  },
  'db-uuid-page-split': {
    title: '订单表 orders 主键大对决：随机 UUID v4 vs 单调递增 BIGINT',
    subtitle: '看清随机主键如何在 B+Tree 叶子中间“硬插”并引爆 50% 页裂膨胀',
    steps: [
      {
        action: '1. 随机 UUID 主键插入 orders_uuid_legacy',
        lanes: [
          { label: '插到已满的中间页', value: '为了腾出位置必须申请新 16KB 页并搬走一半订单！', tone: 'danger' },
          { label: '连锁负面效应', value: '页填充率跌到 ~55%，二级索引还额外多背 36B 字符串主键！', tone: 'danger' }
        ],
        why: '乱序主键让 B+Tree 既发生频繁物理页分裂，又因随机写热点打爆自有服务器磁盘 IOPS。'
      },
      {
        action: '2. 生产最优解：自增/趋势 BIGINT id + UNIQUE uk_order_no',
        lanes: [
          { label: '聚簇索引顺序追加', value: '新订单永远紧贴最右页尾写入，接近 0 分裂！', tone: 'ok' },
          { label: '对外暴露 order_no', value: '单号用有序业务号 + uk_order_no，兼顾顺序 I/O 与防枚举！', tone: 'ok' }
        ],
        why: '内部聚簇用 8 字节有序整型、外部单号走唯一二级索引，是电商订单表的黄金双主键范式。'
      }
    ]
  },
  'db-tx-savepoint': {
    title: '订单事务中的 SAVEPOINT 局部回滚：扣优惠失败不丢整张草稿单',
    subtitle: '追踪 orders + order_items 快照原子落盘与内部检查点的精准协同',
    steps: [
      {
        action: '1. 写入 orders 主单与 order_items 价格快照 → 打下 SAVEPOINT',
        lanes: [
          { label: 'order_items 价格快照', value: '写死 unit_price_cents 与 spu_title_snap，隔绝日后调价！', tone: 'ok' },
          { label: 'SAVEPOINT after_items', value: '在事务账本上记录安全水位点', tone: 'ok' }
        ],
        why: '历史订单必须冻结购买瞬间的商品名和成交单价，绝不能直接关联可变的 `skus.price_cents`。'
      },
      {
        action: '2. 尝试附加积分抵扣失败 → ROLLBACK TO SAVEPOINT after_items',
        lanes: [
          { label: '局部撤销附加动作', value: '抵扣流水撤销，但主订单 orders 与 order_items 快照安然无恙！', tone: 'ok' },
          { label: '降级标记并 COMMIT', value: '原价落单或重试其它券，一气呵成无脏状态！', tone: 'ok' }
        ],
        why: 'SAVEPOINT 让你无需把一个业务事务拆碎成两个破坏原子性的独立事务。'
      }
    ]
  },
  'db-explain-joins': {
    title: 'EXPLAIN FORMAT=TREE 透视：spus JOIN skus 怎么选驱动表？',
    subtitle: '看清 Nested Loop Join 外层循环 vs 内层 B+Tree 探针的时间复杂度天壤之别',
    steps: [
      {
        action: '1. 无 idx_spu_sale 时的 Nested Loop 噩梦',
        lanes: [
          { label: '外层驱动 spus', value: '每拿 1 款商品…', tone: 'warn' },
          { label: '内层被驱动 skus', value: '居然没有 (spu_id, on_sale) 索引，每次都要全扫 skus！', tone: 'danger' }
        ],
        why: '外层 N 行 × 内层 M 行直接退化成 O(N×M)，上千款商品就把 CPU 跑满！'
      },
      {
        action: '2. 建 idx_spu_sale(spu_id, on_sale, price_cents) + 过滤小结果集驱动',
        lanes: [
          { label: 'EXPLAIN 显示 Index lookup', value: '内层每次仅需 O(log M) 树高二分定位该 SPU 下的在售 SKU！', tone: 'ok' },
          { label: '小结果集驱动原则', value: '先用条件把外层缩到几十行，再走索引探针查大表！', tone: 'ok' }
        ],
        why: '永远优先看 EXPLAIN FORMAT=TREE 的 actual time 与 loops 乘积，不要只猜 SQL 谁大谁小。'
      }
    ]
  },
  'db-row-lock-opt': {
    title: '爆款秒杀扣库存：FOR UPDATE 排长队 vs 条件单句 UPDATE CAS',
    subtitle: '同样防超卖，为什么少 1 次网络往返的单句更新能把热点并发扛高数倍',
    steps: [
      {
        action: '1. 传统多步悲观锁：BEGIN → SELECT ... FOR UPDATE → 应用算 → UPDATE → COMMIT',
        lanes: [
          { label: '锁持有跨度', value: '横跨 2~3 次应用与 DB 网络往返！', tone: 'warn' },
          { label: '热点 SKU 行锁排队', value: '前面只要卡顿 20ms，后面上千协程全部卡在行锁上耗尽连接池！', tone: 'danger' }
        ],
        why: '事务内停留在 Go 代码里的时间，都会算进这把热点行 X 锁的占用时长！'
      },
      {
        action: '2. 单句原子扣减 + 版本号 CAS',
        lanes: [
          { label: 'UPDATE skus SET stock=stock-?, version=version+1 WHERE id=? AND stock>=?', value: '引擎层加锁 → 验库存 → 扣减 → 放锁一气呵成！', tone: 'ok' },
          { label: '看 RowsAffected()', value: '影响行数为 1 即成功，为 0 直接返回库存不足，绝不超卖！', tone: 'ok' }
        ],
        why: '能靠单句 `WHERE stock >= ?` 与 `version` CAS 一把完成的动作，就别白白把事务拉长！'
      }
    ]
  },
  'db-sql-safety': {
    title: '货架陈列 M:N 坑位表 + 字符串拼接注入 vs 参数化 (?)',
    subtitle: '追踪黑客传入 `\' OR \'1\'=\'1\' -- ` 时词法解析器如何把未公开货架泄露出去',
    steps: [
      {
        action: '1. 危险拼接：fmt.Sprintf("... WHERE shelf_code = \'%s\' AND visible = 1", input)',
        lanes: [
          { label: '拼接结果 SQL', value: "WHERE shelf_code = '' OR '1'='1' -- ' AND visible = 1", tone: 'danger' },
          { label: 'AND visible = 1 去哪了', value: '被 -- 注释符整段屏蔽！全表隐藏货架直接拖出！', tone: 'danger' }
        ],
        why: '把用户输入直接拼进 SQL 字符串，等同让用户自己编写你的 SQL 语法树！'
      },
      {
        action: '2. 安全做法：? 参数化绑定 + Go sql.NullString',
        lanes: [
          { label: '协议层传参 ?', value: '语法树预先编译锁定，input 仅作为纯字面值查 shelf_code', tone: 'ok' },
          { label: '可空副标题 & 查无结果', value: 'sql.NullString 防 NULL Scan 崩，errors.Is(err, sql.ErrNoRows) 优雅回 404', tone: 'ok' }
        ],
        why: '记住：值用 `?`，列名/排序方向用 Go `switch` 白名单，同时在 shelf_items 用 uk_shelf_spu 锁住 M:N 唯一挂载。'
      }
    ]
  },
  'db-index-traps': {
    title: '索引失效真相：为什么建了 idx_barcode 和 idx_brand 还是全表扫？',
    subtitle: '揭开隐式类型转换 CAST(col AS DOUBLE) 与 MySQL 8 函数索引 ((expr)) 的工作方式',
    steps: [
      {
        action: '1. 踩雷查询：WHERE barcode = 69000000420 或 LOWER(brand_code) = "xh-420-pro"',
        lanes: [
          { label: 'VARCHAR 列传整数', value: 'MySQL 内部改写为 CAST(barcode AS DOUBLE)，索引列被包裹失效！', tone: 'danger' },
          { label: '列上套函数 LOWER()', value: 'B+Tree 树按原串排序，树里找不到小写加工后的值！', tone: 'danger' }
        ],
        why: '凡是在索引列自身身上套转换或函数的条件，优化器一律无法直接沿 B+Tree 二分定位。'
      },
      {
        action: '2. 精准修复：参数类型严格对齐 + 双括号函数索引 ((LOWER(brand_code)))',
        lanes: [
          { label: "传字符串 '69000000420'", value: '直接走 idx_barcode B+Tree 点查 1 行，0 隐式转换！', tone: 'ok' },
          { label: '((LOWER(brand_code)))', value: 'MySQL 8 在索引目录持久化全小写值，大小写不敏感毫秒检索！', tone: 'ok' }
        ],
        why: '每次怀疑索引失效，跑完 EXPLAIN 紧跟着执行 SHOW WARNINGS 就能一眼抓出内部改写。'
      }
    ]
  },
  'db-stats-analyze': {
    title: '99.5% 健康库存走全表扫、0.5% 缺货告警走索引：CBO 优化器算账过程',
    subtitle: '直观对比“顺序扫 97 个连续数据页”与“随机跳跃回表 3,980 次”的成本高低',
    steps: [
      {
        action: '1. 查 alert_level = 9 AND warehouse_id = 4（仅占全表 0.1%~0.5%）',
        lanes: [
          { label: '走 idx_alert_wh 二级索引', value: '二分定位 4 条缺货 SKU，回表 4 次瞬间结束（cost ≈ 1.4）', tone: 'ok' },
          { label: '全表扫代价', value: '需要顺序扫完 4,000 行 ~1.55MB（cost ≈ 420）', tone: 'warn' }
        ],
        why: '选择率极低（<15%）时，精准走索引是压倒性的胜利。'
      },
      {
        action: '2. 查 alert_level = 1（占全表 99.5% = 3,980 行）',
        lanes: [
          { label: '如果强走索引', value: '读 3,980 条索引 + 随机跳回聚簇页 3,980 次，成本远高于全表扫！', tone: 'danger' },
          { label: 'CBO 理性选 Table scan + 直方图', value: '从第 1 页顺序连读 97 页完事（且 UPDATE HISTOGRAM 让占比统计精准不跑偏）', tone: 'ok' }
        ],
        why: '绝不轻易写死 FORCE INDEX；先刷新 ANALYZE TABLE 与直方图，让 CBO 基于真实分布做最优决策。'
      }
    ]
  },
  'db-idempotent-upsert': {
    title: '支付回调 1 秒连发 4 次：为什么只有 UNIQUE KEY + 原子 Upsert 拦得住？',
    subtitle: '追踪 Check-Then-Insert 竞态穿孔 vs MySQL 8 AS new_row 原子防重',
    steps: [
      {
        action: '1. 反面做法：先 SELECT COUNT(*) == 0，再 INSERT 入账',
        lanes: [
          { label: '4 个并发请求同时判重', value: '在物理入库前全看到 count=0，集体放行！', tone: 'danger' },
          { label: '结果', value: '连插多条记录 + 重复推进余额/订单，酿成 P0 重复入账资损！', tone: 'danger' }
        ],
        why: '应用层查与插之间永远存在微秒级时间差，在高并发下必然穿孔。'
      },
      {
        action: '2. 物理底线：UNIQUE uk_event_id + ON DUPLICATE KEY UPDATE',
        lanes: [
          { label: '首次到达 (RowsAffected=1)', value: '原子占位成功 → 同一事务安全推进 orders.status = 1', tone: 'ok' },
          { label: '重推回调 (RowsAffected=2)', value: '仅累加 seen_count，跳过入账流程直接返回 200 OK', tone: 'ok' }
        ],
        why: '记住：禁用会删旧插新改主键的 REPLACE INTO，改用 MySQL 8 行别名 AS new_row！'
      }
    ]
  },
  'db-long-tx-purge': {
    title: '一个未提交的只读事务，如何卡住全库 Undo Purge 清理闸门？',
    subtitle: '看清 History List 暴涨机制以及为何事务绝不准夹带 HTTP/Sleep',
    steps: [
      {
        action: '1. 只读导出事务 txLeak 忘了 Commit/Rollback，同时扣库存事务夹带 250ms 休眠',
        lanes: [
          { label: 'txLeak 死拽老 ReadView', value: 'Purge 线程不敢回收此后全库所有旧 Undo 版本，History List 暴涨！', tone: 'danger' },
          { label: '写事务夹带网络休眠', value: '行锁与连接被无端强占 250ms+，大促流量下瞬间堵死连接池', tone: 'danger' }
        ],
        why: '即使只读事务不加任何写锁，它持有的 ReadView 依然会锁死整库的 Undo 空间回收！'
      },
      {
        action: '2. 重构事务边界 + 巡检 INNODB_TRX (trx_mysql_thread_id > 0)',
        lanes: [
          { label: '耗时调用全移出事务', value: '写事务只包极短 SQL（持有 < 5ms），只读查完立刻 Commit/Close', tone: 'ok' },
          { label: '排障 SQL 排除 tid=0 系统线程', value: 'INNODB_TRX WHERE trx_mysql_thread_id > 0 精准告警悬挂长事务', tone: 'ok' }
        ],
        why: '好习惯是“事务外调外部、事务内只写库并快进快出”。'
      }
    ]
  },
  'db-batch-fsync': {
    title: '大促铺货 50 倍提速秘诀：逐条 autocommit fsync vs 分批多值事务',
    subtitle: '对比双 1 强持久模式下磁盘 fsync 与网络 RTT 的真实消耗差距',
    steps: [
      {
        action: '1. 逐条 autocommit：循环 300 次 db.Exec("INSERT INTO skus ...")',
        lanes: [
          { label: '网络往返 & SQL 解析', value: '硬跑 300 次独立 RTT，每次都要重走认证与计划', tone: 'danger' },
          { label: '磁盘刷盘 fsync', value: 'flush_log=1 下逼迫磁盘连续强刷 300 次，吞吐暴跌！', tone: 'danger' }
        ],
        why: '逐条写入时 InnoDB 的 Group Commit 机制毫无用武之地，每条都要干等磁盘物理完成。'
      },
      {
        action: '2. 显式事务 + 每批 100 条多值 INSERT VALUES (...),(...)',
        lanes: [
          { label: '100 行合并为 1 次提交', value: '300 行只发 3 次多值语句，fsync 次数骤减近百倍！', tone: 'ok' },
          { label: '安全零妥协', value: '依然死守双 1（flush_log=1 + sync_binlog=1）断电零丢失！', tone: 'ok' }
        ],
        why: '宁可用分批多值事务拉高吞吐，也绝不把核心交易库的 flush_log 降为 0 或 2！'
      }
    ]
  },
  'db-n-plus-one': {
    title: '渲染 50 张商品卡发了 51 次 SQL？N+1 排查与批量聚合改写',
    subtitle: '用 SHOW SESSION STATUS LIKE \'Questions\' 抓出循环查库，并避开 COUNT(*) 陷阱',
    steps: [
      {
        action: '1. 循环懒查：查 50 个 spus 后，在 Go for 循环里查 50 次 skus',
        lanes: [
          { label: 'Questions 计数器暴涨', value: '1 次主查询 + 50 次循环子查询 = 51 次往返 RTT！', tone: 'danger' },
          { label: '跨机房延迟累加', value: '单次 1.5ms 往返放大 51 倍，大促 QPS 直接击穿数据库连接池', tone: 'danger' }
        ],
        why: '循环体里的轻量点查在开发环境无感，上线后就是最常见的 QPS 放大器。'
      },
      {
        action: '2. 合并重写：单条 LEFT JOIN + GROUP BY（或两步 IN 批量聚合）',
        lanes: [
          { label: 'Questions 压至 ≤ 3 次', value: '1 条 SQL 一次性汇总全部 50 款商品的 SKU 数与总库存', tone: 'ok' },
          { label: 'COUNT(k.id) 防 0 错算', value: '对 0 SKU 预售品精准输出 0；多子表则用两次 IN + Go map 防笛卡尔翻倍', tone: 'ok' }
        ],
        why: '日常压测接口前，养成顺手核对 Questions 计数器的习惯能瞬间消灭 N+1。'
      }
    ]
  },
  'db-conn-pool': {
    title: 'DB CPU 2% 却全站超时？Go database/sql 连接池泄漏与服务器参数核算',
    subtitle: '追踪未写 defer rows.Close() 如何 4 个请求就榨干连接池',
    steps: [
      {
        action: '1. 查完第 1 行早退 return，忘记关闭 *sql.Rows',
        lanes: [
          { label: 'MaxOpenConns=4 全部锁死', value: '前 4 次查询占住全部 TCP 连接不放（InUse=4）', tone: 'danger' },
          { label: '后续 26 并发全部卡死超时', value: 'MySQL 闲着没事干，Go 侧却满屏 context deadline exceeded！', tone: 'danger' }
        ],
        why: '在 Go 中只有把 rows 迭代到最后 EOF 或显式调 rows.Close()，连接才算归还进空闲池。'
      },
      {
        action: '2. defer rows.Close() + 配齐连接池四参数与 OS 上限',
        lanes: [
          { label: 'SetMaxOpenConns / IdleConns', value: '合理控上限防打爆 max_connections OOM，大 Idle 防 TIME_WAIT 风暴', tone: 'ok' },
          { label: 'ConnMaxLifetime < wait_timeout', value: '定期淘汰半开连接，30 并发 0 超时且结束后 InUse == 0！', tone: 'ok' }
        ],
        why: '循环体内严禁直接写 defer rows.Close()，应抽成子函数或每轮末尾立即 Close。'
      }
    ]
  },
  'db-capstone-order': {
    title: '小欢甄选 Go HTTP 商城服务：GET /shelf + POST /orders 全链路实战闭环',
    subtitle: '一笔并发下单请求如何串联死锁防线、uk_req 幂等、快照固化、Outbox 与四方对账',
    steps: [
      {
        action: '1. 读宽表与写事务预处理：GET /shelf 零 JOIN + POST /orders 升序排序',
        lanes: [
          { label: 'GET /shelf', value: '直查 CQRS 宽表 shelf_cards_read，极速吐出货架 JSON', tone: 'ok' },
          { label: 'sort.Slice 按 SKU 升序', value: '把乱序 [2,1,3] 排成 [1,2,3]，构造无环等待图（0 AB-BA 死锁）', tone: 'ok' }
        ],
        why: '把加锁排序放在 BeginTx 之前处理好，从数学上封死并发交叉死锁。'
      },
      {
        action: '2. 同事务 ACID 提交：uk_req 占位 → FOR UPDATE 锁库 → 快照/流水/Outbox',
        lanes: [
          { label: 'INSERT IGNORE 抢 uk_req', value: 'RowsAffected==0 幂等返回 200；库存不足 Rollback 自动清理占位单', tone: 'ok' },
          { label: '财务四方 100% 守恒', value: 'orders 总额 == 扣减库存货值 == order_items 快照总额 == payment_ledger', tone: 'ok' }
        ],
        why: '扣库存、写订单、冻结历史单价快照、写财务流水与 Outbox 全在同一份 Redo Log 下共进退。'
      }
    ]
  },
  'db-capstone-tuning': {
    title: '1.5 万行 orders 慢 SQL 手术与 14 表生产 my.cnf 基线总交付',
    subtitle: '联合覆盖索引 + Keyset 游标 + 函数索引一键压灭全表扫与 filesort',
    steps: [
      {
        action: '1. 改造前：Q1 商户翻页 + Q2 邮箱搜单双双全表扫 15,000 行',
        lanes: [
          { label: 'Q1: OFFSET 200 + filesort', value: '缺联合索引，扫全表后在内存硬排序再扔掉前 200 条！', tone: 'danger' },
          { label: 'Q2: WHERE LOWER(buyer_email)', value: '对列套 LOWER() 破坏顺序，逼迫全表逐行转小写！', tone: 'danger' }
        ],
        why: 'EXPLAIN FORMAT=TREE 一眼抓住 Table scan、Sort 和 offset 三大性能杀手。'
      },
      {
        action: '2. 手术方案：覆盖联合索引 + Keyset 游标 + ((LOWER(buyer_email))) 函数索引',
        lanes: [
          { label: 'idx_list_cover + id < cursor', value: '(tenant_id, status, id, total_cents, created_at) 消灭回表、排序与 OFFSET！', tone: 'ok' },
          { label: 'idx_lower_email + ANALYZE', value: 'Q2 精准点查 1 行！最后交付 14 表架构与 16GB SSD my.cnf 基线', tone: 'ok' }
        ],
        why: '所有慢 SQL 优化必须同时过两关：结果业务正确性 + EXPLAIN 执行计划达标。'
      }
    ]
  }
};

export function ConceptSteps({ lessonId }: { lessonId: string }) {
  const [step, setStep] = useState(0);
  const flow = flows[lessonId];
  if (!flow) return null;
  const safeStep = Math.min(step, flow.steps.length - 1);
  const current = flow.steps[safeStep];

  return <section className="learning-concept" aria-label="交互式原理推演">
    <div className="learning-concept-header">
      <div>
        <span className="learning-eyebrow">原理推演 · 单步交互</span>
        <h2>{flow.title}</h2>
        <p className="learning-concept-sub">{flow.subtitle}</p>
      </div>
      <div className="learning-concept-track" role="group" aria-label="推演步骤">
        {flow.steps.map((item, i) => (
          <Button
            key={item.action}
            aria-label={`第 ${i + 1} 步：${item.action}`}
            aria-pressed={i === safeStep}
            onClick={() => setStep(i)}
          >
            {i + 1}
          </Button>
        ))}
      </div>
    </div>

    <div className="learning-concept-stage" aria-live="polite">
      <div className="learning-concept-step-title">
        <span className="learning-step-num">STEP {safeStep + 1}</span>
        <strong>{current.action}</strong>
      </div>
      <div className="learning-concept-lanes">
        {current.lanes.map(lane => (
          <div key={lane.label} className={`learning-lane is-${lane.tone ?? 'neutral'}`}>
            <span>{lane.label}</span>
            <strong>{lane.value}</strong>
          </div>
        ))}
      </div>
      <p className="learning-concept-why">{current.why}</p>
    </div>

    <div className="learning-concept-actions">
      <Button disabled={safeStep === 0} onClick={() => setStep(safeStep - 1)}>← 上一步</Button>
      <span>{safeStep + 1} / {flow.steps.length}</span>
      <Button disabled={safeStep === flow.steps.length - 1} onClick={() => setStep(safeStep + 1)}>下一步 →</Button>
    </div>
  </section>;
}
