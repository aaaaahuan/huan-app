import type { LessonSeed } from '../course';

export const module1Basics: LessonSeed[] = [
  {
    id: 'shared-state',
    module: '01 · 接入与容错',
    tag: '状态共享',
    shortTitle: '跨实例共享与 Key 规范',
    title: '多实例状态割裂：什么时候该引入 Redis？',
    minutes: 15,
    kind: '真实实验',
    goal: '搞清进程内存、数据库与 Redis 的职责边界，掌握生产级 Key 命名规范。',
    scenario: {
      title: '线上现场：刷新页面，登录态和配置一会儿有一会儿没',
      problem: '项目从 1 台 Go 服务器扩容到 2 台后，用户登录或修改功能开关，落在实例 A 上写进了内存 map，下一次请求被负载均衡转发到实例 B，读出来全是空的。',
      impact: '进程内 map 无法跨实例共享，且 Go 原生 map 并发读写直接 panic 导致服务崩溃。'
    },
    commands: [
      { cmd: 'SET key value', desc: '写入字符串键值（覆盖原值）' },
      { cmd: 'GET key', desc: '按完整键名 O(1) 读取值' },
      { cmd: 'EXISTS key', desc: '检查键是否存在（返回 1 或 0）' },
      { cmd: 'DEL key', desc: '删除指定键，返回实际删除数量' }
    ],
    body: `## 概念介绍：Redis 到底是什么？

**Redis（Remote Dictionary Server）** 是一个基于内存、支持持久化的**独立数据结构服务**。很多初学者把它简单等同于“远程版 HashMap”，其实只说对了一半：它确实以键值对（Key-Value）组织数据，但它的 Value 不只是字符串，而是原生支持 String、Hash、Set、ZSet、List、Stream、Bitmap、HyperLogLog 等丰富数据结构，且能在服务端直接完成自增、集合交集、范围排名等原子运算。

## 为什么多实例一上线，本地 map 就撑不住了？

每个 Go 进程都拥有独立的虚拟内存地址空间。给本地 \`map\` 加 \`sync.RWMutex\` 只能防止**同一进程内**的 goroutine 并发写崩溃，无法让实例 A 和实例 B 看到同一份数据；而且只要发版重启，进程内存全部清零。

引入 Redis 后，状态从「进程内变量」转移到「独立共享服务边界」：

\`\`\`text
实例 A ── SET cfg:feature:dark_mode "on" ──┐
                                           ├──▶ Redis 进程（独立内存空间）
实例 B ── GET cfg:feature:dark_mode ───────┘
\`\`\`

## 底层原理：Redis 里的一条键值对长什么样？

Redis 内部维护着一张**全局哈希表（\`dict\`）**，把所有 Key 映射到对应的值对象。每个值都被封装在一个 **\`redisObject\`（16 字节对象头）** 中：

\`\`\`text
全局哈希表 (dict)
  Key: "cfg:feature:dark_mode" (SDS)
   └──▶ redisObject {
          type:     REDIS_STRING        // 对外逻辑类型（String / Hash / Set / ZSet...）
          encoding: OBJ_ENCODING_EMBSTR // 底层实际编码（随数据长度和版本动态变化）
          lru:      24 bit              // 最近访问时间或频率（用于 LRU/LFU 淘汰）
          ptr:      ──▶ 实际数据缓冲区 "on"
        }
\`\`\`

这个设计直接决定了 Redis 的三个核心特性：
1. **按完整 Key 查找是 O(1)**：直接哈希定位外层字典，速度几乎不随总 Key 数增长而变慢。
2. **强类型校验（\`WRONGTYPE\`）**：每个键都带着 \`type\` 标签。如果 \`article:42\` 已经存成 String，再对它执行 \`HSET article:42 title hi\` 会立刻报错 \`WRONGTYPE Operation against a key holding the wrong kind of value\`。
3. **只有按 Key 定位，没有“表结构”和“二级索引”**：Redis 不会替你做 \`WHERE author = 'huan'\` 这种任意字段过滤——需要按什么维度查，就得按什么维度设计 Key 或辅助索引。

## 常用写法对照（redis-cli vs Go）

| 操作 | redis-cli 写法 | go-redis 写法 |
| --- | --- | --- |
| 写入键值 | \`SET cfg:feature:dark_mode on\` | \`rdb.Set(ctx, "cfg:feature:dark_mode", "on", 0).Err()\` |
| 读取键值 | \`GET cfg:feature:dark_mode\` | \`val, err := rdb.Get(ctx, "cfg:feature:dark_mode").Result()\` |
| 检查存在 | \`EXISTS cfg:feature:dark_mode\` | \`n, err := rdb.Exists(ctx, "cfg:feature:dark_mode").Result()\` |
| 删除键 | \`DEL cfg:feature:legacy_banner\` | \`rdb.Del(ctx, "cfg:feature:legacy_banner").Err()\` |
| 查看类型 | \`TYPE cfg:feature:dark_mode\` | \`t, err := rdb.Type(ctx, "cfg:feature:dark_mode").Result()\` |

## 从实践出发：生产级 Key 命名与边界注意点

Redis 所有 Key 共享同一个扁平命名空间。后端团队统一采用 **冒号分层命名**：

\`\`\`text
业务域:实体:唯一ID:属性
例如：
  cfg:feature:dark_mode        （全局功能开关）
  user:1001:profile            （单个用户资料）
  article:42:views             （单篇文章阅读量）
\`\`\`

**三个实用注意点**：
- **删除用 \`DEL\`，不要写空串 \`""\`**：把值设成 \`""\` 时键依然占内存且 \`EXISTS\` 返回 \`1\`，下线数据必须显式删除或靠 TTL 过期。
- **Key 不要过长也不要过短**：太短（如 \`a:1\`）上线半年没人看得懂；太长（几百字节）在千万级 Key 下会显著浪费内存。
- **别把一切都塞进 Redis**：请求内临时查表留在 Go 进程内存（纳秒级、零网络）；强事务/复杂关联查询留在 SQL 数据库；需要**跨实例共享 + 高频低延迟 + 服务端原子结构操作**的数据才交给 Redis。`,
    pitfalls: [
      {
        wrong: '用短且无前缀的键名（如 "42"、"config"），不同业务模块上线后互相覆盖数据。',
        right: '统一使用「业务:实体:ID」分层命名，并在团队内约定每个前缀对应的值类型。'
      },
      {
        wrong: '觉得 Redis 在内存里就一定比本地变量快，把只读小配置高频逐条走网络查 Redis。',
        right: '访问 Redis 有网络往返（RTT）和序列化开销；纯进程内临时计算留给本地内存，需要跨实例共享再走 Redis。'
      }
    ],
    comparison: [
      { name: 'Go 本地 Map', strength: '零网络延迟、纳秒级访问，适合进程内临时状态', cost: '重启丢失、跨实例不共享、并发写需加锁' },
      { name: 'Redis', strength: '跨实例共享、丰富数据结构与服务端原子操作', cost: '有网络往返成本，需考虑连接超时与内存预算' },
      { name: 'SQL 数据库', strength: '强事务、外键约束、多条件索引查询与可靠持久化', cost: '高并发热点读写时磁盘 I/O 与锁竞争压力大' }
    ],
    imports: [],
    example: `\t// 模拟实例 A：按「业务:实体:ID」规范写入共享配置与待清理旧键
\tif err := rdb.Set(ctx, "cfg:feature:dark_mode", "on", 0).Err(); err != nil {
\t\treturn err
\t}
\tif err := rdb.Set(ctx, "cfg:feature:legacy_banner", "on", 0).Err(); err != nil {
\t\treturn err
\t}
\t// 下线旧开关并清理键
\tif err := rdb.Del(ctx, "cfg:feature:legacy_banner").Err(); err != nil {
\t\treturn err
\t}

\t// 模拟实例 B：读取共享配置并确认状态
\tmode, err := rdb.Get(ctx, "cfg:feature:dark_mode").Result()
\tif err != nil {
\t\treturn err
\t}
\tfmt.Println("实例 B 读到共享开关 dark_mode =", mode)
\treturn nil`,
    challenge: `\t// 场景：上线暗黑模式开关，同时彻底下线旧开关 legacy_banner。
\t// 当前代码有两处线上问题：
\t// 1) 新开关写在了裸键 "dark_mode" 上，不符合命名规范（应为 "cfg:feature:dark_mode"）
\t// 2) 下线旧开关时误把值改成 "" 而不是删除键，导致 EXISTS 仍然认为开关存在
\tif err := rdb.Set(ctx, "dark_mode", "on", 0).Err(); err != nil {
\t\treturn err
\t}
\tif err := rdb.Set(ctx, "cfg:feature:legacy_banner", "on", 0).Err(); err != nil {
\t\treturn err
\t}
\t// TODO: 用 Del 删除旧开关，而不是把值设为空字符串
\tif err := rdb.Set(ctx, "cfg:feature:legacy_banner", "", 0).Err(); err != nil {
\t\treturn err
\t}

\tfmt.Println("已完成配置变更")
\treturn nil`,
    solution: `\tif err := rdb.Set(ctx, "cfg:feature:dark_mode", "on", 0).Err(); err != nil {
\t\treturn err
\t}
\tif err := rdb.Set(ctx, "cfg:feature:legacy_banner", "on", 0).Err(); err != nil {
\t\treturn err
\t}
\tif err := rdb.Del(ctx, "cfg:feature:legacy_banner").Err(); err != nil {
\t\treturn err
\t}

\tmode, err := rdb.Get(ctx, "cfg:feature:dark_mode").Result()
\tif err != nil {
\t\treturn err
\t}
\tfmt.Println("实例 B 读到共享开关 dark_mode =", mode)
\treturn nil`,
    verify: `v, err := rdb.Get(ctx, "cfg:feature:dark_mode").Result()
expect("使用规范键名 cfg:feature:dark_mode 写入 on", err == nil && v == "on", fmt.Sprintf("value=%q err=%v", v, err))
legacy, err2 := rdb.Exists(ctx, "cfg:feature:legacy_banner").Result()
expect("旧开关已彻底删除（EXISTS=0）", err2 == nil && legacy == 0, fmt.Sprintf("exists=%d", legacy))`,
    task: '修复两处线上隐患：① 将开关写入规范键名 cfg:feature:dark_mode；② 用 DEL 彻底删除已下线的 cfg:feature:legacy_banner。',
    hints: [
      '把第一行 rdb.Set 中的键名从 "dark_mode" 改为 "cfg:feature:dark_mode"。',
      '设为空字符串 "" 键依然存在（EXISTS 返回 1），应调用 rdb.Del(ctx, "cfg:feature:legacy_banner").Err() 删除它。'
    ],
    question: '服务部署了 3 个 Go 实例，在代码里用 sync.RWMutex 保护一个全局 map 存用户登录态，为什么用户还是会频繁掉登录？',
    options: [
      'sync.RWMutex 性能太差导致超时',
      '互斥锁只能同步单个进程内的 goroutine，3 个实例各自拥有独立内存，状态不共享',
      'Go 的 map 最多只能存 1000 个键'
    ],
    answer: 1,
    explanation: '互斥锁只作用于当前进程的内存地址空间。多实例部署时请求会被负载均衡分散到不同进程，跨进程共享状态必须交给 Redis 这类外部共享存储。',
    source: 'https://redis.io/docs/latest/develop/use/keyspace/',
    references: [
      { title: 'Redis Keyspace 官方指南', note: '官方 Key 命名规范、键空间与生命周期基础', url: 'https://redis.io/docs/latest/develop/use/keyspace/' },
      { title: 'Redis 数据类型总览', note: '官方全部数据结构能力与选型入口', url: 'https://redis.io/docs/latest/develop/data-types/' }
    ]
  },
  {
    id: 'client-errors',
    module: '01 · 接入与容错',
    tag: '连接排错',
    shortTitle: '未命中、空值与连接容错',
    title: '线上查不到数据：区分未命中、空值与连接故障',
    minutes: 15,
    kind: '真实实验',
    goal: '正确区分 redis.Nil、合法空字符串和真实故障，掌握连接池复用与超时边界。',
    scenario: {
      title: '线上现场：Redis 短暂抖动，数据库瞬间 CPU 100% 崩溃',
      problem: '代码里写着 `if err != nil { return queryDB() }`。某天 Redis 网络抖动超时，所有请求把连接超时误判成“缓存未命中”，瞬间全部穿透到数据库。',
      impact: '把基础设施故障混同为业务未命中，不仅掩盖告警，还会引发雪崩级联故障。'
    },
    commands: [
      { cmd: 'errors.Is(err, redis.Nil)', desc: 'go-redis 判别「键不存在（正常未命中）」的唯一标准写法' },
      { cmd: 'PING', desc: '探活连接是否可用，正常返回 PONG' },
      { cmd: 'PoolSize / ReadTimeout', desc: '复用全局客户端并配置连接池上限与读写超时' }
    ],
    body: `## 原理剖析：一次 Go 调用是如何跨越网络到达 Redis 的？

当 Go 执行 \`rdb.Get(ctx, "bio:1").Result()\` 时，背后完整经历了 5 个阶段：

\`\`\`text
Go 业务协程 ─(1)从连接池借 TCP 连接─▶ (2)编码为 RESP 文本协议 ─▶ 网络传输
                                                                   │
Go 业务协程 ◀─(5)解码并归还连接到池 ◀─ (4)返回 RESP 响应 ◀─ (3)Redis 主线程查表
\`\`\`

### 1. RESP 协议：空值、空字符串与报错在协议层完全不同
Redis 使用简单直观的 **RESP（REdis Serialization Protocol）** 协议通信。以 \`GET bio:1\` 为例，客户端实际发出的字节流是：

\`\`\`text
*2\\r\\n$3\\r\\nGET\\r\\n$5\\r\\nbio:1\\r\\n
\`\`\`

服务端根据实际情况返回完全不同的协议前缀：
- **命中非空字符串**：\`$18\\r\\n热爱后端开发\\r\\n\`（长度 18 字节）
- **命中合法空字符串 \`""\`**：\`$0\\r\\n\\r\\n\`（长度 0，但键真实存在！）
- **键不存在（Null Bulk String）**：\`$-1\\r\\n\` → \`go-redis\` 将其翻译为哨兵错误 **\`redis.Nil\`**
- **命令/类型错误**：\`-WRONGTYPE ...\\r\\n\` → 以 \`-\` 开头，翻译为普通 \`error\`

### 2. 同一个 GET，后端必须严格分清四条分支

| 返回情况 | 协议层含义 | 后端正确动作 |
| --- | --- | --- |
| \`err == nil && val != ""\` | 正常命中 | 直接返回业务数据 |
| \`err == nil && val == ""\` | \`$0\` 键存在，值本身是空串 | 合法有效值（如用户未填签名），不要误判未命中 |
| \`errors.Is(err, redis.Nil)\` | \`$-1\` 键不存在（正常未命中） | 走业务回源逻辑（如查 DB 或返回 404） |
| 其他 \`err != nil\` | 网络超时、连接拒绝、\`WRONGTYPE\` | 打告警日志、走降级/限流策略，绝不能伪装成未命中 |

## 连接池原理与生产配置写法

每次 TCP 三次握手都很贵。\`redis.NewClient\` 内部维护了一个**并发安全的连接池（Pool）**：
- 首次请求时建连，用完后不关闭，而是**归还池中复用**；
- 并发请求数超过 \`PoolSize\` 时，多余请求在池口排队，等待超过 \`PoolTimeout\` 即报超时错误。

因此**整个 Go 服务启动时只创建一次全局客户端并注入复用**，进程退出时 \`defer rdb.Close()\`。生产必配超时与池参数：

\`\`\`go
rdb := redis.NewClient(&redis.Options{
    Addr:         "127.0.0.1:6379",
    DialTimeout:  500 * time.Millisecond, // TCP 建连超时
    ReadTimeout:  200 * time.Millisecond, // 等 Redis 回包超时
    WriteTimeout: 200 * time.Millisecond, // 发命令写缓冲超时
    PoolSize:     50,                     // 连接池最大连接数
    MinIdleConns: 5,                      // 预热保底空闲连接
})
\`\`\`

## 实战关键特性：超时 ≠ Redis 没执行！

如果 \`rdb.Incr(ctx, "order:seq")\` 触发了 \`context.DeadlineExceeded\`，网络上有两种可能：① 请求还没到 Redis 就卡住了；② **Redis 已经把值加 1 了，只是回包在路上超时丢了**。

因此后端重试铁律是：**纯读取（\`GET/HGET\`）天然幂等可安全重试；非幂等写入（\`INCR/LPUSH\`）切忌无脑重试**，必须由业务幂等键兜底。`,
    pitfalls: [
      {
        wrong: '用 `if val == ""` 判断缓存未命中，结果合法的空值（例如用户简介为空）反复击穿查库。',
        right: '始终优先检查 `err`：用 `errors.Is(err, redis.Nil)` 准确判断键不存在。'
      },
      {
        wrong: '捕获到 `err != nil` 就悄悄忽略或直接当未命中回源，不打日志也不做类型区分。',
        right: '显式分支处理 `redis.Nil` 与其他错误；遇到 `WRONGTYPE` 或网络错误必须暴露给日志与监控。'
      }
    ],
    comparison: [],
    imports: ['errors'],
    example: `\t// 准备三条测试数据：普通值、合法空字符串、以及类型不匹配的 Hash
\tif err := rdb.Set(ctx, "bio:1", "热爱后端开发", 0).Err(); err != nil {
\t\treturn err
\t}
\tif err := rdb.Set(ctx, "bio:2", "", 0).Err(); err != nil {
\t\treturn err
\t}
\tif err := rdb.HSet(ctx, "bio:3", "text", "wrong-type").Err(); err != nil {
\t\treturn err
\t}

\tclassify := func(key string) string {
\t\tval, err := rdb.Get(ctx, key).Result()
\t\tif errors.Is(err, redis.Nil) {
\t\t\treturn "miss"
\t\t}
\t\tif err != nil {
\t\t\tfmt.Printf("[%s] 捕获真实异常: %v\\n", key, err)
\t\t\treturn "error"
\t\t}
\t\tif val == "" {
\t\t\treturn "empty"
\t\t}
\t\treturn "hit:" + val
\t}

\tfor _, key := range []string{"bio:1", "bio:2", "bio:3", "bio:999"} {
\t\tstatus := classify(key)
\t\tfmt.Printf("%s -> %s\\n", key, status)
\t\tif err := rdb.Set(ctx, "result:"+key, status, 0).Err(); err != nil {
\t\t\treturn err
\t\t}
\t}
\treturn nil`,
    challenge: `\tif err := rdb.Set(ctx, "bio:1", "热爱后端开发", 0).Err(); err != nil {
\t\treturn err
\t}
\tif err := rdb.Set(ctx, "bio:2", "", 0).Err(); err != nil {
\t\treturn err
\t}
\tif err := rdb.HSet(ctx, "bio:3", "text", "wrong-type").Err(); err != nil {
\t\treturn err
\t}

\t// Bug：这段分类函数把所有错误都当成了 "miss"，还把空字符串误判成了 "miss"！
\t// TODO: 修复 classify，使四种情况分别返回：
\t//   1) 正常非空命中 -> "hit:" + val
\t//   2) 键存在但为空字符串 -> "empty"
\t//   3) 键不存在 (redis.Nil) -> "miss"
\t//   4) 其他错误 (如 WRONGTYPE) -> "error"
\tclassify := func(key string) string {
\t\tval, err := rdb.Get(ctx, key).Result()
\t\tif err != nil || val == "" {
\t\t\t_ = errors.Is // 提示：用 errors.Is(err, redis.Nil) 区分未命中与真实错误
\t\t\treturn "miss"
\t\t}
\t\treturn "hit:" + val
\t}

\tfor _, key := range []string{"bio:1", "bio:2", "bio:3", "bio:999"} {
\t\tstatus := classify(key)
\t\tfmt.Printf("%s -> %s\\n", key, status)
\t\tif err := rdb.Set(ctx, "result:"+key, status, 0).Err(); err != nil {
\t\t\treturn err
\t\t}
\t}
\treturn nil`,
    solution: `\tif err := rdb.Set(ctx, "bio:1", "热爱后端开发", 0).Err(); err != nil {
\t\treturn err
\t}
\tif err := rdb.Set(ctx, "bio:2", "", 0).Err(); err != nil {
\t\treturn err
\t}
\tif err := rdb.HSet(ctx, "bio:3", "text", "wrong-type").Err(); err != nil {
\t\treturn err
\t}

\tclassify := func(key string) string {
\t\tval, err := rdb.Get(ctx, key).Result()
\t\tif errors.Is(err, redis.Nil) {
\t\t\treturn "miss"
\t\t}
\t\tif err != nil {
\t\t\treturn "error"
\t\t}
\t\tif val == "" {
\t\t\treturn "empty"
\t\t}
\t\treturn "hit:" + val
\t}

\tfor _, key := range []string{"bio:1", "bio:2", "bio:3", "bio:999"} {
\t\tstatus := classify(key)
\t\tfmt.Printf("%s -> %s\\n", key, status)
\t\tif err := rdb.Set(ctx, "result:"+key, status, 0).Err(); err != nil {
\t\t\treturn err
\t\t}
\t}
\treturn nil`,
    verify: `r1, _ := rdb.Get(ctx, "result:bio:1").Result()
r2, _ := rdb.Get(ctx, "result:bio:2").Result()
r3, _ := rdb.Get(ctx, "result:bio:3").Result()
r4, _ := rdb.Get(ctx, "result:bio:999").Result()
expect("正常非空值识别为 hit", r1 == "hit:热爱后端开发", r1)
expect("合法空字符串识别为 empty（不是 miss）", r2 == "empty", r2)
expect("WRONGTYPE 识别为 error（不能伪装成 miss）", r3 == "error", r3)
expect("不存在的键识别为 miss", r4 == "miss", r4)`,
    task: '修复 classify 函数，准确区分正常命中、合法空字符串、redis.Nil 未命中以及 WRONGTYPE 异常四条分支。',
    hints: [
      '先判断 `if errors.Is(err, redis.Nil) { return "miss" }`，再判断 `if err != nil { return "error" }`。',
      '当 `err == nil` 时，如果 `val == ""` 说明键真实存在只是内容为空，应返回 `"empty"`。'
    ],
    question: '业务调用 `rdb.Incr(ctx, "order:seq")` 收到 `context.DeadlineExceeded` 超时错误，此时最合理的判断是？',
    options: [
      '命令一定还没发出去，可以安全无限重试',
      '命令可能已在 Redis 执行成功只是响应超时，盲目重试会导致重复递增',
      '说明键不存在，应该先 SET 为 0'
    ],
    answer: 1,
    explanation: '客户端超时只代表“规定时间内没收到回包”，无法证明服务端未执行。读操作通常幂等可重试，写操作（尤其是递增、扣款）重试前必须具备业务幂等保护。',
    source: 'https://redis.io/docs/latest/develop/clients/go/',
    references: [
      { title: 'Redis 官方 Go 客户端指南', note: 'go-redis 连接池、超时与 redis.Nil 规范', url: 'https://redis.io/docs/latest/develop/clients/go/' },
      { title: 'Redis RESP 通信协议规范', note: '官方协议层 $0 空串、$-1 空值与 - 错误格式', url: 'https://redis.io/docs/latest/develop/reference/protocol-spec/' },
      { title: 'go-redis/v9 API 参考（pkg.go.dev）', note: 'Options 连接池参数与完整 Go API 定义', url: 'https://pkg.go.dev/github.com/redis/go-redis/v9' }
    ]
  }
];
