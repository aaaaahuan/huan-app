import type { LessonSeed } from '../course';

export const module4Concurrency: LessonSeed[] = [
  {
    id: 'atomic-race',
    module: '04 · 高并发与分布式锁',
    tag: '并发与事务',
    shortTitle: '并发竞态与原子操作',
    title: '高并发扣库存超卖：复现丢失更新与事务不回滚真相',
    minutes: 20,
    kind: '真实实验',
    goal: '亲手复现 GET→SET 丢失更新，掌握单命令原子性、WATCH 乐观锁以及 Redis MULTI/EXEC 不回滚的真相。',
    scenario: {
      title: '线上现场：明明 Redis 是单线程执行命令，为什么库存还是卖超了？',
      problem: '代码先 `GET stock` 看到还剩 1 件，判断 `> 0` 后再 `SET stock 0`。两个并发请求同时通过判断，卖出了 2 件！改用 `MULTI/EXEC` 后又发现：事务里第 2 条命令出错，第 1 条居然没回滚！',
      impact: '把「单条命令原子」误解成「多条命令原子」，或把 Redis 事务误当成 MySQL 回滚事务，是线上资金/库存事故重灾区。'
    },
    commands: [
      { cmd: 'INCR / DECR key', desc: '单条命令原子加减，杜绝读-改-写竞争窗口' },
      { cmd: 'WATCH key', desc: '乐观锁：监控键在 EXEC 前是否被他人修改，变了则拒绝提交' },
      { cmd: 'MULTI / EXEC', desc: '打包队列隔离执行，但运行期报错不会回滚已成功命令！' }
    ],
    body: `## 底层原理：Redis 真的是「单线程」吗？为什么还会有并发问题？

### 1. Redis 线程模型真相
- **命令执行主线程（单线程事件循环）**：使用操作系统 I/O 多路复用（Linux \`epoll\` / macOS \`kqueue\`）监听成千上万个客户端连接，但**所有读写数据的命令都在同一个主线程里串行依次执行**。这省去了复杂的数据结构细粒度锁与线程上下文切换开销；
- **多线程协助**：Redis 6.0+ 引入了多线程处理**网络套接字读写和协议解析（I/O Threads）**，并有后台线程负责异步释放大 Key（\`UNLINK\`）、AOF 刷盘和关闭文件。

### 2. 既然命令串行执行，为什么库存依然会超卖？
单条 \`GET\` 原子，单条 \`SET\` 也原子，但**两条命令发往 Redis 之间的网络间隙是完全敞开的**：

\`\`\`text
初始库存 = 10
请求 A: GET stock  ──▶ 读到 10（回到 Go 内存里算 10-1）
请求 B: GET stock  ──▶ 也读到 10（回到 Go 内存里算 10-1）
请求 A: SET stock 9
请求 B: SET stock 9   ← 卖了 2 次，库存只扣了 1！（经典丢失更新）
\`\`\`

## Redis 并发控制三板斧的原理与取舍

### ① 单命令原子操作（\`INCR / DECR / HINCRBY\`）
把「读取、算术修改、写回」合并在主线程同一条命令内完成，零竞争窗口，适合纯计数或无下限限制的增减。

### ② 事务 \`MULTI / EXEC\` 的底层队列机制（没有回滚！）
客户端发送 \`MULTI\` 后，后续命令不会立刻执行，而是被放进该连接的**事务队列**（返回 \`QUEUED\`），直到收到 \`EXEC\` 才在主线程中一次性连续执行，中途不穿插其他客户端命令。

**必须区分两种错误（源码级行为）**：
- **入队期语法错误**（命令名拼错、参数个数错）：Redis 标记事务状态为 \`DIRTY_EXEC\`，\`EXEC\` 时**整组命令全部放弃**；
- **执行期运行错误**（如对存着 \`"hello"\` 的字符串执行 \`INCR\`）：Redis 在 \`EXEC\` 真正执行到该条时才发现类型不对，**跳过报错的这一条，其余合法命令照常提交，绝不回滚！**（Redis 作者认为运行期错属于编程 Bug，保持简洁不做 undo log）。

### ③ \`WATCH\` 乐观锁底层原理（CAS）
执行 \`WATCH stock:sku1\` 后，Redis 会在数据库的 \`watched_keys\` 字典里登记该客户端连接。在 \`EXEC\` 之前，只要任何客户端修改/删除了 \`stock:sku1\`，Redis 就会把监视它的连接打上 **\`CLIENT_DIRTY_CAS\` 脏标记**；提交 \`EXEC\` 时发现脏标记直接返回空回复（\`go-redis\` 报错 \`redis.TxFailedErr\`），由应用层重新读取并做**有上限重试**。

> **选型指引**：低冲突的客户端计算场景可用 \`WATCH\`；高并发热点抢购冲突率极高，直接用下一节的 **Lua 脚本**在服务端一步判断+扣减！`,
    pitfalls: [
      {
        wrong: '以为把 `GET` 和 `SET` 放进 Pipeline 或 `MULTI/EXEC` 就能防止超卖。',
        right: 'Pipeline 完全不保证隔离；`MULTI` 队列里看不到前面命令的返回值，无法做条件判断，必须配合 `WATCH` 或改用 Lua。'
      },
      {
        wrong: '在 `WATCH` 冲突重试循环里直接发短信/写外部接口。',
        right: '冲突重试会让回调函数执行多遍！所有外部副作用必须移到 `Watch` 彻底提交成功之后。'
      }
    ],
    comparison: [],
    imports: ['errors'],
    example: `\t// 1) 确定性复现「先读后写」丢失更新 vs INCR 原子更新
\tif err := rdb.Set(ctx, "views:broken", 0, 0).Err(); err != nil {
\t\treturn err
\t}
\ta, _ := rdb.Get(ctx, "views:broken").Int()
\tb, _ := rdb.Get(ctx, "views:broken").Int()
\t_ = rdb.Set(ctx, "views:broken", a+1, 0).Err()
\t_ = rdb.Set(ctx, "views:broken", b+1, 0).Err()
\t// 用单命令 INCR 正确递增两次
\t_ = rdb.Incr(ctx, "views:atomic").Err()
\t_ = rdb.Incr(ctx, "views:atomic").Err()

\t// 2) WATCH 乐观锁：演示被他人修改后拒绝旧值提交
\tif err := rdb.Set(ctx, "stock:sku1", 1, 0).Err(); err != nil {
\t\treturn err
\t}
\terr := rdb.Watch(ctx, func(tx *redis.Tx) error {
\t\tcur, err := tx.Get(ctx, "stock:sku1").Int()
\t\tif err != nil || cur <= 0 {
\t\t\treturn err
\t\t}
\t\t// 模拟另一请求抢先扣完库存
\t\tif err := rdb.Decr(ctx, "stock:sku1").Err(); err != nil {
\t\t\treturn err
\t\t}
\t\t_, err = tx.TxPipelined(ctx, func(p redis.Pipeliner) error {
\t\t\tp.Set(ctx, "stock:sku1", cur-1, 0)
\t\t\treturn nil
\t\t})
\t\treturn err
\t}, "stock:sku1")
\tfmt.Println("WATCH 捕获并发冲突:", errors.Is(err, redis.TxFailedErr))

\t// 3) 验证 MULTI/EXEC 运行期报错不回滚
\t_ = rdb.Set(ctx, "bad_num", "not-an-int", 0).Err()
\t_, txErr := rdb.TxPipelined(ctx, func(p redis.Pipeliner) error {
\t\tp.Incr(ctx, "bad_num")
\t\tp.Set(ctx, "tx:survived", "yes", 0)
\t\treturn nil
\t})
\tfmt.Println("事务运行期错误（但 tx:survived 依然提交成功）:", txErr)
\treturn rdb.Set(ctx, "audit:watch_blocked", errors.Is(err, redis.TxFailedErr), 0).Err()`,
    challenge: `\t// 1) 复现丢失更新，并修复 views:atomic 的计数方式
\tif err := rdb.Set(ctx, "views:broken", 0, 0).Err(); err != nil {
\t\treturn err
\t}
\ta, _ := rdb.Get(ctx, "views:broken").Int()
\tb, _ := rdb.Get(ctx, "views:broken").Int()
\t_ = rdb.Set(ctx, "views:broken", a+1, 0).Err()
\t_ = rdb.Set(ctx, "views:broken", b+1, 0).Err()

\t// Bug 1：下面两次直接覆盖写 1，没有使用原子递增 Incr！
\tfor i := 0; i < 2; i++ {
\t\t// TODO: 改为 rdb.Incr(ctx, "views:atomic")
\t\t_ = rdb.Set(ctx, "views:atomic", 1, 0).Err()
\t}

\t// Bug 2：WATCH 监视错了键名（写了 "wrong:key" 而不是 "stock:sku1"），导致并发冲突没被拦住！
\tif err := rdb.Set(ctx, "stock:sku1", 1, 0).Err(); err != nil {
\t\treturn err
\t}
\terr := rdb.Watch(ctx, func(tx *redis.Tx) error {
\t\tcur, err := tx.Get(ctx, "stock:sku1").Int()
\t\tif err != nil || cur <= 0 {
\t\t\treturn err
\t\t}
\t\tif err := rdb.Decr(ctx, "stock:sku1").Err(); err != nil {
\t\t\treturn err
\t\t}
\t\t_, err = tx.TxPipelined(ctx, func(p redis.Pipeliner) error {
\t\t\tp.Set(ctx, "stock:sku1", cur-1, 0)
\t\t\treturn nil
\t\t})
\t\treturn err
\t}, "wrong:key") // TODO: 监视真实的库存键 "stock:sku1"

\t// 3) MULTI/EXEC 不回滚验证
\t_ = rdb.Set(ctx, "bad_num", "not-an-int", 0).Err()
\t_, _ = rdb.TxPipelined(ctx, func(p redis.Pipeliner) error {
\t\tp.Incr(ctx, "bad_num")
\t\tp.Set(ctx, "tx:survived", "yes", 0)
\t\treturn nil
\t})
\tfmt.Println("WATCH 是否拦截冲突:", errors.Is(err, redis.TxFailedErr))
\treturn rdb.Set(ctx, "audit:watch_blocked", errors.Is(err, redis.TxFailedErr), 0).Err()`,
    solution: `\tif err := rdb.Set(ctx, "views:broken", 0, 0).Err(); err != nil {
\t\treturn err
\t}
\ta, _ := rdb.Get(ctx, "views:broken").Int()
\tb, _ := rdb.Get(ctx, "views:broken").Int()
\t_ = rdb.Set(ctx, "views:broken", a+1, 0).Err()
\t_ = rdb.Set(ctx, "views:broken", b+1, 0).Err()

\tfor i := 0; i < 2; i++ {
\t\tif err := rdb.Incr(ctx, "views:atomic").Err(); err != nil {
\t\t\treturn err
\t\t}
\t}

\tif err := rdb.Set(ctx, "stock:sku1", 1, 0).Err(); err != nil {
\t\treturn err
\t}
\terr := rdb.Watch(ctx, func(tx *redis.Tx) error {
\t\tcur, err := tx.Get(ctx, "stock:sku1").Int()
\t\tif err != nil || cur <= 0 {
\t\t\treturn err
\t\t}
\t\tif err := rdb.Decr(ctx, "stock:sku1").Err(); err != nil {
\t\t\treturn err
\t\t}
\t\t_, err = tx.TxPipelined(ctx, func(p redis.Pipeliner) error {
\t\t\tp.Set(ctx, "stock:sku1", cur-1, 0)
\t\t\treturn nil
\t\t})
\t\treturn err
\t}, "stock:sku1")

\t_ = rdb.Set(ctx, "bad_num", "not-an-int", 0).Err()
\t_, _ = rdb.TxPipelined(ctx, func(p redis.Pipeliner) error {
\t\tp.Incr(ctx, "bad_num")
\t\tp.Set(ctx, "tx:survived", "yes", 0)
\t\treturn nil
\t})
\tfmt.Println("WATCH 是否拦截冲突:", errors.Is(err, redis.TxFailedErr))
\treturn rdb.Set(ctx, "audit:watch_blocked", errors.Is(err, redis.TxFailedErr), 0).Err()`,
    verify: `broken, _ := rdb.Get(ctx, "views:broken").Int()
atomic, e1 := rdb.Get(ctx, "views:atomic").Int()
expect("复现丢失更新(1)并用 INCR 修复为 2", broken == 1 && e1 == nil && atomic == 2, fmt.Sprintf("broken=%d atomic=%d", broken, atomic))
blocked, e2 := rdb.Get(ctx, "audit:watch_blocked").Result()
expect("WATCH 准确捕获库存并发修改并拒绝提交", e2 == nil && blocked == "1", blocked)
survived, e3 := rdb.Get(ctx, "tx:survived").Result()
expect("证实 MULTI/EXEC 运行期错误不回滚后续命令", e3 == nil && survived == "yes", survived)`,
    task: '修复两处并发漏洞：① 将 views:atomic 改为 INCR 原子递增；② 修复 WATCH 监视的键名为 stock:sku1，拦截并发超卖提交。',
    hints: [
      '循环里把 `rdb.Set(ctx, "views:atomic", 1, 0)` 改成 `rdb.Incr(ctx, "views:atomic")`。',
      '把 `rdb.Watch(..., "wrong:key")` 最后一个参数改成 `"stock:sku1"`，触发 `redis.TxFailedErr`。'
    ],
    question: '在 Redis `MULTI/EXEC` 事务中，第一条是 `SET a 1`，第二条对字符串执行 `INCR not_number` 报错，执行完后键 `a` 的状态是？',
    options: [
      '自动回滚，a 不存在',
      'a 依然会被成功写入为 1，Redis 事务不支持运行期自动回滚',
      '整个 Redis 实例会重启恢复'
    ],
    answer: 1,
    explanation: 'Redis 事务只保证排队命令隔离执行，不提供关系型数据库式的运行时回滚。第二条命令运行期报错不会撤销第一条已经成功的写入。',
    source: 'https://redis.io/docs/latest/develop/using-commands/transactions/',
    references: [
      { title: 'Redis Transactions 官方文档', note: 'MULTI / EXEC / WATCH 语义及不回滚的官方解释', url: 'https://redis.io/docs/latest/develop/using-commands/transactions/' },
      { title: 'go-redis/v9 API 参考（Watch / TxPipelined）', note: 'go-redis 事务与乐观锁标准写法', url: 'https://pkg.go.dev/github.com/redis/go-redis/v9' }
    ]
  },
  {
    id: 'lua-ratelimit',
    module: '04 · 高并发与分布式锁',
    tag: 'Lua 限流',
    shortTitle: 'Lua 脚本与接口限流',
    title: '接口防刷限流：用 Lua 脚本把判断与修改合为一体',
    minutes: 20,
    kind: '真实实验',
    goal: '编写生产级安全 Lua 脚本，落地固定窗口与滑动窗口（ZSet）两种限流器。',
    scenario: {
      title: '线上现场：短信接口被脚本狂刷，一晚烧掉 2 万元短信费',
      problem: '需要限制每个 IP/用户每 10 秒最多调用 3 次接口。如果先在 Go 里 `INCR` 再 `EXPIRE`，两步之间断网会导致该用户被永久封禁；而且用固定窗口在 00:09 和 00:11 边界处还能被刷出双倍流量！',
      impact: '没有服务端原子限流脚本，要么出现永久脏键，要么在高并发下被轻松绕过额度。'
    },
    commands: [
      { cmd: 'EVAL / EVALSHA', desc: '在 Redis 主线程内原子执行 Lua 脚本（go-redis 自动缓存 SHA1）' },
      { cmd: 'KEYS[1] / ARGV[1]', desc: '脚本传参铁律：键名走 KEYS，业务参数走 ARGV，严禁字符串拼接' },
      { cmd: 'ZREMRANGEBYSCORE + ZCARD + ZADD', desc: 'ZSet + Lua 实现精确滑动窗口限流' }
    ],
    body: `## 概念与原理：Redis 内嵌 Lua 引擎如何实现“复合原子操作”？

当业务需要「先读值 → 做 \`if\` 条件判断 → 再修改或设过期」（如限流、抢库存、安全释放锁）时，单条命令做不到，\`WATCH\` 在高并发下又会反复重试失败。

Redis 内置了一个轻量级 **Lua 解释器**。执行 Lua 脚本时，整个脚本会被当作**“一条超大单命令”**在主线程里一口气跑完：
1. **绝对隔离**：脚本运行期间，其他客户端发来的任何命令都会排队等待，不会插队；
2. **极速降 RTT**：把原本 3~4 次网络往返合并成 **1 次往返**；
3. **\`EVALSHA\` 摘要缓存机制**：\`go-redis\` 的 \`redis.NewScript\` 会在本地算出脚本的 SHA1 摘要，调用时优先发 \`EVALSHA <sha1>\`（省掉重复传脚本文本的带宽）；如果 Redis 刚重启报 \`NOSCRIPT\`，\`go-redis\` 会自动回退发送完整 \`EVAL\` 并将脚本缓存到服务端！（Redis 7.0+ 还新增了服务端持久化管理的 **Redis Functions**，适合跨多语言团队统一治理脚本库。）

## 常用写法与传参铁律

\`\`\`go
// ✅ 正确：脚本固定，键通过 KEYS[] 传，业务参数通过 ARGV[] 传
script := redis.NewScript(\`
  local n = redis.call('INCR', KEYS[1])
  if n == 1 then redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1])) end
  if n > tonumber(ARGV[2]) then return 0 end
  return 1
\`)
allowed, err := script.Run(ctx, rdb, []string{"rl:fixed:u1"}, 10, 3).Int()
\`\`\`

**写 Lua 脚本的三条保命铁律**：
- **必须短小 O(1)/有界**：Lua 占用命令主线程，里面写个长循环会把整个 Redis 卡死（默认超 5 秒触发 \`lua-time-limit\` 告警）；
- **严禁把动态参数拼接进脚本文本**：不仅有脚本注入风险，还会把每个用户都编译成一份新脚本撑爆 Redis 脚本缓存，且破坏 Redis Cluster 对 \`KEYS[]\` 槽位的静态路由校验；
- **先校验参数再写入**：Lua 运行期报错**同样不会回滚**之前已执行的写命令！

## 从防刷实践引出：后端四大经典限流算法全景

| 限流算法 | Redis 实现核心 | 特点与适用场景 |
| --- | --- | --- |
| **固定窗口（Counter）** | \`INCR + EXPIRE\`（Lua） | 仅占 1 个整数、O(1) 极省内存；**缺点：窗口交界处可能涌入 2 倍突发流量** |
| **滑动窗口（Sliding Log）** | **ZSet + Lua**（\`ZREMRANGEBYSCORE\` + \`ZCARD\` + \`ZADD\`） | 任意滚动时间段内严格不超限，消除边界突发；**缺点：高 QPS 阈值下成员占内存较多** |
| 漏桶（Leaky Bucket） | 固定速率匀速流出 | 绝对平滑输出流量，适合保护下游脆弱系统，但无法应对合法短时突发 |
| **令牌桶（Token Bucket）** | Hash 存当前令牌数与上次补充时间 + Lua 按时间差懒补充 | **API 网关最常用**：既控平均速率，又允许桶容量内的合法短时突发，且仅占 O(1) 内存 |`,
    pitfalls: [
      {
        wrong: '用 `fmt.Sprintf` 把 userID 和限流阈值直接拼进 Lua 字符串里，每次调用都是不同脚本。',
        right: '固定一份脚本模板，键通过 `KEYS` 切片传，参数通过 `ARGV` 传，才能命中 `EVALSHA` 缓存且避免内存泄漏。'
      },
      {
        wrong: '忘了在 `n == 1` 时设 `EXPIRE`，或者在 `n > limit` 后依然无限制 `INCR` 却不设上限校验。',
        right: '首次计数立即在同一脚本内设过期；更严谨的写法可以在 `PTTL == -1` 时补设过期兜底。'
      }
    ],
    comparison: [
      { name: '固定窗口 (INCR+Lua)', strength: '1 个整数极省内存，O(1) 极快', cost: '窗口边界可能出现 2 倍瞬间突发' },
      { name: '滑动窗口 (ZSet+Lua)', strength: '任意时间段内流量严格不超限，边界平滑', cost: '需存窗口内每次请求记录，高 QPS 阈值下内存开销大' }
    ],
    imports: [],
    example: `\t// 固定窗口原子限流脚本：10 秒内最多放行 3 次
\tfixedWindow := redis.NewScript(\`
local n = redis.call('INCR', KEYS[1])
if n == 1 then
  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]))
end
if n > tonumber(ARGV[2]) then
  return 0
end
return 1
\`)
\tallowedFixed := 0
\tfor i := 1; i <= 5; i++ {
\t\tok, err := fixedWindow.Run(ctx, rdb, []string{"rl:fixed:u1"}, 10, 3).Int()
\t\tif err != nil {
\t\t\treturn err
\t\t}
\t\tif ok == 1 {
\t\t\tallowedFixed++
\t\t}
\t\tfmt.Printf("[固定窗口] 第 %d 次请求 -> allowed=%v\\n", i, ok == 1)
\t}

\t// 滑动窗口原子限流脚本（ZSet）：窗口 1000ms 内最多放行 2 次
\tslidingWindow := redis.NewScript(\`
local now = tonumber(ARGV[1])
local win = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - win)
if redis.call('ZCARD', KEYS[1]) >= limit then
  return 0
end
redis.call('ZADD', KEYS[1], now, ARGV[4])
redis.call('PEXPIRE', KEYS[1], win)
return 1
\`)
\t// 模拟 4 次请求时间戳：1000, 1200, 1500(被拦), 2100(1000已滑出窗口，放行!)
\tallowedSlide := 0
\tfor i, ts := range []int{1000, 1200, 1500, 2100} {
\t\tok, err := slidingWindow.Run(ctx, rdb, []string{"rl:slide:u1"}, ts, 1000, 2, fmt.Sprintf("req-%d", i)).Int()
\t\tif err != nil {
\t\t\treturn err
\t\t}
\t\tif ok == 1 {
\t\t\tallowedSlide++
\t\t}
\t\tfmt.Printf("[滑动窗口] ts=%d -> allowed=%v\\n", ts, ok == 1)
\t}
\tif err := rdb.Set(ctx, "audit:fixed_allowed", allowedFixed, 0).Err(); err != nil {
\t\treturn err
\t}
\treturn rdb.Set(ctx, "audit:slide_allowed", allowedSlide, 0).Err()`,
    challenge: `\t// 场景：修复固定窗口限流脚本的两个 Bug：
\t// Bug 1：首次计数 (n == 1) 时忘了设置 EXPIRE，导致用户永久累计！
\t// Bug 2：超过限额 tonumber(ARGV[2]) 时依然返回了 1（放行），导致 5 次全通过！
\tfixedWindow := redis.NewScript(\`
local n = redis.call('INCR', KEYS[1])
-- TODO 1: 如果 n == 1，调用 EXPIRE 给 KEYS[1] 设置 tonumber(ARGV[1]) 秒过期
-- TODO 2: 如果 n > tonumber(ARGV[2])，返回 0 拒绝请求
return 1
\`)
\tallowedFixed := 0
\tfor i := 1; i <= 5; i++ {
\t\tok, err := fixedWindow.Run(ctx, rdb, []string{"rl:fixed:u1"}, 10, 3).Int()
\t\tif err != nil {
\t\t\treturn err
\t\t}
\t\tif ok == 1 {
\t\t\tallowedFixed++
\t\t}
\t\tfmt.Printf("[固定窗口] 第 %d 次请求 -> allowed=%v\\n", i, ok == 1)
\t}

\t// 滑动窗口脚本（已实现，可观察 ts=2100 滑出后的放行效果）
\tslidingWindow := redis.NewScript(\`
local now = tonumber(ARGV[1])
local win = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - win)
if redis.call('ZCARD', KEYS[1]) >= limit then
  return 0
end
redis.call('ZADD', KEYS[1], now, ARGV[4])
redis.call('PEXPIRE', KEYS[1], win)
return 1
\`)
\tallowedSlide := 0
\tfor i, ts := range []int{1000, 1200, 1500, 2100} {
\t\tok, err := slidingWindow.Run(ctx, rdb, []string{"rl:slide:u1"}, ts, 1000, 2, fmt.Sprintf("req-%d", i)).Int()
\t\tif err != nil {
\t\t\treturn err
\t\t}
\t\tif ok == 1 {
\t\t\tallowedSlide++
\t\t}
\t}
\tif err := rdb.Set(ctx, "audit:fixed_allowed", allowedFixed, 0).Err(); err != nil {
\t\treturn err
\t}
\treturn rdb.Set(ctx, "audit:slide_allowed", allowedSlide, 0).Err()`,
    solution: `\tfixedWindow := redis.NewScript(\`
local n = redis.call('INCR', KEYS[1])
if n == 1 then
  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]))
end
if n > tonumber(ARGV[2]) then
  return 0
end
return 1
\`)
\tallowedFixed := 0
\tfor i := 1; i <= 5; i++ {
\t\tok, err := fixedWindow.Run(ctx, rdb, []string{"rl:fixed:u1"}, 10, 3).Int()
\t\tif err != nil {
\t\t\treturn err
\t\t}
\t\tif ok == 1 {
\t\t\tallowedFixed++
\t\t}
\t}
\tslidingWindow := redis.NewScript(\`
local now = tonumber(ARGV[1])
local win = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - win)
if redis.call('ZCARD', KEYS[1]) >= limit then
  return 0
end
redis.call('ZADD', KEYS[1], now, ARGV[4])
redis.call('PEXPIRE', KEYS[1], win)
return 1
\`)
\tallowedSlide := 0
\tfor i, ts := range []int{1000, 1200, 1500, 2100} {
\t\tok, err := slidingWindow.Run(ctx, rdb, []string{"rl:slide:u1"}, ts, 1000, 2, fmt.Sprintf("req-%d", i)).Int()
\t\tif err != nil {
\t\t\treturn err
\t\t}
\t\tif ok == 1 {
\t\t\tallowedSlide++
\t\t}
\t}
\tif err := rdb.Set(ctx, "audit:fixed_allowed", allowedFixed, 0).Err(); err != nil {
\t\treturn err
\t}
\treturn rdb.Set(ctx, "audit:slide_allowed", allowedSlide, 0).Err()`,
    verify: `f, e1 := rdb.Get(ctx, "audit:fixed_allowed").Int()
expect("固定窗口 5 次请求精确放行 3 次、拦截 2 次", e1 == nil && f == 3, fmt.Sprint(f))
ttl, e2 := rdb.TTL(ctx, "rl:fixed:u1").Result()
expect("固定窗口限流键带有 10 秒内 TTL", e2 == nil && ttl > 0 && ttl <= 10*time.Second, fmt.Sprint(ttl))
s, e3 := rdb.Get(ctx, "audit:slide_allowed").Int()
expect("滑动窗口放行 3 次（含窗口滑出后的 ts=2100）", e3 == nil && s == 3, fmt.Sprint(s))`,
    task: '补全 fixedWindow Lua 脚本：首次计数设 EXPIRE 防止永久限流，超额时返回 0 精准拦截第 4、5 次请求。',
    hints: [
      '首次设过期：`if n == 1 then redis.call(\'EXPIRE\', KEYS[1], tonumber(ARGV[1])) end`。',
      '超额拦截：`if n > tonumber(ARGV[2]) then return 0 end`。'
    ],
    question: '为什么在 Go 中写 Redis Lua 脚本时，必须通过 `KEYS` 和 `ARGV` 传参，而不是用 `fmt.Sprintf` 把用户 ID 直接拼进脚本字符串？',
    options: [
      'Lua 不支持字符串字面量',
      '避免每个用户生成不同脚本文本撑爆服务端脚本缓存，同时防止脚本注入并满足 Cluster 路由规则',
      '用 KEYS 传参能自动支持事务回滚'
    ],
    answer: 1,
    explanation: 'Redis 会按 SHA1 缓存所有执行过的 Lua 脚本；如果把动态 ID 拼进源码，成千上万个不同脚本会吃爆脚本缓存，还会破坏 Cluster 对键所在槽的静态检查。',
    source: 'https://redis.io/docs/latest/develop/programmability/eval-intro/',
    references: [
      { title: 'Redis Lua Scripting 官方入门', note: 'EVAL / EVALSHA 原子执行、KEYS/ARGV 规范与超时限制', url: 'https://redis.io/docs/latest/develop/programmability/eval-intro/' },
      { title: 'Redis 官方架构模式（限流）', note: '官方限流模式与常见并发结构', url: 'https://redis.io/docs/latest/develop/use/patterns/' }
    ]
  },
  {
    id: 'distributed-lock',
    module: '04 · 高并发与分布式锁',
    tag: '分布式锁',
    shortTitle: '分布式锁与安全释放',
    title: '分布式锁实战：SET NX PX、防误删与真实边界',
    minutes: 20,
    kind: '真实实验',
    goal: '手写安全的互斥加锁与 Lua 原子校验释放，认清锁超时与外部资源保护的真实边界。',
    scenario: {
      title: '线上现场：定时任务连发两笔账单，查日志发现锁被上一个节点删了！',
      problem: '节点 A 拿到锁（TTL 5 秒）后因 GC/慢 SQL 卡了 7 秒；第 5 秒锁自动过期，节点 B 成功拿到同名锁正在执行；第 7 秒 A 醒来执行 `DEL lock:billing`，直接把 B 正在用的锁给删了！节点 C 立刻冲进来，两台机器同时扣款！',
      impact: '直接 `DEL` 解锁会产生连环误删雪崩；把 Redis 锁当成“万能强一致保护”更是高危隐患。'
    },
    commands: [
      { cmd: 'SET lock:job token NX PX 10000', desc: '原子互斥加锁（仅不存在时写入）+ 10s 租约防死锁' },
      { cmd: 'Lua: GET == token then DEL', desc: '原子校验所有权再释放，绝不误删别人的锁' }
    ],
    body: `## 概念介绍：什么是分布式锁？为什么单机 Mutex 不够用？

在多实例微服务集群中，Go 标准库的 \`sync.Mutex\` 只能锁住当前这 1 台机器里的协程，拦不住隔壁机器同时跑同一个定时任务或同时重建缓存。**分布式锁**借助所有实例共同可见的外部协调服务（Redis），确保同一时刻最多只有一个节点进入临界区。

## 分布式锁的完整演进原理（每一步填掉一个线上大坑）

| 演进阶段 | 写法 | 解决了什么 / 还剩什么漏洞？ |
| --- | --- | --- |
| 第 1 版（危险） | \`SETNX lock 1\` + \`EXPIRE lock 10\` | 两步非原子，中间进程崩溃变**永久死锁** |
| 第 2 版（仍有坑） | \`SET lock 1 NX PX 10000\` + 直接 \`DEL lock\` | 解决了死锁，但 A 业务超时锁过期后醒来直接 \`DEL\`，会**误删 B 的锁** |
| **第 3 版（生产基础标准）** | \`SET lock <uuid> NX PX 10000\` + **Lua 校验 uuid 再 DEL** | 原子互斥 + 租约防死锁 + 原子归属校验防误删 |
| 第 4 版（长任务进阶） | 第 3 版 + **Watchdog 自动续期协程** | 业务未完成前每隔 \`TTL/3\` 用 Lua 续期，进程真正挂了才自然到期释放 |

### 核心写法：为什么解锁连 \`GET + DEL\` 也必须写进 Lua？
\`\`\`lua
-- 解锁脚本：校验当前锁值确属自己，再原子删除
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
\`\`\`
如果把 \`GET\` 和 \`DEL\` 拆成两条 Go 调用：A 在 \`GET\` 校验通过的瞬间发生 GC 停顿，锁恰好过期并被 B 拿走，A 恢复后继续发出的 \`DEL\` 依然会把 B 的锁删掉！放进 Lua 才能彻底闭合窗口。

## 深度原理与架构边界：Redis 分布式锁能保证 100% 安全吗？

必须清醒认识两个底层边界，这也是高级后端面试高频考点：
1. **租约到期不会“杀掉”旧进程**：即使加了 Lua 安全释放，如果节点 A 卡顿超过锁 TTL 后醒来继续执行 SQL，仍可能与新持锁节点 B 同时写数据库！
   - **终极防线（Fencing Token / 数据库约束）**：让下游数据库校验单调递增版本号（乐观锁 \`UPDATE ... WHERE version = ?\`）或唯一索引（防重复下单/重复扣款）。
2. **主从异步复制丢锁问题**：主节点刚写完锁还没异步同步到从节点就宕机，从节点升主后没有这把锁，第二个客户端就能再次拿到同名锁。（业界提出过跨多个独立主节点多数派加锁的 Redlock，但也因时钟跳跃与停顿争议备受质疑）。

> **工程黄金法则**：把 Redis 分布式锁定位为 **「效率优化」**（避免多台机器重复干重活、挡住并发缓存重建）；把 **数据库唯一索引 / 乐观锁 / 幂等状态机** 定位为 **「正确性底线」**！`,
    pitfalls: [
      {
        wrong: '解锁时直接调用 `rdb.Del(ctx, lockKey)`，或者先 `Get` 校验相等后再调 `Del`。',
        right: '必须把「比对 token」和「删除」放进同一段 Lua 脚本，原子执行。'
      },
      {
        wrong: '凡事都要上分布式锁，连防止同一订单重复创建都只靠 Redis 锁而不建数据库唯一索引。',
        right: 'Redis 主从异步切换可能丢锁、GC 卡顿可能超时；涉及数据正确性时，数据库唯一约束/条件更新才是最终防线。'
      }
    ],
    comparison: [
      { name: 'Redis 分布式锁', strength: '轻量高性能，适合防定时任务重复跑、防缓存并发重建', cost: '受租约超期与主从异步复制限制，不宜单独承载强一致正确性' },
      { name: '数据库唯一约束 / 乐观锁', strength: '与业务数据同事务提交，天然强一致兜底', cost: '高并发冲突时直接消耗数据库连接与锁资源' }
    ],
    imports: ['time'],
    example: `\tlockKey := "lock:billing:202611"
\t// 1) 节点 A 互斥加锁（带 10s 租约和唯一 token）
\tokA, err := rdb.SetNX(ctx, lockKey, "token-node-A", 10*time.Second).Result()
\tif err != nil {
\t\treturn err
\t}
\t// 2) 节点 B 此时抢锁应当失败
\tokB, err := rdb.SetNX(ctx, lockKey, "token-node-B", 10*time.Second).Result()
\tif err != nil {
\t\treturn err
\t}
\tfmt.Printf("A 加锁=%v, B 抢锁=%v\\n", okA, okB)

\t// 3) 模拟锁过期后已由节点 B 持有，此时节点 A 醒来尝试释放
\tif err := rdb.Set(ctx, lockKey, "token-node-B", 10*time.Second).Err(); err != nil {
\t\treturn err
\t}
\trelease := redis.NewScript(\`
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0\`)

\tdelByA, err := release.Run(ctx, rdb, []string{lockKey}, "token-node-A").Int()
\tif err != nil {
\t\treturn err
\t}
\tfmt.Println("旧持有者 A 尝试释放（应被拒绝=0）:", delByA)
\tif err := rdb.Set(ctx, "audit:b_blocked", !okB, 0).Err(); err != nil {
\t\treturn err
\t}
\treturn rdb.Set(ctx, "audit:a_deleted", delByA, 0).Err()`,
    challenge: `\tlockKey := "lock:billing:202611"
\t// Bug 1：用 Set 覆盖写代替了互斥 SetNX，导致 B 也能覆盖抢走 A 的锁！
\tif err := rdb.Set(ctx, lockKey, "token-node-A", 10*time.Second).Err(); err != nil {
\t\treturn err
\t}
\t// TODO 1: 改为 rdb.SetNX(ctx, lockKey, "token-node-B", 10*time.Second).Result() 验证互斥失败
\tokB := true
\t_ = rdb.Set(ctx, lockKey, "token-node-B", 10*time.Second).Err()

\t// 模拟锁过期后已由节点 B 持有，节点 A 醒来尝试释放
\tif err := rdb.Set(ctx, lockKey, "token-node-B", 10*time.Second).Err(); err != nil {
\t\treturn err
\t}
\t// Bug 2：释放脚本直接 DEL，没有校验 KEYS[1] 的值是否等于 ARGV[1]（token-node-A）！
\trelease := redis.NewScript(\`
-- TODO 2: 仅当 redis.call('GET', KEYS[1]) == ARGV[1] 时才执行 DEL，否则返回 0
return redis.call('DEL', KEYS[1])
\`)
\tdelByA, err := release.Run(ctx, rdb, []string{lockKey}, "token-node-A").Int()
\tif err != nil {
\t\treturn err
\t}
\tfmt.Printf("B 首次抢锁=%v, 旧持有者 A 删除锁数=%d\\n", okB, delByA)
\tif err := rdb.Set(ctx, "audit:b_blocked", !okB, 0).Err(); err != nil {
\t\treturn err
\t}
\treturn rdb.Set(ctx, "audit:a_deleted", delByA, 0).Err()`,
    solution: `\tlockKey := "lock:billing:202611"
\tif _, err := rdb.SetNX(ctx, lockKey, "token-node-A", 10*time.Second).Result(); err != nil {
\t\treturn err
\t}
\tokB, err := rdb.SetNX(ctx, lockKey, "token-node-B", 10*time.Second).Result()
\tif err != nil {
\t\treturn err
\t}
\tif err := rdb.Set(ctx, lockKey, "token-node-B", 10*time.Second).Err(); err != nil {
\t\treturn err
\t}
\trelease := redis.NewScript(\`
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0\`)
\tdelByA, err := release.Run(ctx, rdb, []string{lockKey}, "token-node-A").Int()
\tif err != nil {
\t\treturn err
\t}
\tfmt.Printf("B 首次抢锁=%v, 旧持有者 A 删除锁数=%d\\n", okB, delByA)
\tif err := rdb.Set(ctx, "audit:b_blocked", !okB, 0).Err(); err != nil {
\t\treturn err
\t}
\treturn rdb.Set(ctx, "audit:a_deleted", delByA, 0).Err()`,
    verify: `blocked, e1 := rdb.Get(ctx, "audit:b_blocked").Result()
expect("锁被 A 持有时，B 的 SetNX 抢锁失败", e1 == nil && blocked == "1", blocked)
delA, e2 := rdb.Get(ctx, "audit:a_deleted").Int()
expect("旧持有者 A 释放返回 0（未误删）", e2 == nil && delA == 0, fmt.Sprint(delA))
owner, e3 := rdb.Get(ctx, "lock:billing:202611").Result()
expect("当前锁依然安全归属于 token-node-B", e3 == nil && owner == "token-node-B", owner)`,
    task: '修复分布式锁两处高危漏洞：① 用 SetNX 保证加锁互斥；② 补全释放 Lua 脚本，校验 token 一致才允许 DEL。',
    hints: [
      '用 `okB, err := rdb.SetNX(ctx, lockKey, "token-node-B", 10*time.Second).Result()` 替换覆盖写，确认 `okB` 为 `false`。',
      'Lua 释放脚本：`if redis.call(\'GET\', KEYS[1]) == ARGV[1] then return redis.call(\'DEL\', KEYS[1]) end return 0`。'
    ],
    question: '即使使用了「SET NX PX + Lua 比对 token 释放」，如果持锁节点 A 因长 GC 暂停超过锁 TTL 后醒来写数据库，会发生什么？',
    options: [
      'Redis 会自动通知数据库拒绝 A 的写入',
      'A 依然可能执行数据库写入与新持锁节点 B 冲突，因此数据正确性仍需数据库唯一约束/版本号兜底',
      'Lua 脚本会自动回滚 A 之前的逻辑'
    ],
    answer: 1,
    explanation: 'Redis 锁的租期过期只会删除 Redis 里的键，无法强制终止正在运行的客户端进程。Lua 校验只能防止误删别人的锁，最终业务数据安全仍需 DB 唯一约束、乐观锁或 Fencing Token 保护。',
    source: 'https://redis.io/docs/latest/develop/clients/patterns/distributed-locks/',
    references: [
      { title: 'Redis Distributed Locks 官方文档', note: 'SET NX PX、Lua 原子释放与 Redlock 算法规范', url: 'https://redis.io/docs/latest/develop/clients/patterns/distributed-locks/' },
      { title: 'Martin Kleppmann: How to do distributed locking', note: 'GC 停顿、Fencing Token 与分布式锁边界经典分析', url: 'https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html' }
    ]
  }
];
