import type { LessonSeed } from '../course';

export const module2Structures: LessonSeed[] = [
  {
    id: 'string-ttl',
    module: '02 · 数据结构建模',
    tag: 'TTL / 原子消费',
    shortTitle: 'String 与一次性凭证',
    title: '验证码与一次性凭证：TTL 原子写入与防重复使用',
    minutes: 15,
    kind: '真实实验',
    goal: '掌握原子带 TTL 写入与 GETDEL 一次性消费，杜绝永久残留键与验证码重放漏洞。',
    scenario: {
      title: '线上现场：短信验证码竟能被同一请求重放登录两次',
      problem: '旧代码先 SET 再 EXPIRE，服务发布重启恰好打断两步之间，导致一批验证码永不过期；校验时先 GET 比对再 DEL，并发请求下同一验证码通过了两次验证。',
      impact: '造成短信验证码重放安全漏洞，且没有 TTL 的临时键长期堆积撑爆 Redis 内存。'
    },
    commands: [
      { cmd: 'SET key val EX 60', desc: '单条命令原子完成写入 + 设置 60 秒有效期' },
      { cmd: 'GETDEL key', desc: '原子读取并立即删除键（Redis 6.2+ 一次性消费利器）' },
      { cmd: 'PTTL key', desc: '查剩余毫秒数（>0 倒计时 / -1 永不过期 / -2 不存在）' },
      { cmd: 'SET key val KEEPTTL', desc: '覆盖值时显式保留原过期时间（普通 SET 会清除旧 TTL！）' }
    ],
    body: `## 概念介绍：String 类型到底能存什么？

**String（字符串）** 是 Redis 最基础、使用最广的数据类型。别被名字误导——它不只是存文本，本质上是**二进制安全的字节序列**，单个值最大支持 **512 MB**：
- **纯文本 / JSON**：验证码 \`"049218"\`、文章详情 JSON、HTML 片段；
- **64 位有符号整数 / 浮点数**：阅读量、库存、限流计数（原生支持 \`INCR / DECR / INCRBY\`）；
- **二进制数据**：图片缩略图、Protobuf 字节流、压缩后的缓存块（中间允许包含 \`\\0\` 空字节）。

## 底层技术原理：SDS 与三种内部编码

### 1. 为什么 Redis 不用 C 原生字符串，而自研 SDS？
C 字符串靠末尾的 \`\\0\` 判断结束，存在三个硬伤：取长度要 O(N) 扫描、不能存含 \`\\0\` 的二进制内容、拼接易缓冲区溢出。Redis 设计了 **SDS（Simple Dynamic String，简单动态字符串）**：

\`\`\`text
SDS 内存结构：
┌────────┬────────┬────────┬───────────────────────┬────┐
│ len    │ alloc  │ flags  │  buf: "049218" ...    │ \\0 │
│ 已用长  │ 已分配  │ 类型头  │  实际字节（二进制安全） │    │
└────────┴────────┴────────┴───────────────────────┴────┘
\`\`\`

- **O(1) 获取长度**：\`STRLEN\` 直接读 \`len\` 字段；
- **二进制安全**：按 \`len\` 读取字节，完整保留前导零 \`"001234"\` 和任意二进制字节；
- **空间预分配**：追加内容时减少频繁内存重分配。

### 2. 三种内部编码（可通过 \`OBJECT ENCODING key\` 观察）

| 内部编码 | 触发条件 | 原理与内存优势 |
| --- | --- | --- |
| \`int\` | 值可解析为 64 位整数 | 直接把整数塞进 \`redisObject.ptr\` 指针位，**省掉整块 SDS 内存分配**！ |
| \`embstr\` | 较短的字符串（64 位下实测 ≤ 44 字节） | \`redisObject\` 头与 SDS 合并在**同一块连续内存**中，一次分配、极佳 CPU 缓存局部性 |
| \`raw\` | 超过阈值的大字符串（64 位下实测 ≥ 45 字节） | \`redisObject\` 与 SDS 分开两次分配，方便独立扩容 |

### 3. TTL 过期是怎么实现的？
Redis 在数据库里单独维护了一张 **过期字典（\`expires dict\`）**，记录 \`Key → 过期绝对毫秒时间戳\`。到点后并非立刻精准扫清内存，而是采用 **「惰性删除 + 定期抽样删除」** 组合：
- **惰性删除**：访问该 Key 时先比对过期字典，已过期则当场删除并返回 \`redis.Nil\`（保证逻辑上**绝不会读到过期数据**）；
- **定期删除**：后台周期性随机抽样检查带 TTL 的键并清理，防止长期不被访问的过期键占着内存不放。

## 常用写法对照（redis-cli vs Go）

| 业务操作 | redis-cli 写法 | go-redis 写法 |
| --- | --- | --- |
| 原子写入 + 过期 | \`SET otp:1001 "049218" EX 60\` | \`rdb.Set(ctx, "otp:1001", "049218", 60*time.Second)\` |
| 不存在才写（互斥） | \`SET k v NX EX 60\` | \`rdb.SetNX(ctx, "k", "v", 60*time.Second)\` |
| 覆盖值并保留原 TTL | \`SET k newv KEEPTTL\` | \`rdb.Set(ctx, "k", "newv", redis.KeepTTL)\` |
| 一次性原子消费 | \`GETDEL ticket:abc\` | \`rdb.GetDel(ctx, "ticket:abc").Result()\` |
| 批量读写（降 RTT） | \`MGET k1 k2\` / \`MSET k1 v1 k2 v2\` | \`rdb.MGet(ctx, "k1", "k2")\` |
| 查毫秒剩余寿命 | \`PTTL otp:1001\` | \`rdb.PTTL(ctx, "otp:1001").Result()\` |

## 从一次性凭证实践引出的三个核心注意点

1. **绝不把 \`SET\` 和 \`EXPIRE\` 拆成两条命令**：两步之间进程崩溃或断网，验证码就会变成永不过期（\`PTTL = -1\`）的垃圾键。必须用单条 \`SET key val EX 60\` 原子完成。
2. **普通 \`SET\` 覆盖会悄悄清掉旧 TTL**：对还剩 40 秒的键再执行不带过期的 \`SET\`，它会立刻变成永不过期！保留寿命必须显式传 \`redis.KeepTTL\`（注：\`INCR\` 修改数值默认会保留原 TTL）。
3. **一次性票据用 \`GETDEL\` 闭合并发重放窗口**：先 \`GET\` 比对再 \`DEL\`，两个并发请求可能同时读到有效票据导致重复消费；Redis 6.2+ 提供的 **\`GETDEL\`** 在服务端一条命令内原子“读出并销毁”，第二个并发请求必得 \`redis.Nil\`。（注：若验证码允许输错 3 次才作废，则需用 Lua 先核对正确再删除，并配合失败次数限流。）`,
    pitfalls: [
      {
        wrong: '把前导零的验证码（如 "001234"）当整数存储，导致读出来变成 1234 校验失败。',
        right: 'String 本质是二进制安全的字节序列，验证码始终按字符串原样存取。'
      },
      {
        wrong: '认为设置了 TTL 验证码就绝对安全，不限制 60 秒内的猜解次数。',
        right: 'TTL 只控制「有效期」，不控制「尝试频次」；必须单独加错误次数上限或接口限流。'
      }
    ],
    comparison: [],
    imports: ['errors', 'time'],
    example: `\t// 1) 短信验证码：原子写入 60 秒有效期（保留前导零）
\tif err := rdb.Set(ctx, "otp:user:1001", "049218", 60*time.Second).Err(); err != nil {
\t\treturn err
\t}
\tpttl, err := rdb.PTTL(ctx, "otp:user:1001").Result()
\tif err != nil {
\t\treturn err
\t}
\tfmt.Println("验证码剩余有效期:", pttl)

\t// 2) 一次性登录票据：写入后用 GetDel 原子消费，保证只能用一次
\tif err := rdb.Set(ctx, "ticket:login:abc", "user:1001", 30*time.Second).Err(); err != nil {
\t\treturn err
\t}
\tfirst, err := rdb.GetDel(ctx, "ticket:login:abc").Result()
\tif err != nil {
\t\treturn err
\t}
\tsecond, err2 := rdb.GetDel(ctx, "ticket:login:abc").Result()
\tfmt.Printf("第一次消费=%q, 第二次消费=%q (err=%v)\\n", first, second, err2)

\tif err := rdb.Set(ctx, "audit:first", first, 0).Err(); err != nil {
\t\treturn err
\t}
\treturn rdb.Set(ctx, "audit:second_blocked", errors.Is(err2, redis.Nil), 0).Err()`,
    challenge: `\t// 场景：修复登录验证码与一次性票据系统的两个安全漏洞：
\t// 漏洞 1：otp:user:1001 写入时 TTL 传了 0，导致验证码永不过期！应设为 60 秒。
\t// 漏洞 2：一次性票据 ticket:login:abc 只用了 Get 没用 GetDel，导致第二次重放竟然又成功了！
\tif err := rdb.Set(ctx, "otp:user:1001", "049218", 0).Err(); err != nil {
\t\treturn err
\t}

\tif err := rdb.Set(ctx, "ticket:login:abc", "user:1001", 30*time.Second).Err(); err != nil {
\t\treturn err
\t}
\t// TODO: 将两次 Get 改为原子消费 GetDel，确保票据只能被消费一次
\tfirst, err := rdb.Get(ctx, "ticket:login:abc").Result()
\tif err != nil {
\t\treturn err
\t}
\tsecond, err2 := rdb.Get(ctx, "ticket:login:abc").Result()
\tfmt.Printf("第一次消费=%q, 第二次消费=%q (err=%v)\\n", first, second, err2)

\tif err := rdb.Set(ctx, "audit:first", first, 0).Err(); err != nil {
\t\treturn err
\t}
\treturn rdb.Set(ctx, "audit:second_blocked", errors.Is(err2, redis.Nil), 0).Err()`,
    solution: `\tif err := rdb.Set(ctx, "otp:user:1001", "049218", 60*time.Second).Err(); err != nil {
\t\treturn err
\t}
\tif err := rdb.Set(ctx, "ticket:login:abc", "user:1001", 30*time.Second).Err(); err != nil {
\t\treturn err
\t}
\tfirst, err := rdb.GetDel(ctx, "ticket:login:abc").Result()
\tif err != nil {
\t\treturn err
\t}
\tsecond, err2 := rdb.GetDel(ctx, "ticket:login:abc").Result()
\tfmt.Printf("第一次消费=%q, 第二次消费=%q (err=%v)\\n", first, second, err2)

\tif err := rdb.Set(ctx, "audit:first", first, 0).Err(); err != nil {
\t\treturn err
\t}
\treturn rdb.Set(ctx, "audit:second_blocked", errors.Is(err2, redis.Nil), 0).Err()`,
    verify: `ttl, e1 := rdb.PTTL(ctx, "otp:user:1001").Result()
expect("验证码具备有效 TTL（≤ 60s）", e1 == nil && ttl > 0 && ttl <= 60*time.Second, fmt.Sprint(ttl))
first, e2 := rdb.Get(ctx, "audit:first").Result()
expect("第一次消费拿到 user:1001", e2 == nil && first == "user:1001", first)
blocked, e3 := rdb.Get(ctx, "audit:second_blocked").Result()
expect("第二次重放被阻断（redis.Nil）", e3 == nil && blocked == "1", blocked)
left, _ := rdb.Exists(ctx, "ticket:login:abc").Result()
expect("一次性票据已从 Redis 销毁", left == 0, fmt.Sprintf("exists=%d", left))`,
    task: '修复两个安全漏洞：① 给 otp:user:1001 原子设置 60 秒有效期；② 用 GetDel 替代 Get，确保一次性票据不可被重放。',
    hints: [
      '把 otp:user:1001 的过期参数从 `0` 改为 `60 * time.Second`。',
      '将两次 `rdb.Get(ctx, "ticket:login:abc")` 改为 `rdb.GetDel(ctx, "ticket:login:abc")`，第一次取出并删除，第二次自然收到 `redis.Nil`。'
    ],
    question: '一个原本还剩 50 秒过期的 String 键，执行 `SET key "new" `（未传 EX/PX/KEEPTTL）后，它的过期时间会怎样？',
    options: [
      '自动保留原来的 50 秒',
      '原过期时间被清除，变成永不过期（PTTL = -1）',
      '立即过期删除'
    ],
    answer: 1,
    explanation: '普通 SET 会重写整个键的元信息并移除原有 TTL。如果更新值时想保留剩余过期时间，必须显式传 `KEEPTTL`（go-redis 中使用 `redis.KeepTTL`）或重新指定新 TTL。',
    source: 'https://redis.io/docs/latest/commands/getdel/',
    references: [
      { title: 'Redis Strings 官方指南', note: 'String 语义、512MB 上限与典型场景', url: 'https://redis.io/docs/latest/develop/data-types/strings/' },
      { title: 'SET 命令官方参考', note: 'EX / PX / NX / XX / KEEPTTL 完整参数语义', url: 'https://redis.io/docs/latest/commands/set/' },
      { title: 'GETDEL 命令官方参考', note: 'Redis 6.2+ 原子读取并删除（一次性消费）', url: 'https://redis.io/docs/latest/commands/getdel/' }
    ]
  },
  {
    id: 'hash-object',
    module: '02 · 数据结构建模',
    tag: '购物车建模',
    shortTitle: 'Hash 局部更新与购物车',
    title: '用户资料与购物车：Hash 局部更新与 String JSON 抉择',
    minutes: 15,
    kind: '真实实验',
    goal: '用 Hash 实现字段级读写与原子数量增减，掌握 Hash 与 String(JSON) 的选型标准。',
    scenario: {
      title: '线上现场：并发改购物车和资料，总有一个人的修改莫名消失',
      problem: '早期把整个购物车序列化成一条 JSON String。用户几乎同时点了商品 A 加购和商品 B 加购，两个请求都读出旧 JSON、各自反序列化修改再覆盖写回，后写入的把前一个商品冲没了。',
      impact: '整对象覆盖写不仅浪费序列化与带宽，更会引发并发字段互相覆盖的严重 Bug。'
    },
    commands: [
      { cmd: 'HSET key f1 v1 f2 v2', desc: '一次设置一个或多个字段值' },
      { cmd: 'HMGET key f1 f2', desc: '按需只读取关心的几个字段，避免拉取大对象' },
      { cmd: 'HINCRBY key field delta', desc: '对 Hash 里的整数字段做原子加减（购物车神器）' },
      { cmd: 'HDEL key field', desc: '删除单个字段（商品减到 0 时移除）' }
    ],
    body: `## 概念介绍：Hash 类型是什么？

**Hash（哈希表）** 是一个「\`field → value\` 映射表」结构，非常适合用来表示后端业务中的**扁平对象**——比如用户资料、商品属性、以及本节实战的**购物车**（一个用户一个 Key，每个商品 SKU 是一个 field，购买数量是 value）。

## 底层技术原理：两层定位与两种编码转换

执行 \`HGET cart:user:1001 sku:keyboard\` 时，Redis 做的是**两层查找**：先在外层全局字典找到 Key \`cart:user:1001\`，再进入它的内部数据结构查找字段 \`sku:keyboard\`。

为了在「省内存」和「查询快」之间取得极致平衡，Hash 底层采用**两种编码动态切换**：

\`\`\`text
1) 字段少且短时：listpack（紧凑连续字节数组）
   ┌──────────┬───┬──────────┬───┐
   │ keyboard │ 2 │  mouse   │ 1 │   ← 零指针开销，连续内存省空间，按顺序扫描很快
   └──────────┴───┴──────────┴───┘

2) 字段多或某值较长时：自动升级为 hashtable（哈希表）
   bucket[0] ──▶ "sku:keyboard" -> "2"
   bucket[1] ──▶ "sku:mouse"    -> "1"   ← O(1) 散列直达，但需额外桶与指针内存
\`\`\`

### 顺带理解：哈希表扩容为何不会卡死 Redis？（渐进式 Rehash）
当 \`hashtable\` 变满需要扩容 2 倍时，一次性把百万条目搬到新表会让主线程停顿很久。Redis 采用 **渐进式 Rehash**：同时保留新旧两张表，每次读写操作顺手迁移几个桶，再配合后台定时任务慢慢搬完。迁移期间查找会查两张表，新写入直接落入新表——用一点额外双表内存，换来平滑的低延迟！

## 常用写法对照（redis-cli vs Go）

| 操作 | redis-cli 写法 | go-redis 写法 |
| --- | --- | --- |
| 写入多字段 | \`HSET cart:1001 sku:a 2 sku:b 1\` | \`rdb.HSet(ctx, "cart:1001", "sku:a", 2, "sku:b", 1)\` |
| 原子增减数量 | \`HINCRBY cart:1001 sku:a -1\` | \`n, err := rdb.HIncrBy(ctx, "cart:1001", "sku:a", -1).Result()\` |
| 按需取部分字段 | \`HMGET cart:1001 sku:a sku:b\` | \`rdb.HMGet(ctx, "cart:1001", "sku:a", "sku:b")\` |
| 取全部字段 | \`HGETALL cart:1001\` | \`rdb.HGetAll(ctx, "cart:1001").Result()\`（大 Hash 改用 \`HScan\`） |
| 删除单字段 | \`HDEL cart:1001 sku:b\` | \`rdb.HDel(ctx, "cart:1001", "sku:b")\` |
| 查字段总数 | \`HLEN cart:1001\` | \`rdb.HLen(ctx, "cart:1001").Result()\` |

## 从购物车实践引出的选型与注意点

1. **Hash vs String(JSON) 怎么选？**
   - 对象嵌套深（多层数组/子对象）、几乎总是**整体读整体写** → 选 **String 存 JSON**，反序列化省心；
   - 扁平结构、需要**局部改单个字段**或**对某字段做原子 \`HINCRBY\` 加减** → 选 **Hash**！像购物车这样并发加购不同商品，Hash 操作的是不同 field，天然互不覆盖。
2. **粒度控制：按实体拆 Key，严禁巨型大 Hash**：
   - 正确：\`cart:user:1001\`（每个用户独立 Key，可单独设 30 天过期）；
   - 错误：把 100 万用户全塞进一个 \`all_users\` 大 Hash（容易触发大 Key 阻塞、无法针对单用户设过期）。
   - **Redis 7.4 / 8.x 新能力补充**：Redis 7.4 起已支持 Hash **字段级过期**（\`HEXPIRE / HTTL\`），Redis 8.0 进一步新增 \`HSETEX / HGETEX / HGETDEL\`，且默认 \`listpack\` 转换阈值为 \`hash-max-listpack-entries 512\` 与 \`hash-max-listpack-value 64\`（字节）；但按实体拆 Key 依然更利于集群分片与内存治理。
3. **数量归零要主动 \`HDEL\`**：\`HINCRBY\` 减到 \`<= 0\` 时商品字段不会自动消失，必须判断返回值后调用 \`HDEL\` 清理，否则 \`HLEN\` 统计的商品种类数会偏大。`,
    pitfalls: [
      {
        wrong: '用 Hash 存用户资料后，还想查「所有在上海且 VIP 等级 > 2 的用户」，于是写代码全表遍历。',
        right: 'Hash 只支持按「Key + Field」精准定位，多条件过滤与关联查询请老老实实交给 SQL 数据库。'
      },
      {
        wrong: '购物车商品减到 0 还留在 Hash 里存成 "0"，导致 `HLEN` 统计的商品种类数偏大。',
        right: '`HINCRBY` 返回最新数量，判断 `<= 0` 时立即 `HDEL` 清理该字段。'
      }
    ],
    comparison: [
      { name: 'Redis Hash', strength: '字段级独立更新、HINCRBY 原子计数、节省小对象内存', cost: '仅适合扁平字段，无二级索引与外键约束' },
      { name: 'String (JSON)', strength: '支持任意深层嵌套结构，整体读写代码简单', cost: '改单个字段需整段覆盖，并发改不同字段会互相覆盖' }
    ],
    imports: [],
    example: `\tcartKey := "cart:user:1001"
\t// 添加商品：键盘 +2，鼠标 +1
\tif _, err := rdb.HIncrBy(ctx, cartKey, "sku:keyboard", 2).Result(); err != nil {
\t\treturn err
\t}
\tif _, err := rdb.HIncrBy(ctx, cartKey, "sku:mouse", 1).Result(); err != nil {
\t\treturn err
\t}
\t// 键盘再减 1（剩 1），鼠标减 1（归零后删除字段）
\tif _, err := rdb.HIncrBy(ctx, cartKey, "sku:keyboard", -1).Result(); err != nil {
\t\treturn err
\t}
\tremain, err := rdb.HIncrBy(ctx, cartKey, "sku:mouse", -1).Result()
\tif err != nil {
\t\treturn err
\t}
\tif remain <= 0 {
\t\tif err := rdb.HDel(ctx, cartKey, "sku:mouse").Err(); err != nil {
\t\t\treturn err
\t\t}
\t}

\titems, err := rdb.HGetAll(ctx, cartKey).Result()
\tif err != nil {
\t\treturn err
\t}
\tfmt.Println("当前购物车:", items)
\treturn nil`,
    challenge: `\tcartKey := "cart:user:1001"
\t// 场景：实现购物车加减购：
\t// 1) sku:keyboard 先加 2，再减 1（最终应剩 1）
\t// 2) sku:mouse 先加 1，再减 1（数量归零后必须从 Hash 中删除，不能残留 "0"！）
\t// Bug：下面用 HSet 直接覆盖了键盘数量，且鼠标减到 0 后忘了删除字段。
\tif err := rdb.HSet(ctx, cartKey, "sku:keyboard", 2, "sku:mouse", 1).Err(); err != nil {
\t\treturn err
\t}
\t// TODO: 用 HIncrBy 对 sku:keyboard 执行 -1，对 sku:mouse 执行 -1；
\t//       当 sku:mouse 结果 <= 0 时，用 HDel 将其从购物车移除。
\tif err := rdb.HSet(ctx, cartKey, "sku:keyboard", 2).Err(); err != nil {
\t\treturn err
\t}
\tif err := rdb.HSet(ctx, cartKey, "sku:mouse", 0).Err(); err != nil {
\t\treturn err
\t}

\titems, err := rdb.HGetAll(ctx, cartKey).Result()
\tif err != nil {
\t\treturn err
\t}
\tfmt.Println("当前购物车:", items)
\treturn nil`,
    solution: `\tcartKey := "cart:user:1001"
\tif err := rdb.HSet(ctx, cartKey, "sku:keyboard", 2, "sku:mouse", 1).Err(); err != nil {
\t\treturn err
\t}
\tif _, err := rdb.HIncrBy(ctx, cartKey, "sku:keyboard", -1).Result(); err != nil {
\t\treturn err
\t}
\tremain, err := rdb.HIncrBy(ctx, cartKey, "sku:mouse", -1).Result()
\tif err != nil {
\t\treturn err
\t}
\tif remain <= 0 {
\t\tif err := rdb.HDel(ctx, cartKey, "sku:mouse").Err(); err != nil {
\t\t\treturn err
\t\t}
\t}

\titems, err := rdb.HGetAll(ctx, cartKey).Result()
\tif err != nil {
\t\treturn err
\t}
\tfmt.Println("当前购物车:", items)
\treturn nil`,
    verify: `items, err := rdb.HGetAll(ctx, "cart:user:1001").Result()
expect("键盘最终数量为 1", err == nil && items["sku:keyboard"] == "1", fmt.Sprint(items))
_, hasMouse := items["sku:mouse"]
expect("归零商品 sku:mouse 已从 Hash 删除", err == nil && !hasMouse, fmt.Sprint(items))
expect("购物车仅剩 1 种有效商品", err == nil && len(items) == 1, fmt.Sprintf("len=%d", len(items)))`,
    task: '修复购物车扣减逻辑：使用 HIncrBy 原子扣减数量，并在商品数量 ≤ 0 时用 HDel 移除该字段。',
    hints: [
      '用 `rdb.HIncrBy(ctx, cartKey, "sku:keyboard", -1)` 和 `rdb.HIncrBy(ctx, cartKey, "sku:mouse", -1)` 替代 `HSet`。',
      '接收 `sku:mouse` 的返回值 `remain`，当 `remain <= 0` 时调用 `rdb.HDel(ctx, cartKey, "sku:mouse").Err()`。'
    ],
    question: '用户信息包含昵称、头像、会员积分（频繁变动），哪种设计更容易避免并发修改互相覆盖？',
    options: [
      '把整个对象序列化成 JSON 存进一个 String，每次全量覆盖写',
      '按 user:{id} 建 Hash，各字段独立更新、积分用 HINCRBY 原子增减',
      '把所有用户塞进一个名为 users 的巨型 Hash'
    ],
    answer: 1,
    explanation: '按单用户拆分 Hash 后，改昵称、改头像、增减积分分别操作不同字段，互不覆盖且支持 HINCRBY；同时避免了巨型 Hash 造成的大 Key 隐患。',
    source: 'https://redis.io/docs/latest/develop/data-types/hashes/',
    references: [
      { title: 'Redis Hashes 官方指南', note: 'Hash 建模、常用命令与内存优势', url: 'https://redis.io/docs/latest/develop/data-types/hashes/' },
      { title: 'HEXPIRE 命令官方参考（7.4+ / 8.x）', note: 'Hash 单字段独立过期时间用法与限制', url: 'https://redis.io/docs/latest/commands/hexpire/' },
      { title: 'Redis 内存优化官方指南', note: 'listpack 编码阈值与小对象聚合策略', url: 'https://redis.io/docs/latest/operate/oss_and_stack/management/optimization/memory-optimization/' }
    ]
  },
  {
    id: 'set-dedup',
    module: '02 · 数据结构建模',
    tag: '幂等点赞',
    shortTitle: 'Set 幂等点赞与交集',
    title: '点赞、标签与共同关注：Set 去重与集合运算',
    minutes: 15,
    kind: '真实实验',
    goal: '利用 SADD 返回值实现幂等点赞计数，并用 SINTER 完成共同关注推荐。',
    scenario: {
      title: '线上现场：弱网连点点赞按钮，点赞总数竟然多了 3 次',
      problem: 'App 在地铁弱网下自动重试了 3 次点赞请求。虽然用 Set 存点赞人列表自动去重了，但代码每次收到请求都顺手调了一次 `INCR article:42:likes`，导致显示点赞数远大于实际人数。',
      impact: '只依赖 Set 去重却忽略 `SADD` 返回值，会让附属计数器在重试/连点下严重失真。'
    },
    commands: [
      { cmd: 'SADD key m1 m2', desc: '添加成员，返回「实际新增」的个数（已存在则不计入）' },
      { cmd: 'SISMEMBER key m', desc: 'O(1) 判断某用户是否已点赞' },
      { cmd: 'SCARD key', desc: 'O(1) 获取集合总人数' },
      { cmd: 'SINTER k1 k2', desc: '求两个集合的交集（如「共同关注 / 共同好友」）' }
    ],
    body: `## 概念介绍：Set 类型的核心特性

**Set（集合）** 是**成员唯一、无序**的字符串集合。它天生擅长两类高频后端场景：
1. **去重与存在性判定**：点赞名单、黑名单、文章标签、抽奖去重（\`SISMEMBER\` 判存在、\`SCARD\` 查总数都是 O(1)）；
2. **多集合关系运算**：共同关注（交集 \`SINTER\`）、可能认识（差集 \`SDIFF\`）、标签合并（并集 \`SUNION\`）。

## 底层技术原理：三种内部编码

Redis 会根据 Set 里存放的内容自动选择最省内存的底层结构：

| 底层编码 | 触发条件 | 内部原理与特点 |
| --- | --- | --- |
| \`intset\` | 全部成员都是整数，且数量 ≤ \`set-max-intset-entries\`（默认 512） | **有序紧凑整数数组**，按 16/32/64 位动态升级，查找走二分 O(log N)，极省内存 |
| \`listpack\` | Redis 7.2+ 少量短字符串（默认 ≤ 128 项且单值 ≤ 64 字节） | 紧凑连续内存块，消除哈希表指针开销 |
| \`hashtable\` | 数量超限或含较长字符串 | 复用 Redis 哈希表，**把成员当 Key、Value 全存 \`NULL\`**，增删查均摊 O(1) |

因为哈希表按散列桶存放元素，**Set 遍历输出的顺序与插入顺序毫无关系**，绝对不要拿 \`SMEMBERS\` 的结果顺序当时间线使用。

## 常用写法对照（redis-cli vs Go）

| 操作 | redis-cli 写法 | go-redis 写法 |
| --- | --- | --- |
| 添加成员（返回新增数） | \`SADD article:42:likers u1\` | \`added, err := rdb.SAdd(ctx, key, "u1").Result()\` |
| 判断是否已点赞 | \`SISMEMBER article:42:likers u1\` | \`ok, err := rdb.SIsMember(ctx, key, "u1").Result()\` |
| 取消点赞（返回移除数） | \`SREM article:42:likers u1\` | \`removed, err := rdb.SRem(ctx, key, "u1").Result()\` |
| 求共同关注（交集） | \`SINTER follow:a follow:b\` | \`rdb.SInter(ctx, "follow:a", "follow:b").Result()\` |
| 随机抽奖（不删/删） | \`SRANDMEMBER\` / \`SPOP\` | \`rdb.SRandMemberN\` / \`rdb.SPopN\` |
| 安全分批遍历大集合 | \`SSCAN key 0 COUNT 100\` | \`rdb.SScan(ctx, key, cursor, "", 100)\` |

## 从点赞实践引出的核心特性与注意点

### 1. 幂等点赞的关键：看懂 \`SADD\` 的返回值
\`SADD\` 返回的**不是集合总人数**，而是**本次真正新加入的成员数**（\`0\` 或 \`1\`）：

\`\`\`go
added, err := rdb.SAdd(ctx, "article:42:likers", userID).Result()
if err != nil {
    return err
}
if added == 1 {
    // 只有真正首次点赞，才去递增总计数或发放积分奖励！
    rdb.Incr(ctx, "article:42:likes")
}
\`\`\`

同理，取消点赞时看 \`SREM\` 返回值：只有返回 \`1\`（确实点过赞并移除成功）才执行 \`DECR\`，杜绝把计数减成负数！

### 2. 复杂度红线：大集合严禁直接 \`SMEMBERS\` / \`SINTER\`
\`SINTER\` 复杂度为 O(N×M)（N 是最小集合大小，M 是集合个数）。如果两个大 V 粉丝集各有 500 万成员，一次 \`SINTER\` 或 \`SMEMBERS\` 会**长时间阻塞 Redis 主线程并打爆网卡**。线上遍历大 Set 必须改用游标分批的 \`SSCAN\`，超大集合运算可降级到只取小集做抽样或放到离线/图计算层。`,
    pitfalls: [
      {
        wrong: '把 Set 当成「按点赞时间排序的列表」，直接拿 `SMEMBERS` 的输出顺序当时间线。',
        right: 'Set 是完全无序的，需要按时间排序必须改用 ZSet（以时间戳为 Score）。'
      },
      {
        wrong: '认为 `SADD` 返回 0 是报错，给前端返回 500 失败。',
        right: '幂等接口下，重复点赞返回 0 属于「目标状态已达成」，应正常返回成功且不重复加计数。'
      }
    ],
    comparison: [],
    imports: ['sort'],
    example: `\t// 1) 幂等点赞：用户 u1 重复点 3 次，u2 点 1 次
\tlike := func(user string) error {
\t\tadded, err := rdb.SAdd(ctx, "article:42:likers", user).Result()
\t\tif err != nil {
\t\t\treturn err
\t\t}
\t\tif added == 1 {
\t\t\treturn rdb.Incr(ctx, "article:42:likes").Err()
\t\t}
\t\treturn nil
\t}
\tfor _, u := range []string{"u1", "u1", "u1", "u2"} {
\t\tif err := like(u); err != nil {
\t\t\treturn err
\t\t}
\t}

\t// 2) 共同关注计算
\tif err := rdb.SAdd(ctx, "follow:alice", "go", "redis", "sqlite").Err(); err != nil {
\t\treturn err
\t}
\tif err := rdb.SAdd(ctx, "follow:bob", "redis", "sqlite", "kafka").Err(); err != nil {
\t\treturn err
\t}
\tcommon, err := rdb.SInter(ctx, "follow:alice", "follow:bob").Result()
\tif err != nil {
\t\treturn err
\t}
\tsort.Strings(common)
\tfmt.Println("共同关注:", common)
\tfor _, m := range common {
\t\tif err := rdb.SAdd(ctx, "follow:common", m).Err(); err != nil {
\t\t\treturn err
\t\t}
\t}
\treturn nil`,
    challenge: `\t// Bug 1：每次点赞都无条件执行 Incr，导致 u1 连点 3 次把总点赞数刷成了 4（实际只有 2 人）！
\tlike := func(user string) error {
\t\t_, err := rdb.SAdd(ctx, "article:42:likers", user).Result()
\t\tif err != nil {
\t\t\treturn err
\t\t}
\t\t// TODO: 仅当 SAdd 返回新增数 == 1 时才递增 article:42:likes
\t\treturn rdb.Incr(ctx, "article:42:likes").Err()
\t}
\tfor _, u := range []string{"u1", "u1", "u1", "u2"} {
\t\tif err := like(u); err != nil {
\t\t\treturn err
\t\t}
\t}

\tif err := rdb.SAdd(ctx, "follow:alice", "go", "redis", "sqlite").Err(); err != nil {
\t\treturn err
\t}
\tif err := rdb.SAdd(ctx, "follow:bob", "redis", "sqlite", "kafka").Err(); err != nil {
\t\treturn err
\t}
\t// Bug 2：下面误用了 SUnion（并集），请改为 SInter（交集）并存入 follow:common
\tcommon, err := rdb.SUnion(ctx, "follow:alice", "follow:bob").Result()
\tif err != nil {
\t\treturn err
\t}
\tsort.Strings(common)
\tfmt.Println("共同关注:", common)
\tfor _, m := range common {
\t\tif err := rdb.SAdd(ctx, "follow:common", m).Err(); err != nil {
\t\t\treturn err
\t\t}
\t}
\treturn nil`,
    solution: `\tlike := func(user string) error {
\t\tadded, err := rdb.SAdd(ctx, "article:42:likers", user).Result()
\t\tif err != nil {
\t\t\treturn err
\t\t}
\t\tif added == 1 {
\t\t\treturn rdb.Incr(ctx, "article:42:likes").Err()
\t\t}
\t\treturn nil
\t}
\tfor _, u := range []string{"u1", "u1", "u1", "u2"} {
\t\tif err := like(u); err != nil {
\t\t\treturn err
\t\t}
\t}

\tif err := rdb.SAdd(ctx, "follow:alice", "go", "redis", "sqlite").Err(); err != nil {
\t\treturn err
\t}
\tif err := rdb.SAdd(ctx, "follow:bob", "redis", "sqlite", "kafka").Err(); err != nil {
\t\treturn err
\t}
\tcommon, err := rdb.SInter(ctx, "follow:alice", "follow:bob").Result()
\tif err != nil {
\t\treturn err
\t}
\tsort.Strings(common)
\tfmt.Println("共同关注:", common)
\tfor _, m := range common {
\t\tif err := rdb.SAdd(ctx, "follow:common", m).Err(); err != nil {
\t\t\treturn err
\t\t}
\t}
\treturn nil`,
    verify: `likes, e1 := rdb.Get(ctx, "article:42:likes").Int()
expect("重复点赞后总计数严格等于 2", e1 == nil && likes == 2, fmt.Sprint(likes))
card, e2 := rdb.SCard(ctx, "follow:common").Result()
hasRedis, _ := rdb.SIsMember(ctx, "follow:common", "redis").Result()
hasSQLite, _ := rdb.SIsMember(ctx, "follow:common", "sqlite").Result()
expect("共同关注仅包含 redis 和 sqlite", e2 == nil && card == 2 && hasRedis && hasSQLite, fmt.Sprintf("count=%d redis=%v sqlite=%v", card, hasRedis, hasSQLite))`,
    task: '修复两个问题：① 仅在 SAdd 返回 1 时才增加总点赞数；② 改用 SInter 计算 Alice 与 Bob 的共同关注。',
    hints: [
      '把 `_, err := rdb.SAdd(...)` 改为 `added, err := rdb.SAdd(...)`，只当 `added == 1` 时调用 `Incr`。',
      '把 `rdb.SUnion(ctx, "follow:alice", "follow:bob")` 改成 `rdb.SInter(ctx, "follow:alice", "follow:bob")`。'
    ],
    question: '为什么不建议对一个包含 300 万成员的 Set 直接调用 `SMEMBERS`？',
    options: [
      'SMEMBERS 最多只返回前 100 条',
      '一次性遍历并返回全部 300 万元素会长时间阻塞 Redis 主执行线程并打爆网络带宽',
      'SMEMBERS 会自动删除集合'
    ],
    answer: 1,
    explanation: 'SMEMBERS 复杂度是 O(N)，对百万级集合一次全量返回不仅阻塞后续命令，还会产生巨量网络回包；大集合遍历应使用游标分批的 SSCAN。',
    source: 'https://redis.io/docs/latest/develop/data-types/sets/',
    references: [
      { title: 'Redis Sets 官方指南', note: '唯一集合命令复杂度与交并差运算', url: 'https://redis.io/docs/latest/develop/data-types/sets/' },
      { title: 'Redis 内存优化官方指南', note: 'intset / listpack / hashtable 编码转换说明', url: 'https://redis.io/docs/latest/operate/oss_and_stack/management/optimization/memory-optimization/' }
    ]
  },
  {
    id: 'zset-ranking',
    module: '02 · 数据结构建模',
    tag: '排行与延迟队列',
    shortTitle: 'ZSet 排行与延迟队列',
    title: '实时排行榜与延迟队列：ZSet 的双绝技',
    minutes: 20,
    kind: '真实实验',
    goal: '用 ZSet 同时拿下实时积分排行榜（TopN + 个人名次）和轻量级延迟取消订单队列。',
    scenario: {
      title: '线上现场：两个高频需求，其实都是「有序集合」问题',
      problem: '① 活动页每秒都有用户加分，要毫秒级查 Top 10 和当前用户排名；② 电商下单后 15 分钟未支付自动取消，用定时扫整张订单表已经把数据库拖慢。',
      impact: '如果每次查榜单都对百万行 SQL 做 ORDER BY，或每分钟全表扫未支付订单，数据库很快会成为瓶颈。'
    },
    commands: [
      { cmd: 'ZINCRBY key delta member', desc: '原子给成员加分（不存在则自动创建）' },
      { cmd: 'ZREVRANGE key 0 9 WITHSCORES', desc: '按分数从高到低取前 10 名及分数' },
      { cmd: 'ZREVRANK key member', desc: 'O(log N) 查某人从高到低的 0-based 名次' },
      { cmd: 'ZRANGEBYSCORE key -inf now', desc: '捞出所有到期时间戳 ≤ 当前时间的延迟任务' }
    ],
    body: `## 概念介绍：ZSet（Sorted Set，有序集合）是什么？

**ZSet** 兼具 Set 和排序表的双重基因：每个**成员（Member）唯一**，同时绑定一个 **64 位浮点数分数（Score）**，集合始终按 Score 从小到大维护顺序。

它能以极低复杂度同时回答后端最头疼的两类问题：
- **实时排行榜**：毫秒级查 Top 10、查某用户当前分数、查某用户全站排第几；
- **时间有序队列**：以时间戳为 Score，做**延迟取消订单队列**、滑动窗口限流（第 12 节实战）或按时间排序的最近访问记录。

## 底层技术原理：为什么 ZSet 既能 O(1) 查分，又能 O(log N) 查排名？

小 ZSet（默认 \`zset-max-listpack-entries 128\` 且单成员 \`≤ 64\` 字节）使用紧凑的 **\`listpack\`** 节省内存；数据变大后，Redis 内部**同时维护了一张哈希表（\`dict\`）和一张跳表（\`skiplist\`）**，两者通过指针共享同一份成员字符串（不存两份内容）：

\`\`\`text
ZSet 底层双索引结构：
  1) dict（哈希表）："alice" ──▶ 110       （ZSCORE 直接 O(1) 查分）
  2) skiplist（多层跳表）：
     L2:  head ────────────────────────▶ (110, alice)
     L1:  head ──────────▶ (95, bob) ──▶ (110, alice)
     L0:  head ▶ (70,c) ▶ (95, bob) ──▶ (110, alice)  （每层记录跨度 span，快速算排名！）
\`\`\`

### 面试 & 工程常问：为什么 Redis 用跳表而不用红黑树 / B+ 树？
1. **范围查询极顺滑**：排行榜 \`ZRANGE 0 9\` 和延迟队列 \`ZRANGEBYSCORE -inf now\` 都是定位起点后沿最底层链表顺序往后扫，比树的中序遍历简单高效；
2. **排名计算直接**：跳表节点顺带维护每层跳跃的节点跨度（\`span\`），查找路径上把跨度累加起来就是 \`ZRANK\` 排名；
3. **实现简洁可控**：插入/删除只需局部改指针，不需要红黑树复杂的左右旋转平衡。

## 常用写法对照（redis-cli vs Go）

| 场景操作 | redis-cli 写法 | go-redis 写法 |
| --- | --- | --- |
| 写入/更新分数 | \`ZADD rank:daily 80 alice\` | \`rdb.ZAdd(ctx, key, redis.Z{Score: 80, Member: "alice"})\` |
| 原子加分 | \`ZINCRBY rank:daily 30 alice\` | \`rdb.ZIncrBy(ctx, key, 30, "alice")\` |
| 从高到低取前 N 名 | \`ZREVRANGE rank:daily 0 9 WITHSCORES\` | \`rdb.ZRevRangeWithScores(ctx, key, 0, 9)\` |
| 查个人名次(0起) | \`ZREVRANK rank:daily alice\` | \`rdb.ZRevRank(ctx, key, "alice")\` |
| 捞取到期延迟任务 | \`ZRANGEBYSCORE delay:orders -inf 1000\` | \`rdb.ZRangeByScore(ctx, key, &redis.ZRangeBy{Min: "-inf", Max: "1000"})\` |
| 移除任务/成员 | \`ZREM delay:orders order:101\` | \`rdb.ZRem(ctx, key, "order:101")\` |

## 从实践出发引出的核心特性与注意点

1. **\`ZRANGE\` 默认升序，排行榜务必用 \`ZREVRANGE\`**：分数从高到低排要用 \`ZRevRange\` / \`ZRevRank\`，且注意 \`ZRevRank\` 返回 0 表示第 1 名，展示给前端时记得 \`+1\`。
2. **同分排序规则**：分数完全相同时，跳表按成员字节字典序排列（\`"alice" < "bob"\`）。如果业务要求「同分先达到者排前面」，可在小数位拼入反向时间戳，如 \`score + (1 - ts/1e13)\`（注意 float64 有效整数精度为 2^53 ≈ 9×10^15，切忌超出精度导致丢位！）。
3. **ZSet 延迟队列并发抢占**：把到期时间戳当 Score 塞进 \`delay:orders\`，后台 Worker 每秒用 \`ZRANGEBYSCORE ... LIMIT 0 50\` 捞取到期单号；**多 Worker 并发时，必须通过 \`ZREM\` 返回值是否为 \`1\`（或用 Lua 原子捞出并删除）来抢占执行权**，防止同一订单被重复取消！`,
    pitfalls: [
      {
        wrong: '用 `ZRANGE` 查排行榜前 3 名，结果把分数最低的倒数前 3 名展示在了首页！',
        right: '`ZRANGE` 默认是从低到高升序；排行榜从高到低要用 `ZREVRANGE`（或 `ZRANGE ... REV`）。'
      },
      {
        wrong: '多台 Worker 并发轮询延迟队列，先 `ZRANGEBYSCORE` 查出来就直接关单，导致同一订单被关多次。',
        right: '捞出任务后先用 `ZREM` 抢占（或用 Lua 原子捞出并删除），只有抢占成功的 Worker 才执行业务，且关单 SQL 本身保持幂等。'
      }
    ],
    comparison: [
      { name: 'Redis ZSet', strength: '原子增分、O(log N) 实时查 TopN 与个人排名、天然适合延迟队列', cost: '仅支持单一数值分数排序，复杂多条件筛选需额外建模' },
      { name: 'SQL + 索引', strength: '支持按地区/时间/分组任意组合过滤并保留全部历史流水', cost: '高频实时增分 + 查全局排名时写入与页分裂压力更大' }
    ],
    imports: ['strconv'],
    example: `\t// 绝技一：实时排行榜
\tif err := rdb.ZAdd(ctx, "rank:daily",
\t\tredis.Z{Score: 80, Member: "alice"},
\t\tredis.Z{Score: 95, Member: "bob"},
\t\tredis.Z{Score: 70, Member: "charlie"},
\t).Err(); err != nil {
\t\treturn err
\t}
\t// alice 获得 30 分奖励 -> 110 分登顶
\tif _, err := rdb.ZIncrBy(ctx, "rank:daily", 30, "alice").Result(); err != nil {
\t\treturn err
\t}
\ttop, err := rdb.ZRevRange(ctx, "rank:daily", 0, 1).Result()
\tif err != nil {
\t\treturn err
\t}
\tfmt.Println("排行榜前两名:", top)
\tif err := rdb.Set(ctx, "rank:champion", top[0], 0).Err(); err != nil {
\t\treturn err
\t}

\t// 绝技二：延迟取消订单队列（假设当前时间戳 now = 1000）
\tconst now = 1000
\tif err := rdb.ZAdd(ctx, "delay:orders",
\t\tredis.Z{Score: 900, Member: "order:101"},
\t\tredis.Z{Score: 1000, Member: "order:102"},
\t\tredis.Z{Score: 1600, Member: "order:103"},
\t).Err(); err != nil {
\t\treturn err
\t}
\tdue, err := rdb.ZRangeByScore(ctx, "delay:orders", &redis.ZRangeBy{
\t\tMin: "-inf", Max: strconv.Itoa(now),
\t}).Result()
\tif err != nil {
\t\treturn err
\t}
\tfor _, id := range due {
\t\tremoved, err := rdb.ZRem(ctx, "delay:orders", id).Result()
\t\tif err != nil {
\t\t\treturn err
\t\t}
\t\tif removed == 1 {
\t\t\tfmt.Println("抢占并取消超时订单:", id)
\t\t\tif err := rdb.SAdd(ctx, "orders:cancelled", id).Err(); err != nil {
\t\t\t\treturn err
\t\t\t}
\t\t}
\t}
\treturn nil`,
    challenge: `\t// 绝技一：排行榜（alice 加 30 分后应以 110 分排第一）
\tif err := rdb.ZAdd(ctx, "rank:daily",
\t\tredis.Z{Score: 80, Member: "alice"},
\t\tredis.Z{Score: 95, Member: "bob"},
\t\tredis.Z{Score: 70, Member: "charlie"},
\t).Err(); err != nil {
\t\treturn err
\t}
\tif _, err := rdb.ZIncrBy(ctx, "rank:daily", 30, "alice").Result(); err != nil {
\t\treturn err
\t}
\t// Bug 1：误用了升序 ZRange，把最低分 charlie 当成了冠军！请改为倒序。
\ttop, err := rdb.ZRange(ctx, "rank:daily", 0, 1).Result()
\tif err != nil {
\t\treturn err
\t}
\tif err := rdb.Set(ctx, "rank:champion", top[0], 0).Err(); err != nil {
\t\treturn err
\t}

\t// 绝技二：延迟队列（now = 1000，应捞出到期时间 <= 1000 的订单并从队列移除）
\tconst now = 1000
\tif err := rdb.ZAdd(ctx, "delay:orders",
\t\tredis.Z{Score: 900, Member: "order:101"},
\t\tredis.Z{Score: 1000, Member: "order:102"},
\t\tredis.Z{Score: 1600, Member: "order:103"},
\t).Err(); err != nil {
\t\treturn err
\t}
\t// Bug 2：下面把范围设成了 "+inf"，结果把未到期的 order:103 也误取消了，而且没有 ZRem 移出队列！
\tdue, err := rdb.ZRangeByScore(ctx, "delay:orders", &redis.ZRangeBy{
\t\tMin: "-inf", Max: "+inf", // TODO: 改为 strconv.Itoa(now)
\t}).Result()
\tif err != nil {
\t\treturn err
\t}
\t_ = strconv.Itoa
\tfor _, id := range due {
\t\t// TODO: 调用 rdb.ZRem(ctx, "delay:orders", id) 抢占移除后再记录到 orders:cancelled
\t\tif err := rdb.SAdd(ctx, "orders:cancelled", id).Err(); err != nil {
\t\t\treturn err
\t\t}
\t}
\tfmt.Println("已处理订单:", due)
\treturn nil`,
    solution: `\tif err := rdb.ZAdd(ctx, "rank:daily",
\t\tredis.Z{Score: 80, Member: "alice"},
\t\tredis.Z{Score: 95, Member: "bob"},
\t\tredis.Z{Score: 70, Member: "charlie"},
\t).Err(); err != nil {
\t\treturn err
\t}
\tif _, err := rdb.ZIncrBy(ctx, "rank:daily", 30, "alice").Result(); err != nil {
\t\treturn err
\t}
\ttop, err := rdb.ZRevRange(ctx, "rank:daily", 0, 1).Result()
\tif err != nil {
\t\treturn err
\t}
\tif err := rdb.Set(ctx, "rank:champion", top[0], 0).Err(); err != nil {
\t\treturn err
\t}

\tconst now = 1000
\tif err := rdb.ZAdd(ctx, "delay:orders",
\t\tredis.Z{Score: 900, Member: "order:101"},
\t\tredis.Z{Score: 1000, Member: "order:102"},
\t\tredis.Z{Score: 1600, Member: "order:103"},
\t).Err(); err != nil {
\t\treturn err
\t}
\tdue, err := rdb.ZRangeByScore(ctx, "delay:orders", &redis.ZRangeBy{
\t\tMin: "-inf", Max: strconv.Itoa(now),
\t}).Result()
\tif err != nil {
\t\treturn err
\t}
\tfor _, id := range due {
\t\tremoved, err := rdb.ZRem(ctx, "delay:orders", id).Result()
\t\tif err != nil {
\t\t\treturn err
\t\t}
\t\tif removed == 1 {
\t\t\tfmt.Println("抢占并取消超时订单:", id)
\t\t\tif err := rdb.SAdd(ctx, "orders:cancelled", id).Err(); err != nil {
\t\t\t\treturn err
\t\t\t}
\t\t}
\t}
\treturn nil`,
    verify: `champ, e1 := rdb.Get(ctx, "rank:champion").Result()
expect("排行榜冠军为 alice（110 分）", e1 == nil && champ == "alice", champ)
cancelled, e2 := rdb.SCard(ctx, "orders:cancelled").Result()
c103, _ := rdb.SIsMember(ctx, "orders:cancelled", "order:103").Result()
expect("只取消已到期的 2 笔订单，不误伤 order:103", e2 == nil && cancelled == 2 && !c103, fmt.Sprintf("cancelled=%d has103=%v", cancelled, c103))
remain, e3 := rdb.ZCard(ctx, "delay:orders").Result()
expect("延迟队列仅剩未到期的 1 笔订单", e3 == nil && remain == 1, fmt.Sprintf("remain=%d", remain))`,
    task: '修复排行榜排序方向（ZRevRange），并修复延迟队列：仅捞取 Score ≤ 1000 的到期订单，且用 ZRem 从队列中移除。',
    hints: [
      '排行榜从高到低取前两名应调用 `rdb.ZRevRange(ctx, "rank:daily", 0, 1)`。',
      '延迟队列将 `Max` 改为 `strconv.Itoa(now)`，并在循环中调用 `rdb.ZRem(ctx, "delay:orders", id)` 将已处理订单移出 `delay:orders`。'
    ],
    question: '多个后台 Worker 同时用 ZSet 轮询到期延迟任务，怎样避免同一个到期订单被重复消费？',
    options: [
      '把 ZRANGEBYSCORE 的查询间隔改成 10 秒',
      '捞出任务后必须用 ZREM（或 Lua 脚本原子捞取+删除），只有成功移除的那一个 Worker 才执行业务',
      'ZRANGEBYSCORE 本身会自动删除查出来的成员'
    ],
    answer: 1,
    explanation: 'ZRANGEBYSCORE 是只读查询，不会删除元素。多 Worker 并发时必须通过 ZREM 返回值抢占（或用 Lua 把查询与删除合成原子动作），同时下游业务自身也要做好幂等校验。',
    source: 'https://redis.io/docs/latest/develop/data-types/sorted-sets/',
    references: [
      { title: 'Redis Sorted Sets (ZSet) 官方指南', note: '跳表有序集合、排行榜与范围查询官方说明', url: 'https://redis.io/docs/latest/develop/data-types/sorted-sets/' },
      { title: 'Redis 内存优化官方指南', note: 'ZSet listpack 与 skiplist 编码阈值', url: 'https://redis.io/docs/latest/operate/oss_and_stack/management/optimization/memory-optimization/' }
    ]
  },
  {
    id: 'bitmap-hll',
    module: '02 · 数据结构建模',
    tag: '位图与 UV',
    shortTitle: 'Bitmap 签到与 HLL UV',
    title: '签到日历与百万 UV 统计：省 99% 内存的位图与估算',
    minutes: 15,
    kind: '真实实验',
    goal: '用 Bitmap 紧凑存储精确布尔状态，用 HyperLogLog 以固定 12KB 内存估算海量去重 UV。',
    scenario: {
      title: '线上现场：千万级日活统计 UV，一个 Set 吃掉了 800MB 内存',
      problem: '运营要看两个数据：① 每个用户本月哪几天签到了、共签几天；② 全站今日和本周独立访客（UV）。如果全用 Set 存明细，光每日 UV 就要吃掉几百 MB 内存。',
      impact: '没区分「需要精确明细」和「只需去重总数」，导致内存成本飙升百倍。'
    },
    commands: [
      { cmd: 'SETBIT key offset 1', desc: '把第 offset 位（从 0 开始）置为 1' },
      { cmd: 'GETBIT key offset', desc: '查询某一天/某一位是否为 1' },
      { cmd: 'BITCOUNT key', desc: '统计位图中 1 的总个数（累计签到天数）' },
      { cmd: 'PFADD / PFCOUNT / PFMERGE', desc: 'HyperLogLog 添加访客、估算 UV、合并多日去重 UV' }
    ],
    body: `## 概念介绍：什么时候需要专门的“省内存神器”？

当用户规模上到百万、千万级时，常规 Set 存每个用户 ID 会线性吃爆内存。Redis 提供了两个截然不同的极致压缩工具：
- **Bitmap（位图）**：精确存储「是 / 否」布尔状态，**1 字节存 8 个状态**（签到日历、在线状态、功能灰度）；
- **HyperLogLog（基数估算）**：放弃保存具体成员，用**恒定最多 12 KB 内存**估算上亿级去重总数（日活 UV、页面独立访客）。

## 底层技术原理揭秘

### 1. Bitmap 的本质：对 String 按 bit 寻址
Bitmap 在 Redis 里并不是独立数据类型，它的 \`TYPE\` 就是 \`string\`！执行 \`SETBIT key offset 1\` 时，Redis 算出字节下标 \`offset / 8\` 和位内偏移 \`offset % 8\`，直接修改对应比特位：

\`\`\`text
Key: sign:1001:202611（1个月 31 天仅占 4 字节！）
Byte 0: [1][1][0][0][0][0][1][0]   ← bit0(1号)=1, bit1(2号)=1, bit6(7号)=1
         ▲  ▲              ▲
        1号 2号            7号
\`\`\`

它还支持跨键按位运算 **\`BITOP AND/OR\`**：比如把昨天和今天的全站活跃 Bitmap 做按位与（\`AND\`），一瞬间就能算出**连续两天登录的精确留存人数**！

> **致命内存陷阱**：如果当前 String 长度不够，\`SETBIT\` 会自动从 0 补零扩展到 \`offset\` 位置！**千万别把雪花算法生成的稀疏大整数直接当 offset**——比如给一个空键执行 \`SETBIT k 1000000000 1\`，会瞬间分配 **125 MB** 全零内存并阻塞主线程！

### 2. HyperLogLog 为何 12 KB 就能数出上亿独立访客？
核心思想来自概率统计中的**伯努利试验**：抛硬币时，如果某次连续出现 10 次正面（概率 1/1024），你可以反推“大概已经抛了约 1000 轮”。
- HyperLogLog 把每个访客 ID 做 64 位哈希：用前 **14 位**选中 **16384 个桶（寄存器）** 之一，统计剩下位中**连续前导零的最大长度**，每个桶只需 **6 bit**；
- 总空间 = \`16384 × 6 bit = 12 KB\`（小样本时用稀疏编码，甚至只有几十字节）；
- 计算 \`PFCOUNT\` 时对 16384 个桶做**调和平均数**消除极端哈希噪音，最终实现 **约 0.81% 的标准误差**；
- **为什么能多日合并去重（\`PFMERGE\`）？** 只需对两天对应的 16384 个桶逐一取最大值即可，不需要保存任何原始用户 ID！但也正因如此，它**绝不能反查某个人是否来过，也不能导出明细**。

## 常用写法对照（redis-cli vs Go）

| 操作 | redis-cli 写法 | go-redis 写法 |
| --- | --- | --- |
| 标记第 7 天签到 | \`SETBIT sign:1001:202611 6 1\` | \`rdb.SetBit(ctx, key, 6, 1)\` |
| 查第 7 天是否签 | \`GETBIT sign:1001:202611 6\` | \`rdb.GetBit(ctx, key, 6).Result()\` |
| 统计总签到天数 | \`BITCOUNT sign:1001:202611\` | \`rdb.BitCount(ctx, key, nil).Result()\` |
| 记录今日 UV 访客 | \`PFADD uv:day1 u1 u2\` | \`rdb.PFAdd(ctx, "uv:day1", "u1", "u2")\` |
| 合并多日去重 UV | \`PFMERGE uv:2days uv:day1 uv:day2\` | \`rdb.PFMerge(ctx, "uv:2days", "uv:day1", "uv:day2")\` |
| 读取估算 UV | \`PFCOUNT uv:2days\` | \`rdb.PFCount(ctx, "uv:2days").Result()\` |`,
    pitfalls: [
      {
        wrong: '用 HyperLogLog 做「判断用户今天是否已领过优惠券」或「导出全部访问用户名单」。',
        right: 'HyperLogLog 无法反查单个成员是否存在，精确判断请用 Set、Bitmap（稠密 ID）或数据库唯一索引。'
      },
      {
        wrong: '直接把 10 亿起跳的用户 ID 当 Bitmap offset 写入一个全站活跃键。',
        right: 'Bitmap 偏移量会从 0 补零到最大 offset！稀疏大 ID 应映射为稠密序号或分桶，或改用 Set / HLL。'
      }
    ],
    comparison: [
      { name: 'Bitmap', strength: '1 bit 一个状态，精确查询单点与总数，支持按位与/或统计连续活跃', cost: '要求偏移量稠密连续，稀疏大 offset 极度浪费内存' },
      { name: 'HyperLogLog', strength: '固定最多 12KB 估算上亿基数，支持多日 PFMERGE 合并去重', cost: '约 0.81% 标准误差，无法导出成员或判断单成员存在' },
      { name: 'Set', strength: '100% 精确，支持 SISMEMBER 和导出明细', cost: '海量成员时内存随元素数线性暴涨' }
    ],
    imports: [],
    example: `\t// 1) 用户 1001 在本月第 1、2、7 天签到（位下标从 0 开始：0、1、6）
\tfor _, dayOffset := range []int64{0, 1, 1, 6} {
\t\tif err := rdb.SetBit(ctx, "sign:1001:202611", dayOffset, 1).Err(); err != nil {
\t\t\treturn err
\t\t}
\t}
\tdays, err := rdb.BitCount(ctx, "sign:1001:202611", nil).Result()
\tif err != nil {
\t\treturn err
\t}
\tday7, err := rdb.GetBit(ctx, "sign:1001:202611", 6).Result()
\tif err != nil {
\t\treturn err
\t}
\tfmt.Printf("签到总天数=%d, 7号是否签到=%d\\n", days, day7)

\t// 2) 两日 UV 统计与合并去重（u2 两天都来，合并去重后应为 4 人）
\tif err := rdb.PFAdd(ctx, "uv:day1", "u1", "u2", "u2").Err(); err != nil {
\t\treturn err
\t}
\tif err := rdb.PFAdd(ctx, "uv:day2", "u2", "u3", "u4").Err(); err != nil {
\t\treturn err
\t}
\tif err := rdb.PFMerge(ctx, "uv:2days", "uv:day1", "uv:day2").Err(); err != nil {
\t\treturn err
\t}
\tuv, err := rdb.PFCount(ctx, "uv:2days").Result()
\tif err != nil {
\t\treturn err
\t}
\tfmt.Println("两日合并去重 UV（估算）:", uv)
\treturn nil`,
    challenge: `\t// 场景：记录用户 1001 在本月第 1、2、7 天签到（offset=0,1,6），并合并计算两日去重 UV。
\t// Bug 1：SetBit 把值写成了 0（未签到）而不是 1！
\tfor _, dayOffset := range []int64{0, 1, 1, 6} {
\t\tif err := rdb.SetBit(ctx, "sign:1001:202611", dayOffset, 0).Err(); err != nil {
\t\t\treturn err
\t\t}
\t}

\tif err := rdb.PFAdd(ctx, "uv:day1", "u1", "u2", "u2").Err(); err != nil {
\t\treturn err
\t}
\tif err := rdb.PFAdd(ctx, "uv:day2", "u2", "u3", "u4").Err(); err != nil {
\t\treturn err
\t}
\t// Bug 2：忘记把 uv:day1 和 uv:day2 合并到 uv:2days 中！
\t// TODO: 调用 rdb.PFMerge(ctx, "uv:2days", "uv:day1", "uv:day2")
\tuv, err := rdb.PFCount(ctx, "uv:2days").Result()
\tif err != nil {
\t\treturn err
\t}
\tfmt.Println("两日合并去重 UV（估算）:", uv)
\treturn nil`,
    solution: `\tfor _, dayOffset := range []int64{0, 1, 1, 6} {
\t\tif err := rdb.SetBit(ctx, "sign:1001:202611", dayOffset, 1).Err(); err != nil {
\t\t\treturn err
\t\t}
\t}

\tif err := rdb.PFAdd(ctx, "uv:day1", "u1", "u2", "u2").Err(); err != nil {
\t\treturn err
\t}
\tif err := rdb.PFAdd(ctx, "uv:day2", "u2", "u3", "u4").Err(); err != nil {
\t\treturn err
\t}
\tif err := rdb.PFMerge(ctx, "uv:2days", "uv:day1", "uv:day2").Err(); err != nil {
\t\treturn err
\t}
\tuv, err := rdb.PFCount(ctx, "uv:2days").Result()
\tif err != nil {
\t\treturn err
\t}
\tfmt.Println("两日合并去重 UV（估算）:", uv)
\treturn nil`,
    verify: `days, e1 := rdb.BitCount(ctx, "sign:1001:202611", nil).Result()
day7, _ := rdb.GetBit(ctx, "sign:1001:202611", 6).Result()
expect("精确签到 3 天且第 7 天已置位", e1 == nil && days == 3 && day7 == 1, fmt.Sprintf("days=%d day7=%d", days, day7))
uv, e2 := rdb.PFCount(ctx, "uv:2days").Result()
expect("两日合并去重 UV 估算为 4", e2 == nil && uv == 4, fmt.Sprint(uv))`,
    task: '修复签到标记值（置 1），并用 PFMerge 合并 uv:day1 与 uv:day2 到 uv:2days 以去重统计两日 UV。',
    hints: [
      '把 `rdb.SetBit(ctx, "sign:1001:202611", dayOffset, 0)` 中的 `0` 改为 `1`。',
      '在 `PFCount` 之前调用 `rdb.PFMerge(ctx, "uv:2days", "uv:day1", "uv:day2").Err()` 合并两天数据。'
    ],
    question: '以下哪项需求**绝对不能**用 HyperLogLog 来实现？',
    options: [
      '估算全站过去 7 天约有多少独立访客（允许 1% 误差）',
      '精确判断某个用户今天是否领过新人券，防止重复领取',
      '合并 30 天的访问统计估算月活趋势'
    ],
    answer: 1,
    explanation: 'HyperLogLog 不保存成员明细且存在概率误差，既不能查单个成员是否存在，也不能用于发券/财务等必须精确拦截的场景。',
    source: 'https://redis.io/docs/latest/develop/data-types/probabilistic/hyperloglogs/',
    references: [
      { title: 'Redis Bitmaps 官方指南', note: '位图寻址、BITCOUNT 与 BITOP 实战', url: 'https://redis.io/docs/latest/develop/data-types/bitmaps/' },
      { title: 'Redis HyperLogLog 官方指南', note: '12KB 恒定空间、0.81% 标准误差与 PFMERGE 原理', url: 'https://redis.io/docs/latest/develop/data-types/probabilistic/hyperloglogs/' }
    ]
  }
];
