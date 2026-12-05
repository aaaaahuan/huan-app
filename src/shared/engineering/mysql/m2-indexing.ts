import type { LessonSeed } from '../course';

export const mysqlModule2Indexing: LessonSeed[] = [
  {
    id: 'db-composite-leftmost',
    module: '03 · C 端高并发货架读优化与执行计划',
    tag: '联合索引 · 最左前缀',
    shortTitle: 'Day 27：多条件筛选、最左前缀与范围截断',
    title: '货架多维筛选：联合索引的物理排序、最左前缀与范围截断',
    minutes: 22,
    kind: '真实实验',
    goal: '用「电话簿按 (城市, 姓, 生日) 排序」建立直观画面，彻底吃透联合索引列序法则，通过 EXPLAIN 亲眼验证“等值列在前、范围列在后”为何既少扫几千行又能免费消除排序！',
    scenario: {
      title: '【小欢甄选 Day 16】我的订单/货架多条件筛选建了三列索引，还是狂扫几千行！',
      problem: '小欢甄选 用户在个人中心按“用户 + 状态 + 最近时间”筛选订单（与货架“类目 + 状态 + 价格区间”完全同构）：`SELECT id, amount FROM orders WHERE user_id = 42 AND status = 2 AND created_at >= \'2026-10-01\' ORDER BY created_at`。开发顺手建了 `(created_at, user_id, status)`，结果不仅扫了数千行，还冒出 `Sort` 文件排序！',
      impact: '把范围条件（`created_at >= ...`）放第一位，就像一本先按出生日期、再按姓氏排的通讯录——10 月 1 日之后所有人的姓氏完全是乱序的，数据库只能硬着头皮把 10 月后全站订单挨个翻完！'
    },
    commands: [
      { cmd: 'CREATE INDEX idx_u_s_c ON orders(user_id, status, created_at)', desc: '等值列在前、范围/排序列在后的黄金联合索引顺序' },
      { cmd: 'EXPLAIN FORMAT=TREE SELECT ...', desc: '看清三列是否全部命中索引以及是否消除了 Sort 算子' },
      { cmd: 'SHOW INDEX FROM orders', desc: '查看索引列序 Seq_in_index 与基数 Cardinality' }
    ],
    body: `### 承接上一节：从“单列查一个 SKU”升级到“多条件组合筛选”

上一节我们靠 \`uk_sku_code\` 搞定了单列点查。但 C 端电商 80% 的查询都是**多条件组合**（比如货架的 \`WHERE category_id = ? AND status = 1 AND price >= ?\`，或者订单页的 \`WHERE user_id = 42 AND status = 2 AND created_at >= '2026-10-01' ORDER BY created_at\`）。这时单列索引就不够用了，必须请出**联合索引（Composite Index）**！

### 1. 一张迷你数据表秒懂：联合索引 \`(a, b, c)\` 物理上怎么排？

联合索引 \`(user_id, status, created_at)\` **并不是三棵树，而是把三列拼成一棵按“字典序”排好序的 B+Tree**：

| 索引项（按 \`user_id → status → created_at\` 严格排好序） | 说明 |
| --- | --- |
| \`(41, 2, 10-05)\` | 先按第 1 列 \`user_id\` 排 |
| **\`(42, 1, 10-02)\`** | \`user_id=42\` 区间内，第 2 列 \`status\` 严格有序 |
| **\`(42, 2, 10-01)\`** ← 定位起点！ | \`user_id=42 AND status=2\` 区间内，第 3 列 \`created_at\` **严格有序**！ |
| **\`(42, 2, 10-03)\`** ← 顺手读完！ | 天然满足 \`ORDER BY created_at\`，**零 filesort**！ |
| \`(43, 0, 09-12)\` | 离开 \`42\` 区间，立刻停止扫描 |

### 2. 为什么“范围列”放前面会立刻截断后续列？

对比错误顺序 \`(created_at, user_id, status)\`：
- \`(10-01, user=1, st=2)\` → \`(10-01, user=42, st=2)\` → \`(10-02, user=3, st=1)\` → \`(10-02, user=42, st=2)\`……
- 在 \`created_at >= '10-01'\` 这段大区间里，\`user_id\` 东一个西一个完全无序！B+Tree 只能把 \`10-01\` 之后**全站所有用户**的记录全扫一遍再逐条过滤！

记住一条铁打的黄金法则：**等值过滤列（\`=\`）永远放前面，范围/排序列（\`>\`, \`<\`, \`BETWEEN\`, \`ORDER BY\`）永远放最后！**

### 3. 进阶技巧：用 \`key_len\` 精确算出联合索引生效了几列

| 列类型 | NOT NULL 占用 | 允许 NULL 额外开销 |
| --- | --- | --- |
| \`TINYINT\` | 1 字节 | +1 字节 |
| \`INT\` | 4 字节 | +1 字节 |
| \`BIGINT\` | 8 字节 | +1 字节 |
| \`DATETIME\` | 5 字节 | +1 字节 |
| \`VARCHAR(N) utf8mb4\` | \`4*N + 2\` 字节 | +1 字节 |

比如 \`(user_id BIGINT, status TINYINT, created_at DATETIME)\` 全 NOT NULL：只用第 1 列 \`key_len = 8\`，用到第 2 列 \`key_len = 9\`，三列全中 \`key_len = 14\`！

> **下一步预告**：联合索引让扫描行数从几千降到了十几，但查金额汇总时依然要拿主键一次次翻正文（回表）——下一节（Day 18）教你用**覆盖索引**实现“只看目录就拿到答案，一次正文都不翻”！`,
    pitfalls: [
      {
        wrong: '为 `(a)`, `(a, b)`, `(a, b, c)` 分别建 3 个索引，以为越多越快。',
        right: '`(a, b, c)` 天然覆盖了 `(a)` 和 `(a, b)` 的最左前缀能力！冗余索引会拖慢每次 `INSERT/UPDATE/DELETE` 并浪费 Buffer Pool。'
      },
      {
        wrong: '背诵“区分度高的列一定放最前面”，无视范围条件。',
        right: '核心法则是：**等值过滤列在前（高区分度等值优先），范围查询列（`>`, `<`, `BETWEEN`）放在最后**；否则高区分度的范围列会直接截断后面的等值列！'
      }
    ],
    comparison: [
      { name: '范围列在前 (created_at, user_id, status)', strength: '适合只按时间范围全站导出', cost: '带 user_id/status 过滤时在第一列截断，扫描行数爆炸' },
      { name: '等值列在前 (user_id, status, created_at)', strength: '三列全部命中 B+Tree 定位，扫描行数降为精确命中数，且顺带消除排序', cost: '不带 user_id 条件时无法直接走最左前缀（除非触发低效的 Index Skip Scan）' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · Multiple-Column Indexes', note: '官方多列索引最左前缀规则详解', url: 'https://dev.mysql.com/doc/refman/8.4/en/multiple-column-indexes.html' },
      { title: 'MySQL 8.4 Manual · EXPLAIN Output Format (key_len)', note: '利用 key_len 精准计算生效索引列数', url: 'https://dev.mysql.com/doc/refman/8.4/en/explain-output.html' }
    ],
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE orders (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tuser_id BIGINT NOT NULL,
\t\t\tstatus TINYINT NOT NULL,
\t\t\tcreated_at DATETIME NOT NULL,
\t\t\tamount INT NOT NULL,
\t\t\tKEY idx_u_s_c (user_id, status, created_at)
\t\t) ENGINE=InnoDB
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO orders(user_id, status, created_at, amount) VALUES (?, ?, DATE_ADD('2026-09-01 00:00:00', INTERVAL ? HOUR), ?)")
\tfor i := 0; i < 6000; i++ {
\t\tif _, err := stmt.ExecContext(ctx, i%100+1, (i/100)%4, i%1500, 100+i%500); err != nil { return err }
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE orders")

\tvar plan string
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE SELECT id, amount FROM orders WHERE user_id = 42 AND status = 2 AND created_at >= '2026-10-01 00:00:00' ORDER BY created_at").Scan(&plan)
\tfmt.Println("正确列序 (user_id, status, created_at) 执行计划:")
\tfmt.Println(plan)
\treturn nil`,
    challenge: `\t// 故障复现：索引建成了 (created_at, user_id, status)，范围列 created_at 放在了第一位导致后续两列被截断！
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE orders (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tuser_id BIGINT NOT NULL,
\t\t\tstatus TINYINT NOT NULL,
\t\t\tcreated_at DATETIME NOT NULL,
\t\t\tamount INT NOT NULL,
\t\t\tKEY idx_bad (created_at, user_id, status)
\t\t) ENGINE=InnoDB
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO orders(user_id, status, created_at, amount) VALUES (?, ?, DATE_ADD('2026-09-01 00:00:00', INTERVAL ? HOUR), ?)")
\tfor i := 0; i < 6000; i++ {
\t\tif _, err := stmt.ExecContext(ctx, i%100+1, (i/100)%4, i%1500, 100+i%500); err != nil { return err }
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE orders")

\tvar plan string
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE SELECT id, amount FROM orders WHERE user_id = 42 AND status = 2 AND created_at >= '2026-10-01 00:00:00' ORDER BY created_at").Scan(&plan)
\tfmt.Println("当前错误列序执行计划:")
\tfmt.Println(plan)
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE orders (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tuser_id BIGINT NOT NULL,
\t\t\tstatus TINYINT NOT NULL,
\t\t\tcreated_at DATETIME NOT NULL,
\t\t\tamount INT NOT NULL,
\t\t\tKEY idx_u_s_c (user_id, status, created_at)
\t\t) ENGINE=InnoDB
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO orders(user_id, status, created_at, amount) VALUES (?, ?, DATE_ADD('2026-09-01 00:00:00', INTERVAL ? HOUR), ?)")
\tfor i := 0; i < 6000; i++ {
\t\tif _, err := stmt.ExecContext(ctx, i%100+1, (i/100)%4, i%1500, 100+i%500); err != nil { return err }
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE orders")

\tvar plan string
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE SELECT id, amount FROM orders WHERE user_id = 42 AND status = 2 AND created_at >= '2026-10-01 00:00:00' ORDER BY created_at").Scan(&plan)
\tfmt.Println("修复后执行计划:")
\tfmt.Println(plan)
\treturn nil`,
    verify: `var cnt int
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM orders WHERE user_id = 42 AND status = 2 AND created_at >= '2026-10-01 00:00:00'").Scan(&cnt)
expect("目标多条件过滤命中真实订单", cnt > 0, fmt.Sprintf("matched=%d", cnt))

var tree string
err := db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT id, amount FROM orders WHERE user_id = 42 AND status = 2 AND created_at >= '2026-10-01 00:00:00' ORDER BY created_at").Scan(&tree)
expect("EXPLAIN FORMAT=TREE 可执行", err == nil, fmt.Sprintf("err=%v", err))
hasAllThree := strings.Contains(tree, "user_id = 42 AND status = 2") && strings.Contains(tree, "created_at")
expect("联合索引三列 (user_id, status, created_at) 全部命中范围定位", hasAllThree, strings.TrimSpace(tree))
expect("无需额外文件排序（无 Sort: 算子）", !strings.Contains(tree, "Sort:"), strings.TrimSpace(tree))`,
    task: '修正 `orders` 表的联合索引列顺序（等值列 `user_id, status` 在前，范围/排序列 `created_at` 在后），使三列全部生效（`key_len >= 14`）、预估扫描行数降到 30 以内且彻底消除 `Using filesort`。',
    hints: [
      '把 `KEY idx_bad (created_at, user_id, status)` 改为 `KEY idx_u_s_c (user_id, status, created_at)`。',
      '当 `user_id` 和 `status` 都是等值过滤时，第三列 `created_at` 既能做范围二分定位，又天然有序从而省掉 `ORDER BY created_at` 的排序。'
    ],
    question: '表上有联合索引 `(a, b, c)`，执行 `WHERE a = 1 AND b > 10 AND c = 5` 时，下列关于 B+Tree 检索的说法哪项最准确？',
    options: [
      '三列都无法使用索引，直接全表扫描',
      'B+Tree 可利用 `a` 和 `b` 定位范围区间，但无法用 `c` 做树上二分（InnoDB 会在引擎层借助 ICP 过滤 `c = 5` 减少回表）',
      'MySQL 会自动把索引重排成 `(a, c, b)`',
      '只有 `a` 生效，`b` 和 `c` 都要在 Server 层过滤'
    ],
    answer: 1,
    explanation: '在 `a = 1 AND b > 10` 区间内，`b` 是有序的可以走范围扫描，但 `c` 在不同的 `b` 下不再全局有序；不过因为 `c` 也在索引叶子节点里，InnoDB 索引下推（ICP）可以先在存储引擎层过滤 `c = 5`，只对满足条件的记录回表。',
    source: 'MySQL 8.4 Reference Manual - Multiple-Column Indexes'
  },
  {
    id: 'db-covering-icp',
    module: '03 · C 端高并发货架读优化与执行计划',
    tag: '覆盖索引 · ICP',
    shortTitle: 'Day 29：货架看板零回表覆盖索引与 ICP',
    title: '消灭随机回表：覆盖索引（Covering Index）与索引下推（ICP）',
    minutes: 20,
    kind: '真实实验',
    goal: '延续“字典目录 vs 正文”画面，亲手把 小欢甄选 商家货架结算汇总升级为覆盖索引（零回表 `Covering index`），并理解索引下推（ICP）如何替存储引擎省掉多余回表。',
    scenario: {
      title: '【小欢甄选 Day 18】商家看板统计上架单数和销售额，250 条记录竟要回表跳读 250 次！',
      problem: '小欢甄选 商家后台高频执行 `SELECT COUNT(*), SUM(amount) FROM ledger WHERE merchant_id = 7 AND status = 1`。虽然有 `(merchant_id, status)` 索引，但 `amount` 不在目录里，InnoDB 只能拿着 250 个主键去翻 250 处分散的正文页（每行还夹带着 300B 备注 `memo`）！',
      impact: '如果把轻量的 `amount` 也抄进二级索引目录末尾做成 `(merchant_id, status, amount)`，查询只需在紧凑的目录页里顺着扫 1~2 页就能算出总数和总金额，**正文一页都不用翻（零回表）**！'
    },
    commands: [
      { cmd: 'CREATE INDEX idx_m_s_a ON ledger(merchant_id, status, amount)', desc: '把高频查询/聚合列追加到索引尾部构成覆盖索引' },
      { cmd: 'EXPLAIN ... -- 观察 Extra: Using index', desc: 'Using index 表示完全命中覆盖索引，零回表' },
      { cmd: 'EXPLAIN ... -- 观察 Extra: Using index condition', desc: '表示触发了索引下推（ICP），减少无效回表' }
    ],
    body: `### 1. 秒懂覆盖索引：只看目录就拿到答案，根本不用翻正文！

还记得“新华字典”类比吗？如果一条 SQL 需要返回的**所有列（包括 \`SELECT\`、\`WHERE\`、\`GROUP BY\`、\`ORDER BY\`）都已经抄在了二级索引目录的叶子上**（别忘了：InnoDB 二级索引叶子**天生自带主键 \`id\`**！），InnoDB 就完全不需要拿着主键再翻回聚簇索引正文！

在 \`EXPLAIN\` 里看到 **\`Using index\`**（或 \`EXPLAIN FORMAT=TREE\` 里看到 **\`Covering index lookup\`**），就代表**零回表**：
- **收益 1**：少查整棵聚簇索引，彻底消灭几百/几千次随机回表 I/O；
- **收益 2**：二级索引不含 \`memo\`、富文本等大字段，一个 16KB 目录页能装的行数是正文页的 **5~20 倍**，顺序扫完只需 1~2 页且极易常驻内存！

### 2. 如果没法完全覆盖怎么办？索引下推（ICP）帮你少翻冤枉页

当查询必须回表取 \`memo\`，但 \`WHERE\` 里有**在索引里、却被范围条件截断的过滤列**时（比如索引 \`(category, price, on_sale)\`，查 \`category = 'audio' AND price > 100 AND on_sale = 1\`）：
- **没有 ICP（旧架构）**：InnoDB 把 \`price > 100\` 的 500 条记录全回表翻正文，交给 Server 层再把 \`on_sale = 0\` 的 450 条扔掉——白白回表 450 次！
- **开启 ICP（MySQL 5.6+ 默认开启）**：Server 层把 \`on_sale = 1\` **下推**给 InnoDB 引擎，引擎在目录页里一眼看到 \`on_sale = 0\` 就直接跳过，只对真正匹配的 50 条回表！\`EXPLAIN\` 会显示 \`Using index condition\`。

### 3. 顺手对照：PostgreSQL 的 Index-Only Scan

- **MySQL InnoDB**：二级索引本身不存事务可见性信息，覆盖索引走二级索引时若页级 \`PAGE_MAX_TRX_ID\` 小于当前 ReadView 最小活跃事务，则直接信任零回表；否则需回表查聚簇页的 \`DB_TRX_ID\`。
- **PostgreSQL**：堆表索引同样不存可见性，依赖 **Visibility Map（VM 位图）**判断整页是否全员可见（all-visible），如果长时间未 \`VACUUM\`，Index-Only Scan 会退化为大量 Heap Fetches 回堆表！

> **下一步预告**：索引建得再漂亮，线上也常出现“明明建了索引却压根没走”的灵异事件！下一节（Day 20）我们专门抓出**隐式类型转换**和**索引列套函数**两大隐形杀手！`,
    pitfalls: [
      {
        wrong: '为了凑覆盖索引，把 10 个大列全塞进一个超宽联合索引里。',
        right: '索引过宽会急剧增加写入维护成本和磁盘占用；只针对高频核心查询/聚合追加 1~2 个轻量列（如 `amount`、`status`、`created_at`）。'
      },
      {
        wrong: '用 `SELECT *` 查询，白白破坏已经建好的覆盖索引。',
        right: '`SELECT *` 会强迫引擎把所有未进索引的列都捞出来，必然触发回表；按需列举字段才能享受 `Using index`。'
      }
    ],
    comparison: [
      { name: '普通二级索引 + 回表', strength: '索引窄、写入开销低，适合查少量行的完整详情', cost: '命中数百/数千行聚合或列表时随机回表 I/O 很高' },
      { name: '覆盖索引（Using index）', strength: '零回表、极高扫描吞吐，适合高频列表、计数与金额汇总', cost: '多维护末尾覆盖列，写入和索引体积略增' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · Index Condition Pushdown Optimization', note: '官方详解 ICP 如何将过滤下推到存储引擎层减少回表', url: 'https://dev.mysql.com/doc/refman/8.4/en/index-condition-pushdown-optimization.html' }
    ],
    imports: ['strings'],
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE ledger (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tmerchant_id BIGINT NOT NULL,
\t\t\tstatus TINYINT NOT NULL,
\t\t\tamount INT NOT NULL,
\t\t\tmemo VARCHAR(500) NOT NULL,
\t\t\tKEY idx_cover (merchant_id, status, amount)
\t\t) ENGINE=InnoDB
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO ledger(merchant_id, status, amount, memo) VALUES (?, ?, ?, ?)")
\tmemo := strings.Repeat("x", 300)
\tfor i := 1; i <= 5000; i++ {
\t\tif _, err := stmt.ExecContext(ctx, i%10+1, (i/10)%2, 50+i%200, memo); err != nil { return err }
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE ledger")

\tvar plan string
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE SELECT COUNT(*), SUM(amount) FROM ledger WHERE merchant_id = 7 AND status = 1").Scan(&plan)
\tfmt.Println("覆盖索引执行计划（注意 Covering index）:")
\tfmt.Println(plan)
\treturn nil`,
    challenge: `\t// 故障复现：idx_ms 只有 (merchant_id, status)，统计 SUM(amount) 必须回表读取包含 300B memo 的聚簇行。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE ledger (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tmerchant_id BIGINT NOT NULL,
\t\t\tstatus TINYINT NOT NULL,
\t\t\tamount INT NOT NULL,
\t\t\tmemo VARCHAR(500) NOT NULL,
\t\t\tKEY idx_ms (merchant_id, status)
\t\t) ENGINE=InnoDB
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO ledger(merchant_id, status, amount, memo) VALUES (?, ?, ?, ?)")
\tmemo := strings.Repeat("x", 300)
\tfor i := 1; i <= 5000; i++ {
\t\tif _, err := stmt.ExecContext(ctx, i%10+1, (i/10)%2, 50+i%200, memo); err != nil { return err }
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE ledger")

\tvar plan string
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE SELECT COUNT(*), SUM(amount) FROM ledger WHERE merchant_id = 7 AND status = 1").Scan(&plan)
\tfmt.Println("当前回表执行计划:")
\tfmt.Println(plan)
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE ledger (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tmerchant_id BIGINT NOT NULL,
\t\t\tstatus TINYINT NOT NULL,
\t\t\tamount INT NOT NULL,
\t\t\tmemo VARCHAR(500) NOT NULL,
\t\t\tKEY idx_cover (merchant_id, status, amount)
\t\t) ENGINE=InnoDB
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO ledger(merchant_id, status, amount, memo) VALUES (?, ?, ?, ?)")
\tmemo := strings.Repeat("x", 300)
\tfor i := 1; i <= 5000; i++ {
\t\tif _, err := stmt.ExecContext(ctx, i%10+1, (i/10)%2, 50+i%200, memo); err != nil { return err }
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE ledger")

\tvar plan string
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE SELECT COUNT(*), SUM(amount) FROM ledger WHERE merchant_id = 7 AND status = 1").Scan(&plan)
\tfmt.Println("覆盖索引修复后执行计划:")
\tfmt.Println(plan)
\treturn nil`,
    verify: `var cnt, sumAmt int64
_ = db.QueryRowContext(ctx, "SELECT COUNT(*), COALESCE(SUM(amount), 0) FROM ledger WHERE merchant_id = 7 AND status = 1").Scan(&cnt, &sumAmt)
expect("统计结果准确（250 笔）", cnt == 250 && sumAmt > 0, fmt.Sprintf("cnt=%d sum=%d", cnt, sumAmt))

var tree string
err := db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT COUNT(*), SUM(amount) FROM ledger WHERE merchant_id = 7 AND status = 1").Scan(&tree)
expect("EXPLAIN FORMAT=TREE 可执行", err == nil, fmt.Sprintf("err=%v", err))
expect("命中覆盖索引（Covering index lookup，零回表）", strings.Contains(tree, "Covering index"), strings.TrimSpace(tree))`,
    task: '把 `ledger` 表的索引升级为覆盖索引 `(merchant_id, status, amount)`，使统计查询 `SELECT COUNT(*), SUM(amount) FROM ledger WHERE merchant_id = 7 AND status = 1` 在 `EXPLAIN` 中出现 `Using index`（零回表）。',
    hints: [
      '将 `KEY idx_ms (merchant_id, status)` 改为 `KEY idx_cover (merchant_id, status, amount)`。',
      '注意不要保留冗余的 `(merchant_id, status)` 索引，覆盖索引的前两列已经完全覆盖了它的能力。'
    ],
    question: '表 `t(id PK, a, b, c)` 上仅有普通二级索引 `idx_a(a)`，执行 `SELECT id, a FROM t WHERE a = 10` 是否会回表？',
    options: [
      '会回表，因为 `id` 不在 `idx_a` 的定义里',
      '不会回表，因为 InnoDB 所有二级索引的叶子节点天然携带主键 `id`，可直接命中覆盖索引（Using index）',
      '只有当 `id` 是 UUID 时才不回表',
      '一定会触发全表扫描'
    ],
    answer: 1,
    explanation: 'InnoDB 二级索引的叶子结构本质是 `(a, id)`，无需在建索引时画蛇添足写成 `(a, id)`，查 `id` 和 `a` 天然就是覆盖索引！',
    source: 'MySQL 8.4 Reference Manual - Covering Index & ICP'
  },
  {
    id: 'db-index-traps',
    module: '03 · C 端高并发货架读优化与执行计划',
    tag: '索引失效 · 函数索引',
    shortTitle: 'Day 31：商品条码隐式转换与品牌函数索引',
    title: '货架扫码全表扫？商品条码隐式类型转换与 MySQL 8 函数索引',
    minutes: 20,
    kind: '真实实验',
    goal: '复现 小欢甄选 货架商品条码表 `sku_barcodes` 中“字符串条码传整数”和“忽略大小写搜品牌码 `LOWER(brand_code)`”导致索引彻底失效的真实故障，掌握类型对齐与 MySQL 8 函数索引。',
    scenario: {
      title: '【小欢甄选 Day 31】货架条码 `barcode` 和品牌码 `brand_code` 都建了索引，仓库扫码与前台搜品牌却全线全表扫描！',
      problem: '小欢甄选 商品条码表 `sku_barcodes` 有两条高频查询：① 扫码枪查 `WHERE barcode = 69000000420`（`barcode` 是 `VARCHAR(20)`，代码却传了整数）；② C 端搜索框忽略大小写搜品牌码 `WHERE LOWER(brand_code) = \'xh-420\'`。明明两列都有索引，执行计划却全部退化为 `Table scan`！',
      impact: '在 MySQL 中，字符串与数字比较时会把**字符串列转成浮点数**，等价于 `CAST(barcode AS DOUBLE) = ...`；只要对索引列动了手脚（函数/隐式类型转换），B+Tree 的字典序就被破坏，优化器被迫放弃索引！'
    },
    commands: [
      { cmd: 'EXPLAIN ...; SHOW WARNINGS', desc: '查看优化器改写后的真实 SQL，一眼揪出隐式 CAST 转换' },
      { cmd: 'KEY idx_lower_brand ((LOWER(brand_code)))', desc: 'MySQL 8 函数索引（注意双层括号），底层维护虚拟生成列 B+Tree' },
      { cmd: "WHERE created_at >= '2026-01-01' AND created_at < '2027-01-01'", desc: '用区间替代 YEAR(created_at)=2026 保持索引可用' }
    ],
    body: `### 1. 四大高频索引失效陷阱（本质全相同：破坏 B+Tree 有序性）

1. **隐式类型转换**：\`barcode\` 是 \`VARCHAR\`，传入整数 \`69000000420\` → MySQL 规则将字符串转为 \`DOUBLE\`，等价于在索引列外包了一层 \`CAST(barcode AS DOUBLE)\`，索引彻底失效！（反过来，\`INT\` 列传 \`'42'\` 时是把常量转成整数，索引列未被加工，反而能走索引——但工程上仍应严格类型对齐！）
2. **索引列参与函数或算术运算**：\`WHERE YEAR(created_at) = 2026\`、\`WHERE price_cents / 100 > 50\`、\`WHERE LOWER(brand_code) = ?\`。
   - **解法 A（范围改写）**：把运算移到等号右侧常量上（如 \`price_cents > 5000\`、\`created_at >= '2026-01-01' AND created_at < '2027-01-01'\`）。
   - **解法 B（MySQL 8 函数索引）**：确实需要按表达式查询时，建函数索引 \`KEY idx_lower_brand ((LOWER(brand_code)))\`（底层会自动维护虚拟生成列的 B+Tree！）。
3. **前导通配符**：\`LIKE '%pro'\` 无法按字典前缀二分；前缀匹配 \`LIKE 'xh-%'\` 可以走 \`range\`。
4. **字符集 / 排序规则不一致**：关联两张货架表时一张 \`utf8mb4_0900_ai_ci\`、一张 \`utf8mb4_general_ci\`，会导致被驱动表触发隐式 \`CONVERT()\` 索引失效！

### 2. 排错神器：\`EXPLAIN\` 后立刻执行 \`SHOW WARNINGS\`

MySQL 优化器执行完 \`EXPLAIN\` 后，会把重写后的等价 SQL 放进 \`SHOW WARNINGS\` 的 \`Note\` 中——任何隐式 \`CAST\`、字符集转换都会原形毕露！

> **下一步预告**：单表索引全搞定了，那货架里 \`spus JOIN skus\` 两张表关联查询时数据库是怎么执行的？下一节（Day 33）我们精读 \`EXPLAIN ANALYZE\`，搞懂 **Nested Loop Join** 和 **Hash Join**！`,
    pitfalls: [
      {
        wrong: '写 `WHERE DATE_FORMAT(created_at, \'%Y-%m\') = \'2026-10\'` 按月查货架销量。',
        right: '改为左闭右开范围 `created_at >= \'2026-10-01 00:00:00\' AND created_at < \'2026-11-01 00:00:00\'`，完美命中索引！'
      },
      {
        wrong: '在 MySQL 8 建函数索引时只写一层括号 `KEY idx_b (LOWER(brand_code))`，报错语法错误。',
        right: 'MySQL 8 规定表达式索引必须用双层括号：`KEY idx_lower_brand ((LOWER(brand_code)))`，且查询表达式必须与索引表达式完全匹配。'
      }
    ],
    comparison: [
      { name: '改写 SQL（常量侧运算）', strength: '零额外索引存储与写入成本，性能最优', cost: '仅适用于可逆变换（如时间区间、价格乘除）' },
      { name: '函数索引 ((expr))', strength: '支持 JSON 字段提取、大小写归一、反转后缀等复杂表达式走索引', cost: '写入时需计算表达式并维护一棵二级索引，且 SQL 写法必须精确匹配' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · Functional Key Parts', note: '官方 MySQL 8 函数索引语法与使用限制', url: 'https://dev.mysql.com/doc/refman/8.4/en/create-index.html#create-index-functional-key-parts' },
      { title: 'MySQL 8.4 Manual · Type Conversion in Expression Evaluation', note: '字符串与数字隐式转换规则', url: 'https://dev.mysql.com/doc/refman/8.4/en/type-conversion.html' }
    ],
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE sku_barcodes (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tbarcode VARCHAR(20) NOT NULL,
\t\t\tbrand_code VARCHAR(100) COLLATE utf8mb4_bin NOT NULL,
\t\t\tKEY idx_barcode (barcode),
\t\t\tKEY idx_lower_brand ((LOWER(brand_code)))
\t\t) ENGINE=InnoDB
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO sku_barcodes(barcode, brand_code) VALUES (?, ?)")
\tfor i := 1; i <= 2000; i++ {
\t\tif _, err := stmt.ExecContext(ctx, fmt.Sprintf("690%08d", i), fmt.Sprintf("XH-%d-PRO", i)); err != nil { return err }
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE sku_barcodes")

\tvar p1, p2 string
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE SELECT id FROM sku_barcodes WHERE barcode = '69000000420'").Scan(&p1)
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE SELECT id FROM sku_barcodes WHERE LOWER(brand_code) = 'xh-420-pro'").Scan(&p2)
\tfmt.Println("条码字符串对齐走索引:\\n", p1)
\tfmt.Println("品牌码函数索引命中:\\n", p2)
\treturn nil`,
    challenge: `\t// 故障复现：
\t// 1) sku_barcodes 只有普通 idx_brand(brand_code)，在 utf8mb4_bin 下用 LOWER(brand_code) 查询无法命中索引；
\t// 2) 下方查询把整型参数 69000000420 传给 VARCHAR 列 barcode，触发隐式类型转换全表扫！
\t// 请修复建表索引（增加函数索引 ((LOWER(brand_code)))）并修正下方查询 SQL 存入表 query_audit 验证。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE sku_barcodes (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tbarcode VARCHAR(20) NOT NULL,
\t\t\tbrand_code VARCHAR(100) COLLATE utf8mb4_bin NOT NULL,
\t\t\tKEY idx_barcode (barcode),
\t\t\tKEY idx_brand (brand_code)
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE query_audit (
\t\t\tname VARCHAR(32) PRIMARY KEY,
\t\t\tplan_text TEXT NOT NULL
\t\t) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO sku_barcodes(barcode, brand_code) VALUES (?, ?)")
\tfor i := 1; i <= 2000; i++ {
\t\tif _, err := stmt.ExecContext(ctx, fmt.Sprintf("690%08d", i), fmt.Sprintf("XH-%d-PRO", i)); err != nil { return err }
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE sku_barcodes")

\tvar pBarcode, pBrand string
\t// Bug 1: barcode 是 VARCHAR，却传数字字面量
\t_ = db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT id FROM sku_barcodes WHERE barcode = 69000000420").Scan(&pBarcode)
\t// Bug 2: 缺少函数索引 ((LOWER(brand_code)))
\t_ = db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT id FROM sku_barcodes WHERE LOWER(brand_code) = 'xh-420-pro'").Scan(&pBrand)
\t_, _ = db.ExecContext(ctx, "INSERT INTO query_audit(name, plan_text) VALUES ('barcode', ?), ('brand', ?)", pBarcode, pBrand)
\tfmt.Println("barcode 执行计划:\\n", pBarcode)
\tfmt.Println("brand 执行计划:\\n", pBrand)
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE sku_barcodes (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tbarcode VARCHAR(20) NOT NULL,
\t\t\tbrand_code VARCHAR(100) COLLATE utf8mb4_bin NOT NULL,
\t\t\tKEY idx_barcode (barcode),
\t\t\tKEY idx_lower_brand ((LOWER(brand_code)))
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE query_audit (
\t\t\tname VARCHAR(32) PRIMARY KEY,
\t\t\tplan_text TEXT NOT NULL
\t\t) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO sku_barcodes(barcode, brand_code) VALUES (?, ?)")
\tfor i := 1; i <= 2000; i++ {
\t\tif _, err := stmt.ExecContext(ctx, fmt.Sprintf("690%08d", i), fmt.Sprintf("XH-%d-PRO", i)); err != nil { return err }
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE sku_barcodes")

\tvar pBarcode, pBrand string
\t_ = db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT id FROM sku_barcodes WHERE barcode = '69000000420'").Scan(&pBarcode)
\t_ = db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT id FROM sku_barcodes WHERE LOWER(brand_code) = 'xh-420-pro'").Scan(&pBrand)
\t_, _ = db.ExecContext(ctx, "INSERT INTO query_audit(name, plan_text) VALUES ('barcode', ?), ('brand', ?)", pBarcode, pBrand)
\tfmt.Println("barcode 执行计划:\\n", pBarcode)
\tfmt.Println("brand 执行计划:\\n", pBrand)
\treturn nil`,
    verify: `var pBarcode, pBrand string
_ = db.QueryRowContext(ctx, "SELECT plan_text FROM query_audit WHERE name='barcode'").Scan(&pBarcode)
_ = db.QueryRowContext(ctx, "SELECT plan_text FROM query_audit WHERE name='brand'").Scan(&pBrand)
if pBarcode == "" {
	_ = db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT id FROM sku_barcodes WHERE barcode = '69000000420'").Scan(&pBarcode)
	_ = db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT id FROM sku_barcodes WHERE LOWER(brand_code) = 'xh-420-pro'").Scan(&pBrand)
}
expect("barcode 查询消除隐式转换，命中索引查找", strings.Contains(pBarcode, "Index lookup") || strings.Contains(pBarcode, "Covering index lookup"), pBarcode)
expect("LOWER(brand_code) 命中函数索引，无 Table scan", (strings.Contains(pBrand, "Index lookup") || strings.Contains(pBrand, "Covering index lookup")) && !strings.Contains(pBrand, "Table scan"), pBrand)`,
    task: '修复货架条码表两个索引失效故障：① 将 `barcode` 查询参数对齐为字符串消除隐式转换；② 为 `sku_barcodes` 建立 MySQL 8 函数索引 `((LOWER(brand_code)))`，使两条查询的 `EXPLAIN FORMAT=TREE` 均命中索引查找。',
    hints: [
      '把 `WHERE barcode = 69000000420` 改为 `WHERE barcode = \'69000000420\'`（Go 中传 `string` 类型参数）。',
      '把 `KEY idx_brand (brand_code)` 改为 `KEY idx_lower_brand ((LOWER(brand_code)))`，注意双层括号。'
    ],
    question: '为什么在 MySQL 中 `VARCHAR` 条码列传整数会索引失效，但 `INT` 主键列传纯数字字符串（如 `WHERE id = \'42\'`）却依然能命中索引？',
    options: [
      'MySQL 禁止对整数列做全表扫描',
      'MySQL 字符串与数字比较时统一把字符串转数字：对 `VARCHAR` 列相当于在列上套了 `CAST(col AS DOUBLE)` 破坏有序性；对 `INT` 列只把右侧常量 `\'42\'` 转成 42，索引列本身未被加工',
      '整数索引比字符串索引多一层哈希缓存',
      '两者其实都会索引失效'
    ],
    answer: 1,
    explanation: '判断索引是否失效的本质就是看“函数/转换作用在列上还是常量上”。转换落在索引列上时，B+Tree 无法直接按原值二分查找。',
    source: 'MySQL 8.4 Reference Manual - Functional Key Parts & Type Conversion'
  },
  {
    id: 'db-explain-joins',
    module: '03 · C 端高并发货架读优化与执行计划',
    tag: 'EXPLAIN · Join 算法',
    shortTitle: 'Day 33：spus JOIN skus 执行计划与 Join 算法',
    title: '货架多表关联为什么慢？精读 EXPLAIN ANALYZE 与 Nested Loop / Hash Join',
    minutes: 22,
    kind: '真实实验',
    goal: '精通 `EXPLAIN FORMAT=TREE` 与 `EXPLAIN ANALYZE` 核心指标（尤其是 `loops` 乘数！），理解 小欢甄选 `spus JOIN skus` 的 Index Nested-Loop Join 与 Hash Join 抉择，并亲手为被驱动表 `skus.spu_id` 补齐覆盖索引。',
    scenario: {
      title: '【小欢甄选 Day 33】首页只展示 15 款精选热推 SPU 的在售 SKU，竟触发 Hash Join 全表扫 5000 个 SKU！',
      problem: '小欢甄选 首页精选货架执行 `SELECT s.title, k.price_cents FROM spus s JOIN skus k ON k.spu_id = s.id WHERE s.is_featured = 1`。全库精选 SPU 只有 15 款，但 `skus.spu_id` 忘了建索引，MySQL 8 被迫把 5,000 个 SKU 全扫一遍建内存哈希表再探查！',
      impact: '用小结果集（15 款精选 SPU）驱动大表 `skus` 时，只要被驱动表有 `(spu_id, price_cents)` 索引，只需做 **15 次 B+Tree 覆盖点查**（Index Nested-Loop Join）；没有索引就只能全表扫大表并吃光服务器 `join_buffer_size`！'
    },
    commands: [
      { cmd: 'EXPLAIN FORMAT=TREE SELECT ...', desc: '树形结构展示驱动顺序、Join 算法与预估代价' },
      { cmd: 'EXPLAIN ANALYZE SELECT ...', desc: '实际执行并返回每层算子的 actual time、rows、loops' },
      { cmd: 'KEY idx_spu_price (spu_id, price_cents)', desc: '为被驱动表 skus 建立关联覆盖索引，启用零回表 Index Nested-Loop Join' }
    ],
    body: `### 1. MySQL 8 的两种核心 Join 物理算法

1. **Index Nested-Loop Join（INLJ）**：
   - 优化器选择过滤后行数更少的表作为**驱动表（Outer）**（本例是 15 款精选 \`spus\`）；
   - 对驱动表输出的每一行，拿关联键 \`s.id\` 去**被驱动表（Inner）\`skus\` 的索引**上做一次 B+Tree 点查；
   - 时间复杂度近似 \`O(N_outer * log(N_inner))\`。当驱动表只过滤出 15 行、\`skus\` 有 1,000 万行时，只需 15 次索引查找，毫秒返回！
2. **Hash Join（MySQL 8.0.18+ 引入，取代 BNL）**：
   - 当关联列**没有可用索引**（或大表全量等值聚合分析）时触发；
   - 先把较小输入表（Build Input）读入内存哈希表（超过自有服务器 \`join_buffer_size\` 会溢写临时磁盘文件！），再全量扫描另一张表（Probe Input）查哈希表；
   - 适合 **OLAP 大表全量关联**，但在 C 端高并发货架点查场景中全扫大表是灾难！

### 2. \`EXPLAIN ANALYZE\` 怎么看才算真正看懂？

看这一行真实输出：
\`\`\`text
-> Covering index lookup on k using idx_spu_price (spu_id=s.id)  (cost=1.2 rows=10) (actual time=0.012..0.025 rows=10 loops=15)
\`\`\`
- **\`loops=15\`**：被驱动算子一共被外层调用了 15 次；
- **\`rows=10\`**：**每次循环的平均输出行数**（总输出 = \`10 × 15 = 150\` 行）；
- **\`actual time=0.012..0.025\`**：单次循环的首行耗时与末行耗时（毫秒），总耗时 ≈ \`0.025 × 15 = 0.37ms\`！
- **对比 PostgreSQL**：PG 的 \`EXPLAIN (ANALYZE, BUFFERS)\` 除了 Nested Loop 和 Hash Join，还额外支持 **Merge Join**（适合两表均已有序的大表合并），并能直接看到每层算子的 \`shared hit/read\` 页数。

> **下一步预告**：搞懂了执行计划，为什么有时“索引建对了、SQL 也写对了”，优化器却偏偏选择全表扫？下一节（Day 35）揭开 CBO 优化器的**成本账本与货架缺货预警数据倾斜直方图**！`,
    pitfalls: [
      {
        wrong: '看到 `EXPLAIN ANALYZE` 里 `rows=10` 就以为总共只扫了 10 行，忽略了末尾的 `loops=5000`。',
        right: '内层算子的 `rows` 和 `actual time` 都是**单次循环平均值**！必须乘以 `loops` 才是真实总工作量。'
      },
      {
        wrong: '给 `spus` 建了索引却忘了给被驱动表 `skus` 的外键列 `spu_id` 建索引。',
        right: '在 `JOIN` 中，**被驱动表的关联列必须建索引**！否则驱动表再小，被驱动表照样被迫全表扫。'
      }
    ],
    comparison: [
      { name: 'Index Nested-Loop Join', strength: '小结果集驱动大表时极快，只触碰少量索引页，内存极省', cost: '要求被驱动表的关联列必须有高效索引' },
      { name: 'Hash Join', strength: '无索引或大表全量等值关联时避免 O(N×M) 灾难，OLAP 利器', cost: '必须扫描两张表全部满足条件的输入行，超 join_buffer_size 还会落盘' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · Hash Join Optimization', note: '官方详解 MySQL 8 Hash Join 触发条件与内存溢写机制', url: 'https://dev.mysql.com/doc/refman/8.4/en/hash-joins.html' },
      { title: 'MySQL 8.4 Manual · EXPLAIN ANALYZE', note: '树形执行计划与 loops/actual time 指标定义', url: 'https://dev.mysql.com/doc/refman/8.4/en/explain.html#explain-analyze' }
    ],
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE spus (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\ttitle VARCHAR(64) NOT NULL,
\t\t\tis_featured TINYINT NOT NULL,
\t\t\tKEY idx_featured (is_featured)
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE skus (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tspu_id BIGINT UNSIGNED NOT NULL,
\t\t\tprice_cents INT NOT NULL,
\t\t\tKEY idx_spu_price (spu_id, price_cents)
\t\t) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tss, _ := tx.PrepareContext(ctx, "INSERT INTO spus(id, title, is_featured) VALUES (?, ?, ?)")
\tsk, _ := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, price_cents) VALUES (?, ?)")
\tfor i := 1; i <= 500; i++ {
\t\tfeat := 0
\t\tif i <= 15 { feat = 1 }
\t\tif _, err := ss.ExecContext(ctx, i, fmt.Sprintf("小欢甄选商品-%d", i), feat); err != nil { return err }
\t}
\tfor i := 1; i <= 5000; i++ {
\t\tif _, err := sk.ExecContext(ctx, i%500+1, 9900+i%300); err != nil { return err }
\t}
\t_ = ss.Close(); _ = sk.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE spus, skus")

\tvar plan string
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE SELECT s.title, k.price_cents FROM spus s JOIN skus k ON k.spu_id = s.id WHERE s.is_featured = 1").Scan(&plan)
\tfmt.Println("小欢甄选 spus JOIN skus (Index Nested-Loop Join) 执行计划:")
\tfmt.Println(plan)
\treturn nil`,
    challenge: `\t// 故障复现：skus.spu_id 与 spus.is_featured 缺少索引，导致 15 款精选 SPU 的关联查询被迫走 Hash Join + 全表扫描 5000 个 SKU！
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE spus (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\ttitle VARCHAR(64) NOT NULL,
\t\t\tis_featured TINYINT NOT NULL
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE skus (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tspu_id BIGINT UNSIGNED NOT NULL,
\t\t\tprice_cents INT NOT NULL
\t\t) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tss, _ := tx.PrepareContext(ctx, "INSERT INTO spus(id, title, is_featured) VALUES (?, ?, ?)")
\tsk, _ := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, price_cents) VALUES (?, ?)")
\tfor i := 1; i <= 500; i++ {
\t\tfeat := 0
\t\tif i <= 15 { feat = 1 }
\t\tif _, err := ss.ExecContext(ctx, i, fmt.Sprintf("小欢甄选商品-%d", i), feat); err != nil { return err }
\t}
\tfor i := 1; i <= 5000; i++ {
\t\tif _, err := sk.ExecContext(ctx, i%500+1, 9900+i%300); err != nil { return err }
\t}
\t_ = ss.Close(); _ = sk.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE spus, skus")

\tvar plan string
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE SELECT s.title, k.price_cents FROM spus s JOIN skus k ON k.spu_id = s.id WHERE s.is_featured = 1").Scan(&plan)
\tfmt.Println("当前执行计划（注意 Hash join 与全表扫 skus）:")
\tfmt.Println(plan)
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE spus (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\ttitle VARCHAR(64) NOT NULL,
\t\t\tis_featured TINYINT NOT NULL,
\t\t\tKEY idx_featured (is_featured)
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE skus (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tspu_id BIGINT UNSIGNED NOT NULL,
\t\t\tprice_cents INT NOT NULL,
\t\t\tKEY idx_spu_price (spu_id, price_cents)
\t\t) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tss, _ := tx.PrepareContext(ctx, "INSERT INTO spus(id, title, is_featured) VALUES (?, ?, ?)")
\tsk, _ := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, price_cents) VALUES (?, ?)")
\tfor i := 1; i <= 500; i++ {
\t\tfeat := 0
\t\tif i <= 15 { feat = 1 }
\t\tif _, err := ss.ExecContext(ctx, i, fmt.Sprintf("小欢甄选商品-%d", i), feat); err != nil { return err }
\t}
\tfor i := 1; i <= 5000; i++ {
\t\tif _, err := sk.ExecContext(ctx, i%500+1, 9900+i%300); err != nil { return err }
\t}
\t_ = ss.Close(); _ = sk.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE spus, skus")

\tvar plan string
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE SELECT s.title, k.price_cents FROM spus s JOIN skus k ON k.spu_id = s.id WHERE s.is_featured = 1").Scan(&plan)
\tfmt.Println("修复后执行计划:")
\tfmt.Println(plan)
\treturn nil`,
    verify: `var tree string
err := db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT s.title, k.price_cents FROM spus s JOIN skus k ON k.spu_id = s.id WHERE s.is_featured = 1").Scan(&tree)
expect("EXPLAIN FORMAT=TREE 可执行", err == nil, fmt.Sprintf("err=%v", err))
expect("使用 Nested loop 替代 Hash join", strings.Contains(tree, "Nested loop") && !strings.Contains(tree, "Hash join"), tree)
expect("spus 与 skus 两表均无 Table scan", !strings.Contains(tree, "Table scan"), tree)`,
    task: '为 `spus` 的过滤列 `is_featured` 和被驱动表 `skus` 的关联列 `spu_id`（建议做成 `(spu_id, price_cents)` 覆盖索引）建立合适索引，使货架关联查询从全表扫描 + Hash Join 优化为无全表扫的 Index Nested-Loop Join。',
    hints: [
      '在 `spus` 上加 `KEY idx_featured (is_featured)`，在 `skus` 上加 `KEY idx_spu_price (spu_id, price_cents)`。',
      '15 款精选 SPU 作为小驱动表，去 `skus` 上只需做 15 次覆盖索引查找，彻底避开 5,000 行全表扫。'
    ],
    question: '在 `EXPLAIN ANALYZE` 输出中，某内层索引查找显示 `(actual time=0.05..0.10 rows=20 loops=1000)`，它的实际总耗时和总输出行数大约是多少？',
    options: [
      '总耗时约 0.10ms，总输出 20 行',
      '总耗时约 100ms（0.10ms × 1000），总输出约 20,000 行（20 × 1000）',
      '总耗时约 50ms，总输出 1,000 行',
      'loops 只表示重试次数，不乘以 rows'
    ],
    answer: 1,
    explanation: 'MySQL 的 `EXPLAIN ANALYZE` 遵循火山模型迭代器统计，`actual time` 与 `rows` 都是单次调用的均值，必须乘以 `loops` 才是这个算子消耗的真实总成本。',
    source: 'MySQL 8.4 Reference Manual - EXPLAIN ANALYZE & Hash Joins'
  },
  {
    id: 'db-stats-analyze',
    module: '03 · C 端高并发货架读优化与执行计划',
    tag: '优化器代价 · 直方图',
    shortTitle: 'Day 35：货架缺货预警倾斜、CBO 代价与直方图',
    title: '为什么有索引却不走？优化器 Cost Model、数据倾斜与直方图',
    minutes: 20,
    kind: '真实实验',
    goal: '看懂 CBO（基于代价的优化器）的真实算账逻辑，明白为什么查 小欢甄选 99.5% 正常在售 SKU 走全表扫反而是“聪明决定”，并亲手用 `ANALYZE TABLE` + 直方图精准加速 0.5% 缺货预警查询。',
    scenario: {
      title: '【小欢甄选 Day 35】货架库存预警表 `sku_stock_alerts` 建了 `alert_status` 索引，为什么查正常商品走全表扫、查缺货预警才走索引？',
      problem: '小欢甄选 的货架巡检表 `sku_stock_alerts` 有 4,000 条 SKU 状态：99.5% 是 `alert_status=1`（库存健康），只有 0.5%（20 条）是 `alert_status=9`（急需补货告警）。同样一条 SQL 换个状态值，执行计划天差地别；大批量导入后还偶尔选错索引！',
      impact: '盲目给低区分度列建索引会白白拖慢写入；而不懂优化器“顺序扫全表 vs 大量随机回表”的代价临界点，线上排错时就会把优化器的正确决策误判成 Bug！'
    },
    commands: [
      { cmd: 'ANALYZE TABLE sku_stock_alerts', desc: '重新采样 InnoDB 索引页并刷新持久化统计信息' },
      { cmd: 'ANALYZE TABLE sku_stock_alerts UPDATE HISTOGRAM ON alert_status WITH 16 BUCKETS', desc: 'MySQL 8 为数据倾斜列建立直方图统计' },
      { cmd: "SELECT * FROM mysql.innodb_index_stats WHERE table_name='sku_stock_alerts'", desc: '查看 InnoDB 持久化索引基数与页数统计' }
    ],
    body: `### 1. 为什么有索引却走全表扫？CBO 代价账本

MySQL 使用 **CBO（Cost-Based Optimizer）**，而不是“只要有索引就无脑走索引”的规则器：
- **走二级索引 + 回表**：估算要读 \`R\` 行，每次回表都可能是一次随机页 I/O（代价权重远高于顺序读），加上二级索引本身的扫描代价；
- **直接全表扫聚簇索引**：虽然读的行数多，但数据页按主键物理连续存放，顺序读摊薄代价低。

因此存在一条著名的**选择率临界点（通常约 15%~30%）**：
- 查 \`alert_status = 9\`（缺货预警仅占 0.5%，约 20 行）→ **果断走索引回表**；
- 查 \`alert_status = 1\`（库存健康占 99.5%，3,980 行）→ 回表 3,980 次比顺序扫完 4,000 行慢得多，**优化器主动放弃索引走 \`ALL\` 是完全正确的决策！**

### 2. 统计信息（Cardinality）是怎么算出来的？

InnoDB 不可能每次优化都全表数一遍，而是用**随机采样 N 个叶页**（默认 \`innodb_stats_persistent_sample_pages = 20\`）估算不同值基数（Cardinality），并持久化在 \`mysql.innodb_index_stats\` 中。当表数据变动超过 10% 时后台自动重新采样。
- **数据严重倾斜时**：仅靠平均基数无法反映 \`alert_status=9\` 只有 20 行，MySQL 8 支持 **Histogram（直方图）** 记录具体值的分布频率！
- **突发大批量铺货/归档后**：自动重算还没来得及跑，可能短暂选错索引，手动执行 **\`ANALYZE TABLE\`** 可立即校准（几乎不锁表，只加极短元数据锁）。

> **进入下一阶段预告**：阶段 03 C 端高并发读优化全部通关！从 **Day 45（阶段 04）** 开始，C 端买家正式在 小欢甄选 下单付款——我们进入**交易核心、订单商品快照、支付幂等与 MVCC 并发控制**！`,
    pitfalls: [
      {
        wrong: '给 `gender` 或均匀分布的 `is_deleted` 建单列索引，以为能加速所有查询。',
        right: '单列基数极低且分布均匀时，命中率常超 30%，优化器根本不会用它；只有极端倾斜（如 99.5% 正常、0.5% 缺货预警）或作为联合索引前缀时才有价值。'
      },
      {
        wrong: '一旦发现优化器选错索引，立刻在业务 SQL 里写死 `FORCE INDEX(...)`。',
        right: '`FORCE INDEX` 是硬编码炸弹——半年后数据分布变了反而会把好查询拖垮；优先检查统计信息（`ANALYZE TABLE`）、索引设计或直方图。'
      }
    ],
    comparison: [
      { name: '默认索引采样统计', strength: '几乎零开销，自动随 10% 变更触发更新', cost: '均匀分布假设下，对严重数据倾斜列估算误差较大' },
      { name: 'MySQL 8 直方图（Histogram）', strength: '精准刻画数据倾斜分布（Singleton / Equi-Height）', cost: '不会自动更新，需定期或批量变更后手动 `UPDATE HISTOGRAM`' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · Optimizer Statistics & Histograms', note: '官方直方图统计与 ANALYZE TABLE 机制说明', url: 'https://dev.mysql.com/doc/refman/8.4/en/optimizer-statistics.html' },
      { title: 'MySQL 8.4 Manual · Configuring Persistent Optimizer Statistics', note: 'InnoDB 持久化采样页参数详解', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-persistent-stats.html' }
    ],
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE sku_stock_alerts (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\talert_status TINYINT NOT NULL,
\t\t\twarehouse_id TINYINT NOT NULL,
\t\t\tsku_note VARCHAR(200) NOT NULL,
\t\t\tKEY idx_alert_wh (alert_status, warehouse_id)
\t\t) ENGINE=InnoDB
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO sku_stock_alerts(alert_status, warehouse_id, sku_note) VALUES (?, ?, ?)")
\tfor i := 1; i <= 4000; i++ {
\t\tst := 1 // 99.5% 库存健康
\t\tif i > 3980 { st = 9 } // 0.5% 缺货预警待补货
\t\tif _, err := stmt.ExecContext(ctx, st, i%5, "sku-stock-check"); err != nil { return err }
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE sku_stock_alerts")
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE sku_stock_alerts UPDATE HISTOGRAM ON alert_status WITH 16 BUCKETS")

\tvar pCommon, pRare string
\t_ = db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT id, sku_note FROM sku_stock_alerts WHERE alert_status = 1").Scan(&pCommon)
\t_ = db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT id, sku_note FROM sku_stock_alerts WHERE alert_status = 9 AND warehouse_id = 4").Scan(&pRare)
\tfmt.Println("查占 99.5% 的健康库存 alert_status=1（优化器理性选择全表扫）:\\n", pCommon)
\tfmt.Println("查占 0.5% 的 4 号仓缺货预警 alert_status=9（优化器精准走索引）:\\n", pRare)
\treturn nil`,
    challenge: `\t// 实战场景：4000 个 SKU 巡检记录中 99.5% 是 alert_status=1（健康），0.5%（20 条）是 alert_status=9（缺货预警），
\t// 运营后台高频查询 4 号仓的紧急缺货告警：WHERE alert_status = 9 AND warehouse_id = 4。
\t// 当前表既没有建索引，也没刷新统计信息与直方图。请建立联合索引并执行 ANALYZE TABLE + 直方图采集！
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE sku_stock_alerts (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\talert_status TINYINT NOT NULL,
\t\t\twarehouse_id TINYINT NOT NULL,
\t\t\tsku_note VARCHAR(200) NOT NULL
\t\t) ENGINE=InnoDB
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO sku_stock_alerts(alert_status, warehouse_id, sku_note) VALUES (?, ?, ?)")
\tfor i := 1; i <= 4000; i++ {
\t\tst := 1
\t\tif i > 3980 { st = 9 }
\t\tif _, err := stmt.ExecContext(ctx, st, i%5, "sku-stock-check"); err != nil { return err }
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }

\tvar plan string
\t_ = db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT id, sku_note FROM sku_stock_alerts WHERE alert_status = 9 AND warehouse_id = 4").Scan(&plan)
\tfmt.Println("当前执行计划:\\n", plan)
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE sku_stock_alerts (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\talert_status TINYINT NOT NULL,
\t\t\twarehouse_id TINYINT NOT NULL,
\t\t\tsku_note VARCHAR(200) NOT NULL,
\t\t\tKEY idx_alert_wh (alert_status, warehouse_id)
\t\t) ENGINE=InnoDB
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO sku_stock_alerts(alert_status, warehouse_id, sku_note) VALUES (?, ?, ?)")
\tfor i := 1; i <= 4000; i++ {
\t\tst := 1
\t\tif i > 3980 { st = 9 }
\t\tif _, err := stmt.ExecContext(ctx, st, i%5, "sku-stock-check"); err != nil { return err }
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE sku_stock_alerts")
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE sku_stock_alerts UPDATE HISTOGRAM ON alert_status WITH 16 BUCKETS")

\tvar plan string
\t_ = db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT id, sku_note FROM sku_stock_alerts WHERE alert_status = 9 AND warehouse_id = 4").Scan(&plan)
\tfmt.Println("优化后执行计划:\\n", plan)
\treturn nil`,
    verify: `var tree string
_ = db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT id, sku_note FROM sku_stock_alerts WHERE alert_status = 9 AND warehouse_id = 4").Scan(&tree)
expect("稀疏缺货预警查询走索引查找（非 Table scan）", strings.Contains(tree, "Index lookup") && !strings.Contains(tree, "Table scan"), tree)

var histCount int
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM information_schema.COLUMN_STATISTICS WHERE SCHEMA_NAME='lab' AND TABLE_NAME='sku_stock_alerts' AND COLUMN_NAME='alert_status'").Scan(&histCount)
expect("已为倾斜列 alert_status 采集直方图统计", histCount == 1, fmt.Sprintf("histograms=%d", histCount))

var commonTree string
_ = db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT id, sku_note FROM sku_stock_alerts WHERE alert_status = 1").Scan(&commonTree)
expect("99.5% 健康库存 alert_status=1 理性走全表扫（验证 CBO 临界点）", strings.Contains(commonTree, "Table scan"), commonTree)`,
    task: '为 `sku_stock_alerts` 建立联合索引 `(alert_status, warehouse_id)`，执行 `ANALYZE TABLE` 与 `UPDATE HISTOGRAM ON alert_status` 采集直方图统计，验证 0.5% 缺货预警走索引、99.5% 健康库存自动回退全表扫。',
    hints: [
      '建表时添加 `KEY idx_alert_wh (alert_status, warehouse_id)`。',
      '批量插入后执行 `ANALYZE TABLE sku_stock_alerts` 和 `ANALYZE TABLE sku_stock_alerts UPDATE HISTOGRAM ON alert_status WITH 16 BUCKETS`。'
    ],
    question: '为什么在货架巡检大表上执行 `WHERE alert_status = 1`（占全表 99.5% 数据）时，即使 `alert_status` 上有二级索引，MySQL 优化器也选择全表扫描？',
    options: [
      'InnoDB 二级索引最多只支持返回 1000 行',
      '走二级索引需要针对 99.5% 的行发起大量随机回表 I/O，总代价比顺序扫一遍聚簇索引更高，CBO 自动选择了代价更低的方案',
      'alert_status 是 TINYINT 类型无法走索引',
      '只有加了 ORDER BY 才能触发二级索引'
    ],
    answer: 1,
    explanation: '优化器的目标是总执行代价最低，而不是“必须走索引”。当回表比例高到一定阈值时，顺序扫描整棵聚簇索引远快于来回跳动的随机回表。',
    source: 'MySQL 8.4 Reference Manual - Optimizer Statistics'
  }
];
