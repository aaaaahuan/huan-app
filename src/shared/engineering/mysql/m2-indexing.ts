import type { LessonSeed } from '../course';
import {
  BASE_SCHEMA_AFTER_L08,
  BASE_SCHEMA_AFTER_L09,
  BASE_SCHEMA_AFTER_L10,
  BASE_SCHEMA_AFTER_L11,
  BASE_SCHEMA_AFTER_L12
} from './mall-schema';

export const mysqlModule2Indexing: LessonSeed[] = [
  {
    id: 'db-composite-leftmost',
    module: '03 · C 端高并发货架读优化与执行计划',
    tag: '联合索引 · 最左前缀',
    shortTitle: 'Day 25：货架多条件筛选与联合索引列序',
    title: '货架多维筛选提速：skus 联合索引的物理排序、最左前缀与范围截断',
    minutes: 22,
    kind: '真实实验',
    goal: '基于前两阶段建好的 `skus` 表，实现「按类目 + 在售状态 + 价格区间升序」的 C 端货架筛选接口；亲手对比“范围列在前 vs 等值列在前”的执行计划差距，消除多余 `Sort` 文件排序！',
    scenario: {
      title: '【小欢甄选 Day 25】货架“类目 + 在售 + 价格 >= 200 元升序”筛选建了三列索引，还是狂扫几千行并爆出文件排序！',
      problem: 'C 端货架筛选高频执行 `SELECT id, sku_code, price_cents FROM skus WHERE backend_cat_id = 101 AND on_sale = 1 AND price_cents >= 20000 ORDER BY price_cents`。开发在 `skus` 上顺手加了 `(price_cents, backend_cat_id, on_sale)`，结果优化器要么被范围列截断、要么触发全区间扫描 + 额外 `Sort` 文件排序！',
      impact: '把范围条件（`price_cents >= ...`）放在联合索引第一位，就像先按价格、再按类目装订的目录——200 元以上的所有类目混杂在一起完全无序，InnoDB 只能翻完所有高价商品再逐行筛选！'
    },
    deliverable: {
      inherited: '阶段 02 建成的 8 张表（含冷热拆表后的 `spus` + `spu_details` 与 `skus`）',
      items: [
        { action: 'index', target: 'ALTER TABLE skus ADD KEY idx_cat_sale_price', detail: '调整为黄金列序 (backend_cat_id, on_sale, price_cents)：等值列在前，范围/排序列在后' },
        { action: 'service', target: 'filterSKUsByPrice', detail: 'Go 服务：货架多条件筛选与价格升序分页查询' }
      ],
      serviceOutput: 'ShelfService.FilterSKUsByPrice(catID, minPriceCents)：三列全部命中范围定位且零文件排序',
      verificationGoal: '6000 SKU 下 EXPLAIN FORMAT=TREE 命中 idx_cat_sale_price，无 Sort 算子与 Table scan',
      mallTables: ['spus', 'skus', 'categories', 'category_mappings', 'shelves', 'shelf_items', 'spu_drafts', 'spu_details']
    },
    commands: [
      { cmd: 'ALTER TABLE skus ADD KEY idx_cat_sale_price (backend_cat_id, on_sale, price_cents)', desc: '等值列在前、范围/排序列在后的黄金联合索引顺序' },
      { cmd: 'EXPLAIN FORMAT=TREE SELECT ...', desc: '看清三列是否全部命中索引以及是否消除了 Sort 算子' },
      { cmd: 'SHOW INDEX FROM skus', desc: '查看索引列序 Seq_in_index 与基数 Cardinality' }
    ],
    body: `### 承接阶段 02：从“单列查一个 SKU”进化到“C 端货架多条件组合筛选”

第 7 节我们用 \`uk_sku_code\` 搞定了按编码查单品。但到 **Day 25**，买家逛「智能手机馆」时不会输条码，而是勾选多个筛选项：\`WHERE backend_cat_id = 101 AND on_sale = 1 AND price_cents >= 20000 ORDER BY price_cents\`。

很多同学建索引时容易直接给 3 个字段按随机顺序建一个联合索引——结果建完依然满屏扫描、还触发了 \`Sort\` 文件排序！今天把底层排法一次画清楚。

---

### 1. 先建立直觉：联合索引就像“先按区、再按街道、再按门牌号”排好的通讯录

联合索引 \`(backend_cat_id, on_sale, price_cents)\` **不是建 3 棵独立的树**，而是把 3 个字段拼成一组元组，在**同一棵 B+Tree 叶子上严格按“第 1 列 → 第 2 列 → 第 3 列”顺序排好**：

| 索引叶子节点里存的顺序 \`(cat, on_sale, price_cents)\` | 查 \`cat=101 AND on_sale=1 AND price_cents>=20000\` 的扫描路径 |
| --- | --- |
| \`(100, 1, 59900)\` | 二分查找直接跳过前面所有 \`cat=100\` |
| \`(101, 0, 29900)\` | \`101\` 内部先按 \`on_sale\` 排，\`0\` 在前直接跳过 |
| **\`(101, 1, 20000)\`** ← **空降起点！** | 等值锁死 \`101 + 1\` 后，\`price_cents\` **在这个极小连续段里天然严格递增！** |
| **\`(101, 1, 25900)\`** ← 顺链读 | 顺着叶子链表往下读就行，**连 \`ORDER BY price_cents\` 的文件排序都被直接消灭了！** |
| \`(102, 1, 12900)\` | 一出 \`101\` 区间立刻停止！ |

---

### 2. 对比错误列序：为什么把 \`price_cents\`（范围列）放第一位会彻底翻车？

再看错误索引 \`(price_cents, backend_cat_id, on_sale)\` 的叶子顺序长什么样：

| \`price_cents\` | \`backend_cat_id\` | \`on_sale\` | 问题出在哪？ |
| --- | --- | --- | --- |
| \`20000\` | \`105\` | \`1\` | 价格 >= 20000 后，第 2 列 \`105, 101, 103...\` 完全跳着分布！ |
| \`20050\` | \`101\` | \`0\` | **\`backend_cat_id\` 全局无序**，最左前缀在第一列就被范围条件截断！ |
| \`20100\` | \`101\` | \`1\` | MySQL 被迫把 \`>= 20000\` 的所有类目行全翻出来再逐行过滤！ |

这就是大名鼎鼎的**联合索引黄金铁律**：
1. **最左前缀原则**：查询必须像走楼梯一样从第 1 列起步，跳过第 1 列直接查 \`on_sale = 1\` 就用不上这棵树；
2. **等值列（\`=\`）放前面，范围列 / 排序列（\`>=\`, \`<\`, \`BETWEEN\`, \`ORDER BY\`）放最后！** —— 不要只背“区分度高的放最前”，哪怕价格区分度高，它是范围条件，一放最前照样截断后续列！

---

### 3. 进阶验证手艺：怎么用 \`key_len\` 一眼看出 SQL 用上了几列？

执行 \`EXPLAIN SELECT ...\` 时有个 \`key_len\` 列能帮你精准验真。以本节三列全 \`NOT NULL\` 算：
- \`backend_cat_id\`（\`INT UNSIGNED\`）：占 **4 字节**
- \`on_sale\`（\`TINYINT UNSIGNED\`）：占 **1 字节**
- \`price_cents\`（\`BIGINT UNSIGNED\`）：占 **8 字节**

如果 \`key_len = 4\`，说明只用到第 1 列就断了；\`key_len = 5\` 说明前 2 列生效；只有看到 \`key_len = 13\`（\`4 + 1 + 8\`），或者在 \`EXPLAIN FORMAT=TREE\` 里看到 \`Index range scan ... without Sort\`，才算真正三列全中！

> **下一步演进预告**：联合索引让扫描范围缩到了精准区间，但运营后台统计“某类目总库存”时依然要拿主键回表翻聚簇正文页！**第 10 节（Day 27）** 我们直接升级这条联合索引，用**覆盖索引**实现“只看目录、零回表”！`,
    pitfalls: [
      {
        wrong: '为 `(a)`, `(a, b)`, `(a, b, c)` 分别建 3 个索引，以为越多越快。',
        right: '`(a, b, c)` 天然包含 `(a)` 和 `(a, b)` 的最左前缀能力！冗余索引只会拖慢写入并挤占 Buffer Pool。'
      },
      {
        wrong: '只背“区分度高的列放最前面”，无视范围条件。',
        right: '正确铁律是：**等值列在前，范围/排序列在后**；高区分度范围列放首位照样截断后面的等值列！'
      }
    ],
    comparison: [
      { name: '范围列在前 (price_cents, backend_cat_id, on_sale)', strength: '只适合全站按价格区间导数', cost: '带类目/状态过滤时在第一列截断，触发全区间扫描与 Sort' },
      { name: '等值列在前 (backend_cat_id, on_sale, price_cents)', strength: '三列全部命中范围定位，并顺手消除 ORDER BY price_cents 排序', cost: '不带 backend_cat_id 时无法直接走最左前缀' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · Multiple-Column Indexes', note: '官方多列索引最左前缀规则详解', url: 'https://dev.mysql.com/doc/refman/8.4/en/multiple-column-indexes.html' },
      { title: 'MySQL 8.4 Manual · EXPLAIN Output Format (key_len)', note: '利用 key_len 精准计算生效索引列数', url: 'https://dev.mysql.com/doc/refman/8.4/en/explain-output.html' }
    ],
    baseSchema: BASE_SCHEMA_AFTER_L08,
    imports: ['strings'],
    example: `\t// 1) 为继承的 skus 表添加黄金列序联合索引 (backend_cat_id, on_sale, price_cents)
\t_, err := db.ExecContext(ctx, "ALTER TABLE skus ADD KEY idx_cat_sale_price (backend_cat_id, on_sale, price_cents)")
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, backend_cat_id, sku_code, price_cents, stock, on_sale) VALUES (?, ?, ?, ?, 20, ?)")
\tfor i := 0; i < 6000; i++ {
\t\tif _, err := stmt.ExecContext(ctx, i%300+1, 101+i%20, fmt.Sprintf("SKU-%05d", i+1), 5000+int64(i%400)*100, (i/20)%2); err != nil { return err }
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE skus")

\tvar plan string
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE SELECT id, sku_code, price_cents FROM skus WHERE backend_cat_id = 101 AND on_sale = 1 AND price_cents >= 20000 ORDER BY price_cents").Scan(&plan)
\tfmt.Println("正确列序 (backend_cat_id, on_sale, price_cents) 执行计划:")
\tfmt.Println(strings.TrimSpace(plan))
\treturn nil`,
    challenge: `\t// 故障复现：索引建成了 (price_cents, backend_cat_id, on_sale)，把范围列 price_cents 放在第一位导致后续两列被截断！
\t// 请改为正确的黄金列序：KEY idx_cat_sale_price (backend_cat_id, on_sale, price_cents)。
\t_, err := db.ExecContext(ctx, "ALTER TABLE skus ADD KEY idx_bad_price_first (price_cents, backend_cat_id, on_sale)")
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, backend_cat_id, sku_code, price_cents, stock, on_sale) VALUES (?, ?, ?, ?, 20, ?)")
\tfor i := 0; i < 6000; i++ {
\t\tif _, err := stmt.ExecContext(ctx, i%300+1, 101+i%20, fmt.Sprintf("SKU-%05d", i+1), 5000+int64(i%400)*100, (i/20)%2); err != nil { return err }
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE skus")

\tvar plan string
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE SELECT id, sku_code, price_cents FROM skus WHERE backend_cat_id = 101 AND on_sale = 1 AND price_cents >= 20000 ORDER BY price_cents").Scan(&plan)
\tfmt.Println("当前错误列序执行计划（注意扫描/排序开销）:")
\tfmt.Println(strings.TrimSpace(plan))
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, "ALTER TABLE skus ADD KEY idx_cat_sale_price (backend_cat_id, on_sale, price_cents)")
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, backend_cat_id, sku_code, price_cents, stock, on_sale) VALUES (?, ?, ?, ?, 20, ?)")
\tfor i := 0; i < 6000; i++ {
\t\tif _, err := stmt.ExecContext(ctx, i%300+1, 101+i%20, fmt.Sprintf("SKU-%05d", i+1), 5000+int64(i%400)*100, (i/20)%2); err != nil { return err }
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE skus")

\tvar plan string
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE SELECT id, sku_code, price_cents FROM skus WHERE backend_cat_id = 101 AND on_sale = 1 AND price_cents >= 20000 ORDER BY price_cents").Scan(&plan)
\tfmt.Println("修复后执行计划:")
\tfmt.Println(strings.TrimSpace(plan))
\treturn nil`,
    verify: `var cnt int
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM skus WHERE backend_cat_id = 101 AND on_sale = 1 AND price_cents >= 20000").Scan(&cnt)
expect("多条件筛选命中真实在售 SKU", cnt > 0, fmt.Sprintf("matched=%d", cnt))

var idxCols string
_ = db.QueryRowContext(ctx, "SELECT GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX SEPARATOR ',') FROM information_schema.STATISTICS WHERE TABLE_SCHEMA='lab' AND TABLE_NAME='skus' AND INDEX_NAME='idx_cat_sale_price'").Scan(&idxCols)
expect("已建立正确列序索引 idx_cat_sale_price (backend_cat_id,on_sale,price_cents)", idxCols == "backend_cat_id,on_sale,price_cents", fmt.Sprintf("cols=%q", idxCols))

var tree string
err := db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT id, sku_code, price_cents FROM skus WHERE backend_cat_id = 101 AND on_sale = 1 AND price_cents >= 20000 ORDER BY price_cents").Scan(&tree)
expect("EXPLAIN FORMAT=TREE 命中 idx_cat_sale_price 且无额外 Sort 文件排序", err == nil && strings.Contains(tree, "idx_cat_sale_price") && !strings.Contains(tree, "Sort:"), strings.TrimSpace(tree))`,
    task: '修正 `skus` 表的联合索引列序：建立 `idx_cat_sale_price (backend_cat_id, on_sale, price_cents)`（等值列在前、范围/排序列在后），使筛选 SQL 全部命中该索引且彻底消除 `Sort:` 文件排序。',
    hints: [
      '把 `ADD KEY idx_bad_price_first (price_cents, backend_cat_id, on_sale)` 改为 `ADD KEY idx_cat_sale_price (backend_cat_id, on_sale, price_cents)`。',
      '等值固定 `(backend_cat_id, on_sale)` 后，`price_cents` 在区间内天然有序，直接省掉 `ORDER BY price_cents` 排序！'
    ],
    question: '表上有联合索引 `(a, b, c)`，执行 `WHERE a = 1 AND b > 10 AND c = 5` 时，下列关于 B+Tree 检索的说法哪项最准确？',
    options: [
      '三列都无法使用索引，直接全表扫描',
      'B+Tree 可利用 `a` 和 `b` 定位范围区间，但无法用 `c` 做树上二分（InnoDB 会在引擎层借助 ICP 过滤 `c = 5` 减少回表）',
      'MySQL 会自动把索引重排成 `(a, c, b)`',
      '只有 `a` 生效，`b` 和 `c` 都要在 Server 层过滤'
    ],
    answer: 1,
    explanation: '在 `a = 1 AND b > 10` 区间内，`b` 有序可走范围扫描，但 `c` 在不同的 `b` 下不再全局有序；好在 `c` 就在索引叶子节点里，InnoDB 索引下推（ICP）可直接在引擎层过滤 `c = 5` 减少无效回表。',
    source: 'MySQL 8.4 Reference Manual - Multiple-Column Indexes'
  },
  {
    id: 'db-covering-icp',
    module: '03 · C 端高并发货架读优化与执行计划',
    tag: '覆盖索引 · ICP',
    shortTitle: 'Day 27：升级覆盖索引消灭货架统计回表',
    title: '回头升级 skus 联合索引：覆盖索引（Covering Index）与索引下推（ICP）',
    minutes: 20,
    kind: '真实实验',
    goal: '延续第 9 节刚建的 `idx_cat_sale_price`：当运营后台统计类目在售 SKU 数与总库存 `SELECT COUNT(*), SUM(stock)` 时，发现它还要回表翻 250 次包含长文本 `spec_desc` 的数据页！本节将索引升级为覆盖索引 `(backend_cat_id, on_sale, price_cents, stock)` 实现零回表！',
    scenario: {
      title: '【小欢甄选 Day 27】运营看板统计某个类目的在售单品数与总库存，250 个 SKU 竟要回表跳读 250 次！',
      problem: '第 9 节建的 `idx_cat_sale_price (backend_cat_id, on_sale, price_cents)` 加速了价格筛选，但运营后台高频统计 `SELECT COUNT(*), SUM(stock) FROM skus WHERE backend_cat_id = 101 AND on_sale = 1` 时，`stock` 并不在索引目录里，InnoDB 只能回表翻 250 次聚簇页（顺带把 250B `spec_desc` 和 JSON 全拖进内存）！',
      impact: '把 4 字节的 `stock` 追加到联合索引末尾升级成 `(backend_cat_id, on_sale, price_cents, stock)` 并删掉旧索引（零冗余！），既继续支撑第 9 节的价格筛选，又让看板统计在目录页里一扫而过、**零回表**！'
    },
    deliverable: {
      inherited: '已建成 8 张表（其中 `skus` 带有 `idx_cat_sale_price`）',
      items: [
        { action: 'index', target: '重构升级 skus 联合索引', detail: 'DROP idx_cat_sale_price，升级为覆盖索引 idx_cat_sale_price_stock (backend_cat_id, on_sale, price_cents, stock)' },
        { action: 'service', target: 'summarizeCategoryStock', detail: 'Go 服务：零回表汇总类目在售 SKU 数量与总库存' }
      ],
      serviceOutput: 'CatalogService.SummarizeCategoryStock(catID)：EXPLAIN 命中 Covering index lookup（零回表）',
      verificationGoal: '精准统计类目 101 在售 250 个 SKU 总库存，EXPLAIN FORMAT=TREE 显示 Covering index',
      mallTables: ['spus', 'skus', 'categories', 'category_mappings', 'shelves', 'shelf_items', 'spu_drafts', 'spu_details']
    },
    commands: [
      { cmd: 'ALTER TABLE skus DROP INDEX idx_cat_sale_price, ADD KEY idx_cat_sale_price_stock (backend_cat_id, on_sale, price_cents, stock)', desc: '把高频聚合列 stock 追加到联合索引末尾升级覆盖索引，同时不留冗余索引' },
      { cmd: 'EXPLAIN FORMAT=TREE SELECT ... -- Covering index lookup', desc: '确认完全命中覆盖索引，零回表读取聚簇页' },
      { cmd: 'EXPLAIN ... -- Using index condition', desc: '表示触发了索引下推（ICP），引擎层提前过滤减少回表' }
    ],
    body: `### 承接第 9 节：同一份数据表，怎么让目录既管筛选、又让统计“零回表”？

第 9 节我们建了 \`idx_cat_sale_price (backend_cat_id, on_sale, price_cents)\`。第二天运营后台跑了一个高频看板统计 SQL：

\`\`\`sql
SELECT COUNT(*), SUM(stock)
FROM skus
WHERE backend_cat_id = 101 AND on_sale = 1;
\`\`\`

明明用上了第 9 节的联合索引，为什么还是跳出 250 次随机 I/O？因为**这棵目录树的叶子节点里没抄写 \`stock\`！**

---

### 1. 用两幅目录对比看透「普通回表」 vs 「覆盖索引（Covering Index）」

回顾第 7 节的新华字典类比：二级索引叶子里除了自己的索引列，还会**天生附带主键 \`id\`**。看看升级前后的区别：

#### ❌ 升级前：索引 \`(backend_cat_id, on_sale, price_cents)\`
\`\`\`text
[二级索引叶子页]
(101, 1, 19900, id=12)  ──▶ 没 stock！只能拿 id=12 跳回聚簇正文页读出完整行（顺带拖入 220B spec_desc）
(101, 1, 29900, id=45)  ──▶ 没 stock！再跳回聚簇正文页读一次！
... 重复 250 次随机页跳跃！
\`\`\`

#### ✅ 升级后：删旧索引，升级为覆盖索引 \`(backend_cat_id, on_sale, price_cents, stock)\`
\`\`\`text
[覆盖索引叶子页（直接存着全部所需字段）]
(101, 1, 19900, stock=30, id=12)  ──▶ 拿到 stock=30，直接累加！0 次回表！
(101, 1, 29900, stock=15, id=45)  ──▶ 拿到 stock=15，直接累加！0 次回表！
\`\`\`

把 \`ALTER TABLE skus DROP INDEX idx_cat_sale_price, ADD KEY idx_cat_sale_price_stock (backend_cat_id, on_sale, price_cents, stock)\` 跑完后，收益一举两得：
1. **完全兼容第 9 节的旧查询**：最左前三列一模一样，所以一定要**顺手 \`DROP INDEX\` 删掉旧前缀索引**，不留双份索引拖慢写入；
2. **本节统计零回表（\`Covering index\`）**：所有要查的列全躺在紧凑的二级索引目录页里，顺序扫完 1~2 页目录就瞬间返回结果！*(切记不要写 \`SELECT *\`，只要顺手多查一个不在索引里的列，覆盖索引立刻破功回表！)*

---

### 2. 当实在没法覆盖全列时：索引下推（ICP）帮你少跳一半冤枉表

假如另一个查询必须返回大字段 \`spec_desc\`（注定要回表），SQL 写：
\`WHERE backend_cat_id = 101 AND on_sale = 1 AND price_cents > 20000 AND stock > 0\`

因为 \`price_cents > 20000\` 是范围条件，后面的 \`stock > 0\` 虽然也在索引目录里，却排不上有序二分定位。MySQL 5.6+ 的 **ICP（Index Condition Pushdown）** 会这么干：
- **没有 ICP（笨办法）**：引擎只要看到 \`price_cents > 20000\`，先把 250 行全部回表捞出整行给 Server 层，Server 层再检查 \`stock > 0\` 扔掉 200 行无库存记录——**白白回表 200 次**；
- **开启 ICP（默认 ON，\`EXPLAIN\` 显示 \`Using index condition\`）**：Server 层把 \`stock > 0\` 条件“下推”给引擎，InnoDB 在索引目录里扫到 \`stock = 0\` 就**直接跳过去不回表**，只把真正有库存的 50 行回表取 \`spec_desc\`！

> **下一步演进预告**：联合索引和覆盖索引都配好了，但运营扫码枪和品牌搜索却在下一天全线慢成全表扫——**第 11 节（Day 29）** 我们给 \`skus\` 扩展条码 \`barcode\` 与品牌码 \`brand_code\`，抓出**隐式类型转换**和**索引列套函数**两大隐形杀手！`,
    pitfalls: [
      {
        wrong: '保留旧的 `(a, b, c)` 索引，再新建一条 `(a, b, c, d)` 索引。',
        right: '后者完全涵盖前者的最左前缀能力！升级索引时务必顺手 `DROP INDEX` 删掉冗余前缀索引。'
      },
      {
        wrong: '随手写 `SELECT *`，白白破坏已经建好的覆盖索引。',
        right: '`SELECT *` 会强迫引擎回表捞出所有大字段；按需列举字段才能享受 `Covering index`。'
      }
    ],
    comparison: [
      { name: '普通二级索引 + 回表', strength: '索引窄、写入开销低，适合查少数几行完整详情', cost: '命中数百行汇总时需随机跳读上百个聚簇数据页' },
      { name: '覆盖索引（Covering index）', strength: '零回表、极高顺序扫描吞吐，适合计数/汇总/轻量列表', cost: '多维护末尾覆盖列，切忌塞入大文本列' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · Index Condition Pushdown Optimization', note: '官方详解 ICP 如何将过滤下推到存储引擎层减少回表', url: 'https://dev.mysql.com/doc/refman/8.4/en/index-condition-pushdown-optimization.html' }
    ],
    baseSchema: BASE_SCHEMA_AFTER_L09,
    imports: ['strings'],
    example: `\t// 1) 将第 9 节的 idx_cat_sale_price 升级为覆盖索引（零冗余，兼顾第 9 节与本节统计！）
\t_, err := db.ExecContext(ctx, \`
\t\tALTER TABLE skus
\t\t\tDROP INDEX idx_cat_sale_price,
\t\t\tADD KEY idx_cat_sale_price_stock (backend_cat_id, on_sale, price_cents, stock);
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, backend_cat_id, sku_code, spec_desc, price_cents, stock, on_sale) VALUES (?, ?, ?, ?, ?, ?, ?)")
\tdesc := strings.Repeat("x", 220)
\tfor i := 1; i <= 5000; i++ {
\t\tif _, err := stmt.ExecContext(ctx, i%300+1, 101+i%10, fmt.Sprintf("SKU-%05d", i), desc, 9900+i%500, 10+i%40, (i/10)%2); err != nil { return err }
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE skus")

\tvar plan string
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE SELECT COUNT(*), SUM(stock) FROM skus WHERE backend_cat_id = 101 AND on_sale = 1").Scan(&plan)
\tfmt.Println("覆盖索引执行计划（注意 Covering index）:")
\tfmt.Println(strings.TrimSpace(plan))
\treturn nil`,
    challenge: `\t// 故障复现：继承的 skus 表只有 idx_cat_sale_price (backend_cat_id, on_sale, price_cents)，不含 stock 列！
\t// 统计类目 101 在售库存 SUM(stock) 被迫回表翻读 250 次包含 220B spec_desc 的聚簇页。
\t// 请用 ALTER TABLE DROP/ADD 将其升级为覆盖索引 idx_cat_sale_price_stock (backend_cat_id, on_sale, price_cents, stock)！
\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, backend_cat_id, sku_code, spec_desc, price_cents, stock, on_sale) VALUES (?, ?, ?, ?, ?, ?, ?)")
\tdesc := strings.Repeat("x", 220)
\tfor i := 1; i <= 5000; i++ {
\t\tif _, err := stmt.ExecContext(ctx, i%300+1, 101+i%10, fmt.Sprintf("SKU-%05d", i), desc, 9900+i%500, 10+i%40, (i/10)%2); err != nil { return err }
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE skus")

\tvar plan string
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE SELECT COUNT(*), SUM(stock) FROM skus WHERE backend_cat_id = 101 AND on_sale = 1").Scan(&plan)
\tfmt.Println("当前回表执行计划（缺少 stock 覆盖）:")
\tfmt.Println(strings.TrimSpace(plan))
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tALTER TABLE skus
\t\t\tDROP INDEX idx_cat_sale_price,
\t\t\tADD KEY idx_cat_sale_price_stock (backend_cat_id, on_sale, price_cents, stock);
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, backend_cat_id, sku_code, spec_desc, price_cents, stock, on_sale) VALUES (?, ?, ?, ?, ?, ?, ?)")
\tdesc := strings.Repeat("x", 220)
\tfor i := 1; i <= 5000; i++ {
\t\tif _, err := stmt.ExecContext(ctx, i%300+1, 101+i%10, fmt.Sprintf("SKU-%05d", i), desc, 9900+i%500, 10+i%40, (i/10)%2); err != nil { return err }
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE skus")

\tvar plan string
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE SELECT COUNT(*), SUM(stock) FROM skus WHERE backend_cat_id = 101 AND on_sale = 1").Scan(&plan)
\tfmt.Println("升级覆盖索引后执行计划:")
\tfmt.Println(strings.TrimSpace(plan))
\treturn nil`,
    verify: `var cnt, sumStock int64
_ = db.QueryRowContext(ctx, "SELECT COUNT(*), COALESCE(SUM(stock), 0) FROM skus WHERE backend_cat_id = 101 AND on_sale = 1").Scan(&cnt, &sumStock)
expect("统计结果准确（250 个在售 SKU）", cnt == 250 && sumStock > 0, fmt.Sprintf("cnt=%d sum_stock=%d", cnt, sumStock))

var tree string
err := db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT COUNT(*), SUM(stock) FROM skus WHERE backend_cat_id = 101 AND on_sale = 1").Scan(&tree)
expect("EXPLAIN FORMAT=TREE 命中覆盖索引（Covering index lookup，零回表）", err == nil && strings.Contains(tree, "Covering index"), strings.TrimSpace(tree))`,
    task: '用 `ALTER TABLE skus` 将 `idx_cat_sale_price` 升级为覆盖索引 `idx_cat_sale_price_stock (backend_cat_id, on_sale, price_cents, stock)`，使统计查询在 `EXPLAIN FORMAT=TREE` 中出现 `Covering index`（零回表）。',
    hints: [
      '执行 `ALTER TABLE skus DROP INDEX idx_cat_sale_price, ADD KEY idx_cat_sale_price_stock (backend_cat_id, on_sale, price_cents, stock);`。',
      '记住不要保留冗余的前缀索引，新覆盖索引同时兼容第 9 节的价格筛选与本节的库存汇总！'
    ],
    question: '表 `skus(id PK, ...)` 上仅有二级索引 `idx_spu(spu_id)`，执行 `SELECT id, spu_id FROM skus WHERE spu_id = 10` 是否会回表？',
    options: [
      '会回表，因为 `id` 不在 `idx_spu` 的定义里',
      '不会回表，因为 InnoDB 所有二级索引的叶子节点天然携带主键 `id`，可直接命中覆盖索引',
      '只有当 `id` 是 UUID 时才不回表',
      '一定会触发全表扫描'
    ],
    answer: 1,
    explanation: 'InnoDB 二级索引的叶子结构本质是 `(spu_id, id)`，无需画蛇添足把主键再手动加进索引定义，查 `id` 和 `spu_id` 天然就是覆盖索引！',
    source: 'MySQL 8.4 Reference Manual - Covering Index & ICP'
  },
  {
    id: 'db-index-traps',
    module: '03 · C 端高并发货架读优化与执行计划',
    tag: '索引失效 · 函数索引',
    shortTitle: 'Day 29：扩展条码/品牌检索与函数索引',
    title: '扫码与品牌搜全表扫？skus 条码隐式类型转换与 MySQL 8 函数索引',
    minutes: 20,
    kind: '真实实验',
    goal: '为 `skus` 扩充仓储条码 `barcode` 与品牌编码 `brand_code`，复现“字符串列传整数”和“忽略大小写搜 `LOWER(brand_code)`”导致索引失效的真实事故，掌握参数类型对齐与 MySQL 8 函数索引 `((LOWER(...)))`！',
    scenario: {
      title: '【小欢甄选 Day 29】给 skus 加了条码和品牌码索引，仓库扫码枪和前台搜品牌依然全线全表扫描！',
      problem: '小欢甄选接入实体仓配与品牌直搜，为 `skus` 新增了 `barcode VARCHAR(20)` 与 `brand_code VARCHAR(64) COLLATE utf8mb4_bin`。上线后两条高频接口全走 `Table scan`：① 扫码枪传了整数参数 `WHERE barcode = 69000000420`；② C 端搜索忽略大小写写了 `WHERE LOWER(brand_code) = \'xh-420-pro\'`！',
      impact: '字符串列与整数比较时，MySQL 会把**索引列转成浮点数**，等价于 `CAST(barcode AS DOUBLE)`；而对列套用 `LOWER()` 函数同样破坏 B+Tree 字典序，必须对齐参数类型并建立 MySQL 8 函数索引！'
    },
    deliverable: {
      inherited: '已建成 8 张表（`skus` 已带覆盖索引）',
      items: [
        { action: 'evolve', target: 'ALTER TABLE skus', detail: '扩展仓储 barcode 与大小写敏感 brand_code 列' },
        { action: 'index', target: 'idx_barcode & idx_lower_brand', detail: '建条码普通索引与 MySQL 8 函数索引 ((LOWER(brand_code)))' },
        { action: 'service', target: 'searchSKUByBarcodeOrBrand', detail: 'Go 服务：字符串参数严格对齐 + 大小写无关品牌检索' }
      ],
      serviceOutput: 'CatalogService.SearchSKUByBarcodeOrBrand(...)：彻底杜绝隐式转换与函数扫表',
      verificationGoal: 'barcode 传字符串、LOWER(brand_code) 命中函数索引，两条查询均无 Table scan',
      mallTables: ['spus', 'skus', 'categories', 'category_mappings', 'shelves', 'shelf_items', 'spu_drafts', 'spu_details']
    },
    commands: [
      { cmd: 'EXPLAIN ...; SHOW WARNINGS', desc: '查看优化器改写后的 SQL，一眼揪出隐式 CAST 转换' },
      { cmd: 'ADD KEY idx_lower_brand ((LOWER(brand_code)))', desc: 'MySQL 8 函数索引（注意双层括号），底层维护虚拟生成列 B+Tree' },
      { cmd: "WHERE created_at >= '2026-01-01' AND created_at < '2027-01-01'", desc: '用区间替代 YEAR(created_at)=2026 保持索引可用' }
    ],
    body: `### 承接第 10 节：明明建了索引，为什么一查还是 \`Table scan\` 全表扫描？

商城接入线下仓库后，我们在 \`skus\` 上加了 \`barcode VARCHAR(20)\`（条形码）和 \`brand_code VARCHAR(64)\`（大小写敏感的品牌编码），并老老实实建上了索引。可上线后两条核心查询依然慢到飞起！

记住一句话就能看穿 90% 的索引失效问题：**B+Tree 之所以快，是因为树里的元素按原值排好序；凡是在“列本身”动手脚、破坏了原本顺序比对方式的写法，索引当场作废！**

---

### 1. 复现本节两个真实陷阱 + 另两个高发盲区

| 索引失效场景 | 反面 SQL 示例（全表扫） | 底层到底发生了什么？ | 正确改写方案 |
| --- | --- | --- | --- |
| **① 隐式类型转换** | \`WHERE barcode = 69000000420\`（\`barcode\` 是字符串 \`VARCHAR\`，传入数字） | MySQL 遇到“字符串列 vs 数字”，规则是**把字符串转成浮点数去比**——等价于偷偷在列外面套了一层 \`CAST(barcode AS DOUBLE)\`，索引有序性被彻底破坏！ | 参数严格传字符串：**\`WHERE barcode = '69000000420'\`** |
| **② 索引列套函数 / 算术运算** | \`WHERE LOWER(brand_code) = 'xh-420-pro'\`<br>或 \`WHERE YEAR(created_at) = 2026\` | 索引目录里存的是原串 \`'XH-420-PRO'\` 或完整日期，B+Tree 树上没有“函数计算完的结果”，无法二分查找！ | 能改写到右侧常量就改右侧（如日期用 \`>= '2026-01-01' AND < '2027-01-01'\`）；改不了（如 \`LOWER\`）就建 **MySQL 8 函数索引**！ |
| **③ 前导通配符 \`LIKE\`** | \`WHERE sku_code LIKE '%420'\` | 字典目录是按首字母排的，不知道开头字母根本没法翻目录！ | 只保留后缀通配：**\`LIKE 'SKU-004%'\`** 可走范围索引 |
| **④ 跨表连查字符集不一致** | \`a.code (0900_ai_ci) = b.code (general_ci)\` | 两张表排序规则不同，优化器强行给被驱动表外层加 \`CONVERT(...)\` 转码 | 全库建表死守统一 \`utf8mb4_0900_ai_ci\` |

*(小知识：如果你给整型列 \`id\` 传字符串 \`WHERE id = '42'\`，虽然居然还能走索引，因为 MySQL 只把右侧常量 \`'42'\` 转成了整数 \`42\`，但工程习惯里绝不要依赖这种暗黑规则，Go 端务必保持参数与字段类型 100% 对齐！)*

---

### 2. MySQL 8 救星：函数索引（Functional Index）怎么写与怎么存？

当 C 端搜索品牌必须支持“不管输大写 \`XH-420-PRO\` 还是小写 \`xh-420-pro\` 都能搜到”，把转换移不到右侧常量时，在 MySQL 8 里用**双层括号**建函数索引：

\`\`\`sql
ALTER TABLE skus ADD KEY idx_lower_brand ((LOWER(brand_code)));
\`\`\`

- **底层的巧妙真相**：MySQL 8 实质上是帮你自动在内部隐式建了一个不占主表空间的虚拟列 \`LOWER(brand_code)\`，再把全小写后的结果写进这棵二级索引树并排好序！
- **使用时必须严丝合缝**：建的是 \`(LOWER(brand_code))\`，查询 \`WHERE\` 就必须一字不差写 \`LOWER(brand_code) = ?\` 才能触发命中；而且每次遇到搞不清为什么不走索引的 SQL，跑完 \`EXPLAIN\` 顺手跟一句 **\`SHOW WARNINGS\`**，MySQL 会打印出它内部真正改写后的 SQL（一眼就能抓到它偷偷加上的 \`CAST\` 或 \`CONVERT\`！）。

> **下一步演进预告**：单表索引全打通了！接下来把首页精选 \`spus JOIN skus\` 拼起来渲染，怎么知道两张表关联是用极快的 Index Nested-Loop Join 还是扫全表的 Hash Join？**第 12 节（Day 31）** 我们精读 \`EXPLAIN ANALYZE\` 揭开 Join 算法！`,
    pitfalls: [
      {
        wrong: '写 `WHERE DATE_FORMAT(created_at, \'%Y-%m\') = \'2026-10\'` 按月查订单或商品。',
        right: '改为左闭右开区间 `created_at >= \'2026-10-01 00:00:00\' AND created_at < \'2026-11-01 00:00:00\'`，完美命中索引！'
      },
      {
        wrong: '建函数索引只写一层括号 `KEY idx_b (LOWER(brand_code))`，报语法错误。',
        right: 'MySQL 8 规定表达式索引必须使用双层括号：`KEY idx_lower_brand ((LOWER(brand_code)))`。'
      }
    ],
    comparison: [
      { name: '常量侧改写 SQL', strength: '零额外索引存储与写入开销，性能最优', cost: '仅适用于可逆变换（如时间区间、金额换算）' },
      { name: '函数索引 ((expr))', strength: '支持 JSON 提取、大小写归一、后缀匹配等复杂表达式走索引', cost: '需额外维护一棵二级索引，且 SQL 表达式必须完全匹配' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · Functional Key Parts', note: '官方 MySQL 8 函数索引语法与使用限制', url: 'https://dev.mysql.com/doc/refman/8.4/en/create-index.html#create-index-functional-key-parts' },
      { title: 'MySQL 8.4 Manual · Type Conversion in Expression Evaluation', note: '字符串与数字隐式转换规则', url: 'https://dev.mysql.com/doc/refman/8.4/en/type-conversion.html' }
    ],
    baseSchema: BASE_SCHEMA_AFTER_L10,
    imports: ['strings'],
    example: `\t// 1) 演进 skus 表：新增条码 barcode 与品牌编码 brand_code，建好普通索引与函数索引
\t_, err := db.ExecContext(ctx, \`
\t\tALTER TABLE skus
\t\t\tADD COLUMN barcode VARCHAR(20) NOT NULL DEFAULT '' AFTER sku_code,
\t\t\tADD COLUMN brand_code VARCHAR(64) COLLATE utf8mb4_bin NOT NULL DEFAULT '' AFTER barcode,
\t\t\tADD KEY idx_barcode (barcode),
\t\t\tADD KEY idx_lower_brand ((LOWER(brand_code)));
\t\tCREATE TABLE query_audit (name VARCHAR(32) PRIMARY KEY, plan_text TEXT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, backend_cat_id, sku_code, barcode, brand_code, price_cents, stock) VALUES (?, 101, ?, ?, ?, 19900, 30)")
\tfor i := 1; i <= 2000; i++ {
\t\tif _, err := stmt.ExecContext(ctx, i%200+1, fmt.Sprintf("SKU-%05d", i), fmt.Sprintf("690%08d", i), fmt.Sprintf("XH-%d-PRO", i)); err != nil { return err }
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE skus")

\tvar p1, p2 string
\t_ = db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT id FROM skus WHERE barcode = '69000000420'").Scan(&p1)
\t_ = db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT id FROM skus WHERE LOWER(brand_code) = 'xh-420-pro'").Scan(&p2)
\t_, _ = db.ExecContext(ctx, "INSERT INTO query_audit(name, plan_text) VALUES ('barcode', ?), ('brand', ?)", p1, p2)
\tfmt.Println("条码字符串对齐走索引:\\n", strings.TrimSpace(p1))
\tfmt.Println("品牌码函数索引命中:\\n", strings.TrimSpace(p2))
\treturn nil`,
    challenge: `\t// 故障复现：
\t// 1) 为 skus 只建了普通 idx_brand(brand_code)，在 utf8mb4_bin 下用 LOWER(brand_code) 查直接退化成全表扫！
\t// 2) 下方查询把整型 69000000420 传给 VARCHAR 列 barcode，触发隐式类型转换全表扫！
\t// 请将 idx_brand 改为函数索引 ((LOWER(brand_code)))，并将 barcode 参数对齐为字符串 '69000000420'。
\t_, err := db.ExecContext(ctx, \`
\t\tALTER TABLE skus
\t\t\tADD COLUMN barcode VARCHAR(20) NOT NULL DEFAULT '' AFTER sku_code,
\t\t\tADD COLUMN brand_code VARCHAR(64) COLLATE utf8mb4_bin NOT NULL DEFAULT '' AFTER barcode,
\t\t\tADD KEY idx_barcode (barcode),
\t\t\tADD KEY idx_brand (brand_code);
\t\tCREATE TABLE query_audit (name VARCHAR(32) PRIMARY KEY, plan_text TEXT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, backend_cat_id, sku_code, barcode, brand_code, price_cents, stock) VALUES (?, 101, ?, ?, ?, 19900, 30)")
\tfor i := 1; i <= 2000; i++ {
\t\tif _, err := stmt.ExecContext(ctx, i%200+1, fmt.Sprintf("SKU-%05d", i), fmt.Sprintf("690%08d", i), fmt.Sprintf("XH-%d-PRO", i)); err != nil { return err }
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE skus")

\tvar pBarcode, pBrand string
\t// Bug 1: barcode 是 VARCHAR，却传数字字面量
\t_ = db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT id FROM skus WHERE barcode = 69000000420").Scan(&pBarcode)
\t// Bug 2: 缺少函数索引 ((LOWER(brand_code)))
\t_ = db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT id FROM skus WHERE LOWER(brand_code) = 'xh-420-pro'").Scan(&pBrand)
\t_, _ = db.ExecContext(ctx, "INSERT INTO query_audit(name, plan_text) VALUES ('barcode', ?), ('brand', ?)", pBarcode, pBrand)
\tfmt.Println("当前 barcode 计划:\\n", strings.TrimSpace(pBarcode))
\tfmt.Println("当前 brand 计划:\\n", strings.TrimSpace(pBrand))
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tALTER TABLE skus
\t\t\tADD COLUMN barcode VARCHAR(20) NOT NULL DEFAULT '' AFTER sku_code,
\t\t\tADD COLUMN brand_code VARCHAR(64) COLLATE utf8mb4_bin NOT NULL DEFAULT '' AFTER barcode,
\t\t\tADD KEY idx_barcode (barcode),
\t\t\tADD KEY idx_lower_brand ((LOWER(brand_code)));
\t\tCREATE TABLE query_audit (name VARCHAR(32) PRIMARY KEY, plan_text TEXT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, backend_cat_id, sku_code, barcode, brand_code, price_cents, stock) VALUES (?, 101, ?, ?, ?, 19900, 30)")
\tfor i := 1; i <= 2000; i++ {
\t\tif _, err := stmt.ExecContext(ctx, i%200+1, fmt.Sprintf("SKU-%05d", i), fmt.Sprintf("690%08d", i), fmt.Sprintf("XH-%d-PRO", i)); err != nil { return err }
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE skus")

\tvar pBarcode, pBrand string
\t_ = db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT id FROM skus WHERE barcode = '69000000420'").Scan(&pBarcode)
\t_ = db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT id FROM skus WHERE LOWER(brand_code) = 'xh-420-pro'").Scan(&pBrand)
\t_, _ = db.ExecContext(ctx, "INSERT INTO query_audit(name, plan_text) VALUES ('barcode', ?), ('brand', ?)", pBarcode, pBrand)
\tfmt.Println("修复后 barcode 计划:\\n", strings.TrimSpace(pBarcode))
\tfmt.Println("修复后 brand 计划:\\n", strings.TrimSpace(pBrand))
\treturn nil`,
    verify: `var pBarcode, pBrand string
_ = db.QueryRowContext(ctx, "SELECT plan_text FROM query_audit WHERE name='barcode'").Scan(&pBarcode)
_ = db.QueryRowContext(ctx, "SELECT plan_text FROM query_audit WHERE name='brand'").Scan(&pBrand)
expect("barcode 查询消除隐式转换，命中索引查找", (strings.Contains(pBarcode, "Index lookup") || strings.Contains(pBarcode, "Covering index lookup")) && !strings.Contains(pBarcode, "Table scan"), pBarcode)
expect("LOWER(brand_code) 命中函数索引，无 Table scan", (strings.Contains(pBrand, "Index lookup") || strings.Contains(pBrand, "Covering index lookup")) && !strings.Contains(pBrand, "Table scan"), pBrand)`,
    task: '修复 `skus` 条码与品牌搜索的两个索引失效故障：① 将 `barcode` 查询条件对齐为字符串 `\'69000000420\'`；② 建 MySQL 8 函数索引 `ADD KEY idx_lower_brand ((LOWER(brand_code)))`，使两条查询均命中索引查找。',
    hints: [
      '把 `WHERE barcode = 69000000420` 改为 `WHERE barcode = \'69000000420\'`。',
      '把 `ADD KEY idx_brand (brand_code)` 改为 `ADD KEY idx_lower_brand ((LOWER(brand_code)))`，注意双层括号。'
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
    shortTitle: 'Day 31：spus JOIN skus 执行计划与 Join 算法',
    title: '精选货架关联为什么慢？精读 EXPLAIN ANALYZE 与 Nested Loop / Hash Join',
    minutes: 22,
    kind: '真实实验',
    goal: '基于 `spus` 和 `skus` 演进新增 `spus.is_featured` 主推标记与被驱动表覆盖索引 `idx_spu_sale_price (spu_id, on_sale, price_cents)`，精通 `EXPLAIN ANALYZE` 核心指标（尤其是 `loops` 乘数），将 `Hash join` 全表扫优化为 Index Nested-Loop Join！',
    scenario: {
      title: '【小欢甄选 Day 31】首页只展示 15 款精选主推 SPU 的在售价格，竟触发 Hash Join 全表扫 5000 个 SKU！',
      problem: '首页精选栏执行 `SELECT s.title, k.price_cents FROM spus s JOIN skus k ON k.spu_id = s.id WHERE s.is_featured = 1 AND k.on_sale = 1`。如果 `spus.is_featured` 和被驱动表 `skus` 的关联索引没建好，MySQL 8 被迫把 5,000 个 SKU 全扫一遍建内存哈希表再探查！',
      impact: '用小结果集（15 款精选 SPU）驱动大表 `skus` 时，只要被驱动表有 `(spu_id, on_sale, price_cents)` 覆盖索引，只需做 **15 次零回表 B+Tree 点查**（INLJ）；没有索引就只能全扫大表并吃光服务器 `join_buffer_size`！'
    },
    deliverable: {
      inherited: '已建成 8 张表（`skus` 已扩充条码与覆盖索引）',
      items: [
        { action: 'evolve', target: 'ALTER TABLE spus', detail: '新增 is_featured 主推标记与 idx_featured 索引' },
        { action: 'index', target: 'skus idx_spu_sale_price', detail: '将旧 idx_spu 升级为关联覆盖索引 (spu_id, on_sale, price_cents)' },
        { action: 'service', target: 'listFeaturedCards', detail: 'Go 服务：精选货架联查（Index Nested-Loop Join 零全表扫）' }
      ],
      serviceOutput: 'ShelfService.ListFeaturedCards()：15 次覆盖索引点查完成精选商品关联',
      verificationGoal: 'EXPLAIN FORMAT=TREE 显示 Nested loop，消除 Hash join 与任意 Table scan',
      mallTables: ['spus', 'skus', 'categories', 'category_mappings', 'shelves', 'shelf_items', 'spu_drafts', 'spu_details']
    },
    commands: [
      { cmd: 'EXPLAIN FORMAT=TREE SELECT ...', desc: '树形结构展示驱动表、Join 算法与预估代价' },
      { cmd: 'EXPLAIN ANALYZE SELECT ...', desc: '实际执行并返回每层算子的 actual time、rows、loops' },
      { cmd: 'ALTER TABLE skus DROP INDEX idx_spu, ADD KEY idx_spu_sale_price (spu_id, on_sale, price_cents)', desc: '升级被驱动表关联覆盖索引，启用零回表 INLJ' }
    ],
    body: `### 承接第 11 节：把 \`spus\` 和 \`skus\` 关联起来，为什么有时走飞快有时直接扫全表？

前几节我们调优的都是单张 \`skus\` 表的查询。今天首页新增“精选主推区”：从 **500 款商品** 里筛出 **15 款精选（\`is_featured = 1\`）**，再联查 **5,000 个 SKU** 取出各自在售价格：

\`\`\`sql
SELECT s.title, k.price_cents
FROM spus s
JOIN skus k ON k.spu_id = s.id
WHERE s.is_featured = 1 AND k.on_sale = 1;
\`\`\`

两张表怎么拼到一起？先用 Go \`for\` 循环类比一下数据库干的两件事，秒懂 **Nested Loop Join** 和 **Hash Join**！

---

### 1. 用两段“伪代码”看透 MySQL 8 的两种 Join 算法

#### 算法 A：Index Nested-Loop Join（INLJ，高并发精选接口想要的路径 ✅）
当 \`spus\` 有 \`idx_featured\`（精准挑出 15 行小结果集做**外层驱动表**），且 \`skus\` 上有索引 \`idx_spu_sale_price (spu_id, on_sale, price_cents)\` 时，MySQL 做的事等价于：
\`\`\`go
for _, spu := range findFeaturedSPUs() { // 外层驱动表：只循环 15 次
    // 内层被驱动表：直接走 skus 覆盖索引二分点查，每次只触碰 10 个索引项，0 回表！
    skus := lookupSkusByCoveringIndex(spu.ID, onSale=1)
}
\`\`\`
总工作量：\`15 × 10 = 150\` 次极轻量索引读取，哪怕 \`skus\` 未来长到 **5,000 万行**，它依然只需要 **15 次树查找**，毫秒级返回！

#### 算法 B：Hash Join（MySQL 8.0.18+ 无可用索引时的兜底 ❌）
假如 \`skus\` 忘了在 \`(spu_id, on_sale, price_cents)\` 建索引，或者没有可走索引的条件：
- MySQL **没法在内层按 \`spu_id\` 精准查找**，只好把 15 个 SPU（或整表）放进内存哈希表，然后**把 5,000 行 \`skus\` 从头到尾全表扫描一遍**挨个去撞哈希表！
- 如果输入表很大超出了 \`join_buffer_size\`，还会切分溢写到磁盘临时文件——在离线报表统计里还不错，但在 C 端高并发接口上会瞬间吃光 CPU 与内存！

因此 \`JOIN\` 调优只有两条铁律：① **永远让过滤后行更少的表（小结果集）做驱动表**；② **被驱动表的关联列（本节的 \`skus.spu_id\`）必须建索引（升级覆盖索引更佳）**！

---

### 2. \`EXPLAIN ANALYZE\` 的真实读法：千万别忽略末尾的 \`loops\`！

普通 \`EXPLAIN\` 只给你看优化器“猜的估算值”；而 \`EXPLAIN ANALYZE\` 会**真的跑完这条 SQL**，并在树状结构最右边打出真实执行账单：

\`\`\`text
-> Nested loop inner join  (cost=18.5 rows=150) (actual time=0.05..0.38 rows=150 loops=1)
    -> Index lookup on s using idx_featured (is_featured=1)  (cost=1.8 rows=15) (actual time=0.02..0.04 rows=15 loops=1)
    -> Covering index lookup on k using idx_spu_sale_price (spu_id=s.id, on_sale=1)  (cost=1.1 rows=10) (actual time=0.012..0.021 rows=10 loops=15)
\`\`\`

**新手极容易看错的一点**：
- 内层算子写着 \`rows=10\` 和 \`actual time=0.012..0.021\`，**这只是单次循环（1 趟）的平均值**！
- 真正消耗的总时间与总扫描行数必须乘上最右边的 **\`loops=15\`**（外层调了它 15 次，所以总耗时 \`0.021 × 15 ≈ 0.31ms\`，总读取 \`10 × 15 = 150\` 行）！万一哪天看到 \`loops=50000\`，即使单次耗时只有 \`0.02ms\`，总耗时也直接飙到 1 秒！

> **下一步演进预告**：索引建对了、SQL 也写对了，为什么查大部分商品有时优化器偏偏自己选全表扫？**第 13 节（Day 33）** 我们给 \`skus\` 加上缺货预警字段，揭开 CBO 优化器的**成本账本与数据倾斜直方图**！`,
    pitfalls: [
      {
        wrong: '看到 `EXPLAIN ANALYZE` 里 `rows=10` 就以为总共只扫了 10 行，忽略末尾 `loops=5000`。',
        right: '内层算子的 `rows` 和 `actual time` 都是**单次循环平均值**！必须乘以 `loops` 才是总成本。'
      },
      {
        wrong: '只给 `spus` 建过滤索引却忘了给被驱动表 `skus` 的关联列建索引。',
        right: '在 `JOIN` 中，**被驱动表的关联列必须建索引**，否则被驱动表必然全表扫或走 Hash Join！'
      }
    ],
    comparison: [
      { name: 'Index Nested-Loop Join', strength: '小结果集驱动大表时极快，只触碰少量索引页，几乎不占 Join Buffer', cost: '要求被驱动表关联列必须有索引' },
      { name: 'Hash Join', strength: '无索引或大表全量等值关联时避免 O(N×M) 灾难', cost: '必须扫两张表全部输入行，超 join_buffer_size 会落盘' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · Hash Join Optimization', note: '官方详解 MySQL 8 Hash Join 触发条件与内存溢写机制', url: 'https://dev.mysql.com/doc/refman/8.4/en/hash-joins.html' },
      { title: 'MySQL 8.4 Manual · EXPLAIN ANALYZE', note: '树形执行计划与 loops/actual time 指标定义', url: 'https://dev.mysql.com/doc/refman/8.4/en/explain.html#explain-analyze' }
    ],
    baseSchema: BASE_SCHEMA_AFTER_L11,
    imports: ['strings'],
    example: `\t// 1) 为 spus 新增精选标识与索引，并将 skus.idx_spu 升级为关联覆盖索引
\t_, err := db.ExecContext(ctx, \`
\t\tALTER TABLE spus ADD COLUMN is_featured TINYINT UNSIGNED NOT NULL DEFAULT 0 AFTER status, ADD KEY idx_featured (is_featured);
\t\tALTER TABLE skus DROP INDEX idx_spu, ADD KEY idx_spu_sale_price (spu_id, on_sale, price_cents);
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tss, _ := tx.PrepareContext(ctx, "INSERT INTO spus(id, backend_cat_id, title, is_featured) VALUES (?, 101, ?, ?)")
\tsk, _ := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, backend_cat_id, sku_code, price_cents, stock, on_sale) VALUES (?, 101, ?, ?, 20, 1)")
\tfor i := 1; i <= 500; i++ {
\t\tfeat := 0
\t\tif i <= 15 { feat = 1 }
\t\tif _, err := ss.ExecContext(ctx, i, fmt.Sprintf("小欢甄选商品-%d", i), feat); err != nil { return err }
\t}
\tfor i := 1; i <= 5000; i++ {
\t\tif _, err := sk.ExecContext(ctx, i%500+1, fmt.Sprintf("SKU-%05d", i), 9900+i%300); err != nil { return err }
\t}
\t_ = ss.Close(); _ = sk.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE spus, skus")

\tvar plan string
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE SELECT s.title, k.price_cents FROM spus s JOIN skus k ON k.spu_id = s.id WHERE s.is_featured = 1 AND k.on_sale = 1").Scan(&plan)
\tfmt.Println("小欢甄选 spus JOIN skus (Index Nested-Loop Join) 执行计划:")
\tfmt.Println(strings.TrimSpace(plan))
\treturn nil`,
    challenge: `\t// 故障复现：spus 新增 is_featured 时漏建 idx_featured，且批量导出时删掉了 skus.idx_spu 没补回关联索引，
\t// 导致 15 款精选 SPU 的关联查询被迫走 Hash Join + 全表扫描 5000 个 SKU！
\t// 请为 spus 添加 idx_featured (is_featured)，并为 skus 添加 idx_spu_sale_price (spu_id, on_sale, price_cents)。
\t_, err := db.ExecContext(ctx, \`
\t\tALTER TABLE spus ADD COLUMN is_featured TINYINT UNSIGNED NOT NULL DEFAULT 0 AFTER status;
\t\tALTER TABLE skus DROP INDEX idx_spu;
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tss, _ := tx.PrepareContext(ctx, "INSERT INTO spus(id, backend_cat_id, title, is_featured) VALUES (?, 101, ?, ?)")
\tsk, _ := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, backend_cat_id, sku_code, price_cents, stock, on_sale) VALUES (?, 101, ?, ?, 20, 1)")
\tfor i := 1; i <= 500; i++ {
\t\tfeat := 0
\t\tif i <= 15 { feat = 1 }
\t\tif _, err := ss.ExecContext(ctx, i, fmt.Sprintf("小欢甄选商品-%d", i), feat); err != nil { return err }
\t}
\tfor i := 1; i <= 5000; i++ {
\t\tif _, err := sk.ExecContext(ctx, i%500+1, fmt.Sprintf("SKU-%05d", i), 9900+i%300); err != nil { return err }
\t}
\t_ = ss.Close(); _ = sk.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE spus, skus")

\tvar plan string
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE SELECT s.title, k.price_cents FROM spus s JOIN skus k ON k.spu_id = s.id WHERE s.is_featured = 1 AND k.on_sale = 1").Scan(&plan)
\tfmt.Println("当前执行计划（注意 Hash join 与全表扫 skus）:")
\tfmt.Println(strings.TrimSpace(plan))
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tALTER TABLE spus ADD COLUMN is_featured TINYINT UNSIGNED NOT NULL DEFAULT 0 AFTER status, ADD KEY idx_featured (is_featured);
\t\tALTER TABLE skus DROP INDEX idx_spu, ADD KEY idx_spu_sale_price (spu_id, on_sale, price_cents);
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tss, _ := tx.PrepareContext(ctx, "INSERT INTO spus(id, backend_cat_id, title, is_featured) VALUES (?, 101, ?, ?)")
\tsk, _ := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, backend_cat_id, sku_code, price_cents, stock, on_sale) VALUES (?, 101, ?, ?, 20, 1)")
\tfor i := 1; i <= 500; i++ {
\t\tfeat := 0
\t\tif i <= 15 { feat = 1 }
\t\tif _, err := ss.ExecContext(ctx, i, fmt.Sprintf("小欢甄选商品-%d", i), feat); err != nil { return err }
\t}
\tfor i := 1; i <= 5000; i++ {
\t\tif _, err := sk.ExecContext(ctx, i%500+1, fmt.Sprintf("SKU-%05d", i), 9900+i%300); err != nil { return err }
\t}
\t_ = ss.Close(); _ = sk.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE spus, skus")

\tvar plan string
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE SELECT s.title, k.price_cents FROM spus s JOIN skus k ON k.spu_id = s.id WHERE s.is_featured = 1 AND k.on_sale = 1").Scan(&plan)
\tfmt.Println("修复后执行计划:")
\tfmt.Println(strings.TrimSpace(plan))
\treturn nil`,
    verify: `var tree string
err := db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT s.title, k.price_cents FROM spus s JOIN skus k ON k.spu_id = s.id WHERE s.is_featured = 1 AND k.on_sale = 1").Scan(&tree)
expect("EXPLAIN FORMAT=TREE 可执行", err == nil, fmt.Sprintf("err=%v", err))
expect("使用 Nested loop 替代 Hash join", strings.Contains(tree, "Nested loop") && !strings.Contains(tree, "Hash join"), tree)
expect("spus 与 skus 两表均无 Table scan", !strings.Contains(tree, "Table scan"), tree)`,
    task: '为 `spus` 建立 `idx_featured (is_featured)`，并将 `skus` 关联索引升级为覆盖索引 `idx_spu_sale_price (spu_id, on_sale, price_cents)`，使精选货架关联查询转为无全表扫的 Index Nested-Loop Join。',
    hints: [
      '在 `ALTER TABLE spus` 加 `ADD KEY idx_featured (is_featured)`。',
      '在 `ALTER TABLE skus` 中将 `DROP INDEX idx_spu` 改为 `DROP INDEX idx_spu, ADD KEY idx_spu_sale_price (spu_id, on_sale, price_cents)`。'
    ],
    question: '在 `EXPLAIN ANALYZE` 输出中，某内层索引查找显示 `(actual time=0.05..0.10 rows=20 loops=1000)`，它的实际总耗时和总输出行数大约是多少？',
    options: [
      '总耗时约 0.10ms，总输出 20 行',
      '总耗时约 100ms（0.10ms × 1000），总输出约 20,000 行（20 × 1000）',
      '总耗时约 50ms，总输出 1,000 行',
      'loops 只表示重试次数，不乘以 rows'
    ],
    answer: 1,
    explanation: 'MySQL 的 `EXPLAIN ANALYZE` 遵循火山模型迭代器统计，`actual time` 与 `rows` 都是单次调用的均值，必须乘以 `loops` 才是真实总成本。',
    source: 'MySQL 8.4 Reference Manual - EXPLAIN ANALYZE & Hash Joins'
  },
  {
    id: 'db-stats-analyze',
    module: '03 · C 端高并发货架读优化与执行计划',
    tag: '优化器代价 · 直方图',
    shortTitle: 'Day 33：SKU 缺货倾斜、CBO 代价与直方图',
    title: '为什么有索引却不走？skus 缺货预警数据倾斜、Cost Model 与直方图',
    minutes: 20,
    kind: '真实实验',
    goal: '在 `skus` 上增加分仓缺货预警状态 `alert_level` 与 `warehouse_id`（99.5% 库存健康、0.5% 急需补货），实测 CBO 成本临界点（15%~30%），并用 `ANALYZE TABLE` + MySQL 8 直方图精准加速 0.5% 缺货告警！',
    scenario: {
      title: '【小欢甄选 Day 33】在 `skus` 上给 `alert_level` 建了索引，为什么查正常库存走全表扫、查缺货告警才走索引？',
      problem: '仓储巡检在 `skus` 上新增 `alert_level`（1=库存健康占 99.5%，9=急需补货仅占 0.5%）。同样一条 SQL 换个参数值，执行计划完全不同；批量铺货后由于统计信息滞后还偶尔选错路径！',
      impact: '不懂优化器“顺序扫全表 vs 大量随机回表”的成本临界点，就容易乱加 `FORCE INDEX` 埋雷；用 `ANALYZE TABLE` 与直方图校准分布，才能让 CBO 做出最聪明的执行计划！'
    },
    deliverable: {
      inherited: '已建成 8 张表（`spus`、`skus` 已含精选与关联覆盖索引）',
      items: [
        { action: 'evolve', target: 'ALTER TABLE skus', detail: '新增 alert_level 预警级别与 warehouse_id 仓库编号' },
        { action: 'index', target: 'idx_alert_wh & 直方图', detail: '建联合索引 (alert_level, warehouse_id) 并采集 alert_level 16 桶直方图' },
        { action: 'service', target: 'listUrgentRestock', detail: 'Go 服务：4 号仓紧急缺货告警查询（0.5% 走索引，99.5% 走顺序扫描）' }
      ],
      serviceOutput: 'InventoryService.ListUrgentRestock(warehouseID)：精准走索引拉取稀疏告警 SKU',
      verificationGoal: '0.5% 缺货预警走 Index lookup、采集直方图、99.5% 健康库存理性走 Table scan',
      mallTables: ['spus', 'skus', 'categories', 'category_mappings', 'shelves', 'shelf_items', 'spu_drafts', 'spu_details']
    },
    commands: [
      { cmd: 'ANALYZE TABLE skus', desc: '重新采样 InnoDB 索引页并刷新持久化统计信息' },
      { cmd: 'ANALYZE TABLE skus UPDATE HISTOGRAM ON alert_level WITH 16 BUCKETS', desc: 'MySQL 8 为严重倾斜列建立直方图统计' },
      { cmd: "SELECT * FROM mysql.innodb_index_stats WHERE table_name='skus'", desc: '查看 InnoDB 持久化索引基数与页数统计' }
    ],
    body: `### 承接第 12 节：给 \`skus\` 加缺货告警列，看穿优化器“什么时候该走索引、什么时候反而不该走”

很多初学者都会遇到这个困惑：“我明明在 \`skus(alert_level, warehouse_id)\` 上建好了索引，为什么查 \`alert_level = 9\` 走了索引，换个参数查 \`alert_level = 1\` 优化器偏偏选 \`Table scan\` 全表扫描？难道 MySQL 抽风了？”

恰恰相反——这是 **CBO（Cost-Based Optimizer，基于代价的优化器）** 算完账后做出的**绝对理性决定**！

---

### 1. 先算一笔 I/O 代价账：顺序翻书 vs 来回跳着翻 3,980 次

我们在 \`skus\` 里放进 **4,000 条真实宽度数据**（\`~1.55MB\`，约 **97 个 16KB 聚簇页**）：
- **99.5%（3,980 条）**：\`alert_level = 1\`（库存健康正常）；
- **0.5%（20 条，4 号仓只有 ~4 条）**：\`alert_level = 9\`（紧急缺货预警）。

执行 \`SELECT id, sku_code FROM skus WHERE alert_level = ?\` 时，优化器会在心里比较两条路的成本：

| 查询参数 | 方案 ①：走二级索引 + 拿 \`id\` 回表取 \`sku_code\` | 方案 ②：直接顺序扫一遍全表（\`Table scan\`） | 优化器算账结果 |
| --- | --- | --- | --- |
| **\`alert_level = 9 AND warehouse_id = 4\`**（占 **0.1%~0.5%**） | 只走二级索引二分 1 次，回表跳 **4 次**！代价极低（\`cost ≈ 1.4\`） | 硬扫全部 97 个聚簇页、过滤 4,000 行（\`cost ≈ 420\`） | ✅ **果断走 \`idx_alert_wh\` 索引**！ |
| **\`alert_level = 1\`**（占 **99.5%**） | 在二级索引读 3,980 条，再拿着 3,980 个 \`id\` **随机跳跃回表**反复翻那 97 个聚簇页（总代价远高于全表顺序扫） | 从第 1 页到第 97 页**一路顺序连续读到底**，零跳跃开销（\`cost ≈ 419\`） | ✅ **主动放弃索引，选 \`Table scan\`！** |

这就是著名的**索引选择率临界点（通常约 15%~30%）**：当你需要拿超过 ~25% 行并回表时，**走索引的随机回表代价反而比直接全表扫慢得多**！（所以千万别一看到全表扫就在 Go 代码里乱写 \`FORCE INDEX\`——如果将来某个枚举值比例涨到 80%，\`FORCE INDEX\` 会直接把数据库卡死！）

---

### 2. 优化器怎么知道各值占 99.5% 还是 0.5%？\`ANALYZE TABLE\` 与直方图

优化器不会每次查询现数行数，它看的是两本“人口统计台账”：
1. **索引统计信息（\`Cardinality\`）**：InnoDB 默认**只随机抽样 20 个索引叶页**来估算不同值数量，遇到刚刚大批量导入数据（如变动超 10%）或者严重倾斜的列时，旧统计账本会滞后报错执行计划。执行 **\`ANALYZE TABLE skus\`** 可以立刻命令 InnoDB 重新采样刷新索引统计（几乎零锁表，可随时在线跑）；
2. **MySQL 8 直方图（\`Histogram\`）**：当一个状态列没建单列索引、或数据分布极其倾斜（99.5% vs 0.5%）时，执行：
   \`\`\`sql
   ANALYZE TABLE skus UPDATE HISTOGRAM ON alert_level WITH 16 BUCKETS;
   \`\`\`
   它会在系统表 \`information_schema.COLUMN_STATISTICS\` 里把每个值的真实占比精确存成直方图桶（但直方图**不会自动实时更新**，大批量导入铺货后需手动刷新）。

> **阶段 03 小结与预告**：至此「小欢甄选」C 端货架读路径全部完成性能优化，单表点查、多维筛选、覆盖汇总、条码函数检索、关联 Join 与直方图全线落地！从 **Day 45（阶段 04）** 开始，买家真正下单付款了——我们正式设计**交易订单域（\`orders\`、\`order_items\`、\`payment_webhooks\`）**，先避开随机 UUID 主键页分裂坑，再打通下单商品快照、支付幂等与 MVCC 并发控制！`,
    pitfalls: [
      {
        wrong: '给 `gender` 或分布均匀的 `is_deleted` 建单列索引，以为能加速所有查询。',
        right: '均匀分布的低区分度列命中率动辄 50%，优化器压根不会走！只有极端倾斜（如 0.5% 缺货预警）或放进联合索引才有价值。'
      },
      {
        wrong: '发现优化器走全表扫，立刻在 Go 代码 SQL 里硬编码 `FORCE INDEX(...)`。',
        right: '`FORCE INDEX` 是定时炸弹——当未来某状态占比变大时会把查询拖死！应先用 `ANALYZE TABLE` 和直方图修正统计信息。'
      }
    ],
    comparison: [
      { name: '默认索引采样统计', strength: '几乎零开销，随 10% 数据变动自动重采', cost: '均匀分布假设下，对倾斜列估算偏差较大' },
      { name: 'MySQL 8 直方图（Histogram）', strength: '精准刻画极端倾斜列各枚举值的真实占比', cost: '不会自动刷新，批量变动后需手动 UPDATE HISTOGRAM' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · Optimizer Statistics & Histograms', note: '官方直方图统计与 ANALYZE TABLE 机制说明', url: 'https://dev.mysql.com/doc/refman/8.4/en/optimizer-statistics.html' },
      { title: 'MySQL 8.4 Manual · Configuring Persistent Optimizer Statistics', note: 'InnoDB 持久化采样页参数详解', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-persistent-stats.html' }
    ],
    baseSchema: BASE_SCHEMA_AFTER_L12,
    imports: ['strings'],
    example: `\t// 1) 为继承的 skus 表新增分仓缺货预警字段与联合索引
\t_, err := db.ExecContext(ctx, \`
\t\tALTER TABLE skus
\t\t\tADD COLUMN alert_level TINYINT UNSIGNED NOT NULL DEFAULT 1 AFTER on_sale,
\t\t\tADD COLUMN warehouse_id TINYINT UNSIGNED NOT NULL DEFAULT 0 AFTER alert_level,
\t\t\tADD KEY idx_alert_wh (alert_level, warehouse_id);
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, backend_cat_id, sku_code, spec_desc, price_cents, stock, alert_level, warehouse_id) VALUES (?, 101, ?, REPEAT('S', 220), 19900, 10, ?, ?)")
\tfor i := 1; i <= 4000; i++ {
\t\tal := 1
\t\tif i > 3980 { al = 9 }
\t\tif _, err := stmt.ExecContext(ctx, i%300+1, fmt.Sprintf("SKU-%05d", i), al, i%5); err != nil { return err }
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE skus")
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE skus UPDATE HISTOGRAM ON alert_level WITH 16 BUCKETS")

\tvar pCommon, pRare string
\t_ = db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT id, sku_code FROM skus WHERE alert_level = 1").Scan(&pCommon)
\t_ = db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT id, sku_code FROM skus WHERE alert_level = 9 AND warehouse_id = 4").Scan(&pRare)
\tfmt.Println("查占 99.5% 的健康库存 alert_level=1（CBO 理性选全表扫）:\\n", strings.TrimSpace(pCommon))
\tfmt.Println("查占 0.5% 的 4 号仓缺货预警 alert_level=9（精准走索引）:\\n", strings.TrimSpace(pRare))
\treturn nil`,
    challenge: `\t// 实战场景：在 skus 上扩展 alert_level（99.5% 健康=1，0.5% 缺货预警=9）和 warehouse_id。
\t// 当前既没有建 idx_alert_wh (alert_level, warehouse_id)，也没有执行 ANALYZE TABLE 与直方图采集！
\t// 请补充索引并执行 ANALYZE TABLE skus 与 UPDATE HISTOGRAM ON alert_level WITH 16 BUCKETS。
\t_, err := db.ExecContext(ctx, \`
\t\tALTER TABLE skus
\t\t\tADD COLUMN alert_level TINYINT UNSIGNED NOT NULL DEFAULT 1 AFTER on_sale,
\t\t\tADD COLUMN warehouse_id TINYINT UNSIGNED NOT NULL DEFAULT 0 AFTER alert_level;
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, backend_cat_id, sku_code, spec_desc, price_cents, stock, alert_level, warehouse_id) VALUES (?, 101, ?, REPEAT('S', 220), 19900, 10, ?, ?)")
\tfor i := 1; i <= 4000; i++ {
\t\tal := 1
\t\tif i > 3980 { al = 9 }
\t\tif _, err := stmt.ExecContext(ctx, i%300+1, fmt.Sprintf("SKU-%05d", i), al, i%5); err != nil { return err }
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }

\tvar plan string
\t_ = db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT id, sku_code FROM skus WHERE alert_level = 9 AND warehouse_id = 4").Scan(&plan)
\tfmt.Println("当前缺货预警执行计划:\\n", strings.TrimSpace(plan))
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tALTER TABLE skus
\t\t\tADD COLUMN alert_level TINYINT UNSIGNED NOT NULL DEFAULT 1 AFTER on_sale,
\t\t\tADD COLUMN warehouse_id TINYINT UNSIGNED NOT NULL DEFAULT 0 AFTER alert_level,
\t\t\tADD KEY idx_alert_wh (alert_level, warehouse_id);
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, backend_cat_id, sku_code, spec_desc, price_cents, stock, alert_level, warehouse_id) VALUES (?, 101, ?, REPEAT('S', 220), 19900, 10, ?, ?)")
\tfor i := 1; i <= 4000; i++ {
\t\tal := 1
\t\tif i > 3980 { al = 9 }
\t\tif _, err := stmt.ExecContext(ctx, i%300+1, fmt.Sprintf("SKU-%05d", i), al, i%5); err != nil { return err }
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE skus")
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE skus UPDATE HISTOGRAM ON alert_level WITH 16 BUCKETS")

\tvar plan string
\t_ = db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT id, sku_code FROM skus WHERE alert_level = 9 AND warehouse_id = 4").Scan(&plan)
\tfmt.Println("优化后缺货预警执行计划:\\n", strings.TrimSpace(plan))
\treturn nil`,
    verify: `var tree string
_ = db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT id, sku_code FROM skus WHERE alert_level = 9 AND warehouse_id = 4").Scan(&tree)
expect("稀疏缺货预警查询走索引查找（非 Table scan）", strings.Contains(tree, "Index lookup") && !strings.Contains(tree, "Table scan"), tree)

var histCount int
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM information_schema.COLUMN_STATISTICS WHERE SCHEMA_NAME='lab' AND TABLE_NAME='skus' AND COLUMN_NAME='alert_level'").Scan(&histCount)
expect("已为倾斜列 alert_level 采集直方图统计", histCount == 1, fmt.Sprintf("histograms=%d", histCount))

var commonTree string
_ = db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT id, sku_code FROM skus WHERE alert_level = 1").Scan(&commonTree)
expect("99.5% 健康库存 alert_level=1 理性走全表扫（验证 CBO 临界点）", strings.Contains(commonTree, "Table scan"), commonTree)`,
    task: '为 `skus` 建立 `idx_alert_wh (alert_level, warehouse_id)`，执行 `ANALYZE TABLE skus` 与 `UPDATE HISTOGRAM ON alert_level WITH 16 BUCKETS`，验证 0.5% 缺货预警走索引、99.5% 健康库存自动走全表扫。',
    hints: [
      '在 `ALTER TABLE skus` 中加上 `ADD KEY idx_alert_wh (alert_level, warehouse_id)`。',
      '批量插入后执行 `ANALYZE TABLE skus` 与 `ANALYZE TABLE skus UPDATE HISTOGRAM ON alert_level WITH 16 BUCKETS`。'
    ],
    question: '为什么在 `skus` 大表上执行 `WHERE alert_level = 1`（占全表 99.5% 数据）时，即使 `alert_level` 上有二级索引，MySQL 优化器也选择全表扫描？',
    options: [
      'InnoDB 二级索引最多只支持返回 1000 行',
      '走二级索引需要针对 99.5% 的行发起大量随机回表 I/O，总代价比顺序扫一遍聚簇索引更高，CBO 自动选择了代价更低的方案',
      'alert_level 是 TINYINT 类型无法走索引',
      '只有加了 ORDER BY 才能触发二级索引'
    ],
    answer: 1,
    explanation: '优化器的目标是总执行代价最低，而不是“必须走索引”。当回表比例高到一定阈值时，顺序扫描整棵聚簇索引远快于来回跳动的随机回表。',
    source: 'MySQL 8.4 Reference Manual - Optimizer Statistics'
  }
];
