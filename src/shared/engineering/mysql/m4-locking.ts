import type { LessonSeed } from '../course';
import {
  BASE_SCHEMA_AFTER_L16,
  BASE_SCHEMA_AFTER_L20,
  BASE_SCHEMA_AFTER_L21
} from './mall-schema';

export const mysqlModule4Locking: LessonSeed[] = [
  {
    id: 'db-row-lock-opt',
    module: '05 · 爆款秒杀、库存预占与死锁治理',
    tag: '行锁真相 · 乐观锁 CAS',
    shortTitle: 'Day 60：爆款秒杀、skus 行锁与乐观锁 CAS',
    title: '货架秒杀防超卖：InnoDB 行锁加在索引上 & 演进 skus.version 乐观锁',
    minutes: 22,
    kind: '真实实验',
    goal: '认清 InnoDB 行锁加在索引记录上（没命中索引就沿着聚簇索引锁全表！）的底层事实，反过来演进 `skus` 表新增 `version` 乐观锁字段，让「小欢甄选」20 并发抢 10 件限量爆款实现零超卖、零锁表！',
    scenario: {
      title: '【小欢甄选 Day 60】大促限量 10 件爆款开抢，不仅并发击穿库存，连带把全店无关商品也锁死了！',
      problem: '秒杀接口按 `sku_code` 扣减 `skus` 库存。如果 `uk_sku_code` 索引缺失，一条 `UPDATE skus SET stock = stock - 1 WHERE sku_code = ?` 会把无关商品全锁排队；而先普通 `SELECT stock` 再无条件 `UPDATE` 更是直接发生并发超卖！',
      impact: 'InnoDB 的行锁不是锁在“数据行”上，而是**锁在索引记录（Index Record）上**！必须保证唯一索引命中，并演进 `skus` 增加 `version` 列配合乐观锁 CAS（校验 `RowsAffected() == 1`）守住库存底线！'
    },
    deliverable: {
      inherited: '阶段 01~04 建成的 11 张表（`skus` 已有 `uk_sku_code`）',
      items: [
        { action: 'evolve', target: 'ALTER TABLE skus', detail: '新增 version INT UNSIGNED 乐观锁版本号列' },
        { action: 'service', target: 'seckillOptimisticCAS', detail: 'Go 服务：uk_sku_code 精准行锁 + version CAS 有限次重试抢购' }
      ],
      serviceOutput: 'OrderService.SeckillSKUOptimistic(skuCode)：20 并发抢 10 件严格成交 10 件、version==10',
      verificationGoal: 'skus.sku_code 保留索引、库存严格归 0、version==10、成交单数严格为 10',
      mallTables: ['spus', 'skus', 'categories', 'category_mappings', 'shelves', 'shelf_items', 'spu_drafts', 'spu_details', 'orders', 'order_items', 'payment_webhooks']
    },
    commands: [
      { cmd: 'SELECT stock FROM skus WHERE id = 1 FOR UPDATE', desc: '悲观行锁：通过主键索引精准锁住单条 SKU' },
      { cmd: 'UPDATE skus SET stock = stock - 1, version = version + 1 WHERE sku_code = ? AND version = ? AND stock > 0', desc: '乐观锁 CAS：微秒级占锁，靠 RowsAffected == 1 判断抢占成败' },
      { cmd: 'SELECT LOCK_TYPE, LOCK_MODE, LOCK_DATA FROM performance_schema.data_locks', desc: '实时透视 InnoDB 当前持有的表意向锁与行锁明细' }
    ],
    body: `### 承接阶段 04：商城交易闭环通了，大促秒杀流量来了！

进入 **Day 60**，商城迎来 10 件限量爆款 \`SKU-XH-LIMITED\` 秒杀。很多同学写防超卖时最容易踩两个坑：**第一个坑是把逻辑写在 Go 代码里先查再扣；第二个坑是“明明只抢 1 件商品，怎么连全店其它商品下单一起卡死了？”**

---

### 1. 底层真相：InnoDB 的行锁，锁的根本不是“行”，而是“索引记录”！

这句话是吃透 MySQL 并发锁的第一把钥匙：InnoDB 顺着什么路径找到这行数据，它就把锁加在那个路径的索引条目上：

| \`UPDATE / FOR UPDATE\` 的查找条件 | 实际加锁范围 | 并发后果 |
| --- | --- | --- |
| **命中主键 \`WHERE id = 1\`** | 精确锁住聚簇索引上的 **这 1 条记录**（\`LOCK_REC_NOT_GAP\`） | ✅ 极好！全店其他商品完全不受影响 |
| **命中唯一二级索引 \`WHERE sku_code = 'SKU-XH-LIMITED'\`** | 先锁二级索引 \`uk_sku_code\` 上的这一项，再回表锁住聚簇主键那 **1 条记录** | ✅ 精准锁 1 个商品 |
| **没命中索引（比如 \`uk_sku_code\` 丢了 / 索引失效）** | **必须沿着聚簇主键全表扫描！** 在默认 \`REPEATABLE READ\` 下，**凡是扫过的所有行 + 所有间隙全部上锁！** | 💥 **全表实质锁死！** 买家只是买款完全不相干的键盘也要原地干等！ |

*(你可以在本节用 \`SELECT LOCK_TYPE, LOCK_MODE, LOCK_DATA FROM performance_schema.data_locks\` 亲眼看到两种截然不同的锁明细。)*

---

### 2. 秒杀防超卖：为什么“先 SELECT 后 UPDATE”必超卖，该选哪种锁？

看看常见反面代码怎么击穿库存（假设剩最后 \`stock = 1\`）：
- 并发请求 A 和 B 同时执行普通 \`SELECT stock FROM skus\` → 都读到 \`stock = 1\`；
- 各自判断 \`1 >= 1\` 成立，然后各自执行 \`UPDATE skus SET stock = stock - 1\` → 库存直接被扣成 **\`-1\`** 或变成 **多卖 1 件**！

生产环境防超卖主要有 **3 种正统武器**，按场景对号入座：

| 维度 | 方案①：单条原子条件更新（极热单品最强） | 方案②：悲观锁（\`SELECT ... FOR UPDATE\`） | 方案③：乐观锁（\`version\` CAS + 有限重试） |
| --- | --- | --- | --- |
| **SQL 写法** | \`UPDATE skus SET stock=stock-1 WHERE id=? AND stock>=1\` | 先 \`SELECT ... FOR UPDATE\` 锁定，再查算扣减提交 | \`UPDATE skus SET stock=stock-1, version=version+1 WHERE sku_code=? AND version=? AND stock>0\` |
| **锁持有时间** | 仅单条 \`UPDATE\` 执行瞬间（微秒级） | 从 \`FOR UPDATE\` 到 \`COMMIT\` 整个事务期间 | 仅单条 \`UPDATE\` 执行瞬间 |
| **怎么判成败？** | **检查 \`RowsAffected() == 1\`！**（为 0 即售罄） | 事务内直接校验读出来的最新 \`stock\` | **检查 \`RowsAffected() == 1\`！**（为 0 说明被别人抢先改了版本号，重读版本号再试） |
| **最适合什么？** | 单纯只扣 1 个字段库存的超高并发秒杀 | 多步复杂下单（扣多个 SKU + 写订单快照 + 写流水） | 冲突中低、跨请求编辑或后台并发防覆盖 |

**极容易踩坑的一个 Go 细节**：用方案①或方案③时，版本冲突或库存不足**MySQL 绝对不会返回 \`err\`**，\`err == nil\` 只是 SQL 合法执行了——**真正决定抢占是否成功的唯一凭据是 \`aff, _ := res.RowsAffected(); aff == 1\`**！（且方案③乐观锁重试必须设上限次数，防止高冲突时 \`for\` 死循环打满 CPU。）

> **下一步演进预告**：秒杀扣成功了，但如果买家下单后 **15 分钟不付款**，占走的爆款库存难道永远锁死不还给货架吗？**第 21 节（Day 62）** 我们演进 \`skus\` 增加预占库存 \`reserved_stock\` 并建 \`stock_reservations\` 表，用 8 个并发 Worker + \`SKIP LOCKED\` 秒级自动回收超时预占库存！`,
    pitfalls: [
      {
        wrong: '乐观锁 `UPDATE ... WHERE sku_code = ? AND version = ?` 返回 `err == nil` 就认为扣减成功了！',
        right: '版本号不匹配时 SQL 不会报错，只是影响行数为 **0**！必须严格检查 `rowsAffected == 1`！'
      },
      {
        wrong: '高并发热点扣减下乐观锁写无限 `for {}` 重试，把数据库 CPU 打满 100%。',
        right: '乐观锁必须有上限重试次数；极热单行直接用单条原子 SQL `UPDATE skus SET stock = stock - 1 WHERE id = ? AND stock >= 1` 效率最高！'
      }
    ],
    comparison: [
      { name: '单条原子条件更新', strength: '1 次 RTT、微秒级锁持有、天然免疫超卖', cost: '仅适合单条 SQL 可表达的纯扣减' },
      { name: '悲观锁 FOR UPDATE', strength: '适合多步复杂下单（扣库存 + 写快照 + 写流水）', cost: '事务内全程占锁，切忌夹带外部网络 RPC' },
      { name: '乐观锁 CAS (version)', strength: '无跨请求长锁，适合冲突中低与跨请求防覆盖', cost: '极热单行高冲突时会有重试消耗' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · InnoDB Locking (Record Locks)', note: '官方明确说明：InnoDB 行锁永远加在索引记录上', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-locking.html#innodb-record-locks' }
    ],
    baseSchema: BASE_SCHEMA_AFTER_L16,
    imports: ['sync', 'sync/atomic'],
    example: `\t// 1) 为继承的 skus 表新增乐观锁版本号 version 列，并录入 10 件限量爆款
\t_, err := db.ExecContext(ctx, \`
\t\tALTER TABLE skus ADD COLUMN version INT UNSIGNED NOT NULL DEFAULT 0 AFTER alert_level;
\t\tINSERT INTO skus(id, spu_id, backend_cat_id, sku_code, price_cents, stock, version)
\t\tVALUES (1, 101, 102, 'SKU-XH-LIMITED', 29900, 10, 0);
\t\tCREATE TABLE sale_summary (id INT PRIMARY KEY, bought INT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\tvar bought, retries int64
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
\t\t\t\tatomic.AddInt64(&retries, 1)
\t\t\t}
\t\t}()
\t}
\twg.Wait()
\t_, err = db.ExecContext(ctx, "INSERT INTO sale_summary VALUES (1, ?)", bought)
\tfmt.Printf("20 并发抢 10 件限量爆款 -> 成功成交=%d 件, CAS 冲突重试=%d 次\\n", bought, retries)
\treturn err`,
    challenge: `\t// 故障复现：
\t// 1) 故障现场人为删掉了 skus.uk_sku_code 索引，行锁退化为全表聚簇锁！
\t// 2) 20 个并发买家抢 10 件库存时，代码普通 SELECT 后直接 UPDATE SET stock = stock - 1，既没带 version CAS 条件也没带 stock > 0 防护！
\t// 请修复：保留 uk_sku_code 索引，并改用带 version 的乐观锁 CAS + 有限次重试，确保严格成交 10 件且 version == 10。
\t_, err := db.ExecContext(ctx, \`
\t\tALTER TABLE skus
\t\t\tADD COLUMN version INT UNSIGNED NOT NULL DEFAULT 0 AFTER alert_level,
\t\t\tDROP INDEX uk_sku_code;
\t\tINSERT INTO skus(id, spu_id, backend_cat_id, sku_code, price_cents, stock, version)
\t\tVALUES (1, 101, 102, 'SKU-XH-LIMITED', 29900, 10, 0);
\t\tCREATE TABLE sale_summary (id INT PRIMARY KEY, bought INT NOT NULL) ENGINE=InnoDB;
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
\t\t\t// Bug: 未校验 version 与 stock > 0，高并发超卖或触发 UNSIGNED 溢出报错！
\t\t\tif _, err := db.ExecContext(ctx, "UPDATE skus SET stock = stock - 1 WHERE sku_code = 'SKU-XH-LIMITED'"); err == nil {
\t\t\t\tatomic.AddInt64(&bought, 1)
\t\t\t}
\t\t}()
\t}
\twg.Wait()
\t_, err = db.ExecContext(ctx, "INSERT INTO sale_summary VALUES (1, ?)", bought)
\tfmt.Printf("当前成交=%d 件（缺少索引与 version CAS 保护！）\\n", bought)
\treturn err`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tALTER TABLE skus ADD COLUMN version INT UNSIGNED NOT NULL DEFAULT 0 AFTER alert_level;
\t\tINSERT INTO skus(id, spu_id, backend_cat_id, sku_code, price_cents, stock, version)
\t\tVALUES (1, 101, 102, 'SKU-XH-LIMITED', 29900, 10, 0);
\t\tCREATE TABLE sale_summary (id INT PRIMARY KEY, bought INT NOT NULL) ENGINE=InnoDB;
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
expect("skus.sku_code 保留唯一索引，避免行锁退化为全表锁", hasIdx >= 1, fmt.Sprintf("sku_indexes=%d", hasIdx))
expect("剩余库存严格为 0（零超卖）", stock == 0, fmt.Sprintf("stock=%d", stock))
expect("乐观锁 version 严格推进 10 次", ver == 10, fmt.Sprintf("version=%d", ver))
var bought int
if err := db.QueryRowContext(ctx, "SELECT bought FROM sale_summary WHERE id = 1").Scan(&bought); err == nil {
	expect("实际成交订单数严格等于 10", bought == 10, fmt.Sprintf("bought=%d", bought))
}`,
    task: '恢复/保留 `skus.uk_sku_code` 索引防止锁全表，并用乐观锁 CAS（`WHERE sku_code = ? AND version = ? AND stock > 0` + 检查 `RowsAffected == 1` + 重试循环）改造并发秒杀，确保严格成交 10 件、库存归 0、`version == 10`。',
    hints: [
      '删掉故障代码中的 `DROP INDEX uk_sku_code`。',
      '每个 goroutine 内循环读取 `(stock, ver)` → 若 `stock <= 0` 退出 → 执行带 `AND version = ? AND stock > 0` 的更新并判断 `RowsAffected() == 1`。'
    ],
    question: '在 InnoDB `REPEATABLE READ` 下，对没有建索引的 `sku_code` 列执行 `UPDATE skus SET stock = stock - 1 WHERE sku_code = \'SKU-A\'`，InnoDB 实际会锁住什么？',
    options: [
      '只锁住 `sku_code = \'SKU-A\'` 这一行',
      'InnoDB 行锁加在索引记录上；由于无索引被迫全表扫描聚簇索引，会给聚簇索引上的全部记录与间隙加 X 锁，等效于锁整张表',
      '自动在内存中创建临时哈希索引后只锁 1 行',
      '报错拒绝执行 UPDATE'
    ],
    answer: 1,
    explanation: '这是生产环境最高发的“锁表”事故根因：并不是 InnoDB 没有行锁，而是 `WHERE` 条件没命中索引，InnoDB 只能沿着聚簇索引一路加锁！',
    source: 'MySQL 8.4 Reference Manual - InnoDB Record Locks'
  },
  {
    id: 'db-gap-nextkey-skip',
    module: '05 · 爆款秒杀、库存预占与死锁治理',
    tag: '库存预占 · 间隙锁 · SKIP LOCKED',
    shortTitle: 'Day 62：两段式库存预占与 SKIP LOCKED 回补',
    title: '成熟货架库存闭环：演进 reserved_stock + stock_reservations 与 SKIP LOCKED',
    minutes: 25,
    kind: '真实实验',
    goal: '反过来演进 `skus` 表新增预占库存 `reserved_stock`，正式建出第 12 张核心表 `stock_reservations`；用 `performance_schema.data_locks` 透视 Gap/Next-Key Lock，并用 8 个并发 Worker 借助 `FOR UPDATE SKIP LOCKED` 零阻塞回收 24 笔超时预占单！',
    scenario: {
      title: '【小欢甄选 Day 62】买家下单不付款把爆款库存占死了！8 个超时释放 Worker 并发扫 `stock_reservations` 又全堵在第 1 行！',
      problem: '真实交易流必须在下单时把库存从 `skus.stock` 挪入 `skus.reserved_stock` 并写 `stock_reservations(status=\'held\', expire_at=NOW()+15m)`；若 15 分钟未付款，后台关单 Worker 自动释放预占库存回货架！但 8 个并发 Worker 用普通 `LIMIT 1 FOR UPDATE` 抢超时单时，全部堵在第一行串行排队！',
      impact: '改用 `FOR UPDATE SKIP LOCKED` 让每个 Worker 自动跳过已锁定行，在单事务内「改预占状态 `held → released` + 扣 `reserved_stock` + 回补 `stock`」，零阻塞、零重复回补！'
    },
    deliverable: {
      inherited: '已建成 11 张表（`skus` 已含 `version`）',
      items: [
        { action: 'evolve', target: 'ALTER TABLE skus', detail: '新增 reserved_stock 预占库存列，构建两段式库存模型' },
        { action: 'add', target: 'stock_reservations 表', detail: '库存预占凭据表 (order_no, sku_id, qty, status, expire_at, worker_id)' },
        { action: 'service', target: 'releaseExpiredReservations', detail: 'Go 服务：8 Worker 借助 FOR UPDATE SKIP LOCKED 无阻塞原子回补' }
      ],
      serviceOutput: 'InventoryService.ReleaseExpiredReservations()：零锁超时、零重复回补',
      verificationGoal: '24 笔超时预占单全部释放、24 件库存 100% 回归 skus.stock、8 Worker 并行 < 350ms',
      mallTables: ['spus', 'skus', 'categories', 'category_mappings', 'shelves', 'shelf_items', 'spu_drafts', 'spu_details', 'orders', 'order_items', 'payment_webhooks', 'stock_reservations']
    },
    commands: [
      { cmd: "SELECT id, sku_id, qty FROM stock_reservations WHERE status='held' ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED", desc: '无等待抢占超时未支付预占单，彻底消除多 Worker 锁排队' },
      { cmd: 'UPDATE skus SET stock = stock + ?, reserved_stock = reserved_stock - ? WHERE id = ?', desc: '同事务原子释放预占并回补可售库存，防止库存蒸发' },
      { cmd: 'SELECT INDEX_NAME, LOCK_MODE, LOCK_DATA FROM performance_schema.data_locks', desc: '实时透视 InnoDB 持有的 Record Lock / Gap Lock / Next-Key Lock' }
    ],
    body: `### 承接第 20 节：用「两段式库存预占」解决“下单占坑不付款”难题

第 20 节直接在 \`skus.stock\` 上一把扣掉了库存。但如果买家下了单迟迟不付款，总不能白白把紧俏货永远挂成缺货；可如果“不下单锁库、等付完款再扣库存”，大促高峰 100 个人同时下单只有 5 件货，付完款后发现 95 人全超卖了！

---

### 1. 本节领域建模：两段式库存预占（\`skus.reserved_stock\` + \`stock_reservations\`）

成熟电商把库存拆成**“下单先从可用搬到预占，付款再核销、超时自动搬回可用”**三步闭环：

| 业务阶段 | \`skus\` 行变化（原 \`stock=10, reserved=0\`） | \`stock_reservations\` 预占凭据表（1 笔锁库占 1 行） |
| --- | --- | --- |
| **① 下单预占 (Reserve)** | \`stock: 10 → 8\`、\`reserved_stock: 0 → 2\` | 插入一行 \`(order_no='ORD-1', sku_id=1, qty=2, status='held', expire_at=NOW()+15m)\` |
| **② 买家支付成功 (Confirm)** | \`reserved_stock: 2 → 0\`（货真正卖掉了！） | 同一事务改状态 \`held → confirmed\` |
| **③ 15 分钟未付 (Release)** | \`stock: 8 → 10\`、\`reserved_stock: 2 → 0\`（还回货架！） | 同一事务改状态 \`held → released\` |

**为什么不直接靠 \`orders\` 表查超时回补，要专门多建 \`stock_reservations\`？**
因为一笔订单可能对应多件 SKU、后续还可能做仓配分仓拆单，单独留一张预占凭据表让“哪一笔锁定占了哪个 SKU 几件、有没有归还过”**有唯一状态凭据可对账**（避免定时任务重跑把同一笔库存加回两次变成幽灵库存！）。

---

### 2. 先搞懂 InnoDB 的三把行锁：Record Lock、Gap Lock、Next-Key Lock

在默认 \`REPEATABLE READ\` 下，为了防止别人往你正在查的区间“偷插”新行（幻读），InnoDB 给区间加上了间隙锁。假设主键表里有 \`id = 5, 10, 15\`：
- **Record Lock（记录锁，\`X,REC_NOT_GAP\`）**：精准锁住 \`10\` 这一行本身（单行等值命中主键或唯一索引存在时）；
- **Gap Lock（间隙锁，\`X,GAP\`）**：锁住两行之间“开区间”的空气（如 \`(5, 10)\`），专门拦住别人往里面插 \`id=7\`！*(哪怕你用 \`WHERE id = 7 FOR UPDATE\` 去锁一条**根本不存在的记录**，RR 也会把 \`(5, 10)\` 这段空隙锁住！)*
- **Next-Key Lock（临键锁，\`X\`）**：就是 **Gap Lock + Record Lock**，锁左开右闭区间 \`(5, 10]\`——InnoDB 在 RR 下扫描索引的默认最小锁单位！

---

### 3. 并发回收队头拥堵怎么破？\`FOR UPDATE SKIP LOCKED\`

8 个后台关单 Worker 同时执行：
\`SELECT id, sku_id, qty FROM stock_reservations WHERE status = 'held' ORDER BY id LIMIT 1 FOR UPDATE\`
- **没加 \`SKIP LOCKED\` 时**：8 个 Worker 同时看中排名第 1 的行 \`id=1\`！Worker 1 锁住正在慢吞吞回补，Worker 2~8 **全部卡死在 \`id=1\` 门口排大队**，并发白开了！
- **加上 \`FOR UPDATE SKIP LOCKED\`**：Worker 2 看到 \`id=1\` 已经被别人锁着，**一微秒都不等直接跳过**去抢 \`id=2\`，Worker 3 抢 \`id=3\`……8 个 Worker 各自拿一笔互不撞车，吞吐直接翻 8 倍！*(PostgreSQL 9.5+ 同样原生支持完全一致的语法！)*

> **下一步演进预告**：单商品秒杀和预占回补搞定了，但买家购物车里一次买两件商品（买家 A 买 \`[SKU 1, SKU 2]\`，买家 B 买 \`[SKU 2, SKU 1]\`）时，系统频爆 \`Error 1213\` 死锁——**第 22 节（Day 65）** 我们亲手复现并从数学上彻底根治多 SKU 购物车 AB-BA 死锁！`,
    pitfalls: [
      {
        wrong: '后台释放库存时，把改 `stock_reservations.status` 和回补 `skus.stock` 拆成两个独立语句提交。',
        right: '中间崩溃会导致下次定时任务再次回补同一笔预占单，凭空变出幽灵库存！必须在同一个事务内原子提交。'
      },
      {
        wrong: '以为 `SELECT ... WHERE id = 999 FOR UPDATE` 查不到行就什么锁都不加。',
        right: '在 `REPEATABLE READ` 下，查不存在的记录照样加 Gap Lock 锁住相邻间隙，可能阻塞并发 `INSERT`！'
      }
    ],
    comparison: [
      { name: 'FOR UPDATE（默认阻塞）', strength: '按序处理', cost: '多 Worker 抢队头时全部串行阻塞，易锁超时' },
      { name: 'FOR UPDATE NOWAIT', strength: '遇锁立即报 Error 3572 快速失败', cost: '适合选座冲突提示，不适合后台队列' },
      { name: 'FOR UPDATE SKIP LOCKED', strength: '零等待、零重复，轻松跑满多 Worker 并发吞吐', cost: '适合可并行消费的队列任务（超时关单、Outbox 中继）' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · Locking Reads (NOWAIT & SKIP LOCKED)', note: '官方详解 SKIP LOCKED 任务队列模式与 NOWAIT 快速失败', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-locking-reads.html#innodb-locking-reads-nowait-skip-locked' },
      { title: 'MySQL 8.4 Manual · Gap Locks & Next-Key Locks', note: '间隙锁、临键锁与 supremum pseudo-record 机制', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-locking.html#innodb-gap-locks' }
    ],
    baseSchema: BASE_SCHEMA_AFTER_L20,
    imports: ['sync', 'sync/atomic', 'time'],
    example: `\t// 1) 演进 skus 增加 reserved_stock 预占列，并创建 stock_reservations 预占明细表
\t_, err := db.ExecContext(ctx, \`
\t\tALTER TABLE skus ADD COLUMN reserved_stock INT UNSIGNED NOT NULL DEFAULT 0 AFTER stock;
\t\tCREATE TABLE stock_reservations (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\torder_no CHAR(36) CHARACTER SET ascii NOT NULL DEFAULT '',
\t\t\tsku_id BIGINT UNSIGNED NOT NULL,
\t\t\tqty INT UNSIGNED NOT NULL,
\t\t\tstatus VARCHAR(16) NOT NULL DEFAULT 'held',
\t\t\texpire_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
\t\t\tworker_id INT NOT NULL DEFAULT 0,
\t\t\tKEY idx_status_id (status, id)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tINSERT INTO skus(id, spu_id, backend_cat_id, sku_code, price_cents, stock, reserved_stock) VALUES
\t\t\t(101, 101, 102, 'SKU-EAR-101', 29900, 0, 12),
\t\t\t(102, 102, 102, 'SKU-KEY-102', 59900, 0, 12);
\t\`)
\tif err != nil { return err }
\tfor i := 1; i <= 24; i++ {
\t\tskuID := 101
\t\tif i%2 == 0 { skuID = 102 }
\t\t_, _ = db.ExecContext(ctx, "INSERT INTO stock_reservations(id, order_no, sku_id, qty, status) VALUES (?, ?, ?, 1, 'held')", i, fmt.Sprintf("ORD-RES-%02d", i), skuID)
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

\t// 演示 2：8 个并发 Worker 用 SKIP LOCKED 零阻塞回收 24 笔超时预占单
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
\t\t\t\ttime.Sleep(15 * time.Millisecond)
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
\t// 由于使用普通 FOR UPDATE（没加 SKIP LOCKED），8 个 Worker 全堵在第 1 行串行排队，总耗时 > 600ms！
\t// 请改用 FOR UPDATE SKIP LOCKED，让 8 个 Worker 在 350ms 内零阻塞释放全部 24 笔并准确回补 skus.stock！
\t_, err := db.ExecContext(ctx, \`
\t\tALTER TABLE skus ADD COLUMN reserved_stock INT UNSIGNED NOT NULL DEFAULT 0 AFTER stock;
\t\tCREATE TABLE stock_reservations (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\torder_no CHAR(36) CHARACTER SET ascii NOT NULL DEFAULT '',
\t\t\tsku_id BIGINT UNSIGNED NOT NULL,
\t\t\tqty INT UNSIGNED NOT NULL,
\t\t\tstatus VARCHAR(16) NOT NULL DEFAULT 'held',
\t\t\texpire_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
\t\t\tworker_id INT NOT NULL DEFAULT 0,
\t\t\tKEY idx_status_id (status, id)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tCREATE TABLE queue_metrics (id INT PRIMARY KEY, elapsed_ms INT NOT NULL, err_count INT NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO skus(id, spu_id, backend_cat_id, sku_code, price_cents, stock, reserved_stock) VALUES
\t\t\t(101, 101, 102, 'SKU-EAR-101', 29900, 0, 12),
\t\t\t(102, 102, 102, 'SKU-KEY-102', 59900, 0, 12);
\t\`)
\tif err != nil { return err }
\tfor i := 1; i <= 24; i++ {
\t\tskuID := 101
\t\tif i%2 == 0 { skuID = 102 }
\t\t_, _ = db.ExecContext(ctx, "INSERT INTO stock_reservations(id, order_no, sku_id, qty, status) VALUES (?, ?, ?, 1, 'held')", i, fmt.Sprintf("ORD-RES-%02d", i), skuID)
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
\t\tALTER TABLE skus ADD COLUMN reserved_stock INT UNSIGNED NOT NULL DEFAULT 0 AFTER stock;
\t\tCREATE TABLE stock_reservations (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\torder_no CHAR(36) CHARACTER SET ascii NOT NULL DEFAULT '',
\t\t\tsku_id BIGINT UNSIGNED NOT NULL,
\t\t\tqty INT UNSIGNED NOT NULL,
\t\t\tstatus VARCHAR(16) NOT NULL DEFAULT 'held',
\t\t\texpire_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
\t\t\tworker_id INT NOT NULL DEFAULT 0,
\t\t\tKEY idx_status_id (status, id)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tCREATE TABLE queue_metrics (id INT PRIMARY KEY, elapsed_ms INT NOT NULL, err_count INT NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO skus(id, spu_id, backend_cat_id, sku_code, price_cents, stock, reserved_stock) VALUES
\t\t\t(101, 101, 102, 'SKU-EAR-101', 29900, 0, 12),
\t\t\t(102, 102, 102, 'SKU-KEY-102', 59900, 0, 12);
\t\`)
\tif err != nil { return err }
\tfor i := 1; i <= 24; i++ {
\t\tskuID := 101
\t\tif i%2 == 0 { skuID = 102 }
\t\t_, _ = db.ExecContext(ctx, "INSERT INTO stock_reservations(id, order_no, sku_id, qty, status) VALUES (?, ?, ?, 1, 'held')", i, fmt.Sprintf("ORD-RES-%02d", i), skuID)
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
    task: '演进 `skus.reserved_stock` 与 `stock_reservations` 表，并将抢占 SQL 升级为 `FOR UPDATE SKIP LOCKED`，使 8 个 Worker 在 350ms 内零错误释放全部 24 笔超时预占单并回补 `skus.stock`。',
    hints: [
      '在 `SELECT ... ORDER BY id LIMIT 1 FOR UPDATE` 末尾加上 `SKIP LOCKED`。',
      '8 个 Worker 并行处理 24 笔（每笔 25ms）理论只需 3 轮 ≈ 75~150ms，远快于串行 600ms+！'
    ],
    question: '在 InnoDB `REPEATABLE READ` 下，关于 Gap Lock（间隙锁）的兼容性，下列哪项是正确的？',
    options: [
      '两个事务不能同时持有同一个间隙上的 Gap Lock',
      '两个事务可以同时持有同一个间隙上的 Gap Lock（彼此兼容），但 Gap Lock 会阻塞向该间隙插入新行的 Insert Intention Lock',
      'Gap Lock 只在 `READ COMMITTED` 下生效',
      'Gap Lock 会阻塞所有普通快照读 SELECT'
    ],
    answer: 1,
    explanation: 'Gap Lock 的目的是“禁止往这个缝隙里插入新记录”，所以事务 A 和 B 可以同时锁住同一段空隙；但一旦两人都试图往该空隙里 `INSERT`，就会互相等待对方的 Gap Lock 引爆死锁！',
    source: 'MySQL 8.4 Reference Manual - Gap Locks & SKIP LOCKED'
  },
  {
    id: 'db-deadlock-order',
    module: '05 · 爆款秒杀、库存预占与死锁治理',
    tag: 'AB-BA 死锁 · 有序加锁',
    shortTitle: 'Day 65：多 SKU 购物车死锁复现与有序加锁',
    title: '多 SKU 购物车交叉死锁：Error 1213 复现与主键升序加锁根治',
    minutes: 24,
    kind: '真实实验',
    goal: '在商城 `skus` 表上用真实双 goroutine 模拟买家 A 买 `[SKU 1, SKU 2]`、买家 B 买 `[SKU 2, SKU 1]` 亲手引爆 InnoDB `Error 1213` 死锁，并实现“进事务前按 `sku_id` 升序加锁”从数学上彻底根治死锁！',
    scenario: {
      title: '【小欢甄选 Day 65】大促购物车组合下单高峰期频报 `Error 1213: Deadlock found when trying to get lock`！',
      problem: '买家 A 购物车顺序是 `[SKU 1 耳机, SKU 2 键盘]`，下单先锁 SKU 1 再锁 SKU 2；同一毫秒买家 B 顺序是 `[SKU 2 键盘, SKU 1 耳机]`，先锁 SKU 2 再锁 SKU 1。两笔交易各自攒住对方想要的 SKU 行锁，形成环路死锁！',
      impact: 'InnoDB 死锁检测器（Wait-for Graph）发现环路后立即回滚其中一笔交易报 `Error 1213`。只要进事务前将多 SKU 按主键升序排列再加锁，等待图变成有向无环图（DAG），95% 死锁从根源消灭！'
    },
    deliverable: {
      inherited: '已建成 12 张表（直接操作 `skus` 表处理多 SKU 购物车并发扣库）',
      items: [
        { action: 'service', target: 'reserveCartOrdered', detail: 'Go 服务：对购物车 SKU 按 id 升序排序后依次 FOR UPDATE 扣减库存' }
      ],
      serviceOutput: 'OrderService.ReserveCartOrdered(skuA, skuB)：40 并发乱序购物车零死锁全额成交',
      verificationGoal: '40 并发交叉下单 40/40 成功、0 死锁，SKU 1 与 SKU 2 剩余库存严格为 60 与 60',
      mallTables: ['spus', 'skus', 'categories', 'category_mappings', 'shelves', 'shelf_items', 'spu_drafts', 'spu_details', 'orders', 'order_items', 'payment_webhooks', 'stock_reservations']
    },
    commands: [
      { cmd: 'SHOW ENGINE INNODB STATUS', desc: '查看 LATEST DETECTED DEADLOCK 段的完整死锁现场与等待图' },
      { cmd: 'SELECT id, stock FROM skus WHERE id IN (?, ?) ORDER BY id FOR UPDATE', desc: '按主键升序一次性有序锁定多条 SKU，打破死锁环路' },
      { cmd: "SHOW VARIABLES LIKE 'innodb_deadlock_detect'", desc: '查看实时死锁检测开关（默认 ON）' }
    ],
    body: `### 承接第 21 节：为什么多件商品一起下单会突然报 \`Error 1213 Deadlock\`？

单件商品抢购加锁没问题，但买家在购物车经常勾选两件商品一起结账：
- 买家 A 的下单顺序是：先买 **SKU 1（耳机）**、再买 **SKU 2（键盘）**；
- 同一毫秒，买家 B 的顺序刚好相反：先买 **SKU 2（键盘）**、再买 **SKU 1（耳机）**！

---

### 1. 画一张“互相攥着对方喉咙”的 AB-BA 死锁现场图

| 时刻 | 事务 A（买家 A） | 事务 B（买家 B） | InnoDB 等待图（Wait-for Graph） |
| --- | --- | --- | --- |
| **t1** | 锁定并扣减 **\`SKU 1\`** ✅ | 锁定并扣减 **\`SKU 2\`** ✅ | A 握着 \`1\`，B 握着 \`2\` |
| **t2** | 尝试锁 **\`SKU 2\`** → 被 B 占着，开始阻塞等待！ | 尝试锁 **\`SKU 1\`** → 被 A 占着，也开始阻塞等待！ | **\`A → 等 B → 等 A\` 形成死环！** |

如果不干预，两个人能干等到天荒地老。幸好 InnoDB 默认开启了 **主动死锁检测（\`innodb_deadlock_detect = ON\`）**：
1. 每次要等待行锁时，InnoDB 沿着等待依赖图搜索有没有闭环；
2. 只要发现环路，**毫秒级立刻介入打破**（根本不用等 50 秒 \`innodb_lock_wait_timeout\`）；
3. 选出改动数据最少（回滚 Undo 代价最低）的一方当“牺牲者”直接强行回滚，并向 Go 代码报错 **\`Error 1213 (40001): Deadlock found when trying to get lock\`**！

---

### 2. 死锁治理的“事前预防 + 事后兜底”双保险

1. **事前预防（消灭 95%+ 死锁）——全局一致的加锁顺序**：
   不管用户怎么挑商品、前端 JSON 数组怎么乱序，**只要进事务加锁前，先按主键 \`sku_id\` 从小到大排序（例如先合并重复项，再统一按 \`1 → 2 → 5\` 升序加锁）**！
   想想数学原理：如果所有人都规定“只准拿着小号锁去等大号锁”，那等待关系永远是单向往前走的有向无环图（DAG），**数学上不可能画出一个封闭环路**，AB-BA 死锁彻底消失！
2. **事后兜底——捕获 1213 做有限次整事务重试**：
   对极少数复杂间隙锁引起的偶然死锁，后端拦截 \`Error 1213\` 后最多重试 2~3 次。**必须牢记：报 1213 时 InnoDB 已经把你之前的 \`tx\` 整个回滚销毁了！重试必须从 \`db.BeginTx()\` 从头重来，绝不能在废掉的 \`tx\` 里单独重发一条 SQL！**

> **阶段 05 小结与预告**：至此秒杀防超卖、预占库存自动回补、多 SKU 防死锁全部通关！从 **Day 80（阶段 06）** 开始，商城正式准备迎战双 11 生产流量与自有 Linux 服务器底层部署——大促铺货 \`fsync\`、真实 \`SIGKILL\` 断电自愈、货架瀑布流 Keyset 深分页、N+1 雪崩排查、Go 连接池与 **CQRS 货架读宽表 \`shelf_cards_read\` + \`outbox_events\` + 零停机加列**！`,
    pitfalls: [
      {
        wrong: '捕获 1213 死锁后，还在同一个 `tx` 里重试刚才失败的 `UPDATE`。',
        right: '死锁时 InnoDB 已经把**整个事务**回滚掉了！必须重新调用 `db.BeginTx()` 从头重跑完整事务。'
      },
      {
        wrong: '直接按前端数组传来的 `sku_ids` 原始顺序循环加锁扣库存。',
        right: '不同买家加购顺序相反必爆 AB-BA 死锁！进事务前必须先按主键升序排序并合并同 SKU 数量。'
      }
    ],
    comparison: [
      { name: '按购物车原序加锁', strength: '写法随意', cost: '并发交叉下单必爆 Error 1213 死锁回滚' },
      { name: '统一按 sku_id 升序加锁', strength: '等待图无环（DAG），实现零死锁、零无谓回滚', cost: '要求团队在加锁入口统一先排序' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · Deadlocks in InnoDB', note: '官方详解死锁检测、牺牲者选择与如何最小化死锁', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-deadlocks.html' }
    ],
    baseSchema: BASE_SCHEMA_AFTER_L21,
    imports: ['sync', 'sync/atomic', 'time'],
    runtimeOptions: { lockWaitTimeout: 4, innodbDeadlockDetect: true },
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tINSERT INTO skus(id, spu_id, backend_cat_id, sku_code, price_cents, stock) VALUES
\t\t\t(1, 101, 102, 'SKU-EAR-1', 29900, 100),
\t\t\t(2, 102, 102, 'SKU-KEY-2', 59900, 100);
\t\tCREATE TABLE cart_audit (id INT PRIMARY KEY, ok_cnt INT NOT NULL, deadlock_cnt INT NOT NULL) ENGINE=InnoDB;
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
\t\tINSERT INTO skus(id, spu_id, backend_cat_id, sku_code, price_cents, stock) VALUES
\t\t\t(1, 101, 102, 'SKU-EAR-1', 29900, 100),
\t\t\t(2, 102, 102, 'SKU-KEY-2', 59900, 100);
\t\tCREATE TABLE cart_audit (id INT PRIMARY KEY, ok_cnt INT NOT NULL, deadlock_cnt INT NOT NULL) ENGINE=InnoDB;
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
\t\tINSERT INTO skus(id, spu_id, backend_cat_id, sku_code, price_cents, stock) VALUES
\t\t\t(1, 101, 102, 'SKU-EAR-1', 29900, 100),
\t\t\t(2, 102, 102, 'SKU-KEY-2', 59900, 100);
\t\tCREATE TABLE cart_audit (id INT PRIMARY KEY, ok_cnt INT NOT NULL, deadlock_cnt INT NOT NULL) ENGINE=InnoDB;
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
    task: '修改 `checkoutPair` 函数，在两次 `SELECT ... FOR UPDATE` 之前将 `(skuA, skuB)` 按主键升序排成 `(first, second)` 依次加锁，使 40 笔并发交叉下单实现 40/40 成功、0 死锁、库存严格剩余 60/60。',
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
