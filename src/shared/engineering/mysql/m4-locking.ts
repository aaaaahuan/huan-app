import type { LessonSeed } from '../course';

export const mysqlModule4Locking: LessonSeed[] = [
  {
    id: 'db-row-lock-opt',
    module: '05 · 爆款秒杀、库存预占与死锁治理',
    tag: '行锁真相 · 乐观锁 CAS',
    shortTitle: 'Day 60：爆款秒杀、行锁真相与乐观锁 CAS',
    title: '货架秒杀防超卖：InnoDB 行锁加在索引上 & 乐观锁 CAS',
    minutes: 22,
    kind: '真实实验',
    goal: '认清 InnoDB 行锁加在索引记录上（无索引会锁整张聚簇索引！）的底层事实，并动手用乐观锁 CAS（版本号 + 有限重试）让 小欢甄选 20 并发抢 10 件限量爆款实现零超卖。',
    scenario: {
      title: '【小欢甄选 Day 60】限量 10 件爆款开抢，不仅超卖成负数，连带把全店其他商品也锁死了！',
      problem: '小欢甄选 促销按 `sku_code` 扣减 `skus` 库存：`UPDATE skus SET stock = stock - 1 WHERE sku_code = \'SKU-XH-LIMITED\'`。因为 `sku_code` 没建索引，并发下把无关商品全锁排队超时；同时先普通 `SELECT` 再 `UPDATE` 直接把 10 件库存打成负数！',
      impact: 'InnoDB 的行锁不是锁在“数据行”上，而是**锁在索引记录（Index Record）上**！没走索引就会沿着聚簇主键把扫过的所有行和间隙全锁死；而用唯一索引 + 乐观锁 `version` CAS（检查 `RowsAffected == 1`）才能优雅守住库存底线！'
    },
    commands: [
      { cmd: 'SELECT stock FROM skus WHERE id = 1 FOR UPDATE', desc: '悲观行锁：通过主键索引精准锁住单条 SKU' },
      { cmd: 'UPDATE skus SET stock = stock - 1, version = version + 1 WHERE sku_code = ? AND version = ? AND stock > 0', desc: '乐观锁 CAS：微秒级占锁，靠 RowsAffected == 1 判断是否抢占成功' },
      { cmd: 'SELECT LOCK_TYPE, LOCK_MODE, LOCK_DATA FROM performance_schema.data_locks', desc: '实时透视 InnoDB 当前持有的表意向锁与行锁明细' }
    ],
    body: `### 1. InnoDB 行锁的底层真相：锁在索引记录上！

- **命中主键索引**：直接锁住聚簇索引对应的那 1 条记录（\`LOCK_REC_NOT_GAP\`）；
- **命中二级索引**：先锁二级索引上的匹配项，再回表锁住聚簇索引上的对应主键记录（两把锁！）；
- **没命中任何索引（全表扫）**：InnoDB 沿着聚簇索引扫描全表，在 \`REPEATABLE READ\` 下会把扫描过的**所有行和所有间隙全锁住**！虽然 \`READ COMMITTED\` 会在 Server 层过滤不匹配行后释放多余锁，但扫描瞬间依然会引发大面积阻塞！

### 2. 秒杀防超卖三板斧对比：单条原子更新 vs 悲观锁 vs 乐观锁 CAS

| 维度 | 单条原子条件更新（\`WHERE stock >= ?\`） | 悲观锁（\`FOR UPDATE\`） | 乐观锁（\`version\` CAS + 重试） |
| --- | --- | --- | --- |
| 锁持有时间 | 仅单条 \`UPDATE\` 执行瞬间（微秒级） | 从 \`SELECT FOR UPDATE\` 到 \`COMMIT\` 全程 | 仅单条 \`UPDATE\` 执行瞬间 |
| 热点单 SKU 秒杀 | **数据库内效率最高**，无重试风暴 | 排队串行，但无无效重试 | 高冲突下 \`RowsAffected == 0\` 重试偏多，需设上限 |
| 适用场景 | 简单纯库存扣减 | 多 SKU 组合下单、复杂满减核验 | 读多写少、跨 HTTP 请求并发编辑防覆盖 |

### 3. 自有服务器秒杀热点行底层提示

在自己的服务器上扛单 SKU 超高并发秒杀时，如果 1000 个连接同时争抢同一条 \`skus\` 聚簇记录，InnoDB 行锁等待队列与死锁检测器（\`innodb_deadlock_detect\`）的遍历开销会骤增，甚至吃光 CPU：
- 常规高并发（数百 TPS）：用**单条原子 \`UPDATE\` / 极短事务 + 合理 \`innodb_lock_wait_timeout\`（如 3~5 秒）**；
- 极热单品（数千~数万 TPS）：在应用层加 **SKU 库存分桶（把 1000 件拆成 10 个子行各 100 件随机打散）** 或前置 Redis 预扣减，避免全流量撞击 InnoDB 同一行行锁！`,
    pitfalls: [
      {
        wrong: '乐观锁 `UPDATE ... WHERE sku_code = ? AND version = ?` 返回 `err == nil` 就认为扣减成功了！',
        right: '版本号不匹配时 SQL 不会报错，只是影响行数为 **0**！必须严格检查 `rowsAffected == 1`！'
      },
      {
        wrong: '高并发热点扣减下乐观锁写无限 `for {}` 重试，把数据库 CPU 打满 100%。',
        right: '乐观锁必须有上限重试次数与退避；极热单行直接用单条原子 SQL `UPDATE skus SET stock = stock - 1 WHERE id = ? AND stock >= 1` 效率最高！'
      }
    ],
    comparison: [
      { name: '单条原子条件更新', strength: '1 次 RTT、微秒级锁持有、天然免疫超卖与丢失更新', cost: '仅适合逻辑简单、单条 SQL 可表达的扣减' },
      { name: '悲观锁 FOR UPDATE', strength: '适合多步复杂下单（扣库存 + 写快照 + 写流水），无重试风暴', cost: '事务内全程占锁，切忌夹带网络 RPC' },
      { name: '乐观锁 CAS (version)', strength: '无跨请求长锁，适合冲突率中低与并发表单编辑', cost: '极热单行高冲突时会有重试消耗' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · InnoDB Locking (Record Locks)', note: '官方明确说明：InnoDB 行锁永远加在索引记录上', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-locking.html#innodb-record-locks' }
    ],
    imports: ['sync', 'sync/atomic'],
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE skus (
\t\t\tid BIGINT PRIMARY KEY,
\t\t\tsku_code VARCHAR(32) NOT NULL,
\t\t\tstock INT NOT NULL,
\t\t\tversion INT NOT NULL DEFAULT 0,
\t\t\tUNIQUE KEY uk_sku (sku_code)
\t\t) ENGINE=InnoDB;
\t\tINSERT INTO skus VALUES (1, 'SKU-XH-LIMITED', 10, 0);
\t\`)
\tif err != nil { return err }

\tvar bought, retries int64
\tvar wg sync.WaitGroup
\tfor i := 0; i < 20; i++ {
\t\twg.Add(1)
\t\tgo func() {
\t\t\tdefer wg.Done()
\t\t\tfor attempt := 0; attempt < 25; attempt++ {
\t\t\t\tvar stock, ver int
\t\t\t\tif err := db.QueryRowContext(ctx, "SELECT stock, version FROM skus WHERE sku_code = 'SKU-XH-LIMITED'").Scan(&stock, &ver); err != nil { return }
\t\t\t\tif stock <= 0 { return }
\t\t\t\tres, err := db.ExecContext(ctx, "UPDATE skus SET stock = stock - 1, version = version + 1 WHERE sku_code = 'SKU-XH-LIMITED' AND version = ? AND stock > 0", ver)
\t\t\t\tif err != nil { return }
\t\t\t\taff, _ := res.RowsAffected()
\t\t\t\tif aff == 1 {
\t\t\t\t\tatomic.AddInt64(&bought, 1)
\t\t\t\t\treturn
\t\t\t\t}
\t\t\t\tatomic.AddInt64(&retries, 1)
\t\t\t}
\t\t}()
\t}
\twg.Wait()
\tfmt.Printf("20 并发抢 10 件限量爆款 -> 成功成交=%d 件, CAS 冲突重试=%d 次\\n", bought, retries)
\treturn nil`,
    challenge: `\t// 故障复现：
\t// 1) skus 表没有给 sku_code 建索引，行锁退化为全表聚簇锁；
\t// 2) 20 个并发买家抢 10 件库存时，代码普通 SELECT 后直接 UPDATE SET stock = stock - 1，
\t//    既没带 version CAS 条件也没带 stock > 0 防护，导致严重超卖（stock 变负数且成交数 > 10）！
\t// 请修复：为 sku_code 建唯一索引，并改为带 version 的乐观锁 CAS + 重试，把成交结果写入 sale_summary 表。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE skus (
\t\t\tid BIGINT PRIMARY KEY,
\t\t\tsku_code VARCHAR(32) NOT NULL,
\t\t\tstock INT NOT NULL,
\t\t\tversion INT NOT NULL DEFAULT 0
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE sale_summary (id INT PRIMARY KEY, bought INT NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO skus VALUES (1, 'SKU-XH-LIMITED', 10, 0);
\t\`)
\tif err != nil { return err }

\tvar bought int64
\tvar wg sync.WaitGroup
\tfor i := 0; i < 20; i++ {
\t\twg.Add(1)
\t\tgo func() {
\t\t\tdefer wg.Done()
\t\t\tvar stock int
\t\t\tif err := db.QueryRowContext(ctx, "SELECT stock FROM skus WHERE sku_code = 'SKU-XH-LIMITED'").Scan(&stock); err != nil { return }
\t\t\tif stock <= 0 { return }
\t\t\t// Bug: 未校验 version 与 stock > 0，并发直接打穿库存！
\t\t\tif _, err := db.ExecContext(ctx, "UPDATE skus SET stock = stock - 1 WHERE sku_code = 'SKU-XH-LIMITED'"); err == nil {
\t\t\t\tatomic.AddInt64(&bought, 1)
\t\t\t}
\t\t}()
\t}
\twg.Wait()
\t_, err = db.ExecContext(ctx, "INSERT INTO sale_summary VALUES (1, ?)", bought)
\tfmt.Printf("当前成交=%d 件（若 > 10 即发生超卖！）\\n", bought)
\treturn err`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE skus (
\t\t\tid BIGINT PRIMARY KEY,
\t\t\tsku_code VARCHAR(32) NOT NULL,
\t\t\tstock INT NOT NULL,
\t\t\tversion INT NOT NULL DEFAULT 0,
\t\t\tUNIQUE KEY uk_sku (sku_code)
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE sale_summary (id INT PRIMARY KEY, bought INT NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO skus VALUES (1, 'SKU-XH-LIMITED', 10, 0);
\t\`)
\tif err != nil { return err }

\tvar bought int64
\tvar wg sync.WaitGroup
\tfor i := 0; i < 20; i++ {
\t\twg.Add(1)
\t\tgo func() {
\t\t\tdefer wg.Done()
\t\t\tfor attempt := 0; attempt < 30; attempt++ {
\t\t\t\tvar stock, ver int
\t\t\t\tif err := db.QueryRowContext(ctx, "SELECT stock, version FROM skus WHERE sku_code = 'SKU-XH-LIMITED'").Scan(&stock, &ver); err != nil { return }
\t\t\t\tif stock <= 0 { return }
\t\t\t\tres, err := db.ExecContext(ctx, "UPDATE skus SET stock = stock - 1, version = version + 1 WHERE sku_code = 'SKU-XH-LIMITED' AND version = ? AND stock > 0", ver)
\t\t\t\tif err != nil { return }
\t\t\t\taff, _ := res.RowsAffected()
\t\t\t\tif aff == 1 {
\t\t\t\t\tatomic.AddInt64(&bought, 1)
\t\t\t\t\treturn
\t\t\t\t}
\t\t\t}
\t\t}()
\t}
\twg.Wait()
\t_, err = db.ExecContext(ctx, "INSERT INTO sale_summary VALUES (1, ?)", bought)
\tfmt.Printf("修复后成交=%d 件（严格 10 件，零超卖！）\\n", bought)
\treturn err`,
    verify: `var stock, ver, hasIdx int
_ = db.QueryRowContext(ctx, "SELECT stock, version FROM skus WHERE id = 1").Scan(&stock, &ver)
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA='lab' AND TABLE_NAME='skus' AND COLUMN_NAME='sku_code'").Scan(&hasIdx)
expect("已为 skus.sku_code 建立索引，避免行锁退化为全表锁", hasIdx >= 1, fmt.Sprintf("sku_indexes=%d", hasIdx))
expect("剩余库存严格为 0（零超卖）", stock == 0, fmt.Sprintf("stock=%d", stock))
expect("乐观锁 version 严格推进 10 次", ver == 10, fmt.Sprintf("version=%d", ver))
var bought int
if err := db.QueryRowContext(ctx, "SELECT bought FROM sale_summary WHERE id = 1").Scan(&bought); err == nil {
	expect("实际成交订单数严格等于 10", bought == 10, fmt.Sprintf("bought=%d", bought))
}`,
    task: '为 `skus.sku_code` 添加唯一索引防止锁全表，并用乐观锁 CAS（`WHERE sku_code = ? AND version = ? AND stock > 0` + 检查 `RowsAffected == 1` + 重试循环）改造并发扣减，实现 20 并发抢 10 件严格成交 10 件、库存归 0、`version == 10`。',
    hints: [
      '建表时为 `sku_code` 加 `UNIQUE KEY uk_sku (sku_code)`。',
      '在每个 goroutine 中加有限次重试循环：读出 `(stock, ver)` → 若 `stock <= 0` 退出 → `UPDATE skus SET stock = stock - 1, version = version + 1 WHERE sku_code = ... AND version = ? AND stock > 0` → `RowsAffected() == 1` 才计入 `bought` 并退出。'
    ],
    question: '在 InnoDB `REPEATABLE READ` 下，对没有建索引的 `sku_code` 列执行 `UPDATE skus SET stock = stock - 1 WHERE sku_code = \'SKU-A\'`，InnoDB 实际会锁住什么？',
    options: [
      '只锁住 `sku_code = \'SKU-A\'` 这一行',
      'InnoDB 行锁加在索引记录上；由于无索引被迫全表扫描聚簇索引，会给聚簇索引上的全部记录与间隙加 X 锁，等效于锁整张表',
      '自动在内存中创建临时哈希索引后只锁 1 行',
      '报错拒绝执行 UPDATE'
    ],
    answer: 1,
    explanation: '这是生产环境最高发的“锁表”事故根因：并不是 InnoDB 没有行锁，而是你的 `WHERE` 条件没命中索引，InnoDB 只能沿着聚簇索引一路加锁！',
    source: 'MySQL 8.4 Reference Manual - InnoDB Record Locks'
  },
  {
    id: 'db-gap-nextkey-skip',
    module: '05 · 爆款秒杀、库存预占与死锁治理',
    tag: '库存预占 · 间隙锁 · SKIP LOCKED',
    shortTitle: 'Day 62：下单库存预占、间隙锁与超时自动回补',
    title: '成熟货架库存闭环：库存预占回补、Gap Lock 与 SKIP LOCKED',
    minutes: 25,
    kind: '真实实验',
    goal: '攻克电商库存系统的核心状态设计——「可售库存 `stock` + 预占库存 `reserved_stock` + 预占明细表 `stock_reservations`」，用 `performance_schema.data_locks` 透视 Gap/Next-Key Lock，并用 8 个并发 Worker 借助 `FOR UPDATE SKIP LOCKED` 无阻塞回收 24 笔超时未支付预占单！',
    scenario: {
      title: '【小欢甄选 Day 62】买家下单不付款把爆款库存全锁死了！8 个超时释放 Worker 并发扫 `stock_reservations` 又全堵在第 1 行！',
      problem: '真实 C 端下单不是直接“卖完不管”，而是：**提交订单瞬间把库存从 `stock` 挪进 `reserved_stock` 并记入 `stock_reservations(status=\'held\', expire_at=NOW()+15m)`**；如果 15 分钟未支付，后台关单 Worker 必须自动把预占库存回补给 `skus.stock`！但 8 个并发 Worker 用普通 `SELECT ... LIMIT 1 FOR UPDATE` 抢超时单时，全部卡在第一条记录排队超时！',
      impact: '用 `FOR UPDATE SKIP LOCKED` 让每个 Worker 直接跳过已被其他节点锁住的超时预占单，在同一个事务里「改预占单状态 `held → released` + 扣减 `reserved_stock` + 回补 `stock`」，实现零重复回补、零排队阻塞！'
    },
    commands: [
      { cmd: "SELECT id, sku_id, qty FROM stock_reservations WHERE status='held' AND expire_at <= NOW() ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED", desc: '无等待抢占超时未支付预占单，彻底消除多 Worker 锁排队' },
      { cmd: 'UPDATE skus SET stock = stock + ?, reserved_stock = reserved_stock - ? WHERE id = ?', desc: '同事务原子释放预占并回补可售库存，防止库存永久蒸发' },
      { cmd: 'SELECT INDEX_NAME, LOCK_MODE, LOCK_DATA FROM performance_schema.data_locks', desc: '实时透视 InnoDB 持有的 Record Lock / Gap Lock / Next-Key Lock' }
    ],
    body: `### 1. 模块关键设计：成熟 C 端货架的「两段式库存预占（Reserve → Confirm / Release）」

直接减 \`stock\` 应对不了“下单后 15 分钟未支付”的真实交易流！成熟货架必须拆出两个数字 + 一张预占明细表：
- **\`skus.stock\`**（当前可售库存）与 **\`skus.reserved_stock\`**（已下单待支付的预占库存）；
- **\`stock_reservations(id, order_no, sku_id, qty, status, expire_at)\`**（每笔订单的预占凭据）：
  1. **下单预占（Reserve）**：\`UPDATE skus SET stock = stock - ?, reserved_stock = reserved_stock + ? WHERE id = ? AND stock >= ?\`，同时插 \`stock_reservations(status='held')\`；
  2. **支付确认（Confirm）**：支付回调到来时，将预占单改 \`confirmed\`，并扣减 \`reserved_stock = reserved_stock - qty\`；
  3. **超时关单回补（Release）**：后台多 Worker 扫描 \`status = 'held' AND expire_at <= NOW()\`，将预占单改 \`released\`，同时执行 \`stock = stock + qty, reserved_stock = reserved_stock - qty\`，**把被羊毛党/弃单占走的库存秒级还回货架！**

### 2. 底层原理：InnoDB 的三种行锁与 \`SKIP LOCKED\` 并发队列

在 \`REPEATABLE READ\` 下，InnoDB 的行锁细分为：
1. **Record Lock（\`X,REC_NOT_GAP\`）**：只锁索引记录本身；
2. **Gap Lock（\`X,GAP\`）**：只锁两条记录之间的**开区间间隙**（防幻读插入！注意 Gap Lock 彼此兼容，但阻塞 Insert Intention Lock）；
3. **Next-Key Lock（\`X\`，左开右闭 \`(prev, curr]\`）**：记录锁 + 前置间隙锁，是 RR 默认行锁单位！

当 8 个后台 Worker 并发抢 \`stock_reservations\` 时：
- **普通 \`FOR UPDATE\`**：全部盯上 \`LIMIT 1\` 的第 1 条超时单干等放锁，8 并发退化成 1 并发；
- **\`FOR UPDATE SKIP LOCKED\`**：Worker 1 锁第 1 条，Worker 2 零等待直接跳过锁第 2 条……8 个 Worker 并行跑满，且单事务保证**绝不重复回补同一笔预占单**！

*(注：PostgreSQL 9.5+ 同样原生支持完全一致的 \`FOR UPDATE SKIP LOCKED\` 语法！)*`,
    pitfalls: [
      {
        wrong: '后台超时释放库存时，忘了把 `stock_reservations.status` 改 `released` 和 `skus` 回补放在同一个事务里。',
        right: '如果先回补库存再改状态时进程崩溃，下一次扫描会再次回补同一笔单，凭空变出幽灵库存！二者必须在同一事务内原子提交。'
      },
      {
        wrong: '以为 `SELECT ... WHERE id = 999 FOR UPDATE` 查不到行就什么锁都不加。',
        right: '在 `REPEATABLE READ` 下，查不存在的记录照样会加上 **Gap Lock**（锁住包含 999 的相邻间隙），可能阻塞并发 `INSERT`！'
      }
    ],
    comparison: [
      { name: 'FOR UPDATE（默认等待）', strength: '按序处理不漏行', cost: '多 Worker 抢超时关单队列头时全部串行阻塞，易锁超时' },
      { name: 'FOR UPDATE NOWAIT', strength: '遇锁立即报 Error 3572 快速失败', cost: '适合选座/抢单立刻提示冲突，不适合后台队列' },
      { name: 'FOR UPDATE SKIP LOCKED', strength: '零锁等待、零重复回补，轻松支撑数十并发 Worker 吞吐', cost: '只适用于可并行消费的队列任务（超时关单、Outbox 中继）' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · Locking Reads (NOWAIT & SKIP LOCKED)', note: '官方详解 SKIP LOCKED 任务队列模式与 NOWAIT 快速失败', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-locking-reads.html#innodb-locking-reads-nowait-skip-locked' },
      { title: 'MySQL 8.4 Manual · Gap Locks & Next-Key Locks', note: '间隙锁、临键锁与 supremum pseudo-record 机制', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-locking.html#innodb-gap-locks' }
    ],
    imports: ['sync', 'sync/atomic', 'time'],
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE skus (id INT PRIMARY KEY, stock INT NOT NULL, reserved_stock INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE stock_reservations (
\t\t\tid INT PRIMARY KEY,
\t\t\tsku_id INT NOT NULL,
\t\t\tqty INT NOT NULL,
\t\t\tstatus VARCHAR(16) NOT NULL,
\t\t\tworker_id INT NOT NULL DEFAULT 0,
\t\t\tKEY idx_status_id (status, id)
\t\t) ENGINE=InnoDB;
\t\tINSERT INTO skus VALUES (101, 0, 12), (102, 0, 12);
\t\`)
\tif err != nil { return err }
\tfor i := 1; i <= 24; i++ {
\t\tskuID := 101
\t\tif i%2 == 0 { skuID = 102 }
\t\t_, _ = db.ExecContext(ctx, "INSERT INTO stock_reservations(id, sku_id, qty, status) VALUES (?, ?, 1, 'held')", i, skuID)
\t}

\t// 演示 1：用 performance_schema.data_locks 观察 Next-Key / Gap Lock
\ttxProbe, _ := db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead})
\trows, _ := txProbe.QueryContext(ctx, "SELECT id FROM stock_reservations WHERE id BETWEEN 5 AND 7 FOR UPDATE")
\tfor rows.Next() {}
\t_ = rows.Close()
\tlockRows, _ := db.QueryContext(ctx, "SELECT INDEX_NAME, LOCK_MODE, LOCK_DATA FROM performance_schema.data_locks WHERE OBJECT_NAME='stock_reservations' AND LOCK_TYPE='RECORD'")
\tfmt.Println("当前 BETWEEN 5 AND 7 FOR UPDATE 持有的真实 InnoDB 锁:")
\tfor lockRows.Next() {
\t\tvar idx, mode, data sql.NullString
\t\t_ = lockRows.Scan(&idx, &mode, &data)
\t\tfmt.Printf("  index=%-10s mode=%-14s data=%s\\n", idx.String, mode.String, data.String)
\t}
\t_ = lockRows.Close()
\t_ = txProbe.Rollback()

\t// 演示 2：8 个并发 Worker 用 SKIP LOCKED 零阻塞回收 24 笔超时预占单并回补可售库存
\tvar released int64
\tvar wg sync.WaitGroup
\tstart := time.Now()
\tfor w := 1; w <= 8; w++ {
\t\twg.Add(1)
\t\tgo func(workerID int) {
\t\t\tdefer wg.Done()
\t\t\tfor {
\t\t\t\ttx, err := db.BeginTx(ctx, nil)
\t\t\t\tif err != nil { return }
\t\t\t\tvar resID, skuID, qty int
\t\t\t\terr = tx.QueryRowContext(ctx, "SELECT id, sku_id, qty FROM stock_reservations WHERE status = 'held' ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED").Scan(&resID, &skuID, &qty)
\t\t\t\tif err == sql.ErrNoRows { _ = tx.Rollback(); return }
\t\t\t\tif err != nil { _ = tx.Rollback(); return }
\t\t\t\ttime.Sleep(15 * time.Millisecond) // 模拟关单风控通知
\t\t\t\t_, _ = tx.ExecContext(ctx, "UPDATE stock_reservations SET status = 'released', worker_id = ? WHERE id = ?", workerID, resID)
\t\t\t\t_, _ = tx.ExecContext(ctx, "UPDATE skus SET stock = stock + ?, reserved_stock = reserved_stock - ? WHERE id = ?", qty, qty, skuID)
\t\t\t\tif err := tx.Commit(); err == nil { atomic.AddInt64(&released, 1) }
\t\t\t}
\t\t}(w)
\t}
\twg.Wait()
\tfmt.Printf("SKIP LOCKED 超时预占回收完成: %d/24 耗时 %dms\\n", released, time.Since(start).Milliseconds())
\treturn nil`,
    challenge: `\t// 故障复现：24 笔超时未支付预占单（SKU 101 与 102 各预占 12 件），8 个并发 Worker 负责关单回补库存（每单耗时 25ms）。
\t// 因为使用的是普通 FOR UPDATE（没加 SKIP LOCKED），8 个 Worker 全堵在第一条预占单上串行排队，总耗时 > 600ms！
\t// 请改用 FOR UPDATE SKIP LOCKED，让 8 个并发 Worker 在 350ms 内零阻塞释放全部 24 笔预占单并准确回补可售库存！
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE skus (id INT PRIMARY KEY, stock INT NOT NULL, reserved_stock INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE stock_reservations (
\t\t\tid INT PRIMARY KEY,
\t\t\tsku_id INT NOT NULL,
\t\t\tqty INT NOT NULL,
\t\t\tstatus VARCHAR(16) NOT NULL,
\t\t\tworker_id INT NOT NULL DEFAULT 0,
\t\t\tKEY idx_status_id (status, id)
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE queue_metrics (id INT PRIMARY KEY, elapsed_ms INT NOT NULL, err_count INT NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO skus VALUES (101, 0, 12), (102, 0, 12);
\t\`)
\tif err != nil { return err }
\tfor i := 1; i <= 24; i++ {
\t\tskuID := 101
\t\tif i%2 == 0 { skuID = 102 }
\t\t_, _ = db.ExecContext(ctx, "INSERT INTO stock_reservations(id, sku_id, qty, status) VALUES (?, ?, 1, 'held')", i, skuID)
\t}

\tvar errCnt int64
\tvar wg sync.WaitGroup
\tstart := time.Now()
\tfor w := 1; w <= 8; w++ {
\t\twg.Add(1)
\t\tgo func(workerID int) {
\t\t\tdefer wg.Done()
\t\t\tfor {
\t\t\t\ttx, err := db.BeginTx(ctx, nil)
\t\t\t\tif err != nil { atomic.AddInt64(&errCnt, 1); return }
\t\t\t\tvar resID, skuID, qty int
\t\t\t\t// Bug: 缺少 SKIP LOCKED，8 个并发回收 Worker 被迫串行排队！
\t\t\t\terr = tx.QueryRowContext(ctx, "SELECT id, sku_id, qty FROM stock_reservations WHERE status = 'held' ORDER BY id LIMIT 1 FOR UPDATE").Scan(&resID, &skuID, &qty)
\t\t\t\tif err == sql.ErrNoRows { _ = tx.Rollback(); return }
\t\t\t\tif err != nil { _ = tx.Rollback(); atomic.AddInt64(&errCnt, 1); return }
\t\t\t\ttime.Sleep(25 * time.Millisecond)
\t\t\t\t_, _ = tx.ExecContext(ctx, "UPDATE stock_reservations SET status = 'released', worker_id = ? WHERE id = ?", workerID, resID)
\t\t\t\t_, _ = tx.ExecContext(ctx, "UPDATE skus SET stock = stock + ?, reserved_stock = reserved_stock - ? WHERE id = ?", qty, qty, skuID)
\t\t\t\t_ = tx.Commit()
\t\t\t}
\t\t}(w)
\t}
\twg.Wait()
\telapsed := int(time.Since(start).Milliseconds())
\t_, err = db.ExecContext(ctx, "INSERT INTO queue_metrics VALUES (1, ?, ?)", elapsed, errCnt)
\tfmt.Printf("8 Worker 回收 24 笔预占单耗时=%dms, 错误数=%d\\n", elapsed, errCnt)
\treturn err`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE skus (id INT PRIMARY KEY, stock INT NOT NULL, reserved_stock INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE stock_reservations (
\t\t\tid INT PRIMARY KEY,
\t\t\tsku_id INT NOT NULL,
\t\t\tqty INT NOT NULL,
\t\t\tstatus VARCHAR(16) NOT NULL,
\t\t\tworker_id INT NOT NULL DEFAULT 0,
\t\t\tKEY idx_status_id (status, id)
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE queue_metrics (id INT PRIMARY KEY, elapsed_ms INT NOT NULL, err_count INT NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO skus VALUES (101, 0, 12), (102, 0, 12);
\t\`)
\tif err != nil { return err }
\tfor i := 1; i <= 24; i++ {
\t\tskuID := 101
\t\tif i%2 == 0 { skuID = 102 }
\t\t_, _ = db.ExecContext(ctx, "INSERT INTO stock_reservations(id, sku_id, qty, status) VALUES (?, ?, 1, 'held')", i, skuID)
\t}

\tvar errCnt int64
\tvar wg sync.WaitGroup
\tstart := time.Now()
\tfor w := 1; w <= 8; w++ {
\t\twg.Add(1)
\t\tgo func(workerID int) {
\t\t\tdefer wg.Done()
\t\t\tfor {
\t\t\t\ttx, err := db.BeginTx(ctx, nil)
\t\t\t\tif err != nil { atomic.AddInt64(&errCnt, 1); return }
\t\t\t\tvar resID, skuID, qty int
\t\t\t\terr = tx.QueryRowContext(ctx, "SELECT id, sku_id, qty FROM stock_reservations WHERE status = 'held' ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED").Scan(&resID, &skuID, &qty)
\t\t\t\tif err == sql.ErrNoRows { _ = tx.Rollback(); return }
\t\t\t\tif err != nil { _ = tx.Rollback(); atomic.AddInt64(&errCnt, 1); return }
\t\t\t\ttime.Sleep(25 * time.Millisecond)
\t\t\t\t_, _ = tx.ExecContext(ctx, "UPDATE stock_reservations SET status = 'released', worker_id = ? WHERE id = ?", workerID, resID)
\t\t\t\t_, _ = tx.ExecContext(ctx, "UPDATE skus SET stock = stock + ?, reserved_stock = reserved_stock - ? WHERE id = ?", qty, qty, skuID)
\t\t\t\t_ = tx.Commit()
\t\t\t}
\t\t}(w)
\t}
\twg.Wait()
\telapsed := int(time.Since(start).Milliseconds())
\t_, err = db.ExecContext(ctx, "INSERT INTO queue_metrics VALUES (1, ?, ?)", elapsed, errCnt)
\tfmt.Printf("SKIP LOCKED 优化后耗时=%dms, 错误数=%d\\n", elapsed, errCnt)
\treturn err`,
    verify: `var releasedCnt, distinctWorkers, totalStock, totalReserved int
_ = db.QueryRowContext(ctx, "SELECT COUNT(*), COUNT(DISTINCT worker_id) FROM stock_reservations WHERE status = 'released'").Scan(&releasedCnt, &distinctWorkers)
_ = db.QueryRowContext(ctx, "SELECT SUM(stock), SUM(reserved_stock) FROM skus").Scan(&totalStock, &totalReserved)
expect("全部 24 笔超时预占单已释放", releasedCnt == 24, fmt.Sprintf("released=%d", releasedCnt))
expect("24 件预占库存 100% 精准回补到 skus.stock（reserved_stock 归 0）", totalStock == 24 && totalReserved == 0, fmt.Sprintf("stock=%d reserved=%d", totalStock, totalReserved))
expect("多 Worker 真正并行分担（至少 4 个不同 Worker 参与）", distinctWorkers >= 4, fmt.Sprintf("workers=%d", distinctWorkers))
var elapsed, errs int
if err := db.QueryRowContext(ctx, "SELECT elapsed_ms, err_count FROM queue_metrics WHERE id = 1").Scan(&elapsed, &errs); err == nil {
	expect("零锁超时错误且并行耗时 < 350ms（无串行排队）", errs == 0 && elapsed < 350, fmt.Sprintf("elapsed=%dms errs=%d", elapsed, errs))
}`,
    task: '将超时预占单抢占 SQL 升级为 `FOR UPDATE SKIP LOCKED`，使 8 个并发 Worker 零错误、无串行排队地在 350ms 内释放全部 24 笔超时预占单，并将 24 件库存精准回补到 `skus.stock`（`reserved_stock` 归 0）。',
    hints: [
      '在 `SELECT id, sku_id, qty FROM stock_reservations WHERE status = \'held\' ORDER BY id LIMIT 1 FOR UPDATE` 末尾加上 `SKIP LOCKED`。',
      '每个任务处理 25ms，8 并发理论只需 3 轮 × 25ms ≈ 75~150ms，远低于串行排队的 600ms+！'
    ],
    question: '在 InnoDB `REPEATABLE READ` 下，关于 Gap Lock（间隙锁）的兼容性，下列哪项是正确的？',
    options: [
      '两个事务不能同时持有同一个间隙上的 Gap Lock',
      '两个事务可以同时持有同一个间隙上的 Gap Lock（彼此兼容），但 Gap Lock 会阻塞向该间隙插入新行的 Insert Intention Lock',
      'Gap Lock 只在 `READ COMMITTED` 下生效',
      'Gap Lock 会阻塞所有普通快照读 SELECT'
    ],
    answer: 1,
    explanation: 'Gap Lock 的唯一目的是“禁止往这个缝隙里插入新记录”，所以事务 A 和 B 可以同时锁住同一段空隙；但一旦两人都试图往该空隙里 `INSERT`，就会互相等待对方的 Gap Lock，立刻引爆经典间隙锁死锁！',
    source: 'MySQL 8.4 Reference Manual - Gap Locks & SKIP LOCKED'
  },
  {
    id: 'db-deadlock-order',
    module: '05 · 爆款秒杀、库存预占与死锁治理',
    tag: 'AB-BA 死锁 · 有序加锁',
    shortTitle: 'Day 65：多 SKU 购物车死锁复现与有序加锁根治',
    title: '多 SKU 购物车交叉死锁：Error 1213 复现与主键升序加锁根治',
    minutes: 24,
    kind: '真实实验',
    goal: '用真实双 goroutine 模拟买家 A 买 `[SKU 1, SKU 2]`、买家 B 买 `[SKU 2, SKU 1]` 亲手引爆 InnoDB `Error 1213 (40001)` 死锁，读懂等待图，并用“统一按 `sku_id` 升序加锁”从数学上彻底根治！',
    scenario: {
      title: '【小欢甄选 Day 65】大促购物车组合下单高峰期频报 `Error 1213: Deadlock found when trying to get lock`！',
      problem: '买家 A 购物车顺序是 `[SKU 1 耳机, SKU 2 键盘]`，下单先锁 SKU 1 再锁 SKU 2；同一毫秒买家 B 购物车顺序是 `[SKU 2 键盘, SKU 1 耳机]`，先锁 SKU 2 再锁 SKU 1。两个事务各攥住对方要的 SKU 行锁，形成环路死锁！',
      impact: 'InnoDB 死锁检测器（Wait-for Graph）立刻发现环路并强行回滚牺牲者事务报 `Error 1213`。只要在进入事务加锁前，把订单内的 `sku_ids` 统一按升序排列，等待图变成有向无环图（DAG），95% 的死锁从根源消灭！'
    },
    commands: [
      { cmd: 'SHOW ENGINE INNODB STATUS', desc: '查看 LATEST DETECTED DEADLOCK 段的完整死锁现场与持锁/等锁 SQL' },
      { cmd: 'SELECT id, stock FROM skus WHERE id IN (?, ?) ORDER BY id FOR UPDATE', desc: '按主键升序一次性有序锁定多条 SKU，从数学上打破死锁环路' },
      { cmd: "SHOW VARIABLES LIKE 'innodb_deadlock_detect'", desc: '查看是否开启实时死锁检测（默认 ON）' }
    ],
    body: `### 1. InnoDB 发现死锁后会发生什么？

InnoDB 默认开启 \`innodb_deadlock_detect = ON\`：
1. 每当一个事务需要等待行锁，InnoDB 沿着等待图（Wait-for Graph）深度搜索是否存在环路；
2. 一旦发现环路（例如 \`TxA -> TxB -> TxA\`），**毫秒级即时打破死锁**，而不会傻等 \`innodb_lock_wait_timeout\`（默认 50 秒）；
3. 选择代价最小的事务（按 Undo 记录数/锁定行数评估）回滚，并返回 **\`Error 1213 (40001): Deadlock found when trying to get lock; try restarting transaction\`**。

### 2. 小欢甄选 死锁治理的“预防 + 兜底”双保险

1. **第一层（预防，根治 95% 死锁）——全局一致的加锁顺序**：
   - 凡是涉及多行更新（多 SKU 购物车扣库存、批量调价、跨仓调拨），**进事务前必须先按主键（如 \`sku_id\`）升序排序再加锁**！
   - 只要所有事务都遵循“先锁小 ID，再锁大 ID”，等待图就必然是有向无环图（DAG），**数学上不可能出现 AB-BA 死锁**！
2. **第二层（兜底）——识别 SQLSTATE \`40001\` / MySQL 1213 做有限次退避重试**：
   - 在复杂二级索引 / Gap Lock 场景中，仍可能出现偶发死锁；
   - 遇到 \`1213\`（或锁超时 \`1205\`）时，在应用层对**整个事务函数**做 3~5 次随机退避重试（注意：必须重试整个事务，不能只重试失败的那一条 SQL，因为原事务已被回滚！）。

> **进入下一阶段预告**：阶段 05 锁机制与死锁治理通关！**Day 80（阶段 06）** 小欢甄选 迎来双 11 生产级抗压工程与自有服务器底层调优——大促铺货 \`fsync\`、机房真实 \`SIGKILL\` 断电恢复、货架瀑布流 Keyset 深分页、SPU 卡片 N+1、Go 连接池泄漏与 Linux/MySQL 参数核算，以及 **B 端范式写库 → Outbox → C 端货架读宽表（CQRS）+ 零停机加列**！`,
    pitfalls: [
      {
        wrong: '捕获到 1213 死锁错误后，在同一个 `tx` 里重试那条失败的 `UPDATE`。',
        right: '死锁发生时 InnoDB 已经把**整个事务**回滚了！必须重新调用 `db.BeginTx()` 从头重跑完整事务逻辑。'
      },
      {
        wrong: '直接按前端 JSON 数组传来的 `sku_ids` 原始顺序循环加锁扣库存。',
        right: '不同用户加购顺序不同，必然形成 `[101, 205]` vs `[205, 101]` 并发死锁！进事务前必须先排序并合并重复 SKU！'
      }
    ],
    comparison: [
      { name: '按购物车原序加锁', strength: '写法随意，无需排序', cost: '并发交叉下单必然触发 Error 1213 死锁回滚' },
      { name: '统一按 sku_id 升序加锁', strength: '打破环路依赖，从源头实现零死锁、零无谓回滚', cost: '需要团队规范并在进入事务前对 SKU 列表升序排序' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · Deadlocks in InnoDB', note: '官方详解死锁检测、牺牲者选择与如何最小化死锁', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-deadlocks.html' }
    ],
    imports: ['sync', 'sync/atomic', 'time'],
    runtimeOptions: { lockWaitTimeout: 4, innodbDeadlockDetect: true },
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE skus (id INT PRIMARY KEY, title VARCHAR(32) NOT NULL, stock INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE cart_audit (id INT PRIMARY KEY, ok_cnt INT NOT NULL, deadlock_cnt INT NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO skus VALUES (1, '小欢甄选降噪耳机', 100), (2, '小欢甄选机械键盘', 100);
\t\`)
\tif err != nil { return err }

\tcheckoutPair := func(skuA, skuB int) error {
\t\ttx, err := db.BeginTx(ctx, nil)
\t\tif err != nil { return err }
\t\tdefer tx.Rollback()

\t\t// 核心：无论买家加购顺序如何，永远按 sku_id 升序加锁！
\t\tfirst, second := skuA, skuB
\t\tif first > second { first, second = second, first }
\t\tvar st int
\t\tif err := tx.QueryRowContext(ctx, "SELECT stock FROM skus WHERE id = ? FOR UPDATE", first).Scan(&st); err != nil { return err }
\t\tif err := tx.QueryRowContext(ctx, "SELECT stock FROM skus WHERE id = ? FOR UPDATE", second).Scan(&st); err != nil { return err }

\t\tif _, err := tx.ExecContext(ctx, "UPDATE skus SET stock = stock - 1 WHERE id = ?", skuA); err != nil { return err }
\t\tif _, err := tx.ExecContext(ctx, "UPDATE skus SET stock = stock - 1 WHERE id = ?", skuB); err != nil { return err }
\t\treturn tx.Commit()
\t}

\tvar okCnt, deadlocks int64
\tvar wg sync.WaitGroup
\tstart := time.Now()
\tfor round := 0; round < 20; round++ {
\t\twg.Add(2)
\t\tgo func() {
\t\t\tdefer wg.Done()
\t\t\tif err := checkoutPair(1, 2); err != nil { atomic.AddInt64(&deadlocks, 1) } else { atomic.AddInt64(&okCnt, 1) }
\t\t}()
\t\tgo func() {
\t\t\tdefer wg.Done()
\t\t\tif err := checkoutPair(2, 1); err != nil { atomic.AddInt64(&deadlocks, 1) } else { atomic.AddInt64(&okCnt, 1) }
\t\t}()
\t}
\twg.Wait()
\t_, err = db.ExecContext(ctx, "INSERT INTO cart_audit VALUES (1, ?, ?)", okCnt, deadlocks)
\tfmt.Printf("40 笔并发交叉购物车下单完成 -> 成功=%d, 死锁=%d, 耗时=%dms\\n", okCnt, deadlocks, time.Since(start).Milliseconds())
\treturn err`,
    challenge: `\t// 故障复现：40 笔并发双 SKU 购物车下单（[1,2] 与 [2,1]）各自按前端传来的 (skuA -> skuB) 顺序加锁，
\t// 必然触发真实的 InnoDB Error 1213 AB-BA 死锁！请改为按 sku_id 升序加锁消除全部死锁。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE skus (id INT PRIMARY KEY, title VARCHAR(32) NOT NULL, stock INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE cart_audit (id INT PRIMARY KEY, ok_cnt INT NOT NULL, deadlock_cnt INT NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO skus VALUES (1, '小欢甄选降噪耳机', 100), (2, '小欢甄选机械键盘', 100);
\t\`)
\tif err != nil { return err }

\tcheckoutPair := func(skuA, skuB int) error {
\t\ttx, err := db.BeginTx(ctx, nil)
\t\tif err != nil { return err }
\t\tdefer tx.Rollback()

\t\t// Bug: 按购物车原序先锁 skuA 再锁 skuB，[1,2] 与 [2,1] 并发必爆 AB-BA 死锁！
\t\tvar st int
\t\tif err := tx.QueryRowContext(ctx, "SELECT stock FROM skus WHERE id = ? FOR UPDATE", skuA).Scan(&st); err != nil { return err }
\t\ttime.Sleep(3 * time.Millisecond)
\t\tif err := tx.QueryRowContext(ctx, "SELECT stock FROM skus WHERE id = ? FOR UPDATE", skuB).Scan(&st); err != nil { return err }

\t\tif _, err := tx.ExecContext(ctx, "UPDATE skus SET stock = stock - 1 WHERE id = ?", skuA); err != nil { return err }
\t\tif _, err := tx.ExecContext(ctx, "UPDATE skus SET stock = stock - 1 WHERE id = ?", skuB); err != nil { return err }
\t\treturn tx.Commit()
\t}

\tvar okCnt, deadlocks int64
\tvar wg sync.WaitGroup
\tfor round := 0; round < 20; round++ {
\t\twg.Add(2)
\t\tgo func() {
\t\t\tdefer wg.Done()
\t\t\tif err := checkoutPair(1, 2); err != nil {
\t\t\t\tfmt.Println("[1,2] 死锁/失败:", err)
\t\t\t\tatomic.AddInt64(&deadlocks, 1)
\t\t\t} else { atomic.AddInt64(&okCnt, 1) }
\t\t}()
\t\tgo func() {
\t\t\tdefer wg.Done()
\t\t\tif err := checkoutPair(2, 1); err != nil {
\t\t\t\tfmt.Println("[2,1] 死锁/失败:", err)
\t\t\t\tatomic.AddInt64(&deadlocks, 1)
\t\t\t} else { atomic.AddInt64(&okCnt, 1) }
\t\t}()
\t}
\twg.Wait()
\t_, err = db.ExecContext(ctx, "INSERT INTO cart_audit VALUES (1, ?, ?)", okCnt, deadlocks)
\tfmt.Printf("当前结果 -> 成功=%d/40, 死锁/失败=%d\\n", okCnt, deadlocks)
\treturn err`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE skus (id INT PRIMARY KEY, title VARCHAR(32) NOT NULL, stock INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE cart_audit (id INT PRIMARY KEY, ok_cnt INT NOT NULL, deadlock_cnt INT NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO skus VALUES (1, '小欢甄选降噪耳机', 100), (2, '小欢甄选机械键盘', 100);
\t\`)
\tif err != nil { return err }

\tcheckoutPair := func(skuA, skuB int) error {
\t\ttx, err := db.BeginTx(ctx, nil)
\t\tif err != nil { return err }
\t\tdefer tx.Rollback()

\t\tfirst, second := skuA, skuB
\t\tif first > second { first, second = second, first }
\t\tvar st int
\t\tif err := tx.QueryRowContext(ctx, "SELECT stock FROM skus WHERE id = ? FOR UPDATE", first).Scan(&st); err != nil { return err }
\t\ttime.Sleep(3 * time.Millisecond)
\t\tif err := tx.QueryRowContext(ctx, "SELECT stock FROM skus WHERE id = ? FOR UPDATE", second).Scan(&st); err != nil { return err }

\t\tif _, err := tx.ExecContext(ctx, "UPDATE skus SET stock = stock - 1 WHERE id = ?", skuA); err != nil { return err }
\t\tif _, err := tx.ExecContext(ctx, "UPDATE skus SET stock = stock - 1 WHERE id = ?", skuB); err != nil { return err }
\t\treturn tx.Commit()
\t}

\tvar okCnt, deadlocks int64
\tvar wg sync.WaitGroup
\tfor round := 0; round < 20; round++ {
\t\twg.Add(2)
\t\tgo func() {
\t\t\tdefer wg.Done()
\t\t\tif err := checkoutPair(1, 2); err != nil { atomic.AddInt64(&deadlocks, 1) } else { atomic.AddInt64(&okCnt, 1) }
\t\t}()
\t\tgo func() {
\t\t\tdefer wg.Done()
\t\t\tif err := checkoutPair(2, 1); err != nil { atomic.AddInt64(&deadlocks, 1) } else { atomic.AddInt64(&okCnt, 1) }
\t\t}()
\t}
\twg.Wait()
\t_, err = db.ExecContext(ctx, "INSERT INTO cart_audit VALUES (1, ?, ?)", okCnt, deadlocks)
\tfmt.Printf("有序加锁修复后 -> 成功=%d/40, 死锁=%d\\n", okCnt, deadlocks)
\treturn err`,
    verify: `var okCnt, deadlocks, s1, s2 int
_ = db.QueryRowContext(ctx, "SELECT ok_cnt, deadlock_cnt FROM cart_audit WHERE id = 1").Scan(&okCnt, &deadlocks)
_ = db.QueryRowContext(ctx, "SELECT stock FROM skus WHERE id = 1").Scan(&s1)
_ = db.QueryRowContext(ctx, "SELECT stock FROM skus WHERE id = 2").Scan(&s2)
expect("40 笔并发交叉多 SKU 购物车下单全部成功且 0 死锁", okCnt == 40 && deadlocks == 0, fmt.Sprintf("ok=%d deadlocks=%d", okCnt, deadlocks))
expect("两款 SKU 各扣减 40 件，剩余库存严格为 60 与 60", s1 == 60 && s2 == 60, fmt.Sprintf("sku1=%d sku2=%d", s1, s2))`,
    task: '修改 `checkoutPair` 函数，在两次 `SELECT ... FOR UPDATE` 之前先将 `(skuA, skuB)` 按主键升序排成 `(first, second)` 再依次加锁，使 40 笔并发交叉购物车下单实现 40/40 成功、0 死锁且双 SKU 库存严格剩余 60。',
    hints: [
      '定义 `first, second := skuA, skuB; if first > second { first, second = second, first }`，先锁 `first` 再锁 `second`。',
      '锁住两行之后再分别扣减 `skuA` 和 `skuB` 的库存并提交。'
    ],
    question: '高并发下单接口中，一笔购物车订单可能包含多个商品 SKU，如何从架构上避免多笔多 SKU 订单并发扣库存时产生 AB-BA 死锁？',
    options: [
      '把 `innodb_deadlock_detect` 关掉',
      '在开启事务或加锁扣减前，将订单内的 `sku_id` 列表统一按升序排序后再逐一加锁扣减',
      '把隔离级别改成 READ UNCOMMITTED',
      '给每个商品单独建一张表'
    ],
    answer: 1,
    explanation: '对多资源加锁统一按固定全序（如 `sku_id` 升序）排序，可彻底消除锁等待环路；再配合应用层针对 `Error 1213` 的有限次整事务重试，就是生产级标准防御体系。',
    source: 'MySQL 8.4 Reference Manual - Deadlocks in InnoDB'
  }
];
