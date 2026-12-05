import type { LessonSeed } from '../course';

export const module5OpsAsync: LessonSeed[] = [
  {
    id: 'perf-memory',
    module: '05 · 性能与可靠性',
    tag: 'Pipeline / 内存淘汰',
    shortTitle: 'Pipeline 与内存淘汰',
    title: '接口变慢与内存告警：Pipeline、大 Key 排查与真实内存淘汰',
    minutes: 20,
    kind: '真实实验',
    goal: '用 Pipeline 砍掉网络往返延迟，学会大 Key/内存诊断，并在 4MB 受限实例中真实触发 LRU 内存淘汰。',
    scenario: {
      title: '线上现场：Redis CPU 很低但接口超时；半夜内存打满后数据莫名消失',
      problem: '① 列表页循环发了 200 次独立 Redis 命令，95% 时间全花在网络来回等（RTT）；② 内存达到 `maxmemory` 上限后，有的业务收到 OOM 写入报错，有的缓存离过期还早却凭空蒸发。',
      impact: '不懂 RTT、大 Key 排查和 `maxmemory-policy` 淘汰策略，线上性能与稳定性会频频踩雷。'
    },
    commands: [
      { cmd: 'Pipelined(ctx, fn)', desc: '将多条独立命令打包发送，大幅减少 RTT 等待次数（非事务！）' },
      { cmd: 'MEMORY USAGE key', desc: '测量单个键的真实内存占用（含数据结构元数据开销）' },
      { cmd: 'SCAN cursor COUNT n', desc: '渐进遍历键空间（线上严禁执行阻塞全站的 KEYS *！）' },
      { cmd: 'INFO stats (evicted_keys)', desc: '观测实例是否已因内存上限触发键淘汰' }
    ],
    body: `## 原理一：为什么 Redis 很快，你的接口却慢？（RTT 与 Pipeline）

Redis 单条命令在内存里的执行时间通常只需 **几微秒**，但网络来回一趟（**RTT，Round-Trip Time**）往往需要 **0.5~2 毫秒**——慢了上百倍！

\`\`\`text
普通串行 200 条：  发1→等回包 → 发2→等回包 ... （200 次 RTT ≈ 200ms）
Pipeline 打包：    [发1, 发2, ..., 发60] 一次送出 → 批量读回包（仅 3~4 次 RTT ≈ 3ms）
\`\`\`

**Pipeline 底层原理与注意点**：
- 客户端把多条命令先缓存在本地写缓冲区，一次性通过系统调用发给服务端，大幅减少网络 RTT 和用户态/内核态切换次数；
- **对比 \`MGET/MSET\`**：\`MGET\` 是一条原子批量命令（仅限同类型同类操作）；Pipeline 可以混发 \`SET / HSET / INCR / ZADD\` 等任意命令，但**不提供事务隔离**，且单批建议控制在 **50~500 条**，避免撑爆缓冲区或抬高其他请求的尾延迟。

## 原理二：Redis 内存构成、过期删除与近似 LRU/LFU 淘汰

### 1. 为什么写进 32KB 字符串，\`MEMORY USAGE\` 测出来比 32768 字节更大？
Redis 的总内存（\`used_memory\`）不仅包含业务字节，还包含：**Key 的 SDS + \`dictEntry\` 哈希节点 + 16 字节 \`redisObject\` 对象头 + 内存分配器（jemalloc/libc）对齐余量**，此外实例整体还会占用客户端输入输出缓冲区与复制积压缓冲区。

### 2. 过期（Expiration）vs 内存淘汰（Eviction）
- **过期**：按你设的 TTL 到点失效，靠「访问时惰性删除 + 后台定期抽样删除」回收；
- **淘汰**：当 \`used_memory\` 达到 \`maxmemory\` 上限时，为腾出空间按 \`maxmemory-policy\` 强行驱逐键！

| 常见淘汰策略 | 行为 | 适用场景 |
| --- | --- | --- |
| \`noeviction\`（默认） | 内存满后直接拒绝新写入（报 OOM 错误） | 不能丢任何数据的状态存储 |
| \`allkeys-lru\` | 从全部键中淘汰**最久未访问**的键 | **纯缓存实例首选** |
| \`allkeys-lfu\` | 从全部键中淘汰**访问频率最低**的键 | 热点高度集中、防偶发扫描冲掉热缓存 |
| \`volatile-lru\` | 仅从带 TTL 的键中淘汰（无候选则报 OOM） | 缓存与持久状态混放（生产不建议混放） |

### 3. 底层算法揭秘：Redis 为何用「近似 LRU / LFU」？
如果为千万个键维护一条全局双向链表做精确 LRU，每次 \`GET\` 都要移动链表节点且额外消耗 16 字节前后指针，内存开销极大。Redis 复用 \`redisObject\` 头里的 **24-bit \`lru\` 字段**：
- **近似 LRU**：每次触发淘汰时，随机抽取 \`maxmemory-samples\`（默认 5）个键放进淘汰池，挑出其中最久没被访问的删掉；
- **近似 LFU**：把 24 bit 拆成 **16 bit 上次衰减分钟时间戳 + 8 bit 对数访问频次计数**，既记录高频热点，又随时间衰减避免“过气老热点”永久霸占内存。

## 原理三：线上大 Key、热 Key 与慢查询排查三板斧

1. **查慢查询**：\`SLOWLOG GET 10\` 定位耗时命令（注意只统计服务端命令执行耗时，不含网络传输）；
2. **找大 Key / 禁 \`KEYS *\`**：线上严禁 \`KEYS *\`（全库扫描直接卡死主线程），改用 \`SCAN 0 MATCH prefix:* COUNT 100\` 配合 \`MEMORY USAGE key\` 或 \`redis-cli --bigkeys\`；
3. **删大 Key 用 \`UNLINK\`**：\`UNLINK\` 只在主线程摘掉指针引用，把大块内存回收丢给后台 lazyfree 线程异步释放，避免阻塞主线程；
4. **治热 Key**：单个超级热点 Key 打满单节点 CPU 时，采用**应用本地短时二级缓存**（如 5 秒进程内缓存）或**热 Key 拆分多副本**（\`hot:item:1#0..#3\` 随机读）。

> **本实验特色**：本节沙箱专门把 Redis 配置为 **\`maxmemory 4mb\` + \`allkeys-lru\`**！当你用 Pipeline 批量灌入约 5.7MB 数据时，将在真实 Redis 实例上亲眼观测 \`MEMORY USAGE\` 与 \`evicted_keys > 0\` 真实触发 LRU 淘汰！`,
    pitfalls: [
      {
        wrong: '在线上排查问题时顺手敲 `KEYS user:*`，把拥有 500 万键的生产 Redis 卡死 10 秒。',
        right: '线上永远使用游标分批扫描 `SCAN 0 MATCH user:* COUNT 100`，并控制扫描节奏。'
      },
      {
        wrong: '把「可丢弃缓存」和「不能丢的分布式锁/业务状态」混放在同一个 `allkeys-lru` 实例里。',
        right: '缓存与状态存储务必物理/实例隔离！否则内存紧张时 LRU 可能把锁或关键任务状态直接淘汰掉。'
      }
    ],
    comparison: [],
    runtimeOptions: {
      maxmemory: '4mb',
      maxmemoryPolicy: 'allkeys-lru'
    },
    imports: ['strconv', 'strings', 'time'],
    example: `\t// 本实验专属 Redis 已配置 maxmemory=4mb, maxmemory-policy=allkeys-lru
\t// 1) 用 Pipeline 分批写入 180 个 32KB 大值（总计 ~5.7MB > 4MB），加速写入并真实触发 LRU 淘汰
\tpayload := strings.Repeat("A", 32*1024)
\tstart := time.Now()
\tfor batch := 0; batch < 3; batch++ {
\t\t_, err := rdb.Pipelined(ctx, func(pipe redis.Pipeliner) error {
\t\t\tfor i := 0; i < 60; i++ {
\t\t\t\tidx := batch*60 + i
\t\t\t\tpipe.Set(ctx, fmt.Sprintf("blob:%03d", idx), payload, 0)
\t\t\t}
\t\t\treturn nil
\t\t})
\t\tif err != nil {
\t\t\treturn err
\t\t}
\t}
\tfmt.Println("Pipeline 写入 180 个 32KB 键耗时:", time.Since(start))

\t// 2) 测量最新写入键的真实内存占用（含数据结构元数据）
\tmem, err := rdb.MemoryUsage(ctx, "blob:179").Result()
\tif err != nil {
\t\treturn err
\t}
\tfmt.Printf("单个 32KB 值在 Redis 中实际占用: %d bytes\\n", mem)

\t// 3) 读取 INFO stats，观察真实发生的 LRU 淘汰数量！
\tstats, err := rdb.Info(ctx, "stats").Result()
\tif err != nil {
\t\treturn err
\t}
\tevicted := 0
\tfor _, line := range strings.Split(stats, "\\n") {
\t\tif strings.HasPrefix(line, "evicted_keys:") {
\t\t\tevicted, _ = strconv.Atoi(strings.TrimSpace(strings.TrimPrefix(line, "evicted_keys:")))
\t\t}
\t}
\tfmt.Printf("4MB 内存上限下真实触发 LRU 淘汰键数: evicted_keys=%d\\n", evicted)
\tif err := rdb.Set(ctx, "audit:evicted", evicted, 0).Err(); err != nil {
\t\treturn err
\t}
\treturn rdb.Set(ctx, "audit:mem_bytes", mem, 0).Err()`,
    challenge: `\t// 场景：当前沙箱 Redis 限制 maxmemory=4mb, policy=allkeys-lru。
\t// Bug 1：循环只写了 10 个 1KB 小键，根本没压到 4MB 上限，看不到真实淘汰；
\t//        请改为用 Pipeline 写入 180 个 32KB 大值（blob:000 ~ blob:179）！
\t// Bug 2：未调用 MemoryUsage 测量最新键 blob:179 的真实内存占用。
\tpayload := strings.Repeat("A", 1024) // TODO 1: 改为 32*1024
\tstart := time.Now()
\tfor i := 0; i < 10; i++ { // TODO 2: 改用 rdb.Pipelined 分批写入 180 个键 (blob:000..blob:179)
\t\tif err := rdb.Set(ctx, fmt.Sprintf("blob:%03d", i), payload, 0).Err(); err != nil {
\t\t\treturn err
\t\t}
\t}
\tfmt.Println("写入耗时:", time.Since(start))

\t// TODO 3: 调用 rdb.MemoryUsage(ctx, "blob:179").Result() 测量实际占用
\tvar mem int64 = 0

\tstats, err := rdb.Info(ctx, "stats").Result()
\tif err != nil {
\t\treturn err
\t}
\tevicted := 0
\tfor _, line := range strings.Split(stats, "\\n") {
\t\tif strings.HasPrefix(line, "evicted_keys:") {
\t\t\tevicted, _ = strconv.Atoi(strings.TrimSpace(strings.TrimPrefix(line, "evicted_keys:")))
\t\t}
\t}
\tfmt.Printf("evicted_keys=%d, mem=%d bytes\\n", evicted, mem)
\tif err := rdb.Set(ctx, "audit:evicted", evicted, 0).Err(); err != nil {
\t\treturn err
\t}
\treturn rdb.Set(ctx, "audit:mem_bytes", mem, 0).Err()`,
    solution: `\tpayload := strings.Repeat("A", 32*1024)
\tstart := time.Now()
\tfor batch := 0; batch < 3; batch++ {
\t\t_, err := rdb.Pipelined(ctx, func(pipe redis.Pipeliner) error {
\t\t\tfor i := 0; i < 60; i++ {
\t\t\t\tidx := batch*60 + i
\t\t\t\tpipe.Set(ctx, fmt.Sprintf("blob:%03d", idx), payload, 0)
\t\t\t}
\t\t\treturn nil
\t\t})
\t\tif err != nil {
\t\t\treturn err
\t\t}
\t}
\tfmt.Println("Pipeline 写入耗时:", time.Since(start))

\tmem, err := rdb.MemoryUsage(ctx, "blob:179").Result()
\tif err != nil {
\t\treturn err
\t}
\tstats, err := rdb.Info(ctx, "stats").Result()
\tif err != nil {
\t\treturn err
\t}
\tevicted := 0
\tfor _, line := range strings.Split(stats, "\\n") {
\t\tif strings.HasPrefix(line, "evicted_keys:") {
\t\t\tevicted, _ = strconv.Atoi(strings.TrimSpace(strings.TrimPrefix(line, "evicted_keys:")))
\t\t}
\t}
\tif err := rdb.Set(ctx, "audit:evicted", evicted, 0).Err(); err != nil {
\t\treturn err
\t}
\treturn rdb.Set(ctx, "audit:mem_bytes", mem, 0).Err()`,
    verify: `evicted, e1 := rdb.Get(ctx, "audit:evicted").Int()
expect("在 4MB 实例上真实触发 LRU 内存淘汰（evicted_keys > 0）", e1 == nil && evicted > 0, fmt.Sprintf("evicted_keys=%d", evicted))
mem, e2 := rdb.Get(ctx, "audit:mem_bytes").Int64()
expect("通过 MEMORY USAGE 测得 32KB 键真实内存 > 32768 字节", e2 == nil && mem > 32768, fmt.Sprintf("mem=%d bytes", mem))
stats, _ := rdb.Info(ctx, "stats").Result()
evictedLine := "evicted_keys:0"
for _, line := range strings.Split(stats, "\\n") {
\tif strings.HasPrefix(line, "evicted_keys:") {
\t\tevictedLine = strings.TrimSpace(line)
\t}
}
expect("服务端 INFO stats 确认真实发生过淘汰", evictedLine != "evicted_keys:0" && strings.HasPrefix(evictedLine, "evicted_keys:"), evictedLine)`,
    task: '改用 Pipeline 批量写入 180 个 32KB 键触发 4MB 实例的真实 LRU 淘汰，并用 MemoryUsage 测量 blob:179 的真实内存占用。',
    hints: [
      '将 payload 扩大为 `strings.Repeat("A", 32*1024)`，分 3 批、每批 60 个键放进 `rdb.Pipelined` 写入 `blob:000`~`blob:179`。',
      '写入完成后调用 `mem, err := rdb.MemoryUsage(ctx, "blob:179").Result()` 获取真实占用字节数。'
    ],
    question: '为什么线上删除一个包含 50 万成员的超大 Hash 时，推荐使用 `UNLINK` 而不是 `DEL`？',
    options: [
      'DEL 不能删除 Hash 类型',
      'UNLINK 只在主线程摘除键引用，把耗时的大块内存回收放到后台线程异步执行，避免阻塞主线程',
      'UNLINK 可以自动撤销误删'
    ],
    answer: 1,
    explanation: '同步 `DEL` 一个大 Key 需要在主线程释放成千上万个内存块，可能阻塞 Redis 数百毫秒；`UNLINK` 把实际释放交给后台 lazyfree 线程，显著降低抖动。',
    source: 'https://redis.io/docs/latest/develop/reference/eviction/',
    references: [
      { title: 'Redis Pipelining 官方指南', note: 'RTT 往返优化与批量请求注意事项', url: 'https://redis.io/docs/latest/develop/using-commands/pipelining/' },
      { title: 'Redis Key Eviction 官方参考', note: 'maxmemory-policy、近似 LRU/LFU 与 maxmemory-samples 详解', url: 'https://redis.io/docs/latest/develop/reference/eviction/' },
      { title: 'Redis 内存优化官方指南', note: '对象开销、内存碎片与编码优化', url: 'https://redis.io/docs/latest/operate/oss_and_stack/management/optimization/memory-optimization/' }
    ]
  },
  {
    id: 'persistence-streams',
    module: '05 · 性能与可靠性',
    tag: 'RDB / Streams',
    shortTitle: 'RDB 恢复与 Streams 队列',
    title: '断电丢数据与可靠异步任务：RDB 真实重启 & Streams 确认机制',
    minutes: 20,
    kind: '真实实验',
    goal: '在真实 SIGKILL 重启下验证 RDB 恢复边界，用 Streams 消费者组 + XACK 实现不丢任务的轻量队列。',
    scenario: {
      title: '线上现场：机器突然断电重启，刚写的数据和异步任务全不见了！',
      problem: '① Redis 异常重启后，部分刚返回 OK 的写入不见了；② 用 Pub/Sub 发异步发邮件任务，消费者刚重启了 5 秒，期间发布的 200 条任务彻底人间蒸发。',
      impact: '不理解 RDB/AOF 持久化边界和 Pub/Sub vs Streams 的语义差异，必然在宕机/重启时踩出丢数据事故。'
    },
    commands: [
      { cmd: 'RDB (BGSAVE) / AOF (everysec)', desc: '快照 vs 写日志：生产常开启混合持久化（RDB+AOF）' },
      { cmd: 'XADD stream * field val', desc: '向 Stream 追加持久化消息，生成递增消息 ID' },
      { cmd: 'XREADGROUP ... >', desc: '消费组拉取新消息，并自动登记到 Pending 待确认列表' },
      { cmd: 'XACK stream group id', desc: '业务处理完成后确认消息（移出 Pending，但保留流日志）' }
    ],
    body: `## 原理一：持久化机制（RDB、AOF 与混合持久化）

客户端收到 \`OK\` 只说明写入进入了 Redis 内存，绝不等于断电后一定能找回。Redis 提供三种持久化组合：

| 机制 | 底层原理 | 断电丢数据窗口 | 生产注意 |
| --- | --- | --- | --- |
| **RDB 快照** | \`BGSAVE\` 调用操作系统 \`fork()\` 派生子进程，利用**写时复制（COW）**将此刻全量内存导出为紧凑二进制 \`dump.rdb\` | 丢失**上一次快照之后**的全部写入 | 恢复极快，适合冷备；\`fork\` 瞬间复制页表可能微卡顿，快照期间大量写改会触发内存页复制导致额外内存飙升 |
| **AOF 日志** | 将每条写命令以 RESP 格式追加写入日志文件，重启时重放恢复 | 取决于 \`appendfsync\`：\`always\`（每条刷盘、最慢）、\`everysec\`（**默认，约丢 ≤1s**）、\`no\`（交由 OS 决定） | 体积会随历史修改膨胀，需定期后台 **AOF 重写（Rewrite）**压缩成最小状态集 |
| **RDB + AOF 混合持久化** | 对应配置 \`aof-use-rdb-preamble yes\`（Redis 8 默认开启）：AOF 重写时前半段直接写 **RDB 二进制快照**，后半段追加重写期间的 **AOF 增量命令** | 约丢 ≤ 1 秒 | **现代生产默认推荐**：兼顾 RDB 的极速重启恢复与 AOF 的低丢失窗口 |

## 原理二：高可用主从复制 & Redis Cluster 分片核心概念

1. **主从复制与 Sentinel 哨兵**：
   - 首次同步主节点生成 RDB 全量发给从节点；日常靠**复制偏移量（offset）**和主节点的环形 **\`repl_backlog_buffer\`（复制积压缓冲区）**做增量断线续传；
   - 复制默认**异步**，主节点返回 \`OK\` 后立刻宕机、Sentinel 切换从节点升主时，极少数未同步的写入仍可能丢失。
2. **Redis Cluster 水平分片（16384 个哈希槽）**：
   - 每个 Key 计算 \`CRC16(key) % 16384\` 落入对应槽位（选择 16384 是因为节点心跳包中的槽位位图仅占 **2 KB**，既轻量又够支撑约千节点规模），迁槽时按 \`MOVED / ASK\` 自动重定向；
   - **多键操作 / Lua 脚本铁律**：所有涉及的 Key 必须在同一个槽！利用 **Hash Tag（第一对非空花括号）** 例如 \`order:{42}:stock\` 和 \`order:{42}:status\`，Redis 只对 \`42\` 做哈希强制它们同槽（切忌全站所有 Key 用同一个 \`{global}\` 造成单分片热点！）。

## 原理三：异步任务队列为什么选 Streams，而不是 Pub/Sub 或 List？

- **Pub/Sub**：纯内存广播（发完即忘）。没有消息存储，订阅者离线 1 秒期间的消息**永久丢失**，仅适合“页面实时通知”这类可丢事件。
- **List 队列**：\`LPOP\` 弹出即从 Redis 删除，消费者刚拿到任务还没做完就崩溃，任务直接丢失。
- **Streams（轻量可靠队列首选）**：底层采用 **Radix Tree（基数树）+ Listpack** 组织带递增时间戳 ID 的持久化事件日志，并原生支持 **消费者组（Consumer Group）**：

\`\`\`text
Stream (jobs:email) ──▶ 消费者组 (mailers)
  ├── last_delivered_id ：记录已投递到哪条消息（组内多消费者负载均衡，互不重复拉取）
  ├── PEL (Pending List)：已投递但尚未 XACK 的消息台账（崩溃后靠 XAUTOCLAIM 认领接管！）
  └── XACK 确认         ：仅移出 PEL，不删除流日志（生产 XADD 务必配合 MAXLEN ~ N 裁剪）
\`\`\`

> **幂等底线**：消费者“写完 MySQL、\`XACK\` 前崩溃”时，接管消费者会再次处理同一条消息（At-Least-Once），因此下游业务必须具备**幂等去重**。

> **本实验真实演练**：代码运行结束后，执行器会向本次 Redis 发送 **真实 \`SIGKILL\` 强制杀进程**模拟突然断电，再从同一目录重启并独立验收 RDB 恢复边界与 Streams 确认状态！`,
    pitfalls: [
      {
        wrong: '用 Redis Pub/Sub 传递发短信、扣积分、生成报表等异步任务。',
        right: 'Pub/Sub 无持久化、无 ACK、离线即丢；可靠异步任务请用 Redis Streams（中小规模）或 Kafka/RabbitMQ（大规模吞吐）。'
      },
      {
        wrong: '以为 `XACK` 会自动删除 Stream 里的消息，从不设置 `MAXLEN` 裁剪策略。',
        right: '`XACK` 只移除组内 Pending 记录，流日志本身会一直增长；生产中 `XADD` 务必配合 `MAXLEN ~ N` 控制长度。'
      }
    ],
    comparison: [
      { name: 'Pub/Sub', strength: '极简实时广播，无存储开销', cost: '离线必丢、无消费确认、不可重放' },
      { name: 'Redis Streams', strength: '支持消息留存、多消费组、Pending 与崩溃认领', cost: '受内存容量限制，需自行配置 MAXLEN 裁剪与业务幂等' },
      { name: 'Kafka', strength: '磁盘顺序写海量吞吐、长周期留存与分区水平扩展', cost: '独立集群运维复杂度远高于轻量 Redis' }
    ],
    runtimeOptions: {
      restartBeforeVerify: true
    },
    imports: [],
    example: `\t// 1) 建立 Streams 消费者组，生产并消费一条异步邮件任务
\tif err := rdb.XGroupCreateMkStream(ctx, "jobs:email", "mailers", "0").Err(); err != nil {
\t\treturn err
\t}
\tif err := rdb.XAdd(ctx, &redis.XAddArgs{
\t\tStream: "jobs:email",
\t\tValues: map[string]any{"to": "user@example.com", "template": "welcome"},
\t}).Err(); err != nil {
\t\treturn err
\t}
\tstreams, err := rdb.XReadGroup(ctx, &redis.XReadGroupArgs{
\t\tGroup: "mailers", Consumer: "worker-1",
\t\tStreams: []string{"jobs:email", ">"}, Count: 1, Block: -1,
\t}).Result()
\tif err != nil || len(streams) == 0 || len(streams[0].Messages) == 0 {
\t\treturn fmt.Errorf("读取任务失败: %v", err)
\t}
\tmsgID := streams[0].Messages[0].ID
\tfmt.Println("拉取到消息 ID（此时处于 Pending 状态）:", msgID)
\t// 业务处理完成后显式确认 ACK
\tif err := rdb.XAck(ctx, "jobs:email", "mailers", msgID).Err(); err != nil {
\t\treturn err
\t}

\t// 2) RDB 持久化边界实验：写入 before -> SAVE 生成快照 -> 写入 after
\tif err := rdb.Set(ctx, "snap:before", "survived", 0).Err(); err != nil {
\t\treturn err
\t}
\tif err := rdb.Save(ctx).Err(); err != nil {
\t\treturn err
\t}
\tif err := rdb.Set(ctx, "snap:after", "will-be-lost", 0).Err(); err != nil {
\t\treturn err
\t}
\tfmt.Println("已生成 RDB 快照（包含 Stream 与 snap:before）；执行器即将 SIGKILL 重启 Redis！")
\treturn nil`,
    challenge: `\t// 场景：本实验结束后，执行器会真实 SIGKILL 杀掉 Redis 并从磁盘 RDB 重启！
\t// 请修复下面两处线上事故隐患：
\t// Bug 1：消费者拉取消息处理完后忘记调用 XAck，导致消息永远卡在 Pending 列表！
\t// Bug 2：写入 snap:before 后忘记触发 Save() 生成 RDB 快照，导致重启后所有数据全丢！
\tif err := rdb.XGroupCreateMkStream(ctx, "jobs:email", "mailers", "0").Err(); err != nil {
\t\treturn err
\t}
\tif err := rdb.XAdd(ctx, &redis.XAddArgs{
\t\tStream: "jobs:email",
\t\tValues: map[string]any{"to": "user@example.com", "template": "welcome"},
\t}).Err(); err != nil {
\t\treturn err
\t}
\tstreams, err := rdb.XReadGroup(ctx, &redis.XReadGroupArgs{
\t\tGroup: "mailers", Consumer: "worker-1",
\t\tStreams: []string{"jobs:email", ">"}, Count: 1, Block: -1,
\t}).Result()
\tif err != nil || len(streams) == 0 || len(streams[0].Messages) == 0 {
\t\treturn fmt.Errorf("读取任务失败: %v", err)
\t}
\tmsgID := streams[0].Messages[0].ID
\tfmt.Println("已处理消息 ID:", msgID)
\t// TODO 1: 调用 rdb.XAck(ctx, "jobs:email", "mailers", msgID) 确认消息已处理

\tif err := rdb.Set(ctx, "snap:before", "survived", 0).Err(); err != nil {
\t\treturn err
\t}
\t// TODO 2: 在此处调用 rdb.Save(ctx).Err() 生成 RDB 快照（注意要放在 snap:after 之前！）
\tif err := rdb.Set(ctx, "snap:after", "will-be-lost", 0).Err(); err != nil {
\t\treturn err
\t}
\treturn nil`,
    solution: `\tif err := rdb.XGroupCreateMkStream(ctx, "jobs:email", "mailers", "0").Err(); err != nil {
\t\treturn err
\t}
\tif err := rdb.XAdd(ctx, &redis.XAddArgs{
\t\tStream: "jobs:email",
\t\tValues: map[string]any{"to": "user@example.com", "template": "welcome"},
\t}).Err(); err != nil {
\t\treturn err
\t}
\tstreams, err := rdb.XReadGroup(ctx, &redis.XReadGroupArgs{
\t\tGroup: "mailers", Consumer: "worker-1",
\t\tStreams: []string{"jobs:email", ">"}, Count: 1, Block: -1,
\t}).Result()
\tif err != nil || len(streams) == 0 || len(streams[0].Messages) == 0 {
\t\treturn fmt.Errorf("读取任务失败: %v", err)
\t}
\tmsgID := streams[0].Messages[0].ID
\tif err := rdb.XAck(ctx, "jobs:email", "mailers", msgID).Err(); err != nil {
\t\treturn err
\t}
\tif err := rdb.Set(ctx, "snap:before", "survived", 0).Err(); err != nil {
\t\treturn err
\t}
\tif err := rdb.Save(ctx).Err(); err != nil {
\t\treturn err
\t}
\tif err := rdb.Set(ctx, "snap:after", "will-be-lost", 0).Err(); err != nil {
\t\treturn err
\t}
\treturn nil`,
    verify: `before, e1 := rdb.Get(ctx, "snap:before").Result()
expect("SIGKILL 重启后：快照前写入的 snap:before 成功恢复", e1 == nil && before == "survived", fmt.Sprintf("value=%q err=%v", before, e1))
afterExists, e2 := rdb.Exists(ctx, "snap:after").Result()
expect("SIGKILL 重启后：快照后写入的 snap:after 丢失（验证 RDB 边界）", e2 == nil && afterExists == 0, fmt.Sprintf("exists=%d", afterExists))
pending, e3 := rdb.XPending(ctx, "jobs:email", "mailers").Result()
expect("重启后 Streams 待确认列表 pending = 0（XACK 已生效）", e3 == nil && pending != nil && pending.Count == 0, fmt.Sprint(pending))
xlen, e4 := rdb.XLen(ctx, "jobs:email").Result()
expect("XACK 不会删除流日志条目（XLEN = 1）", e4 == nil && xlen == 1, fmt.Sprint(xlen))`,
    task: '补全消息确认（XAck）与 RDB 快照保存（Save），经受真实 SIGKILL 强制重启验收。',
    hints: [
      '拉取到 `msgID` 后，执行 `if err := rdb.XAck(ctx, "jobs:email", "mailers", msgID).Err(); err != nil { return err }`。',
      '在写入 `snap:before` 之后、写入 `snap:after` 之前，调用 `if err := rdb.Save(ctx).Err(); err != nil { return err }` 保存快照。'
    ],
    question: '消费者从 Redis Streams 读出订单消息、写完 MySQL 后，还没来得及执行 `XACK` 就宕机了。重启后消息被重新投递，应该怎么保证不重复发货？',
    options: [
      'Streams 消费组天然保证端到端恰好一次，不需要额外处理',
      '业务侧必须以订单号/消息 ID 做幂等校验（如数据库唯一索引或状态机判断），允许安全重复消费',
      '把 XACK 提前到写 MySQL 之前执行'
    ],
    answer: 1,
    explanation: '先写库后 ACK 属于「至少一次投递（At-Least-Once）」：崩溃可能引发重复投递，因此下游业务必须幂等；绝不能把 ACK 提前到业务完成前，否则崩溃会直接丢任务。',
    source: 'https://redis.io/docs/latest/develop/data-types/streams/',
    references: [
      { title: 'Redis Persistence 官方文档', note: 'RDB、AOF 刷盘策略与 aof-use-rdb-preamble 混合持久化', url: 'https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/' },
      { title: 'Redis Streams 官方指南', note: '消费者组、PEL 待确认列表、XACK 与 XAUTOCLAIM', url: 'https://redis.io/docs/latest/develop/data-types/streams/' },
      { title: 'Redis Replication 与 Cluster 规格', note: '主从复制偏移量、16384 哈希槽与 Hash Tag 规范', url: 'https://redis.io/docs/latest/operate/oss_and_stack/reference/cluster-spec/' }
    ]
  }
];
