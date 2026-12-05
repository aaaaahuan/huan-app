import type { LessonSeed } from '../course';

export const module3Cache: LessonSeed[] = [
  {
    id: 'cache-aside',
    module: '03 · 缓存与数据一致性',
    tag: 'Cache Aside',
    shortTitle: 'Cache Aside 旁路缓存',
    title: '数据库扛不住读流量：标准 Cache Aside 落地（真实 SQLite）',
    minutes: 15,
    kind: '真实实验',
    goal: '掌握后端最常用的旁路缓存模式，在真实 SQLite + Redis 中实现读命中、未命中回源与带 TTL 回填。',
    scenario: {
      title: '线上现场：爆款文章一分钟被刷 1 万次，数据库 QPS 飙红',
      problem: '文章内容几小时才改一次，却被成千上万用户反复读取。每次请求都直接查 SQL 数据库，连接池很快被打满。',
      impact: '读多写少的接口不加缓存，数据库会先于应用服务器崩溃。'
    },
    commands: [
      { cmd: 'GET cache:article:42', desc: '读请求第一站：先查 Redis 缓存' },
      { cmd: 'SELECT ... FROM articles', desc: '仅在 redis.Nil 未命中时回源数据库' },
      { cmd: 'SET cache:article:42 val EX 300', desc: '回源成功后带 TTL 写回缓存（兜底过期）' }
    ],
    body: `## 概念介绍：缓存为什么有效？

缓存之所以能极大降低数据库压力，底层依赖计算机科学的 **局部性原理（Locality of Reference）**：绝大多数互联网业务都符合二八定律——80% 的读流量集中在 20% 的热点数据（热门文章、爆款商品、活跃用户资料）上。

衡量缓存价值的核心指标是 **缓存命中率**：

\`\`\`text
命中率 = 命中 Redis 次数 / (命中次数 + 回源 DB 次数)
\`\`\`

如果某类数据几乎“写完只读一次”（例如历史归档订单详情），加缓存反而徒增一次网络 RTT 和内存开销。

## 四种主流缓存读写模式：为什么 90% 后端选 Cache Aside？

| 缓存模式 | 核心机制 | 适用场景与代价 |
| --- | --- | --- |
| **Cache Aside（旁路缓存）** | 业务代码自己管：读先查缓存、未命中查 DB 再回填；写先更 DB 再删缓存 | **业界最主流（Go 后端首选）**，架构直观、缓存可随时清空重建 |
| Read / Write Through | 应用只读写缓存层，由缓存组件内部同步代理读写 DB | 需专门存储中间件支持，Redis 原生不直接代写你的 SQL 表 |
| Write Behind（异步回写） | 写操作先写缓存立即返回，后台批量异步刷入 DB | 极高写吞吐（如点赞/计费缓冲），但缓存宕机有丢数据风险 |

## Cache Aside 标准读路径与 Go 落地要点

核心铁律：**数据库（本实验中的 SQLite）是唯一事实来源（Source of Truth），Redis 只是可随时丢弃重建的加速副本。**

\`\`\`text
请求 ──▶ 查 Redis ──(err == nil 命中)──▶ 直接返回（0 次 DB 查询）
            │
      (redis.Nil 未命中)
            ▼
        查 SQLite ──▶ 带 TTL 回填 Redis ──▶ 返回结果
\`\`\`

### 从实践出发的三个核心注意点
1. **所有缓存必须设合理 TTL**：防止冷数据永久沉淀吃爆内存，同时为极端删缓存失败提供最终一致的兜底窗口。
2. **回填缓存失败不应拖垮正常读取**：SQL 已经成功拿到权威数据，如果只是 \`rdb.Set\` 失败，应记告警日志并把 SQL 数据正常返回给用户，做到「缓存故障降级不影响可读」。
3. **Key 必须包含所有影响响应的维度**：若文章详情因语言（zh/en）、会员身份返回不同内容，Key 必须显式拼入这些维度（如 \`cache:article:42:zh\`），避免不同用户串数据。`,
    pitfalls: [
      {
        wrong: '回填缓存时偷懒传 `ttl = 0`（永不过期），导致历史冷文章永远留在 Redis 内存里。',
        right: '所有缓存副本都应设置合理 TTL（如几分钟到几小时），让冷数据自然淘汰。'
      },
      {
        wrong: '把 Redis 当成唯一数据库，缓存一旦清空或重启数据就彻底找不回来。',
        right: '缓存必须可从数据库重建；切勿把无法重建的业务事实仅存在缓存里。'
      }
    ],
    comparison: [
      { name: '直连数据库', strength: '数据永远最新、架构最简单', cost: '热点读流量直接冲击数据库，难以水平扩容' },
      { name: 'Cache Aside + DB', strength: '大幅削减读库压力，缓存可随时清空重建', cost: '引入缓存失效、穿透/击穿与短暂陈旧的维护成本' }
    ],
    imports: ['database/sql', '_ "modernc.org/sqlite"', 'errors', 'time'],
    example: `\t// 启动本实验专属 SQLite 作为权威数据库
\tdb, err := sql.Open("sqlite", "articles.db")
\tif err != nil {
\t\treturn err
\t}
\tdefer db.Close()
\tif _, err = db.Exec("CREATE TABLE articles(id INTEGER PRIMARY KEY, title TEXT); INSERT INTO articles VALUES(42, 'Redis 缓存实战')"); err != nil {
\t\treturn err
\t}

\tdbQueries := 0
\tgetArticle := func(id int) (string, error) {
\t\tkey := fmt.Sprintf("cache:article:%d", id)
\t\tif title, err := rdb.Get(ctx, key).Result(); err == nil {
\t\t\tfmt.Println("命中 Redis 缓存:", title)
\t\t\treturn title, nil
\t\t} else if !errors.Is(err, redis.Nil) {
\t\t\treturn "", err
\t\t}

\t\t// 正常未命中：回源 SQLite
\t\tdbQueries++
\t\tvar title string
\t\tif err := db.QueryRowContext(ctx, "SELECT title FROM articles WHERE id = ?", id).Scan(&title); err != nil {
\t\t\treturn "", err
\t\t}
\t\t// 回填缓存并设置 60 秒 TTL
\t\tif err := rdb.Set(ctx, key, title, 60*time.Second).Err(); err != nil {
\t\t\tfmt.Println("回填缓存失败（降级返回DB数据）:", err)
\t\t}
\t\tfmt.Println("未命中 -> 查询 SQLite 并回填:", title)
\t\treturn title, nil
\t}

\tfor i := 0; i < 5; i++ {
\t\tif _, err := getArticle(42); err != nil {
\t\t\treturn err
\t\t}
\t}
\tfmt.Println("5 次请求总计查询 SQLite 次数:", dbQueries)
\treturn rdb.Set(ctx, "metrics:db_queries", dbQueries, 0).Err()`,
    challenge: `\tdb, err := sql.Open("sqlite", "articles.db")
\tif err != nil {
\t\treturn err
\t}
\tdefer db.Close()
\tif _, err = db.Exec("CREATE TABLE articles(id INTEGER PRIMARY KEY, title TEXT); INSERT INTO articles VALUES(42, 'Redis 缓存实战')"); err != nil {
\t\treturn err
\t}

\tdbQueries := 0
\tgetArticle := func(id int) (string, error) {
\t\tkey := fmt.Sprintf("cache:article:%d", id)
\t\tif title, err := rdb.Get(ctx, key).Result(); err == nil {
\t\t\tfmt.Println("命中 Redis 缓存:", title)
\t\t\treturn title, nil
\t\t} else if !errors.Is(err, redis.Nil) {
\t\t\treturn "", err
\t\t}

\t\tdbQueries++
\t\tvar title string
\t\tif err := db.QueryRowContext(ctx, "SELECT title FROM articles WHERE id = ?", id).Scan(&title); err != nil {
\t\t\treturn "", err
\t\t}
\t\t// Bug：查完 SQLite 后忘了写回 Redis 缓存，导致 5 次请求查了 5 次库！
\t\t// TODO: 用 rdb.Set(ctx, key, title, 60*time.Second) 回填缓存
\t\t_ = time.Second
\t\tfmt.Println("查询 SQLite:", title)
\t\treturn title, nil
\t}

\tfor i := 0; i < 5; i++ {
\t\tif _, err := getArticle(42); err != nil {
\t\t\treturn err
\t\t}
\t}
\tfmt.Println("5 次请求总计查询 SQLite 次数:", dbQueries)
\treturn rdb.Set(ctx, "metrics:db_queries", dbQueries, 0).Err()`,
    solution: `\tdb, err := sql.Open("sqlite", "articles.db")
\tif err != nil {
\t\treturn err
\t}
\tdefer db.Close()
\tif _, err = db.Exec("CREATE TABLE articles(id INTEGER PRIMARY KEY, title TEXT); INSERT INTO articles VALUES(42, 'Redis 缓存实战')"); err != nil {
\t\treturn err
\t}

\tdbQueries := 0
\tgetArticle := func(id int) (string, error) {
\t\tkey := fmt.Sprintf("cache:article:%d", id)
\t\tif title, err := rdb.Get(ctx, key).Result(); err == nil {
\t\t\treturn title, nil
\t\t} else if !errors.Is(err, redis.Nil) {
\t\t\treturn "", err
\t\t}

\t\tdbQueries++
\t\tvar title string
\t\tif err := db.QueryRowContext(ctx, "SELECT title FROM articles WHERE id = ?", id).Scan(&title); err != nil {
\t\t\treturn "", err
\t\t}
\t\tif err := rdb.Set(ctx, key, title, 60*time.Second).Err(); err != nil {
\t\t\treturn "", err
\t\t}
\t\treturn title, nil
\t}

\tfor i := 0; i < 5; i++ {
\t\tif _, err := getArticle(42); err != nil {
\t\t\treturn err
\t\t}
\t}
\treturn rdb.Set(ctx, "metrics:db_queries", dbQueries, 0).Err()`,
    verify: `n, e1 := rdb.Get(ctx, "metrics:db_queries").Int()
expect("5 次读取仅回源 SQLite 1 次", e1 == nil && n == 1, fmt.Sprintf("db_queries=%d", n))
val, e2 := rdb.Get(ctx, "cache:article:42").Result()
expect("缓存内容与数据库一致", e2 == nil && val == "Redis 缓存实战", val)
ttl, e3 := rdb.TTL(ctx, "cache:article:42").Result()
expect("缓存副本带有界 TTL（≤ 60s）", e3 == nil && ttl > 0 && ttl <= 60*time.Second, fmt.Sprint(ttl))`,
    task: '补全未命中查库后的缓存回填（设置 60 秒 TTL），使 5 次连续读取只查询 1 次 SQLite。',
    hints: [
      '在 `QueryRowContext` 成功读出 `title` 后，调用 `rdb.Set(ctx, key, title, 60*time.Second).Err()`。',
      '确保过期时间大于 0 且不超过 60 秒，这样既能命中后续请求，又能通过 TTL 验收。'
    ],
    question: '在 Cache Aside 架构里，当文章详情接口支持中/英文双语返回时，缓存 Key 应该怎样设计？',
    options: [
      '统一用 cache:article:42，谁先查就存谁的语言',
      '将影响返回结果的语言维度拼进 Key，例如 cache:article:42:zh 与 cache:article:42:en',
      '不要缓存双语接口'
    ],
    answer: 1,
    explanation: '缓存 Key 必须完整覆盖所有影响响应内容的查询维度（语言、租户、端类型等），否则不同用户的请求会互相命中错误版本的数据。',
    source: 'https://redis.io/docs/latest/develop/use/patterns/',
    references: [
      { title: 'Redis 官方架构模式（Patterns）', note: '缓存、计数与限流等官方典型模式总览', url: 'https://redis.io/docs/latest/develop/use/patterns/' },
      { title: 'Redis 官方 Go 客户端指南', note: 'Cache Aside 中的 Context 与错误分支写法', url: 'https://redis.io/docs/latest/develop/clients/go/' }
    ]
  },
  {
    id: 'cache-invalidation',
    module: '03 · 缓存与数据一致性',
    tag: '缓存一致性',
    shortTitle: '缓存更新与数据一致性',
    title: '改了数据用户却看到旧版：缓存更新顺序与脏数据窗口',
    minutes: 20,
    kind: '真实实验',
    goal: '理解为什么业界默认选「先更 DB、再删缓存」，以及极端并发下脏数据的成因与兜底方案。',
    scenario: {
      title: '线上现场：编辑刚修完错别字，读者刷新了十遍还是旧标题',
      problem: '运营改完文章标题提交保存，数据库已经变成新版，但接口读出来的依然是旧缓存。更诡异的是，改成「先删缓存再更库」后，高并发下偶尔反而把旧数据重新写回了缓存！',
      impact: '缓存失效顺序搞错，轻则页面展示陈旧，重则引发价格、权限等严重业务错乱。'
    },
    commands: [
      { cmd: 'UPDATE ... (DB)', desc: '第一步：先提交权威数据库更新' },
      { cmd: 'DEL cache:article:42', desc: '第二步：再删除旧缓存（而不是覆盖写缓存）' },
      { cmd: 'TTL 兜底 + 失败重试', desc: '防止删缓存失败或极端并发回填导致永久脏数据' }
    ],
    body: `## 概念与原理：为什么双存储天生不存在“免费强一致”？

引入 Redis 后，同一份数据同时存在两个独立系统：**权威数据库（MySQL/SQLite）** 和 **缓存（Redis）**。它们之间没有跨系统的原生分布式事务——无论你先写哪一个，第二步都可能因为网络抖动、进程重启或并发穿插而产生时间差。

因此讨论缓存一致性，本质上是在分析**不同操作顺序下脏数据的触发概率、持续时间以及兜底成本**。

## 四种常见更新策略深度对比

| 策略 | 致命缺陷 / 真实表现 | 工程结论 |
| --- | --- | --- |
| ① 先更 DB，再更缓存 | 写请求 A→B 依次改库，但网络乱序导致缓存写入顺序变成 B→A，缓存**永久停在旧值 A**；且冷数据白白反复序列化 | **不推荐**（除非单写者串行流） |
| ② 先删缓存，再更 DB | 删完缓存到 SQL 提交前（耗时较长），并发读 B 极易查到旧 DB 并立刻写回缓存，**高频产生长期脏数据** | **不推荐** |
| ③ **先更 DB，再删缓存** | 懒加载省写成本；仅在极罕见的「慢读在更新前查库、却在删缓存后才回填」时才会脏读，概率极低 | **业界默认首选（Cache Aside 标准写法）** |
| ④ 订阅 Binlog 异步删缓存 | 由 Canal / Debezium 监听数据库变更日志，投递消息队列重试 \`DEL\`，解耦业务且保证删缓存最终成功 | **中大型系统高可靠进阶方案** |

## 底层细节：为什么「先更 DB，再删缓存」仍要补两道保险？

即使采用标准顺序，依然有两个工程窗口需要防御：
1. **删除缓存失败窗口**：SQL 已经提交成功，但紧接着的 \`rdb.Del\` 遭遇网络超时或进程被杀 → 缓存停在旧值直到过期。
   - **保险一**：缓存必设合理 **TTL**（限制最长陈旧窗口）；
   - **保险二**：删除失败时记入本地异步重试队列或 Outbox/Binlog 补偿重删。
2. **数据库主从复制延迟窗口**：如果写入走 MySQL 主库、删完缓存后读请求又去查了还没同步完的 MySQL 从库，读请求会把从库的旧数据写回缓存！
   - 解决：强实时读取走主库，或采用「写后短时（几百毫秒）路由主库 / 延迟双删」策略。

> **架构红线**：如果业务**一毫秒旧数据都不能容忍**（如账户余额扣减、实时风控封禁），正确做法是**直接读写权威数据库**，而不是在缓存上叠一堆复杂补丁去强求强一致。`,
    pitfalls: [
      {
        wrong: '更新数据库后忘记删缓存，指望等 1 小时 TTL 自然过期。',
        right: '写路径必须主动「先更 DB、再 DEL 缓存」，TTL 只是异常情况下的最后一道兜底。'
      },
      {
        wrong: '以为先更 DB 再删缓存就获得了强一致，把账户余额、扣库存核心判断也走缓存。',
        right: '强一致读写（资金、扣款、权限即时生效）应直接读写权威数据库，不要强行用旁路缓存。'
      }
    ],
    comparison: [],
    imports: ['database/sql', '_ "modernc.org/sqlite"', 'errors', 'time'],
    example: `\tdb, err := sql.Open("sqlite", "blog.db")
\tif err != nil {
\t\treturn err
\t}
\tdefer db.Close()
\tif _, err = db.Exec("CREATE TABLE articles(id INTEGER PRIMARY KEY, title TEXT); INSERT INTO articles VALUES(42, '初版标题')"); err != nil {
\t\treturn err
\t}

\tqueries := 0
\treadArticle := func() (string, error) {
\t\tif v, err := rdb.Get(ctx, "cache:article:42").Result(); err == nil {
\t\t\treturn v, nil
\t\t} else if !errors.Is(err, redis.Nil) {
\t\t\treturn "", err
\t\t}
\t\tqueries++
\t\tvar title string
\t\tif err := db.QueryRowContext(ctx, "SELECT title FROM articles WHERE id = 42").Scan(&title); err != nil {
\t\t\treturn "", err
\t\t}
\t\treturn title, rdb.Set(ctx, "cache:article:42", title, 60*time.Second).Err()
\t}

\t// 1) 首次读取：回源 SQLite，缓存「初版标题」
\tv1, err := readArticle()
\tif err != nil {
\t\treturn err
\t}
\tfmt.Println("更新前读取:", v1)

\t// 2) 编辑更新文章：先提交 SQLite，再删除旧缓存
\tif _, err = db.ExecContext(ctx, "UPDATE articles SET title = ? WHERE id = 42", "修订后新版标题"); err != nil {
\t\treturn err
\t}
\tif err = rdb.Del(ctx, "cache:article:42").Err(); err != nil {
\t\treturn err
\t}

\t// 3) 更新后读取：缓存已失效，自动回源拿新版并重建缓存
\tv2, err := readArticle()
\tif err != nil {
\t\treturn err
\t}
\tfmt.Println("更新后读取:", v2, "累计查库次数:", queries)
\tif err := rdb.Set(ctx, "audit:after_update", v2, 0).Err(); err != nil {
\t\treturn err
\t}
\treturn rdb.Set(ctx, "audit:queries", queries, 0).Err()`,
    challenge: `\tdb, err := sql.Open("sqlite", "blog.db")
\tif err != nil {
\t\treturn err
\t}
\tdefer db.Close()
\tif _, err = db.Exec("CREATE TABLE articles(id INTEGER PRIMARY KEY, title TEXT); INSERT INTO articles VALUES(42, '初版标题')"); err != nil {
\t\treturn err
\t}

\tqueries := 0
\treadArticle := func() (string, error) {
\t\tif v, err := rdb.Get(ctx, "cache:article:42").Result(); err == nil {
\t\t\treturn v, nil
\t\t} else if !errors.Is(err, redis.Nil) {
\t\t\treturn "", err
\t\t}
\t\tqueries++
\t\tvar title string
\t\tif err := db.QueryRowContext(ctx, "SELECT title FROM articles WHERE id = 42").Scan(&title); err != nil {
\t\t\treturn "", err
\t\t}
\t\treturn title, rdb.Set(ctx, "cache:article:42", title, 60*time.Second).Err()
\t}

\tv1, err := readArticle()
\tif err != nil {
\t\treturn err
\t}
\tfmt.Println("更新前读取:", v1)

\t// Bug：下面只更新了 SQLite，却没有删除旧缓存 cache:article:42！
\t// 结果编辑保存完，下一次读取依然命中「初版标题」。
\tif _, err = db.ExecContext(ctx, "UPDATE articles SET title = ? WHERE id = 42", "修订后新版标题"); err != nil {
\t\treturn err
\t}
\t// TODO: 数据库提交成功后，立即删除旧缓存 cache:article:42

\tv2, err := readArticle()
\tif err != nil {
\t\treturn err
\t}
\tfmt.Println("更新后读取:", v2, "累计查库次数:", queries)
\tif err := rdb.Set(ctx, "audit:after_update", v2, 0).Err(); err != nil {
\t\treturn err
\t}
\treturn rdb.Set(ctx, "audit:queries", queries, 0).Err()`,
    solution: `\tdb, err := sql.Open("sqlite", "blog.db")
\tif err != nil {
\t\treturn err
\t}
\tdefer db.Close()
\tif _, err = db.Exec("CREATE TABLE articles(id INTEGER PRIMARY KEY, title TEXT); INSERT INTO articles VALUES(42, '初版标题')"); err != nil {
\t\treturn err
\t}

\tqueries := 0
\treadArticle := func() (string, error) {
\t\tif v, err := rdb.Get(ctx, "cache:article:42").Result(); err == nil {
\t\t\treturn v, nil
\t\t} else if !errors.Is(err, redis.Nil) {
\t\t\treturn "", err
\t\t}
\t\tqueries++
\t\tvar title string
\t\tif err := db.QueryRowContext(ctx, "SELECT title FROM articles WHERE id = 42").Scan(&title); err != nil {
\t\t\treturn "", err
\t\t}
\t\treturn title, rdb.Set(ctx, "cache:article:42", title, 60*time.Second).Err()
\t}

\tif _, err := readArticle(); err != nil {
\t\treturn err
\t}
\tif _, err = db.ExecContext(ctx, "UPDATE articles SET title = ? WHERE id = 42", "修订后新版标题"); err != nil {
\t\treturn err
\t}
\tif err = rdb.Del(ctx, "cache:article:42").Err(); err != nil {
\t\treturn err
\t}
\tv2, err := readArticle()
\tif err != nil {
\t\treturn err
\t}
\tfmt.Println("更新后读取:", v2, "累计查库次数:", queries)
\tif err := rdb.Set(ctx, "audit:after_update", v2, 0).Err(); err != nil {
\t\treturn err
\t}
\treturn rdb.Set(ctx, "audit:queries", queries, 0).Err()`,
    verify: `v, e1 := rdb.Get(ctx, "audit:after_update").Result()
expect("更新后立即读到「修订后新版标题」", e1 == nil && v == "修订后新版标题", v)
q, e2 := rdb.Get(ctx, "audit:queries").Int()
expect("首次加载与更新后重建共回源 2 次", e2 == nil && q == 2, fmt.Sprint(q))
c, e3 := rdb.Get(ctx, "cache:article:42").Result()
expect("Redis 中已重建为新版缓存", e3 == nil && c == "修订后新版标题", c)`,
    task: '在更新 SQLite 成功后补上缓存删除（rdb.Del），消除更新后依然读到旧标题的脏数据问题。',
    hints: [
      '在 `db.ExecContext(..., "UPDATE articles ...")` 成功之后，增加 `if err = rdb.Del(ctx, "cache:article:42").Err(); err != nil { return err }`。',
      '删完后不要急着手动 `SET`，让下一次 `readArticle()` 懒加载重建缓存即可。'
    ],
    question: '为什么高并发写场景下，「先删缓存，再更新数据库」比「先更新数据库，再删缓存」更容易产生脏数据？',
    options: [
      '因为 DEL 命令比 UPDATE 慢',
      '删缓存后到 DB 提交前的窗口里，并发读请求很容易查到旧 DB 并立刻写回缓存',
      'Redis 不允许在 SQL 更新前调用 DEL'
    ],
    answer: 1,
    explanation: '数据库写操作耗时远大于读操作。先删缓存后，大量并发读会在写库完成前瞬间击中旧 DB 并把旧值重新回填进缓存，导致长期脏数据。',
    source: 'https://redis.io/docs/latest/develop/use/patterns/',
    references: [
      { title: 'Redis 官方架构模式（Patterns）', note: 'Cache Aside 读/写失效与 TTL 兜底原则', url: 'https://redis.io/docs/latest/develop/use/patterns/' },
      { title: 'Redis 内存淘汰与过期官方参考', note: 'TTL 过期边界与缓存副本生命周期', url: 'https://redis.io/docs/latest/develop/reference/eviction/' }
    ]
  },
  {
    id: 'cache-disasters',
    module: '03 · 缓存与数据一致性',
    tag: '穿透 / 击穿 / 雪崩',
    shortTitle: '穿透、击穿与雪崩防护',
    title: '缓存穿透、击穿与雪崩：一次搞定三大生产事故',
    minutes: 20,
    kind: '真实实验',
    goal: '分清三种缓存灾难的触发原因，实战落地负缓存防穿透、并发合并防击穿与随机 TTL 抖动防雪崩。',
    scenario: {
      title: '线上现场：三类看似相同的“数据库被打挂”，其实病因完全不同',
      problem: '① 爬虫高频请求不存在的 `id=999999`，每次都穿透查库；② 顶流热点文章刚过期，500 个并发请求同时回源查同一条 SQL；③ 凌晨 0 点批量预热的 5000 个缓存同时到期。',
      impact: '如果把三者混为一谈只用同一招（例如只加随机 TTL），单点热点击穿和恶意穿透照样打爆数据库。'
    },
    commands: [
      { cmd: 'SET missing:999 "__NULL__" EX 15', desc: '防穿透：对不存在的数据缓存短 TTL 哨兵值' },
      { cmd: '并发合并 (Singleflight / Mutex)', desc: '防击穿：同一热点 Key 的 N 个并发未命中只放 1 个回源' },
      { cmd: 'baseTTL + rand(0..jitter)', desc: '防雪崩：打散批量 Key 的过期时间，避免集体同时到期' }
    ],
    body: `## 概念全景：一张表分清三大缓存灾难

很多后端新人把“数据库被缓存流量打挂”笼统叫成雪崩，但其实三种灾难的**触发机制与根治方案完全不同**：

| 事故类型 | 触发特征 | 核心防护手段 |
| --- | --- | --- |
| **缓存穿透** | 查询**数据库里根本不存在**的 ID，缓存永远不命中 | ① 入口参数校验（拦负数/非法格式）；② **短 TTL 负缓存**（存 \`__NULL__\`）；③ **布隆过滤器** |
| **缓存击穿** | **单个超级热点 Key** 过期瞬间，海量并发同时回源 | ① 进程内 **Singleflight / 互斥双检合并**；② 跨实例互斥重建锁；③ **逻辑过期 + 后台异步续期** |
| **缓存雪崩** | **大批不同 Key 同秒过期** 或 Redis 实例整体故障 | ① **TTL 加随机抖动（Jitter）**；② 多级缓存（本地 + Redis）与主从哨兵高可用；③ 回源限流熔断 |

## 底层原理深挖：三个高阶武器是怎么工作的？

### 1. 防穿透进阶：布隆过滤器（Bloom Filter）原理
如果攻击者每次都换一个随机不存在的 ID（\`id=100001, 100002, ...\`），单靠负缓存会被塞满大量垃圾键。此时可在 Redis 前加一层**布隆过滤器**：
- **结构**：一个超长二进制位数组 + \`k\` 个独立哈希函数；
- **写入**：把合法 ID 分别算出 \`k\` 个哈希位全部置 \`1\`；
- **查询**：检查待查 ID 对应的 \`k\` 个位——**只要有任意一位是 \`0\`，说明该 ID 100% 不存在（直接拦截！）**；若全为 \`1\`，说明“大概率存在”（存在极小哈希碰撞误判率，放行查一次库即可）。
- **注意点**：标准布隆过滤器**不支持直接删除**（把某位置 0 可能误伤其他共享该位的元素）；生产中可使用 Redis Bloom 模块（\`BF.ADD / BF.EXISTS\`）或在应用层维护。

### 2. 防击穿核心：Singleflight / 双检锁合并原理
当 500 个协程同时遇到 \`item:1\` 过期未命中：
1. 只有一个协程拿到锁（或 \`golang.org/x/sync/singleflight\` 的执行权）去查 SQLite 并回填 Redis；
2. 其余 499 个协程阻塞等待，拿到锁后**必须执行第二次 \`rdb.Get\`（Double-Check 双检）**——此时缓存已被第一个协程填好，直接命中返回，DB 压力从 500 降为 **1**！
3. 对于顶流热搜/秒杀首页，还常用**逻辑过期**：Key 在 Redis 永不过期，值里附带逻辑过期时间；读到已过期的旧值时先立刻把旧值返回给用户（零卡顿），同时异步起一个协程抢锁去刷新！

### 3. 防雪崩要点：TTL 抖动 + 故障隔离
批量预热 5000 个商品时，把固定 \`300s\` 改成 \`300s + rand(0, 60s)\` 把过期尖峰铺平。**切记：随机 TTL 只防雪崩，防不了单点热点击穿！**

## 实践注意点
- **负缓存必须用明确哨兵值（如 \`__NULL__\`）**与合法空字符串区分，且只设极短 TTL（如 10~30s），当数据后续真的被创建时记得主动 \`DEL\` 清理负缓存。`,
    pitfalls: [
      {
        wrong: '给缓存统一加了随机 TTL，就以为单点热点击穿也解决了。',
        right: '随机 TTL 只打散多个 Key 的到期时刻；单个爆款 Key 到点那一刻仍会涌来几百个并发，必须用并发合并（Singleflight/锁）收口。'
      },
      {
        wrong: '负缓存设了 24 小时 TTL，结果运营刚上架新商品，用户整整一天都看到 404。',
        right: '负缓存只应设极短 TTL（几秒到几十秒），并在数据新建成功时删除对应负缓存键。'
      }
    ],
    comparison: [],
    imports: ['database/sql', '_ "modernc.org/sqlite"', 'errors', 'sync', 'time'],
    example: `\tdb, err := sql.Open("sqlite", "shop.db")
\tif err != nil {
\t\treturn err
\t}
\tdefer db.Close()
\tif _, err = db.Exec("CREATE TABLE items(id INTEGER PRIMARY KEY, name TEXT); INSERT INTO items VALUES(1, '爆款机械键盘')"); err != nil {
\t\treturn err
\t}

\t// 1) 防穿透：对不存在的 item:999 写入短 TTL 负缓存，连续 5 次请求只查 1 次库
\tmissQueries := 0
\tfor i := 0; i < 5; i++ {
\t\tv, err := rdb.Get(ctx, "item:999").Result()
\t\tif errors.Is(err, redis.Nil) {
\t\t\tmissQueries++
\t\t\tvar name string
\t\t\tif qErr := db.QueryRowContext(ctx, "SELECT name FROM items WHERE id = 999").Scan(&name); errors.Is(qErr, sql.ErrNoRows) {
\t\t\t\tif err := rdb.Set(ctx, "item:999", "__NULL__", 15*time.Second).Err(); err != nil {
\t\t\t\t\treturn err
\t\t\t\t}
\t\t\t}
\t\t} else if err != nil {
\t\t\treturn err
\t\t} else {
\t\t\tfmt.Println("负缓存拦截穿透:", v)
\t\t}
\t}

\t// 2) 防击穿：10 个并发 goroutine 同时读未命中的爆款 item:1，用互斥锁双检合并成 1 次查库
\tvar mu sync.Mutex
\thotQueries := 0
\tvar wg sync.WaitGroup
\tfor i := 0; i < 10; i++ {
\t\twg.Add(1)
\t\tgo func() {
\t\t\tdefer wg.Done()
\t\t\tif _, err := rdb.Get(ctx, "item:1").Result(); err == nil {
\t\t\t\treturn
\t\t\t}
\t\t\tmu.Lock()
\t\t\tdefer mu.Unlock()
\t\t\t// 双检：拿到锁后再查一次缓存，前面的人可能已经回填好了！
\t\t\tif _, err := rdb.Get(ctx, "item:1").Result(); err == nil {
\t\t\t\treturn
\t\t\t}
\t\t\thotQueries++
\t\t\tvar name string
\t\t\tif err := db.QueryRowContext(ctx, "SELECT name FROM items WHERE id = 1").Scan(&name); err == nil {
\t\t\t\t_ = rdb.Set(ctx, "item:1", name, 60*time.Second).Err()
\t\t\t}
\t\t}()
\t}
\twg.Wait()

\t// 3) 防雪崩：批量写入时给 TTL 增加错峰抖动（30s + i*7s）
\tfor i := 1; i <= 3; i++ {
\t\tkey := fmt.Sprintf("batch:item:%d", i)
\t\tttl := time.Duration(30+i*7) * time.Second
\t\tif err := rdb.Set(ctx, key, "ok", ttl).Err(); err != nil {
\t\t\treturn err
\t\t}
\t}
\tfmt.Printf("穿透查库=%d次, 10并发热点查库=%d次\\n", missQueries, hotQueries)
\tif err := rdb.Set(ctx, "audit:miss_queries", missQueries, 0).Err(); err != nil {
\t\treturn err
\t}
\treturn rdb.Set(ctx, "audit:hot_queries", hotQueries, 0).Err()`,
    challenge: `\tdb, err := sql.Open("sqlite", "shop.db")
\tif err != nil {
\t\treturn err
\t}
\tdefer db.Close()
\tif _, err = db.Exec("CREATE TABLE items(id INTEGER PRIMARY KEY, name TEXT); INSERT INTO items VALUES(1, '爆款机械键盘')"); err != nil {
\t\treturn err
\t}

\t// Bug 1（穿透）：查不到 item:999 后没写短 TTL 负缓存，5 次请求全穿透查了 5 次库！
\tmissQueries := 0
\tfor i := 0; i < 5; i++ {
\t\t_, err := rdb.Get(ctx, "item:999").Result()
\t\tif errors.Is(err, redis.Nil) {
\t\t\tmissQueries++
\t\t\tvar name string
\t\t\tif qErr := db.QueryRowContext(ctx, "SELECT name FROM items WHERE id = 999").Scan(&name); errors.Is(qErr, sql.ErrNoRows) {
\t\t\t\t// TODO: 写入负缓存 item:999 = "__NULL__"，设置 15*time.Second TTL
\t\t\t}
\t\t}
\t}

\t// Bug 2（击穿）：10 个并发 goroutine 未做双检加锁合并，导致同时去查了多次库！
\tvar mu sync.Mutex
\thotQueries := 0
\tvar wg sync.WaitGroup
\tfor i := 0; i < 10; i++ {
\t\twg.Add(1)
\t\tgo func() {
\t\t\tdefer wg.Done()
\t\t\tif _, err := rdb.Get(ctx, "item:1").Result(); err == nil {
\t\t\t\treturn
\t\t\t}
\t\t\t// TODO: 加 mu.Lock()/defer mu.Unlock()，并在锁内再次 Get("item:1") 双检！
\t\t\t_ = &mu
\t\t\tvar name string
\t\t\tif err := db.QueryRowContext(ctx, "SELECT name FROM items WHERE id = 1").Scan(&name); err == nil {
\t\t\t\tmu.Lock()
\t\t\t\thotQueries++
\t\t\t\tmu.Unlock()
\t\t\t\t_ = rdb.Set(ctx, "item:1", name, 60*time.Second).Err()
\t\t\t}
\t\t}()
\t}
\twg.Wait()

\t// Bug 3（雪崩）：批量 Key 使用了完全相同的 30s TTL，没有错峰抖动！
\tfor i := 1; i <= 3; i++ {
\t\tkey := fmt.Sprintf("batch:item:%d", i)
\t\t// TODO: 给不同 Key 加上错峰抖动，例如 time.Duration(30+i*7)*time.Second
\t\tif err := rdb.Set(ctx, key, "ok", 30*time.Second).Err(); err != nil {
\t\t\treturn err
\t\t}
\t}
\tfmt.Printf("穿透查库=%d次, 10并发热点查库=%d次\\n", missQueries, hotQueries)
\tif err := rdb.Set(ctx, "audit:miss_queries", missQueries, 0).Err(); err != nil {
\t\treturn err
\t}
\treturn rdb.Set(ctx, "audit:hot_queries", hotQueries, 0).Err()`,
    solution: `\tdb, err := sql.Open("sqlite", "shop.db")
\tif err != nil {
\t\treturn err
\t}
\tdefer db.Close()
\tif _, err = db.Exec("CREATE TABLE items(id INTEGER PRIMARY KEY, name TEXT); INSERT INTO items VALUES(1, '爆款机械键盘')"); err != nil {
\t\treturn err
\t}

\tmissQueries := 0
\tfor i := 0; i < 5; i++ {
\t\t_, err := rdb.Get(ctx, "item:999").Result()
\t\tif errors.Is(err, redis.Nil) {
\t\t\tmissQueries++
\t\t\tvar name string
\t\t\tif qErr := db.QueryRowContext(ctx, "SELECT name FROM items WHERE id = 999").Scan(&name); errors.Is(qErr, sql.ErrNoRows) {
\t\t\t\tif err := rdb.Set(ctx, "item:999", "__NULL__", 15*time.Second).Err(); err != nil {
\t\t\t\t\treturn err
\t\t\t\t}
\t\t\t}
\t\t}
\t}

\tvar mu sync.Mutex
\thotQueries := 0
\tvar wg sync.WaitGroup
\tfor i := 0; i < 10; i++ {
\t\twg.Add(1)
\t\tgo func() {
\t\t\tdefer wg.Done()
\t\t\tif _, err := rdb.Get(ctx, "item:1").Result(); err == nil {
\t\t\t\treturn
\t\t\t}
\t\t\tmu.Lock()
\t\t\tdefer mu.Unlock()
\t\t\tif _, err := rdb.Get(ctx, "item:1").Result(); err == nil {
\t\t\t\treturn
\t\t\t}
\t\t\thotQueries++
\t\t\tvar name string
\t\t\tif err := db.QueryRowContext(ctx, "SELECT name FROM items WHERE id = 1").Scan(&name); err == nil {
\t\t\t\t_ = rdb.Set(ctx, "item:1", name, 60*time.Second).Err()
\t\t\t}
\t\t}()
\t}
\twg.Wait()

\tfor i := 1; i <= 3; i++ {
\t\tkey := fmt.Sprintf("batch:item:%d", i)
\t\tif err := rdb.Set(ctx, key, "ok", time.Duration(30+i*7)*time.Second).Err(); err != nil {
\t\t\treturn err
\t\t}
\t}
\tif err := rdb.Set(ctx, "audit:miss_queries", missQueries, 0).Err(); err != nil {
\t\treturn err
\t}
\treturn rdb.Set(ctx, "audit:hot_queries", hotQueries, 0).Err()`,
    verify: `mq, e1 := rdb.Get(ctx, "audit:miss_queries").Int()
ttl, e2 := rdb.TTL(ctx, "item:999").Result()
expect("防穿透：5 次查不存在 ID 合并为 1 次查库且负缓存带短 TTL", e1 == nil && mq == 1 && e2 == nil && ttl > 0 && ttl <= 15*time.Second, fmt.Sprintf("miss_queries=%d ttl=%v", mq, ttl))
hq, e3 := rdb.Get(ctx, "audit:hot_queries").Int()
expect("防击穿：10 并发热点读合并为 1 次回源", e3 == nil && hq == 1, fmt.Sprintf("hot_queries=%d", hq))
t1, _ := rdb.TTL(ctx, "batch:item:1").Result()
t3, _ := rdb.TTL(ctx, "batch:item:3").Result()
expect("防雪崩：批量 Key 过期时间错开（TTL 差异 ≥ 5s）", t3-t1 >= 5*time.Second || t1-t3 >= 5*time.Second, fmt.Sprintf("t1=%v t3=%v", t1, t3))`,
    task: '一次性补齐三大防线：① 写入 15 秒负缓存防穿透；② 加锁双检将 10 并发热点回源合并为 1 次防击穿；③ 为批量 Key 增加错峰 TTL 抖动防雪崩。',
    hints: [
      '防穿透：在 `sql.ErrNoRows` 分支写入 `rdb.Set(ctx, "item:999", "__NULL__", 15*time.Second)`。',
      '防击穿：将 `mu.Lock(); defer mu.Unlock()` 移到查 SQL 之前，并在锁内再次 `rdb.Get(ctx, "item:1")` 如果已命中直接 `return`。',
      '防雪崩：把 `30*time.Second` 改成 `time.Duration(30+i*7) * time.Second` 让各 Key 到期时间分散。'
    ],
    question: '某爆款商品缓存过期瞬间，1000 个用户同时请求该商品导致数据库 CPU 飙升，这种现象叫什么、最直接的缓解手段是？',
    options: [
      '缓存雪崩，给所有 Key 加随机 TTL 就能彻底解决',
      '缓存击穿，应采用并发回源合并（Singleflight / 互斥重建）或热点异步续期',
      '缓存穿透，给这个爆款商品写入负缓存'
    ],
    answer: 1,
    explanation: '单点热点 Key 失效引发集中并发回源属于「缓存击穿」。随机 TTL 只能分散不同 Key 的过期时间，对单个爆款无效；需要用 Singleflight / 互斥重建把并发回源收口成 1 次。',
    source: 'https://redis.io/docs/latest/develop/use/patterns/',
    references: [
      { title: 'Redis Bloom Filter 官方文档', note: '布隆过滤器原理、误判率与防穿透应用', url: 'https://redis.io/docs/latest/develop/data-types/probabilistic/bloom-filter/' },
      { title: 'Redis 官方架构模式（Patterns）', note: '缓存防护与并发控制常见模式', url: 'https://redis.io/docs/latest/develop/use/patterns/' }
    ]
  }
];
