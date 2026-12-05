import type { LessonSeed } from '../course';

export const mysqlModule6Engineering: LessonSeed[] = [
  {
    id: 'db-deep-pagination',
    module: '06 · 生产抗压、CQRS 读宽表与服务器调优',
    tag: '深分页 · Keyset 游标',
    shortTitle: 'Day 84：货架瀑布流深分页与 Keyset 游标',
    title: '货架瀑布流越刷越慢？OFFSET 深分页灾难 → Keyset 游标分页',
    minutes: 20,
    kind: '真实实验',
    goal: '用 `EXPLAIN ANALYZE` 实测 小欢甄选 C 端货架瀑布流 `shelf_feed_items` 执行 `LIMIT 20 OFFSET 10000` 丢弃前 10,000 行的扫描代价，掌握用 Keyset 游标分页（`WHERE id > ?`）把深分页降为恒定 O(log N) 毫秒级！',
    scenario: {
      title: '【小欢甄选 Day 84】C 端货架瀑布流被爬虫刷到第 501 页，`OFFSET 10000` 把从库 CPU 打爆！',
      problem: '小欢甄选 货架商品流 `shelf_feed_items` 用了传统页码分页 `SELECT id, title FROM shelf_feed_items ORDER BY id LIMIT 20 OFFSET 10000`。第 1 页只需 0.2ms，翻到第 501 页耗时飙升百倍，且大促上新商品时上下页还出现重复卡片！',
      impact: 'InnoDB 的 B+Tree 节点不维护子树行数，执行 `OFFSET 10000` 必须老老实实**扫完前 10,020 条记录再把前 10,000 条直接扔进垃圾桶**！改用 `WHERE id > last_id ORDER BY id LIMIT 20`（Keyset 游标），无论刷到第几万页都永远只扫 20 行！'
    },
    commands: [
      { cmd: 'SELECT id, title FROM shelf_feed_items WHERE id > ? ORDER BY id LIMIT 20', desc: 'Keyset 游标分页（Seek Method）：直接 B+Tree 定位，永不退化' },
      { cmd: 'SELECT id, title FROM shelf_feed_items WHERE (sort_weight, id) < (?, ?) ORDER BY sort_weight DESC, id DESC LIMIT 20', desc: '多列稳定游标分页：用唯一主键 id 打破同权重平局' },
      { cmd: 'SELECT f.* FROM shelf_feed_items f JOIN (SELECT id FROM shelf_feed_items ORDER BY id LIMIT 20 OFFSET 10000) t ON f.id = t.id', desc: '必须跳页时的次优折中：延迟关联（覆盖索引扫 ID 再回表 20 次）' }
    ],
    body: `### 1. 为什么 \`OFFSET N\` 越往后越慢，而 Keyset 永远恒定 0.2ms？

- **\`LIMIT 20 OFFSET 10000\`**：复杂度 \`O(N + 20)\`。即使走索引，也要逐个遍历跳过前 10,000 项（没做延迟关联还会白白回表 10,000 次！）。
- **Keyset / Cursor 分页（\`WHERE id > last_id ORDER BY id LIMIT 20\`）**：复杂度 **\`O(log Total + 20)\`**！无论刷到第 1 页还是第 50,000 页，B+Tree 都只用 3~4 次页比较直达 \`last_id\`，再顺着叶链表取 20 行立刻结束，**恒定扫描 20 行**！

### 2. 非唯一排序列（如按 \`sort_weight DESC\` 或 \`sales DESC\`）怎么做 Keyset 游标？

如果有多款商品的权重/销量相同，单用 \`WHERE sort_weight < ?\` 会漏掉同权重的其他商品！
**标准解法：元组比较（Row Value Comparison，MySQL 8 / PG 均原生走联合索引 \`(sort_weight, id)\`）**：
\`\`\`sql
SELECT id, sort_weight, title
FROM shelf_feed_items
WHERE (sort_weight, id) < (?, ?)
ORDER BY sort_weight DESC, id DESC
LIMIT 20;
\`\`\`

### 3. 如果运营后台坚持要求“随便跳到第 88 页”怎么办？

1. 限制最大翻页深度（如最多前 100 页，更深请引导加类目/价格筛选）；
2. 用**延迟关联（Deferred Join）**：子查询只查主键 \`id\`（走极紧凑的覆盖索引扫过 OFFSET），外层再按 20 个 \`id\` 精准回表 20 次，避免回表 10,000 次！`,
    pitfalls: [
      {
        wrong: 'C 端 App 无限下拉货架瀑布流（根本不需要跳页）却用了 `OFFSET` 页码分页。',
        right: '无限滚动货架是 Keyset 游标分页的天选场景：既恒定毫秒级响应，又彻底消除上新商品导致的上下页卡片重复！'
      },
      {
        wrong: '用 `WHERE sort_weight < last_weight` 做游标，没把唯一主键 `id` 加进复合比较。',
        right: '同权重商品会被直接跳过漏展示！游标必须以唯一列（通常是主键 `id`）作为最后一位平局裁决列。'
      }
    ],
    comparison: [
      { name: '传统 OFFSET 分页', strength: '支持任意跳页，前端对接直觉简单', cost: '复杂度 O(OFFSET)，深分页扫描回表爆炸，且实时上新会导致重复/漏行' },
      { name: '延迟关联（Deferred Join）', strength: '保留跳页能力，同时把回表次数从 OFFSET 降到 LIMIT', cost: '覆盖索引仍需跳过 OFFSET 项，超深页依然线性变慢' },
      { name: 'Keyset 游标分页（Seek）', strength: '恒定 O(log N + LIMIT)，零重复不漏行，千万级货架同样毫秒返回', cost: '不支持直接跳到“第 378 页”，只适合瀑布流/上一页下一页' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · LIMIT Query Optimization', note: '官方 LIMIT/OFFSET 优化原理与扫描代价说明', url: 'https://dev.mysql.com/doc/refman/8.4/en/limit-optimization.html' }
    ],
    imports: ['strings'],
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE shelf_feed_items (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\ttitle VARCHAR(80) NOT NULL,
\t\t\tpromo_copy VARCHAR(255) NOT NULL
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE page_audit (id INT PRIMARY KEY, plan TEXT NOT NULL, first_id BIGINT NOT NULL, last_id BIGINT NOT NULL, cnt INT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tconst total = 12000
\tfor s := 0; s < total; s += 200 {
\t\tph := strings.TrimSuffix(strings.Repeat("(?,?),", 200), ",")
\t\targs := make([]any, 0, 400)
\t\tfor i := s + 1; i <= s+200; i++ {
\t\t\targs = append(args, fmt.Sprintf("小欢甄选好物-%d", i), "货架瀑布流营销卖点摘要文本")
\t\t}
\t\tif _, err := tx.ExecContext(ctx, "INSERT INTO shelf_feed_items(title, promo_copy) VALUES "+ph, args...); err != nil { _ = tx.Rollback(); return err }
\t}
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE shelf_feed_items")

\tvar planOffset, planCursor string
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE SELECT id, title FROM shelf_feed_items ORDER BY id LIMIT 20 OFFSET 10000").Scan(&planOffset)
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE SELECT id, title FROM shelf_feed_items WHERE id > 10000 ORDER BY id LIMIT 20").Scan(&planCursor)
\tfmt.Println("OFFSET 10000 执行计划:\\n", planOffset)
\tfmt.Println("Keyset 游标执行计划:\\n", planCursor)

\trows, _ := db.QueryContext(ctx, "SELECT id FROM shelf_feed_items WHERE id > 10000 ORDER BY id LIMIT 20")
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
    challenge: `\t// 故障复现：查询货架瀑布流第 501 页（ID 10001..10020）使用了 OFFSET 10000，EXPLAIN ANALYZE 显示扫描并丢弃了前 10000 行！
\t// 请把下方 pageSQL 改为 Keyset 游标分页（WHERE id > 10000 ORDER BY id LIMIT 20），使实际扫描行数骤降并精准返回相同的 20 款商品。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE shelf_feed_items (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\ttitle VARCHAR(80) NOT NULL,
\t\t\tpromo_copy VARCHAR(255) NOT NULL
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE page_audit (id INT PRIMARY KEY, plan TEXT NOT NULL, first_id BIGINT NOT NULL, last_id BIGINT NOT NULL, cnt INT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tconst total = 12000
\tfor s := 0; s < total; s += 200 {
\t\tph := strings.TrimSuffix(strings.Repeat("(?,?),", 200), ",")
\t\targs := make([]any, 0, 400)
\t\tfor i := s + 1; i <= s+200; i++ {
\t\t\targs = append(args, fmt.Sprintf("小欢甄选好物-%d", i), "货架瀑布流营销卖点摘要文本")
\t\t}
\t\tif _, err := tx.ExecContext(ctx, "INSERT INTO shelf_feed_items(title, promo_copy) VALUES "+ph, args...); err != nil { _ = tx.Rollback(); return err }
\t}
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE shelf_feed_items")

\t// Bug: 深分页 OFFSET 10000 必须扫过前 10020 行！
\tpageSQL := "SELECT id, title FROM shelf_feed_items ORDER BY id LIMIT 20 OFFSET 10000"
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
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE shelf_feed_items (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\ttitle VARCHAR(80) NOT NULL,
\t\t\tpromo_copy VARCHAR(255) NOT NULL
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE page_audit (id INT PRIMARY KEY, plan TEXT NOT NULL, first_id BIGINT NOT NULL, last_id BIGINT NOT NULL, cnt INT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tconst total = 12000
\tfor s := 0; s < total; s += 200 {
\t\tph := strings.TrimSuffix(strings.Repeat("(?,?),", 200), ",")
\t\targs := make([]any, 0, 400)
\t\tfor i := s + 1; i <= s+200; i++ {
\t\t\targs = append(args, fmt.Sprintf("小欢甄选好物-%d", i), "货架瀑布流营销卖点摘要文本")
\t\t}
\t\tif _, err := tx.ExecContext(ctx, "INSERT INTO shelf_feed_items(title, promo_copy) VALUES "+ph, args...); err != nil { _ = tx.Rollback(); return err }
\t}
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE shelf_feed_items")

\tpageSQL := "SELECT id, title FROM shelf_feed_items WHERE id > 10000 ORDER BY id LIMIT 20"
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
    task: '把 `pageSQL` 改写为 Keyset 游标分页（`WHERE id > 10000 ORDER BY id LIMIT 20`），使 `EXPLAIN ANALYZE` 转为 `Index range scan`（零 `offset` 丢弃）并精确返回 `id = 10001..10020` 共 20 款货架商品。',
    hints: [
      '把 `SELECT id, title FROM shelf_feed_items ORDER BY id LIMIT 20 OFFSET 10000` 改为 `SELECT id, title FROM shelf_feed_items WHERE id > 10000 ORDER BY id LIMIT 20`。',
      '对比前后 `EXPLAIN ANALYZE` 中 `Index scan` 扫描 10020 行 vs `Index range scan` 只扫描 20 行的耗时差距！'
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
    shortTitle: 'Day 86：货架 50 张商品卡 N+1 雪崩与批量聚合',
    title: '50 张货架卡片发了 51 次 SQL？N+1 查询雪崩排查与聚合改写',
    minutes: 18,
    kind: '真实实验',
    goal: '用 MySQL 会话计数器 `SHOW SESSION STATUS LIKE \'Questions\'` 抓出 小欢甄选 货架列表查 50 个 `spus` 再循环查 `skus` 的 51 次 N+1 雪崩，重构为单条 `LEFT JOIN + GROUP BY`（≤ 3 次 SQL）并准确统计无 SKU 预售品为 0！',
    scenario: {
      title: '【小欢甄选 Day 86】货架列表接口只返回 50 款商品卡片，却向数据库疯狂发了 51 次 SQL！',
      problem: 'C 端货架列表先查出 50 个 `spus`，然后在 Go `for _, spu := range spus` 循环里逐个查 `SELECT COUNT(*), COALESCE(SUM(stock), 0) FROM skus WHERE spu_id = ?`。本地开发只花 8ms，上线跨机房（单次 RTT 1.5ms）延迟立刻飙到 100ms+，大促流量把数据库 QPS 放大 51 倍！',
      impact: 'N+1 是 ORM 和手写循环中最常见的性能杀手：用单条 `LEFT JOIN + GROUP BY`（记住用 `COUNT(k.id)` 而非 `COUNT(*)`！）或两步批量 `IN` 装配，瞬间把 51 次往返压缩到 1~2 次！'
    },
    commands: [
      { cmd: "SHOW SESSION STATUS LIKE 'Questions'", desc: '精准统计当前连接实际执行的 SQL 次数，一秒抓出 N+1' },
      { cmd: 'SELECT s.id, COUNT(k.id), COALESCE(SUM(k.stock), 0) FROM spus s LEFT JOIN skus k ON k.spu_id = s.id GROUP BY s.id', desc: '单条 SQL 完成全部 50 款货架 SPU 的 SKU 数与总库存汇总' },
      { cmd: 'SELECT spu_id, COUNT(*), SUM(stock) FROM skus WHERE spu_id IN (?, ?, ...) GROUP BY spu_id', desc: '两步批量 IN 装配法：高并发分库与多子表关联更易扩展' }
    ],
    body: `### 1. 货架卡片 N+1 的两种标准根治方案

1. **单条 \`LEFT JOIN + GROUP BY\`**（适合同库单子表聚合）：
   - **回扣 Day 4 避坑点**：对于暂无 SKU 的预售 SPU，\`LEFT JOIN\` 会产出 1 行 \`k.id = NULL\` 的记录！如果误写 \`COUNT(*)\`，预售品会被错算成 **1 个 SKU**！必须写 **\`COUNT(k.id)\`** 和 **\`COALESCE(SUM(k.stock), 0)\`**！
2. **两步批量 \`IN (...)\` + Go 内存 Map 装配**（成熟大厂货架列表首选）：
   - 第 1 条 SQL 查出当前页 50 个 \`spu_id\`；
   - 第 2 条 SQL 查 \`SELECT spu_id, COUNT(*), SUM(stock), MIN(price_cents) FROM skus WHERE spu_id IN (?,?,...) GROUP BY spu_id\`；
   - 永远恒定 **2 次 SQL 往返**，且彻底免疫同时关联 \`skus\` + \`spu_tags\` 两张 1:N 子表引发的笛卡尔乘积翻倍 Bug！`,
    pitfalls: [
      {
        wrong: '在 `LEFT JOIN skus k` 后写 `COUNT(*)` 统计每个 SPU 的规格数。',
        right: '没有 SKU 的预售商品经 `LEFT JOIN` 仍有一行（右表全 NULL），`COUNT(*)` 会返回 1 而不是 0！必须写 `COUNT(k.id)`！'
      },
      {
        wrong: '同时 `LEFT JOIN skus` 和 `LEFT JOIN spu_reviews` 后再 `SUM(skus.stock)`。',
        right: '两张 1:N 子表直接连会产生笛卡尔乘积，导致总库存被重复乘以评论条数！多子表必须拆成多次批量 `IN` 查询或先各自子查询聚合后再 JOIN。'
      }
    ],
    comparison: [
      { name: '循环 N+1 查询', strength: '代码直观不用写聚合', cost: 'QPS 与 RTT 放大 N+1 倍，上线极易拖垮连接池' },
      { name: '单条 LEFT JOIN + GROUP BY', strength: '1 次 RTT 完成，结果直接有序产出', cost: '同时关联多张 1:N 子表时易发生行数膨胀' },
      { name: '两步批量 IN + Map 装配', strength: '恒定 2 次 SQL，免疫多子表笛卡尔膨胀，天然兼容读宽表与缓存', cost: '需控制单批 IN 列表长度（建议 ≤ 500）' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · SHOW STATUS (Questions)', note: '会话级 SQL 执行计数统计文档', url: 'https://dev.mysql.com/doc/refman/8.4/en/server-status-variables.html#statvar_Questions' }
    ],
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE spus (id INT PRIMARY KEY, title VARCHAR(32) NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE skus (id INT AUTO_INCREMENT PRIMARY KEY, spu_id INT NOT NULL, stock INT NOT NULL, KEY idx_spu_stock (spu_id, stock)) ENGINE=InnoDB;
\t\tCREATE TABLE spu_card_stats (spu_id INT PRIMARY KEY, sku_cnt INT NOT NULL, total_stock INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE query_meter (id INT PRIMARY KEY, sql_count INT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }
\ttx, _ := db.BeginTx(ctx, nil)
\tfor s := 1; s <= 50; s++ {
\t\t_, _ = tx.ExecContext(ctx, "INSERT INTO spus VALUES (?, ?)", s, fmt.Sprintf("spu-%d", s))
\t\tif s%5 != 0 { // 故意留 10 款 0 SKU 预售品验证 COUNT(k.id)
\t\t\tfor k := 0; k < 4; k++ { _, _ = tx.ExecContext(ctx, "INSERT INTO skus(spu_id, stock) VALUES (?, ?)", s, 10+s) }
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
    challenge: `\t// 故障复现：渲染 50 张货架商品卡的 SKU 数和总库存使用了经典 N+1 循环（1 次查 spus + 50 次循环查 skus = 51 次 SQL）！
\t// 请用单条 LEFT JOIN + GROUP BY（注意 0 SKU 预售品如 spu_id=5 必须算出 0 个 SKU、0 库存！）或 2 步批量 IN 将查询压到 <= 3 次。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE spus (id INT PRIMARY KEY, title VARCHAR(32) NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE skus (id INT AUTO_INCREMENT PRIMARY KEY, spu_id INT NOT NULL, stock INT NOT NULL, KEY idx_spu_stock (spu_id, stock)) ENGINE=InnoDB;
\t\tCREATE TABLE spu_card_stats (spu_id INT PRIMARY KEY, sku_cnt INT NOT NULL, total_stock INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE query_meter (id INT PRIMARY KEY, sql_count INT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }
\ttx, _ := db.BeginTx(ctx, nil)
\tfor s := 1; s <= 50; s++ {
\t\t_, _ = tx.ExecContext(ctx, "INSERT INTO spus VALUES (?, ?)", s, fmt.Sprintf("spu-%d", s))
\t\tif s%5 != 0 {
\t\t\tfor k := 0; k < 4; k++ { _, _ = tx.ExecContext(ctx, "INSERT INTO skus(spu_id, stock) VALUES (?, ?)", s, 10+s) }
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
\t\tCREATE TABLE spus (id INT PRIMARY KEY, title VARCHAR(32) NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE skus (id INT AUTO_INCREMENT PRIMARY KEY, spu_id INT NOT NULL, stock INT NOT NULL, KEY idx_spu_stock (spu_id, stock)) ENGINE=InnoDB;
\t\tCREATE TABLE spu_card_stats (spu_id INT PRIMARY KEY, sku_cnt INT NOT NULL, total_stock INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE query_meter (id INT PRIMARY KEY, sql_count INT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }
\ttx, _ := db.BeginTx(ctx, nil)
\tfor s := 1; s <= 50; s++ {
\t\t_, _ = tx.ExecContext(ctx, "INSERT INTO spus VALUES (?, ?)", s, fmt.Sprintf("spu-%d", s))
\t\tif s%5 != 0 {
\t\t\tfor k := 0; k < 4; k++ { _, _ = tx.ExecContext(ctx, "INSERT INTO skus(spu_id, stock) VALUES (?, ?)", s, 10+s) }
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
    task: '消除 51 次货架 N+1 循环查询，改用单条 `LEFT JOIN ... GROUP BY`（或两步批量 `IN`）在 ≤ 3 次 SQL 内完成 50 款 SPU 的 SKU 数与总库存统计，且确保无 SKU 预售品（`spu_id=5`）统计为 0。',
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
    shortTitle: 'Day 88：Go 连接池泄漏与自有服务器连接数核算',
    title: 'DB CPU 仅 2% 却全站超时？Go 连接池与自有服务器 OS 调优',
    minutes: 22,
    kind: '真实实验',
    goal: '掌握 Go `database/sql` 连接池四参数黄金配比与自有 Linux 服务器 `max_connections` / `ulimit -n` / `wait_timeout` / `TIME_WAIT` 底层核算，并亲手修复 `shelf_configs` 漏写 `rows.Close()` 导致的连接池枯竭雪崩！',
    scenario: {
      title: '【小欢甄选 Day 88】大促上线半小时全站报 `context deadline exceeded`，但自有服务器 MySQL CPU 只有 2%！',
      problem: 'MySQL 完全不忙，却有上千个货架请求全卡在 `db.QueryContext` 干等连接！排查发现货架配置读取函数 `queryFirst` 只读了第 1 行就提前 `return`，忘了 `defer rows.Close()`——全部 4 条连接被永久占死，剩下 26 个并发请求全部超时雪崩！',
      impact: '在 Go `database/sql` 中，只有把 `*sql.Rows` 读完 EOF 或显式 `rows.Close()`，连接才会归还池中；而在自有服务器上，如果 Go 端没设 `MaxOpenConns` 上限，高并发慢 SQL 瞬间就会把 MySQL `max_connections` 和 Linux 文件描述符 `ulimit -n` 双双打爆！'
    },
    commands: [
      { cmd: 'db.SetMaxOpenConns(20); db.SetMaxIdleConns(20)', desc: '单 Go 实例连接池上限与常驻热连接数（避免频繁 TCP 握手）' },
      { cmd: 'db.SetConnMaxLifetime(3 * time.Minute)', desc: '严格小于 MySQL wait_timeout 与负载均衡空闲超时，杜绝僵尸半开连接' },
      { cmd: "SHOW VARIABLES LIKE 'max_connections'; SHOW STATUS LIKE 'Threads_connected'", desc: '自有服务器实时核对最大连接上限与当前活跃连接水位' },
      { cmd: 'ulimit -n  # Linux 检查进程最大文件描述符（MySQL 建议 >= 65535）', desc: '每个 MySQL 连接与每张打开的 .ibd 表都会消耗 Linux FD' }
    ],
    body: `### 1. Go \`database/sql\` 四个参数的黄金配比

| 参数 | 默认值（极危险！） | 生产推荐策略 |
| --- | --- | --- |
| \`SetMaxOpenConns\` | **0（无上限！）** | 按实例配额设 16~64，确保「所有 Go 实例总连接数 < MySQL \`max_connections\` × 0.8」 |
| \`SetMaxIdleConns\` | **2（过小，疯狂建连拆连！）** | 建议设为 \`MaxOpenConns\` 的 50%~100%，减少高频 TCP 建连与 \`TIME_WAIT\` |
| \`SetConnMaxLifetime\` | **0（永不过期）** | 设为 **3~5 分钟**（严格小于 MySQL \`wait_timeout\`），防 \`invalid connection / EOF\` |
| \`SetConnMaxIdleTime\` | **0（永不回收空闲）** | 设为 **1~3 分钟**，流量回落后平滑归还闲置连接 |

### 2. 自有 Linux 服务器部署必查的 4 个底层连接指标

当你把 小欢甄选 货架后端部署到自己的 Linux 服务器时，连接层是一个“Go 池 → TCP 内核 → MySQL 线程池”的端到端管道：
1. **\`max_connections\` 与内存账本**：MySQL 每增加 1 条活跃连接，都会独享线程栈 + \`sort_buffer_size\` + \`join_buffer_size\` + \`read_buffer_size\`（通常数 MB）。一台 8GB 内存的服务器如果无脑设 \`max_connections = 5000\`，并发一高直接触发 **Linux OOM Killer 把 \`mysqld\` 杀掉**！一般 8G/16G 机器设 \`500~1500\` 足矣；
2. **Linux 文件描述符 \`ulimit -n\` / \`open_files_limit\`**：每条 TCP 连接和每个打开的 \`.ibd\` 文件都占用 1 个 FD，systemd 里务必配 \`LimitNOFILE=65535\`；
3. **短连接 \`TIME_WAIT\` 风暴**：如果 \`SetMaxIdleConns\` 保持默认 2，高峰每秒拆建上百条 TCP 连接，瞬间塞满本机临时端口（\`ip_local_port_range\`）；把 \`MaxIdleConns\` 调大即可复用长连接彻底消除；
4. **Prometheus 监控 \`db.Stats()\`**：紧盯 \`InUse\`、\`WaitCount\`、\`WaitDuration\`——一旦 \`InUse == MaxOpenConns\` 且 \`WaitCount\` 飙升，99% 是慢 SQL 阻塞或代码漏写 \`rows.Close()\`！`,
    pitfalls: [
      {
        wrong: '不设置 `SetMaxIdleConns`，沿用 Go 默认值 `2`，而把 `MaxOpenConns` 设成 `100`。',
        right: '每次并发回落，98 条连接立刻被销毁；下一波流量一来又疯狂重新建连握手，在自有服务器上造成严重延迟抖动与 `TIME_WAIT` 堆积！'
      },
      {
        wrong: '在 `for` 循环体内写 `defer rows.Close()`。',
        right: '`defer` 在函数结束时才执行！在循环里写 `defer rows.Close()` 会把每次迭代的连接全攥在手里直到函数退出，瞬间耗尽连接池！应提取子函数或显式在循环末尾 `rows.Close()`。'
      }
    ],
    comparison: [
      { name: '不设上限（默认 MaxOpen=0）', strength: '看似不排队', cost: '慢 SQL 瞬间把自有服务器 MySQL max_connections 和内存打爆触发 OOM' },
      { name: '有界连接池 + 严格 Close + 超时 context', strength: '可控排队、平滑复用长连接、保护数据库稳态吞吐', cost: '需要结合 WaitCount 监控和 context 超时做好快速失败' }
    ],
    references: [
      { title: 'Go Standard Library · database/sql.DB.SetMaxOpenConns', note: 'Go 官方连接池四参数与 DBStats 文档', url: 'https://pkg.go.dev/database/sql#DB.SetMaxOpenConns' }
    ],
    imports: ['sync', 'sync/atomic', 'time'],
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE shelf_configs (k VARCHAR(32) PRIMARY KEY, v VARCHAR(64) NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE pool_audit (id INT PRIMARY KEY, ok_cnt INT NOT NULL, fail_cnt INT NOT NULL, leaked_in_use INT NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO shelf_configs VALUES ('home_banner', 'double11_live'), ('region_mode', 'cn-east');
\t\`)
\tif err != nil { return err }

\tdb.SetMaxOpenConns(4)
\tdb.SetMaxIdleConns(4)
\tdb.SetConnMaxLifetime(3 * time.Minute)
\tdb.SetConnMaxIdleTime(time.Minute)

\tqueryFirst := func(qctx context.Context) (string, error) {
\t\trows, err := db.QueryContext(qctx, "SELECT v FROM shelf_configs ORDER BY k")
\t\tif err != nil { return "", err }
\t\tdefer rows.Close() // 即使只读第一行就提前返回，也必须归还连接！
\t\tif rows.Next() {
\t\t\tvar v string
\t\t\tif err := rows.Scan(&v); err != nil { return "", err }
\t\t\treturn v, nil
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
\t\t\tif _, err := queryFirst(qctx); err != nil { atomic.AddInt64(&failCnt, 1) } else { atomic.AddInt64(&okCnt, 1) }
\t\t}()
\t}
\twg.Wait()
\tstats := db.Stats()
\t_, err = db.ExecContext(ctx, "INSERT INTO pool_audit VALUES (1, ?, ?, ?)", okCnt, failCnt, stats.InUse)
\tfmt.Printf("30 并发读取货架配置 -> 成功=%d, 失败=%d, 结束后 InUse=%d, Open=%d, WaitCount=%d\\n", okCnt, failCnt, stats.InUse, stats.OpenConnections, stats.WaitCount)
\treturn err`,
    challenge: `\t// 故障复现：在 MaxOpenConns=4 下并发跑 30 次货架配置读取 queryFirst（每次只取 2 行里的第 1 行就早退）。
\t// 因为漏写了 defer rows.Close()，前 4 个请求永久霸占了全部 4 条连接，剩下 26 个请求全部超时雪崩！
\t// 请修复连接泄漏并合理配置空闲连接与生命周期，让 30 次并发全部成功且结束后 InUse == 0。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE shelf_configs (k VARCHAR(32) PRIMARY KEY, v VARCHAR(64) NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE pool_audit (id INT PRIMARY KEY, ok_cnt INT NOT NULL, fail_cnt INT NOT NULL, leaked_in_use INT NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO shelf_configs VALUES ('home_banner', 'double11_live'), ('region_mode', 'cn-east');
\t\`)
\tif err != nil { return err }

\tdb.SetMaxOpenConns(4)
\tdb.SetMaxIdleConns(4)

\tqueryFirst := func(qctx context.Context) (string, error) {
\t\trows, err := db.QueryContext(qctx, "SELECT v FROM shelf_configs ORDER BY k")
\t\tif err != nil { return "", err }
\t\t// Bug: 只读了第 1 行就 return，没把第 2 行读完也没调用 rows.Close()，连接永久泄漏！
\t\tif rows.Next() {
\t\t\tvar v string
\t\t\tif err := rows.Scan(&v); err != nil { return "", err }
\t\t\treturn v, nil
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
\t\t\tif _, err := queryFirst(qctx); err != nil { atomic.AddInt64(&failCnt, 1) } else { atomic.AddInt64(&okCnt, 1) }
\t\t}()
\t}
\twg.Wait()
\tstats := db.Stats()
\tfmt.Printf("当前结果 -> 成功=%d/30, 超时失败=%d, 泄漏占用 InUse=%d\\n", okCnt, failCnt, stats.InUse)
\tdb.SetMaxOpenConns(8)
\t_, err = db.ExecContext(ctx, "INSERT INTO pool_audit VALUES (1, ?, ?, ?)", okCnt, failCnt, stats.InUse)
\treturn err`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE shelf_configs (k VARCHAR(32) PRIMARY KEY, v VARCHAR(64) NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE pool_audit (id INT PRIMARY KEY, ok_cnt INT NOT NULL, fail_cnt INT NOT NULL, leaked_in_use INT NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO shelf_configs VALUES ('home_banner', 'double11_live'), ('region_mode', 'cn-east');
\t\`)
\tif err != nil { return err }

\tdb.SetMaxOpenConns(4)
\tdb.SetMaxIdleConns(4)
\tdb.SetConnMaxLifetime(3 * time.Minute)
\tdb.SetConnMaxIdleTime(time.Minute)

\tqueryFirst := func(qctx context.Context) (string, error) {
\t\trows, err := db.QueryContext(qctx, "SELECT v FROM shelf_configs ORDER BY k")
\t\tif err != nil { return "", err }
\t\tdefer rows.Close()
\t\tif rows.Next() {
\t\t\tvar v string
\t\t\tif err := rows.Scan(&v); err != nil { return "", err }
\t\t\treturn v, nil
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
\t\t\tif _, err := queryFirst(qctx); err != nil { atomic.AddInt64(&failCnt, 1) } else { atomic.AddInt64(&okCnt, 1) }
\t\t}()
\t}
\twg.Wait()
\tstats := db.Stats()
\t_, err = db.ExecContext(ctx, "INSERT INTO pool_audit VALUES (1, ?, ?, ?)", okCnt, failCnt, stats.InUse)
\tfmt.Printf("修复后结果 -> 成功=%d/30, 失败=%d, InUse=%d\\n", okCnt, failCnt, stats.InUse)
\treturn err`,
    verify: `var okCnt, failCnt, leaked int
err := db.QueryRowContext(ctx, "SELECT ok_cnt, fail_cnt, leaked_in_use FROM pool_audit WHERE id = 1").Scan(&okCnt, &failCnt, &leaked)
expect("30 次并发货架配置查询 100% 成功、0 超时", err == nil && okCnt == 30 && failCnt == 0, fmt.Sprintf("ok=%d fail=%d", okCnt, failCnt))
expect("查询结束后连接全部归还池中（InUse == 0）", err == nil && leaked == 0, fmt.Sprintf("in_use=%d", leaked))`,
    task: '修复 `queryFirst` 中忘记 `defer rows.Close()` 造成的连接泄漏（并配置 `SetConnMaxLifetime` / `SetConnMaxIdleTime`），让 4 条连接稳健支撑 30 次并发查询全部成功且结束后 `InUse == 0`。',
    hints: [
      '在 `if err != nil { return "", err }` 紧接着下一行加上 `defer rows.Close()`。',
      '同时补上 `db.SetConnMaxLifetime(3 * time.Minute)` 与 `db.SetConnMaxIdleTime(time.Minute)`。'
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
    shortTitle: 'Day 92：CQRS 货架读宽表同步与零停机加列',
    title: '成熟货架读写分离终极解：Outbox 投影宽表 & Expand-Contract',
    minutes: 25,
    kind: '真实实验',
    goal: '补齐成熟 C 端货架最后一块架构拼图：① B 端范式写库（`spus` + `skus`）同事务写 `outbox_events`，后台 Relay 用 `SKIP LOCKED` 异步投影构建极速 C 端读宽表 `shelf_cards_read`（CQRS）；② 演练 `ALGORITHM=INSTANT` 零停机给 `spus` 扩展 `display_badge` 新列！',
    scenario: {
      title: '【小欢甄选 Day 92】C 端刷货架实时 JOIN 6 张表撑不住大促 QPS；线上直接改列名又让滚动发版老节点全线报错！',
      problem: 'C 端刷货架的读流量是 B 端改品的 **1,000 倍**！每次刷首页都实时 `JOIN` `shelves + shelf_items + spus + skus + categories` 会把主库 CPU 打爆；但如果直接在 Go 里改完 `skus` 再手动更新 `shelf_cards_read` 读宽表或发 MQ，进程中途一崩溃就会造成“商品涨价了，货架列表还展示老价格”的双写撕裂！同时大促要给 `spus` 扩充 `display_badge` 营销角标，直接 `ALTER CHANGE` 会瞬间炸毁正在滚动发布的旧版 Go 实例！',
      impact: '成熟大厂货架的标准解法就是 **CQRS + Transactional Outbox**（B 端只管写干净的范式主表 + 同事务记发件箱，异步 Relay/CDC 投影成单表无 JOIN 的 `shelf_cards_read` 读宽表和 Redis/ES），配合 **Expand-Contract 四步法** 实现零停机 Schema 演进！'
    },
    commands: [
      { cmd: 'ALTER TABLE spus ADD COLUMN display_badge VARCHAR(32) NULL, ALGORITHM=INSTANT', desc: 'MySQL 8 INSTANT DDL 毫秒级在线加列，零数据拷贝不阻塞大促读写' },
      { cmd: 'UPDATE spus SET display_badge = legacy_tag WHERE display_badge IS NULL LIMIT 500', desc: 'Expand-Contract 分批回填历史行，严格控制行锁与主从复制延迟' },
      { cmd: "INSERT INTO outbox_events(aggregate_id, topic, status) VALUES (?, 'spu.card.refresh', 'pending')", desc: '业务更新与发件箱同事务原子落库，绝不出现“改了价却没刷新货架宽表”' },
      { cmd: 'INSERT INTO shelf_cards_read(...) VALUES (...) AS new_row ON DUPLICATE KEY UPDATE ...', desc: 'Relay 消费 Outbox 幂等投影更新 C 端单表读宽表（零 JOIN 扛超高 QPS）' }
    ],
    body: `### 1. 模块关键设计：为什么成熟 C 端货架必须做「B 端范式写库 → C 端宽表读模型（CQRS）」？

回到你在第 1 阶段建好的规范化表（\`spus\`、\`skus\`、\`shelves\`、\`shelf_items\`）：
- **B 端写路径（Command 侧）**：追求**数据唯一真相、零冗余、强事务一致性**——所以必须拆成规范的 3NF 多表；
- **C 端读路径（Query 侧）**：追求**极低延迟、超高 QPS、单表无 JOIN 覆盖扫描**——所以我们专门投影出一张反范式的 **\`shelf_cards_read\`（C 端货架读宽表）**，预先算好每款 SPU 的 \`title, display_badge, min_price_cents, total_stock\`！C 端刷货架只需要**查 1 张表**（甚至直接进 Redis / Elasticsearch）！

### 2. 如何保证主表和 \`shelf_cards_read\` 宽表绝不撕裂？Transactional Outbox！

1. **同库同事务写业务表 + \`outbox_events\` 表**：运营改价/改标题/调库存时，在同一笔 MySQL ACID 事务里写入一条 \`outbox_events(aggregate_id=spu_id, topic='spu.card.refresh', status='pending')\`；
2. **后台 Relay（或 Debezium 监听 Binlog CDC）异步投影**：Worker 用 \`SELECT ... WHERE status='pending' ORDER BY id LIMIT 10 FOR UPDATE SKIP LOCKED\` 拉取待刷新事件，聚合最新 \`spus + skus\` 数据幂等 Upsert 进 \`shelf_cards_read\`，再标记 \`status='sent'\`！
3. **最终一致 + 零丢消息**：即使 Relay 崩溃重启，未标 \`sent\` 的事件会自动重跑，Upsert 天然幂等！

### 3. Expand-Contract 零停机 Schema 演进（四步法）

自有服务器跑多实例滚动发布时，新旧 Go 代码会并存几分钟，**绝对禁止直接删列或 \`CHANGE\` 改列名**！标准流程：
1. **Expand（扩展）**：\`ALTER TABLE spus ADD COLUMN display_badge VARCHAR(32) NULL, ALGORITHM=INSTANT\`（只改数据字典元数据，毫秒级不锁表，旧代码完全无感）；
2. **Dual-Write + Backfill（双写 + 分批回填）**：新版本同时写旧列 \`legacy_tag\` 和新列 \`display_badge\`，后台脚本按主键每批 \`LIMIT 500\` 回填历史行；
3. **Switch Read（切读）**：确认全表 \`display_badge IS NULL\` 为 0 后，全面切读新列；
4. **Contract（收缩）**：确认旧版本全部下线后，择低峰期安全清理旧列（超大表可配合 \`gh-ost\` / \`pt-online-schema-change\`）。

> **进入终极毕业阶段预告**：至此，一套真正成熟的 C 端货架后端全部 6 大阶段能力你已逐一亲手打通！接下来进入 **Day 100 终极毕业双实战**，把所有模块拼成可上线的 小欢甄选 交易与检索引擎！`,
    pitfalls: [
      {
        wrong: '在更新 SKU 价格的数据库事务里面直接同步调用 Kafka 或 HTTP 刷新 ES/缓存。',
        right: 'MQ/ES 发出去就无法随 DB 回滚，且网络抖动 5 秒会把数据库连接和 SKU 行锁死锁 5 秒！永远写本地 `outbox_events` 异步投影。'
      },
      {
        wrong: '回填千万级大表新列时，一条 `UPDATE spus SET display_badge = legacy_tag` 不带 `WHERE` 和 `LIMIT` 直接全表锁死。',
        right: '全表无批 UPDATE 会锁全表行、产生 GB 级 Undo 并引发严重主从延迟！必须按主键区间每批 500~2000 行小事务渐进回填。'
      }
    ],
    comparison: [
      { name: 'C 端实时 5 表 JOIN 查货架', strength: '绝对强一致，无需同步链路', cost: '大促高 QPS 下主库 CPU 迅速被打爆，扩展性受限' },
      { name: 'B 端范式写 + Outbox → shelf_cards_read 读宽表', strength: 'C 端单表零 JOIN 毫秒响应，天然可平滑扩展到 Redis/ES，且本地 ACID 保证事件不丢', cost: '存在毫秒~秒级最终一致延迟（下单支付前仍须回源查 skus 强一致！）' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · InnoDB Online DDL Operations (ALGORITHM=INSTANT)', note: '官方在线加列与 ALGORITHM=INSTANT/INPLACE 支持矩阵', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-online-ddl-operations.html' }
    ],
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE spus (id BIGINT AUTO_INCREMENT PRIMARY KEY, title VARCHAR(64) NOT NULL, legacy_tag VARCHAR(32) NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE skus (id BIGINT AUTO_INCREMENT PRIMARY KEY, spu_id BIGINT NOT NULL, price_cents INT NOT NULL, stock INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE shelf_cards_read (spu_id BIGINT PRIMARY KEY, title VARCHAR(64) NOT NULL, display_badge VARCHAR(32) NOT NULL, min_price_cents INT NOT NULL, total_stock INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE outbox_events (
\t\t\tid BIGINT AUTO_INCREMENT PRIMARY KEY,
\t\t\taggregate_id BIGINT NOT NULL,
\t\t\ttopic VARCHAR(64) NOT NULL,
\t\t\tstatus VARCHAR(16) NOT NULL DEFAULT 'pending',
\t\t\tKEY idx_status_id (status, id)
\t\t) ENGINE=InnoDB;
\t\tINSERT INTO spus(id, title, legacy_tag) VALUES (101, '小欢甄选旗舰耳机 Pro', '热卖'), (102, '小欢甄选机械键盘', '新品');
\t\tINSERT INTO skus(spu_id, price_cents, stock) VALUES (101, 29900, 30), (101, 39900, 20), (102, 59900, 15);
\t\`)
\tif err != nil { return err }

\t// 1) Expand-Contract：ALGORITHM=INSTANT 毫秒扩展 display_badge 并回填历史行
\tif _, err := db.ExecContext(ctx, "ALTER TABLE spus ADD COLUMN display_badge VARCHAR(32) NULL, ALGORITHM=INSTANT"); err != nil { return err }
\tif _, err := db.ExecContext(ctx, "UPDATE spus SET display_badge = legacy_tag WHERE display_badge IS NULL"); err != nil { return err }

\t// 2) B 端改价 + 同事务写 Outbox 事件（绝不出现改价却忘刷 C 端宽表！）
\ttx, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tif _, err := tx.ExecContext(ctx, "UPDATE skus SET price_cents = 25900 WHERE spu_id = 101 AND price_cents = 29900"); err != nil { _ = tx.Rollback(); return err }
\tif _, err := tx.ExecContext(ctx, "INSERT INTO outbox_events(aggregate_id, topic, status) VALUES (101, 'spu.card.refresh', 'pending')"); err != nil { _ = tx.Rollback(); return err }
\tif err := tx.Commit(); err != nil { return err }

\t// 3) Outbox Relay 异步消费并幂等投影到 C 端货架读宽表 shelf_cards_read
\trelayTx, _ := db.BeginTx(ctx, nil)
\tvar evtID, spuID int64
\tif err := relayTx.QueryRowContext(ctx, "SELECT id, aggregate_id FROM outbox_events WHERE status = 'pending' ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED").Scan(&evtID, &spuID); err == nil {
\t\tvar title, badge string
\t\tvar minPrice, totalStock int
\t\tif err := relayTx.QueryRowContext(ctx, \`
\t\t\tSELECT s.title, COALESCE(s.display_badge, s.legacy_tag), COALESCE(MIN(k.price_cents), 0), COALESCE(SUM(k.stock), 0)
\t\t\tFROM spus s LEFT JOIN skus k ON k.spu_id = s.id WHERE s.id = ? GROUP BY s.id
\t\t\`, spuID).Scan(&title, &badge, &minPrice, &totalStock); err != nil { _ = relayTx.Rollback(); return err }
\t\tif _, err := relayTx.ExecContext(ctx, \`
\t\t\tINSERT INTO shelf_cards_read(spu_id, title, display_badge, min_price_cents, total_stock)
\t\t\tVALUES (?, ?, ?, ?, ?) AS new_row
\t\t\tON DUPLICATE KEY UPDATE
\t\t\t\ttitle = new_row.title,
\t\t\t\tdisplay_badge = new_row.display_badge,
\t\t\t\tmin_price_cents = new_row.min_price_cents,
\t\t\t\ttotal_stock = new_row.total_stock
\t\t\`, spuID, title, badge, minPrice, totalStock); err != nil { _ = relayTx.Rollback(); return err }
\t\t_, _ = relayTx.ExecContext(ctx, "UPDATE outbox_events SET status = 'sent' WHERE id = ?", evtID)
\t\t_ = relayTx.Commit()
\t} else {
\t\t_ = relayTx.Rollback()
\t}
\tfmt.Println("完成：零停机扩展 display_badge，并通过 Outbox 异步将 SPU 101 最新价(25900分)/总库存(50)投影到 C 端货架读宽表！")
\treturn nil`,
    challenge: `\t// 故障复现：
\t// 1) 尚未用 Expand-Contract 给 spus 扩展 display_badge 并回填 legacy_tag；
\t// 2) B 端把 SPU 101 调价为 25900 分后，没有同事务写入 outbox_events，也没有投影更新 C 端读宽表 shelf_cards_read！
\t// 请完成零停机加列回填、同事务写 Outbox 并由 Relay 消费投影更新 shelf_cards_read（使 min_price_cents=25900, total_stock=50, display_badge='热卖'）。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE spus (id BIGINT AUTO_INCREMENT PRIMARY KEY, title VARCHAR(64) NOT NULL, legacy_tag VARCHAR(32) NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE skus (id BIGINT AUTO_INCREMENT PRIMARY KEY, spu_id BIGINT NOT NULL, price_cents INT NOT NULL, stock INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE shelf_cards_read (spu_id BIGINT PRIMARY KEY, title VARCHAR(64) NOT NULL, display_badge VARCHAR(32) NOT NULL, min_price_cents INT NOT NULL, total_stock INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE outbox_events (
\t\t\tid BIGINT AUTO_INCREMENT PRIMARY KEY,
\t\t\taggregate_id BIGINT NOT NULL,
\t\t\ttopic VARCHAR(64) NOT NULL,
\t\t\tstatus VARCHAR(16) NOT NULL DEFAULT 'pending',
\t\t\tKEY idx_status_id (status, id)
\t\t) ENGINE=InnoDB;
\t\tINSERT INTO spus(id, title, legacy_tag) VALUES (101, '小欢甄选旗舰耳机 Pro', '热卖'), (102, '小欢甄选机械键盘', '新品');
\t\tINSERT INTO skus(spu_id, price_cents, stock) VALUES (101, 29900, 30), (101, 39900, 20), (102, 59900, 15);
\t\`)
\tif err != nil { return err }

\t// Bug: 只改了 skus 价格，既没扩展 display_badge，也没写 outbox_events 同步 C 端货架读宽表！
\t_, err = db.ExecContext(ctx, "UPDATE skus SET price_cents = 25900 WHERE spu_id = 101 AND price_cents = 29900")
\tif err != nil { return err }
\tfmt.Println("当前未完成零停机加列与 Outbox 宽表投影同步。")
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE spus (id BIGINT AUTO_INCREMENT PRIMARY KEY, title VARCHAR(64) NOT NULL, legacy_tag VARCHAR(32) NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE skus (id BIGINT AUTO_INCREMENT PRIMARY KEY, spu_id BIGINT NOT NULL, price_cents INT NOT NULL, stock INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE shelf_cards_read (spu_id BIGINT PRIMARY KEY, title VARCHAR(64) NOT NULL, display_badge VARCHAR(32) NOT NULL, min_price_cents INT NOT NULL, total_stock INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE outbox_events (
\t\t\tid BIGINT AUTO_INCREMENT PRIMARY KEY,
\t\t\taggregate_id BIGINT NOT NULL,
\t\t\ttopic VARCHAR(64) NOT NULL,
\t\t\tstatus VARCHAR(16) NOT NULL DEFAULT 'pending',
\t\t\tKEY idx_status_id (status, id)
\t\t) ENGINE=InnoDB;
\t\tINSERT INTO spus(id, title, legacy_tag) VALUES (101, '小欢甄选旗舰耳机 Pro', '热卖'), (102, '小欢甄选机械键盘', '新品');
\t\tINSERT INTO skus(spu_id, price_cents, stock) VALUES (101, 29900, 30), (101, 39900, 20), (102, 59900, 15);
\t\`)
\tif err != nil { return err }

\tif _, err := db.ExecContext(ctx, "ALTER TABLE spus ADD COLUMN display_badge VARCHAR(32) NULL, ALGORITHM=INSTANT"); err != nil { return err }
\tif _, err := db.ExecContext(ctx, "UPDATE spus SET display_badge = legacy_tag WHERE display_badge IS NULL"); err != nil { return err }

\ttx, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tif _, err := tx.ExecContext(ctx, "UPDATE skus SET price_cents = 25900 WHERE spu_id = 101 AND price_cents = 29900"); err != nil { _ = tx.Rollback(); return err }
\tif _, err := tx.ExecContext(ctx, "INSERT INTO outbox_events(aggregate_id, topic, status) VALUES (101, 'spu.card.refresh', 'pending')"); err != nil { _ = tx.Rollback(); return err }
\tif err := tx.Commit(); err != nil { return err }

\trelayTx, _ := db.BeginTx(ctx, nil)
\tvar evtID, spuID int64
\tif err := relayTx.QueryRowContext(ctx, "SELECT id, aggregate_id FROM outbox_events WHERE status = 'pending' ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED").Scan(&evtID, &spuID); err == nil {
\t\tvar title, badge string
\t\tvar minPrice, totalStock int
\t\tif err := relayTx.QueryRowContext(ctx, \`
\t\t\tSELECT s.title, COALESCE(s.display_badge, s.legacy_tag), COALESCE(MIN(k.price_cents), 0), COALESCE(SUM(k.stock), 0)
\t\t\tFROM spus s LEFT JOIN skus k ON k.spu_id = s.id WHERE s.id = ? GROUP BY s.id
\t\t\`, spuID).Scan(&title, &badge, &minPrice, &totalStock); err != nil { _ = relayTx.Rollback(); return err }
\t\tif _, err := relayTx.ExecContext(ctx, \`
\t\t\tINSERT INTO shelf_cards_read(spu_id, title, display_badge, min_price_cents, total_stock)
\t\t\tVALUES (?, ?, ?, ?, ?) AS new_row
\t\t\tON DUPLICATE KEY UPDATE
\t\t\t\ttitle = new_row.title,
\t\t\t\tdisplay_badge = new_row.display_badge,
\t\t\t\tmin_price_cents = new_row.min_price_cents,
\t\t\t\ttotal_stock = new_row.total_stock
\t\t\`, spuID, title, badge, minPrice, totalStock); err != nil { _ = relayTx.Rollback(); return err }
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
    task: '① 用 `ALGORITHM=INSTANT` 给 `spus` 在线添加 `display_badge` 并回填 `legacy_tag`；② 在同一事务里更新 `skus` 价格并写 `outbox_events(topic=\'spu.card.refresh\')`；③ 编写 Relay 用 `FOR UPDATE SKIP LOCKED` 消费并幂等投影到 `shelf_cards_read` 读宽表后标为 `sent`。',
    hints: [
      '先执行 `ALTER TABLE spus ADD COLUMN display_badge VARCHAR(32) NULL, ALGORITHM=INSTANT` 和 `UPDATE spus SET display_badge = legacy_tag WHERE display_badge IS NULL`。',
      'Relay 消费时可用 `INSERT INTO shelf_cards_read(...) SELECT ... AS new_row ON DUPLICATE KEY UPDATE ...` 完成幂等投影，并将事件改为 `sent`。'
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
