import type { LessonSeed } from '../course';

export const mysqlModule7Capstone: LessonSeed[] = [
  {
    id: 'db-capstone-order',
    module: '07 · 小欢甄选 终极毕业双实战',
    tag: '毕业实战一 · 交易核心',
    shortTitle: 'Day 100-A：小欢甄选 高并发多 SKU 下单引擎',
    title: '小欢甄选 毕业实战一：高并发多 SKU 下单引擎（防超卖 + 幂等 + 防死锁）',
    minutes: 35,
    kind: '综合实战',
    goal: '把前 6 阶段学到的 SPU/SKU 建模、事务原子性、唯一约束幂等、行锁防超卖与主键升序加锁融会贯通，亲手为 小欢甄选 打造经得起 24 并发撞击、财务四方严格守恒的下单核心！',
    scenario: {
      title: '【小欢甄选 Day 100 终极考核 A】大促零点同时爆发：弱网重复单 + 多 SKU 交叉死锁 + 负库存超卖！',
      problem: '真实购物车订单常包含多个货架 SKU（买家 A 买 `[SKU 1, SKU 2]`，买家 B 买 `[SKU 2, SKU 1]`），且移动端弱网会自动重推相同 `request_id` 的下单请求。任何一环偷工减料，都会直接演变成 P0 资损事故！',
      impact: '小欢甄选 交易引擎必须同时守住四条铁律：① **防超卖**（库存永不为负）；② **严格幂等**（同 `request_id` 永不生成两笔单）；③ **死锁免疫**（多 SKU 统一升序加锁）；④ **账实相符**（订单总额 == 扣减库存货值 == 资金流水总额）。'
    },
    commands: [
      { cmd: 'sort.Slice(items, func(i, j int) bool { return items[i].SKU < items[j].SKU })', desc: '加锁前先按 sku_id 升序排序，从数学上消灭 AB-BA 死锁' },
      { cmd: 'UNIQUE KEY uk_req (request_id)', desc: '订单表唯一幂等键，彻底封死并发重试重复下单' },
      { cmd: 'SELECT stock, price FROM skus WHERE id = ? FOR UPDATE', desc: '按升序逐个锁定 SKU，校验全部库存充足后再统一扣减' }
    ],
    body: `### 端到端交易核心架构（一笔安全多 SKU 下单的 5 步标准事务）

1. **事务外预处理**：对订单里的 \`items\` 按 \`sku_id\` **升序排序**（合并同 SKU 数量），缩短事务内耗时；
2. **开启事务 + 抢占幂等键**：在事务开头尝试 \`INSERT IGNORE INTO orders(request_id, total_amount) VALUES (?, 0)\`（依赖 \`UNIQUE KEY uk_req (request_id)\`）；若 \`RowsAffected() == 0\` 说明属于并发重复重试，立刻回滚并幂等返回成功！
3. **按升序锁定全部 SKU 行**：按排好序的 \`sku_id\` 依次执行 \`SELECT stock, price FROM skus WHERE id = ? FOR UPDATE\`；若任一 SKU \`stock < qty\`，直接 \`Rollback()\` 撤销整笔订单（包括步骤 2 的占位记录！）；
4. **扣减库存 + 更新订单金额 + 写入资金流水**：同一事务内扣减所有 SKU 库存，更新 \`orders.total_amount\`，并向 \`payment_ledger\` 写一条对应金额的入账流水；
5. **\`Commit()\` 原子提交**：提交瞬间，订单、库存与流水三表严格原子生效；任一环节出错全部通过 Undo Log 自动回滚！`,
    pitfalls: [
      {
        wrong: '先扣完所有 SKU 库存提交事务，再另开事务写订单表和流水表。',
        right: '一旦中间进程崩溃，库存凭空蒸发却没有订单和流水！核心交易强一致三表（库存、订单、流水）必须在**同一个 ACID 事务**内提交。'
      },
      {
        wrong: '只在事务外用 `SELECT COUNT(*) FROM orders WHERE request_id = ?` 判重，不给 `request_id` 加 `UNIQUE KEY`。',
        right: '并发重推会穿透应用层判重！只有 `UNIQUE KEY` + 事务内原子插入占位才能 100% 锁死重复下单。'
      }
    ],
    comparison: [
      { name: '单库事务内强一致下单', strength: '天然 ACID、零对账差异、架构极简，轻松支撑数千 TPS', cost: '受单库单主写入能力限制，极热单 SKU 需前置限流或库存分桶' },
      { name: 'Redis 预扣 + 异步落库', strength: '抗十万级秒杀瞬时峰值', cost: '需引入异步对账、回补与幂等消费，系统复杂度高一个数量级' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · InnoDB Transaction Model & Locking', note: 'InnoDB 事务、行锁与死锁防护综合官方参考', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-locking-transaction-model.html' }
    ],
    imports: ['sort', 'sync', 'sync/atomic'],
    runtimeOptions: { lockWaitTimeout: 5, innodbDeadlockDetect: true },
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE skus (id INT PRIMARY KEY, price INT NOT NULL, stock INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE orders (id BIGINT AUTO_INCREMENT PRIMARY KEY, request_id VARCHAR(64) NOT NULL, total_amount INT NOT NULL, UNIQUE KEY uk_req (request_id)) ENGINE=InnoDB;
\t\tCREATE TABLE payment_ledger (id BIGINT AUTO_INCREMENT PRIMARY KEY, order_id BIGINT NOT NULL, amount INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE engine_audit (id INT PRIMARY KEY, deadlocks INT NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO skus VALUES (1, 100, 8), (2, 200, 8), (3, 150, 8);
\t\`)
\tif err != nil { return err }

\ttype item struct{ sku, qty int }
\ttype req struct {
\t\tid    string
\t\titems []item
\t}

\tplaceOrder := func(r req) error {
\t\tordered := append([]item(nil), r.items...)
\t\tsort.Slice(ordered, func(i, j int) bool { return ordered[i].sku < ordered[j].sku })

\t\ttx, err := db.BeginTx(ctx, nil)
\t\tif err != nil { return err }
\t\tdefer tx.Rollback()

\t\tres, err := tx.ExecContext(ctx, "INSERT IGNORE INTO orders(request_id, total_amount) VALUES (?, 0)", r.id)
\t\tif err != nil { return err }
\t\tif aff, _ := res.RowsAffected(); aff == 0 {
\t\t\treturn nil // 幂等命中重复请求
\t\t}
\t\torderID, _ := res.LastInsertId()

\t\ttotal := 0
\t\tfor _, it := range ordered {
\t\t\tvar stock, price int
\t\t\tif err := tx.QueryRowContext(ctx, "SELECT stock, price FROM skus WHERE id = ? FOR UPDATE", it.sku).Scan(&stock, &price); err != nil { return err }
\t\t\tif stock < it.qty { return nil } // 库存不足，defer 自动回滚
\t\t\tif _, err := tx.ExecContext(ctx, "UPDATE skus SET stock = stock - ? WHERE id = ?", it.qty, it.sku); err != nil { return err }
\t\t\ttotal += price * it.qty
\t\t}
\t\tif _, err := tx.ExecContext(ctx, "UPDATE orders SET total_amount = ? WHERE id = ?", total, orderID); err != nil { return err }
\t\tif _, err := tx.ExecContext(ctx, "INSERT INTO payment_ledger(order_id, amount) VALUES (?, ?)", orderID, total); err != nil { return err }
\t\treturn tx.Commit()
\t}

\t// 24 个并发请求：包含乱序多 SKU（1,2 vs 2,1；2,3 vs 3,2）以及重复 request_id！
\tvar requests []req
\tfor i := 0; i < 12; i++ {
\t\treqID := fmt.Sprintf("req-%d", i%8) // 故意让前 4 个 reqID 被并发重推两次！
\t\trequests = append(requests,
\t\t\treq{id: reqID, items: []item{{1, 1}, {2, 1}}},
\t\t\treq{id: fmt.Sprintf("rev-%d", i), items: []item{{2, 1}, {1, 1}, {3, 1}}},
\t\t)
\t}

\tvar deadlocks int64
\tvar wg sync.WaitGroup
\tfor _, r := range requests {
\t\twg.Add(1)
\t\tgo func(rq req) {
\t\t\tdefer wg.Done()
\t\t\tif err := placeOrder(rq); err != nil {
\t\t\t\tfmt.Println("下单异常:", err)
\t\t\t\tatomic.AddInt64(&deadlocks, 1)
\t\t\t}
\t\t}(r)
\t}
\twg.Wait()
\t_, err = db.ExecContext(ctx, "INSERT INTO engine_audit VALUES (1, ?)", deadlocks)
\tfmt.Printf("24 路高并发多 SKU 下单压测完毕，死锁/错误=%d\\n", deadlocks)
\treturn err`,
    challenge: `\t// 故障复现（三重并发危机）：
\t// 1) orders 表没有给 request_id 建 UNIQUE KEY，重复重试生成了多笔重复单；
\t// 2) placeOrder 未按 sku 升序加锁，[1,2] 与 [2,1] 并发下单频繁爆出 Error 1213 死锁；
\t// 3) 扣库存没加 FOR UPDATE 锁检查，高并发直接打穿库存成负数且与流水对不上！
\t// 请逐一修复全部三处缺陷，使 24 路并发零死锁、零超卖、严格幂等、四方金额 100% 守恒！
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE skus (id INT PRIMARY KEY, price INT NOT NULL, stock INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE orders (id BIGINT AUTO_INCREMENT PRIMARY KEY, request_id VARCHAR(64) NOT NULL, total_amount INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE payment_ledger (id BIGINT AUTO_INCREMENT PRIMARY KEY, order_id BIGINT NOT NULL, amount INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE engine_audit (id INT PRIMARY KEY, deadlocks INT NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO skus VALUES (1, 100, 8), (2, 200, 8), (3, 150, 8);
\t\`)
\tif err != nil { return err }

\ttype item struct{ sku, qty int }
\ttype req struct {
\t\tid    string
\t\titems []item
\t}

\tplaceOrder := func(r req) error {
\t\t// Bug 1: 未对 r.items 按 sku 升序排序！
\t\ttx, err := db.BeginTx(ctx, nil)
\t\tif err != nil { return err }
\t\tdefer tx.Rollback()

\t\t// Bug 2: 缺少 UNIQUE KEY + 原子幂等占位
\t\tvar dup int
\t\t_ = tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM orders WHERE request_id = ?", r.id).Scan(&dup)
\t\tif dup > 0 { return nil }

\t\ttotal := 0
\t\tfor _, it := range r.items {
\t\t\tvar stock, price int
\t\t\t// Bug 3: 普通快照读不加锁，并发超卖 + 按乱序 UPDATE 死锁！
\t\t\tif err := tx.QueryRowContext(ctx, "SELECT stock, price FROM skus WHERE id = ?", it.sku).Scan(&stock, &price); err != nil { return err }
\t\t\tif stock < it.qty { return nil }
\t\t\tif _, err := tx.ExecContext(ctx, "UPDATE skus SET stock = stock - ? WHERE id = ?", it.qty, it.sku); err != nil { return err }
\t\t\ttotal += price * it.qty
\t\t}
\t\tres, err := tx.ExecContext(ctx, "INSERT INTO orders(request_id, total_amount) VALUES (?, ?)", r.id, total)
\t\tif err != nil { return err }
\t\torderID, _ := res.LastInsertId()
\t\tif _, err := tx.ExecContext(ctx, "INSERT INTO payment_ledger(order_id, amount) VALUES (?, ?)", orderID, total); err != nil { return err }
\t\treturn tx.Commit()
\t}

\tvar requests []req
\tfor i := 0; i < 12; i++ {
\t\treqID := fmt.Sprintf("req-%d", i%8)
\t\trequests = append(requests,
\t\t\treq{id: reqID, items: []item{{1, 1}, {2, 1}}},
\t\t\treq{id: fmt.Sprintf("rev-%d", i), items: []item{{2, 1}, {1, 1}, {3, 1}}},
\t\t)
\t}

\tvar deadlocks int64
\tvar wg sync.WaitGroup
\tfor _, r := range requests {
\t\twg.Add(1)
\t\tgo func(rq req) {
\t\t\tdefer wg.Done()
\t\t\tif err := placeOrder(rq); err != nil {
\t\t\t\tfmt.Println("下单异常:", err)
\t\t\t\tatomic.AddInt64(&deadlocks, 1)
\t\t\t}
\t\t}(r)
\t}
\twg.Wait()
\t_, err = db.ExecContext(ctx, "INSERT INTO engine_audit VALUES (1, ?)", deadlocks)
\tfmt.Printf("当前压测完毕，死锁/错误=%d（保留 sort 导入供修复使用：%v）\\n", deadlocks, sort.IntsAreSorted([]int{1, 2}))
\treturn err`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE skus (id INT PRIMARY KEY, price INT NOT NULL, stock INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE orders (id BIGINT AUTO_INCREMENT PRIMARY KEY, request_id VARCHAR(64) NOT NULL, total_amount INT NOT NULL, UNIQUE KEY uk_req (request_id)) ENGINE=InnoDB;
\t\tCREATE TABLE payment_ledger (id BIGINT AUTO_INCREMENT PRIMARY KEY, order_id BIGINT NOT NULL, amount INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE engine_audit (id INT PRIMARY KEY, deadlocks INT NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO skus VALUES (1, 100, 8), (2, 200, 8), (3, 150, 8);
\t\`)
\tif err != nil { return err }

\ttype item struct{ sku, qty int }
\ttype req struct {
\t\tid    string
\t\titems []item
\t}

\tplaceOrder := func(r req) error {
\t\tordered := append([]item(nil), r.items...)
\t\tsort.Slice(ordered, func(i, j int) bool { return ordered[i].sku < ordered[j].sku })

\t\ttx, err := db.BeginTx(ctx, nil)
\t\tif err != nil { return err }
\t\tdefer tx.Rollback()

\t\tres, err := tx.ExecContext(ctx, "INSERT IGNORE INTO orders(request_id, total_amount) VALUES (?, 0)", r.id)
\t\tif err != nil { return err }
\t\tif aff, _ := res.RowsAffected(); aff == 0 { return nil }
\t\torderID, _ := res.LastInsertId()

\t\ttotal := 0
\t\tfor _, it := range ordered {
\t\t\tvar stock, price int
\t\t\tif err := tx.QueryRowContext(ctx, "SELECT stock, price FROM skus WHERE id = ? FOR UPDATE", it.sku).Scan(&stock, &price); err != nil { return err }
\t\t\tif stock < it.qty { return nil }
\t\t\tif _, err := tx.ExecContext(ctx, "UPDATE skus SET stock = stock - ? WHERE id = ?", it.qty, it.sku); err != nil { return err }
\t\t\ttotal += price * it.qty
\t\t}
\t\tif _, err := tx.ExecContext(ctx, "UPDATE orders SET total_amount = ? WHERE id = ?", total, orderID); err != nil { return err }
\t\tif _, err := tx.ExecContext(ctx, "INSERT INTO payment_ledger(order_id, amount) VALUES (?, ?)", orderID, total); err != nil { return err }
\t\treturn tx.Commit()
\t}

\tvar requests []req
\tfor i := 0; i < 12; i++ {
\t\treqID := fmt.Sprintf("req-%d", i%8)
\t\trequests = append(requests,
\t\t\treq{id: reqID, items: []item{{1, 1}, {2, 1}}},
\t\t\treq{id: fmt.Sprintf("rev-%d", i), items: []item{{2, 1}, {1, 1}, {3, 1}}},
\t\t)
\t}

\tvar deadlocks int64
\tvar wg sync.WaitGroup
\tfor _, r := range requests {
\t\twg.Add(1)
\t\tgo func(rq req) {
\t\t\tdefer wg.Done()
\t\t\tif err := placeOrder(rq); err != nil {
\t\t\t\tfmt.Println("下单异常:", err)
\t\t\t\tatomic.AddInt64(&deadlocks, 1)
\t\t\t}
\t\t}(r)
\t}
\twg.Wait()
\t_, err = db.ExecContext(ctx, "INSERT INTO engine_audit VALUES (1, ?)", deadlocks)
\tfmt.Printf("修复完成：24 路高并发多 SKU 压测死锁=%d\\n", deadlocks)
\treturn err`,
    verify: `var deadlocks, minStock, orderCnt, distinctReq, orderSum, ledgerSum, remStockVal int
_ = db.QueryRowContext(ctx, "SELECT deadlocks FROM engine_audit WHERE id = 1").Scan(&deadlocks)
_ = db.QueryRowContext(ctx, "SELECT MIN(stock), SUM(stock * price) FROM skus").Scan(&minStock, &remStockVal)
_ = db.QueryRowContext(ctx, "SELECT COUNT(*), COUNT(DISTINCT request_id), COALESCE(SUM(total_amount), 0) FROM orders").Scan(&orderCnt, &distinctReq, &orderSum)
_ = db.QueryRowContext(ctx, "SELECT COALESCE(SUM(amount), 0) FROM payment_ledger").Scan(&ledgerSum)

const initStockVal = 8*100 + 8*200 + 8*150 // 3600
soldStockVal := initStockVal - remStockVal
expect("24 并发乱序多 SKU 下单实现 0 死锁、0 异常", deadlocks == 0, fmt.Sprintf("deadlocks=%d", deadlocks))
expect("全部 SKU 库存 >= 0（严格零超卖）", minStock >= 0, fmt.Sprintf("min_stock=%d", minStock))
expect("订单严格按 request_id 幂等去重且正常成交（>= 6 笔）", orderCnt >= 6 && orderCnt == distinctReq, fmt.Sprintf("orders=%d distinct_req=%d", orderCnt, distinctReq))
expect("财务三方严格对账守恒（订单总额 == 扣减库存货值 == 流水总额）", orderSum > 0 && orderSum == soldStockVal && orderSum == ledgerSum, fmt.Sprintf("orders=%d sold_stock=%d ledger=%d", orderSum, soldStockVal, ledgerSum))`,
    task: '修复多 SKU 并发下单引擎的三重缺陷：① 为 `orders.request_id` 加 `UNIQUE KEY` 并在事务内用 `INSERT IGNORE` 原子判重；② 加锁前按 `sku` 升序排序；③ 使用 `SELECT ... FOR UPDATE` 锁定全部 SKU 并校验库存，实现 0 死锁、0 超卖、严格幂等与财务三方对账守恒。',
    hints: [
      '建表时在 `orders` 中加 `UNIQUE KEY uk_req (request_id)`，在事务最开头执行 `INSERT IGNORE INTO orders(request_id, total_amount) VALUES (?, 0)`，如果 `RowsAffected() == 0` 立刻返回。',
      '用 `sort.Slice(ordered, func(i, j int) bool { return ordered[i].sku < ordered[j].sku })` 排序后再循环执行 `SELECT stock, price FROM skus WHERE id = ? FOR UPDATE`。',
      '若任一 SKU 库存不足，直接 `return nil` 让 `defer tx.Rollback()` 撤销前面刚插入的 `orders` 占位行和已扣减的 SKU！'
    ],
    question: '在事务最开头用 `INSERT IGNORE INTO orders(request_id, total_amount) VALUES (?, 0)` 抢占幂等键，若后续步骤发现库存不足执行 `tx.Rollback()`，会发生什么？',
    options: [
      '订单占位行依然留在表里，以后永远无法再用该 `request_id`',
      '整个事务回滚，订单占位行随 Undo Log 一起撤销，数据保持干净无脏占位',
      '会直接触发死锁报错 1213',
      '库存会被扣成负数'
    ],
    answer: 1,
    explanation: '同事务内抢占幂等键的美妙之处就在于：如果库存不足或任何校验失败，事务回滚会把占位行一并清除；如果库存充足提交成功，唯一索引就永久封死了后续重复请求！',
    source: 'MySQL 8.4 Reference Manual - InnoDB Locking & Transactions'
  },
  {
    id: 'db-capstone-tuning',
    module: '07 · 小欢甄选 终极毕业双实战',
    tag: '毕业实战二 · 慢 SQL 调优',
    shortTitle: 'Day 100-B：小欢甄选 1.5 万行订单检索压测调优',
    title: '小欢甄选 毕业实战二：1.5 万行多维检索与慢 SQL 端到端压测调优',
    minutes: 30,
    kind: '综合实战',
    goal: '综合运用联合覆盖索引、MySQL 8 函数索引、Keyset 游标分页与 `ANALYZE TABLE`，把 小欢甄选 两条全表扫描 15,000 行 + filesort 的线上慢 SQL 端到端调优至毫秒级精准命中！',
    scenario: {
      title: '【小欢甄选 Day 100 终极考核 B】大促商户订单中心 P99 飙到 2.5 秒，数据库 CPU 持续 95%！',
      problem: '小欢甄选 订单大表 `mall_orders` 存有 15,000 条多商户订单，两条核心查询全部亮红灯：① 商户按店铺 + 状态倒序翻页查订单金额与时间（全表扫 + filesort + `OFFSET`）；② 客服按忽略大小写的买家邮箱精准检索（`LOWER(buyer_email)` 全表扫）！',
      impact: '这是整门课的收官大考：把你在 Day 1 到 Day 90 积累的「`EXPLAIN ANALYZE` 定位 → 覆盖联合索引消回表/消排序 → Keyset 灭深分页 → 函数索引治表达式失效 → `ANALYZE TABLE` 校准」全套功力一次性落地验收！'
    },
    commands: [
      { cmd: 'KEY idx_tenant_status_id (tenant_id, status, id, amount, created_at)', desc: '多维等值 + 排序主键 + 覆盖列，一箭三雕（定位 + 消排序 + 零回表）' },
      { cmd: 'KEY idx_lower_email ((LOWER(buyer_email)))', desc: 'MySQL 8 函数索引根治大小写不敏感检索全表扫' },
      { cmd: 'WHERE tenant_id = 7 AND status = 2 AND id < ? ORDER BY id DESC LIMIT 20', desc: '用 Keyset 游标替代 OFFSET 深分页' }
    ],
    body: `### 生产慢 SQL 端到端诊断调优五步法

1. **抓现场（\`EXPLAIN ANALYZE\` / \`EXPLAIN FORMAT=TREE\`）**：先量化看清瓶颈是 \`Table scan\`、\`Using filesort\`、大量随机回表，还是 \`OFFSET\` 丢弃扫描；
2. **定列序（等值 → 范围/排序 → 覆盖）**：
   - 查询 \`WHERE tenant_id = 7 AND status = 2 AND id < ? ORDER BY id DESC LIMIT 20\`，返回 \`id, amount, created_at\`；
   - 索引设计为 **\`(tenant_id, status, id, amount, created_at)\`**（因为 \`id\` 已经是主键，追加 \`amount, created_at\` 后即可直接命中 **\`Covering index\` 零回表**！）；
3. **灭深分页**：用 \`id < cursor_id\` 替换 \`OFFSET\`，让倒序翻页永远只需反向扫描 20 条索引记录；
4. **治表达式失效**：对 \`LOWER(buyer_email)\` 建立 MySQL 8 函数索引 \`((LOWER(buyer_email)))\`；
5. **刷新统计信息 + 二次复测**：执行 \`ANALYZE TABLE\` 并再跑 \`EXPLAIN ANALYZE\`，用真实扫描行数和执行时间验证调优战果！

---

### 毕业交付：小欢甄选 · 四大电商数据子域 12 表全景 + 自有服务器 \`my.cnf\` 基线

恭喜你走完全部 7 阶段 30 节！你不仅吃透了 MySQL 8 / InnoDB 内核，更系统掌握了一套大厂级**电商商品数据领域模型**，手里已握有可直接上线部署「小欢甄选」后端的完整 12 表底座：

| 电商数据子域 | 核心表清单 | 解决的核心领域建模与数据库问题 |
| --- | --- | --- |
| **① 商品与类目属性域** | \`categories\`、\`category_mappings\`、\`spus\`、\`spu_details\`、\`spu_drafts\`、\`skus\` | 前后台类目分离、三层属性与 JSON 虚拟生成列索引、冷热拆表、草稿/审核/发布态双聚合隔离 |
| **② 货架与陈列编排域** | \`shelves\`、\`shelf_items\`、\`shelf_cards_read\` | 锁坑置顶与定时上下架、Keyset 瀑布流深分页、Outbox 异步投影 C 端单表读宽表（CQRS） |
| **③ 库存与预占履约域** | \`skus(stock, reserved_stock)\`、\`stock_reservations\` | 热点秒杀行锁/CAS、两段式库存预占与 \`SKIP LOCKED\` 超时自动回补 |
| **④ 交易与快照域** | \`orders\`、\`order_items\`、\`payment_webhooks\`、\`outbox_events\` | 多 SKU 升序防死锁、下单冻结不可变商品快照、支付回调幂等与可靠事件投递 |

**自有 Linux 服务器（以 16GB 内存 + NVMe SSD 为例）\`/etc/mysql/my.cnf\` 生产起手基线：**
\`\`\`ini
[mysqld]
# 1. 内存与 I/O（避开 OS 双重缓存，按 SSD 能力释放刷脏吞吐）
innodb_buffer_pool_size = 10G
innodb_buffer_pool_instances = 8
innodb_flush_method = O_DIRECT
innodb_io_capacity = 2000
innodb_io_capacity_max = 6000

# 2. 双 1 强持久与崩溃安全
innodb_flush_log_at_trx_commit = 1
sync_binlog = 1
innodb_redo_log_capacity = 2G
innodb_doublewrite = ON
innodb_undo_log_truncate = ON

# 3. 并发、连接与慢查询可观测性
max_connections = 800
wait_timeout = 300
innodb_lock_wait_timeout = 5
slow_query_log = ON
long_query_time = 0.2
log_queries_not_using_indexes = OFF
\`\`\`
*(配合 systemd \`LimitNOFILE=65535\` 与 Go 端 \`MaxOpenConns=32 / MaxIdleConns=32 / ConnMaxLifetime=3m\`，即可在自有服务器上稳稳跑起一套生产级 C 端货架后端！)*`,
    pitfalls: [
      {
        wrong: '在 `mall_orders` 上为每个单列分别建 5 个单列索引（`idx_tenant`、`idx_status`、`idx_created`...）。',
        right: 'MySQL 极少同时合并多个单列索引（Index Merge 代价高且不稳），正确做法是针对高频查询组合设计 1~2 个精准的联合索引！'
      },
      {
        wrong: '调优完只看 `EXPLAIN` 里的预估 `rows`，不验证改写后的 SQL 返回结果是否和原来一模一样。',
        right: '任何性能优化都必须同时通过「正确性验收」和「执行计划验收」，绝不能为了快把结果查错！'
      }
    ],
    comparison: [
      { name: '调优前（无联合索引 + OFFSET + 函数扫）', strength: '写入零索引维护', cost: '每次查询全表扫 15,000 行 + filesort + 全量回表，并发即崩' },
      { name: '调优后（覆盖联合索引 + Keyset + 函数索引）', strength: 'Q1 覆盖范围扫描仅 ~20 行、零排序零回表；Q2 函数索引精准点查 1 行', cost: '新增 2 棵紧凑二级索引，写入开销微乎其微' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · Optimizing SELECT Statements', note: '官方查询与索引系统调优总纲', url: 'https://dev.mysql.com/doc/refman/8.4/en/select-optimization.html' }
    ],
    imports: ['strings'],
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE mall_orders (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\ttenant_id INT NOT NULL,
\t\t\tstatus TINYINT NOT NULL,
\t\t\tbuyer_email VARCHAR(80) COLLATE utf8mb4_bin NOT NULL,
\t\t\tamount INT NOT NULL,
\t\t\tcreated_at DATETIME NOT NULL,
\t\t\textra VARCHAR(200) NOT NULL,
\t\t\tKEY idx_list_cover (tenant_id, status, id, amount, created_at),
\t\t\tKEY idx_lower_email ((LOWER(buyer_email)))
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE tuning_audit (name VARCHAR(16) PRIMARY KEY, plan TEXT NOT NULL, row_cnt INT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tconst total = 15000
\textra := strings.Repeat("d", 160)
\tfor s := 0; s < total; s += 250 {
\t\tph := strings.TrimSuffix(strings.Repeat("(?,?,?,?,?,?),", 250), ",")
\t\targs := make([]any, 0, 1500)
\t\tfor i := s + 1; i <= s+250; i++ {
\t\t\temail := fmt.Sprintf("Buyer%d@Shop.COM", i)
\t\t\tif i == 12345 { email = "Vip77@Shop.COM" }
\t\t\targs = append(args, i%20+1, i%4, email, 100+i%900, "2026-10-15 12:00:00", extra)
\t\t}
\t\tif _, err := tx.ExecContext(ctx, "INSERT INTO mall_orders(tenant_id, status, buyer_email, amount, created_at, extra) VALUES "+ph, args...); err != nil { _ = tx.Rollback(); return err }
\t}
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE mall_orders")

\tq1 := "SELECT id, amount, created_at FROM mall_orders WHERE tenant_id = 7 AND status = 2 AND id < 14000 ORDER BY id DESC LIMIT 20"
\tq2 := "SELECT id, tenant_id, amount FROM mall_orders WHERE LOWER(buyer_email) = 'vip77@shop.com'"

\tvar p1, p2 string
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE "+q1).Scan(&p1)
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE "+q2).Scan(&p2)

\trows1, _ := db.QueryContext(ctx, q1)
\tc1 := 0
\tfor rows1.Next() { c1++ }
\t_ = rows1.Close()

\trows2, _ := db.QueryContext(ctx, q2)
\tc2 := 0
\tfor rows2.Next() { c2++ }
\t_ = rows2.Close()

\t_, err = db.ExecContext(ctx, "INSERT INTO tuning_audit VALUES ('q1', ?, ?), ('q2', ?, ?)", p1, c1, p2, c2)
\tfmt.Println("Q1 调优后计划:\\n", p1)
\tfmt.Println("Q2 调优后计划:\\n", p2)
\treturn err`,
    challenge: `\t// 故障复现：15,000 行订单表无合适索引，且 Q1 使用了低效的 OFFSET 200，Q2 使用了 LOWER(buyer_email) 导致全表扫！
\t// 请综合运用：
\t// 1) 为 mall_orders 建覆盖联合索引 (tenant_id, status, id, amount, created_at) 与函数索引 ((LOWER(buyer_email)))；
\t// 2) 将 q1 改写为 Keyset 游标分页（WHERE tenant_id = 7 AND status = 2 AND id < 14000 ORDER BY id DESC LIMIT 20）；
\t// 3) 刷新统计信息 ANALYZE TABLE mall_orders 并通过全部执行计划与结果验收！
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE mall_orders (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\ttenant_id INT NOT NULL,
\t\t\tstatus TINYINT NOT NULL,
\t\t\tbuyer_email VARCHAR(80) COLLATE utf8mb4_bin NOT NULL,
\t\t\tamount INT NOT NULL,
\t\t\tcreated_at DATETIME NOT NULL,
\t\t\textra VARCHAR(200) NOT NULL
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE tuning_audit (name VARCHAR(16) PRIMARY KEY, plan TEXT NOT NULL, row_cnt INT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tconst total = 15000
\textra := strings.Repeat("d", 160)
\tfor s := 0; s < total; s += 250 {
\t\tph := strings.TrimSuffix(strings.Repeat("(?,?,?,?,?,?),", 250), ",")
\t\targs := make([]any, 0, 1500)
\t\tfor i := s + 1; i <= s+250; i++ {
\t\t\temail := fmt.Sprintf("Buyer%d@Shop.COM", i)
\t\t\tif i == 12345 { email = "Vip77@Shop.COM" }
\t\t\targs = append(args, i%20+1, i%4, email, 100+i%900, "2026-10-15 12:00:00", extra)
\t\t}
\t\tif _, err := tx.ExecContext(ctx, "INSERT INTO mall_orders(tenant_id, status, buyer_email, amount, created_at, extra) VALUES "+ph, args...); err != nil { _ = tx.Rollback(); return err }
\t}
\tif err := tx.Commit(); err != nil { return err }

\t// Bug: 缺索引 + OFFSET 深分页 + 函数全表扫
\tq1 := "SELECT id, amount, created_at FROM mall_orders WHERE tenant_id = 7 AND status = 2 ORDER BY id DESC LIMIT 20 OFFSET 200"
\tq2 := "SELECT id, tenant_id, amount FROM mall_orders WHERE LOWER(buyer_email) = 'vip77@shop.com'"

\tvar p1, p2 string
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE "+q1).Scan(&p1)
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE "+q2).Scan(&p2)

\trows1, _ := db.QueryContext(ctx, q1)
\tc1 := 0
\tfor rows1.Next() { c1++ }
\t_ = rows1.Close()

\trows2, _ := db.QueryContext(ctx, q2)
\tc2 := 0
\tfor rows2.Next() { c2++ }
\t_ = rows2.Close()

\t_, err = db.ExecContext(ctx, "INSERT INTO tuning_audit VALUES ('q1', ?, ?), ('q2', ?, ?)", p1, c1, p2, c2)
\tfmt.Println("当前 Q1 慢查询计划:\\n", p1)
\tfmt.Println("当前 Q2 慢查询计划:\\n", p2)
\treturn err`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE mall_orders (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\ttenant_id INT NOT NULL,
\t\t\tstatus TINYINT NOT NULL,
\t\t\tbuyer_email VARCHAR(80) COLLATE utf8mb4_bin NOT NULL,
\t\t\tamount INT NOT NULL,
\t\t\tcreated_at DATETIME NOT NULL,
\t\t\textra VARCHAR(200) NOT NULL,
\t\t\tKEY idx_list_cover (tenant_id, status, id, amount, created_at),
\t\t\tKEY idx_lower_email ((LOWER(buyer_email)))
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE tuning_audit (name VARCHAR(16) PRIMARY KEY, plan TEXT NOT NULL, row_cnt INT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tconst total = 15000
\textra := strings.Repeat("d", 160)
\tfor s := 0; s < total; s += 250 {
\t\tph := strings.TrimSuffix(strings.Repeat("(?,?,?,?,?,?),", 250), ",")
\t\targs := make([]any, 0, 1500)
\t\tfor i := s + 1; i <= s+250; i++ {
\t\t\temail := fmt.Sprintf("Buyer%d@Shop.COM", i)
\t\t\tif i == 12345 { email = "Vip77@Shop.COM" }
\t\t\targs = append(args, i%20+1, i%4, email, 100+i%900, "2026-10-15 12:00:00", extra)
\t\t}
\t\tif _, err := tx.ExecContext(ctx, "INSERT INTO mall_orders(tenant_id, status, buyer_email, amount, created_at, extra) VALUES "+ph, args...); err != nil { _ = tx.Rollback(); return err }
\t}
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE mall_orders")

\tq1 := "SELECT id, amount, created_at FROM mall_orders WHERE tenant_id = 7 AND status = 2 AND id < 14000 ORDER BY id DESC LIMIT 20"
\tq2 := "SELECT id, tenant_id, amount FROM mall_orders WHERE LOWER(buyer_email) = 'vip77@shop.com'"

\tvar p1, p2 string
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE "+q1).Scan(&p1)
\t_ = db.QueryRowContext(ctx, "EXPLAIN ANALYZE "+q2).Scan(&p2)

\trows1, _ := db.QueryContext(ctx, q1)
\tc1 := 0
\tfor rows1.Next() { c1++ }
\t_ = rows1.Close()

\trows2, _ := db.QueryContext(ctx, q2)
\tc2 := 0
\tfor rows2.Next() { c2++ }
\t_ = rows2.Close()

\t_, err = db.ExecContext(ctx, "INSERT INTO tuning_audit VALUES ('q1', ?, ?), ('q2', ?, ?)", p1, c1, p2, c2)
\tfmt.Println("调优后 Q1 计划:\\n", p1)
\tfmt.Println("调优后 Q2 计划:\\n", p2)
\treturn err`,
    verify: `var p1, p2 string
var c1, c2 int
_ = db.QueryRowContext(ctx, "SELECT plan, row_cnt FROM tuning_audit WHERE name = 'q1'").Scan(&p1, &c1)
_ = db.QueryRowContext(ctx, "SELECT plan, row_cnt FROM tuning_audit WHERE name = 'q2'").Scan(&p2, &c2)
expect("Q1 返回完整 20 条订单", c1 == 20, fmt.Sprintf("rows=%d", c1))
expect("Q1 命中覆盖索引范围扫描且消除全表扫、filesort 与 offset", strings.Contains(p1, "Covering index") && !strings.Contains(p1, "Table scan") && !strings.Contains(p1, "Sort:") && !strings.Contains(p1, "offset "), p1)
expect("Q2 精确命中目标 VIP 买家订单（1 条）", c2 == 1, fmt.Sprintf("rows=%d", c2))
expect("Q2 命中函数索引查找（无 Table scan）", strings.Contains(p2, "Index lookup") && !strings.Contains(p2, "Table scan"), p2)`,
    task: '综合调优 15,000 行 `mall_orders` 表：建立覆盖联合索引 `(tenant_id, status, id, amount, created_at)` 与函数索引 `((LOWER(buyer_email)))`，将 Q1 改为 Keyset 游标分页并执行 `ANALYZE TABLE`，让 Q1 命中 Covering Index（零排序零 offset）、Q2 命中函数索引（零全表扫）。',
    hints: [
      '建表增加 `KEY idx_list_cover (tenant_id, status, id, amount, created_at)` 和 `KEY idx_lower_email ((LOWER(buyer_email)))`。',
      '将 `q1` 改为 `SELECT id, amount, created_at FROM mall_orders WHERE tenant_id = 7 AND status = 2 AND id < 14000 ORDER BY id DESC LIMIT 20`，并在查询前执行 `ANALYZE TABLE mall_orders`。'
    ],
    question: '面对一张 2000 万行的大表慢查询，最科学高效的端到端调优排查顺序是什么？',
    options: [
      '直接加内存、买更贵的 SSD，不改 SQL 和索引',
      '先用 `EXPLAIN ANALYZE` 定位真实算子瓶颈（全表扫/回表/排序/OFFSET/隐式转换），再按最左前缀+覆盖+Keyset/函数索引定向优化，刷新统计信息后复测对比前后量化指标',
      '给表里每一个字段都单独建一个索引',
      '把隔离级别改成 READ UNCOMMITTED 加速读取'
    ],
    answer: 1,
    explanation: '量化诊断 → 精准设计最小必要索引与改写反模式 SQL → `ANALYZE TABLE` 复测对比，是资深后端数据库性能工程的标准闭环。',
    source: 'MySQL 8.4 Reference Manual - Optimizing SELECT Statements'
  }
];
