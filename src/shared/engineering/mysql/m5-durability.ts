import type { LessonSeed } from '../course';

export const mysqlModule5Durability: LessonSeed[] = [
  {
    id: 'db-batch-fsync',
    module: '06 · 生产抗压、CQRS 读宽表与服务器调优',
    tag: 'fsync · Group Commit',
    shortTitle: 'Day 80：大促批量铺货、fsync 与 Group Commit',
    title: '大促批量铺货慢 50 倍？fsync 刷盘鸿沟与 Group Commit',
    minutes: 20,
    kind: '真实实验',
    goal: '在真实的 `innodb_flush_log_at_trx_commit=1` 强持久模式下，亲手实测逐条 autocommit 与批量多值事务的数十倍性能差距，理解 Redo Log Buffer 与组提交（Group Commit）机制。',
    scenario: {
      title: '【小欢甄选 Day 80】大促前批量导入 5 万条商品上架日志花了 12 分钟，把线上磁盘 IOPS 打爆！',
      problem: '小欢甄选 铺货同步工具在 Go `for` 循环里每条记录直接调一次 `db.Exec("INSERT INTO ...")`。在生产默认的 `autocommit=1` + `innodb_flush_log_at_trx_commit=1` 下，5 万条记录触发了 5 万次网络 RTT 和 5 万次磁盘 `fsync`！',
      impact: '每次 `fsync` 都要等磁盘控制器真正落盘（0.5~5ms），单线程逐条写极限只有几百行/秒；而把每 100~500 行打包进单个显式事务并用多值 `INSERT VALUES (...),(...)`，吞吐瞬间暴涨 20~100 倍！'
    },
    commands: [
      { cmd: 'SHOW VARIABLES LIKE \'innodb_flush_log_at_trx_commit\'', desc: '查看 Redo Log 刷盘策略（1=每次提交 fsync，最安全）' },
      { cmd: 'INSERT INTO t(a,b) VALUES (1,2),(3,4),(5,6)', desc: '多值批量插入，大幅减少 SQL 解析、网络 RTT 与日志刷盘' },
      { cmd: 'BEGIN; ... 500 条写入 ...; COMMIT;', desc: '合并为单次事务提交，把 500 次 fsync 摊薄为 1 次' }
    ],
    body: `### 1. \`innodb_flush_log_at_trx_commit\` 三档生死权衡

| 取值 | 提交时 Redo Log 落盘路径 | 崩溃数据安全性 | 写入吞吐 |
| --- | --- | --- | --- |
| **1（生产金融默认）** | 立即写入 OS Page Cache 并调用 **\`fsync\` 强制落盘** | 进程崩溃/机器断电均 **0 丢失** | 单线程逐条最慢，依赖批量与 Group Commit |
| **2** | 写入 OS Page Cache，后台每秒 \`fsync\` 一次 | MySQL 进程崩溃不丢；**整机断电最多丢 ~1 秒** | 较高 |
| **0** | 留在 InnoDB 内存 Log Buffer，后台每秒刷盘 | MySQL 进程崩溃即可能丢 ~1 秒 | 最高（仅适合非关键日志） |

### 2. 高并发下的救星：Group Commit（组提交）

当 50 个并发连接几乎同时调用 \`COMMIT\` 时，InnoDB 不会傻傻串行做 50 次 \`fsync\`，而是把同一时间窗口内多个事务的 Redo Log **拼成一个批次，合并成 1 次磁盘 \`fsync\`** 一起唤醒返回！这就是为什么高并发下双 1 配置依然能扛住上万 TPS。

而对于单协程批量铺货导入，没有并发帮你拼组，**必须主动把每 100~500 行打包成一条多值 \`INSERT\` + 显式事务提交**（注意单批也不要超过几万行，避免触发 \`max_allowed_packet\` 或撑大 Undo/锁持有时间）。

### 3. 自有服务器存储底层调优（NVMe SSD 场景）

- **\`innodb_io_capacity\` / \`innodb_io_capacity_max\`**：MySQL 默认按古老机械盘设成了 \`200 / 2000\`！如果你的自有服务器挂载了云 SSD 或 NVMe 盘，务必按实测随机 IOPS 调高到 \`2000~4000 / 8000+\`，否则后台刷脏页跟不上大促写入，会突然触发剧烈刷脏抖动；
- **双 1 强持久底线**：核心交易库坚持 \`innodb_flush_log_at_trx_commit = 1\` + \`sync_binlog = 1\`，靠 Group Commit + 批量写入换性能，绝不拿掉电丢单做赌注！`,
    pitfalls: [
      {
        wrong: '为了导入快，随手在生产核心资金库把 `innodb_flush_log_at_trx_commit` 改成 `0` 或 `2`。',
        right: '宁可优化应用层做分批事务 + 多值 `INSERT`，也不要牺牲核心账务库的强持久性（双 1 配置：`innodb_flush_log_at_trx_commit=1` + `sync_binlog=1`）。'
      },
      {
        wrong: '一个事务里一口气插 100 万行不切批。',
        right: '超大单事务会产生巨量 Undo 日志、主从复制严重延迟、且一旦中途失败回滚耗时极长！最佳实践是 **每 200~1000 行一个事务分批提交**。'
      }
    ],
    comparison: [
      { name: '逐条 autocommit INSERT', strength: '写法最简单，单条失败不影响其他行', cost: 'N 次 RTT + N 次 fsync，批量导入慢 20~100 倍' },
      { name: '分批事务 + 多值 INSERT（200~500 行/批）', strength: 'RTT 与 fsync 次数缩小百倍，且不牺牲强持久性', cost: '需要按批切片并注意单条 SQL 占位符上限（65535）' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · innodb_flush_log_at_trx_commit', note: '官方 0/1/2 三档刷盘行为与 Group Commit 说明', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-parameters.html#sysvar_innodb_flush_log_at_trx_commit' },
      { title: 'MySQL 8.4 Manual · Bulk Data Loading for InnoDB Tables', note: '官方 InnoDB 批量写入性能指南', url: 'https://dev.mysql.com/doc/refman/8.4/en/optimizing-innodb-bulk-data-loading.html' }
    ],
    imports: ['strings', 'time'],
    runtimeOptions: { innodbFlushLogAtTrxCommit: 1 },
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE logs_single (id INT AUTO_INCREMENT PRIMARY KEY, msg VARCHAR(64) NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE logs_batch (id INT AUTO_INCREMENT PRIMARY KEY, msg VARCHAR(64) NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE fsync_bench (id INT PRIMARY KEY, single_us BIGINT NOT NULL, batch_us BIGINT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\tconst total = 300
\tt0 := time.Now()
\tfor i := 0; i < total; i++ {
\t\tif _, err := db.ExecContext(ctx, "INSERT INTO logs_single(msg) VALUES (?)", fmt.Sprintf("evt-%d", i)); err != nil { return err }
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
\t\tph := strings.TrimSuffix(strings.Repeat("(?),", n), ",")
\t\targs := make([]any, 0, n)
\t\tfor i := start; i < end; i++ { args = append(args, fmt.Sprintf("evt-%d", i)) }
\t\tif _, err := tx.ExecContext(ctx, "INSERT INTO logs_batch(msg) VALUES "+ph, args...); err != nil { _ = tx.Rollback(); return err }
\t}
\tif err := tx.Commit(); err != nil { return err }
\tbatchUs := time.Since(t1).Microseconds()

\t_, err = db.ExecContext(ctx, "INSERT INTO fsync_bench VALUES (1, ?, ?)", singleUs, batchUs)
\tfmt.Printf("插入 %d 行（flush_log=1）-> 逐条提交: %.1fms | 批量多值事务: %.1fms (提速 %.1fx)\\n",
\t\ttotal, float64(singleUs)/1000, float64(batchUs)/1000, float64(singleUs)/float64(max(batchUs, 1)))
\treturn err`,
    challenge: `\t// 故障复现：logs_batch 目前依然采用逐条 autocommit 插入，在 innodb_flush_log_at_trx_commit=1 下触发 300 次 fsync！
\t// 请将 logs_batch 的写入优化为「显式事务 + 每批 100 行多值 INSERT」，使速度比逐条提交提升 3 倍以上。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE logs_single (id INT AUTO_INCREMENT PRIMARY KEY, msg VARCHAR(64) NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE logs_batch (id INT AUTO_INCREMENT PRIMARY KEY, msg VARCHAR(64) NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE fsync_bench (id INT PRIMARY KEY, single_us BIGINT NOT NULL, batch_us BIGINT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\tconst total = 300
\tt0 := time.Now()
\tfor i := 0; i < total; i++ {
\t\tif _, err := db.ExecContext(ctx, "INSERT INTO logs_single(msg) VALUES (?)", fmt.Sprintf("evt-%d", i)); err != nil { return err }
\t}
\tsingleUs := time.Since(t0).Microseconds()

\t// Bug: 同样是逐条自动提交，完全没用到批量与事务合并！
\tt1 := time.Now()
\tfor i := 0; i < total; i++ {
\t\tif _, err := db.ExecContext(ctx, "INSERT INTO logs_batch(msg) VALUES (?)", fmt.Sprintf("evt-%d", i)); err != nil { return err }
\t}
\tbatchUs := time.Since(t1).Microseconds()

\t_, err = db.ExecContext(ctx, "INSERT INTO fsync_bench VALUES (1, ?, ?)", singleUs, batchUs)
\tfmt.Printf("%s -> single=%.1fms | batch=%.1fms\\n", strings.TrimSpace("当前对比"), float64(singleUs)/1000, float64(batchUs)/1000)
\treturn err`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE logs_single (id INT AUTO_INCREMENT PRIMARY KEY, msg VARCHAR(64) NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE logs_batch (id INT AUTO_INCREMENT PRIMARY KEY, msg VARCHAR(64) NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE fsync_bench (id INT PRIMARY KEY, single_us BIGINT NOT NULL, batch_us BIGINT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\tconst total = 300
\tt0 := time.Now()
\tfor i := 0; i < total; i++ {
\t\tif _, err := db.ExecContext(ctx, "INSERT INTO logs_single(msg) VALUES (?)", fmt.Sprintf("evt-%d", i)); err != nil { return err }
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
\t\tph := strings.TrimSuffix(strings.Repeat("(?),", n), ",")
\t\targs := make([]any, 0, n)
\t\tfor i := start; i < end; i++ { args = append(args, fmt.Sprintf("evt-%d", i)) }
\t\tif _, err := tx.ExecContext(ctx, "INSERT INTO logs_batch(msg) VALUES "+ph, args...); err != nil { _ = tx.Rollback(); return err }
\t}
\tif err := tx.Commit(); err != nil { return err }
\tbatchUs := time.Since(t1).Microseconds()

\t_, err = db.ExecContext(ctx, "INSERT INTO fsync_bench VALUES (1, ?, ?)", singleUs, batchUs)
\tfmt.Printf("优化后对比 -> single=%.1fms | batch=%.1fms (提速 %.1fx)\\n",
\t\tfloat64(singleUs)/1000, float64(batchUs)/1000, float64(singleUs)/float64(max(batchUs, 1)))
\treturn err`,
    verify: `var cnt int
var singleUs, batchUs int64
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM logs_batch").Scan(&cnt)
_ = db.QueryRowContext(ctx, "SELECT single_us, batch_us FROM fsync_bench WHERE id = 1").Scan(&singleUs, &batchUs)
expect("logs_batch 完整写入 300 行", cnt == 300, fmt.Sprintf("rows=%d", cnt))
expect("批量事务速度比逐条提交快至少 3 倍", batchUs > 0 && float64(singleUs) >= float64(batchUs)*3.0, fmt.Sprintf("single=%.1fms batch=%.1fms speedup=%.1fx", float64(singleUs)/1000, float64(batchUs)/1000, float64(singleUs)/float64(max(batchUs, 1))))`,
    task: '将 `logs_batch` 的 300 行写入改造成「显式事务 + 每批 100 行多值 INSERT」，确保 300 行完整写入且实测耗时比逐条提交快至少 3 倍。',
    hints: [
      '用 `tx, err := db.BeginTx(ctx, nil)` 开启事务，循环按 100 行拼 `INSERT INTO logs_batch(msg) VALUES (?),(?),...` 最后统一 `tx.Commit()`。',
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
    shortTitle: 'Day 82：WAL 与真实 SIGKILL 断电崩溃恢复',
    title: '机房突然掉电不丢单：WAL、Doublewrite 与真实 SIGKILL 演练',
    minutes: 22,
    kind: '真实实验',
    goal: '用「掌柜先记流水小账本、打烊再抄总账」秒懂 WAL（Redo Log）、Undo Log 与 Doublewrite Buffer，并亲历沙箱对 mysqld 发送真实 SIGKILL 后的自动崩溃恢复验收！',
    scenario: {
      title: '【小欢甄选 Day 82】双 11 机房突然掉电！已向买家返回“支付成功”的订单，重启后还在吗？',
      problem: '内存 Buffer Pool 里的脏页还没来得及刷回 `.ibd` 数据文件，服务器就突然断电（等价于对 `mysqld` 发 `SIGKILL`）；同时还有一笔写了一半没 `COMMIT` 的废单悬在半空。重启后 InnoDB 凭什么精准保住前者、抹掉后者？',
      impact: '一切靠 **WAL（预写日志）**：就像饭馆掌柜收钱时，先在手边极小的**流水账本（Redo Log，顺序写）**里记一笔落袋，等不忙时再慢慢抄到厚重的分类总账（`.ibd` 随机页）！断电重启只需照着流水账本重放（前滚）已提交订单，再按 Undo 回滚未提交废单！'
    },
    commands: [
      { cmd: 'SHOW VARIABLES LIKE \'innodb_doublewrite\'', desc: '查看双写缓冲状态（防 16KB 页写一半断电产生 Torn Page）' },
      { cmd: 'SHOW VARIABLES LIKE \'innodb_redo_log_capacity\'', desc: 'MySQL 8.0.30+ 统一控制 Redo Log 总容量' },
      { cmd: 'SHOW ENGINE INNODB STATUS', desc: '观察 LOG 段的 LSN（Log sequence number）与 Last checkpoint at' }
    ],
    body: `### 1. 为什么不直接把数据页刷盘，而非要先写 Redo Log？

- **数据页刷盘是随机 I/O**：一次事务可能改了 5 个分散在磁盘不同位置的 16KB 页（总计 80KB 随机写）；
- **Redo Log 是极简顺序追加写**：只记录「某表空间某页偏移 X 改成 Y」的几十字节物理日志，直接顺序 append 到磁盘，速度快一个数量级！
- **Checkpoint**：后台线程异步把 Buffer Pool 脏页刷回 \`.ibd\`，并推进 Checkpoint LSN——Checkpoint 之前的 Redo 就可以循环覆写了。

### 2. 什么是“半页写（Torn Page）”？为什么需要 Doublewrite Buffer？

InnoDB 一页是 **16KB**，但操作系统文件系统块是 **4KB**。如果刷脏页写到第 8KB 时突然断电，磁盘上就会留下一个**前后半段不匹配的损坏页**——此时 Redo Log（基于完好旧页的增量修改）也救不了！
- **InnoDB 的解法：Doublewrite Buffer（双写缓冲）**：刷脏页前先顺序拷贝一份到独立双写区并 \`fsync\`，再刷回 \`.ibd\`。崩溃重启若发现某数据页校验和损坏，先从 Doublewrite 拷贝完整旧页，再重放 Redo！
- **PostgreSQL 的解法：Full Page Writes（FPW）**：Checkpoint 后某页首次被修改时，把**整张 8KB 完整页镜像**直接写进 WAL，同样免疫半页写。

### 3. 主从一致的幕后功臣：Redo Log + Binlog 两阶段提交（2PC）

MySQL 有两份日志：InnoDB 层的 **Redo Log**（物理日志，保崩溃恢复）和 Server 层的 **Binlog**（逻辑日志，做主从复制与按时间点恢复 PITR）。为了防止主库崩溃后“主库有数据但从库没收到（或反之）”，InnoDB 在提交时采用内部 **2PC**：
1. Redo Log 写入并落盘，标记为 **\`PREPARE\`**；
2. Binlog 写入并 \`fsync\` 落盘；
3. Redo Log 标记为 **\`COMMIT\`**！`,
    pitfalls: [
      {
        wrong: '以为只要执行了 `tx.Exec("INSERT ...")` 没报错，数据就已经持久化，忘记调用 `tx.Commit()`。',
        right: '未 `Commit()` 的修改即便已经刷入脏页，崩溃重启时 InnoDB 也会通过 Undo Log 将其彻底回滚抹除！'
      },
      {
        wrong: '认为 Redis AOF 和 MySQL Redo Log 是一样的。',
        right: 'Redis 默认 `appendfsync everysec` 仍可能丢 1 秒数据；MySQL InnoDB 双 1 配置下每次 `COMMIT` 强制 `fsync` + Doublewrite，提供真正的 ACID Durability。'
      }
    ],
    comparison: [
      { name: 'InnoDB (Redo + Undo + Doublewrite)', strength: 'Redo 体积紧凑，双写缓冲仅在刷脏页时触发，崩溃恢复快', cost: '多维护一套 Doublewrite 顺序写区与 Binlog 2PC' },
      { name: 'PostgreSQL (WAL + Full Page Writes)', strength: '单套 WAL 统管崩溃恢复与流复制，无需 2PC', cost: 'Checkpoint 后首次改页需把整页写入 WAL，存在短暂 WAL 写放大' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · InnoDB Recovery', note: '官方详解崩溃后 Redo 前滚、Undo 回滚与 Doublewrite 恢复全流程', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-recovery.html' },
      { title: 'MySQL 8.4 Manual · Doublewrite Buffer', note: '双写缓冲防止 16KB 半页写损坏的原理', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-doublewrite-buffer.html' }
    ],
    runtimeOptions: { innodbFlushLogAtTrxCommit: 1, restartBeforeVerify: true },
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE payments (
\t\t\torder_no VARCHAR(32) PRIMARY KEY,
\t\t\tamount INT NOT NULL,
\t\t\tstate VARCHAR(16) NOT NULL
\t\t) ENGINE=InnoDB
\t\`)
\tif err != nil { return err }

\t// 事务 1：已提交订单（即使 run 结束后立刻遭遇 SIGKILL 断电，也必须 100% 恢复！）
\ttx1, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tif _, err := tx1.ExecContext(ctx, "INSERT INTO payments VALUES ('ORD-COMMITTED-1', 8800, 'paid')"); err != nil { _ = tx1.Rollback(); return err }
\tif err := tx1.Commit(); err != nil { return err }

\t// 事务 2：未提交订单（模拟崩溃前尚未 COMMIT 的半途事务，重启后必须被 Undo 回滚消失）
\ttx2, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\t_, _ = tx2.ExecContext(ctx, "INSERT INTO payments VALUES ('ORD-UNCOMMITTED-2', 9900, 'pending')")
\t_ = tx2.Rollback()

\tfmt.Println("已提交 ORD-COMMITTED-1，未提交 ORD-UNCOMMITTED-2。沙箱即将对 mysqld 发送真实 SIGKILL 断电并重启验收！")
\treturn nil`,
    challenge: `\t// 故障复现：业务在显式事务里插入了两笔核心支付单 ORD-COMMITTED-1 和 ORD-COMMITTED-2，
\t// 但开发粗心忘记调用 tx1.Commit()，随后沙箱对 mysqld 发送真实 SIGKILL 断电重启！
\t// 断电恢复后两笔订单全部被 InnoDB Undo 回滚消失！请修复使其正确提交（并确保回滚的废单 ORD-ABORTED-3 不残留）。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE payments (
\t\t\torder_no VARCHAR(32) PRIMARY KEY,
\t\t\tamount INT NOT NULL,
\t\t\tstate VARCHAR(16) NOT NULL
\t\t) ENGINE=InnoDB
\t\`)
\tif err != nil { return err }

\ttx1, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tif _, err := tx1.ExecContext(ctx, "INSERT INTO payments VALUES ('ORD-COMMITTED-1', 8800, 'paid')"); err != nil { return err }
\tif _, err := tx1.ExecContext(ctx, "INSERT INTO payments VALUES ('ORD-COMMITTED-2', 1200, 'paid')"); err != nil { return err }
\t// Bug: 漏掉了 tx1.Commit()！

\ttxBad, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\t_, _ = txBad.ExecContext(ctx, "INSERT INTO payments VALUES ('ORD-ABORTED-3', 500, 'draft')")
\t_ = txBad.Rollback()

\tfmt.Println("写入结束，即将触发真实 mysqld SIGKILL 断电重启…")
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE payments (
\t\t\torder_no VARCHAR(32) PRIMARY KEY,
\t\t\tamount INT NOT NULL,
\t\t\tstate VARCHAR(16) NOT NULL
\t\t) ENGINE=InnoDB
\t\`)
\tif err != nil { return err }

\ttx1, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tdefer tx1.Rollback()
\tif _, err := tx1.ExecContext(ctx, "INSERT INTO payments VALUES ('ORD-COMMITTED-1', 8800, 'paid')"); err != nil { return err }
\tif _, err := tx1.ExecContext(ctx, "INSERT INTO payments VALUES ('ORD-COMMITTED-2', 1200, 'paid')"); err != nil { return err }
\tif err := tx1.Commit(); err != nil { return err }

\ttxBad, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\t_, _ = txBad.ExecContext(ctx, "INSERT INTO payments VALUES ('ORD-ABORTED-3', 500, 'draft')")
\t_ = txBad.Rollback()

\tfmt.Println("已严格提交核心支付单并回滚废单，即将触发真实 mysqld SIGKILL 断电重启…")
\treturn nil`,
    verify: `var c1, cBad int
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM payments WHERE order_no LIKE 'ORD-COMMITTED-%' AND state = 'paid'").Scan(&c1)
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM payments WHERE order_no IN ('ORD-UNCOMMITTED-2', 'ORD-ABORTED-3')").Scan(&cBad)
expect("SIGKILL 断电重启后，已提交订单 100% 通过 Redo Log 恢复", c1 >= 1, fmt.Sprintf("recovered_committed=%d", c1))
expect("未提交/回滚的订单不会残留在恢复后的数据库中", cBad == 0, fmt.Sprintf("leaked_uncommitted=%d", cBad))`,
    task: '修复支付事务漏掉 `tx1.Commit()` 的缺陷，亲历沙箱对真实 `mysqld` 进程执行 `SIGKILL` 强制断电并重新启动 InnoDB 崩溃恢复，验证已提交订单 100% 完好恢复且未提交废单不残留。',
    hints: [
      '在 `tx1` 插入两笔订单后调用 `if err := tx1.Commit(); err != nil { return err }`，并加上 `defer tx1.Rollback()` 兜底。',
      '观察下方运行日志里的 `[执行器] 已向本次 MySQL (InnoDB) 发送 SIGKILL 模拟意外断电` 真实重启过程。'
    ],
    question: '为什么 InnoDB 已经有了 Redo Log，却仍然默认开启 Doublewrite Buffer（双写缓冲）？',
    options: [
      '为了加速 SELECT 查询缓存',
      '防止 16KB InnoDB 数据页在刷盘只写了 4KB/8KB 时断电产生“半页写损坏（Torn Page）”，因为损坏的底层页无法直接重放物理增量 Redo Log',
      '为了替代 Binlog 做主从同步',
      '为了给表增加二级索引副本'
    ],
    answer: 1,
    explanation: 'InnoDB 的 Redo Log 记录的是页内物理偏移修改，依赖完好的磁盘旧页才能重放；Doublewrite Buffer 保证任何半页写损坏都能先恢复完好页副本，再重放 Redo，彻底闭环崩溃安全。',
    source: 'MySQL 8.4 Reference Manual - InnoDB Recovery & Doublewrite Buffer'
  },
  {
    id: 'db-idempotent-upsert',
    module: '04 · 价格、订单快照与交易并发（MVCC）',
    tag: '唯一约束 · 幂等 Upsert',
    shortTitle: 'Day 47：支付回调防重与并发幂等 Upsert',
    title: '支付回调连发 4 次不重单：唯一约束兜底与原子 Upsert',
    minutes: 20,
    kind: '真实实验',
    goal: '根治 小欢甄选 支付/下单中“先 SELECT 判重再 INSERT”的并发重复入库漏洞，掌握 MySQL 8+ `ON DUPLICATE KEY UPDATE`（`AS new_row` 别名）与自增 ID 空洞真相。',
    scenario: {
      title: '【小欢甄选 Day 47】支付网关 1 秒内连发 4 次相同回调，账单表竟然记了 3 笔重复入账！',
      problem: '弱网重试与第三方支付回调（Webhook）天生是“至少投递一次（At-Least-Once）”。开发先写 `SELECT COUNT(*) FROM webhook_events WHERE event_id = ?`，看到 0 再 `INSERT`。高并发下 4 个请求同时看到 0，全部插库成功！',
      impact: '应用层的「查-插分离」在并发下永远存在竞争窗口；**只有数据库物理唯一索引（`UNIQUE KEY`）配合原子 Upsert，才是分布式幂等的最后一道铁闸！**'
    },
    commands: [
      { cmd: 'UNIQUE KEY uk_event_id (event_id)', desc: '用数据库物理唯一约束作为幂等最后底线' },
      { cmd: 'INSERT INTO t(k, cnt) VALUES (?, 1) AS new ON DUPLICATE KEY UPDATE cnt = t.cnt + new.cnt', desc: 'MySQL 8+ 推荐的 Upsert 别名写法（替代已废弃的 VALUES()）' },
      { cmd: 'INSERT IGNORE INTO t ...', desc: '冲突时静默跳过（RowsAffected=0），注意也会忽略截断等其他错误' }
    ],
    body: `### 1. 为什么 MySQL 8 废弃了 \`ON DUPLICATE KEY UPDATE col = VALUES(col)\`？

MySQL 8.0.20 起明确废弃了 \`VALUES(col)\` 函数语法（在更新版本中会报警告或移除），官方推荐标准写法为**行别名（Row Alias）**：
\`\`\`sql
INSERT INTO webhook_events (event_id, payload, seen_count)
VALUES (?, ?, 1) AS new_row
ON DUPLICATE KEY UPDATE
  payload = new_row.payload,
  seen_count = webhook_events.seen_count + 1;
\`\`\`
*(对比 PostgreSQL：语法是 \`INSERT INTO ... ON CONFLICT (event_id) DO UPDATE SET seen_count = webhook_events.seen_count + 1\`，且 PG 必须显式指定冲突目标列，比 MySQL 只靠任意唯一键隐式触发更明确安全！)*

### 2. \`ON DUPLICATE KEY UPDATE\` 返回的 \`RowsAffected()\` 有什么玄机？

在 MySQL 客户端协议中：
- 新插入 1 行 → \`RowsAffected() == 1\`；
- 命中唯一冲突且列值发生实际变化 → \`RowsAffected() == 2\`；
- 命中唯一冲突但新旧值完全相同未变动 → \`RowsAffected() == 0\`！

### 3. 为什么自增主键 \`id\` 会出现跳号（1, 2, 5, 8...）？

InnoDB 默认 \`innodb_autoinc_lock_mode = 2\`（交错模式，高并发最优）：自增发号器在语句执行前先分配 ID，**如果该 \`INSERT\` 因唯一冲突更新、回滚或批量预申请未用完，已发出的自增号绝不会回退**！因此业务上**永远不要假设自增 \`id\` 是连续无空洞的**。`,
    pitfalls: [
      {
        wrong: '盲目使用 `REPLACE INTO` 实现 Upsert。',
        right: '`REPLACE INTO` 底层是 **先 `DELETE` 整行再重新 `INSERT`**！不仅会改变自增主键 `id`、清空未传字段为默认值，还会触发级联删除或破坏外键！生产几乎应禁用 `REPLACE INTO`。'
      },
      {
        wrong: '用 `INSERT IGNORE` 以为只会忽略主键/唯一键冲突。',
        right: '`INSERT IGNORE` 会把 NOT NULL 违例、类型截断、非法日期等错误全部降级成 Warning 静默吞掉！优先用 `ON DUPLICATE KEY UPDATE` 或显式捕获 Error 1062（Duplicate entry）。'
      }
    ],
    comparison: [
      { name: '先 SELECT 再 INSERT', strength: '直觉简单', cost: '并发下必然产生重复记录或未处理 1062 报错' },
      { name: 'UNIQUE + ON DUPLICATE KEY UPDATE', strength: '单条原子执行、零重复、精准累加重试次数且不改原主键', cost: '冲突仍会消耗自增号产生 ID 空洞；多唯一键时需注意匹配哪一个键' },
      { name: 'REPLACE INTO', strength: '语法短', cost: '删除重建整行，会变主键、丢未传列，生产高危慎用' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · INSERT ... ON DUPLICATE KEY UPDATE', note: '官方行别名 AS new 语法与 RowsAffected 1/2/0 语义', url: 'https://dev.mysql.com/doc/refman/8.4/en/insert-on-duplicate.html' }
    ],
    imports: ['sync'],
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE webhook_events (
\t\t\tid BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
\t\t\tevent_id VARCHAR(64) NOT NULL,
\t\t\tpayload VARCHAR(128) NOT NULL,
\t\t\tseen_count INT NOT NULL DEFAULT 1,
\t\t\tUNIQUE KEY uk_event_id (event_id)
\t\t) ENGINE=InnoDB
\t\`)
\tif err != nil { return err }

\tvar wg sync.WaitGroup
\t// 模拟 4 个独立事件，每个事件被支付渠道并发重推 4 次（共 16 次并发请求）
\tfor i := 0; i < 16; i++ {
\t\twg.Add(1)
\t\tgo func(idx int) {
\t\t\tdefer wg.Done()
\t\t\tevtID := fmt.Sprintf("evt-pay-%d", idx%4+1)
\t\t\t_, err := db.ExecContext(ctx, \`
\t\t\t\tINSERT INTO webhook_events (event_id, payload, seen_count)
\t\t\t\tVALUES (?, ?, 1) AS new_row
\t\t\t\tON DUPLICATE KEY UPDATE
\t\t\t\t\tpayload = new_row.payload,
\t\t\t\t\tseen_count = webhook_events.seen_count + 1
\t\t\t\`, evtID, "paid:100")
\t\t\tif err != nil { fmt.Println("upsert err:", err) }
\t\t}(i)
\t}
\twg.Wait()
\tfmt.Println("16 次并发重复回调已通过 UNIQUE + Upsert 严格收口为 4 条幂等记录。")
\treturn nil`,
    challenge: `\t// 故障复现：webhook_events 没建唯一约束，16 个并发回调走「先 SELECT 判重再 INSERT」，
\t// 导致相同 event_id 被重复插入多条！请加 UNIQUE KEY uk_event_id 并改为原子 ON DUPLICATE KEY UPDATE。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE webhook_events (
\t\t\tid BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
\t\t\tevent_id VARCHAR(64) NOT NULL,
\t\t\tpayload VARCHAR(128) NOT NULL,
\t\t\tseen_count INT NOT NULL DEFAULT 1
\t\t) ENGINE=InnoDB
\t\`)
\tif err != nil { return err }

\tvar wg sync.WaitGroup
\tfor i := 0; i < 16; i++ {
\t\twg.Add(1)
\t\tgo func(idx int) {
\t\t\tdefer wg.Done()
\t\t\tevtID := fmt.Sprintf("evt-pay-%d", idx%4+1)
\t\t\t// Bug: 查与插分离，并发窗口内全部读到 0 并重复插入！
\t\t\tvar cnt int
\t\t\t_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM webhook_events WHERE event_id = ?", evtID).Scan(&cnt)
\t\t\tif cnt == 0 {
\t\t\t\t_, _ = db.ExecContext(ctx, "INSERT INTO webhook_events(event_id, payload, seen_count) VALUES (?, 'paid:100', 1)", evtID)
\t\t\t} else {
\t\t\t\t_, _ = db.ExecContext(ctx, "UPDATE webhook_events SET seen_count = seen_count + 1 WHERE event_id = ?", evtID)
\t\t\t}
\t\t}(i)
\t}
\twg.Wait()
\tfmt.Println("当前并发回调处理完成，请查看下方重复行数验收。")
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE webhook_events (
\t\t\tid BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
\t\t\tevent_id VARCHAR(64) NOT NULL,
\t\t\tpayload VARCHAR(128) NOT NULL,
\t\t\tseen_count INT NOT NULL DEFAULT 1,
\t\t\tUNIQUE KEY uk_event_id (event_id)
\t\t) ENGINE=InnoDB
\t\`)
\tif err != nil { return err }

\tvar wg sync.WaitGroup
\tfor i := 0; i < 16; i++ {
\t\twg.Add(1)
\t\tgo func(idx int) {
\t\t\tdefer wg.Done()
\t\t\tevtID := fmt.Sprintf("evt-pay-%d", idx%4+1)
\t\t\t_, err := db.ExecContext(ctx, \`
\t\t\t\tINSERT INTO webhook_events (event_id, payload, seen_count)
\t\t\t\tVALUES (?, 'paid:100', 1) AS new_row
\t\t\t\tON DUPLICATE KEY UPDATE
\t\t\t\t\tpayload = new_row.payload,
\t\t\t\t\tseen_count = webhook_events.seen_count + 1
\t\t\t\`, evtID)
\t\t\tif err != nil { fmt.Println("upsert err:", err) }
\t\t}(i)
\t}
\twg.Wait()
\tfmt.Println("修复完成：UNIQUE + 原子 Upsert 保证严格幂等。")
\treturn nil`,
    verify: `var totalRows, sumSeen, hasUk int
_ = db.QueryRowContext(ctx, "SELECT COUNT(*), COALESCE(SUM(seen_count), 0) FROM webhook_events").Scan(&totalRows, &sumSeen)
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA='lab' AND TABLE_NAME='webhook_events' AND COLUMN_NAME='event_id' AND NON_UNIQUE=0").Scan(&hasUk)
expect("已为 event_id 建立唯一索引", hasUk >= 1, fmt.Sprintf("unique_idx=%d", hasUk))
expect("16 次并发重复回调严格收口为 4 条唯一事件", totalRows == 4, fmt.Sprintf("rows=%d", totalRows))
expect("累计回调接收次数严格等于 16（无丢失更新）", sumSeen == 16, fmt.Sprintf("sum_seen=%d", sumSeen))`,
    task: '为 `webhook_events.event_id` 建立唯一索引 `UNIQUE KEY uk_event_id (event_id)`，并用 `INSERT ... AS new_row ON DUPLICATE KEY UPDATE seen_count = webhook_events.seen_count + 1` 替代「先查后插」，确保 16 次并发重复回调严格生成 4 行且 `SUM(seen_count) == 16`。',
    hints: [
      '建表时增加 `UNIQUE KEY uk_event_id (event_id)`。',
      '删除原来的 `SELECT COUNT(*)` 分支，直接执行单条 `INSERT ... AS new_row ON DUPLICATE KEY UPDATE ...`。'
    ],
    question: '为什么生产业务通常禁止用 `REPLACE INTO` 替代 `INSERT ... ON DUPLICATE KEY UPDATE`？',
    options: [
      '`REPLACE INTO` 不支持 InnoDB 引擎',
      '`REPLACE INTO` 冲突时底层执行的是先删除整行再重新插入，会导致自增主键变化、未指定列丢失归默认、甚至触发级联删除',
      '`REPLACE INTO` 只能更新 1 列',
      '`REPLACE INTO` 每次都会锁整张表'
    ],
    answer: 1,
    explanation: '`REPLACE INTO` 并不是原地更新，而是“删旧插新”，极易引发主键漂移、字段意外被默认值覆盖以及二级索引额外维护开销。',
    source: 'MySQL 8.4 Reference Manual - INSERT ON DUPLICATE KEY UPDATE'
  }
];
