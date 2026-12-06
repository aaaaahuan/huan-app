import type { LessonSeed } from '../course';
import { BASE_SCHEMA_AFTER_L21 } from './mall-schema';

export const mysqlModule5Durability: LessonSeed[] = [
  {
    id: 'db-batch-fsync',
    module: '06 · 生产抗压、CQRS 读宽表与服务器调优',
    tag: 'fsync · Group Commit',
    shortTitle: 'Day 80：大促批量铺货 skus 与 fsync',
    title: '大促批量铺货慢 50 倍？skus 写入 fsync 鸿沟与 Group Commit',
    minutes: 20,
    kind: '真实实验',
    goal: '在真实的 `innodb_flush_log_at_trx_commit=1` 强持久模式下，向商城 `skus` 表大促铺货 300 条新品规格；亲手实测逐条 autocommit 与「显式事务 + 多值 INSERT」的数十倍耗时鸿沟，掌握 Group Commit 与 SSD 服务器调优！',
    scenario: {
      title: '【小欢甄选 Day 80】大促前批量往 `skus` 铺货 5 万条商品花了 12 分钟，把自有服务器磁盘 IOPS 打爆！',
      problem: '铺货同步工具在 Go `for` 循环里每条 SKU 直接调 `db.Exec("INSERT INTO skus ...")`。在生产默认的 `autocommit=1` + `innodb_flush_log_at_trx_commit=1` 下，5 万条记录触发了 5 万次网络 RTT 和 5 万次磁盘 `fsync`！',
      impact: '每次 `fsync` 都要等磁盘控制器真正落盘（0.5~5ms），单线程逐条写极限只有几百行/秒；而每 100~500 行打包进单个显式事务并用多值 `INSERT VALUES (...),(...)`，吞吐瞬间暴涨 20~100 倍！'
    },
    deliverable: {
      inherited: '阶段 01~05 建成的 12 张核心表（大促批量往 `skus` 导入新品规格）',
      items: [
        { action: 'service', target: 'bulkImportSKUs', detail: 'Go 服务：显式事务 + 每批 100 行多值 INSERT 批量导入 skus' }
      ],
      serviceOutput: 'CatalogService.BulkImportSKUs(items)：在双 1 强持久模式下实现高吞吐铺货',
      verificationGoal: 'skus 完整导入 300 条且耗时比逐条提交快至少 3 倍（flush_log=1）',
      mallTables: ['spus', 'skus', 'categories', 'category_mappings', 'shelves', 'shelf_items', 'spu_drafts', 'spu_details', 'orders', 'order_items', 'payment_webhooks', 'stock_reservations']
    },
    commands: [
      { cmd: "SHOW VARIABLES LIKE 'innodb_flush_log_at_trx_commit'", desc: '查看 Redo Log 刷盘策略（1=每次提交 fsync，最安全）' },
      { cmd: 'INSERT INTO skus(...) VALUES (...),(...),(...)', desc: '多值批量插入，大幅减少 SQL 解析、网络 RTT 与刷盘次数' },
      { cmd: 'BEGIN; ... 分批写入 ...; COMMIT;', desc: '合并为单次事务提交，把 100 次 fsync 摊薄为 1 次' }
    ],
    body: `### 承接阶段 05：双 11 压测前夕，先把海量 SKU 安全快速铺进 \`skus\` 表！

大促前运营要一口气往 \`skus\` 导入 5 万个新品规格。很多开发直接在 Go \`for\` 循环里每插 1 行调一次 \`db.Exec("INSERT ...")\`——结果发现慢得像蜗牛，查来查去竟有人把数据库安全开关给关了！今天就用真实磁盘动作讲清这笔性能账。

---

### 1. 先算慢在哪：一次 \`autocommit INSERT\` 到底经历了什么？

MySQL 默认 \`autocommit = ON\`，而且交易库为了防断电丢单必须开 **\`innodb_flush_log_at_trx_commit = 1\`**。这意味着你在 \`for\` 循环里每调 1 次 \`db.Exec\`，就要死等两件极其昂贵的事：
1. **1 次 Go 与 MySQL 之间的网络来回（RTT）** + SQL 解析；
2. **1 次真实的磁盘控制器物理刷盘（\`fsync\`）**（哪怕 NVMe SSD，每次强刷都要耗时零点几到几毫秒，一秒极限也就写几百上千次）。

逐条插 5 万行 = 逼磁盘强刷 5 万次；而如果把 **每 100~500 条拼成多值 \`INSERT VALUES (...),(...)\` 并包在同一个 \`BEGIN ... COMMIT\` 事务里**，5 万行变成几百个事务、几百次刷盘——**吞吐直接飙升 20~100 倍，同时一丁点安全性都没有牺牲！**

---

### 2. \`innodb_flush_log_at_trx_commit\` 三档生死线（绝不能乱改！）

| 参数值 | 每次 \`COMMIT\` 时 Redo Log 走到哪？ | 崩溃/断电风险 | 适用场景 |
| --- | --- | --- | --- |
| **\`1\`（交易库唯一选择 ✅）** | 立即写进 OS 缓存并调用 **\`fsync\` 强刷落盘** | \`mysqld\` 进程崩或服务器直接断电：**0 丢失！** | 所有 \`orders\` / \`skus\` 核心业务库（搭配 \`sync_binlog=1\` 称“双 1”） |
| **\`2\`** | 只写到操作系统 Page Cache，由后台每秒统一刷盘 1 次 | \`mysqld\` 崩不丢；**整台机器突然断电会丢最后 ~1 秒已提交订单！** | 允许极少丢失的非核心统计库 |
| **\`0\`** | 只留在 MySQL 自己的内存 Log Buffer，每秒刷盘 | 连 \`mysqld\` 进程挂掉都会丢最近 ~1 秒数据！ | 仅限监控日志/临时分析库 |

*(在大量并发请求同时提交时，InnoDB 还会自动启动 **Group Commit 组提交**：把同一微秒窗内到达的一组事务打包做 1 次 \`fsync\`；而单线程导数没有并发帮你拼，所以一定要自己在代码里手动分批事务！记住每批 200~1000 行即可，千万别一个事务塞 100 万行——万一中途报错回滚 Undo 能跑十几分钟。)*

---

### 3. 自有 Linux 服务器 SSD 调优关键参数

- 如果部署在自己的云盘 / NVMe SSD 服务器上，MySQL 默认 **\`innodb_io_capacity = 200\`**（十年前老机械硬盘的默认值！）会让后台刷脏跟不上大促写入；务必调高到 **\`2000 ~ 4000\`**（\`innodb_io_capacity_max = 8000+\`）释放 SSD 并发带宽！

> **下一步演进预告**：双 1 保证了每次提交都要写 Redo Log，那机房如果真的在写入一半时突然拔电源（\`SIGKILL\`）怎么办？**第 24 节（Day 82）** 沙箱真实强杀 \`mysqld\`，亲眼见证 \`orders\` 与 \`payment_webhooks\` 的断电自愈恢复！`,
    pitfalls: [
      {
        wrong: '为了导数快，把生产核心交易库的 `innodb_flush_log_at_trx_commit` 改成了 `0` 或 `2`。',
        right: '宁可优化应用层做分批事务 + 多值 `INSERT`，也绝不牺牲核心账务库的强持久性（双 1 配置）。'
      },
      {
        wrong: '一个事务里一口气插 100 万行不切批。',
        right: '超大事务会产生巨量 Undo 日志和主从延迟，一旦回滚耗时极长！最佳实践是**每 200~1000 行一个事务分批提交**。'
      }
    ],
    comparison: [
      { name: '逐条 autocommit INSERT', strength: '写法简单', cost: 'N 次 RTT + N 次 fsync，批量导入慢 20~100 倍' },
      { name: '分批事务 + 多值 INSERT（100~500 行/批）', strength: 'RTT 与 fsync 次数缩小百倍，同时守住双 1 强持久性', cost: '需切片控制单条 SQL 占位符上限（65535）' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · innodb_flush_log_at_trx_commit', note: '官方 0/1/2 三档刷盘行为与 Group Commit 说明', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-parameters.html#sysvar_innodb_flush_log_at_trx_commit' },
      { title: 'MySQL 8.4 Manual · Bulk Data Loading for InnoDB Tables', note: '官方 InnoDB 批量写入性能指南', url: 'https://dev.mysql.com/doc/refman/8.4/en/optimizing-innodb-bulk-data-loading.html' }
    ],
    baseSchema: BASE_SCHEMA_AFTER_L21,
    imports: ['strings', 'time'],
    runtimeOptions: { innodbFlushLogAtTrxCommit: 1 },
    example: `\t// 建立对照表 skus_single_bench 测试逐条写入，正式铺货写入商城 skus 表
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE skus_single_bench (id INT AUTO_INCREMENT PRIMARY KEY, sku_code VARCHAR(32) NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE fsync_bench (id INT PRIMARY KEY, single_us BIGINT NOT NULL, batch_us BIGINT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\tconst total = 300
\tt0 := time.Now()
\tfor i := 0; i < total; i++ {
\t\tif _, err := db.ExecContext(ctx, "INSERT INTO skus_single_bench(sku_code) VALUES (?)", fmt.Sprintf("OLD-%05d", i)); err != nil { return err }
\t}
\tsingleUs := time.Since(t0).Microseconds()

\t// Go 服务能力：显式事务 + 每批 100 行多值 INSERT 批量铺货到 skus
\tt1 := time.Now()
\ttx, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tconst chunk = 100
\tfor start := 0; start < total; start += chunk {
\t\tend := start + chunk
\t\tif end > total { end = total }
\t\tn := end - start
\t\tph := strings.TrimSuffix(strings.Repeat("(101, 102, ?, 19900, 50),", n), ",")
\t\targs := make([]any, 0, n)
\t\tfor i := start; i < end; i++ { args = append(args, fmt.Sprintf("BULK-SKU-%05d", i)) }
\t\tif _, err := tx.ExecContext(ctx, "INSERT INTO skus(spu_id, backend_cat_id, sku_code, price_cents, stock) VALUES "+ph, args...); err != nil { _ = tx.Rollback(); return err }
\t}
\tif err := tx.Commit(); err != nil { return err }
\tbatchUs := time.Since(t1).Microseconds()

\t_, err = db.ExecContext(ctx, "INSERT INTO fsync_bench VALUES (1, ?, ?)", singleUs, batchUs)
\tfmt.Printf("铺货 %d SKU（flush_log=1）-> 逐条: %.1fms | 批量多值事务: %.1fms (提速 %.1fx)\\n",
\t\ttotal, float64(singleUs)/1000, float64(batchUs)/1000, float64(singleUs)/float64(max(batchUs, 1)))
\treturn err`,
    challenge: `\t// 故障复现：往商城 skus 表导入 300 个新品规格时依然采用逐条 autocommit 插入，在 flush_log=1 下触发 300 次 fsync！
\t// 请将 skus 的写入优化为「显式事务 + 每批 100 行多值 INSERT」，使速度比逐条提交提升 3 倍以上。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE skus_single_bench (id INT AUTO_INCREMENT PRIMARY KEY, sku_code VARCHAR(32) NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE fsync_bench (id INT PRIMARY KEY, single_us BIGINT NOT NULL, batch_us BIGINT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\tconst total = 300
\tt0 := time.Now()
\tfor i := 0; i < total; i++ {
\t\tif _, err := db.ExecContext(ctx, "INSERT INTO skus_single_bench(sku_code) VALUES (?)", fmt.Sprintf("OLD-%05d", i)); err != nil { return err }
\t}
\tsingleUs := time.Since(t0).Microseconds()

\t// Bug: 往 skus 铺货也是逐条自动提交，完全没用批量与事务合并！
\tt1 := time.Now()
\tfor i := 0; i < total; i++ {
\t\tif _, err := db.ExecContext(ctx, "INSERT INTO skus(spu_id, backend_cat_id, sku_code, price_cents, stock) VALUES (101, 102, ?, 19900, 50)", fmt.Sprintf("BULK-SKU-%05d", i)); err != nil { return err }
\t}
\tbatchUs := time.Since(t1).Microseconds()

\t_, err = db.ExecContext(ctx, "INSERT INTO fsync_bench VALUES (1, ?, ?)", singleUs, batchUs)
\tfmt.Printf("%s -> single=%.1fms | batch=%.1fms\\n", strings.TrimSpace("当前对比"), float64(singleUs)/1000, float64(batchUs)/1000)
\treturn err`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE skus_single_bench (id INT AUTO_INCREMENT PRIMARY KEY, sku_code VARCHAR(32) NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE fsync_bench (id INT PRIMARY KEY, single_us BIGINT NOT NULL, batch_us BIGINT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\tconst total = 300
\tt0 := time.Now()
\tfor i := 0; i < total; i++ {
\t\tif _, err := db.ExecContext(ctx, "INSERT INTO skus_single_bench(sku_code) VALUES (?)", fmt.Sprintf("OLD-%05d", i)); err != nil { return err }
\t}
\tsingleUs := time.Since(t0).Microseconds()

\tt1 := time.Now()
\ttx, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tconst chunk = 100
\tfor start := 0; start < total; start += chunk {
\t\tend := start + chunk
\t\tif end > total { end = total }
\t\tn := end - start
\t\tph := strings.TrimSuffix(strings.Repeat("(101, 102, ?, 19900, 50),", n), ",")
\t\targs := make([]any, 0, n)
\t\tfor i := start; i < end; i++ { args = append(args, fmt.Sprintf("BULK-SKU-%05d", i)) }
\t\tif _, err := tx.ExecContext(ctx, "INSERT INTO skus(spu_id, backend_cat_id, sku_code, price_cents, stock) VALUES "+ph, args...); err != nil { _ = tx.Rollback(); return err }
\t}
\tif err := tx.Commit(); err != nil { return err }
\tbatchUs := time.Since(t1).Microseconds()

\t_, err = db.ExecContext(ctx, "INSERT INTO fsync_bench VALUES (1, ?, ?)", singleUs, batchUs)
\tfmt.Printf("优化后对比 -> single=%.1fms | batch=%.1fms (提速 %.1fx)\\n",
\t\tfloat64(singleUs)/1000, float64(batchUs)/1000, float64(singleUs)/float64(max(batchUs, 1)))
\treturn err`,
    verify: `var cnt int
var singleUs, batchUs int64
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM skus WHERE sku_code LIKE 'BULK-SKU-%'").Scan(&cnt)
_ = db.QueryRowContext(ctx, "SELECT single_us, batch_us FROM fsync_bench WHERE id = 1").Scan(&singleUs, &batchUs)
expect("skus 完整批量铺货 300 条新品规格", cnt == 300, fmt.Sprintf("rows=%d", cnt))
expect("批量事务速度比逐条提交快至少 3 倍", batchUs > 0 && float64(singleUs) >= float64(batchUs)*3.0, fmt.Sprintf("single=%.1fms batch=%.1fms speedup=%.1fx", float64(singleUs)/1000, float64(batchUs)/1000, float64(singleUs)/float64(max(batchUs, 1))))`,
    task: '将 `skus` 表的 300 行铺货写入改造成「显式事务 + 每批 100 行多值 INSERT」，确保 300 条 SKU 完整写入且实测耗时比逐条提交快至少 3 倍。',
    hints: [
      '用 `tx, err := db.BeginTx(ctx, nil)` 开启事务，每 100 行拼多值 `INSERT INTO skus(...) VALUES (...),(...),...` 最后统一 `tx.Commit()`。',
      '1 次 `Commit()` 只做 1 次 Redo Log `fsync`，把 300 次磁盘同步压成 1 次！'
    ],
    question: '在 `innodb_flush_log_at_trx_commit = 1` 下，为什么 50 个并发连接同时 `COMMIT` 时，吞吐远高于单连接连续 `COMMIT` 50 次？',
    options: [
      '并发提交会自动跳过 Redo Log 写入',
      'InnoDB 的 Group Commit（组提交）会将同一时间窗口内多个事务的 Redo Log 合并为一次磁盘 `fsync` 批量落盘',
      '并发时 MySQL 会临时切换为内存表',
      'MySQL 给并发连接关闭了锁检查'
    ],
    answer: 1,
    explanation: 'Group Commit 是现代关系型数据库（InnoDB 与 PostgreSQL 均有）突破磁盘 IOPS 物理瓶颈的核心机制：将多路并发提交摊薄到同一次顺序写与 `fsync`。',
    source: 'MySQL 8.4 Reference Manual - innodb_flush_log_at_trx_commit'
  },
  {
    id: 'db-crash-recovery',
    module: '06 · 生产抗压、CQRS 读宽表与服务器调优',
    tag: 'WAL · 断电恢复',
    shortTitle: 'Day 82：orders/payment 断电与 SIGKILL 恢复',
    title: '机房掉电订单不丢失：WAL、Doublewrite 与真实 mysqld SIGKILL 恢复',
    minutes: 22,
    kind: '真实实验',
    goal: '用「掌柜记流水账本」秒懂 WAL（Redo Log）、Undo Log 与 Doublewrite Buffer；直接在商城 `orders` + `payment_webhooks` 上执行交易并在结束后由沙箱对 `mysqld` 发送真实 `SIGKILL` 模拟断电重启验收！',
    scenario: {
      title: '【小欢甄选 Day 82】大促机房突然掉电！已写入 `orders` 并发出支付成功的订单，重启后还在吗？',
      problem: '内存 Buffer Pool 里的脏页还没来得及刷回 `.ibd` 数据文件，服务器就突然断电（等价于向 `mysqld` 发送 `SIGKILL`）；同时还有一笔中途没提交的废单悬在半空。重启后 InnoDB 凭什么保住已支付订单、擦除未提交废单？',
      impact: '全靠 **WAL（预写日志）** + **Doublewrite（防半页写损坏）**：只要 `COMMIT` 成功，Redo Log 一定已顺序 `fsync` 落盘；重启时 Redo 前滚恢复已提交订单，Undo 回滚抹掉未提交废单！'
    },
    deliverable: {
      inherited: '已建成 12 张核心表（直接在 `orders` 与 `payment_webhooks` 上演练断电恢复）',
      items: [
        { action: 'service', target: 'recordCrashSafePayment', detail: 'Go 服务：强持久提交订单支付状态并经历真实 mysqld SIGKILL 崩溃恢复验收' }
      ],
      serviceOutput: 'PaymentService.RecordCrashSafePayment()：断电重启后已提交订单 100% 恢复、未提交零残留',
      verificationGoal: '真实 SIGKILL 重启 mysqld 后，已提交订单 100% 找回且未提交废单彻底回滚',
      mallTables: ['spus', 'skus', 'categories', 'category_mappings', 'shelves', 'shelf_items', 'spu_drafts', 'spu_details', 'orders', 'order_items', 'payment_webhooks', 'stock_reservations']
    },
    commands: [
      { cmd: "SHOW VARIABLES LIKE 'innodb_doublewrite'", desc: '查看双写缓冲状态（防 16KB 页写一半断电产生 Torn Page）' },
      { cmd: "SHOW VARIABLES LIKE 'innodb_redo_log_capacity'", desc: 'MySQL 8+ 统一控制 Redo Log 总容量' },
      { cmd: 'SHOW ENGINE INNODB STATUS', desc: '观察 LOG 段的 LSN 与 Last checkpoint at' }
    ],
    body: `### 承接第 23 节：如果写入瞬间机房直接断电（\`SIGKILL\`），MySQL 凭什么不丢账也不乱账？

第 23 节强调 \`COMMIT\` 时必须把 Redo Log 强刷落盘。可很多初学者好奇：“既然修改已经在内存 **Buffer Pool** 里完成了，为什么不干脆直接把改好后的 16KB 数据页写入 \`.ibd\` 文件，反而多此一举先写什么 Redo Log 和 Doublewrite 呢？”

把 **“小卖部掌柜记账”** 的画面跑一遍，立刻全通：

---

### 1. 为什么先写 Redo Log，而不是直接刷数据页？

1. **刷数据页是“满世界乱跑的随机 I/O”**：买家下一笔单，要同时改 \`orders\` 的页、扣 \`skus\` 的页、插 \`order_items\` 的页、改好几棵二级索引的页——每一次都要在磁盘不同磁道/扇区搬动 **一整块 16KB 数据页**，极慢！
2. **写 Redo Log 是“流水账本尾部追加（WAL 预写日志）”**：InnoDB 只需要在磁盘上专门划一块顺序写的日志文件（\`innodb_redo_log_capacity\`），在账本最后飞快追加几十字节：“\`把 X 号页偏移 Y 处改成 1\`”，再 \`fsync\` 确认这行字刻死在盘上，就敢向用户喊 **\`COMMIT 成功\`**！

---

### 2. 真实遭遇 \`SIGKILL\` 断电后，重启那几秒钟到底发生了什么？

想象此时库里有两个事务：**\`ORD-COMMITTED-1\` 已经 \`COMMIT\`（它的 16KB 脏页还没刷盘，但 Redo 已落盘）**；而 **\`ORD-UNCOMMITTED-2\` 改了一半数据页就被意外写到一半，还没 \`COMMIT\`**！就在这时电源拔了：

| 恢复阶段 | 引擎执行动作 | 为什么必须要有这一步？ |
| --- | --- | --- |
| **① Doublewrite 双写修复（防半页撕裂）** | 如果发现某 16KB 数据页写到 8KB 就断电撕裂了（Torn Page），先从顺序的 **Doublewrite 区** 拷回完整备份页修好 | 操作系统写磁盘最小块是 **4KB**，而 InnoDB 一页是 **16KB**（要分 4 次写），刚好写一半掉电就会破坏页面结构！*(PG 的同类机制叫 Full Page Writes)* |
| **② Redo 前滚（Roll Forward）** | 从最后一次 Checkpoint 水位线起重放 Redo Log | 把内存里没来得及刷到 \`.ibd\` 的已提交订单 **\`ORD-COMMITTED-1\`** 一笔不漏全部恢复出来！ |
| **③ Undo 回滚（Roll Back）** | 扫描崩溃前未提交的活跃事务清单，顺着 Undo Log 逆向擦除修改 | 把半途而废没 \`COMMIT\` 的 **\`ORD-UNCOMMITTED-2\`** 彻底抹得干干净净！ |

---

### 3. 主从复制一致性幕后：Redo Log + Binlog 两阶段提交（2PC）

MySQL 里其实有两份日志：InnoDB 引擎层保崩溃恢复的 **Redo Log**，和 Server 层用来同步给从库的逻辑日志 **Binlog**。如果只写完一个就断电，就会出现“主库有单、从库没单”！所以 MySQL 用 **两阶段提交** 锁死同步：先写 Redo 并置状态为 **\`PREPARE\`** → 再强刷 **Binlog** → 最后把 Redo 改标为 **\`COMMIT\`**，崩溃恢复时看到 Binlog 完整就前滚、缺了就回滚，永远对齐！

> **下一步演进预告**：数据持久性和崩溃自愈的底层原理全部打通了！接下来我们把目光转向线上应用性能最后四座大山：第 25 节 **Keyset 游标彻底干掉深分页 \`OFFSET 10000\`**、第 26 节 **消灭货架 50 卡 N+1 查询风暴**、第 27 节 **自有服务器连接池核算**，直到第 28 节 **落地全课终极 14 表 CQRS 读宽表与零停机扩展**！`,
    pitfalls: [
      {
        wrong: '以为只要 `tx.Exec("INSERT INTO orders ...")` 没报错，订单就已经永久落盘，忘记 `tx.Commit()`。',
        right: '未 `Commit()` 的数据就算刷进脏页，重启崩溃恢复时也会被 InnoDB Undo 彻底回滚抹除！'
      },
      {
        wrong: '把 Redis 默认 `appendfsync everysec` 和 MySQL Redo Log 等同看待。',
        right: 'Redis 默认可能丢 1 秒数据；InnoDB 双 1 + Doublewrite 提供真正的 ACID Durability。'
      }
    ],
    comparison: [
      { name: 'InnoDB (Redo + Undo + Doublewrite)', strength: 'Redo 紧凑顺序写，双写缓冲防半页损坏', cost: '多维护 Doublewrite 顺序写区与 Binlog 2PC' },
      { name: 'PostgreSQL (WAL + Full Page Writes)', strength: '单套 WAL 统管崩溃恢复与流复制，无需 2PC', cost: 'Checkpoint 后首次改页需写整页进 WAL，有短暂写放大' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · InnoDB Recovery', note: '官方详解崩溃后 Redo 前滚、Undo 回滚与 Doublewrite 恢复全流程', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-recovery.html' },
      { title: 'MySQL 8.4 Manual · Doublewrite Buffer', note: '双写缓冲防止 16KB 半页写损坏的原理', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-doublewrite-buffer.html' }
    ],
    baseSchema: BASE_SCHEMA_AFTER_L21,
    runtimeOptions: { innodbFlushLogAtTrxCommit: 1, restartBeforeVerify: true },
    example: `\t// 事务 1：向商城 orders + payment_webhooks 写入并 COMMIT（随后遭遇真实 SIGKILL 断电必须 100% 恢复！）
\ttx1, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tif _, err := tx1.ExecContext(ctx, "INSERT INTO orders(order_no, user_id, status, total_cents) VALUES ('ORD-COMMITTED-1', 88, 1, 29900)"); err != nil { _ = tx1.Rollback(); return err }
\tif _, err := tx1.ExecContext(ctx, "INSERT INTO payment_webhooks(event_id, order_no, payload) VALUES ('evt-crash-1', 'ORD-COMMITTED-1', 'paid:29900')"); err != nil { _ = tx1.Rollback(); return err }
\tif err := tx1.Commit(); err != nil { return err }

\t// 事务 2：模拟崩溃前尚未 COMMIT 的废单，重启后必须被 Undo 彻底回滚消失
\ttx2, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\t_, _ = tx2.ExecContext(ctx, "INSERT INTO orders(order_no, user_id, status, total_cents) VALUES ('ORD-UNCOMMITTED-2', 88, 0, 9900)")
\t_ = tx2.Rollback()

\tfmt.Println("已提交 ORD-COMMITTED-1，未提交 ORD-UNCOMMITTED-2。沙箱即将向 mysqld 发送真实 SIGKILL 断电并重启验收！")
\treturn nil`,
    challenge: `\t// 故障复现：业务在显式事务里插入了两笔核心订单 ORD-COMMITTED-1 与 ORD-COMMITTED-2，
\t// 但开发漏掉了 tx1.Commit()！随后沙箱向 mysqld 发送真实 SIGKILL 模拟机房断电重启！
\t// 重启恢复后两笔已付款订单竟全部被 InnoDB Undo 抹除！请补上 tx1.Commit() 修复。
\ttx1, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tif _, err := tx1.ExecContext(ctx, "INSERT INTO orders(order_no, user_id, status, total_cents) VALUES ('ORD-COMMITTED-1', 88, 1, 29900), ('ORD-COMMITTED-2', 89, 1, 19900)"); err != nil { return err }
\tif _, err := tx1.ExecContext(ctx, "INSERT INTO payment_webhooks(event_id, order_no, payload) VALUES ('evt-crash-1', 'ORD-COMMITTED-1', 'paid')"); err != nil { return err }
\t// Bug: 漏掉了 tx1.Commit()！

\ttxBad, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\t_, _ = txBad.ExecContext(ctx, "INSERT INTO orders(order_no, user_id, status, total_cents) VALUES ('ORD-ABORTED-3', 90, 0, 500)")
\t_ = txBad.Rollback()

\tfmt.Println("写入结束，即将触发真实 mysqld SIGKILL 断电重启…")
\treturn nil`,
    solution: `\ttx1, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tdefer tx1.Rollback()
\tif _, err := tx1.ExecContext(ctx, "INSERT INTO orders(order_no, user_id, status, total_cents) VALUES ('ORD-COMMITTED-1', 88, 1, 29900), ('ORD-COMMITTED-2', 89, 1, 19900)"); err != nil { return err }
\tif _, err := tx1.ExecContext(ctx, "INSERT INTO payment_webhooks(event_id, order_no, payload) VALUES ('evt-crash-1', 'ORD-COMMITTED-1', 'paid')"); err != nil { return err }
\tif err := tx1.Commit(); err != nil { return err }

\ttxBad, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\t_, _ = txBad.ExecContext(ctx, "INSERT INTO orders(order_no, user_id, status, total_cents) VALUES ('ORD-ABORTED-3', 90, 0, 500)")
\t_ = txBad.Rollback()

\tfmt.Println("已严格提交核心订单并回滚废单，即将触发真实 mysqld SIGKILL 断电重启…")
\treturn nil`,
    verify: `var c1, cBad, wh int
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM orders WHERE order_no LIKE 'ORD-COMMITTED-%' AND status = 1").Scan(&c1)
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM orders WHERE order_no IN ('ORD-UNCOMMITTED-2', 'ORD-ABORTED-3')").Scan(&cBad)
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM payment_webhooks WHERE event_id = 'evt-crash-1'").Scan(&wh)
expect("SIGKILL 断电重启后，已提交订单与支付回调 100% 通过 Redo Log 恢复", c1 >= 1 && wh == 1, fmt.Sprintf("recovered_orders=%d webhooks=%d", c1, wh))
expect("未提交/回滚废单不会残留在恢复后的数据库中", cBad == 0, fmt.Sprintf("leaked_uncommitted=%d", cBad))`,
    task: '修复交易事务漏掉 `tx1.Commit()` 的缺陷，亲历沙箱对真实 `mysqld` 执行 `SIGKILL` 强制断电重启，验证已提交 `orders` 与 `payment_webhooks` 100% 恢复且未提交废单不残留。',
    hints: [
      '在 `tx1` 插入记录后调用 `if err := tx1.Commit(); err != nil { return err }`，并用 `defer tx1.Rollback()` 兜底。',
      '运行后可在输出区看到 `[执行器] 已向本次 MySQL (InnoDB) 发送 SIGKILL 模拟意外断电` 的真实恢复流程。'
    ],
    question: '为什么 InnoDB 已经有了 Redo Log，却仍然默认开启 Doublewrite Buffer（双写缓冲）？',
    options: [
      '为了加速 SELECT 查询缓存',
      '防止 16KB InnoDB 数据页在刷盘只写了 4KB/8KB 时断电产生“半页写损坏（Torn Page）”，因为损坏的底层页无法直接重放物理增量 Redo Log',
      '为了替代 Binlog 做主从同步',
      '为了给表增加二级索引副本'
    ],
    answer: 1,
    explanation: 'InnoDB 的 Redo Log 记录页内物理偏移增量，依赖完好的磁盘旧页才能重放；Doublewrite Buffer 保证任何半页损坏都能先用完好副本修复，再重放 Redo。',
    source: 'MySQL 8.4 Reference Manual - InnoDB Recovery & Doublewrite Buffer'
  }
];
