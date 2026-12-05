import type { LessonSeed } from '../course';

export const mysqlModule3MvccTx: LessonSeed[] = [
  {
    id: 'db-tx-savepoint',
    module: '04 · 价格、订单快照与交易并发（MVCC）',
    tag: '原子性 · 商品快照 · SAVEPOINT',
    shortTitle: 'Day 45：下单事务、商品快照与 SAVEPOINT',
    title: '下单扣库与商品快照：Undo 回滚链、隐式提交与 SAVEPOINT',
    minutes: 20,
    kind: '真实实验',
    goal: '掌握成熟电商「下单冻结商品快照 `order_items`（防运营改价改图污染历史订单）」的核心设计，理解 InnoDB Undo Log 原子回滚与 DDL 隐式提交暗雷，并亲手用 `SAVEPOINT` 实现“核心下单与快照成功、可选首单积分失败时局部回滚”。',
    scenario: {
      title: '【小欢甄选 Day 45】下单扣库存顺手发首单积分失败，竟把整笔订单回滚了；而且运营改价后历史订单页价格也跟着变了！',
      problem: '小欢甄选 下单主事务包含四步：① 扣减 `skus` 库存；② 写入 `orders` 订单主表；③ 写入 `order_items` **冻结下单瞬间的商品标题与成交单价快照**；④ 顺手给买家发首单活动积分（写入有唯一主键的 `bonus_logs`）。结果第 ④ 步因重复领取报错直接 `tx.Rollback()`，把核心下单和库存扣减全撤了！',
      impact: '成熟 C 端货架必须把**交易历史（`order_items` 快照）与在售商品（`spus`/`skus`）彻底解耦**，否则运营明天涨价改标题，昨天买的订单金额就全乱套；同时弱依赖子步骤（积分/埋点）必须用 `SAVEPOINT` 隔离，绝不能拖垮主交易！'
    },
    commands: [
      { cmd: 'START TRANSACTION / COMMIT / ROLLBACK', desc: '显式开启、提交与回滚事务（Go 务必 defer tx.Rollback()）' },
      { cmd: 'SAVEPOINT sp_bonus', desc: '在当前事务的 Undo 链上打一个局部回滚锚点' },
      { cmd: 'ROLLBACK TO SAVEPOINT sp_bonus', desc: '仅撤销锚点之后的子步骤修改，保留核心下单与商品快照继续提交' },
      { cmd: 'INSERT INTO order_items(order_id, sku_id, spu_title_snap, unit_price_cents, qty)', desc: '下单瞬间冻结标题与单价快照，与货架后续改价彻底解耦' }
    ],
    body: `### 1. 模块关键设计：为什么订单明细必须落「商品快照（Snapshot）」？

初学者做电商最容易犯的错，是 \`order_items\` 只存 \`(order_id, sku_id, qty)\`，等用户打开「我的订单」再去 \`JOIN skus\` 读标题和价格！
- **明天运营把耳机从 299 元涨到 399 元，或者把商品下架删掉了——用户历史订单里的成交价竟然变成了 399 元！**
- **成熟货架设计**：\`order_items\` 必须在下单事务内，把此刻的 **\`spu_title_snap\`（商品标题快照）、\`spec_snap\`（规格快照）、\`unit_price_cents\`（成交单价快照）** 完整冗余落盘！哪怕 1 分钟后运营把商品改头换面，历史订单账单永远纹丝不动！

### 2. 底层技术与原理：InnoDB Undo 回滚链与 \`SAVEPOINT\`

每当事务执行一条 \`INSERT\` / \`UPDATE\` / \`DELETE\`，InnoDB 都会先把**逆向操作记录**写进 **Undo Log（回滚日志）**：
- \`INSERT\` 记录对应的主键值（回滚时执行 \`DELETE\`）；
- \`UPDATE\` 记录被修改列的旧值（回滚时反向恢复）。

调用 \`ROLLBACK\` 时，InnoDB 沿本事务的 Undo 链**从后往前逐条重放逆操作**。而 \`SAVEPOINT sp_bonus\` 只是在 Undo 链上插了一枚书签，\`ROLLBACK TO SAVEPOINT sp_bonus\` 只撤销书签之后的修改，**前面扣库存、写订单、写商品快照毫发无伤！**

### 3. MySQL 独有的暗雷：隐式提交（Implicit Commit）与 Go 事务铁律

- 与 PostgreSQL 支持事务级 DDL 不同，MySQL 中几乎所有 DDL（\`CREATE/ALTER/DROP/TRUNCATE\`）都会**强制隐式提交前面挂起的事务**！
- **Go \`database/sql\` 铁律**：永远 \`defer tx.Rollback()\` 兜底；事务内所有 SQL 必须全用 \`tx.ExecContext\`，绝不能混用 \`db.ExecContext\`（那会借另一条自动提交连接脱离事务，甚至跟自己锁死！）。

> **下一步预告**：下单事务与商品快照搞定了！但弱网重试和支付渠道可能会 1 秒内连发 4 次相同的支付回调——下一节（Day 47）我们给 小欢甄选 加上**唯一约束 + 并发幂等 Upsert** 铁闸！`,
    pitfalls: [
      {
        wrong: '订单明细表 `order_items` 只存 `sku_id` 外键，展示订单时实时 `JOIN skus` 拿商品标题和价格。',
        right: '在售商品随时会改价、改标题甚至下架；订单明细必须冗余固化下单瞬间的标题、规格与成交单价快照！'
      },
      {
        wrong: '在事务函数里开头的扣库存用了 `tx.Exec`，末尾写快照手滑写成了 `db.Exec`。',
        right: '`db.Exec` 会从连接池拿另一条独立连接立即提交！它不仅不受当前事务回滚控制，还可能被当前事务自己持有的行锁死锁卡死！'
      }
    ],
    comparison: [
      { name: '整事务 ROLLBACK', strength: '强一致核心账务（扣库 + 建单 + 写快照）必须同生共死', cost: '若把弱依赖（领首单积分）混在一起直接回滚，会误伤核心成交' },
      { name: 'SAVEPOINT 局部回滚', strength: '核心下单与可选营销子步骤精细隔离，积分异常不影响成单', cost: '需管理好保存点命名，且绝不可跨越 DDL 隐式提交语句' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · SAVEPOINT, ROLLBACK TO SAVEPOINT', note: '官方保存点语法与局部回滚语义', url: 'https://dev.mysql.com/doc/refman/8.4/en/savepoint.html' },
      { title: 'MySQL 8.4 Manual · Statements That Cause an Implicit Commit', note: '会触发隐式提交的语句完整清单', url: 'https://dev.mysql.com/doc/refman/8.4/en/implicit-commit.html' }
    ],
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE skus (id INT PRIMARY KEY, title VARCHAR(64) NOT NULL, price_cents INT NOT NULL, stock INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE order_items (id INT AUTO_INCREMENT PRIMARY KEY, order_no VARCHAR(32) NOT NULL, sku_id INT NOT NULL, spu_title_snap VARCHAR(64) NOT NULL, unit_price_cents INT NOT NULL, qty INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE bonus_logs (user_id INT NOT NULL, campaign VARCHAR(32) NOT NULL, points INT NOT NULL, PRIMARY KEY (user_id, campaign)) ENGINE=InnoDB;
\t\tINSERT INTO skus VALUES (1001, '小欢甄选降噪耳机 Pro', 29900, 10);
\t\tINSERT INTO bonus_logs VALUES (42, 'first_order', 100); -- 模拟买家 42 已领过首单积分
\t\`)
\tif err != nil { return err }

\ttx, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tdefer tx.Rollback()

\t// 核心交易：锁定 SKU 扣减库存 + 冻结下单瞬间商品快照
\tvar title string
\tvar price int
\tif err := tx.QueryRowContext(ctx, "SELECT title, price_cents FROM skus WHERE id = 1001 FOR UPDATE").Scan(&title, &price); err != nil { return err }
\tif _, err := tx.ExecContext(ctx, "UPDATE skus SET stock = stock - 2 WHERE id = 1001"); err != nil { return err }
\tif _, err := tx.ExecContext(ctx, "INSERT INTO order_items(order_no, sku_id, spu_title_snap, unit_price_cents, qty) VALUES ('ORD-1001', 1001, ?, ?, 2)", title, price); err != nil { return err }

\t// 可选子步骤：发首单积分，用 SAVEPOINT 隔离重复领取错误
\tif _, err := tx.ExecContext(ctx, "SAVEPOINT sp_bonus"); err != nil { return err }
\tif _, err := tx.ExecContext(ctx, "INSERT INTO bonus_logs(user_id, campaign, points) VALUES (42, 'first_order', 100)"); err != nil {
\t\tfmt.Println("首单积分已领过，局部回滚到 SAVEPOINT:", err)
\t\tif _, rbErr := tx.ExecContext(ctx, "ROLLBACK TO SAVEPOINT sp_bonus"); rbErr != nil { return rbErr }
\t} else {
\t\t_, _ = tx.ExecContext(ctx, "RELEASE SAVEPOINT sp_bonus")
\t}

\tif err := tx.Commit(); err != nil { return err }

\t// 模拟 1 分钟后运营后台涨价改名：历史订单快照必须纹丝不动！
\t_, _ = db.ExecContext(ctx, "UPDATE skus SET title = '小欢甄选降噪耳机 2027新款', price_cents = 39900 WHERE id = 1001")
\tfmt.Println("下单成功并固化快照；运营后续调价不会污染历史订单。")
\treturn nil`,
    challenge: `\t// 故障复现：核心下单扣库存并写入商品快照后，尝试发首单积分因主键冲突报错，代码直接 Rollback 了整笔事务，导致成单丢失！
\t// 请引入 SAVEPOINT sp_bonus：即使积分发放失败，也要保留库存扣减(10->8)与订单商品快照(29900 分)并成功提交。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE skus (id INT PRIMARY KEY, title VARCHAR(64) NOT NULL, price_cents INT NOT NULL, stock INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE order_items (id INT AUTO_INCREMENT PRIMARY KEY, order_no VARCHAR(32) NOT NULL, sku_id INT NOT NULL, spu_title_snap VARCHAR(64) NOT NULL, unit_price_cents INT NOT NULL, qty INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE bonus_logs (user_id INT NOT NULL, campaign VARCHAR(32) NOT NULL, points INT NOT NULL, PRIMARY KEY (user_id, campaign)) ENGINE=InnoDB;
\t\tINSERT INTO skus VALUES (1001, '小欢甄选降噪耳机 Pro', 29900, 10);
\t\tINSERT INTO bonus_logs VALUES (42, 'first_order', 100);
\t\`)
\tif err != nil { return err }

\ttx, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tdefer tx.Rollback()

\tvar title string
\tvar price int
\tif err := tx.QueryRowContext(ctx, "SELECT title, price_cents FROM skus WHERE id = 1001 FOR UPDATE").Scan(&title, &price); err != nil { return err }
\tif _, err := tx.ExecContext(ctx, "UPDATE skus SET stock = stock - 2 WHERE id = 1001"); err != nil { return err }
\tif _, err := tx.ExecContext(ctx, "INSERT INTO order_items(order_no, sku_id, spu_title_snap, unit_price_cents, qty) VALUES ('ORD-1001', 1001, ?, ?, 2)", title, price); err != nil { return err }

\t// Bug: 积分失败直接 Rollback 了整个下单事务！
\tif _, err := tx.ExecContext(ctx, "INSERT INTO bonus_logs(user_id, campaign, points) VALUES (42, 'first_order', 100)"); err != nil {
\t\tfmt.Println("积分重复领取报错，错误地回滚了整笔订单:", err)
\t\t_ = tx.Rollback()
\t\treturn nil
\t}

\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "UPDATE skus SET title = '小欢甄选降噪耳机 2027新款', price_cents = 39900 WHERE id = 1001")
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE skus (id INT PRIMARY KEY, title VARCHAR(64) NOT NULL, price_cents INT NOT NULL, stock INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE order_items (id INT AUTO_INCREMENT PRIMARY KEY, order_no VARCHAR(32) NOT NULL, sku_id INT NOT NULL, spu_title_snap VARCHAR(64) NOT NULL, unit_price_cents INT NOT NULL, qty INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE bonus_logs (user_id INT NOT NULL, campaign VARCHAR(32) NOT NULL, points INT NOT NULL, PRIMARY KEY (user_id, campaign)) ENGINE=InnoDB;
\t\tINSERT INTO skus VALUES (1001, '小欢甄选降噪耳机 Pro', 29900, 10);
\t\tINSERT INTO bonus_logs VALUES (42, 'first_order', 100);
\t\`)
\tif err != nil { return err }

\ttx, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tdefer tx.Rollback()

\tvar title string
\tvar price int
\tif err := tx.QueryRowContext(ctx, "SELECT title, price_cents FROM skus WHERE id = 1001 FOR UPDATE").Scan(&title, &price); err != nil { return err }
\tif _, err := tx.ExecContext(ctx, "UPDATE skus SET stock = stock - 2 WHERE id = 1001"); err != nil { return err }
\tif _, err := tx.ExecContext(ctx, "INSERT INTO order_items(order_no, sku_id, spu_title_snap, unit_price_cents, qty) VALUES ('ORD-1001', 1001, ?, ?, 2)", title, price); err != nil { return err }

\tif _, err := tx.ExecContext(ctx, "SAVEPOINT sp_bonus"); err != nil { return err }
\tif _, err := tx.ExecContext(ctx, "INSERT INTO bonus_logs(user_id, campaign, points) VALUES (42, 'first_order', 100)"); err != nil {
\t\tfmt.Println("积分重复领取已通过 SAVEPOINT 局部回滚:", err)
\t\tif _, rbErr := tx.ExecContext(ctx, "ROLLBACK TO SAVEPOINT sp_bonus"); rbErr != nil { return rbErr }
\t}

\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "UPDATE skus SET title = '小欢甄选降噪耳机 2027新款', price_cents = 39900 WHERE id = 1001")
\tfmt.Println("修复完成：核心订单与快照成功提交。")
\treturn nil`,
    verify: `var stock, snapPrice, bonusCnt int
var snapTitle string
_ = db.QueryRowContext(ctx, "SELECT stock FROM skus WHERE id = 1001").Scan(&stock)
err := db.QueryRowContext(ctx, "SELECT spu_title_snap, unit_price_cents FROM order_items WHERE order_no = 'ORD-1001'").Scan(&snapTitle, &snapPrice)
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM bonus_logs").Scan(&bonusCnt)
expect("SKU 1001 扣减 2 件后剩余库存 8", stock == 8, fmt.Sprintf("stock=%d", stock))
expect("订单明细快照固化了下单瞬间标题与单价（不受运营后续涨价影响）", err == nil && snapTitle == "小欢甄选降噪耳机 Pro" && snapPrice == 29900, fmt.Sprintf("title=%q price=%d err=%v", snapTitle, snapPrice, err))
expect("积分表保持原 1 条记录，无重复脏数据", bonusCnt == 1, fmt.Sprintf("bonus_rows=%d", bonusCnt))`,
    task: '使用 `SAVEPOINT sp_bonus` 与 `ROLLBACK TO SAVEPOINT sp_bonus` 包裹首单积分发放语句，确保积分主键冲突时仅局部回滚子步骤，而核心库存扣减（10 → 8）与订单商品快照（29900 分）正常提交并免疫后续商品调价。',
    hints: [
      '在执行 `INSERT INTO bonus_logs` 前先执行 `tx.ExecContext(ctx, "SAVEPOINT sp_bonus")`。',
      '捕获 `INSERT` 错误后执行 `tx.ExecContext(ctx, "ROLLBACK TO SAVEPOINT sp_bonus")`，然后继续执行 `tx.Commit()`。'
    ],
    question: '在 MySQL 的一个显式 `START TRANSACTION` 事务中，先后执行 `UPDATE skus`、`CREATE TABLE tmp_debug(...)`、`ROLLBACK`，最终 `UPDATE skus` 的修改会怎样？',
    options: [
      '会被 `ROLLBACK` 完整回滚',
      '会被 `CREATE TABLE` 触发隐式提交而永久落盘，之后的 `ROLLBACK` 无法撤销 `UPDATE skus`',
      'MySQL 会拒绝执行 `CREATE TABLE` 并报错',
      '只在 `READ COMMITTED` 下会提交'
    ],
    answer: 1,
    explanation: 'MySQL 中绝大多数 DDL 语句（非 TEMPORARY 建表、ALTER、DROP、TRUNCATE）在执行前都会强制隐式提交当前活跃事务，这是与 PostgreSQL 事务级 DDL 的重大差异。',
    source: 'MySQL 8.4 Reference Manual - SAVEPOINT & Implicit Commit'
  },
  {
    id: 'db-mvcc-isolation',
    module: '04 · 价格、订单快照与交易并发（MVCC）',
    tag: 'MVCC · ReadView',
    shortTitle: 'Day 50：运营改价 vs 快照读（MVCC 实测）',
    title: '一边改价一边逛货架不卡顿？MVCC 版本链与 RC / RR 实测',
    minutes: 25,
    kind: '真实实验',
    goal: '用「Git 提交历史 + 拍照时刻」秒懂 InnoDB 的 Undo 版本链与 ReadView 算法，亲手在 小欢甄选 `skus` 商品调价并发场景下实测 READ COMMITTED 与 REPEATABLE READ 的快照差异。',
    scenario: {
      title: '【小欢甄选 Day 50】货架价格核对事务前后两次查同一款耳机价格，结果竟然对不上！',
      problem: '小欢甄选 每天成千上万买家在逛货架、运营在后台给 `skus` 调价、财务在跑货架毛利核对。为什么读写并发互不卡死？全靠 MVCC！但核对事务的连接池被误设成了 `READ COMMITTED`，中途运营正好把耳机从 29900 分调成 35900 分并提交，导致同一个核对事务前后两次 `SELECT` 算出不同价格！',
      impact: '如果不清楚 `READ COMMITTED` 与 `REPEATABLE READ` 下 ReadView（快照拍照）的生成时机，就无法预判并发读一致性，更分不清什么时候走“快照读”什么时候会退化成“当前读”。'
    },
    commands: [
      { cmd: 'SET TRANSACTION ISOLATION LEVEL READ COMMITTED', desc: '设置下一事务为读已提交（每条 SELECT 重新拍 ReadView）' },
      { cmd: 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ', desc: 'MySQL InnoDB 默认级别（事务首条快照读复用同一 ReadView）' },
      { cmd: 'SELECT @@transaction_isolation', desc: '查询当前会话隔离级别' }
    ],
    body: `### 1. 一个秒懂的类比：MVCC 就像 Git 提交历史 + 一张“拍照清单”

为什么运营在后台 \`UPDATE skus SET price_cents = 35900\` 改价时，C 端用户 \`SELECT\` 看货架完全不会被锁住？
因为 InnoDB **不是直接把旧数据擦掉覆盖**，而是像 Git 一样把每次修改串成一条历史版本链：
- 每行数据背后藏着两个隐藏列：**\`DB_TRX_ID\`**（是谁最后改了这行，类似 Git Commit ID）和 **\`DB_ROLL_PTR\`**（指向上一个历史版本的指针，存在 Undo Log 里）。

当事务执行普通 \`SELECT\`（**快照读**）时，InnoDB 咔嚓拍下一张 **ReadView（拍照清单）**，记下此刻：
- \`m_ids\`：拍照瞬间**还没提交的活跃事务名单**；
- \`min_trx_id\`：名单里最小的事务 ID（比它更小的，说明拍照前早已提交！）；
- \`max_trx_id\`：系统下一个还没发出去的未来事务 ID（大于等于它的，说明拍照后才开张！）；
- \`creator_trx_id\`：拍照者自己。

**沿着 Undo 历史链从新往旧找第一个可见版本（4 条直觉规则）**：
1. \`trx_id == creator_trx_id\` → 我自己改的，**能看见**；
2. \`trx_id < min_trx_id\` → 拍照前早已提交的老版本，**能看见**；
3. \`trx_id >= max_trx_id\` → 拍照之后才开启的未来事务，**看不见**，继续顺着 \`DB_ROLL_PTR\` 往前翻旧版；
4. 落在 \`[min_trx_id, max_trx_id)\` 之间：如果在“未提交名单 \`m_ids\`”里就**看不见**（往前翻）；不在名单里说明拍照前刚好提交了，**能看见**！

### 2. RC 与 RR 的本质区别，其实就差一句话！

| 隔离级别 | ReadView 拍照时机 | 运营中途调价提交后，本事务再次普通 SELECT |
| --- | --- | --- |
| **READ COMMITTED (RC)** | **每一条**普通 \`SELECT\` 执行前都重新咔嚓拍一张新照片 | **立刻看到运营新价**（存在不可重复读） |
| **REPEATABLE READ (RR)** | 仅在事务内**第一条**普通 \`SELECT\` 时拍一次，整个事务一直看这张老照片 | **始终看到事务首个快照的旧价**（可重复读！） |

> **关键提醒**：\`UPDATE\` / \`DELETE\` / \`SELECT ... FOR UPDATE\` 都属于**当前读（Current Read）**，它们永远读取最新已提交版本并加锁，**不看老照片**！
> **下一步预告**：开了 \`REPEATABLE READ\` 就一定并发安全了吗？下一节（Day 52）我们亲手在 RR 下复现一个货架真实故障——**两名运营同时下架爆款导致的 Write Skew（写偏斜）**！`,
    pitfalls: [
      {
        wrong: '以为执行 `BEGIN` / `START TRANSACTION` 的那一瞬间就已经创建了 RR 快照。',
        right: '默认 `START TRANSACTION` 直到**第一条快照读 `SELECT`** 执行时才真正创建 ReadView！若要开启事务瞬间就锁定快照，必须用 `START TRANSACTION WITH CONSISTENT SNAPSHOT`。'
      },
      {
        wrong: '把 PostgreSQL 和 MySQL 的默认隔离级别记混。',
        right: 'MySQL InnoDB 默认是 **REPEATABLE READ**；PostgreSQL 默认是 **READ COMMITTED**！跨库迁移代码时务必显式声明隔离级别。'
      }
    ],
    comparison: [
      { name: 'READ COMMITTED (RC)', strength: '无间隙锁（大幅减少死锁）、总能读到最新提交价，互联网高并发业务常用', cost: '同一事务内多次 SELECT 结果可能不一致（不可重复读）' },
      { name: 'REPEATABLE READ (RR)', strength: '同一事务内多次报表/对账快照严格一致，支持 mysqldump --single-transaction 热备', cost: '引入 Gap Lock / Next-Key Lock 增加锁范围和死锁概率' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · InnoDB Multi-Versioning (MVCC)', note: '官方详解 DB_TRX_ID、DB_ROLL_PTR 与 Undo 版本链', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-multi-versioning.html' },
      { title: 'MySQL 8.4 Manual · Transaction Isolation Levels', note: 'RC、RR、Consistent Nonlocking Read 官方定义', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-transaction-isolation-levels.html' }
    ],
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE skus (id INT PRIMARY KEY, sku_code VARCHAR(32) NOT NULL, price_cents INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE mvcc_report (mode VARCHAR(16) PRIMARY KEY, first_read INT NOT NULL, second_read INT NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO skus VALUES (1001, 'SKU-EAR-PRO', 29900);
\t\`)
\tif err != nil { return err }

\tmeasure := func(mode string, level sql.IsolationLevel, targetPrice int) error {
\t\ttxA, err := db.BeginTx(ctx, &sql.TxOptions{Isolation: level})
\t\tif err != nil { return err }
\t\tdefer txA.Rollback()

\t\tvar p1, p2 int
\t\tif err := txA.QueryRowContext(ctx, "SELECT price_cents FROM skus WHERE id = 1001").Scan(&p1); err != nil { return err }

\t\t// 模拟运营在后台独立事务调价并提交
\t\ttxOps, err := db.BeginTx(ctx, nil)
\t\tif err != nil { return err }
\t\tif _, err := txOps.ExecContext(ctx, "UPDATE skus SET price_cents = ? WHERE id = 1001", targetPrice); err != nil { _ = txOps.Rollback(); return err }
\t\tif err := txOps.Commit(); err != nil { return err }

\t\t// 事务 A 再次普通快照读
\t\tif err := txA.QueryRowContext(ctx, "SELECT price_cents FROM skus WHERE id = 1001").Scan(&p2); err != nil { return err }
\t\tif err := txA.Commit(); err != nil { return err }

\t\tfmt.Printf("[%s] 核对首次读价=%d -> 运营调价为 %d -> 核对二次读价=%d\\n", mode, p1, targetPrice, p2)
\t\t_, err = db.ExecContext(ctx, "INSERT INTO mvcc_report VALUES (?, ?, ?)", mode, p1, p2)
\t\treturn err
\t}

\tif err := measure("RC", sql.LevelReadCommitted, 35900); err != nil { return err }
\tif err := measure("RR", sql.LevelRepeatableRead, 39900); err != nil { return err }
\treturn nil`,
    challenge: `\t// 实战场景：毛利核对事务 txAudit 需要在同一事务里前后两次读取 SKU 1001 价格（29900 分），
\t// 期间运营后台 txOps 把价格调高到 35900 分并提交。目前 txAudit 错误使用了 LevelReadCommitted，导致前后两次读不一致！
\t// 请修复 txAudit 的隔离级别，使其在同一事务内保持快照一致（first_read == second_read == 29900），提交后再查看到最新价 35900。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE skus (id INT PRIMARY KEY, sku_code VARCHAR(32) NOT NULL, price_cents INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE audit_snapshot (id INT PRIMARY KEY, first_read INT NOT NULL, second_read INT NOT NULL, after_commit INT NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO skus VALUES (1001, 'SKU-EAR-PRO', 29900);
\t\`)
\tif err != nil { return err }

\t// Bug: 使用了 LevelReadCommitted，运营中途调价提交会导致不可重复读！
\ttxAudit, err := db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
\tif err != nil { return err }
\tdefer txAudit.Rollback()

\tvar firstRead, secondRead, afterCommit int
\tif err := txAudit.QueryRowContext(ctx, "SELECT price_cents FROM skus WHERE id = 1001").Scan(&firstRead); err != nil { return err }

\t// 模拟运营并发调价并提交
\ttxOps, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tif _, err := txOps.ExecContext(ctx, "UPDATE skus SET price_cents = 35900 WHERE id = 1001"); err != nil { _ = txOps.Rollback(); return err }
\tif err := txOps.Commit(); err != nil { return err }

\tif err := txAudit.QueryRowContext(ctx, "SELECT price_cents FROM skus WHERE id = 1001").Scan(&secondRead); err != nil { return err }
\tif err := txAudit.Commit(); err != nil { return err }

\t_ = db.QueryRowContext(ctx, "SELECT price_cents FROM skus WHERE id = 1001").Scan(&afterCommit)
\t_, err = db.ExecContext(ctx, "INSERT INTO audit_snapshot VALUES (1, ?, ?, ?)", firstRead, secondRead, afterCommit)
\tfmt.Printf("核对首次=%d, 核对二次=%d, 提交后=%d\\n", firstRead, secondRead, afterCommit)
\treturn err`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE skus (id INT PRIMARY KEY, sku_code VARCHAR(32) NOT NULL, price_cents INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE audit_snapshot (id INT PRIMARY KEY, first_read INT NOT NULL, second_read INT NOT NULL, after_commit INT NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO skus VALUES (1001, 'SKU-EAR-PRO', 29900);
\t\`)
\tif err != nil { return err }

\ttxAudit, err := db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead})
\tif err != nil { return err }
\tdefer txAudit.Rollback()

\tvar firstRead, secondRead, afterCommit int
\tif err := txAudit.QueryRowContext(ctx, "SELECT price_cents FROM skus WHERE id = 1001").Scan(&firstRead); err != nil { return err }

\ttxOps, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tif _, err := txOps.ExecContext(ctx, "UPDATE skus SET price_cents = 35900 WHERE id = 1001"); err != nil { _ = txOps.Rollback(); return err }
\tif err := txOps.Commit(); err != nil { return err }

\tif err := txAudit.QueryRowContext(ctx, "SELECT price_cents FROM skus WHERE id = 1001").Scan(&secondRead); err != nil { return err }
\tif err := txAudit.Commit(); err != nil { return err }

\t_ = db.QueryRowContext(ctx, "SELECT price_cents FROM skus WHERE id = 1001").Scan(&afterCommit)
\t_, err = db.ExecContext(ctx, "INSERT INTO audit_snapshot VALUES (1, ?, ?, ?)", firstRead, secondRead, afterCommit)
\tfmt.Printf("核对首次=%d, 核对二次=%d, 提交后=%d\\n", firstRead, secondRead, afterCommit)
\treturn err`,
    verify: `var cnt int
err := db.QueryRowContext(ctx, "SELECT COUNT(*) FROM mvcc_report").Scan(&cnt)
if err == nil && cnt == 2 {
	var rc1, rc2, rr1, rr2 int
	_ = db.QueryRowContext(ctx, "SELECT first_read, second_read FROM mvcc_report WHERE mode='RC'").Scan(&rc1, &rc2)
	_ = db.QueryRowContext(ctx, "SELECT first_read, second_read FROM mvcc_report WHERE mode='RR'").Scan(&rr1, &rr2)
	expect("RC 下二次读立刻看到运营新价 (29900 -> 35900)", rc1 == 29900 && rc2 == 35900, fmt.Sprintf("RC: %d -> %d", rc1, rc2))
	expect("RR 下二次读复用同一 ReadView 保持一致 (35900 -> 35900)", rr1 == 35900 && rr2 == 35900, fmt.Sprintf("RR: %d -> %d", rr1, rr2))
	return
}
var f, s, a int
err = db.QueryRowContext(ctx, "SELECT first_read, second_read, after_commit FROM audit_snapshot WHERE id = 1").Scan(&f, &s, &a)
expect("已记录货架价格核对快照结果", err == nil, fmt.Sprintf("err=%v", err))
expect("核对事务内两次快照读严格一致 (29900 == 29900)", f == 29900 && s == 29900, fmt.Sprintf("first=%d second=%d", f, s))
expect("事务提交后新查询看到最新已调价 35900", a == 35900, fmt.Sprintf("after=%d", a))`,
    task: '修复价格核对事务 `txAudit` 的隔离级别为 `sql.LevelRepeatableRead`，确保运营并发调价提交期间，核对事务内两次快照读严格一致（均为 29900），提交后再查看到最新价格 35900。',
    hints: [
      '把 `sql.LevelReadCommitted` 改为 `sql.LevelRepeatableRead`。',
      '注意 `txAudit` 的首次 `SELECT` 必须在 `txOps` 提交前执行，从而在 RR 下创建冻结的 ReadView。'
    ],
    question: '在 MySQL `REPEATABLE READ` 下，事务 A 执行 `START TRANSACTION` 后还没做任何 `SELECT`，此时运营事务 B 把 SKU 价格更新为 39900 并提交，随后事务 A 才执行第一条 `SELECT`，A 会读到什么？',
    options: [
      '读到旧价，因为 `START TRANSACTION` 时快照就锁定了',
      '读到 39900，因为默认 `START TRANSACTION` 延迟到第一条普通 `SELECT` 才生成 ReadView',
      '直接报错锁定超时',
      '读到 NULL'
    ],
    answer: 1,
    explanation: 'InnoDB 默认采用延迟创建 ReadView 的策略；只有在第一条一致非锁定读发生时才拍下快照。如果需要一开事务就锁快照，必须显式使用 `START TRANSACTION WITH CONSISTENT SNAPSHOT`。',
    source: 'MySQL 8.4 Reference Manual - MVCC & Isolation Levels'
  },
  {
    id: 'db-lost-update-writesew',
    module: '04 · 价格、订单快照与交易并发（MVCC）',
    tag: '写偏斜 · Write Skew',
    shortTitle: 'Day 52：货架并发下架导致的 Write Skew 写偏斜',
    title: 'REPEATABLE READ 也挡不住的货架开天窗：丢失更新与 Write Skew',
    minutes: 25,
    kind: '真实实验',
    goal: '用真实多 goroutine 并发事务在 InnoDB REPEATABLE READ 下亲手复现 小欢甄选「首页主推货架至少保留 1 款在售品，两位运营却同时下架成功导致货架开天窗变 0」的 Write Skew 故障，并用当前读加锁修复！',
    scenario: {
      title: '【小欢甄选 Day 52】明明开了 REPEATABLE READ，两名运营同时下架各自商品，首页主推货架竟然开天窗变空架！',
      problem: '小欢甄选 货架风控铁律：**首页主推货架（`shelf_id = 1`）任何时刻至少保留 1 款在售商品（`on_sale = 1`）**，否则 App 首屏白屏！当前货架上只剩 2 款爆品（SPU 101 降噪耳机、SPU 102 机械键盘）。运营 A 和运营 B 同时下架自己负责的那一款，各自事务在 RR 下 `SELECT COUNT(*) FROM shelf_items WHERE shelf_id = 1 AND on_sale = 1` 都读到 `2 >= 2`，于是各自把**自己那一行**改成 `on_sale = 0` 并提交——结果首屏货架直接变成了 **0 款在售商品**！',
      impact: '快照隔离（InnoDB RR）只防两个事务改**同一行**时的写写冲突，但对「读同一批行、各自修改不同行」的跨行不变式（Write Skew 写偏斜）完全无能为力！'
    },
    commands: [
      { cmd: 'SELECT id FROM shelves WHERE id = 1 FOR UPDATE', desc: '物化锁父行（Materializing Conflicts）：锁住货架主行序列化该货架的全部下架校验，零间隙锁死锁！' },
      { cmd: 'SELECT spu_id FROM shelf_items WHERE shelf_id = 1 AND on_sale = 1 ORDER BY spu_id FOR UPDATE', desc: '将快照读升级为当前读并有序锁住在架商品行' },
      { cmd: 'UPDATE skus SET stock = stock - 1 WHERE id = 1 AND stock >= 1', desc: '单行丢失更新的最简解法：把判断下推到单条原子 UPDATE' }
    ],
    body: `### 1. 为什么 \`REPEATABLE READ\` 挡不住货架 Write Skew？

逐步追踪运营 A（Tx1）与运营 B（Tx2）在 InnoDB \`REPEATABLE READ\` 下的并发交错：
1. **Tx1** 执行普通 \`SELECT COUNT(*) FROM shelf_items WHERE shelf_id = 1 AND on_sale = 1\` → 快照读，不加锁，返回 \`2\`；
2. **Tx2** 执行普通 \`SELECT COUNT(*) FROM shelf_items WHERE shelf_id = 1 AND on_sale = 1\` → 快照读，不加锁，也返回 \`2\`；
3. **Tx1** 执行 \`UPDATE shelf_items SET on_sale = 0 WHERE id = 1\` → 只锁住了 \`id = 1\`（耳机），立刻提交！
4. **Tx2** 执行 \`UPDATE shelf_items SET on_sale = 0 WHERE id = 2\` → 只锁住了 \`id = 2\`（键盘），与 \`id = 1\` 毫无锁冲突，也立刻提交！
5. **灾难成立**：两个事务各自都满足“提交前看到 2 款在售”，合起来却击穿了货架业务底线（\`SUM(on_sale) >= 1\`），C 端首页直接开天窗！

### 2. 成熟货架防 Write Skew 的两种标准解法

1. **当前读锁住校验集合**：用 \`SELECT id FROM shelf_items WHERE shelf_id = 1 AND on_sale = 1 ORDER BY id FOR UPDATE\` 把前置检查升级为排他当前读；
2. **更高阶的架构技巧——锁父实体行（Materializing Conflicts）**：直接执行 \`SELECT id FROM shelves WHERE id = 1 FOR UPDATE\` 锁住这个货架的**单条父记录**！既完美串行化对该货架的所有下架校验，又只锁 1 行主键，彻底避开多行范围锁/间隙锁死锁风险！

### 3. InnoDB vs PostgreSQL 对 Write Skew 的处理差异

| 数据库 | REPEATABLE READ 能否防 Write Skew？ | 生产标准解法 |
| --- | --- | --- |
| **MySQL InnoDB** | 不能（快照读不加锁） | 显式 \`SELECT ... FOR UPDATE\` 或锁父表 \`shelves\` 单行 |
| **PostgreSQL** | RR（SI）同样不能，但 **\`SERIALIZABLE\`（SSI）**基于谓词锁检测读写依赖环，无锁阻塞直接中止冲突方重试 | 显式 \`FOR UPDATE\` 或开启 \`SERIALIZABLE\` + 捕获 \`40001\` 重试 |`,
    pitfalls: [
      {
        wrong: '迷信 `REPEATABLE READ` 等于绝对并发安全，用「普通 SELECT 校验 + UPDATE」保护货架最小在售数、活动限额或预算上限。',
        right: '任何「先读多行条件再决定改其中一行」的逻辑，只要普通 `SELECT` 没加锁，在 RC 和 RR 下都存在 Write Skew！'
      },
      {
        wrong: '直接锁多行 `shelf_items` 却忘记写 `ORDER BY id`。',
        right: '凡是锁定多行记录，必须统一按主键升序，或直接锁父表 `shelves(id=1)` 单行以最小化锁粒度并消除死锁。'
      }
    ],
    comparison: [
      { name: '普通 SELECT + UPDATE（快照读）', strength: '读不加锁，吞吐最高', cost: '彻底暴露在 Lost Update 与 Write Skew 风险下' },
      { name: 'SELECT ... FOR UPDATE（当前读锁）', strength: '强迫并发校验串行化，100% 守住跨行货架约束', cost: '冲突事务需排队等待提交，需保持事务极短' },
      { name: '锁父实体行（shelves id=1 FOR UPDATE）', strength: '只锁 1 条父记录，彻底规避范围间隙锁死锁，最适合货架编排', cost: '要求业务表存在清晰的父实体表' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · Locking Reads (FOR UPDATE)', note: '官方详解快照读与锁定读的本质差异', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-locking-reads.html' }
    ],
    imports: ['sync'],
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE shelf_items (
\t\t\tid INT PRIMARY KEY,
\t\t\tshelf_id INT NOT NULL,
\t\t\tspu_title VARCHAR(32) NOT NULL,
\t\t\ton_sale TINYINT NOT NULL,
\t\t\tKEY idx_shelf_sale (shelf_id, on_sale)
\t\t) ENGINE=InnoDB;
\t\tINSERT INTO shelf_items VALUES (1, 1, '旗舰无线耳机', 1), (2, 1, '限量机械键盘', 1);
\t\`)
\tif err != nil { return err }

\ttakeOffline := func(itemID int) (bool, error) {
\t\ttx, err := db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead})
\t\tif err != nil { return false, err }
\t\tdefer tx.Rollback()

\t\t// 关键：使用 FOR UPDATE 当前读有序锁住当前货架全部在售商品，阻止并发 Write Skew！
\t\trows, err := tx.QueryContext(ctx, "SELECT id FROM shelf_items WHERE shelf_id = 1 AND on_sale = 1 ORDER BY id FOR UPDATE")
\t\tif err != nil { return false, err }
\t\tonSaleCount := 0
\t\tfor rows.Next() { onSaleCount++ }
\t\t_ = rows.Close()

\t\tif onSaleCount < 2 {
\t\t\t_ = tx.Rollback()
\t\t\treturn false, nil
\t\t}
\t\tif _, err := tx.ExecContext(ctx, "UPDATE shelf_items SET on_sale = 0 WHERE id = ?", itemID); err != nil { return false, err }
\t\tif err := tx.Commit(); err != nil { return false, err }
\t\treturn true, nil
\t}

\tvar wg sync.WaitGroup
\tresults := make([]bool, 2)
\tfor i, itemID := range []int{1, 2} {
\t\twg.Add(1)
\t\tgo func(idx, id int) {
\t\t\tdefer wg.Done()
\t\t\tok, err := takeOffline(id)
\t\t\tif err != nil { fmt.Printf("下架商品 %d 异常: %v\\n", id, err); return }
\t\t\tresults[idx] = ok
\t\t}(i, itemID)
\t}
\twg.Wait()
\tfmt.Printf("货架并发下架结果 -> 耳机=%v, 键盘=%v（严格只允许下架 1 款，货架永不开天窗！）\\n", results[0], results[1])
\treturn nil`,
    challenge: `\t// 故障复现：首页主推货架(shelf_id=1)只剩 2 款在售品，规则要求至少保留 1 款在售。
\t// 两位运营并发下架各自商品，由于使用普通 SELECT COUNT(*) 快照读，两人同时看到 2 款在售，
\t// 在 REPEATABLE READ 下双双下架成功，导致首页货架变成 0 款开天窗（Write Skew）！
\t// 请用 FOR UPDATE 当前读（并移除人为同步屏障）修复，确保严格保留 1 款在售商品。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE shelf_items (
\t\t\tid INT PRIMARY KEY,
\t\t\tshelf_id INT NOT NULL,
\t\t\tspu_title VARCHAR(32) NOT NULL,
\t\t\ton_sale TINYINT NOT NULL,
\t\t\tKEY idx_shelf_sale (shelf_id, on_sale)
\t\t) ENGINE=InnoDB;
\t\tINSERT INTO shelf_items VALUES (1, 1, '旗舰无线耳机', 1), (2, 1, '限量机械键盘', 1);
\t\`)
\tif err != nil { return err }

\tready := make(chan struct{}, 2)
\tgoAhead := make(chan struct{})

\ttakeOffline := func(itemID int) (bool, error) {
\t\ttx, err := db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead})
\t\tif err != nil { return false, err }
\t\tdefer tx.Rollback()

\t\t// Bug: 普通快照读不加锁，并发下两人都读到 2 款在售！
\t\tvar count int
\t\tif err := tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM shelf_items WHERE shelf_id = 1 AND on_sale = 1").Scan(&count); err != nil { return false, err }
\t\tready <- struct{}{}
\t\t<-goAhead

\t\tif count < 2 {
\t\t\t_ = tx.Rollback()
\t\t\treturn false, nil
\t\t}
\t\tif _, err := tx.ExecContext(ctx, "UPDATE shelf_items SET on_sale = 0 WHERE id = ?", itemID); err != nil { return false, err }
\t\tif err := tx.Commit(); err != nil { return false, err }
\t\treturn true, nil
\t}

\tvar wg sync.WaitGroup
\tresults := make([]bool, 2)
\tfor i, itemID := range []int{1, 2} {
\t\twg.Add(1)
\t\tgo func(idx, id int) {
\t\t\tdefer wg.Done()
\t\t\tok, err := takeOffline(id)
\t\t\tif err != nil { fmt.Printf("下架商品 %d 异常: %v\\n", id, err); return }
\t\t\tresults[idx] = ok
\t\t}(i, itemID)
\t}
\t<-ready
\t<-ready
\tclose(goAhead)
\twg.Wait()
\tfmt.Printf("当前下架结果 -> 耳机=%v, 键盘=%v（若均为 true 则首页货架开天窗变空！）\\n", results[0], results[1])
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE shelf_items (
\t\t\tid INT PRIMARY KEY,
\t\t\tshelf_id INT NOT NULL,
\t\t\tspu_title VARCHAR(32) NOT NULL,
\t\t\ton_sale TINYINT NOT NULL,
\t\t\tKEY idx_shelf_sale (shelf_id, on_sale)
\t\t) ENGINE=InnoDB;
\t\tINSERT INTO shelf_items VALUES (1, 1, '旗舰无线耳机', 1), (2, 1, '限量机械键盘', 1);
\t\`)
\tif err != nil { return err }

\ttakeOffline := func(itemID int) (bool, error) {
\t\ttx, err := db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead})
\t\tif err != nil { return false, err }
\t\tdefer tx.Rollback()

\t\trows, err := tx.QueryContext(ctx, "SELECT id FROM shelf_items WHERE shelf_id = 1 AND on_sale = 1 ORDER BY id FOR UPDATE")
\t\tif err != nil { return false, err }
\t\tcount := 0
\t\tfor rows.Next() { count++ }
\t\t_ = rows.Close()

\t\tif count < 2 {
\t\t\t_ = tx.Rollback()
\t\t\treturn false, nil
\t\t}
\t\tif _, err := tx.ExecContext(ctx, "UPDATE shelf_items SET on_sale = 0 WHERE id = ?", itemID); err != nil { return false, err }
\t\tif err := tx.Commit(); err != nil { return false, err }
\t\treturn true, nil
\t}

\tvar wg sync.WaitGroup
\tresults := make([]bool, 2)
\tfor i, itemID := range []int{1, 2} {
\t\twg.Add(1)
\t\tgo func(idx, id int) {
\t\t\tdefer wg.Done()
\t\t\tok, err := takeOffline(id)
\t\t\tif err != nil { fmt.Printf("下架商品 %d 异常: %v\\n", id, err); return }
\t\t\tresults[idx] = ok
\t\t}(i, itemID)
\t}
\twg.Wait()
\tfmt.Printf("修复后下架结果 -> 耳机=%v, 键盘=%v\\n", results[0], results[1])
\treturn nil`,
    verify: `var remaining int
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM shelf_items WHERE shelf_id = 1 AND on_sale = 1").Scan(&remaining)
expect("首页主推货架严格保留 1 款在售商品（杜绝 Write Skew 导致开天窗变 0）", remaining == 1, fmt.Sprintf("on_sale_remaining=%d", remaining))`,
    task: '移除人为同步通道，将 `takeOffline` 中的普通快照读 `SELECT COUNT(*)` 升级为带 `ORDER BY id FOR UPDATE` 的当前读加锁检查，确保两位运营并发下架时严格只放行 1 人、货架永不开天窗。',
    hints: [
      '改用 `SELECT id FROM shelf_items WHERE shelf_id = 1 AND on_sale = 1 ORDER BY id FOR UPDATE` 统计真实在售数，读完立即 `rows.Close()`。',
      '删掉原故障复现中强行并发等待的 `ready` / `goAhead` 通道，否则后到达的事务被 `FOR UPDATE` 阻塞时主协程会卡死。'
    ],
    question: '为什么在 `REPEATABLE READ` 下，两个并发事务各自读取同一货架的在售商品数，然后分别下架**不同主键**的商品，依然会击穿“至少留 1 款”的约束？',
    options: [
      'InnoDB 的 REPEATABLE READ 存在严重 Bug 没实现 MVCC',
      '普通 SELECT 是不加锁的快照读，而两个 UPDATE 修改的是不同行互不产生行锁冲突，从而引发 Write Skew（写偏斜）',
      '因为 MySQL 事务不支持 WHERE 子句',
      '只有当货架超过 100 万款商品时才会发生'
    ],
    answer: 1,
    explanation: 'Write Skew 是快照隔离的固有边界：只防同行的写-写冲突，不防不同行的读-写交叉依赖。必须用 `FOR UPDATE` 或锁父行 `shelves(id=1)` 解决。',
    source: 'MySQL 8.4 Reference Manual - Locking Reads'
  },
  {
    id: 'db-long-tx-purge',
    module: '04 · 价格、订单快照与交易并发（MVCC）',
    tag: '长事务 · Undo 膨胀',
    shortTitle: 'Day 55：长事务、Undo 堆积与 Purge 阻塞',
    title: '一个忘提交的货架导出长事务，如何把整库 Undo 与查询拖死？',
    minutes: 18,
    kind: '真实实验',
    goal: '把 MVCC ReadView 与 Undo 回收串联起来：理解长事务如何卡死 Purge 线程、拖慢全库货架查询，掌握在自有服务器上通过 `INNODB_TRX` 与 `innodb_undo_log_truncate` 监控与治理长事务。',
    scenario: {
      title: '【小欢甄选 Day 55】货架报表导出忘了 Commit，2 小时后全站下单和查货架全线变慢！',
      problem: '运营导表接口先 `db.BeginTx()`，然后一边读 `skus` 一边同步调外部 HTTP 推送通知（耗时数分钟）甚至早退忘了 `Commit/Rollback`。虽然它只读不写、没持任何行锁，全站高频更新表的查询延迟却肉眼可见地越来越慢！',
      impact: '只要这个 2 小时前的 ReadView 没关闭，InnoDB 的清理工（Purge 线程）就**绝不敢删掉**这 2 小时里全库任何表产生的旧 Undo 版本！History List 飙到百万级，Undo 盘暴涨，所有普通查询都要顺着巨长版本链找旧版本！'
    },
    commands: [
      { cmd: 'SELECT trx_id, trx_state, trx_started, trx_rows_modified FROM information_schema.INNODB_TRX', desc: '实时排查所有正在运行或挂起的 InnoDB 长事务' },
      { cmd: 'SHOW ENGINE INNODB STATUS', desc: '查看 TRANSACTIONS 段的 History list length（Undo 堆积核心指标）' },
      { cmd: "SHOW VARIABLES LIKE 'innodb_undo_log_truncate'", desc: '自有服务器确认开启独立 Undo 表空间自动收缩（MySQL 8 默认 ON）' },
      { cmd: 'SET SESSION max_execution_time = 5000', desc: '为单条只读报表 SQL 设置执行超时保护（毫秒）' }
    ],
    body: `### 1. 只读长事务没加锁，为什么也能拖死整库？

回顾 Day 50 的 MVCC 机制：InnoDB 必须保证所有**尚未关闭的 ReadView** 都能读到其创建时刻的历史版本。
- 上午 10:00 运营导表开启了事务 T1（只做了一次 \`SELECT\`，之后一直挂着不提交）；
- 10:00~12:00 期间，\`skus\` 库存和 \`orders\` 订单被高频 \`UPDATE\` 了 500 万次；
- 因为 T1 的 \`ReadView\` 还在，Purge 线程**无法清理 10:00 之后的任何 Undo 记录**！
- **连锁反应**：
  1. \`History list length\` 飙升至数百万，磁盘 Undo 表空间（\`undo_001 / undo_002\`）暴涨几十 GB；
  2. 普通查询被迫遍历极长的 Undo 版本链，CPU 飙高；
  3. **对比 PostgreSQL**：PG 的长事务后果甚至更严峻——会卡死 \`VACUUM\` 清理死元组（Dead Tuples），导致主堆表和索引本身发生严重**表膨胀（Table/Index Bloat）**！

### 2. 自有服务器与 Go 事务边界三大铁律

1. **绝不在数据库事务内做任何网络 RPC、HTTP 调用、上传 OSS 或休眠**；
2. **先算后写，缩短事务窗口**：外部校验全部前置到 \`BeginTx\` 之前，事务里只放紧凑的 SQL；
3. **自有服务器巡检脚本**：定时查 \`information_schema.INNODB_TRX WHERE TIME_TO_SEC(TIMEDIFF(NOW(), trx_started)) > 30\` 报警，并确保 MySQL 8 开启 \`innodb_undo_log_truncate = ON\`，防止单次偶发长事务把磁盘永久撑爆！

> **进入下一阶段预告**：阶段 04 交易与 MVCC 吃透了！**Day 60（阶段 05）** 小欢甄选 迎来「爆款限量秒杀与下单预占」大考——20 并发抢 10 件库存、8 个后台 Worker 并发回收 24 笔超时未支付预占单、多 SKU 购物车交叉加锁爆出 Error 1213 死锁！`,
    pitfalls: [
      {
        wrong: '为了省事，在 HTTP Handler 入口直接 `BeginTx`，把整个下单接口（含调微信支付网关、发短信）全包在同一个事务里。',
        right: '网络 I/O 抖动 10 秒就会把数据库连接、SKU 行锁和 ReadView 全部锁死 10 秒！正确模式是「事务外调外部 → 开短事务写库提交 → Outbox 异步通知」。'
      },
      {
        wrong: '以为只读报表事务（没写数据）挂着不提交没关系。',
        right: '只要执行过一次快照读，只读事务的 ReadView 就会卡住全库 InnoDB 的 Purge 回收（以及 PG 的 VACUUM）！'
      }
    ],
    comparison: [
      { name: 'InnoDB Undo Purge 阻塞', strength: 'MySQL 8 开启 innodb_undo_log_truncate 后，长事务结束可自动收缩 Undo 文件', cost: '挂起期间 History List 暴涨，拖慢所有高频更新表的版本链回溯' },
      { name: 'PostgreSQL VACUUM 阻塞', strength: '回滚瞬间完成（无需重放 Undo）', cost: '长事务阻止 VACUUM 回收堆表死元组，引发长期表/索引膨胀（Bloat）' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · InnoDB Purge Configuration', note: '官方详解 Purge 线程、Undo 回收与长事务影响', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-purge-configuration.html' },
      { title: 'MySQL 8.4 Manual · INFORMATION_SCHEMA.INNODB_TRX Table', note: '在线排查活跃长事务的核心系统视图', url: 'https://dev.mysql.com/doc/refman/8.4/en/information-schema-innodb-trx-table.html' }
    ],
    imports: ['time'],
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE skus (id INT PRIMARY KEY, stock INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE trx_audit (phase VARCHAR(32) PRIMARY KEY, active_trx INT NOT NULL, elapsed_ms INT NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO skus VALUES (1001, 100);
\t\`)
\tif err != nil { return err }

\t// 正确示范：外部风控/HTTP 耗时放在事务外，事务内只保留极短 SQL 并立即提交！
\tstart := time.Now()
\ttime.Sleep(80 * time.Millisecond)
\ttxStart := time.Now()
\ttx, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tdefer tx.Rollback()
\tvar stock int
\tif err := tx.QueryRowContext(ctx, "SELECT stock FROM skus WHERE id = 1001").Scan(&stock); err != nil { return err }
\tif _, err := tx.ExecContext(ctx, "UPDATE skus SET stock = stock - 1 WHERE id = 1001"); err != nil { return err }
\tif err := tx.Commit(); err != nil { return err }
\ttxMs := int(time.Since(txStart).Milliseconds())

\tvar activeTrx int
\t_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM information_schema.INNODB_TRX").Scan(&activeTrx)
\t_, err = db.ExecContext(ctx, "INSERT INTO trx_audit VALUES ('clean', ?, ?)", activeTrx, txMs)
\tfmt.Printf("总耗时=%dms, 事务仅持有=%dms, 提交后悬挂活跃事务=%d\\n", time.Since(start).Milliseconds(), txMs, activeTrx)
\treturn err`,
    challenge: `\t// 故障复现：
\t// 1) 代码在扣 SKU 库存事务内休眠 250ms 模拟调用外部 HTTP，严重拉长事务与行锁持有时间；
\t// 2) 还开启了一个只读货架导出事务 txLeak 却忘记 Commit/Rollback，导致 INNODB_TRX 中残留未关闭的长事务！
\t// 请重构：把外部耗时移出事务，并确保所有事务及时提交/关闭（trx_audit 中 active_trx == 0 且 elapsed_ms < 100）。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE skus (id INT PRIMARY KEY, stock INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE trx_audit (phase VARCHAR(32) PRIMARY KEY, active_trx INT NOT NULL, elapsed_ms INT NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO skus VALUES (1001, 100);
\t\`)
\tif err != nil { return err }

\t// Bug 1: 只读货架导出事务开启并执行了快照读，却忘记关闭，卡死全库 Purge！
\ttxLeak, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tvar leakStock int
\t_ = txLeak.QueryRowContext(ctx, "SELECT stock FROM skus WHERE id = 1001").Scan(&leakStock)

\ttxStart := time.Now()
\ttx, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tdefer tx.Rollback()
\t// Bug 2: 事务内夹带耗时 250ms 的外部网络调用！
\ttime.Sleep(250 * time.Millisecond)
\tif _, err := tx.ExecContext(ctx, "UPDATE skus SET stock = stock - 1 WHERE id = 1001"); err != nil { return err }
\tif err := tx.Commit(); err != nil { return err }
\ttxMs := int(time.Since(txStart).Milliseconds())

\tvar activeTrx int
\t_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM information_schema.INNODB_TRX").Scan(&activeTrx)
\t_, err = db.ExecContext(ctx, "INSERT INTO trx_audit VALUES ('clean', ?, ?)", activeTrx, txMs)
\tfmt.Printf("当前结果 -> 事务持有=%dms, 悬挂活跃长事务=%d\\n", txMs, activeTrx)
\treturn err`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE skus (id INT PRIMARY KEY, stock INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE trx_audit (phase VARCHAR(32) PRIMARY KEY, active_trx INT NOT NULL, elapsed_ms INT NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO skus VALUES (1001, 100);
\t\`)
\tif err != nil { return err }

\ttxRead, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tvar readStock int
\t_ = txRead.QueryRowContext(ctx, "SELECT stock FROM skus WHERE id = 1001").Scan(&readStock)
\t_ = txRead.Commit()

\t// 外部耗时放到事务之前执行
\ttime.Sleep(80 * time.Millisecond)

\ttxStart := time.Now()
\ttx, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tdefer tx.Rollback()
\tif _, err := tx.ExecContext(ctx, "UPDATE skus SET stock = stock - 1 WHERE id = 1001"); err != nil { return err }
\tif err := tx.Commit(); err != nil { return err }
\ttxMs := int(time.Since(txStart).Milliseconds())

\tvar activeTrx int
\t_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM information_schema.INNODB_TRX").Scan(&activeTrx)
\t_, err = db.ExecContext(ctx, "INSERT INTO trx_audit VALUES ('clean', ?, ?)", activeTrx, txMs)
\tfmt.Printf("修复后 -> 事务持有=%dms, 悬挂活跃事务=%d\\n", txMs, activeTrx)
\treturn err`,
    verify: `var stock, activeTrx, elapsedMs int
_ = db.QueryRowContext(ctx, "SELECT stock FROM skus WHERE id = 1001").Scan(&stock)
err := db.QueryRowContext(ctx, "SELECT active_trx, elapsed_ms FROM trx_audit WHERE phase = 'clean'").Scan(&activeTrx, &elapsedMs)
expect("SKU 库存正确扣减为 99", stock == 99, fmt.Sprintf("stock=%d", stock))
expect("所有事务已关闭，INNODB_TRX 悬挂事务数为 0", err == nil && activeTrx == 0, fmt.Sprintf("active_trx=%d", activeTrx))
expect("外部耗时已移出事务，事务持有时间 < 100ms", err == nil && elapsedMs < 100, fmt.Sprintf("elapsed_ms=%d", elapsedMs))`,
    task: '把外部 `time.Sleep` 移出事务边界，并及时提交/关闭只读导出事务 `txLeak`，使 `skus.stock == 99`、提交后 `INNODB_TRX` 悬挂事务数为 0 且事务持有耗时 `< 100ms`。',
    hints: [
      '在 `txLeak` 读完数据后立即调用 `txLeak.Commit()` 或 `txLeak.Rollback()` 关闭它的 ReadView。',
      '把 `time.Sleep(...)` 挪到 `db.BeginTx` 之前执行，确保事务窗口内只做极快的 SQL 更新。'
    ],
    question: '为什么一个仅仅执行了普通 `SELECT`、从未加过任何行锁的只读长事务，挂起 3 小时后也会拖慢整库高频业务？',
    options: [
      '只读事务会自动锁住整张表不让写入',
      '它持有的最老 ReadView 会阻止 InnoDB Purge 线程回收这 3 小时内全库产生的所有历史 Undo 版本，导致 Undo 暴涨与版本链扫描严重变慢',
      '只读事务会关闭 Buffer Pool 缓存',
      'MySQL 禁止同时运行超过 2 个只读事务'
    ],
    answer: 1,
    explanation: 'Purge 线程只能清理比「当前全库最老活跃 ReadView」还要早的历史 Undo。一个忘记提交的只读事务就能把整库的 Undo 回收闸门死死卡住！',
    source: 'MySQL 8.4 Reference Manual - InnoDB Purge & INNODB_TRX'
  }
];
