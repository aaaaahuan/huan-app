import type { LessonSeed } from '../course';
import {
  BASE_SCHEMA_AFTER_L21,
  BASE_SCHEMA_FOR_L28
} from './mall-schema';

export const mysqlModule6Engineering: LessonSeed[] = [
  {
    id: 'db-deep-pagination',
    module: '06 · 生产抗压、CQRS 读宽表与服务器调优',
    tag: '深分页 · Keyset 游标',
    shortTitle: 'Day 84：货架瀑布流深分页与 Keyset 游标',
    title: '货架瀑布流越刷越慢？spus OFFSET 深分页灾难 → Keyset 游标分页',
    minutes: 20,
    kind: '真实实验',
    goal: '直接在商城 `spus` 表灌入 12,000 款商品，用 `EXPLAIN ANALYZE` 实测 C 端瀑布流 `LIMIT 20 OFFSET 10000` 丢弃前 10,000 行的扫描代价，改用 Keyset 游标分页（`WHERE id > ?`）把深分页压到恒定毫秒级！',
    scenario: {
      title: '【小欢甄选 Day 84】C 端货架瀑布流被刷到第 501 页，`OFFSET 10000` 把从库 CPU 打爆！',
      problem: '货架无限下拉流接口 `ListShelfFeed` 查 `spus` 用了传统页码：`SELECT id, title FROM spus ORDER BY id LIMIT 20 OFFSET 10000`。第 1 页 0.2ms，翻到第 501 页耗时暴涨，且上新商品时上下页还出现重复卡片！',
      impact: 'InnoDB B+Tree 节点不存子树行数，执行 `OFFSET 10000` 必须老老实实**扫过前 10,020 行再把前 10,000 行全部丢弃**！改用 `WHERE id > last_id ORDER BY id LIMIT 20`（Keyset 游标），无论翻到第几万页都恒定只扫 20 行！'
    },
    deliverable: {
      inherited: '已建成 12 张核心表（直接在 `spus` 表实测 12,000 款商品瀑布流翻页）',
      items: [
        { action: 'service', target: 'listShelfFeedCursor', detail: 'Go 服务：用 WHERE id > cursorID ORDER BY id LIMIT 20 取代 OFFSET 深分页' }
      ],
      serviceOutput: 'ShelfService.ListShelfFeedCursor(lastID, limit)：恒定扫 20 行，零重复不漏行',
      verificationGoal: '精准返回第 501 页 20 款商品 (10001..10020)，EXPLAIN ANALYZE 转为 Index range scan 且无 offset',
      mallTables: ['spus', 'skus', 'categories', 'category_mappings', 'shelves', 'shelf_items', 'spu_drafts', 'spu_details', 'orders', 'order_items', 'payment_webhooks', 'stock_reservations']
    },
    commands: [
      { cmd: 'SELECT id, title FROM spus WHERE id > ? ORDER BY id LIMIT 20', desc: 'Keyset 游标分页（Seek Method）：直接 B+Tree 二分定位，永不退化' },
      { cmd: 'SELECT id, spu_id FROM shelf_items WHERE (sort_weight, id) < (?, ?) ORDER BY sort_weight DESC, id DESC LIMIT 20', desc: '多列稳定游标分页：用唯一主键 id 打破同权重平局' },
      { cmd: 'SELECT s.* FROM spus s JOIN (SELECT id FROM spus ORDER BY id LIMIT 20 OFFSET 10000) t ON s.id = t.id', desc: '必须跳页时的折中：延迟关联（覆盖索引扫 ID 再回表 20 次）' }
    ],
    body: `### 承接第 24 节：为什么商品瀑布流越刷越慢？看穿 \`OFFSET 10000\` 的物理丢弃真相

商城已经有 12,000 款商品。C 端 App 货架是个无限往下滑的瀑布流——第 1 页 0.2ms 飞快，可一旦有人刷到第 501 页（\`LIMIT 20 OFFSET 10000\`），数据库耗时突然暴涨，而且如果期间运营刚好上新了商品，下一页还会出现重复卡片！

---

### 1. 为什么 \`OFFSET N\` 越往后越慢，而 Keyset 游标永远恒定 0.2ms？

先记住一个 InnoDB 底层事实：**B+Tree 非叶子目录节点只存主键值范围，根本没有记录“每棵子树下面一共有多少行”！** 所以你要数据库“跳过前 10,000 行”，它没有捷径，只能硬着头皮数过去：

| 分页方案 | SQL 写法 | InnoDB 物理做了什么？ | 并发上新会重行/漏行吗？ |
| --- | --- | --- | --- |
| **① 传统 \`OFFSET\`** | \`ORDER BY id LIMIT 20 OFFSET 10000\` | 从第 1 行老老实实数到第 **10,020** 行，然后**把前 10,000 行全部扔掉**！（复杂度 \`O(N + 20)\`） | ❌ 会！前面新插 1 行，本页全往下顺延 1 位，下一页第一张直接重卡 |
| **② 延迟关联（折中方案）** | \`JOIN (SELECT id FROM spus ORDER BY id LIMIT 20 OFFSET 10000) t\` | 在极薄索引里跳过前 10,000 个 \`id\`，只对最后 20 个 \`id\` 回表（依然要数过 10,000 项，只适合后台管理系统必须“跳到第 501 页”） | ❌ 依然会偏移 |
| **③ Keyset 游标分页 ✅** | \`WHERE id > 10000 ORDER BY id LIMIT 20\` | **B+Tree 3~4 次二分直接空降到 \`id=10001\`！** 顺叶子链表取 20 行立刻停止（\`O(log Total + 20)\`） | ✅ **绝不重复、绝不漏行！** |

---

### 2. 如果排序列不是唯一的（比如按 \`sort_weight DESC\`），怎么建游标才不漏商品？

假设第 3 节的货架 \`shelf_items\` 里，第 2、3、4 款商品的 \`sort_weight\` 碰巧都是 \`100\`，第 1 页结尾停在 \`(sort_weight=100, id=205)\`：
- **错误写法**：只用 \`WHERE sort_weight < 100\` 翻下一页 → 同样权重等于 \`100\` 但 \`id < 205\` 的商品**全被漏掉了！**
- **正确元组游标（Tuple Comparison）**（配合联合索引 \`(shelf_id, sort_weight, id)\`）：
  \`\`\`sql
  SELECT id, spu_id, sort_weight
  FROM shelf_items
  WHERE shelf_id = 1 AND (sort_weight, id) < (100, 205)
  ORDER BY sort_weight DESC, id DESC
  LIMIT 20;
  \`\`\`
  把唯一主键 \`id\` 拼进元组末尾打破平局，既有精准定位，又 100% 连续无漏无重！

> **下一步演进预告**：单页 20 款商品翻得飞快，但渲染这 50 张货架商品卡时接口竟然发了 **51 次 SQL**！**第 26 节（Day 86）** 我们用 \`SHOW SESSION STATUS LIKE 'Questions'\` 现场抓出 **N+1 雪崩** 并一招拍扁！`,
    pitfalls: [
      {
        wrong: 'C 端 App 无限下拉货架瀑布流（根本不跳页）却用了 `OFFSET` 页码分页。',
        right: '无限滚动瀑布流是 Keyset 游标的天选场景：恒定毫秒级，且绝不因后台新上架商品导致上下页卡片重复！'
      },
      {
        wrong: '按 `sort_weight` 游标分页时不把唯一主键 `id` 放进复合比较元组。',
        right: '同权重商品会被直接跳过漏展示！游标元组最后一位必须是唯一列（如主键 `id`）。'
      }
    ],
    comparison: [
      { name: '传统 OFFSET 分页', strength: '支持任意跳页', cost: '复杂度 O(OFFSET)，深分页扫描丢弃爆炸且并发上新会重行' },
      { name: '延迟关联（Deferred Join）', strength: '保留跳页能力，回表降到 LIMIT', cost: '覆盖索引仍需跳过 OFFSET 项，超深页依旧线性变慢' },
      { name: 'Keyset 游标分页（Seek）', strength: '恒定 O(log N + LIMIT)，零重复不漏行，千万级同样毫秒级', cost: '不支持直接跳到“第 378 页”' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · LIMIT Query Optimization', note: '官方 LIMIT/OFFSET 优化原理与扫描代价说明', url: 'https://dev.mysql.com/doc/refman/8.4/en/limit-optimization.html' }
    ],
    baseSchema: BASE_SCHEMA_AFTER_L21,
    imports: ['strings'],
    example: `\t_, err := db.ExecContext(ctx, "CREATE TABLE page_audit (id INT PRIMARY KEY, plan TEXT NOT NULL, first_id BIGINT NOT NULL, last_id BIGINT NOT NULL, cnt INT NOT NULL) ENGINE=InnoDB")
\tif err != nil { return err }

\t// 往商城 spus 热表批量灌入 12,000 款在架商品
\ttx, _ := db.BeginTx(ctx, nil)
\tconst total = 12000
\tfor s := 0; s < total; s += 250 {
\t\tph := strings.TrimSuffix(strings.Repeat("(101,?,?),", 250), ",")
\t\targs := make([]any, 0, 500)
\t\tfor i := s + 1; i <= s+250; i++ {
\t\t\targs = append(args, fmt.Sprintf("小欢甄选好物-%d", i), i%1000)
\t\t}
\t\tif _, err := tx.ExecContext(ctx, "INSERT INTO spus(backend_cat_id, title, sales_count) VALUES "+ph, args...); err != nil { _ = tx.Rollback(); return err }
\t}
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE spus")

\tvar planOffset, planCursor string
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE SELECT id, title FROM spus ORDER BY id LIMIT 20 OFFSET 10000").Scan(&planOffset)
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE SELECT id, title FROM spus WHERE id > 10000 ORDER BY id LIMIT 20").Scan(&planCursor)
\tfmt.Println("OFFSET 10000 执行计划:\\n", planOffset)
\tfmt.Println("Keyset 游标执行计划:\\n", planCursor)

\trows, _ := db.QueryContext(ctx, "SELECT id FROM spus WHERE id > 10000 ORDER BY id LIMIT 20")
\tvar firstID, lastID int64
\tcnt := 0
\tfor rows.Next() {
\t\tvar id int64
\t\t_ = rows.Scan(&id)
\t\tif cnt == 0 { firstID = id }
\t\tlastID = id
\t\tcnt++
\t}
\t_ = rows.Close()
\t_, err = db.ExecContext(ctx, "INSERT INTO page_audit VALUES (1, ?, ?, ?, ?)", planCursor, firstID, lastID, cnt)
\treturn err`,
    challenge: `\t// 故障复现：查询商城 spus 瀑布流第 501 页（ID 10001..10020）使用了 OFFSET 10000，EXPLAIN ANALYZE 显示扫完并丢弃了前 10000 行！
\t// 请把下方 pageSQL 改为 Keyset 游标分页（WHERE id > 10000 ORDER BY id LIMIT 20），使实际扫描行数骤降并返回相同的 20 款商品。
\t_, err := db.ExecContext(ctx, "CREATE TABLE page_audit (id INT PRIMARY KEY, plan TEXT NOT NULL, first_id BIGINT NOT NULL, last_id BIGINT NOT NULL, cnt INT NOT NULL) ENGINE=InnoDB")
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tconst total = 12000
\tfor s := 0; s < total; s += 250 {
\t\tph := strings.TrimSuffix(strings.Repeat("(101,?,?),", 250), ",")
\t\targs := make([]any, 0, 500)
\t\tfor i := s + 1; i <= s+250; i++ {
\t\t\targs = append(args, fmt.Sprintf("小欢甄选好物-%d", i), i%1000)
\t\t}
\t\tif _, err := tx.ExecContext(ctx, "INSERT INTO spus(backend_cat_id, title, sales_count) VALUES "+ph, args...); err != nil { _ = tx.Rollback(); return err }
\t}
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE spus")

\t// Bug: 深分页 OFFSET 10000 必须扫过前 10020 行！
\tpageSQL := "SELECT id, title FROM spus ORDER BY id LIMIT 20 OFFSET 10000"
\tvar plan string
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE "+pageSQL).Scan(&plan)
\tfmt.Println("当前分页执行计划:\\n", plan)

\trows, err := db.QueryContext(ctx, pageSQL)
\tif err != nil { return err }
\tvar firstID, lastID int64
\tcnt := 0
\tfor rows.Next() {
\t\tvar id int64
\t\tvar title string
\t\t_ = rows.Scan(&id, &title)
\t\tif cnt == 0 { firstID = id }
\t\tlastID = id
\t\tcnt++
\t}
\t_ = rows.Close()
\t_, err = db.ExecContext(ctx, "INSERT INTO page_audit VALUES (1, ?, ?, ?, ?)", plan, firstID, lastID, cnt)
\treturn err`,
    solution: `\t_, err := db.ExecContext(ctx, "CREATE TABLE page_audit (id INT PRIMARY KEY, plan TEXT NOT NULL, first_id BIGINT NOT NULL, last_id BIGINT NOT NULL, cnt INT NOT NULL) ENGINE=InnoDB")
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tconst total = 12000
\tfor s := 0; s < total; s += 250 {
\t\tph := strings.TrimSuffix(strings.Repeat("(101,?,?),", 250), ",")
\t\targs := make([]any, 0, 500)
\t\tfor i := s + 1; i <= s+250; i++ {
\t\t\targs = append(args, fmt.Sprintf("小欢甄选好物-%d", i), i%1000)
\t\t}
\t\tif _, err := tx.ExecContext(ctx, "INSERT INTO spus(backend_cat_id, title, sales_count) VALUES "+ph, args...); err != nil { _ = tx.Rollback(); return err }
\t}
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE spus")

\tpageSQL := "SELECT id, title FROM spus WHERE id > 10000 ORDER BY id LIMIT 20"
\tvar plan string
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE "+pageSQL).Scan(&plan)
\tfmt.Println("Keyset 优化后执行计划:\\n", plan)

\trows, err := db.QueryContext(ctx, pageSQL)
\tif err != nil { return err }
\tvar firstID, lastID int64
\tcnt := 0
\tfor rows.Next() {
\t\tvar id int64
\t\tvar title string
\t\t_ = rows.Scan(&id, &title)
\t\tif cnt == 0 { firstID = id }
\t\tlastID = id
\t\tcnt++
\t}
\t_ = rows.Close()
\t_, err = db.ExecContext(ctx, "INSERT INTO page_audit VALUES (1, ?, ?, ?, ?)", plan, firstID, lastID, cnt)
\treturn err`,
    verify: `var plan string
var firstID, lastID int64
var cnt int
err := db.QueryRowContext(ctx, "SELECT plan, first_id, last_id, cnt FROM page_audit WHERE id = 1").Scan(&plan, &firstID, &lastID, &cnt)
expect("返回第 501 页完整 20 款商品 (10001..10020)", err == nil && cnt == 20 && firstID == 10001 && lastID == 10020, fmt.Sprintf("cnt=%d range=[%d..%d]", cnt, firstID, lastID))
expect("使用索引范围查找（消除 OFFSET 10000 丢弃扫描）", strings.Contains(plan, "Index range scan") && !strings.Contains(plan, "offset 10000"), plan)`,
    task: '把 `pageSQL` 改写为 Keyset 游标分页（`WHERE id > 10000 ORDER BY id LIMIT 20`），使 `EXPLAIN ANALYZE` 转为 `Index range scan`（零 `offset` 丢弃）并精确返回 `id = 10001..10020` 共 20 款商品。',
    hints: [
      '把 `SELECT id, title FROM spus ORDER BY id LIMIT 20 OFFSET 10000` 改为 `SELECT id, title FROM spus WHERE id > 10000 ORDER BY id LIMIT 20`。',
      '对比 `Index scan` 扫描 10020 行 vs `Index range scan` 只扫描 20 行的耗时差距！'
    ],
    question: '当货架瀑布流按 `sort_weight DESC` 倒序做 Keyset 游标分页，且多个商品权重相同时，最严谨的 SQL 条件写法是？',
    options: [
      '`WHERE sort_weight < last_weight ORDER BY sort_weight DESC LIMIT 20`',
      '`WHERE (sort_weight, id) < (last_weight, last_id) ORDER BY sort_weight DESC, id DESC LIMIT 20`（配合 `(sort_weight, id)` 索引）',
      '`WHERE sort_weight <= last_weight LIMIT 20 OFFSET 20`',
      '用 `GROUP BY sort_weight` 合并同权重商品'
    ],
    answer: 1,
    explanation: '单列 `<` 会漏掉同权重的商品，单列 `<=` 又会重复返回已展示的商品；把唯一主键 `id` 作为元组第二位即可严格全序无漏无重！',
    source: 'MySQL 8.4 Reference Manual - LIMIT Optimization'
  },
  {
    id: 'db-n-plus-one',
    module: '06 · 生产抗压、CQRS 读宽表与服务器调优',
    tag: 'N+1 排查 · 聚合改写',
    shortTitle: 'Day 86：货架 50 张商品卡 N+1 排查与批量聚合',
    title: '50 张货架卡片发了 51 次 SQL？spus + skus N+1 排查与聚合改写',
    minutes: 18,
    kind: '真实实验',
    goal: '基于商城 `spus` 和 `skus` 表，用 `SHOW SESSION STATUS LIKE \'Questions\'` 抓出渲染 50 张货架商品卡时的 51 次 N+1 查询雪崩，重构为单条 `LEFT JOIN + GROUP BY`（≤ 3 次 SQL）且准确统计 0 SKU 预售品为 0！',
    scenario: {
      title: '【小欢甄选 Day 86】货架列表接口只返回 50 款商品卡片，却向数据库疯狂发了 51 次 SQL！',
      problem: '列表接口先查 50 个 `spus`，然后在 Go `for _, sid := range sids` 循环里逐个查 `SELECT COUNT(*), SUM(stock) FROM skus WHERE spu_id = ?`。跨机房单次 RTT 1.5ms，51 次往返瞬间把接口延迟打到 100ms+，大促流量直接把数据库 QPS 放大 51 倍！',
      impact: 'N+1 是循环查库最隐蔽的性能杀手：改用单条 `LEFT JOIN + GROUP BY`（注意写 `COUNT(k.id)` 而非 `COUNT(*)`！）或两步批量 `IN` 装配，把 51 次 SQL 压缩到 1~2 次！'
    },
    deliverable: {
      inherited: '已建成 12 张核心表（直接联查 `spus` 与 `skus` 50 款商品统计）',
      items: [
        { action: 'service', target: 'batchLoadShelfCardStats', detail: 'Go 服务：用 LEFT JOIN + COUNT(k.id) 消除 51 次 N+1 循环查库' }
      ],
      serviceOutput: 'ShelfService.BatchLoadShelfCardStats()：≤ 3 次 SQL 汇总 50 款商品，预售品准确算 0',
      verificationGoal: 'Questions 执行次数 ≤ 3 次，0 SKU 预售品 spu_id=5 算出 0 个，spu_id=1 算出 4 SKU 共 44 件',
      mallTables: ['spus', 'skus', 'categories', 'category_mappings', 'shelves', 'shelf_items', 'spu_drafts', 'spu_details', 'orders', 'order_items', 'payment_webhooks', 'stock_reservations']
    },
    commands: [
      { cmd: "SHOW SESSION STATUS LIKE 'Questions'", desc: '精准统计当前连接实际执行的 SQL 次数，一秒抓出 N+1' },
      { cmd: 'SELECT s.id, COUNT(k.id), COALESCE(SUM(k.stock), 0) FROM spus s LEFT JOIN skus k ON k.spu_id = s.id GROUP BY s.id', desc: '单条 SQL 完成全部 50 款 SPU 的 SKU 数与总库存汇总' },
      { cmd: 'SELECT spu_id, COUNT(*), SUM(stock) FROM skus WHERE spu_id IN (?,?,...) GROUP BY spu_id', desc: '两步批量 IN 装配法：高并发多子表关联防笛卡尔膨胀首选' }
    ],
    body: `### 承接第 4 节与第 25 节：合并消灭 N+1，同时别忘了 \`COUNT(k.id)\`！

什么叫 **N+1 查询灾难**？货架列表要渲染 **50 款商品卡片**，每张卡片想显示“底下有几个 SKU、总库存多少”。很多 Go 新手（或直接用 ORM 懒加载时）容易写成：
\`\`\`go
spus := query50SPUs()                  // 第 1 次 SQL：查出 50 个 SPU ID
for _, spu := range spus {             // 循环 50 次（N 次 SQL）！
    cnt, sum := querySKUStats(spu.ID)  // 每次单独去 MySQL 往返一趟！
}
\`\`\`
一次界面请求居然向数据库发了 **1 + 50 = 51 次 SQL**！哪怕每条 SQL 在 MySQL 内部只跑 0.2ms，跨机器网络往返 51 趟也要空等 **80~100ms**，流量一高直接把数据库 QPS 放大 51 倍！

---

### 1. 怎么抓出来？用 \`SHOW SESSION STATUS LIKE 'Questions'\` 实锤审计

不要靠肉眼猜代码发了几次 SQL：在跑完业务逻辑前后各查一次当前会话的 **\`Questions\`** 计数器（MySQL 每收到 1 条执行语句计数 +1），差值就是实际发到数据库的 SQL 总次数！

---

### 2. 消灭 N+1 的两大标准重写方案（按子表数量选）

1. **方案①：单条 \`LEFT JOIN + GROUP BY\`（适合只汇总 1 张子表，压成 1 次 SQL！）**
   \`\`\`sql
   SELECT s.id, COUNT(k.id) AS sku_cnt, COALESCE(SUM(k.stock), 0) AS total_stock
   FROM spus s
   LEFT JOIN skus k ON k.spu_id = s.id
   GROUP BY s.id;
   \`\`\`
   - **重申第 4 节坑点**：对还没有录规格的预售品（比如本节 \`spu_id = 5\`），\`LEFT JOIN\` 后右表列全为 \`NULL\`，依然占 1 行！**必须写 \`COUNT(k.id)\`（不算 NULL，准确算出 \`0\`），绝不能写 \`COUNT(*)\`（会误算成 \`1\`）！**

2. **方案②：两步批量 \`IN (...)\` + Go \`map\` 内存装配（适合同时挂多张子表！）**
   - 假如同一页既要汇总 \`skus\` 库存、又要统计 \`spu_reviews\` 评论数：**千万别同时 \`LEFT JOIN skus LEFT JOIN spu_reviews\`**！两个 1:N 子表连在一起会产生 **笛卡尔乘积翻倍**（4 个 SKU × 10 条评论 = 40 行，把库存直接乘大 10 倍！）。
   - 正确姿势是拆成 **3 条极简批量查询**（第 1 条查 50 个 \`spu_id\`，第 2 条 \`WHERE spu_id IN (...)\` 查 SKU 汇总，第 3 条 \`WHERE spu_id IN (...)\` 查评论汇总），再在 Go 内存里用 \`map[int64]Stats\` O(N) 拼好——恒定 2~3 次 SQL，永远不出笛卡尔账务 Bug！

> **下一步演进预告**：SQL 次数和慢查询都优化到极致了，为什么压测到一半全站依然报错 \`context deadline exceeded\`、MySQL CPU 却只有 **2%**？**第 27 节（Day 88）** 我们抓出 Go 连接池 \`rows.Close()\` 泄漏并算清自有 Linux 服务器连接上限账本！`,
    pitfalls: [
      {
        wrong: '在 `LEFT JOIN skus k` 后写 `COUNT(*)` 统计每个 SPU 的规格数。',
        right: '没有 SKU 的预售商品经 `LEFT JOIN` 仍占一行，`COUNT(*)` 会错算成 1 而不是 0！必须写 `COUNT(k.id)`！'
      },
      {
        wrong: '同时 `LEFT JOIN skus` 和 `LEFT JOIN spu_reviews` 后直接 `SUM(skus.stock)`。',
        right: '两张 1:N 子表直接连会产生笛卡尔乘积，导致总库存被重复乘以评论条数！多子表应拆成多次批量 `IN` 查询各自聚合再装配。'
      }
    ],
    comparison: [
      { name: '循环 N+1 查询', strength: '写法简单', cost: 'QPS 与 RTT 放大 N+1 倍，极易拖垮连接池' },
      { name: '单条 LEFT JOIN + GROUP BY', strength: '1 次 RTT 完成', cost: '同时连多张 1:N 子表时会产生行膨胀' },
      { name: '两步批量 IN + Map 装配', strength: '恒定 2 次 SQL、免疫多子表笛卡尔膨胀', cost: '需控制单批 IN 数量（建议 ≤ 500）' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · SHOW STATUS (Questions)', note: '会话级 SQL 执行计数统计文档', url: 'https://dev.mysql.com/doc/refman/8.4/en/server-status-variables.html#statvar_Questions' }
    ],
    baseSchema: BASE_SCHEMA_AFTER_L21,
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE spu_card_stats (spu_id BIGINT UNSIGNED PRIMARY KEY, sku_cnt INT NOT NULL, total_stock INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE query_meter (id INT PRIMARY KEY, sql_count INT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tfor s := 1; s <= 50; s++ {
\t\t_, _ = tx.ExecContext(ctx, "INSERT INTO spus(id, backend_cat_id, title) VALUES (?, 102, ?)", s, fmt.Sprintf("spu-%d", s))
\t\tif s%5 != 0 { // 故意留 10 款 0 SKU 预售品验证 COUNT(k.id)
\t\t\tfor k := 0; k < 4; k++ {
\t\t\t\t_, _ = tx.ExecContext(ctx, "INSERT INTO skus(spu_id, backend_cat_id, sku_code, price_cents, stock) VALUES (?, 102, ?, 19900, ?)", s, fmt.Sprintf("SKU-%d-%d", s, k), 10+s)
\t\t\t}
\t\t}
\t}
\tif err := tx.Commit(); err != nil { return err }

\tconn, err := db.Conn(ctx)
\tif err != nil { return err }
\tdefer conn.Close()

\treadQuestions := func() int {
\t\tvar name string
\t\tvar n int
\t\t_ = conn.QueryRowContext(ctx, "SHOW SESSION STATUS LIKE 'Questions'").Scan(&name, &n)
\t\treturn n
\t}

\tbefore := readQuestions()
\trows, err := conn.QueryContext(ctx, \`
\t\tSELECT s.id, COUNT(k.id), COALESCE(SUM(k.stock), 0)
\t\tFROM spus s
\t\tLEFT JOIN skus k ON k.spu_id = s.id
\t\tGROUP BY s.id
\t\tORDER BY s.id
\t\`)
\tif err != nil { return err }
\ttype stat struct{ sid, cnt, sum int }
\tvar list []stat
\tfor rows.Next() {
\t\tvar st stat
\t\t_ = rows.Scan(&st.sid, &st.cnt, &st.sum)
\t\tlist = append(list, st)
\t}
\t_ = rows.Close()
\tused := readQuestions() - before - 1

\tfor _, st := range list {
\t\t_, _ = db.ExecContext(ctx, "INSERT INTO spu_card_stats VALUES (?, ?, ?)", st.sid, st.cnt, st.sum)
\t}
\t_, err = db.ExecContext(ctx, "INSERT INTO query_meter VALUES (1, ?)", used)
\tfmt.Printf("汇总 50 张货架 SPU 卡片仅用 %d 次 SQL！\\n", used)
\treturn err`,
    challenge: `\t// 故障复现：渲染 50 张货架商品卡的 SKU 数和总库存使用了 N+1 循环（1 次查 spus + 50 次循环查 skus = 51 次 SQL）！
\t// 请用单条 LEFT JOIN + GROUP BY（注意 0 SKU 预售品如 spu_id=5 必须算出 0 个 SKU、0 库存！）或 2 步批量 IN 将查询压到 <= 3 次。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE spu_card_stats (spu_id BIGINT UNSIGNED PRIMARY KEY, sku_cnt INT NOT NULL, total_stock INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE query_meter (id INT PRIMARY KEY, sql_count INT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tfor s := 1; s <= 50; s++ {
\t\t_, _ = tx.ExecContext(ctx, "INSERT INTO spus(id, backend_cat_id, title) VALUES (?, 102, ?)", s, fmt.Sprintf("spu-%d", s))
\t\tif s%5 != 0 {
\t\t\tfor k := 0; k < 4; k++ {
\t\t\t\t_, _ = tx.ExecContext(ctx, "INSERT INTO skus(spu_id, backend_cat_id, sku_code, price_cents, stock) VALUES (?, 102, ?, 19900, ?)", s, fmt.Sprintf("SKU-%d-%d", s, k), 10+s)
\t\t\t}
\t\t}
\t}
\tif err := tx.Commit(); err != nil { return err }

\tconn, err := db.Conn(ctx)
\tif err != nil { return err }
\tdefer conn.Close()

\treadQuestions := func() int {
\t\tvar name string
\t\tvar n int
\t\t_ = conn.QueryRowContext(ctx, "SHOW SESSION STATUS LIKE 'Questions'").Scan(&name, &n)
\t\treturn n
\t}

\tbefore := readQuestions()
\t// Bug: N+1 循环查库（1 + 50 = 51 次 SQL！）
\trows, err := conn.QueryContext(ctx, "SELECT id FROM spus ORDER BY id")
\tif err != nil { return err }
\tvar sids []int
\tfor rows.Next() {
\t\tvar id int
\t\t_ = rows.Scan(&id)
\t\tsids = append(sids, id)
\t}
\t_ = rows.Close()

\ttype stat struct{ sid, cnt, sum int }
\tvar list []stat
\tfor _, sid := range sids {
\t\tvar c, sum int
\t\t_ = conn.QueryRowContext(ctx, "SELECT COUNT(*), COALESCE(SUM(stock), 0) FROM skus WHERE spu_id = ?", sid).Scan(&c, &sum)
\t\tlist = append(list, stat{sid, c, sum})
\t}
\tused := readQuestions() - before - 1

\tfor _, st := range list {
\t\t_, _ = db.ExecContext(ctx, "INSERT INTO spu_card_stats VALUES (?, ?, ?)", st.sid, st.cnt, st.sum)
\t}
\t_, err = db.ExecContext(ctx, "INSERT INTO query_meter VALUES (1, ?)", used)
\tfmt.Printf("当前汇总 50 张货架卡片执行了 %d 次 SQL！\\n", used)
\treturn err`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE spu_card_stats (spu_id BIGINT UNSIGNED PRIMARY KEY, sku_cnt INT NOT NULL, total_stock INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE query_meter (id INT PRIMARY KEY, sql_count INT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tfor s := 1; s <= 50; s++ {
\t\t_, _ = tx.ExecContext(ctx, "INSERT INTO spus(id, backend_cat_id, title) VALUES (?, 102, ?)", s, fmt.Sprintf("spu-%d", s))
\t\tif s%5 != 0 {
\t\t\tfor k := 0; k < 4; k++ {
\t\t\t\t_, _ = tx.ExecContext(ctx, "INSERT INTO skus(spu_id, backend_cat_id, sku_code, price_cents, stock) VALUES (?, 102, ?, 19900, ?)", s, fmt.Sprintf("SKU-%d-%d", s, k), 10+s)
\t\t\t}
\t\t}
\t}
\tif err := tx.Commit(); err != nil { return err }

\tconn, err := db.Conn(ctx)
\tif err != nil { return err }
\tdefer conn.Close()

\treadQuestions := func() int {
\t\tvar name string
\t\tvar n int
\t\t_ = conn.QueryRowContext(ctx, "SHOW SESSION STATUS LIKE 'Questions'").Scan(&name, &n)
\t\treturn n
\t}

\tbefore := readQuestions()
\trows, err := conn.QueryContext(ctx, \`
\t\tSELECT s.id, COUNT(k.id), COALESCE(SUM(k.stock), 0)
\t\tFROM spus s
\t\tLEFT JOIN skus k ON k.spu_id = s.id
\t\tGROUP BY s.id
\t\tORDER BY s.id
\t\`)
\tif err != nil { return err }
\ttype stat struct{ sid, cnt, sum int }
\tvar list []stat
\tfor rows.Next() {
\t\tvar st stat
\t\t_ = rows.Scan(&st.sid, &st.cnt, &st.sum)
\t\tlist = append(list, st)
\t}
\t_ = rows.Close()
\tused := readQuestions() - before - 1

\tfor _, st := range list {
\t\t_, _ = db.ExecContext(ctx, "INSERT INTO spu_card_stats VALUES (?, ?, ?)", st.sid, st.cnt, st.sum)
\t}
\t_, err = db.ExecContext(ctx, "INSERT INTO query_meter VALUES (1, ?)", used)
\tfmt.Printf("优化后汇总 50 张货架卡片仅执行 %d 次 SQL！\\n", used)
\treturn err`,
    verify: `var sqlCount, statRows, zeroSpuCnt, normalSpuCnt, normalSpuStock int
_ = db.QueryRowContext(ctx, "SELECT sql_count FROM query_meter WHERE id = 1").Scan(&sqlCount)
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM spu_card_stats").Scan(&statRows)
_ = db.QueryRowContext(ctx, "SELECT sku_cnt FROM spu_card_stats WHERE spu_id = 5").Scan(&zeroSpuCnt)
_ = db.QueryRowContext(ctx, "SELECT sku_cnt, total_stock FROM spu_card_stats WHERE spu_id = 1").Scan(&normalSpuCnt, &normalSpuStock)
expect("汇总 SQL 执行次数 <= 3 次（彻底消除 51 次 N+1）", sqlCount > 0 && sqlCount <= 3, fmt.Sprintf("sql_count=%d", sqlCount))
expect("50 款货架 SPU 统计结果全部完整", statRows == 50, fmt.Sprintf("stat_rows=%d", statRows))
expect("0 SKU 预售品（spu_id=5）准确统计为 0 个（非 COUNT(*) 误算为 1）", zeroSpuCnt == 0, fmt.Sprintf("spu5_cnt=%d", zeroSpuCnt))
expect("正常 SPU（spu_id=1）准确统计为 4 个 SKU 共 44 件库存", normalSpuCnt == 4 && normalSpuStock == 44, fmt.Sprintf("spu1_cnt=%d stock=%d", normalSpuCnt, normalSpuStock))`,
    task: '消除 51 次 N+1 循环查询，改用单条 `LEFT JOIN skus k ON k.spu_id = s.id ... GROUP BY s.id` 在 ≤ 3 次 SQL 内完成 50 款 SPU 统计，并确保无 SKU 预售品（`spu_id=5`）算出 0 个。',
    hints: [
      '使用 `SELECT s.id, COUNT(k.id), COALESCE(SUM(k.stock), 0) FROM spus s LEFT JOIN skus k ON k.spu_id = s.id GROUP BY s.id ORDER BY s.id`。',
      '必须写 `COUNT(k.id)` 而非 `COUNT(*)`，否则 `spu_id=5` 会被误算成 1 个 SKU！'
    ],
    question: '在 Go 后端使用 `LEFT JOIN` 同时统计一个 SPU 的「SKU 总库存」和「买家评论总条数」两张 1:N 子表时，如果直接写进同一条 `LEFT JOIN ... LEFT JOIN ...` 会出什么问题？',
    options: [
      'MySQL 不允许两条 LEFT JOIN',
      '两张 1:N 子表相乘产生笛卡尔积膨胀，导致 `SUM(skus.stock)` 被重复乘以该 SPU 的评论条数！',
      '只会返回较小的那张表的数据',
      '会自动去重，结果完全准确'
    ],
    answer: 1,
    explanation: '若某商品有 3 个 SKU 和 50 条评论，直接连两张子表会产出 3×50=150 行，`SUM(skus.stock)` 会凭空放大 50 倍！必须分别聚合（子查询或两次批量 IN）再装配。',
    source: 'MySQL 8.4 Reference Manual - JOIN & GROUP BY'
  },
  {
    id: 'db-conn-pool',
    module: '06 · 生产抗压、CQRS 读宽表与服务器调优',
    tag: '连接池 · 服务器底层调优',
    shortTitle: 'Day 88：Go 连接池泄漏与自有服务器连接核算',
    title: 'DB CPU 仅 2% 却全站超时？Go 连接池与自有 Linux 服务器 OS 调优',
    minutes: 22,
    kind: '真实实验',
    goal: '在 `shelves` 货架配置读取中复现漏写 `defer rows.Close()` 造成的连接池枯竭雪崩（MySQL CPU 2% 却全站超时），掌握 Go `database/sql` 四参数黄金配比与自有 Linux 服务器 `max_connections` / `ulimit -n` / `TIME_WAIT` 底层核算！',
    scenario: {
      title: '【小欢甄选 Day 88】大促上线半小时全站报 `context deadline exceeded`，但自有服务器 MySQL CPU 只有 2%！',
      problem: '查询公开货架配置的 `queryFirstShelf` 只读第 1 行就早退 return，忘了写 `defer rows.Close()`——全部 4 条连接被永久占死，剩下 26 个并发请求全部干等超时！',
      impact: '只有把 `*sql.Rows` 读完 EOF 或显式 `rows.Close()`，连接才会归还池中；同时若不配置 `MaxOpenConns`/`MaxIdleConns`/`ConnMaxLifetime`，自有服务器上要么把 `max_connections` 和 `ulimit -n` 打爆触发 OOM，要么引发 `TIME_WAIT` 风暴！'
    },
    deliverable: {
      inherited: '已建成 12 张核心表（直接在 `shelves` 上演练高并发连接池治理）',
      items: [
        { action: 'service', target: 'NewMallDB & queryFirstShelf', detail: 'Go 服务：配齐连接池 4 参数并严格 defer rows.Close() 消除泄漏' }
      ],
      serviceOutput: 'NewMallDB() + ShelfService.GetFirstActiveShelf()：30 并发 0 超时且结束后 InUse==0',
      verificationGoal: 'MaxOpenConns=4 下 30 次并发全部成功、0 超时失败、结束后 InUse==0',
      mallTables: ['spus', 'skus', 'categories', 'category_mappings', 'shelves', 'shelf_items', 'spu_drafts', 'spu_details', 'orders', 'order_items', 'payment_webhooks', 'stock_reservations']
    },
    commands: [
      { cmd: 'db.SetMaxOpenConns(20); db.SetMaxIdleConns(20)', desc: '单 Go 实例连接池上限与常驻热连接数' },
      { cmd: 'db.SetConnMaxLifetime(3 * time.Minute)', desc: '严格小于 MySQL wait_timeout 与负载均衡超时，杜绝半开死连接' },
      { cmd: "SHOW VARIABLES LIKE 'max_connections'; SHOW STATUS LIKE 'Threads_connected'", desc: '自有服务器实时核对最大连接上限与活跃连接水位' },
      { cmd: 'ulimit -n  # Linux 检查最大文件描述符 (推荐 LimitNOFILE=65535)', desc: '每条 TCP 连接与打开的 .ibd 文件均消耗 FD' }
    ],
    body: `### 承接第 26 节：为什么 MySQL CPU 才 2%，Go 服务却全站 \`context deadline exceeded\` 超时？

先看今天最经典的连接池故障现场：**你的 MySQL 根本没崩溃，只是有限的连接池“只借不还”被借空了！**

\`\`\`text
MaxOpenConns = 4（池子一共允许 4 条连接）
  ├── 第 1~4 个请求调 db.QueryContext(...) 拿走了全部 4 条连接；
  ├── 代码只读了 rows.Next() 第一行就早退 return，忘了写 defer rows.Close()！
  ├── 只要 *sql.Rows 没读完 EOF 也没调 Close()，这 4 条连接就被永久锁死在 InUse 状态！
  └── 第 5~30 个请求全堵在池子门口干等直到超时 → DB 闲得发慌（CPU 2%），应用全站挂掉！
\`\`\`

*(注意另一个常见错法：在 \`for\` 循环里写 \`defer rows.Close()\`——\`defer\` 是函数返回时才执行的，循环跑 50 轮一样卡死整个池子！循环内查询必须拆成独立函数，或本轮末尾显式调 \`rows.Close()\`。)*

---

### 1. Go \`database/sql\` 四个核心参数的黄金配比

\`sql.Open()\` 默认参数极不适合生产环境，必须显式配置以下 4 项：

| 参数方法 | 危险的默认值 | 生产推荐设置 | 为什么？ |
| --- | --- | --- | --- |
| \`SetMaxOpenConns\` | **\`0\`（无上限！）** | **16~64**（总连接 < \`max_connections × 0.8\`） | 限制并发压向 DB 的连接总闸；不设上限时慢 SQL 一来瞬间把 MySQL 打到 OOM |
| \`SetMaxIdleConns\` | **\`2\`（太小！）** | **等于 \`MaxOpenConns\`（或 50%~100%）** | 若不调大，流量稍微抖动就会不停销毁/重建 TCP 连接，制造海量 \`TIME_WAIT\` |
| \`SetConnMaxLifetime\` | **\`0\`（永不过期）** | **3~5 分钟**（严格 < MySQL \`wait_timeout\`） | 主动换掉可能已被防火墙/LB 静默掐断的半开连接，防突然报错 \`EOF / invalid connection\` |
| \`SetConnMaxIdleTime\` | **\`0\`（永不释放）** | **1~3 分钟** | 低峰期平稳缩掉长期不用的空闲连接 |

---

### 2. 自有 Linux 服务器部署必算的连接与文件描述符账本

1. **\`max_connections\` 别瞎设 \`5000\`**：MySQL 每条连接都会独立吃内存（线程栈、\`sort_buffer_size\`、\`join_buffer_size\` 等），8GB/16GB 服务器设 \`500 ~ 1000\` 绰绰有余，设太大容易引来 Linux OOM Killer 直接把 \`mysqld\` 杀掉；
2. **\`LimitNOFILE = 65535\`**：Linux 中每条 TCP 连接和每个打开的 \`.ibd\` 表文件都要占一个文件描述符（\`ulimit -n\` 太小会在大促并发下直接报错 \`Too many open files\`）；
3. **日常线上排查先看 \`db.Stats()\`**：监控指标里一旦出现 \`InUse == MaxOpenConns\` 且 \`WaitCount\` 持续飙高，别急着加连接池大小——先查有没有慢 SQL 拖着连接不放，或业务代码漏关了 \`rows.Close()\`！

> **下一步演进预告**：高并发连接池稳如磐石！现在解决最后一个 C 端读性能终极挑战：双 11 零点 C 端读流量是 B 端改品的 **1,000 倍**，每次刷货架实时 \`JOIN\` 多张范式表依然吃不消！**第 28 节（Day 92）** 我们建立 **CQRS 单表读宽表 \`shelf_cards_read\` + 事务发件箱 \`outbox_events\`**，并演练 **Expand-Contract \`ALGORITHM=INSTANT\` 零停机加列**！`,
    pitfalls: [
      {
        wrong: '只调大 `SetMaxOpenConns(100)` 却忘记调 `SetMaxIdleConns`，让它保持默认 `2`。',
        right: '每次流量波谷 98 条连接即被拆毁，下一波脉冲瞬间触发近百次 TCP 握手与 `TIME_WAIT` 堆积！'
      },
      {
        wrong: '在 `for` 循环体内写 `defer rows.Close()`。',
        right: '`defer` 到函数结束才执行！循环里写 `defer` 会攥死全部连接直到函数退出。应提成子函数或循环末尾显式 `rows.Close()`。'
      }
    ],
    comparison: [
      { name: '不设上限（默认 MaxOpen=0）', strength: '看似不排队', cost: '慢 SQL 瞬间把自有服务器 max_connections 和内存打爆触发 OOM' },
      { name: '有界连接池 + defer rows.Close()', strength: '可控排队、复用长连接、保护数据库稳态吞吐', cost: '需配合 WaitCount 监控和 context 超时' }
    ],
    references: [
      { title: 'Go Standard Library · database/sql.DB.SetMaxOpenConns', note: 'Go 官方连接池四参数与 DBStats 文档', url: 'https://pkg.go.dev/database/sql#DB.SetMaxOpenConns' }
    ],
    baseSchema: BASE_SCHEMA_AFTER_L21,
    imports: ['sync', 'sync/atomic', 'time'],
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tINSERT INTO shelves(shelf_code, name, visible) VALUES ('double11_main', '双11主会场', 1), ('home_featured', '首页精选', 1);
\t\tCREATE TABLE pool_audit (id INT PRIMARY KEY, ok_cnt INT NOT NULL, fail_cnt INT NOT NULL, leaked_in_use INT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\tdb.SetMaxOpenConns(4)
\tdb.SetMaxIdleConns(4)
\tdb.SetConnMaxLifetime(3 * time.Minute)
\tdb.SetConnMaxIdleTime(time.Minute)

\tqueryFirstShelf := func(qctx context.Context) (string, error) {
\t\trows, err := db.QueryContext(qctx, "SELECT name FROM shelves WHERE visible = 1 ORDER BY id")
\t\tif err != nil { return "", err }
\t\tdefer rows.Close()
\t\tif rows.Next() {
\t\t\tvar name string
\t\t\tif err := rows.Scan(&name); err != nil { return "", err }
\t\t\treturn name, nil
\t\t}
\t\treturn "", sql.ErrNoRows
\t}

\tvar okCnt, failCnt int64
\tvar wg sync.WaitGroup
\tfor i := 0; i < 30; i++ {
\t\twg.Add(1)
\t\tgo func() {
\t\t\tdefer wg.Done()
\t\t\tqctx, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
\t\t\tdefer cancel()
\t\t\tif _, err := queryFirstShelf(qctx); err != nil { atomic.AddInt64(&failCnt, 1) } else { atomic.AddInt64(&okCnt, 1) }
\t\t}()
\t}
\twg.Wait()
\tstats := db.Stats()
\t_, err = db.ExecContext(ctx, "INSERT INTO pool_audit VALUES (1, ?, ?, ?)", okCnt, failCnt, stats.InUse)
\tfmt.Printf("30 并发读取货架 -> 成功=%d, 失败=%d, 结束后 InUse=%d, Open=%d, WaitCount=%d\\n", okCnt, failCnt, stats.InUse, stats.OpenConnections, stats.WaitCount)
\treturn err`,
    challenge: `\t// 故障复现：在 MaxOpenConns=4 下并发跑 30 次 shelves 查询（只取第 1 行就早退）。
\t// 因为漏写了 defer rows.Close()，前 4 个请求永久霸占了全部 4 条连接，剩下 26 个请求全部超时雪崩！
\t// 请修复连接泄漏并配置 SetConnMaxLifetime / SetConnMaxIdleTime，让 30 次并发全部成功且结束后 InUse == 0。
\t_, err := db.ExecContext(ctx, \`
\t\tINSERT INTO shelves(shelf_code, name, visible) VALUES ('double11_main', '双11主会场', 1), ('home_featured', '首页精选', 1);
\t\tCREATE TABLE pool_audit (id INT PRIMARY KEY, ok_cnt INT NOT NULL, fail_cnt INT NOT NULL, leaked_in_use INT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\tdb.SetMaxOpenConns(4)
\tdb.SetMaxIdleConns(4)

\tqueryFirstShelf := func(qctx context.Context) (string, error) {
\t\trows, err := db.QueryContext(qctx, "SELECT name FROM shelves WHERE visible = 1 ORDER BY id")
\t\tif err != nil { return "", err }
\t\t// Bug: 只读第 1 行就 return，没读完第 2 行也没调用 rows.Close()，连接永久泄漏！
\t\tif rows.Next() {
\t\t\tvar name string
\t\t\tif err := rows.Scan(&name); err != nil { return "", err }
\t\t\treturn name, nil
\t\t}
\t\treturn "", sql.ErrNoRows
\t}

\tvar okCnt, failCnt int64
\tvar wg sync.WaitGroup
\tfor i := 0; i < 30; i++ {
\t\twg.Add(1)
\t\tgo func() {
\t\t\tdefer wg.Done()
\t\t\tqctx, cancel := context.WithTimeout(ctx, 800*time.Millisecond)
\t\t\tdefer cancel()
\t\t\tif _, err := queryFirstShelf(qctx); err != nil { atomic.AddInt64(&failCnt, 1) } else { atomic.AddInt64(&okCnt, 1) }
\t\t}()
\t}
\twg.Wait()
\tstats := db.Stats()
\tfmt.Printf("当前结果 -> 成功=%d/30, 超时失败=%d, 泄漏占用 InUse=%d\\n", okCnt, failCnt, stats.InUse)
\tdb.SetMaxOpenConns(8)
\t_, err = db.ExecContext(ctx, "INSERT INTO pool_audit VALUES (1, ?, ?, ?)", okCnt, failCnt, stats.InUse)
\treturn err`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tINSERT INTO shelves(shelf_code, name, visible) VALUES ('double11_main', '双11主会场', 1), ('home_featured', '首页精选', 1);
\t\tCREATE TABLE pool_audit (id INT PRIMARY KEY, ok_cnt INT NOT NULL, fail_cnt INT NOT NULL, leaked_in_use INT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\tdb.SetMaxOpenConns(4)
\tdb.SetMaxIdleConns(4)
\tdb.SetConnMaxLifetime(3 * time.Minute)
\tdb.SetConnMaxIdleTime(time.Minute)

\tqueryFirstShelf := func(qctx context.Context) (string, error) {
\t\trows, err := db.QueryContext(qctx, "SELECT name FROM shelves WHERE visible = 1 ORDER BY id")
\t\tif err != nil { return "", err }
\t\tdefer rows.Close()
\t\tif rows.Next() {
\t\t\tvar name string
\t\t\tif err := rows.Scan(&name); err != nil { return "", err }
\t\t\treturn name, nil
\t\t}
\t\treturn "", sql.ErrNoRows
\t}

\tvar okCnt, failCnt int64
\tvar wg sync.WaitGroup
\tfor i := 0; i < 30; i++ {
\t\twg.Add(1)
\t\tgo func() {
\t\t\tdefer wg.Done()
\t\t\tqctx, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
\t\t\tdefer cancel()
\t\t\tif _, err := queryFirstShelf(qctx); err != nil { atomic.AddInt64(&failCnt, 1) } else { atomic.AddInt64(&okCnt, 1) }
\t\t}()
\t}
\twg.Wait()
\tstats := db.Stats()
\t_, err = db.ExecContext(ctx, "INSERT INTO pool_audit VALUES (1, ?, ?, ?)", okCnt, failCnt, stats.InUse)
\tfmt.Printf("修复后结果 -> 成功=%d/30, 失败=%d, InUse=%d\\n", okCnt, failCnt, stats.InUse)
\treturn err`,
    verify: `var okCnt, failCnt, leaked int
err := db.QueryRowContext(ctx, "SELECT ok_cnt, fail_cnt, leaked_in_use FROM pool_audit WHERE id = 1").Scan(&okCnt, &failCnt, &leaked)
expect("30 次并发货架查询 100% 成功、0 超时", err == nil && okCnt == 30 && failCnt == 0, fmt.Sprintf("ok=%d fail=%d", okCnt, failCnt))
expect("查询结束后连接全部归还池中（InUse == 0）", err == nil && leaked == 0, fmt.Sprintf("in_use=%d", leaked))`,
    task: '修复 `queryFirstShelf` 漏写 `defer rows.Close()` 造成的连接泄漏（并配置 `SetConnMaxLifetime` / `SetConnMaxIdleTime`），让 4 条连接支撑 30 次并发全部成功且 `InUse == 0`。',
    hints: [
      '在 `if err != nil { return "", err }` 紧接着下一行加上 `defer rows.Close()`。',
      '补上 `db.SetConnMaxLifetime(3 * time.Minute)` 与 `db.SetConnMaxIdleTime(time.Minute)`。'
    ],
    question: '为什么在 Go 服务连接自有服务器 MySQL 时，必须把 `db.SetConnMaxLifetime` 设为小于 MySQL 的 `wait_timeout`？',
    options: [
      '否则 MySQL 会拒绝登录',
      '防止 MySQL 服务端或代理层先单方面关闭空闲 TCP 连接，导致 Go 连接池残留半开死连接而在下次业务请求时报错 `invalid connection` / `EOF`',
      '可以省去 `rows.Close()` 调用',
      '能够绕过 MySQL 最大连接数限制'
    ],
    answer: 1,
    explanation: '由客户端在连接过期前主动优雅回收，永远比等服务端/LB 强行 RST 断开后再由业务请求踩雷安全得多。',
    source: 'Go Standard Library - database/sql Connection Pool'
  },
  {
    id: 'db-outbox-migration',
    module: '06 · 生产抗压、CQRS 读宽表与服务器调优',
    tag: 'CQRS 货架宽表 · Outbox · 零停机加列',
    shortTitle: 'Day 92：CQRS 读宽表、Outbox 与零停机加列',
    title: '货架读写分离终极解：新增 outbox_events + shelf_cards_read & 零停机加列',
    minutes: 25,
    kind: '真实实验',
    goal: '补齐「小欢甄选」14 张核心表的最后两块拼图：① 用 `ALGORITHM=INSTANT` 零停机给已有 `spus` 扩展 `display_badge` 新列；② 新建 `outbox_events` 与 `shelf_cards_read`，用 `SKIP LOCKED` Relay 将 B 端调价异步投影到 C 端单表读宽表（CQRS）！',
    scenario: {
      title: '【小欢甄选 Day 92】C 端刷货架实时 JOIN 6 张表扛不住大促千倍 QPS；直接改旧列名又让滚动发版老节点报错！',
      problem: 'C 端刷货架读流量是 B 端改品的 1,000 倍！每次刷列表实时 JOIN 多张范式表会把主库 CPU 打爆；如果在改 `skus` 价格的事务外直接手动更新宽表或发 MQ，崩溃即撕裂！同时运营要求把 `spus.legacy_tag` 扩展成 `display_badge`，滚动发版期间新旧代码并存，直接 `CHANGE` 改列名必炸！',
      impact: '成熟大厂标配 **CQRS + Transactional Outbox**（B 端范式写 + 同事务写 `outbox_events` → Relay 用 `SKIP LOCKED` 异步幂等投影进单表 `shelf_cards_read` 读宽表）+ **Expand-Contract 四步法**零停机加列！'
    },
    deliverable: {
      inherited: '已建成 12 张核心表（本节正式收齐全部 14 张商城表！）',
      items: [
        { action: 'evolve', target: 'ALTER TABLE spus (INSTANT)', detail: '零停机扩展 display_badge 并分批回填 legacy_tag，向后兼容老节点' },
        { action: 'add', target: 'outbox_events & shelf_cards_read', detail: '事务发件箱表与 C 端单表无 JOIN 货架读宽表（CQRS）' },
        { action: 'service', target: 'shelfCardProjector', detail: 'Go 服务：SKIP LOCKED Relay 消费发件箱并幂等投影到 shelf_cards_read' }
      ],
      serviceOutput: 'ShelfCardProjector.SyncBatch()：B 端改价毫秒级可靠投影到 C 端单表读宽表',
      verificationGoal: 'spus 扩展 display_badge 并回填、outbox_events 标 sent、shelf_cards_read 精确投影 25900 分/50 库存/热卖角标',
      mallTables: ['spus', 'skus', 'categories', 'category_mappings', 'shelves', 'shelf_items', 'spu_drafts', 'spu_details', 'orders', 'order_items', 'payment_webhooks', 'stock_reservations', 'outbox_events', 'shelf_cards_read']
    },
    commands: [
      { cmd: 'ALTER TABLE spus ADD COLUMN display_badge VARCHAR(32) NULL, ALGORITHM=INSTANT', desc: 'MySQL 8 INSTANT DDL 毫秒在线加列，零数据拷贝不阻塞大促读写' },
      { cmd: 'UPDATE spus SET display_badge = legacy_tag WHERE display_badge IS NULL LIMIT 500', desc: 'Expand-Contract 分批回填历史行，严格控制锁粒度与主从延迟' },
      { cmd: "INSERT INTO outbox_events(aggregate_id, topic, status) VALUES (?, 'spu.card.refresh', 'pending')", desc: '业务写与发件箱同事务原子落库，绝不丢事件' },
      { cmd: 'INSERT INTO shelf_cards_read(...) VALUES (...) AS new_row ON DUPLICATE KEY UPDATE ...', desc: 'Relay 消费 Outbox 幂等投影更新 C 端单表读宽表' }
    ],
    body: `### 承接全课程演进：为什么成熟货架最终要「范式写库 → CQRS 单表读宽表」？

回头看第 1~27 节，我们费尽心思把数据拆成了 \`spus\`、\`skus\`、\`categories\`、\`category_mappings\`、\`shelves\`、\`shelf_items\`、\`spu_details\` 等十几张严谨的范式表——**那是 B 端修改和扣库存时的最佳写模型（改标题不重改多行、扣库存锁粒度最小）**。

可到了大促零点，C 端刷首页货架的读请求是 B 端改品的 **1,000 倍**！如果每次刷新都实时 \`JOIN\` 6 张表再现算 \`MIN(price_cents)\` 和 \`SUM(stock)\`，主库很快顶不住。大厂的标准答案叫 **CQRS（读写模型分离）+ Transactional Outbox（事务发件箱）**！

---

### 1. 看懂 CQRS 两张最终拼图表：\`outbox_events\` 与 \`shelf_cards_read\`

1. **\`shelf_cards_read\`（C 端只读宽表，用空间冗余换极致读性能）**：
   它**不是业务真相源**，而是把首页每张商品卡需要的 \`spu_id, backend_cat_id, title, display_badge, min_price_cents, total_stock\` **提前算好拍扁放进 1 张单表**。C 端刷货架变成极简无 \`JOIN\` 单表查询（甚至可直接同步进 Redis/ES）；而真下单扣库时，仍然严格回源找 \`skus\` 写模型！
2. **\`outbox_events\`（事务发件箱：确保“改了写库，宽表绝不漏更新”）**：
   - ❌ **绝对反模式**：在 DB 事务里顺手直接调 MQ 或发 HTTP 更新宽表——万一 MQ 发完 DB 回滚了（脏数据！），或者网络抖动卡 5 秒把 SKU 行锁拖死！
   - ✅ **Outbox 正确两步走**：
     1. **B 端 ACID 事务内**：\`UPDATE skus SET price_cents = 25900\` + 同事务插一条 \`INSERT INTO outbox_events(aggregate_id, topic, status) VALUES (101, 'spu.card.refresh', 'pending')\`，共用同一个 Redo Log 原子 \`COMMIT\`；
     2. **后台异步 Relay 进程**：用 \`FOR UPDATE SKIP LOCKED\` 捞出 \`pending\` 事件，去写库聚合最新最低价和总库存，**幂等 \`ON DUPLICATE KEY UPDATE\`** 刷新进 \`shelf_cards_read\`，再把事件标为 \`sent\`！

---

### 2. 在线零停机改表心法：Expand-Contract 四步法

如果正在大促滚动发版，旧实例代码还在读 \`spus.legacy_tag\`，新实例要改用新列 \`display_badge\`——千万别直接 \`ALTER TABLE ... CHANGE\` 重命名旧列，旧代码一跑立刻报 \`Unknown column\`！

按 **Expand-Contract（先扩后缩）** 四步安全推进：
1. **Expand（扩展新列）**：用 **\`ALTER TABLE spus ADD COLUMN display_badge VARCHAR(32) NULL, ALGORITHM=INSTANT\`**——MySQL 8 \`INSTANT\` 只改表结构元数据，**毫秒级完成、几乎零锁表不阻塞线上写入**；
2. **Dual-Write & Backfill（双写 + 分批回填）**：新版本代码同时写两列，同时后台按 **\`LIMIT 500\` 小批量逐步回填**历史旧行的 \`display_badge = legacy_tag\`（绝不跑不带 \`LIMIT\` 的全表 \`UPDATE\` 锁表！）；
3. **Switch Read（切读）**：等全部旧节点更新上线，切为统一读 \`display_badge\`；
4. **Contract（收缩清理）**：确认零流量再于凌晨低峰安全 \`DROP\` 掉历史冗余列 \`legacy_tag\`。

> **阶段 06 小结与预告**：至此「小欢甄选」全部 **14 张核心表**（四大电商子域）全部就位！接下来 **Day 100（阶段 07 终极毕业双实战）**，我们将整套表结构与 Go \`net/http\` 接口装配成一个可扛 24 并发下单的完整商城服务，并压测调优 1.5 万行大表慢 SQL！`,
    pitfalls: [
      {
        wrong: '在更新 SKU 价格的数据库事务里面直接同步调用 Kafka 或 HTTP 刷新缓存/ES。',
        right: 'MQ/ES 发出去就无法随 DB 回滚，且网络抖动会把 SKU 行锁死锁数秒！永远写本地 `outbox_events` 异步投影。'
      },
      {
        wrong: '回填千万级大表新列时，一条 `UPDATE spus SET display_badge = legacy_tag` 不带 `LIMIT` 全表锁死。',
        right: '全表无批 UPDATE 会锁全表并引发主从延迟！生产大表必须按主键区间每批 500~2000 行渐进回填。'
      }
    ],
    comparison: [
      { name: 'C 端实时多表 JOIN 查货架', strength: '绝对强一致，无需同步链路', cost: '大促高 QPS 下主库 CPU 迅速被打爆' },
      { name: 'B 端范式写 + Outbox → shelf_cards_read 读宽表', strength: 'C 端单表零 JOIN 毫秒响应，本地 ACID 保证事件不丢', cost: '存在毫秒~秒级最终一致延迟（下单扣库仍回源查 skus 强一致！）' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · InnoDB Online DDL Operations (ALGORITHM=INSTANT)', note: '官方在线加列与 ALGORITHM=INSTANT/INPLACE 支持矩阵', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-online-ddl-operations.html' }
    ],
    baseSchema: BASE_SCHEMA_FOR_L28,
    example: `\t// 1) 新建最后 2 张核心表：outbox_events（发件箱）与 shelf_cards_read（C 端货架读宽表）
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE outbox_events (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\taggregate_id BIGINT UNSIGNED NOT NULL,
\t\t\ttopic VARCHAR(64) NOT NULL,
\t\t\tpayload VARCHAR(255) NOT NULL DEFAULT '',
\t\t\tstatus VARCHAR(16) NOT NULL DEFAULT 'pending',
\t\t\tcreated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
\t\t\tKEY idx_status_id (status, id)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tCREATE TABLE shelf_cards_read (
\t\t\tspu_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
\t\t\tbackend_cat_id INT UNSIGNED NOT NULL DEFAULT 0,
\t\t\ttitle VARCHAR(120) NOT NULL,
\t\t\tdisplay_badge VARCHAR(32) NOT NULL DEFAULT '',
\t\t\tmin_price_cents BIGINT UNSIGNED NOT NULL DEFAULT 0,
\t\t\ttotal_stock INT UNSIGNED NOT NULL DEFAULT 0
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

\t\tINSERT INTO spus(id, backend_cat_id, title, legacy_tag) VALUES
\t\t\t(101, 102, '小欢甄选旗舰耳机 Pro', '热卖'),
\t\t\t(102, 102, '小欢甄选机械键盘', '新品');
\t\tINSERT INTO skus(spu_id, backend_cat_id, sku_code, price_cents, stock) VALUES
\t\t\t(101, 102, 'SKU-101-A', 29900, 30),
\t\t\t(101, 102, 'SKU-101-B', 39900, 20),
\t\t\t(102, 102, 'SKU-102-A', 59900, 15);
\t\`)
\tif err != nil { return err }

\t// 2) Expand-Contract：ALGORITHM=INSTANT 零停机扩展 spus.display_badge 并回填
\tif _, err := db.ExecContext(ctx, "ALTER TABLE spus ADD COLUMN display_badge VARCHAR(32) NULL AFTER legacy_tag, ALGORITHM=INSTANT"); err != nil { return err }
\tif _, err := db.ExecContext(ctx, "UPDATE spus SET display_badge = legacy_tag WHERE display_badge IS NULL"); err != nil { return err }

\t// 3) B 端调价 + 同事务写 Outbox 发件箱
\ttx, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tif _, err := tx.ExecContext(ctx, "UPDATE skus SET price_cents = 25900 WHERE spu_id = 101 AND sku_code = 'SKU-101-A'"); err != nil { _ = tx.Rollback(); return err }
\tif _, err := tx.ExecContext(ctx, "INSERT INTO outbox_events(aggregate_id, topic, status) VALUES (101, 'spu.card.refresh', 'pending')"); err != nil { _ = tx.Rollback(); return err }
\tif err := tx.Commit(); err != nil { return err }

\t// 4) Outbox Relay 消费并幂等投影到 C 端单表读宽表 shelf_cards_read
\trelayTx, _ := db.BeginTx(ctx, nil)
\tvar evtID, spuID int64
\tif err := relayTx.QueryRowContext(ctx, "SELECT id, aggregate_id FROM outbox_events WHERE status = 'pending' ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED").Scan(&evtID, &spuID); err == nil {
\t\tvar catID, minPrice, totalStock int
\t\tvar title, badge string
\t\tif err := relayTx.QueryRowContext(ctx, \`
\t\t\tSELECT s.backend_cat_id, s.title, COALESCE(s.display_badge, s.legacy_tag), COALESCE(MIN(k.price_cents), 0), COALESCE(SUM(k.stock), 0)
\t\t\tFROM spus s LEFT JOIN skus k ON k.spu_id = s.id WHERE s.id = ? GROUP BY s.id
\t\t\`, spuID).Scan(&catID, &title, &badge, &minPrice, &totalStock); err != nil { _ = relayTx.Rollback(); return err }
\t\tif _, err := relayTx.ExecContext(ctx, \`
\t\t\tINSERT INTO shelf_cards_read(spu_id, backend_cat_id, title, display_badge, min_price_cents, total_stock)
\t\t\tVALUES (?, ?, ?, ?, ?, ?) AS new_row
\t\t\tON DUPLICATE KEY UPDATE
\t\t\t\tbackend_cat_id = new_row.backend_cat_id,
\t\t\t\ttitle = new_row.title,
\t\t\t\tdisplay_badge = new_row.display_badge,
\t\t\t\tmin_price_cents = new_row.min_price_cents,
\t\t\t\ttotal_stock = new_row.total_stock
\t\t\`, spuID, catID, title, badge, minPrice, totalStock); err != nil { _ = relayTx.Rollback(); return err }
\t\t_, _ = relayTx.ExecContext(ctx, "UPDATE outbox_events SET status = 'sent' WHERE id = ?", evtID)
\t\t_ = relayTx.Commit()
\t} else {
\t\t_ = relayTx.Rollback()
\t}
\tfmt.Println("完成：零停机扩展 display_badge，并通过 Outbox 异步将 SPU 101 最新价(25900)/总库存(50)投影到 C 端货架读宽表！")
\treturn nil`,
    challenge: `\t// 故障复现：
\t// 1) 尚未用 Expand-Contract 给 spus 扩展 display_badge 并回填 legacy_tag；
\t// 2) B 端把 SPU 101 调价为 25900 分后，没有同事务写入 outbox_events，也没有投影更新 C 端读宽表 shelf_cards_read！
\t// 请完成零停机加列回填、同事务写 Outbox 并由 Relay 消费投影更新 shelf_cards_read（使 min_price_cents=25900, total_stock=50, display_badge='热卖'）。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE outbox_events (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\taggregate_id BIGINT UNSIGNED NOT NULL,
\t\t\ttopic VARCHAR(64) NOT NULL,
\t\t\tpayload VARCHAR(255) NOT NULL DEFAULT '',
\t\t\tstatus VARCHAR(16) NOT NULL DEFAULT 'pending',
\t\t\tcreated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
\t\t\tKEY idx_status_id (status, id)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tCREATE TABLE shelf_cards_read (
\t\t\tspu_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
\t\t\tbackend_cat_id INT UNSIGNED NOT NULL DEFAULT 0,
\t\t\ttitle VARCHAR(120) NOT NULL,
\t\t\tdisplay_badge VARCHAR(32) NOT NULL DEFAULT '',
\t\t\tmin_price_cents BIGINT UNSIGNED NOT NULL DEFAULT 0,
\t\t\ttotal_stock INT UNSIGNED NOT NULL DEFAULT 0
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

\t\tINSERT INTO spus(id, backend_cat_id, title, legacy_tag) VALUES
\t\t\t(101, 102, '小欢甄选旗舰耳机 Pro', '热卖'),
\t\t\t(102, 102, '小欢甄选机械键盘', '新品');
\t\tINSERT INTO skus(spu_id, backend_cat_id, sku_code, price_cents, stock) VALUES
\t\t\t(101, 102, 'SKU-101-A', 29900, 30),
\t\t\t(101, 102, 'SKU-101-B', 39900, 20),
\t\t\t(102, 102, 'SKU-102-A', 59900, 15);
\t\`)
\tif err != nil { return err }

\t// Bug: 只改了 skus 价格，既没扩展 display_badge，也没写 outbox_events 同步 C 端货架读宽表！
\t_, err = db.ExecContext(ctx, "UPDATE skus SET price_cents = 25900 WHERE spu_id = 101 AND sku_code = 'SKU-101-A'")
\tif err != nil { return err }
\tfmt.Println("当前未完成零停机加列与 Outbox 宽表投影同步。")
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE outbox_events (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\taggregate_id BIGINT UNSIGNED NOT NULL,
\t\t\ttopic VARCHAR(64) NOT NULL,
\t\t\tpayload VARCHAR(255) NOT NULL DEFAULT '',
\t\t\tstatus VARCHAR(16) NOT NULL DEFAULT 'pending',
\t\t\tcreated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
\t\t\tKEY idx_status_id (status, id)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tCREATE TABLE shelf_cards_read (
\t\t\tspu_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
\t\t\tbackend_cat_id INT UNSIGNED NOT NULL DEFAULT 0,
\t\t\ttitle VARCHAR(120) NOT NULL,
\t\t\tdisplay_badge VARCHAR(32) NOT NULL DEFAULT '',
\t\t\tmin_price_cents BIGINT UNSIGNED NOT NULL DEFAULT 0,
\t\t\ttotal_stock INT UNSIGNED NOT NULL DEFAULT 0
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

\t\tINSERT INTO spus(id, backend_cat_id, title, legacy_tag) VALUES
\t\t\t(101, 102, '小欢甄选旗舰耳机 Pro', '热卖'),
\t\t\t(102, 102, '小欢甄选机械键盘', '新品');
\t\tINSERT INTO skus(spu_id, backend_cat_id, sku_code, price_cents, stock) VALUES
\t\t\t(101, 102, 'SKU-101-A', 29900, 30),
\t\t\t(101, 102, 'SKU-101-B', 39900, 20),
\t\t\t(102, 102, 'SKU-102-A', 59900, 15);
\t\`)
\tif err != nil { return err }

\tif _, err := db.ExecContext(ctx, "ALTER TABLE spus ADD COLUMN display_badge VARCHAR(32) NULL AFTER legacy_tag, ALGORITHM=INSTANT"); err != nil { return err }
\tif _, err := db.ExecContext(ctx, "UPDATE spus SET display_badge = legacy_tag WHERE display_badge IS NULL"); err != nil { return err }

\ttx, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tif _, err := tx.ExecContext(ctx, "UPDATE skus SET price_cents = 25900 WHERE spu_id = 101 AND sku_code = 'SKU-101-A'"); err != nil { _ = tx.Rollback(); return err }
\tif _, err := tx.ExecContext(ctx, "INSERT INTO outbox_events(aggregate_id, topic, status) VALUES (101, 'spu.card.refresh', 'pending')"); err != nil { _ = tx.Rollback(); return err }
\tif err := tx.Commit(); err != nil { return err }

\trelayTx, _ := db.BeginTx(ctx, nil)
\tvar evtID, spuID int64
\tif err := relayTx.QueryRowContext(ctx, "SELECT id, aggregate_id FROM outbox_events WHERE status = 'pending' ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED").Scan(&evtID, &spuID); err == nil {
\t\tvar catID, minPrice, totalStock int
\t\tvar title, badge string
\t\tif err := relayTx.QueryRowContext(ctx, \`
\t\t\tSELECT s.backend_cat_id, s.title, COALESCE(s.display_badge, s.legacy_tag), COALESCE(MIN(k.price_cents), 0), COALESCE(SUM(k.stock), 0)
\t\t\tFROM spus s LEFT JOIN skus k ON k.spu_id = s.id WHERE s.id = ? GROUP BY s.id
\t\t\`, spuID).Scan(&catID, &title, &badge, &minPrice, &totalStock); err != nil { _ = relayTx.Rollback(); return err }
\t\tif _, err := relayTx.ExecContext(ctx, \`
\t\t\tINSERT INTO shelf_cards_read(spu_id, backend_cat_id, title, display_badge, min_price_cents, total_stock)
\t\t\tVALUES (?, ?, ?, ?, ?, ?) AS new_row
\t\t\tON DUPLICATE KEY UPDATE
\t\t\t\tbackend_cat_id = new_row.backend_cat_id,
\t\t\t\ttitle = new_row.title,
\t\t\t\tdisplay_badge = new_row.display_badge,
\t\t\t\tmin_price_cents = new_row.min_price_cents,
\t\t\t\ttotal_stock = new_row.total_stock
\t\t\`, spuID, catID, title, badge, minPrice, totalStock); err != nil { _ = relayTx.Rollback(); return err }
\t\t_, _ = relayTx.ExecContext(ctx, "UPDATE outbox_events SET status = 'sent' WHERE id = ?", evtID)
\t\t_ = relayTx.Commit()
\t} else {
\t\t_ = relayTx.Rollback()
\t}
\tfmt.Println("修复完成：零停机扩展 display_badge 并完成 CQRS 货架宽表 Outbox 投影。")
\treturn nil`,
    verify: `var hasCol, nullCnt int
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='lab' AND TABLE_NAME='spus' AND COLUMN_NAME='display_badge'").Scan(&hasCol)
expect("已零停机扩展 spus.display_badge 新列", hasCol == 1, fmt.Sprintf("has_col=%d", hasCol))
if hasCol == 1 {
	_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM spus WHERE display_badge IS NULL OR display_badge != legacy_tag").Scan(&nullCnt)
	expect("所有历史 SPU 的 display_badge 已完整回填且保留旧列向后兼容", nullCnt == 0, fmt.Sprintf("unfilled=%d", nullCnt))
}
var sentCnt int
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM outbox_events WHERE topic = 'spu.card.refresh' AND status = 'sent'").Scan(&sentCnt)
expect("Outbox 货架刷新事件已落库并由 Relay 投递标记为 sent", sentCnt >= 1, fmt.Sprintf("sent_events=%d", sentCnt))

var badge string
var minPrice, totalStock int
errCard := db.QueryRowContext(ctx, "SELECT display_badge, min_price_cents, total_stock FROM shelf_cards_read WHERE spu_id = 101").Scan(&badge, &minPrice, &totalStock)
expect("C 端货架读宽表 shelf_cards_read 准确投影 SPU 101 最新价(25900)、总库存(50)与角标(热卖)", errCard == nil && badge == "热卖" && minPrice == 25900 && totalStock == 50, fmt.Sprintf("badge=%q min=%d stock=%d err=%v", badge, minPrice, totalStock, errCard))`,
    task: '① 用 `ALGORITHM=INSTANT` 给 `spus` 添加 `display_badge` 并回填 `legacy_tag`；② 在同一事务里更新 `skus` 价格并写 `outbox_events(topic=\'spu.card.refresh\')`；③ 编写 Relay 用 `FOR UPDATE SKIP LOCKED` 消费并幂等投影到 `shelf_cards_read` 读宽表后标为 `sent`。',
    hints: [
      '先执行 `ALTER TABLE spus ADD COLUMN display_badge VARCHAR(32) NULL AFTER legacy_tag, ALGORITHM=INSTANT` 并回填 `legacy_tag`。',
      'Relay 消费时使用 `INSERT INTO shelf_cards_read(...) VALUES (...) AS new_row ON DUPLICATE KEY UPDATE ...` 完成幂等投影，并将事件改为 `sent`。'
    ],
    question: '在多节点滚动发布的生产环境中，要把线上 `spus` 表的 `legacy_tag` 重命名为 `display_badge`，怎样做才能保证 0 秒停机、不让老节点报错？',
    options: [
      '直接执行 `ALTER TABLE spus CHANGE legacy_tag display_badge VARCHAR(32)`',
      '采用 Expand-Contract：先 `ALGORITHM=INSTANT` 加新列并双写回填，待所有节点升级切读新列、旧节点全部下线后再择机删旧列',
      '先停掉全部 Go 服务半小时再改表',
      '在从库先改名再强切主从'
    ],
    answer: 1,
    explanation: '滚动发布期间新旧代码必然并存；Expand-Contract 确保任意时刻数据库 Schema 都同时兼容新旧两个版本的代码，是成熟大厂零停机演进的标准范式。',
    source: 'MySQL 8.4 Reference Manual - Online DDL Operations'
  }
];
