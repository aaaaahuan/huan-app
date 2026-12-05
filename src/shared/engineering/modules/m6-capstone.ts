import type { LessonSeed } from '../course';

export const module6Capstone: LessonSeed[] = [
  {
    id: 'capstone-service',
    module: '06 · 综合实战',
    tag: 'HTTP 综合服务',
    shortTitle: 'Go + Redis 抗并发 API',
    title: '综合实战：Go + SQLite + Redis 打造抗并发文章 API',
    minutes: 25,
    kind: '综合实战',
    goal: '把 Cache Aside、负缓存防穿透、更新删缓存、原子阅读计数、Lua 限流与规范 HTTP 状态码串成一个完整后端服务。',
    scenario: {
      title: '毕业验收：从零拼装一套可直接上线的后端服务核心链路',
      problem: '单个 Redis 命令都会用了，但真正写一个 Go HTTP 服务时，怎么把限流拦截（429）、缓存读取（200）、不存在负缓存（404）、文章更新失效、阅读量原子计数和 `r.Context()` 串在一起？',
      impact: '只有把各个孤立知识点放进真实 HTTP 请求链路里端到端跑通，才算真正掌握了 Redis 后端开发。'
    },
    commands: [
      { cmd: '429 Too Many Requests', desc: 'Lua 限流超额直接挡在入口，保护下游缓存与数据库' },
      { cmd: '200 / 404 / 503', desc: '命中与回源成功返回 200；确认不存在返回 404；存储故障返回 503' },
      { cmd: 'r.Context()', desc: '将 HTTP 请求上下文透传给 Redis 与 SQL，客户端取消时及时中止' }
    ],
    body: `## 架构复盘：一条高并发 HTTP 请求的五层工程防线

在真实 Go 后端项目里，Redis 很少孤立存在，而是与 HTTP 接入层、业务 Service 层和权威 SQL 数据库紧密协作。本毕业实验把前面 5 个阶段的核心机制组装进一套真实可运行的 \`net/http\` + SQLite + Redis 服务：

\`\`\`text
HTTP GET /articles?id=42&user=u1   （透传 r.Context() 控制全链路超时与取消）
   │
   ├─▶ ① 入口限流层：Lua 固定窗口（10s 限 5 次）── 超限直接 HTTP 429，零 DB/缓存消耗
   ├─▶ ② 缓存读取层：GET cache:article:{id}
   │       ├── 命中 "__NULL__" ──▶ 直接 HTTP 404（负缓存拦穿透，不回源）
   │       ├── 命中正文        ──▶ INCR 阅读量 → HTTP 200
   │       └── redis.Nil       ──▶ ③ 回源权威库 SQLite
   │                                ├── sql.ErrNoRows ──▶ 写 15s 负缓存 → HTTP 404
   │                                └── 查到正文       ──▶ 写 60s 缓存 + INCR 阅读量 → HTTP 200
   └─▶ ④ 数据更新层：先 UPDATE SQLite 提交权威状态，再 DEL cache:article:{id} 使旧缓存失效
\`\`\`

## 生产上线前 Redis 架构核对清单

学会写代码只是第一步，真正把带 Redis 的 Go 服务推上生产前，请按这张表逐项核对：

| 维度 | 必须确认的工程标准 |
| --- | --- |
| **连接与超时** | 全局复用连接池；配齐 \`DialTimeout / ReadTimeout / WriteTimeout\`；所有调用透传 \`r.Context()\` |
| **键与 TTL** | 统一 \`业务:实体:ID\` 分层命名；缓存键必须带合理 TTL（批量预热加随机抖动）；杜绝大 Key |
| **故障与降级** | 严格区分 \`redis.Nil\` 与网络异常；内部错误记日志，对外返回规范 HTTP 404 / 429 / 503 |
| **实例隔离** | 纯缓存实例（\`allkeys-lru\`）与状态/锁/队列实例（\`noeviction\` + 混合持久化）物理隔离 |
| **核心监控** | 持续盯紧缓存命中率、\`used_memory\`、\`evicted_keys\`、\`SLOWLOG\` 以及连接池等待耗时 |

## 本实验端到端 5 项验收目标
1. **缓存挡流量**：连续两次 GET 同一文章，第二次直接命中 Redis，不查 SQLite；
2. **更新无脏读**：更新 SQLite 并删除缓存后，第三次 GET 准确返回「新版文章」；
3. **防穿透 + 规范 404**：访问不存在的 \`id=999\` 返回 **HTTP 404**，且第二次查询命中负缓存不再查库；
4. **阅读量精确**：文章 42 有效阅读量严格为 \`3\`（不包含 404 和被限流的请求）；
5. **限流硬拦截**：同用户第 6 次请求在入口触发 **HTTP 429 Too Many Requests**。`,
    pitfalls: [
      {
        wrong: '把底层 `redis: connection refused` 原文直接返回给前端用户。',
        right: '底层错误记入服务端日志，对外统一返回 `503 Service Unavailable` 等清晰契约状态码。'
      },
      {
        wrong: '在 Handler 里新建 `redis.NewClient`，每次 HTTP 请求都建一套新连接池。',
        right: '数据库句柄与 Redis 客户端在进程启动时初始化一次，通过结构体依赖注入给 Handler 复用。'
      }
    ],
    comparison: [],
    imports: ['database/sql', '_ "modernc.org/sqlite"', 'errors', 'net/http', 'net/http/httptest', 'time'],
    example: `\t// 1) 初始化权威数据库 SQLite
\tdb, err := sql.Open("sqlite", "service.db")
\tif err != nil {
\t\treturn err
\t}
\tdefer db.Close()
\tif _, err = db.Exec("CREATE TABLE articles(id TEXT PRIMARY KEY, title TEXT); INSERT INTO articles VALUES('42', '初版文章')"); err != nil {
\t\treturn err
\t}

\t// 2) Lua 限流器：单用户 10 秒内最多 5 次请求
\tlimiter := redis.NewScript(\`
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1])) end
if n > tonumber(ARGV[2]) then return 0 end
return 1\`)

\tdbReads := 0
\t// 3) 文章查询 HTTP Handler
\thandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
\t\tc := r.Context()
\t\tuser := r.URL.Query().Get("user")
\t\tid := r.URL.Query().Get("id")

\t\t// ① 入口限流
\t\tallowed, err := limiter.Run(c, rdb, []string{"rl:api:" + user}, 10, 5).Int()
\t\tif err != nil {
\t\t\thttp.Error(w, "限流服务暂不可用", http.StatusServiceUnavailable)
\t\t\treturn
\t\t}
\t\tif allowed == 0 {
\t\t\thttp.Error(w, "请求过于频繁", http.StatusTooManyRequests)
\t\t\treturn
\t\t}

\t\t// ② Cache Aside + 负缓存防穿透
\t\tcacheKey := "cache:article:" + id
\t\ttitle, err := rdb.Get(c, cacheKey).Result()
\t\tif errors.Is(err, redis.Nil) {
\t\t\tdbReads++
\t\t\terr = db.QueryRowContext(c, "SELECT title FROM articles WHERE id = ?", id).Scan(&title)
\t\t\tif errors.Is(err, sql.ErrNoRows) {
\t\t\t\t_ = rdb.Set(c, cacheKey, "__NULL__", 15*time.Second).Err()
\t\t\t\thttp.NotFound(w, r)
\t\t\t\treturn
\t\t\t}
\t\t\tif err != nil {
\t\t\t\thttp.Error(w, "存储异常", http.StatusServiceUnavailable)
\t\t\t\treturn
\t\t\t}
\t\t\t_ = rdb.Set(c, cacheKey, title, 60*time.Second).Err()
\t\t} else if err != nil {
\t\t\thttp.Error(w, "缓存异常", http.StatusServiceUnavailable)
\t\t\treturn
\t\t} else if title == "__NULL__" {
\t\t\thttp.NotFound(w, r)
\t\t\treturn
\t\t}

\t\t// ③ 有效访问原子记录阅读量
\t\t_ = rdb.Incr(c, "views:article:"+id).Err()
\t\tw.Header().Set("Content-Type", "text/plain; charset=utf-8")
\t\tfmt.Fprint(w, title)
\t})

\tcall := func(id string) (int, string) {
\t\trec := httptest.NewRecorder()
\t\treq := httptest.NewRequest("GET", "/articles?user=u1&id="+id, nil).WithContext(ctx)
\t\thandler.ServeHTTP(rec, req)
\t\tfmt.Printf("GET id=%s -> HTTP %d body=%q\\n", id, rec.Code, rec.Body.String())
\t\treturn rec.Code, rec.Body.String()
\t}

\t// 端到端演练（共 6 次请求：前 5 次放行，第 6 次触发 429 限流）
\tcall("42") // #1 回源查库 -> 200 初版文章
\tcall("42") // #2 命中缓存 -> 200 初版文章
\t// 更新 SQLite 并删除旧缓存
\tif _, err = db.ExecContext(ctx, "UPDATE articles SET title = ? WHERE id = ?", "新版文章", "42"); err != nil {
\t\treturn err
\t}
\tif err = rdb.Del(ctx, "cache:article:42").Err(); err != nil {
\t\treturn err
\t}
\t_, latest := call("42")    // #3 回源查库 -> 200 新版文章
\tcode404, _ := call("999")  // #4 不存在 -> 写负缓存 -> 404
\tcall("999")                // #5 命中负缓存（不再查库） -> 404
\tcode429, _ := call("42")   // #6 超出 5 次限额 -> 429

\tfmt.Printf("累计 SQLite 查询=%d 次（预期 3 次：初版+新版+999首次）\\n", dbReads)
\t_ = rdb.Set(ctx, "audit:latest", latest, 0).Err()
\t_ = rdb.Set(ctx, "audit:db_reads", dbReads, 0).Err()
\t_ = rdb.Set(ctx, "audit:code404", code404, 0).Err()
\treturn rdb.Set(ctx, "audit:code429", code429, 0).Err()`,
    challenge: `\tdb, err := sql.Open("sqlite", "service.db")
\tif err != nil {
\t\treturn err
\t}
\tdefer db.Close()
\tif _, err = db.Exec("CREATE TABLE articles(id TEXT PRIMARY KEY, title TEXT); INSERT INTO articles VALUES('42', '初版文章')"); err != nil {
\t\treturn err
\t}

\t// 上线前代码评审发现了 3 个严重 Bug，请你逐个修复并通过全部 5 项端到端验收！
\tlimiter := redis.NewScript(\`
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1])) end
if n > tonumber(ARGV[2]) then return 0 end
return 1\`)

\tdbReads := 0
\thandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
\t\tc := r.Context()
\t\tuser := r.URL.Query().Get("user")
\t\tid := r.URL.Query().Get("id")

\t\tallowed, err := limiter.Run(c, rdb, []string{"rl:api:" + user}, 10, 5).Int()
\t\tif err != nil {
\t\t\thttp.Error(w, "限流服务暂不可用", http.StatusServiceUnavailable)
\t\t\treturn
\t\t}
\t\t// Bug 1：检测到 allowed == 0 却没有返回 429 并 return，导致限流形同虚设！
\t\t_ = allowed

\t\tcacheKey := "cache:article:" + id
\t\ttitle, err := rdb.Get(c, cacheKey).Result()
\t\tif errors.Is(err, redis.Nil) {
\t\t\tdbReads++
\t\t\terr = db.QueryRowContext(c, "SELECT title FROM articles WHERE id = ?", id).Scan(&title)
\t\t\tif errors.Is(err, sql.ErrNoRows) {
\t\t\t\t// Bug 2：既没写 "__NULL__" 负缓存防穿透，又返回了 200 而不是 404！
\t\t\t\tw.WriteHeader(http.StatusOK)
\t\t\t\treturn
\t\t\t}
\t\t\tif err != nil {
\t\t\t\thttp.Error(w, "存储异常", http.StatusServiceUnavailable)
\t\t\t\treturn
\t\t\t}
\t\t\t_ = rdb.Set(c, cacheKey, title, 60*time.Second).Err()
\t\t} else if err != nil {
\t\t\thttp.Error(w, "缓存异常", http.StatusServiceUnavailable)
\t\t\treturn
\t\t} else if title == "__NULL__" {
\t\t\thttp.NotFound(w, r)
\t\t\treturn
\t\t}

\t\t_ = rdb.Incr(c, "views:article:"+id).Err()
\t\tw.Header().Set("Content-Type", "text/plain; charset=utf-8")
\t\tfmt.Fprint(w, title)
\t})

\tcall := func(id string) (int, string) {
\t\trec := httptest.NewRecorder()
\t\treq := httptest.NewRequest("GET", "/articles?user=u1&id="+id, nil).WithContext(ctx)
\t\thandler.ServeHTTP(rec, req)
\t\tfmt.Printf("GET id=%s -> HTTP %d body=%q\\n", id, rec.Code, rec.Body.String())
\t\treturn rec.Code, rec.Body.String()
\t}

\tcall("42")
\tcall("42")
\tif _, err = db.ExecContext(ctx, "UPDATE articles SET title = ? WHERE id = ?", "新版文章", "42"); err != nil {
\t\treturn err
\t}
\t// Bug 3：更新 SQLite 后忘记删除旧缓存 cache:article:42！
\t// TODO 3: 调用 rdb.Del(ctx, "cache:article:42")

\t_, latest := call("42")
\tcode404, _ := call("999")
\tcall("999")
\tcode429, _ := call("42")

\t_ = rdb.Set(ctx, "audit:latest", latest, 0).Err()
\t_ = rdb.Set(ctx, "audit:db_reads", dbReads, 0).Err()
\t_ = rdb.Set(ctx, "audit:code404", code404, 0).Err()
\treturn rdb.Set(ctx, "audit:code429", code429, 0).Err()`,
    solution: `\tdb, err := sql.Open("sqlite", "service.db")
\tif err != nil {
\t\treturn err
\t}
\tdefer db.Close()
\tif _, err = db.Exec("CREATE TABLE articles(id TEXT PRIMARY KEY, title TEXT); INSERT INTO articles VALUES('42', '初版文章')"); err != nil {
\t\treturn err
\t}

\tlimiter := redis.NewScript(\`
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1])) end
if n > tonumber(ARGV[2]) then return 0 end
return 1\`)

\tdbReads := 0
\thandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
\t\tc := r.Context()
\t\tuser := r.URL.Query().Get("user")
\t\tid := r.URL.Query().Get("id")

\t\tallowed, err := limiter.Run(c, rdb, []string{"rl:api:" + user}, 10, 5).Int()
\t\tif err != nil {
\t\t\thttp.Error(w, "限流服务暂不可用", http.StatusServiceUnavailable)
\t\t\treturn
\t\t}
\t\tif allowed == 0 {
\t\t\thttp.Error(w, "请求过于频繁", http.StatusTooManyRequests)
\t\t\treturn
\t\t}

\t\tcacheKey := "cache:article:" + id
\t\ttitle, err := rdb.Get(c, cacheKey).Result()
\t\tif errors.Is(err, redis.Nil) {
\t\t\tdbReads++
\t\t\terr = db.QueryRowContext(c, "SELECT title FROM articles WHERE id = ?", id).Scan(&title)
\t\t\tif errors.Is(err, sql.ErrNoRows) {
\t\t\t\t_ = rdb.Set(c, cacheKey, "__NULL__", 15*time.Second).Err()
\t\t\t\thttp.NotFound(w, r)
\t\t\t\treturn
\t\t\t}
\t\t\tif err != nil {
\t\t\t\thttp.Error(w, "存储异常", http.StatusServiceUnavailable)
\t\t\t\treturn
\t\t\t}
\t\t\t_ = rdb.Set(c, cacheKey, title, 60*time.Second).Err()
\t\t} else if err != nil {
\t\t\thttp.Error(w, "缓存异常", http.StatusServiceUnavailable)
\t\t\treturn
\t\t} else if title == "__NULL__" {
\t\t\thttp.NotFound(w, r)
\t\t\treturn
\t\t}

\t\t_ = rdb.Incr(c, "views:article:"+id).Err()
\t\tw.Header().Set("Content-Type", "text/plain; charset=utf-8")
\t\tfmt.Fprint(w, title)
\t})

\tcall := func(id string) (int, string) {
\t\trec := httptest.NewRecorder()
\t\treq := httptest.NewRequest("GET", "/articles?user=u1&id="+id, nil).WithContext(ctx)
\t\thandler.ServeHTTP(rec, req)
\t\treturn rec.Code, rec.Body.String()
\t}

\tcall("42")
\tcall("42")
\tif _, err = db.ExecContext(ctx, "UPDATE articles SET title = ? WHERE id = ?", "新版文章", "42"); err != nil {
\t\treturn err
\t}
\tif err = rdb.Del(ctx, "cache:article:42").Err(); err != nil {
\t\treturn err
\t}
\t_, latest := call("42")
\tcode404, _ := call("999")
\tcall("999")
\tcode429, _ := call("42")

\t_ = rdb.Set(ctx, "audit:latest", latest, 0).Err()
\t_ = rdb.Set(ctx, "audit:db_reads", dbReads, 0).Err()
\t_ = rdb.Set(ctx, "audit:code404", code404, 0).Err()
\treturn rdb.Set(ctx, "audit:code429", code429, 0).Err()`,
    verify: `latest, e1 := rdb.Get(ctx, "audit:latest").Result()
expect("更新后成功返回「新版文章」", e1 == nil && latest == "新版文章", latest)
reads, e2 := rdb.Get(ctx, "audit:db_reads").Int()
expect("6 次请求仅回源 SQLite 3 次（初版+新版+999首次）", e2 == nil && reads == 3, fmt.Sprintf("db_reads=%d", reads))
c404, e3 := rdb.Get(ctx, "audit:code404").Int()
expect("不存在文章返回 HTTP 404", e3 == nil && c404 == 404, fmt.Sprint(c404))
c429, e4 := rdb.Get(ctx, "audit:code429").Int()
expect("第 6 次超额请求触发 HTTP 429 限流", e4 == nil && c429 == 429, fmt.Sprint(c429))
views, e5 := rdb.Get(ctx, "views:article:42").Int()
expect("文章 42 有效阅读量精确为 3（不含 429 被拦截请求）", e5 == nil && views == 3, fmt.Sprint(views))`,
    task: '修复上线前评审出的 3 个隐患：① 限流超额返回 429；② 不存在文章写 15s 负缓存并返回 404；③ 更新文章后删除旧缓存。',
    hints: [
      'Bug 1：当 `allowed == 0` 时调用 `http.Error(w, "请求过于频繁", http.StatusTooManyRequests); return`。',
      'Bug 2：在 `sql.ErrNoRows` 分支写入 `_ = rdb.Set(c, cacheKey, "__NULL__", 15*time.Second).Err()` 并调用 `http.NotFound(w, r); return`。',
      'Bug 3：在 `UPDATE articles` 成功之后执行 `if err = rdb.Del(ctx, "cache:article:42").Err(); err != nil { return err }`。'
    ],
    question: '在 Go HTTP Handler 中调用 Redis 和数据库时，为什么要传 `r.Context()` 而不是 `context.Background()`？',
    options: [
      'go-redis 只接受 r.Context()',
      '当用户关闭页面或上游网关超时取消请求时，r.Context() 会向下游传播取消信号，及时释放连接与算力',
      'r.Context() 会自动为每个查询开启缓存'
    ],
    answer: 1,
    explanation: '将 HTTP 请求上下文透传给 Redis 与 SQL 驱动，可以在客户端断开或请求超时时及时中断等待，防止慢请求堆积耗尽连接池。',
    source: 'https://redis.io/docs/latest/develop/clients/go/',
    references: [
      { title: 'Redis 官方 Go 客户端指南', note: '生产连接池配置、Context 透传与错误处理最佳实践', url: 'https://redis.io/docs/latest/develop/clients/go/' },
      { title: 'go-redis/v9 官方文档（pkg.go.dev）', note: '完整客户端 Options 与命令接口参考', url: 'https://pkg.go.dev/github.com/redis/go-redis/v9' },
      { title: 'Redis 官方架构模式总览', note: '缓存、限流与计数架构组合参考', url: 'https://redis.io/docs/latest/develop/use/patterns/' }
    ]
  }
];
