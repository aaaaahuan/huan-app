import type { LessonSeed } from '../course';
import {
  BASE_SCHEMA_AFTER_L13,
  BASE_SCHEMA_AFTER_L14,
  BASE_SCHEMA_AFTER_L15,
  BASE_SCHEMA_AFTER_L16
} from './mall-schema';

export const mysqlModule3MvccTx: LessonSeed[] = [
  {
    id: 'db-uuid-page-split',
    module: '04 · 交易订单域建模、快照与 MVCC 并发',
    tag: '订单建模 · 页分裂',
    shortTitle: 'Day 45：设计订单主表与消除 UUIDv4 页分裂',
    title: '开启交易域建表：设计 orders 主表，彻底避开随机 UUIDv4 页分裂陷阱',
    minutes: 22,
    kind: '真实实验',
    goal: '承接阶段 03 完备的商品与货架读体系，正式开启「小欢甄选」交易域建表！对比随机 UUIDv4 主键与自增 `BIGINT` 主键 + `ascii order_no` 唯一键在 `orders` 表上的物理页占用，理解 B+Tree 页分裂写放大与 `O_DIRECT` 双重缓存原理。',
    scenario: {
      title: '【小欢甄选 Day 45】刚要新建 `orders` 订单主表，团队想拿随机 UUIDv4 当主键，压测磁盘直接暴涨！',
      problem: '为了不对外暴露订单自增序号，开发在设计 `orders` 表时直接把随机 UUIDv4（`CHAR(36)`）设成了 `PRIMARY KEY`，并建了 `idx_user`、`idx_status`、`idx_total` 三个二级索引。才灌入 4,000 笔订单，聚簇数据页和全部二级索引体积全面暴涨，写入毛刺飙升！',
      impact: '结合阶段 02 学的“新华字典”原理：自增主键永远是在最后一页顺序追加；而随机 UUID 每次都强行往写满的中间页插行引发**页分裂**，同时所有二级索引的叶子都要多背 144 字节（`utf8mb4 CHAR(36)`）的主键负担！'
    },
    deliverable: {
      inherited: '阶段 01~03 建成的 8 张商品与货架表（`spus`、`skus` 已带全套检索优化索引）',
      items: [
        { action: 'add', target: 'orders 表 (V1)', detail: 'BIGINT UNSIGNED AUTO_INCREMENT 主键 + ascii order_no 唯一业务单号 + 用户/状态/金额索引' },
        { action: 'evolve', target: '对比并淘汰 UUIDv4 主键', detail: '用真实 4000 笔订单对比 orders_uuid_legacy 与 orders 的物理体积' },
        { action: 'service', target: 'createDraftOrderNo', detail: 'Go 服务：内部主键联表、外部接口统一暴露 ascii order_no' }
      ],
      serviceOutput: 'OrderRepo.CreateOrderHeader：顺序写零页分裂，兼顾外部单号隐私与高密度二级索引',
      verificationGoal: 'orders 表使用整数自增主键 + ascii order_no 唯一索引，总占用比 UUIDv4 方案节省 ≥ 25%',
      mallTables: ['spus', 'skus', 'categories', 'category_mappings', 'shelves', 'shelf_items', 'spu_drafts', 'spu_details', 'orders']
    },
    commands: [
      { cmd: 'id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, order_no CHAR(36) CHARACTER SET ascii NOT NULL', desc: '内部聚簇自增主键 + 对外 ASCII 唯一订单号（兼顾安全与极简 B+Tree）' },
      { cmd: 'SELECT TABLE_NAME, DATA_LENGTH, INDEX_LENGTH FROM information_schema.TABLES', desc: '量化对比 orders_uuid_legacy 与 orders 的聚簇和二级索引占用' },
      { cmd: 'UUID_TO_BIN(UUID(), 1)', desc: 'MySQL 8 内置将时间序 UUID 重排为有序 16 字节 BINARY(16)' }
    ],
    body: `### 承接阶段 03：商品货架已就绪，今天迈出交易域第一步——建 \`orders\` 主表！

前三个阶段我们打磨好了商品、类目、货架与读优化体系。现在买家要真正下单了！建 \`orders\` 订单表时，几乎每个工程团队都会碰到的第一个灵魂拷问就是：**“不想让人从 \`id=1001, 1002\` 猜出每天单量，能不能直接用随机 \`UUID\` 当表的主键 \`PRIMARY KEY\`？”**

用 **16KB 数据页物理画面** 跑一遍对比，答案立刻一目了然！

---

### 1. 步步看懂「顺序递增主键」 vs 「随机 UUIDv4 主键」在磁盘里发生了什么

还记得第 7 节的“新华字典”吗？InnoDB 的表本身就是按 \`PRIMARY KEY\` 从小到大排好序的一棵 B+Tree（每页 16KB）：

#### ✅ 顺序主键（\`BIGINT AUTO_INCREMENT\`：\`1, 2, 3, ..., 4000\`）
\`\`\`text
[第 1 页: 1~400 满] ──▶ [第 2 页: 401~800 满] ──▶ [第 3 页: 801~... 顺着末尾追加！]
\`\`\`
新订单永远贴着最后一页的末尾写入，**老页面一动不动**，每页几乎塞满 **90%+**。

#### ❌ 随机 UUIDv4 主键（\`'f3a9...'\`、\`'19c2...'\`、\`'8b04...'\` 完全乱序）
\`\`\`text
新订单 '19c2...' 到来，正好要插进早就写满的 [第 1 页: '01aa'...'2fff'] 中间！
  ① 把磁盘里已写满的旧页读入内存；
  ② 没空位了！被迫触发【页分裂 Page Split】：把第 1 页撕开，搬走一半订单放进新申请的页里；
  ③ 两页现在都只剩 ~50% 填充率，整张表像松软的海绵一样急剧膨胀！
\`\`\`

**而且还有第二记重拳——二级索引体积二次暴涨！**
\`orders\` 表上除了主键，还建了 \`idx_user\`、\`idx_status\`、\`idx_total\` 3 个二级索引。InnoDB 规定**每个二级索引的每条记录末尾都必须背上一份完整主键值**！
- \`BIGINT\` 主键只占 **8 字节**；
- 默认 \`utf8mb4 CHAR(36)\` UUID 占 **36~144 字节**——**3 个二级索引全跟着膨胀几倍！**

---

### 2. 生产最佳答案：内部用 \`BIGINT id\` 保性能，对外暴露 \`order_no\` 保安全！

| 方案 | 聚簇写入方式 | 主键体积 | 小欢甄选工程选择 |
| --- | --- | --- | --- |
| **\`BIGINT AUTO_INCREMENT\` + \`UNIQUE(order_no ascii)\`** | 严格末尾顺序追加（0 分裂） | **8 字节** | **本节定版方案**：内部关联/二级索引最瘦最快；接口统一只返回 \`order_no\` 防止猜单号 |
| Snowflake / Sonyflake | 趋势递增 | 8 字节 | 多机分布式发号 / 分库分表首选 |
| UUIDv7 存 \`BINARY(16)\` | 按毫秒趋势递增 | 16 字节 | 必须原生用 UUID 做主键时的现代标准（切勿拿随机 UUIDv4 存 \`CHAR(36)\`！） |

*(顺带提醒一个字符集细节：纯英文数字连字符的订单号 \`order_no CHAR(36)\` 请务必加上 **\`CHARACTER SET ascii\`**，否则在 \`utf8mb4\` 下 MySQL 会按 \`36 × 4 = 144\` 字节预留定长空间！)*

---

### 3. 自有 Linux 服务器部署必调参数：\`O_DIRECT\` 消灭双重缓存

在自己的 Linux 云服务器跑 MySQL 时，建议在 \`my.cnf\` 配上 \`innodb_flush_method = O_DIRECT\`：
- 如果不配，Linux 操作系统会把写磁盘的 16KB 页顺手留在 **OS Page Cache** 里一份，而 MySQL 自己的 **InnoDB Buffer Pool** 里已经缓存了一份——同一份数据在内存占两份空间（**Double Buffering 双重缓存**），既浪费内存又加剧刷脏 I/O 抖动！配成 \`O_DIRECT\` 让 InnoDB 直接绕过 OS 缓存直写磁盘即可。

> **下一步演进预告**：\`orders\` 订单主表设计落地了！但订单里“到底买了什么商品、当时成交价是多少”绝不能直接靠 \`JOIN skus\` 现查——**第 15 节（Day 47）** 我们新建 \`order_items\` 冻结下单瞬间商品快照，并用 \`SAVEPOINT\` 隔离可选积分逻辑！`,
    pitfalls: [
      {
        wrong: '为了不暴露自增订单号规律，直接把 `CHAR(36)` 随机 UUIDv4 设成 `orders` 主键。',
        right: '内部主键继续用 `BIGINT AUTO_INCREMENT`，对外暴露独立的 `order_no`（`CHAR(36) CHARACTER SET ascii` 加唯一索引），安全与性能兼得！'
      },
      {
        wrong: '用 `CHAR(36)` 在 `utf8mb4` 字符集下存纯 ASCII 订单号，以为只占 36 字节。',
        right: '`utf8mb4` 下 `CHAR(36)` 按 36×4=144 字节预留宽度！ASCII 固定码请显式指定 `CHARACTER SET ascii` 或用 `BINARY(16)`。'
      }
    ],
    comparison: [
      { name: 'BIGINT AUTO_INCREMENT + ascii order_no', strength: '8 字节极简、严格顺序追加、零页分裂、所有二级索引体积最小', cost: '多维护一个 order_no 唯一键（8B+36B 仍远小于全索引膨胀）' },
      { name: 'UUIDv4 CHAR(36) 主键', strength: '无中心发号器', cost: '随机写入引发高频页分裂与所有二级索引全面膨胀' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · InnoDB Clustered Index & Primary Key Design', note: '官方建议主键尽量短小且按顺序插入以减少页分裂', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-index-types.html' },
      { title: 'MySQL 8.4 Manual · UUID_TO_BIN() Function', note: '官方时间序重排 UUID 压缩为 BINARY(16) 的内置方法', url: 'https://dev.mysql.com/doc/refman/8.4/en/miscellaneous-functions.html#function_uuid-to-bin' }
    ],
    baseSchema: BASE_SCHEMA_AFTER_L13,
    imports: ['math/rand'],
    example: `\t// 对比设计：orders_uuid_legacy（反模式随机 UUIDv4 主键）vs 正式定版的 orders 主表
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE orders_uuid_legacy (
\t\t\tid CHAR(36) NOT NULL,
\t\t\trequest_id VARCHAR(64) NULL,
\t\t\ttenant_id INT UNSIGNED NOT NULL DEFAULT 1,
\t\t\tuser_id BIGINT UNSIGNED NOT NULL,
\t\t\tbuyer_email VARCHAR(80) COLLATE utf8mb4_bin NOT NULL DEFAULT '',
\t\t\tstatus TINYINT UNSIGNED NOT NULL DEFAULT 0,
\t\t\ttotal_cents BIGINT UNSIGNED NOT NULL DEFAULT 0,
\t\t\tcreated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
\t\t\tPRIMARY KEY (id),
\t\t\tKEY idx_user (user_id),
\t\t\tKEY idx_status (status),
\t\t\tKEY idx_total (total_cents)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

\t\tCREATE TABLE orders (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\torder_no CHAR(36) CHARACTER SET ascii NOT NULL,
\t\t\trequest_id VARCHAR(64) NULL,
\t\t\ttenant_id INT UNSIGNED NOT NULL DEFAULT 1,
\t\t\tuser_id BIGINT UNSIGNED NOT NULL,
\t\t\tbuyer_email VARCHAR(80) COLLATE utf8mb4_bin NOT NULL DEFAULT '',
\t\t\tstatus TINYINT UNSIGNED NOT NULL DEFAULT 0,
\t\t\ttotal_cents BIGINT UNSIGNED NOT NULL DEFAULT 0,
\t\t\tcreated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
\t\t\tUNIQUE KEY uk_order_no (order_no),
\t\t\tKEY idx_user (user_id),
\t\t\tKEY idx_status (status),
\t\t\tKEY idx_total (total_cents)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\`)
\tif err != nil { return err }

\trng := rand.New(rand.NewSource(42))
\ttx, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\ts1, _ := tx.PrepareContext(ctx, "INSERT INTO orders_uuid_legacy(id, user_id, status, total_cents) VALUES (?, ?, ?, ?)")
\ts2, _ := tx.PrepareContext(ctx, "INSERT INTO orders(order_no, user_id, status, total_cents) VALUES (?, ?, ?, ?)")
\tfor i := 0; i < 4000; i++ {
\t\tu := fmt.Sprintf("%08x-%04x-4%03x-a%03x-%012x", rng.Uint32(), rng.Uint32()&0xffff, rng.Uint32()&0xfff, rng.Uint32()&0xfff, rng.Uint64()&0xffffffffffff)
\t\tuid := int64(i%500 + 1)
\t\tst := i % 4
\t\tamt := 10000 + i%50000
\t\tif _, err := s1.ExecContext(ctx, u, uid, st, amt); err != nil { return err }
\t\tif _, err := s2.ExecContext(ctx, u, uid, st, amt); err != nil { return err }
\t}
\t_ = s1.Close(); _ = s2.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE orders_uuid_legacy, orders")

\tfor _, tbl := range []string{"orders_uuid_legacy", "orders"} {
\t\tvar dataLen, idxLen int64
\t\t_ = db.QueryRowContext(ctx, "SELECT DATA_LENGTH, INDEX_LENGTH FROM information_schema.TABLES WHERE TABLE_SCHEMA='lab' AND TABLE_NAME=?", tbl).Scan(&dataLen, &idxLen)
\t\tfmt.Printf("%-20s -> 聚簇数据页: %6d KB | 二级索引页: %6d KB | 总计: %6d KB\\n", tbl, dataLen/1024, idxLen/1024, (dataLen+idxLen)/1024)
\t}
\treturn nil`,
    challenge: `\t// 故障复现：orders 表错误地直接采用了随机 UUIDv4 (utf8mb4 CHAR(36)) 做聚簇主键，造成页分裂与全二级索引膨胀！
\t// 请重构下方的 orders 表定义：
\t// 1) 主键改用 BIGINT UNSIGNED AUTO_INCREMENT；
\t// 2) 新增对外单号 order_no CHAR(36) CHARACTER SET ascii NOT NULL + UNIQUE KEY uk_order_no (order_no)；
\t// 3) 保留 idx_user(user_id)、idx_status(status)、idx_total(total_cents)，导入相同 4000 条订单对比 orders_uuid_legacy。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE orders_uuid_legacy (
\t\t\tid CHAR(36) NOT NULL,
\t\t\trequest_id VARCHAR(64) NULL,
\t\t\ttenant_id INT UNSIGNED NOT NULL DEFAULT 1,
\t\t\tuser_id BIGINT UNSIGNED NOT NULL,
\t\t\tbuyer_email VARCHAR(80) COLLATE utf8mb4_bin NOT NULL DEFAULT '',
\t\t\tstatus TINYINT UNSIGNED NOT NULL DEFAULT 0,
\t\t\ttotal_cents BIGINT UNSIGNED NOT NULL DEFAULT 0,
\t\t\tcreated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
\t\t\tPRIMARY KEY (id),
\t\t\tKEY idx_user (user_id),
\t\t\tKEY idx_status (status),
\t\t\tKEY idx_total (total_cents)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

\t\tCREATE TABLE orders (
\t\t\tid CHAR(36) NOT NULL,
\t\t\torder_no CHAR(36) NOT NULL,
\t\t\trequest_id VARCHAR(64) NULL,
\t\t\ttenant_id INT UNSIGNED NOT NULL DEFAULT 1,
\t\t\tuser_id BIGINT UNSIGNED NOT NULL,
\t\t\tbuyer_email VARCHAR(80) COLLATE utf8mb4_bin NOT NULL DEFAULT '',
\t\t\tstatus TINYINT UNSIGNED NOT NULL DEFAULT 0,
\t\t\ttotal_cents BIGINT UNSIGNED NOT NULL DEFAULT 0,
\t\t\tcreated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
\t\t\tPRIMARY KEY (id),
\t\t\tKEY idx_user (user_id),
\t\t\tKEY idx_status (status),
\t\t\tKEY idx_total (total_cents)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\`)
\tif err != nil { return err }

\trng := rand.New(rand.NewSource(42))
\ttx, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\ts1, _ := tx.PrepareContext(ctx, "INSERT INTO orders_uuid_legacy(id, user_id, status, total_cents) VALUES (?, ?, ?, ?)")
\ts2, _ := tx.PrepareContext(ctx, "INSERT INTO orders(id, order_no, user_id, status, total_cents) VALUES (?, ?, ?, ?, ?)")
\tfor i := 0; i < 4000; i++ {
\t\tu := fmt.Sprintf("%08x-%04x-4%03x-a%03x-%012x", rng.Uint32(), rng.Uint32()&0xffff, rng.Uint32()&0xfff, rng.Uint32()&0xfff, rng.Uint64()&0xffffffffffff)
\t\tif _, err := s1.ExecContext(ctx, u, int64(i%500+1), i%4, 10000+i%50000); err != nil { return err }
\t\tif _, err := s2.ExecContext(ctx, u, u, int64(i%500+1), i%4, 10000+i%50000); err != nil { return err }
\t}
\t_ = s1.Close(); _ = s2.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE orders_uuid_legacy, orders")
\tfmt.Println("已写入 4000 条订单，请观察 UUID 主键带来的 InnoDB 空间膨胀。")
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE orders_uuid_legacy (
\t\t\tid CHAR(36) NOT NULL,
\t\t\trequest_id VARCHAR(64) NULL,
\t\t\ttenant_id INT UNSIGNED NOT NULL DEFAULT 1,
\t\t\tuser_id BIGINT UNSIGNED NOT NULL,
\t\t\tbuyer_email VARCHAR(80) COLLATE utf8mb4_bin NOT NULL DEFAULT '',
\t\t\tstatus TINYINT UNSIGNED NOT NULL DEFAULT 0,
\t\t\ttotal_cents BIGINT UNSIGNED NOT NULL DEFAULT 0,
\t\t\tcreated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
\t\t\tPRIMARY KEY (id),
\t\t\tKEY idx_user (user_id),
\t\t\tKEY idx_status (status),
\t\t\tKEY idx_total (total_cents)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

\t\tCREATE TABLE orders (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\torder_no CHAR(36) CHARACTER SET ascii NOT NULL,
\t\t\trequest_id VARCHAR(64) NULL,
\t\t\ttenant_id INT UNSIGNED NOT NULL DEFAULT 1,
\t\t\tuser_id BIGINT UNSIGNED NOT NULL,
\t\t\tbuyer_email VARCHAR(80) COLLATE utf8mb4_bin NOT NULL DEFAULT '',
\t\t\tstatus TINYINT UNSIGNED NOT NULL DEFAULT 0,
\t\t\ttotal_cents BIGINT UNSIGNED NOT NULL DEFAULT 0,
\t\t\tcreated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
\t\t\tUNIQUE KEY uk_order_no (order_no),
\t\t\tKEY idx_user (user_id),
\t\t\tKEY idx_status (status),
\t\t\tKEY idx_total (total_cents)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\`)
\tif err != nil { return err }

\trng := rand.New(rand.NewSource(42))
\ttx, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\ts1, _ := tx.PrepareContext(ctx, "INSERT INTO orders_uuid_legacy(id, user_id, status, total_cents) VALUES (?, ?, ?, ?)")
\ts2, _ := tx.PrepareContext(ctx, "INSERT INTO orders(order_no, user_id, status, total_cents) VALUES (?, ?, ?, ?)")
\tfor i := 0; i < 4000; i++ {
\t\tu := fmt.Sprintf("%08x-%04x-4%03x-a%03x-%012x", rng.Uint32(), rng.Uint32()&0xffff, rng.Uint32()&0xfff, rng.Uint32()&0xfff, rng.Uint64()&0xffffffffffff)
\t\tif _, err := s1.ExecContext(ctx, u, int64(i%500+1), i%4, 10000+i%50000); err != nil { return err }
\t\tif _, err := s2.ExecContext(ctx, u, int64(i%500+1), i%4, 10000+i%50000); err != nil { return err }
\t}
\t_ = s1.Close(); _ = s2.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE orders_uuid_legacy, orders")
\tfmt.Println("重构完成：orders 使用自增 BIGINT 主键 + ascii order_no 唯一键。")
\treturn nil`,
    verify: `var cnt int
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM orders").Scan(&cnt)
expect("orders 完整写入 4000 条订单", cnt == 4000, fmt.Sprintf("rows=%d", cnt))

var pkType string
_ = db.QueryRowContext(ctx, "SELECT DATA_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='lab' AND TABLE_NAME='orders' AND COLUMN_NAME='id'").Scan(&pkType)
expect("orders 主键 id 使用整数类型", pkType == "bigint" || pkType == "int", fmt.Sprintf("id type=%s", pkType))

var hasUk int
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA='lab' AND TABLE_NAME='orders' AND COLUMN_NAME='order_no' AND NON_UNIQUE=0").Scan(&hasUk)
expect("orders 为 order_no 建立唯一索引", hasUk >= 1, fmt.Sprintf("unique_indexes=%d", hasUk))

var badTotal, goodTotal int64
_ = db.QueryRowContext(ctx, "SELECT DATA_LENGTH + INDEX_LENGTH FROM information_schema.TABLES WHERE TABLE_SCHEMA='lab' AND TABLE_NAME='orders_uuid_legacy'").Scan(&badTotal)
_ = db.QueryRowContext(ctx, "SELECT DATA_LENGTH + INDEX_LENGTH FROM information_schema.TABLES WHERE TABLE_SCHEMA='lab' AND TABLE_NAME='orders'").Scan(&goodTotal)
expect("orders 虽多建 1 个 order_no 唯一索引，物理总占用仍比 UUIDv4 主键方案节省至少 25%", badTotal > 0 && float64(goodTotal) <= float64(badTotal)*0.75, fmt.Sprintf("uuid_legacy=%dKB orders=%dKB saved=%.1f%%", badTotal/1024, goodTotal/1024, (1-float64(goodTotal)/float64(badTotal))*100))`,
    task: '重构 `orders` 建表定义：将聚簇主键改为 `BIGINT UNSIGNED AUTO_INCREMENT`，对外单号 `order_no` 改用 `CHAR(36) CHARACTER SET ascii` 并建唯一索引 `uk_order_no`，验证 4,000 条订单下总空间相比 `orders_uuid_legacy` 节省至少 25%。',
    hints: [
      '把 `orders` 的 `id` 改为 `BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY`，插入时省略 `id`。',
      '`order_no` 显式声明 `CHARACTER SET ascii` 并建 `UNIQUE KEY uk_order_no (order_no)`。'
    ],
    question: '为什么向以随机 UUIDv4 为主键的 `orders` 表持续插入订单时，即便硬件没变，写入延迟会随着表变大越来越抖动？',
    options: [
      'MySQL 无法缓存 UUID 字符串的哈希值',
      '随机主键落在历史任意位置，导致目标叶页频繁未命中 Buffer Pool 且触发 B+Tree 页分裂与脏页写放大',
      'UUID 会关闭 InnoDB 的 Redo Log 组提交',
      'InnoDB 对字符主键默认开启全表锁'
    ],
    answer: 1,
    explanation: '有序主键永远只热写 B+Tree 最右端的极少数叶页（几乎 100% 命中 Buffer Pool）；而随机 UUID 会把写流量分散到整棵树所有叶页，引起随机读页、页分裂与大量脏页刷盘。',
    source: 'MySQL 8.4 Reference Manual - InnoDB Index Types & Page Structure'
  },
  {
    id: 'db-tx-savepoint',
    module: '04 · 交易订单域建模、快照与 MVCC 并发',
    tag: '订单快照 · SAVEPOINT',
    shortTitle: 'Day 47：订单明细快照建表与 SAVEPOINT',
    title: '订单明细建表与交易原子性：order_items 快照固化、Undo 回滚与 SAVEPOINT',
    minutes: 20,
    kind: '真实实验',
    goal: '基于上节建好的 `orders` 与前期 `spus`/`skus`，正式创建 `order_items` 订单明细表（下单瞬间冻结商品标题与成交单价快照，免疫运营后续改价改图），并用 `SAVEPOINT sp_bonus` 隔离首单积分发放失败，守住核心成单！',
    scenario: {
      title: '【小欢甄选 Day 47】下单扣库顺手发首单积分失败，竟把整笔订单回滚了；而且运营涨价后历史订单也跟着变价！',
      problem: '下单事务要做四件事：① 扣 `skus` 库存；② 写 `orders` 主单；③ 写 `order_items` 明细；④ 给买家发首单活动积分（写入有唯一约束的 `bonus_logs`）。开发不仅没在 `order_items` 存商品快照，还在第 ④ 步重复领积分报错时直接整单 `Rollback()`！',
      impact: '成熟电商必须把**历史交易快照（`order_items`）和在售货架（`spus`/`skus`）彻底解耦**；同时积分/埋点等弱依赖子步骤必须用 `SAVEPOINT` 局部回滚，绝不能拖垮主交易！'
    },
    deliverable: {
      inherited: '已建成 9 张表（含上节建好的 `orders` 主表与前期 `spus`、`skus`）',
      items: [
        { action: 'add', target: 'order_items 表', detail: '订单明细快照表：固化 spu_title_snap、spec_snap、unit_price_cents 与 qty' },
        { action: 'service', target: 'createOrderWithBonus', detail: 'Go 服务：单事务写 orders + 扣 skus + 存 order_items 快照 + SAVEPOINT 发积分' }
      ],
      serviceOutput: 'OrderService.CreateOrderWithBonus(...)：积分异常局部回滚、主交易提交且免疫后续改价',
      verificationGoal: 'skus 库存 10→8、orders 与 order_items 快照保持 29900 分不受涨价影响、bonus_logs 不报错无脏行',
      mallTables: ['spus', 'skus', 'categories', 'category_mappings', 'shelves', 'shelf_items', 'spu_drafts', 'spu_details', 'orders', 'order_items']
    },
    commands: [
      { cmd: 'START TRANSACTION / COMMIT / ROLLBACK', desc: '显式事务控制（Go 中务必 defer tx.Rollback() 兜底）' },
      { cmd: 'SAVEPOINT sp_bonus', desc: '在当前事务 Undo 链上打一个局部回滚锚点' },
      { cmd: 'ROLLBACK TO SAVEPOINT sp_bonus', desc: '仅撤销锚点之后的子步骤修改，保留主下单与快照继续提交' },
      { cmd: 'INSERT INTO order_items(order_id, order_no, sku_id, spu_title_snap, unit_price_cents, qty)', desc: '下单瞬间固化标题与成交单价快照' }
    ],
    body: `### 承接第 14 节：为 \`orders\` 配齐 \`order_items\` 订单明细表

上一节建好了 1 笔订单占 1 行的主表 \`orders\`。可用户一笔购物车经常同时买 **3 种不同商品/规格**，所以必须拆出 1:N 的 **\`order_items\` 订单明细表**。建这张表时有一个**电商零容错建模铁律**和一个**高可用事务技巧**：

---

### 1. 为什么 \`order_items\` 必须冗余存死「商品快照（Snapshot）」？

对比两种明细表设计，只要想一下“第二天运营调价”会发生什么就懂了：

| 设计思路 | 存哪些列？ | 买家今天 **299 元**下单，明天运营涨价到 **399 元**并改名后… |
| --- | --- | --- |
| ❌ 只存外键省空间 | \`(order_id, sku_id, qty)\` | 买家打开「历史订单」，\`JOIN skus\` 查出来竟变成了 **399 元和新名字**！退货退款直接按 399 赔穿！ |
| ✅ **冻结交易事实快照** | 增加 \`spu_title_snap\`、\`spec_snap\`、**\`unit_price_cents\`** | **历史账单永远定格在下单那一秒的客观事实（299 元）**！后面商品再怎么涨价、改图甚至下架删除，历史订单纹丝不动！ |

**记住分界原则**：**“商品表（\`spus/skus\`）是实时可变状态；订单明细（\`order_items\`）是不可变历史事实快照”**，两者宁可冗余抄写字段，也绝不能在成交价和标题上做动态实时引用！

---

### 2. 事务内只回滚局部失败：Undo 回滚链与 \`SAVEPOINT\`

下单流程通常包含核心交易（必须成功）和附加营销（允许失败降级）：

\`\`\`sql
START TRANSACTION;
  INSERT INTO orders ...;                               -- ① 写主单（核心）
  UPDATE skus SET stock = stock - 2 WHERE id = 1001;    -- ② 扣库存（核心）
  INSERT INTO order_items ...;                          -- ③ 写快照（核心）

  SAVEPOINT sp_bonus;                                   -- 📌 打上局部回滚锚点！
  INSERT INTO bonus_logs(order_id, user_id) ...;        -- ④ 发首单积分（可能因唯一键冲突失败）
  -- 若第 ④ 步报错：不要调 tx.Rollback()！执行下面这句：
  ROLLBACK TO SAVEPOINT sp_bonus;                       -- 仅撤销第 ④ 步的 Undo，①~③ 毫发无伤！
COMMIT;                                                 -- 主订单依然顺利成交！
\`\`\`

InnoDB 对事务内的每次修改都会记一条逆向 **Undo Log**。执行 \`ROLLBACK TO SAVEPOINT\` 就像顺着 Undo 链条退回到你贴书签的那一行，把后面出错的营销动作抹干净，保住前面的核心订单顺顺利利 \`COMMIT\`！

---

### 3. Go 写数据库事务的两个必防暗雷

1. **绝不在事务里混入 DDL（\`CREATE / ALTER / DROP\`）**：在 MySQL 中任何 DDL 语句都会**强制隐式提交**前面所有还没提交的挂起 SQL，瞬间打破事务原子性；
2. **事务内全部 SQL 只能用 \`tx.ExecContext\` / \`tx.QueryRowContext\`**：绝对不能在事务中间手误写成 \`db.ExecContext\`——\`db\` 会从连接池拿另一条独立连接立刻自动提交，轻则脱离回滚保护，重则**去抢自己这条事务连接手里还没放开的同一把行锁，导致自己把自己永久锁死！**

> **下一步演进预告**：订单 \`orders\` + 快照 \`order_items\` 能原子提交了！接下来买家付钱后，第三方支付网关可能在弱网下 1 秒内连发 4 次重复支付回调——**第 16 节（Day 49）** 我们建 \`payment_webhooks\` 表，用唯一约束 + 原子 Upsert 死守支付幂等！`,
    pitfalls: [
      {
        wrong: '订单明细表 `order_items` 只存 `sku_id` 外键，展示订单时实时 `JOIN skus` 拿商品标题和价格。',
        right: '在售商品随时调价、改图甚至下架；订单明细必须固化下单瞬间的标题、规格与成交单价快照！'
      },
      {
        wrong: '事务里扣库存用了 `tx.Exec`，末尾写快照手滑写成了 `db.Exec`。',
        right: '`db.Exec` 会从连接池拿另一条独立连接立即提交，既不受当前事务回滚控制，还可能被当前事务自己持有的行锁死锁！'
      }
    ],
    comparison: [
      { name: '整事务 ROLLBACK', strength: '强一致核心账务（orders + skus + order_items）必须同生共死', cost: '把弱依赖（积分/埋点）混在一起直接回滚会误伤主成交' },
      { name: 'SAVEPOINT 局部回滚', strength: '主订单与可选营销子步骤精细隔离，积分异常不影响成单', cost: '不可跨越 DDL 隐式提交语句' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · SAVEPOINT, ROLLBACK TO SAVEPOINT', note: '官方保存点语法与局部回滚语义', url: 'https://dev.mysql.com/doc/refman/8.4/en/savepoint.html' },
      { title: 'MySQL 8.4 Manual · Statements That Cause an Implicit Commit', note: '会触发隐式提交的语句完整清单', url: 'https://dev.mysql.com/doc/refman/8.4/en/implicit-commit.html' }
    ],
    baseSchema: BASE_SCHEMA_AFTER_L14,
    example: `\t// 1) 基于已建成的 orders / spus / skus，创建 order_items 商品快照表与营销 bonus_logs 表
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE order_items (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\torder_id BIGINT UNSIGNED NOT NULL,
\t\t\torder_no CHAR(36) CHARACTER SET ascii NOT NULL,
\t\t\tsku_id BIGINT UNSIGNED NOT NULL,
\t\t\tspu_title_snap VARCHAR(120) NOT NULL,
\t\t\tspec_snap VARCHAR(64) NOT NULL DEFAULT '',
\t\t\tunit_price_cents BIGINT UNSIGNED NOT NULL,
\t\t\tqty INT UNSIGNED NOT NULL,
\t\t\tKEY idx_order_id (order_id),
\t\t\tKEY idx_order_no (order_no)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tCREATE TABLE bonus_logs (user_id BIGINT UNSIGNED NOT NULL, campaign VARCHAR(32) NOT NULL, points INT NOT NULL, PRIMARY KEY (user_id, campaign)) ENGINE=InnoDB;

\t\tINSERT INTO spus(id, backend_cat_id, title) VALUES (101, 102, '小欢甄选降噪耳机 Pro');
\t\tINSERT INTO skus(id, spu_id, backend_cat_id, sku_code, spec_name, price_cents, stock) VALUES (1001, 101, 102, 'SKU-1001', '曜石黑·降噪版', 29900, 10);
\t\tINSERT INTO bonus_logs VALUES (42, 'first_order', 100);
\t\`)
\tif err != nil { return err }

\t// 2) Go 服务能力：核心下单 + 冻结商品快照 + SAVEPOINT 隔离可选积分
\ttx, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tdefer tx.Rollback()

\tvar title, spec string
\tvar price int64
\tif err := tx.QueryRowContext(ctx, \`
\t\tSELECT s.title, k.spec_name, k.price_cents
\t\tFROM skus k JOIN spus s ON s.id = k.spu_id
\t\tWHERE k.id = 1001 FOR UPDATE
\t\`).Scan(&title, &spec, &price); err != nil { return err }
\tif _, err := tx.ExecContext(ctx, "UPDATE skus SET stock = stock - 2 WHERE id = 1001"); err != nil { return err }

\tres, err := tx.ExecContext(ctx, "INSERT INTO orders(order_no, user_id, status, total_cents) VALUES ('ORD-1001', 42, 0, ?)", price*2)
\tif err != nil { return err }
\torderID, _ := res.LastInsertId()
\tif _, err := tx.ExecContext(ctx, "INSERT INTO order_items(order_id, order_no, sku_id, spu_title_snap, spec_snap, unit_price_cents, qty) VALUES (?, 'ORD-1001', 1001, ?, ?, ?, 2)", orderID, title, spec, price); err != nil { return err }

\tif _, err := tx.ExecContext(ctx, "SAVEPOINT sp_bonus"); err != nil { return err }
\tif _, err := tx.ExecContext(ctx, "INSERT INTO bonus_logs(user_id, campaign, points) VALUES (42, 'first_order', 100)"); err != nil {
\t\tfmt.Println("首单积分已领过，局部回滚到 SAVEPOINT:", err)
\t\tif _, rbErr := tx.ExecContext(ctx, "ROLLBACK TO SAVEPOINT sp_bonus"); rbErr != nil { return rbErr }
\t}
\tif err := tx.Commit(); err != nil { return err }

\t// 模拟 1 分钟后运营涨价改名：历史 order_items 快照必须纹丝不动！
\t_, _ = db.ExecContext(ctx, "UPDATE spus SET title = '小欢甄选降噪耳机 2027新款' WHERE id = 101")
\t_, _ = db.ExecContext(ctx, "UPDATE skus SET price_cents = 39900 WHERE id = 1001")
\tfmt.Println("下单成功并固化快照；运营后续调价不会污染历史订单。")
\treturn nil`,
    challenge: `\t// 故障复现：新建 order_items 并在核心下单写入快照后，发放首单积分因主键冲突报错，代码直接 tx.Rollback() 撤销了整笔订单！
\t// 请引入 SAVEPOINT sp_bonus：即使积分发放失败，也要保留库存扣减(10->8)、orders 主单与 order_items 快照(29900 分)并提交。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE order_items (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\torder_id BIGINT UNSIGNED NOT NULL,
\t\t\torder_no CHAR(36) CHARACTER SET ascii NOT NULL,
\t\t\tsku_id BIGINT UNSIGNED NOT NULL,
\t\t\tspu_title_snap VARCHAR(120) NOT NULL,
\t\t\tspec_snap VARCHAR(64) NOT NULL DEFAULT '',
\t\t\tunit_price_cents BIGINT UNSIGNED NOT NULL,
\t\t\tqty INT UNSIGNED NOT NULL,
\t\t\tKEY idx_order_id (order_id),
\t\t\tKEY idx_order_no (order_no)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tCREATE TABLE bonus_logs (user_id BIGINT UNSIGNED NOT NULL, campaign VARCHAR(32) NOT NULL, points INT NOT NULL, PRIMARY KEY (user_id, campaign)) ENGINE=InnoDB;

\t\tINSERT INTO spus(id, backend_cat_id, title) VALUES (101, 102, '小欢甄选降噪耳机 Pro');
\t\tINSERT INTO skus(id, spu_id, backend_cat_id, sku_code, spec_name, price_cents, stock) VALUES (1001, 101, 102, 'SKU-1001', '曜石黑·降噪版', 29900, 10);
\t\tINSERT INTO bonus_logs VALUES (42, 'first_order', 100);
\t\`)
\tif err != nil { return err }

\ttx, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tdefer tx.Rollback()

\tvar title, spec string
\tvar price int64
\tif err := tx.QueryRowContext(ctx, "SELECT s.title, k.spec_name, k.price_cents FROM skus k JOIN spus s ON s.id = k.spu_id WHERE k.id = 1001 FOR UPDATE").Scan(&title, &spec, &price); err != nil { return err }
\tif _, err := tx.ExecContext(ctx, "UPDATE skus SET stock = stock - 2 WHERE id = 1001"); err != nil { return err }

\tres, err := tx.ExecContext(ctx, "INSERT INTO orders(order_no, user_id, status, total_cents) VALUES ('ORD-1001', 42, 0, ?)", price*2)
\tif err != nil { return err }
\torderID, _ := res.LastInsertId()
\tif _, err := tx.ExecContext(ctx, "INSERT INTO order_items(order_id, order_no, sku_id, spu_title_snap, spec_snap, unit_price_cents, qty) VALUES (?, 'ORD-1001', 1001, ?, ?, ?, 2)", orderID, title, spec, price); err != nil { return err }

\t// Bug: 积分失败直接 Rollback 了整个下单事务！
\tif _, err := tx.ExecContext(ctx, "INSERT INTO bonus_logs(user_id, campaign, points) VALUES (42, 'first_order', 100)"); err != nil {
\t\tfmt.Println("积分重复领取报错，错误地回滚了整笔订单:", err)
\t\t_ = tx.Rollback()
\t\treturn nil
\t}
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "UPDATE spus SET title = '小欢甄选降噪耳机 2027新款' WHERE id = 101")
\t_, _ = db.ExecContext(ctx, "UPDATE skus SET price_cents = 39900 WHERE id = 1001")
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE order_items (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\torder_id BIGINT UNSIGNED NOT NULL,
\t\t\torder_no CHAR(36) CHARACTER SET ascii NOT NULL,
\t\t\tsku_id BIGINT UNSIGNED NOT NULL,
\t\t\tspu_title_snap VARCHAR(120) NOT NULL,
\t\t\tspec_snap VARCHAR(64) NOT NULL DEFAULT '',
\t\t\tunit_price_cents BIGINT UNSIGNED NOT NULL,
\t\t\tqty INT UNSIGNED NOT NULL,
\t\t\tKEY idx_order_id (order_id),
\t\t\tKEY idx_order_no (order_no)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tCREATE TABLE bonus_logs (user_id BIGINT UNSIGNED NOT NULL, campaign VARCHAR(32) NOT NULL, points INT NOT NULL, PRIMARY KEY (user_id, campaign)) ENGINE=InnoDB;

\t\tINSERT INTO spus(id, backend_cat_id, title) VALUES (101, 102, '小欢甄选降噪耳机 Pro');
\t\tINSERT INTO skus(id, spu_id, backend_cat_id, sku_code, spec_name, price_cents, stock) VALUES (1001, 101, 102, 'SKU-1001', '曜石黑·降噪版', 29900, 10);
\t\tINSERT INTO bonus_logs VALUES (42, 'first_order', 100);
\t\`)
\tif err != nil { return err }

\ttx, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tdefer tx.Rollback()

\tvar title, spec string
\tvar price int64
\tif err := tx.QueryRowContext(ctx, "SELECT s.title, k.spec_name, k.price_cents FROM skus k JOIN spus s ON s.id = k.spu_id WHERE k.id = 1001 FOR UPDATE").Scan(&title, &spec, &price); err != nil { return err }
\tif _, err := tx.ExecContext(ctx, "UPDATE skus SET stock = stock - 2 WHERE id = 1001"); err != nil { return err }

\tres, err := tx.ExecContext(ctx, "INSERT INTO orders(order_no, user_id, status, total_cents) VALUES ('ORD-1001', 42, 0, ?)", price*2)
\tif err != nil { return err }
\torderID, _ := res.LastInsertId()
\tif _, err := tx.ExecContext(ctx, "INSERT INTO order_items(order_id, order_no, sku_id, spu_title_snap, spec_snap, unit_price_cents, qty) VALUES (?, 'ORD-1001', 1001, ?, ?, ?, 2)", orderID, title, spec, price); err != nil { return err }

\tif _, err := tx.ExecContext(ctx, "SAVEPOINT sp_bonus"); err != nil { return err }
\tif _, err := tx.ExecContext(ctx, "INSERT INTO bonus_logs(user_id, campaign, points) VALUES (42, 'first_order', 100)"); err != nil {
\t\tfmt.Println("积分重复领取已通过 SAVEPOINT 局部回滚:", err)
\t\tif _, rbErr := tx.ExecContext(ctx, "ROLLBACK TO SAVEPOINT sp_bonus"); rbErr != nil { return rbErr }
\t}

\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "UPDATE spus SET title = '小欢甄选降噪耳机 2027新款' WHERE id = 101")
\t_, _ = db.ExecContext(ctx, "UPDATE skus SET price_cents = 39900 WHERE id = 1001")
\tfmt.Println("修复完成：orders 与 order_items 快照成功提交且免疫后续调价。")
\treturn nil`,
    verify: `var stock, snapPrice, bonusCnt, ordCnt int
var snapTitle string
_ = db.QueryRowContext(ctx, "SELECT stock FROM skus WHERE id = 1001").Scan(&stock)
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM orders WHERE order_no = 'ORD-1001'").Scan(&ordCnt)
err := db.QueryRowContext(ctx, "SELECT spu_title_snap, unit_price_cents FROM order_items WHERE order_no = 'ORD-1001'").Scan(&snapTitle, &snapPrice)
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM bonus_logs").Scan(&bonusCnt)
expect("SKU 1001 扣减 2 件后剩余库存 8 且生成 orders 主单", stock == 8 && ordCnt == 1, fmt.Sprintf("stock=%d orders=%d", stock, ordCnt))
expect("order_items 快照固化了下单瞬间标题与单价（不受运营后续涨价影响）", err == nil && snapTitle == "小欢甄选降噪耳机 Pro" && snapPrice == 29900, fmt.Sprintf("title=%q price=%d err=%v", snapTitle, snapPrice, err))
expect("积分表保持原 1 条记录，无重复脏数据", bonusCnt == 1, fmt.Sprintf("bonus_rows=%d", bonusCnt))`,
    task: '使用 `SAVEPOINT sp_bonus` 与 `ROLLBACK TO SAVEPOINT sp_bonus` 包裹首单积分发放，确保积分冲突时仅局部回滚，保留库存扣减（10 → 8）、`orders` 主单与 `order_items` 冻结快照（29900 分）提交成功。',
    hints: [
      '在执行 `INSERT INTO bonus_logs` 前先执行 `tx.ExecContext(ctx, "SAVEPOINT sp_bonus")`。',
      '捕获 `INSERT` 错误后执行 `tx.ExecContext(ctx, "ROLLBACK TO SAVEPOINT sp_bonus")`，然后正常 `tx.Commit()`。'
    ],
    question: '在 MySQL 的显式 `START TRANSACTION` 事务中，先后执行 `UPDATE skus`、`CREATE TABLE tmp_debug(...)`、`ROLLBACK`，最终 `UPDATE skus` 的修改会怎样？',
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
    id: 'db-idempotent-upsert',
    module: '04 · 交易订单域建模、快照与 MVCC 并发',
    tag: '唯一约束 · 幂等 Upsert',
    shortTitle: 'Day 49：支付回调防重表与并发幂等 Upsert',
    title: '支付回调连发 4 次不重单：新增 payment_webhooks 与原子 Upsert',
    minutes: 20,
    kind: '真实实验',
    goal: '基于 `orders` 主表新建 `payment_webhooks` 回调去重表，根治“先 `SELECT` 判重再 `INSERT`”的并发重复入账漏洞，掌握 MySQL 8 `AS new_row ON DUPLICATE KEY UPDATE` 与并发推单状态流转！',
    scenario: {
      title: '【小欢甄选 Day 49】支付网关 1 秒内连发 4 次相同回调，账单表竟记了 3 笔重复入账！',
      problem: '弱网重试下第三方支付回调天生是“至少投递一次（At-Least-Once）”。开发先查 `SELECT COUNT(*) FROM payment_webhooks WHERE event_id = ?`，看到 0 再插库并推进 `orders.status = 1`。并发下 4 个回调同时看到 0，全部插库重复记账！',
      impact: '应用层的「查-插分离」在并发下永远存在竞争窗口；**只有数据库物理唯一索引（`UNIQUE KEY uk_event_id`）配合原子 Upsert，才是分布式幂等的铁闸！**'
    },
    deliverable: {
      inherited: '已建成 10 张表（含 `orders`、`order_items`）',
      items: [
        { action: 'add', target: 'payment_webhooks 表', detail: '支付回调幂等去重表：UNIQUE KEY uk_event_id (event_id) + order_no + seen_count' },
        { action: 'service', target: 'handleWebhookIdempotent', detail: 'Go 服务：单事务原子 Upsert 回调事件并幂等推进 orders.status = 1 (已支付)' }
      ],
      serviceOutput: 'PaymentService.HandleWebhookIdempotent(...)：16 次并发重复回调收口为 4 笔精确入账',
      verificationGoal: 'uk_event_id 生效，16 次回调严格生成 4 条记录且 SUM(seen_count)==16，4 笔 orders 精准已支付',
      mallTables: ['spus', 'skus', 'categories', 'category_mappings', 'shelves', 'shelf_items', 'spu_drafts', 'spu_details', 'orders', 'order_items', 'payment_webhooks']
    },
    commands: [
      { cmd: 'UNIQUE KEY uk_event_id (event_id)', desc: '用数据库物理唯一约束作为幂等最后底线' },
      { cmd: 'INSERT INTO payment_webhooks(...) VALUES (...) AS new_row ON DUPLICATE KEY UPDATE seen_count = payment_webhooks.seen_count + 1', desc: 'MySQL 8+ 推荐的 Upsert 行别名写法（替代废弃的 VALUES()）' },
      { cmd: 'UPDATE orders SET status = 1 WHERE order_no = ? AND status = 0', desc: '订单状态机幂等推进：仅待支付单可流转为已支付' }
    ],
    body: `### 承接第 15 节：让 \`orders\` 安全接收第三方支付异步回调

订单与商品快照都就绪了，买家在微信/支付宝付完款后，第三方支付平台会异步回调你的商城服务器通知“支付成功”。**现实网络里，第三方回调天生是“至少投递一次（At-Least-Once）”**——只要你响应慢了半秒或网络抖动，对方 1 秒内连发 **4 次携带同一个 \`event_id\` 的重复通知**太常见了！

---

### 1. 为什么代码里的 \`if\` 判重在高并发下一定会穿孔？

看看初学者最爱写的“先查后插（Check-Then-Insert）”：
\`\`\`text
并发协程 A：SELECT COUNT(*) FROM payment_webhooks WHERE event_id='evt-1'  ──▶ 读到 0！
并发协程 B：SELECT COUNT(*) FROM payment_webhooks WHERE event_id='evt-1'  ──▶ 也读到 0！
并发协程 A：INSERT 入库 + 给钱包/订单入账！
并发协程 B：INSERT 入库 + 又重复入一次账！！（P0 资损！）
\`\`\`

所以**分布式幂等的唯一物理底线不在 Go 的 \`if\` 判断里，而在数据库物理唯一索引 \`UNIQUE KEY uk_event_id (event_id)\` 上**——让数据库把“判重 + 插入/更新”压缩成 B+Tree 叶子上**原子的一步抢占**！

---

### 2. MySQL 8 现代写法：\`AS new_row ON DUPLICATE KEY UPDATE\`

先把回调事件表建上 \`UNIQUE KEY uk_event_id (event_id)\`，再用 MySQL 8 推荐的**行别名（Row Alias）**写入（注意：**老版 \`VALUES(col)\` 语法从 MySQL 8.0.20 起已官方废弃**）：

\`\`\`sql
INSERT INTO payment_webhooks (event_id, order_no, payload, seen_count)
VALUES (?, ?, ?, 1) AS new_row
ON DUPLICATE KEY UPDATE
  payload = new_row.payload,
  seen_count = payment_webhooks.seen_count + 1;
\`\`\`
*(顺手对照 PostgreSQL：写法是 \`INSERT INTO ... ON CONFLICT (event_id) DO UPDATE SET ...\`，明确写出冲突键名，语义更清晰！)*

---

### 3. 靠 \`RowsAffected()\` 精准区分“首次到达”还是“重复重推”

在**同一个事务**里执行上面这句原子 Upsert，看 Go 返回的影响行数：
- **\`RowsAffected() == 1\`**：说明之前库里没有这条 \`event_id\`，**这是第一次新插入！** 紧接着顺手推进订单状态机（且顺带再上一道状态保险）：
  \`\`\`sql
  UPDATE orders SET status = 1 WHERE order_no = ? AND status = 0;
  \`\`\`
- **\`RowsAffected() == 2\`**：说明撞上了 \`uk_event_id\` 触发了更新（\`seen_count + 1\`），**这是重复回调**！什么账务都别再动，直接提交并给支付平台回 \`200 OK\`！

*(补充两个生产坑：① 严禁图短改用 \`REPLACE INTO\`，因为冲突时它底层是 **DELETE 整行再重新 INSERT**，会改掉主键 ID 甚至把没传的列打回默认值；② 也别乱用 \`INSERT IGNORE\` 代替精确错误处理，它会把 \`NOT NULL\` 报错和字段超长截断全吞成 Warning；③ 自增模式下 \`ON DUPLICATE\` 冲突也会消耗自增发号器，因此绝不要依赖 \`id\` 严格连续无空洞。)*

> **下一步演进预告**：下单、快照、支付回调全通了！但运营后台每天实时调价，而财务要跑核对报表、C 端要看稳定详情——**第 17 节（Day 51）** 我们直接在 \`skus\` 表上用真实并发事务实测 **InnoDB MVCC 版本链与 RC / RR 隔离级别**！`,
    pitfalls: [
      {
        wrong: '用 `REPLACE INTO` 实现 Upsert。',
        right: '`REPLACE INTO` 冲突时底层是**先 DELETE 整行再重新 INSERT**，会改掉原主键 ID 并丢失未传字段！生产禁止乱用。'
      },
      {
        wrong: '用 `INSERT IGNORE` 以为只忽略唯一键冲突。',
        right: '`INSERT IGNORE` 会把 NOT NULL 违例、类型截断等错误全部降级成 Warning 静默吞掉！优先用 `ON DUPLICATE KEY UPDATE` 或显式判断 Error 1062。'
      }
    ],
    comparison: [
      { name: '先 SELECT 再 INSERT', strength: '直觉简单', cost: '并发下必然产生重复记录或未捕获 1062 报错' },
      { name: 'UNIQUE + ON DUPLICATE KEY UPDATE', strength: '单条原子执行、零重复、精准区分首次(1)与重推(2)', cost: '冲突会消耗自增发号导致 ID 跳号' },
      { name: 'REPLACE INTO', strength: '语法短', cost: '删旧插新变更主键、丢列默认值，生产高危慎用' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · INSERT ... ON DUPLICATE KEY UPDATE', note: '官方行别名 AS new 语法与 RowsAffected 1/2/0 语义', url: 'https://dev.mysql.com/doc/refman/8.4/en/insert-on-duplicate.html' }
    ],
    baseSchema: BASE_SCHEMA_AFTER_L15,
    imports: ['sync'],
    example: `\t// 1) 新建 payment_webhooks 幂等去重表，并写入 4 笔待支付订单
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE payment_webhooks (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tevent_id VARCHAR(64) NOT NULL,
\t\t\torder_no CHAR(36) CHARACTER SET ascii NOT NULL DEFAULT '',
\t\t\tpayload VARCHAR(128) NOT NULL,
\t\t\tseen_count INT UNSIGNED NOT NULL DEFAULT 1,
\t\t\tUNIQUE KEY uk_event_id (event_id)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tINSERT INTO orders(order_no, user_id, status, total_cents) VALUES
\t\t\t('ORD-PAY-1', 11, 0, 29900), ('ORD-PAY-2', 12, 0, 29900),
\t\t\t('ORD-PAY-3', 13, 0, 29900), ('ORD-PAY-4', 14, 0, 29900);
\t\`)
\tif err != nil { return err }

\tvar wg sync.WaitGroup
\t// 模拟 4 笔订单的支付回调被网关并发重推 4 次（共 16 次并发）
\tfor i := 0; i < 16; i++ {
\t\twg.Add(1)
\t\tgo func(idx int) {
\t\t\tdefer wg.Done()
\t\t\tordNo := fmt.Sprintf("ORD-PAY-%d", idx%4+1)
\t\t\tevtID := fmt.Sprintf("evt-pay-%d", idx%4+1)
\t\t\ttx, err := db.BeginTx(ctx, nil)
\t\t\tif err != nil { return }
\t\t\tdefer tx.Rollback()
\t\t\tres, err := tx.ExecContext(ctx, \`
\t\t\t\tINSERT INTO payment_webhooks (event_id, order_no, payload, seen_count)
\t\t\t\tVALUES (?, ?, 'paid:29900', 1) AS new_row
\t\t\t\tON DUPLICATE KEY UPDATE
\t\t\t\t\tpayload = new_row.payload,
\t\t\t\t\tseen_count = payment_webhooks.seen_count + 1
\t\t\t\`, evtID, ordNo)
\t\t\tif err != nil { return }
\t\t\tif aff, _ := res.RowsAffected(); aff == 1 {
\t\t\t\t_, _ = tx.ExecContext(ctx, "UPDATE orders SET status = 1 WHERE order_no = ? AND status = 0", ordNo)
\t\t\t}
\t\t\t_ = tx.Commit()
\t\t}(i)
\t}
\twg.Wait()
\tfmt.Println("16 次并发重复支付回调已收口为 4 条幂等记录，4 笔订单安全推进为已支付！")
\treturn nil`,
    challenge: `\t// 故障复现：payment_webhooks 没建唯一索引，16 个并发回调走「先 SELECT 判重再 INSERT」，导致同一事件重复入库多条！
\t// 请添加 UNIQUE KEY uk_event_id (event_id) 并改用 INSERT ... AS new_row ON DUPLICATE KEY UPDATE。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE payment_webhooks (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tevent_id VARCHAR(64) NOT NULL,
\t\t\torder_no CHAR(36) CHARACTER SET ascii NOT NULL DEFAULT '',
\t\t\tpayload VARCHAR(128) NOT NULL,
\t\t\tseen_count INT UNSIGNED NOT NULL DEFAULT 1
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tINSERT INTO orders(order_no, user_id, status, total_cents) VALUES
\t\t\t('ORD-PAY-1', 11, 0, 29900), ('ORD-PAY-2', 12, 0, 29900),
\t\t\t('ORD-PAY-3', 13, 0, 29900), ('ORD-PAY-4', 14, 0, 29900);
\t\`)
\tif err != nil { return err }

\tvar wg sync.WaitGroup
\tfor i := 0; i < 16; i++ {
\t\twg.Add(1)
\t\tgo func(idx int) {
\t\t\tdefer wg.Done()
\t\t\tordNo := fmt.Sprintf("ORD-PAY-%d", idx%4+1)
\t\t\tevtID := fmt.Sprintf("evt-pay-%d", idx%4+1)
\t\t\t// Bug: 查与插分离，并发窗口内同时看到 0 并重复插入！
\t\t\tvar cnt int
\t\t\t_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM payment_webhooks WHERE event_id = ?", evtID).Scan(&cnt)
\t\t\tif cnt == 0 {
\t\t\t\t_, _ = db.ExecContext(ctx, "INSERT INTO payment_webhooks(event_id, order_no, payload, seen_count) VALUES (?, ?, 'paid:29900', 1)", evtID, ordNo)
\t\t\t\t_, _ = db.ExecContext(ctx, "UPDATE orders SET status = 1 WHERE order_no = ? AND status = 0", ordNo)
\t\t\t} else {
\t\t\t\t_, _ = db.ExecContext(ctx, "UPDATE payment_webhooks SET seen_count = seen_count + 1 WHERE event_id = ?", evtID)
\t\t\t}
\t\t}(i)
\t}
\twg.Wait()
\tfmt.Println("当前并发回调处理完成，请查看下方重复行数验收。")
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE payment_webhooks (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tevent_id VARCHAR(64) NOT NULL,
\t\t\torder_no CHAR(36) CHARACTER SET ascii NOT NULL DEFAULT '',
\t\t\tpayload VARCHAR(128) NOT NULL,
\t\t\tseen_count INT UNSIGNED NOT NULL DEFAULT 1,
\t\t\tUNIQUE KEY uk_event_id (event_id)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tINSERT INTO orders(order_no, user_id, status, total_cents) VALUES
\t\t\t('ORD-PAY-1', 11, 0, 29900), ('ORD-PAY-2', 12, 0, 29900),
\t\t\t('ORD-PAY-3', 13, 0, 29900), ('ORD-PAY-4', 14, 0, 29900);
\t\`)
\tif err != nil { return err }

\tvar wg sync.WaitGroup
\tfor i := 0; i < 16; i++ {
\t\twg.Add(1)
\t\tgo func(idx int) {
\t\t\tdefer wg.Done()
\t\t\tordNo := fmt.Sprintf("ORD-PAY-%d", idx%4+1)
\t\t\tevtID := fmt.Sprintf("evt-pay-%d", idx%4+1)
\t\t\ttx, err := db.BeginTx(ctx, nil)
\t\t\tif err != nil { return }
\t\t\tdefer tx.Rollback()
\t\t\tres, err := tx.ExecContext(ctx, \`
\t\t\t\tINSERT INTO payment_webhooks (event_id, order_no, payload, seen_count)
\t\t\t\tVALUES (?, ?, 'paid:29900', 1) AS new_row
\t\t\t\tON DUPLICATE KEY UPDATE
\t\t\t\t\tpayload = new_row.payload,
\t\t\t\t\tseen_count = payment_webhooks.seen_count + 1
\t\t\t\`, evtID, ordNo)
\t\t\tif err != nil { return }
\t\t\tif aff, _ := res.RowsAffected(); aff == 1 {
\t\t\t\t_, _ = tx.ExecContext(ctx, "UPDATE orders SET status = 1 WHERE order_no = ? AND status = 0", ordNo)
\t\t\t}
\t\t\t_ = tx.Commit()
\t\t}(i)
\t}
\twg.Wait()
\tfmt.Println("修复完成：UNIQUE + 原子 Upsert 保证严格幂等。")
\treturn nil`,
    verify: `var totalRows, sumSeen, hasUk, paidOrders int
_ = db.QueryRowContext(ctx, "SELECT COUNT(*), COALESCE(SUM(seen_count), 0) FROM payment_webhooks").Scan(&totalRows, &sumSeen)
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA='lab' AND TABLE_NAME='payment_webhooks' AND COLUMN_NAME='event_id' AND NON_UNIQUE=0").Scan(&hasUk)
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM orders WHERE status = 1").Scan(&paidOrders)
expect("已为 payment_webhooks.event_id 建立唯一索引", hasUk >= 1, fmt.Sprintf("unique_idx=%d", hasUk))
expect("16 次并发重复回调严格收口为 4 条唯一事件且累计次数=16", totalRows == 4 && sumSeen == 16, fmt.Sprintf("rows=%d sum_seen=%d", totalRows, sumSeen))
expect("4 笔待支付订单精准推进为已支付 (status=1)", paidOrders == 4, fmt.Sprintf("paid_orders=%d", paidOrders))`,
    task: '为 `payment_webhooks.event_id` 建唯一索引 `uk_event_id`，并用单条 `INSERT ... AS new_row ON DUPLICATE KEY UPDATE` 替代「先查后插」，确保 16 次并发回调收口为 4 条（`SUM(seen_count)==16`）且 4 笔 `orders` 精准标记为已支付。',
    hints: [
      '建表时加上 `UNIQUE KEY uk_event_id (event_id)`。',
      '删掉 `SELECT COUNT(*)` 判断分支，直接用 `INSERT ... AS new_row ON DUPLICATE KEY UPDATE seen_count = payment_webhooks.seen_count + 1`。'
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
  },
  {
    id: 'db-mvcc-isolation',
    module: '04 · 交易订单域建模、快照与 MVCC 并发',
    tag: 'MVCC · ReadView',
    shortTitle: 'Day 51：运营调价 vs 核对快照（MVCC 实测）',
    title: '一边改价一边查货架不卡顿？skus 版本链与 RC / RR 实测',
    minutes: 25,
    kind: '真实实验',
    goal: '直接在商城 `skus` 表上用并发事务实测运营后台改价与财务毛利核对的读写隔离，用「Git 提交链 + 拍照清单」吃透 Undo 版本链与 `READ COMMITTED` vs `REPEATABLE READ` 下 ReadView 生成时机的本质差异！',
    scenario: {
      title: '【小欢甄选 Day 51】毛利核对事务前后两次读同一款 SKU 价格，算出来竟然不一样！',
      problem: '运营在后台给 `skus` 调价（29900 分 → 35900 分），同时财务核对事务在跑毛利计算。因为连接误设了 `READ COMMITTED`，同一个核对事务中途再次查询同一个 SKU，竟读出了运营刚提交的新价，前后口径对不上！',
      impact: '如果不清楚 `READ COMMITTED` 与 `REPEATABLE READ` 下 ReadView（快照拍照）的生成时机，就无法控制并发读一致性，更分不清什么时候走“快照读”、什么时候走“当前读”。'
    },
    deliverable: {
      inherited: '已建成 11 张表（直接复用 `skus` 表实测并发调价与快照读）',
      items: [
        { action: 'service', target: 'verifySKUPriceSnapshot', detail: 'Go 服务：对比 RC 与 RR 下的 ReadView 行为并修复核对事务隔离级别' }
      ],
      serviceOutput: 'AuditService.CheckPriceSnapshotConsistency()：同一事务内多次快照读价格严格一致',
      verificationGoal: '核对事务内前后两次读价格均严格为 29900 分，提交后新事务读到最新价 35900 分',
      mallTables: ['spus', 'skus', 'categories', 'category_mappings', 'shelves', 'shelf_items', 'spu_drafts', 'spu_details', 'orders', 'order_items', 'payment_webhooks']
    },
    commands: [
      { cmd: 'SET TRANSACTION ISOLATION LEVEL READ COMMITTED', desc: '设置下一事务为读已提交（每条 SELECT 重新拍 ReadView）' },
      { cmd: 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ', desc: 'MySQL InnoDB 默认级别（事务首条快照读复用同一 ReadView）' },
      { cmd: 'SELECT @@transaction_isolation', desc: '查询当前会话隔离级别' }
    ],
    body: `### 承接第 16 节：为什么运营在后台调价，C 端买家 \`SELECT\` 逛货架不会被锁住？

如果数据库每次修改一行就要彻底堵死所有读操作，电商网站早卡死了。MySQL InnoDB 靠 **MVCC（多版本并发控制）** 实现了“**读写互不阻塞**”——而核心武器就两样东西：**行记录背后的 Undo 版本链** + **查询瞬间的 ReadView 拍照清单**！

---

### 1. 图解底层：一行商品在内存与磁盘里到底存了什么？

当运营把 SKU \`1001\` 的价格从 \`29900\` 改成 \`35900\` 时（假设老事务 ID=100，运营新事务 ID=102），InnoDB 并不是粗暴地把老价格擦掉，而是在这行记录上悄悄维护了两个隐藏列：**\`DB_TRX_ID\`（谁最后改的我）** 和 **\`DB_ROLL_PTR\`（回滚指针）**：

\`\`\`text
[最新聚簇索引行]  id=1001 | price=35900 | DB_TRX_ID=102 | DB_ROLL_PTR ──┐
                                                                      ▼
[Undo Log 旧版本] id=1001 | price=29900 | DB_TRX_ID=100 | DB_ROLL_PTR ──▶ ...
\`\`\`

就像 Git 提交链条一样，改价留着最新版 \`35900\`，把旧版 \`29900\` 串进 Undo 版本链挂在后面！

---

### 2. 财务查账怎么从这条链条里挑出该看的版本？ReadView 拍照规则

假设核对事务（事务 ID=101）执行普通 \`SELECT\`（行话叫**快照读**）时，InnoDB 给当前数据库活跃状态拍了一张 **ReadView 快照清单**（比如记录下：此刻还在运行没提交的活跃事务集合 \`m_ids = [101, 102]\`，下一个待分配号 \`max_trx_id = 103\`）。

然后顺着最新版本往下对比 \`DB_TRX_ID\`：
1. 看到最新版是 \`102\` 改的：**\`102\` 在我的未提交清单 \`m_ids\` 里（或者 \`>= 103\` 是拍照后才开的）→ 不可见！** 于是顺着 \`DB_ROLL_PTR\` 往回翻一格；
2. 翻到旧版是 \`100\` 改的：**\`100\` 小于最小活跃号 \`101\`（说明拍照前早已提交）→ 可见！直接返回旧价 \`29900\`！**

---

### 3. RC vs RR 的本质差距，用同一场并发实验一次分清！

| 时间线步骤 | READ COMMITTED（RC 读已提交） | REPEATABLE READ（RR 可重复读，MySQL 默认） |
| --- | --- | --- |
| **t1**：核对事务首次 \`SELECT price\`（此时运营尚未提交） | 拍第 1 张 ReadView → 读出 **\`29900\`** | 拍第 1 张 ReadView → 读出 **\`29900\`** |
| **t2**：运营事务把价格改成 \`35900\` 并 **\`COMMIT\`** | — | — |
| **t3**：同一个核对事务再次 \`SELECT price\` | **重拍一张新 ReadView**（102 已不在未提交列表！）→ 读出 **\`35900\`**（前后两次读不一样！） | **直接复用 t1 的老 ReadView**（102 依然不在它的“历史可见列表”内）→ 始终读出 **\`29900\`**（前后一致！） |

*(重要区分：普通 \`SELECT\` 是无锁**快照读**；而 \`UPDATE\`、\`DELETE\`、\`SELECT ... FOR UPDATE\` 是**当前读（Current Read）**，它们绝不看历史照片，永远拿锁直接读最新的已提交版本！还要注意：\`START TRANSACTION\` 默认在第一条 \`SELECT\` 才拍照，若要 \`BEGIN\` 瞬间立刻定格拍照，要用 \`START TRANSACTION WITH CONSISTENT SNAPSHOT\`。)*

> **下一步演进预告**：开了 \`REPEATABLE READ\` 就万事大吉了吗？**第 18 节（Day 53）** 我们直接在 \`shelves + shelf_items\` 上亲手引爆一个 RR 也拦不住的故障——两名运营同时下架爆款导致的 **Write Skew 写偏斜**！`,
    pitfalls: [
      {
        wrong: '以为执行 `BEGIN` 的瞬间就已经创建了 RR 快照。',
        right: '默认 `START TRANSACTION` 直到**第一条普通 `SELECT`** 执行时才生成 ReadView！想开事务立即锁快照必须用 `START TRANSACTION WITH CONSISTENT SNAPSHOT`。'
      },
      {
        wrong: '把 PostgreSQL 和 MySQL 的默认隔离级别记反。',
        right: 'MySQL InnoDB 默认是 **REPEATABLE READ**；PostgreSQL 默认是 **READ COMMITTED**！跨库务必显式声明。'
      }
    ],
    comparison: [
      { name: 'READ COMMITTED (RC)', strength: '无间隙锁（显著减少死锁）、实时看到最新提交价', cost: '同一事务内多次 SELECT 结果可能不一致' },
      { name: 'REPEATABLE READ (RR)', strength: '同一事务内多次报表/对账快照严格一致', cost: '引入 Gap/Next-Key 锁增大锁范围与死锁概率' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · InnoDB Multi-Versioning (MVCC)', note: '官方详解 DB_TRX_ID、DB_ROLL_PTR 与 Undo 版本链', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-multi-versioning.html' },
      { title: 'MySQL 8.4 Manual · Transaction Isolation Levels', note: 'RC、RR、Consistent Nonlocking Read 官方定义', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-transaction-isolation-levels.html' }
    ],
    baseSchema: BASE_SCHEMA_AFTER_L16,
    example: `\t// 直接使用继承的 skus 表录入 SKU 1001（29900 分）
\t_, err := db.ExecContext(ctx, \`
\t\tINSERT INTO skus(id, spu_id, backend_cat_id, sku_code, price_cents, stock) VALUES (1001, 101, 102, 'SKU-EAR-PRO', 29900, 50);
\t\tCREATE TABLE mvcc_report (mode VARCHAR(16) PRIMARY KEY, first_read INT NOT NULL, second_read INT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\tmeasure := func(mode string, level sql.IsolationLevel, targetPrice int) error {
\t\ttxA, err := db.BeginTx(ctx, &sql.TxOptions{Isolation: level})
\t\tif err != nil { return err }
\t\tdefer txA.Rollback()

\t\tvar p1, p2 int
\t\tif err := txA.QueryRowContext(ctx, "SELECT price_cents FROM skus WHERE id = 1001").Scan(&p1); err != nil { return err }

\t\ttxOps, err := db.BeginTx(ctx, nil)
\t\tif err != nil { return err }
\t\tif _, err := txOps.ExecContext(ctx, "UPDATE skus SET price_cents = ? WHERE id = 1001", targetPrice); err != nil { _ = txOps.Rollback(); return err }
\t\tif err := txOps.Commit(); err != nil { return err }

\t\tif err := txA.QueryRowContext(ctx, "SELECT price_cents FROM skus WHERE id = 1001").Scan(&p2); err != nil { return err }
\t\tif err := txA.Commit(); err != nil { return err }

\t\tfmt.Printf("[%s] 核对首次读价=%d -> 运营调价为 %d -> 核对二次读价=%d\\n", mode, p1, targetPrice, p2)
\t\t_, err = db.ExecContext(ctx, "INSERT INTO mvcc_report VALUES (?, ?, ?)", mode, p1, p2)
\t\treturn err
\t}

\tif err := measure("RC", sql.LevelReadCommitted, 35900); err != nil { return err }
\tif err := measure("RR", sql.LevelRepeatableRead, 39900); err != nil { return err }
\treturn nil`,
    challenge: `\t// 故障复现：毛利核对事务 txAudit 需要在同一事务内前后两次读取 skus(id=1001) 价格（29900 分），
\t// 期间运营后台 txOps 把价格调高到 35900 分并提交。目前 txAudit 错误使用了 LevelReadCommitted，导致前后读价分裂！
\t// 请修复 txAudit 的隔离级别为 sql.LevelRepeatableRead。
\t_, err := db.ExecContext(ctx, \`
\t\tINSERT INTO skus(id, spu_id, backend_cat_id, sku_code, price_cents, stock) VALUES (1001, 101, 102, 'SKU-EAR-PRO', 29900, 50);
\t\tCREATE TABLE audit_snapshot (id INT PRIMARY KEY, first_read INT NOT NULL, second_read INT NOT NULL, after_commit INT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\t// Bug: 使用了 LevelReadCommitted，运营中途调价提交会导致不可重复读！
\ttxAudit, err := db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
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
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tINSERT INTO skus(id, spu_id, backend_cat_id, sku_code, price_cents, stock) VALUES (1001, 101, 102, 'SKU-EAR-PRO', 29900, 50);
\t\tCREATE TABLE audit_snapshot (id INT PRIMARY KEY, first_read INT NOT NULL, second_read INT NOT NULL, after_commit INT NOT NULL) ENGINE=InnoDB;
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
    task: '修复价格核对事务 `txAudit` 的隔离级别为 `sql.LevelRepeatableRead`，确保运营并发调价提交期间，核对事务内两次快照读严格一致（29900 == 29900），提交后再查看到最新价格 35900。',
    hints: [
      '把 `sql.LevelReadCommitted` 改为 `sql.LevelRepeatableRead`。',
      '`txAudit` 的首次 `SELECT` 必须在 `txOps` 提交前执行以建立冻结的 ReadView。'
    ],
    question: '在 MySQL `REPEATABLE READ` 下，事务 A 执行 `START TRANSACTION` 后还没做任何 `SELECT`，此时运营事务 B 把 SKU 价格更新为 39900 并提交，随后事务 A 才执行第一条 `SELECT`，A 会读到什么？',
    options: [
      '读到旧价，因为 `START TRANSACTION` 时快照就锁定了',
      '读到 39900，因为默认 `START TRANSACTION` 延迟到第一条普通 `SELECT` 才生成 ReadView',
      '直接报错锁定超时',
      '读到 NULL'
    ],
    answer: 1,
    explanation: 'InnoDB 默认采用延迟创建 ReadView 策略；只有在第一条一致非锁定读发生时才拍快照。若需开启事务瞬间锁定快照，必须写 `START TRANSACTION WITH CONSISTENT SNAPSHOT`。',
    source: 'MySQL 8.4 Reference Manual - MVCC & Isolation Levels'
  },
  {
    id: 'db-lost-update-writesew',
    module: '04 · 交易订单域建模、快照与 MVCC 并发',
    tag: '写偏斜 · Write Skew',
    shortTitle: 'Day 53：货架并发下架导致的 Write Skew',
    title: 'REPEATABLE READ 也挡不住的货架开天窗：shelf_items 并发 Write Skew 与锁父表',
    minutes: 25,
    kind: '真实实验',
    goal: '直接在商城 `shelves` + `shelf_items` 上用真实多 goroutine 在 `REPEATABLE READ` 下复现「首页主推货架至少保留 1 款在售品，两位运营却同时下架成功导致首页变空」的 Write Skew 故障，并用当前读加锁（或锁父表 `shelves`）修复！',
    scenario: {
      title: '【小欢甄选 Day 53】明明开了 REPEATABLE READ，两名运营同时下架各自商品，首页货架竟然变 0 款开天窗！',
      problem: '运营铁律：首页主推货架（`shelves.id=1`）任何时刻至少保留 1 款在售商品！此时 `shelf_items` 只剩 2 款（id=1 耳机、id=2 键盘）。运营 A 和 B 同时下架自己那款，各自在 RR 下普通 `SELECT COUNT(*)` 都读到 `2 >= 2`，随后各自 `UPDATE` 不同主键行提交——首页变 0 款！',
      impact: '快照隔离（InnoDB RR）只防改同一行的写-写冲突，完全防不住「读同一批行、各改不同行」的跨行不变式（Write Skew 写偏斜）！必须用 `FOR UPDATE` 或物化锁父行 `shelves(id=1)`！'
    },
    deliverable: {
      inherited: '已建成 11 张表（直接操作 `shelves` 与 `shelf_items`）',
      items: [
        { action: 'service', target: 'takeItemOfflineSafe', detail: 'Go 服务：用 ORDER BY id FOR UPDATE（或锁父行 shelves）将下架校验纳入串行临界区' }
      ],
      serviceOutput: 'ShelfService.TakeItemOfflineSafe(shelfID, itemID)：并发下架严格守住首页至少 1 款在售底线',
      verificationGoal: '两位运营并发下架时严格只成功 1 人，shelf_items 剩余在售数 == 1',
      mallTables: ['spus', 'skus', 'categories', 'category_mappings', 'shelves', 'shelf_items', 'spu_drafts', 'spu_details', 'orders', 'order_items', 'payment_webhooks']
    },
    commands: [
      { cmd: 'SELECT id FROM shelves WHERE id = 1 FOR UPDATE', desc: '物化锁父行（Materializing Conflicts）：锁单行序列化整个货架的下架判断' },
      { cmd: 'SELECT id FROM shelf_items WHERE shelf_id = 1 AND on_sale = 1 ORDER BY id FOR UPDATE', desc: '将快照读升级为有序当前读排他锁' },
      { cmd: 'UPDATE skus SET stock = stock - 1 WHERE id = 1 AND stock >= 1', desc: '单行丢失更新的最简解法：把判断下推到原子 UPDATE' }
    ],
    body: `### 承接第 17 节：为什么默认 \`REPEATABLE READ\` 挡不住货架「写偏斜（Write Skew）」？

很多开发有个错觉：“只要用了 MySQL 默认的 \`REPEATABLE READ\` 隔离级别，所有并发业务规则就绝对安全了。”——其实远不是这样！

用我们建好的 **\`shelves\`（货架）+ \`shelf_items\`（坑位商品）** 复现一条极隐蔽的事故：规定**首页货架（\`shelf_id=1\`）任何时候至少保留 1 款在售商品**。此时表里还剩最后 2 款在售商品：\`item_id=1\`（耳机）和 \`item_id=2\`（键盘）。

---

### 1. 按时间线一步步看：两个事务各自合法，合起来却闯下大祸！

| 时刻 | 运营 A（准备下架 \`item_id=1\`） | 运营 B（准备下架 \`item_id=2\`） | 数据库实际状态 |
| --- | --- | --- | --- |
| **t1** | 开启 RR 事务，普通 \`SELECT COUNT(*) FROM shelf_items WHERE shelf_id=1 AND on_sale=1\` → 快照读**不加锁**，看到还剩 **\`2\`** 款（\`>= 2\`，觉得安全！） | 开启 RR 事务，同一句普通 \`SELECT COUNT(*)\` → 快照读也**不加锁**，看到还剩 **\`2\`** 款（也觉得安全！） | 2 款在售 |
| **t2** | 执行 \`UPDATE shelf_items SET on_sale=0 WHERE id=1\`（**锁定第 1 行**）→ \`COMMIT\` | — | 第 1 款下架 |
| **t3** | — | 执行 \`UPDATE shelf_items SET on_sale=0 WHERE id=2\`（**锁定第 2 行**，**和行 1 毫不冲突！**）→ \`COMMIT\` | **全部归零，首页开天窗！** |

**看懂为什么 RR 拦不住了吗？**
InnoDB 行锁只拦截**“两个人同时改同一行”**；而这里运营 A 改的是**第 1 行**，运营 B 改的是**第 2 行**，互不碰面！因为各自开头都用**不加锁的普通 \`SELECT\`** 看了全局总数，造成“读同一批前提，分别写不同目标行”的 **Write Skew（写偏斜）**！

---

### 2. 怎么彻底根治？（两种生产解法，第 2 种最优雅）

1. **当前读加排他锁（\`ORDER BY id FOR UPDATE\`）**：
   把开头检查改成 \`SELECT id FROM shelf_items WHERE shelf_id=1 AND on_sale=1 ORDER BY id FOR UPDATE\`！运营 A 读的瞬间就把现有在售行全部锁住，运营 B 必须阻塞等待 A 提交后再拿最新结果（只剩 1 款 → 主动拒绝下架！）。*(记得锁多行务必加 \`ORDER BY id\` 防死锁。)*
2. **物化锁父实体行（Materializing Conflicts — 利用我们前面建好的 \`shelves\` 表！）**：
   如果在 \`shelf_items\` 锁多行容易产生范围锁/间隙锁冲突，更聪明的做法是在检查之前，**先锁死父表 \`shelves\` 里那唯一的 1 行货架总控记录**：
   \`\`\`sql
   SELECT id FROM shelves WHERE id = 1 FOR UPDATE;
   \`\`\`
   所有想修改 1 号货架在售状态的事务，必须先排队抢 \`shelves(id=1)\` 这一把单行主键锁，既把并发校验彻底串行化，又**彻底消除了多行范围锁死锁**！

> **下一步演进预告**：理解了 MVCC 快照和锁边界，还有一个潜伏更深的杀手：**如果一个“只查不改”的只读报表事务忘了提交，挂在那里 3 小时，为什么能把全库所有业务拖垮？** 第 19 节（Day 55）我们用 \`INNODB_TRX\` 亲手抓出这个隐形杀手！`,
    pitfalls: [
      {
        wrong: '迷信 `REPEATABLE READ` 等于串行化安全，用「普通 SELECT + UPDATE」保护跨行约束。',
        right: '任何「先读多行再决定改其中一行」的逻辑，普通 `SELECT` 没加锁在 RR 下照样存在 Write Skew！'
      },
      {
        wrong: '锁定多行 `shelf_items` 时忘记加 `ORDER BY id`。',
        right: '锁多行必须按主键升序，或直接锁父行 `shelves(id=1)` 以消除死锁。'
      }
    ],
    comparison: [
      { name: '普通 SELECT + UPDATE', strength: '读不加锁', cost: '彻底暴露在 Write Skew 写偏斜风险下' },
      { name: 'SELECT ... FOR UPDATE', strength: '强迫校验串行化，100% 守住跨行约束', cost: '冲突事务需短暂排队' },
      { name: '锁父表 shelves(id=1) FOR UPDATE', strength: '只锁单行主键，彻底避开范围间隙锁死锁', cost: '依赖存在父实体表（本商城已建好 shelves！）' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · Locking Reads (FOR UPDATE)', note: '官方详解快照读与锁定读的本质差异', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-locking-reads.html' }
    ],
    baseSchema: BASE_SCHEMA_AFTER_L16,
    imports: ['sync'],
    example: `\t// 使用继承的 shelves + shelf_items 表填入 1 个首页货架与 2 款在售商品
\t_, err := db.ExecContext(ctx, \`
\t\tINSERT INTO shelves(id, shelf_code, name, visible) VALUES (1, 'home_featured', '首页精选', 1);
\t\tINSERT INTO shelf_items(id, shelf_id, spu_id, sort_weight, on_sale) VALUES (1, 1, 101, 100, 1), (2, 1, 102, 90, 1);
\t\`)
\tif err != nil { return err }

\ttakeOffline := func(itemID int) (bool, error) {
\t\ttx, err := db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead})
\t\tif err != nil { return false, err }
\t\tdefer tx.Rollback()

\t\t// 关键：使用 FOR UPDATE 当前读锁住该货架全部在售项，阻止并发 Write Skew！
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
\tfmt.Printf("货架并发下架结果 -> item1=%v, item2=%v（严格只允许下架 1 款！）\\n", results[0], results[1])
\treturn nil`,
    challenge: `\t// 故障复现：首页货架(shelf_id=1)仅剩 2 款在售品，规则要求至少保留 1 款在售。
\t// 两位运营并发下架各自商品，普通 SELECT COUNT(*) 快照读让两人同时看到 2 款在售，
\t// 在 REPEATABLE READ 下双双下架成功，导致首页货架变空开天窗（Write Skew）！
\t// 请将快照读升级为 ORDER BY id FOR UPDATE 当前读（并移除人为同步屏障）。
\t_, err := db.ExecContext(ctx, \`
\t\tINSERT INTO shelves(id, shelf_code, name, visible) VALUES (1, 'home_featured', '首页精选', 1);
\t\tINSERT INTO shelf_items(id, shelf_id, spu_id, sort_weight, on_sale) VALUES (1, 1, 101, 100, 1), (2, 1, 102, 90, 1);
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
\tfmt.Printf("当前下架结果 -> item1=%v, item2=%v（若均为 true 则首页开天窗变空！）\\n", results[0], results[1])
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tINSERT INTO shelves(id, shelf_code, name, visible) VALUES (1, 'home_featured', '首页精选', 1);
\t\tINSERT INTO shelf_items(id, shelf_id, spu_id, sort_weight, on_sale) VALUES (1, 1, 101, 100, 1), (2, 1, 102, 90, 1);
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
\tfmt.Printf("修复后下架结果 -> item1=%v, item2=%v\\n", results[0], results[1])
\treturn nil`,
    verify: `var remaining int
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM shelf_items WHERE shelf_id = 1 AND on_sale = 1").Scan(&remaining)
expect("首页主推货架严格保留 1 款在售商品（杜绝 Write Skew 导致开天窗变 0）", remaining == 1, fmt.Sprintf("on_sale_remaining=%d", remaining))`,
    task: '移除人为同步通道，将 `takeOffline` 中的普通快照读升级为带 `ORDER BY id FOR UPDATE` 的当前读（或锁父表 `shelves(id=1) FOR UPDATE`），确保并发下架时严格只放行 1 人。',
    hints: [
      '改用 `SELECT id FROM shelf_items WHERE shelf_id = 1 AND on_sale = 1 ORDER BY id FOR UPDATE` 统计真实在售数，读完立刻 `rows.Close()`。',
      '删掉原故障复现中阻塞对齐的 `ready` / `goAhead` 通道，否则被锁阻塞的协程会导致主协程永久卡死。'
    ],
    question: '为什么在 `REPEATABLE READ` 下，两个并发事务各自读取同一货架的在售商品数，然后分别下架**不同主键**的商品，依然会击穿“至少留 1 款”的约束？',
    options: [
      'InnoDB 的 REPEATABLE READ 存在 Bug 没实现 MVCC',
      '普通 SELECT 是不加锁的快照读，而两个 UPDATE 修改的是不同行互不产生行锁冲突，从而引发 Write Skew（写偏斜）',
      '因为 MySQL 事务不支持 WHERE 子句',
      '只有当货架超过 100 万款商品时才会发生'
    ],
    answer: 1,
    explanation: 'Write Skew 是快照隔离的固有边界：只防同行写-写冲突，不防不同行的读-写交叉依赖。必须用 `FOR UPDATE` 或锁父行 `shelves(id=1)` 解决。',
    source: 'MySQL 8.4 Reference Manual - Locking Reads'
  },
  {
    id: 'db-long-tx-purge',
    module: '04 · 交易订单域建模、快照与 MVCC 并发',
    tag: '长事务 · Undo 膨胀',
    shortTitle: 'Day 55：长事务、Undo 堆积与 Purge 阻塞',
    title: '一个忘提交的导出长事务，如何把全库 Undo 与商城查询拖死？',
    minutes: 18,
    kind: '真实实验',
    goal: '把 MVCC ReadView 与 Undo 回收串联起来：在 `orders` + `skus` 上复现“导表只读事务忘关闭 + 写事务内夹带外部 HTTP 休眠”拖死全库的事故，掌握用 `INNODB_TRX` 与 `innodb_undo_log_truncate` 监控治理长事务！',
    scenario: {
      title: '【小欢甄选 Day 55】货架与订单报表导出忘了 Commit，2 小时后全站下单和查库存全线变慢！',
      problem: '导出接口先 `db.BeginTx()` 查了一批订单与 SKU，之后去调慢吞吞的外部文件上传，甚至早退忘了 `Commit/Rollback`。虽然它只读不写、没持行锁，全站高频更新表却越来越慢！',
      impact: '只要这个 2 小时前的 ReadView 没关，InnoDB 的清理工（Purge 线程）就绝不敢删掉全库这 2 小时内的任何旧 Undo 版本！History List 飙到百万级，普通查询被迫遍历极长版本链！'
    },
    deliverable: {
      inherited: '已建成 11 张表（直接排查 `skus` 与 `orders` 上的活跃事务）',
      items: [
        { action: 'service', target: 'exportAndDeductClean', detail: 'Go 服务：关闭只读快照事务 ReadView，并将外部耗时完全移出事务边界' }
      ],
      serviceOutput: 'OrderService.ExportOrdersSafely()：事务窗口 < 100ms、提交后 INNODB_TRX 零悬挂',
      verificationGoal: 'skus.stock 扣减正确，INNODB_TRX 活跃长事务数为 0，写事务持有时长 < 100ms',
      mallTables: ['spus', 'skus', 'categories', 'category_mappings', 'shelves', 'shelf_items', 'spu_drafts', 'spu_details', 'orders', 'order_items', 'payment_webhooks']
    },
    commands: [
      { cmd: 'SELECT trx_id, trx_mysql_thread_id, trx_state, trx_started FROM information_schema.INNODB_TRX WHERE trx_mysql_thread_id > 0', desc: '实时排查应用会话（过滤 tid=0 内核系统线程）正在挂起的长事务' },
      { cmd: 'SHOW ENGINE INNODB STATUS', desc: '查看 TRANSACTIONS 段的 History list length（Undo 堆积核心指标）' },
      { cmd: "SHOW VARIABLES LIKE 'innodb_undo_log_truncate'", desc: '自有服务器确认开启独立 Undo 表空间自动收缩（默认 ON）' },
      { cmd: 'SET SESSION max_execution_time = 5000', desc: '为单条只读报表 SQL 设置执行超时保护（毫秒）' }
    ],
    body: `### 承接第 18 节：一个只读不写的导出长事务，怎么能把整库所有业务拖死？

第 17 节我们刚学了 MVCC 的版本链和 ReadView。现在想象一个真实上线事故：某个运营报表导出脚本开了一个事务 \`db.BeginTx()\`，只查了一条 \`SELECT\` 就忘记 \`Commit()\` / \`Rollback()\`（或者把耗时几秒的外部 HTTP/上传塞在了事务里面）。

**它没有写任何行、也没有加任何行锁——那为什么两小时后全站下单、改库存甚至普通查询全变慢了？**

---

### 1. 串联第 17 节原理：Purge 垃圾清理工的“水位线闸门”

还记得第 17 节的 **Undo 版本链** 吗？每当全站有人 \`UPDATE\` 或 \`DELETE\` 一行数据，旧版本就会放进 Undo 日志空间。平时 InnoDB 后台有个 **Purge 线程**（垃圾清理工），专门负责把没人再看的旧 Undo 版本删掉回收空间。

但 Purge 清理工动铲子前必须守一条铁律：**绝不能删掉“当前全库最老的那个活跃 ReadView”还能看得到的任何历史版本**！

\`\`\`text
[10:00] 导出脚本打开 txLeak 读了一条数据并忘记提交 → 死死拽着一个 10:00 的老 ReadView！
[10:00 ~ 12:00] 期间全站产生 500 万次下单、调价、扣库存修改 → 全部旧 Undo 版本被迫一直攒在链上！
  ├── History list length 飙升到几百万，Undo 表空间暴涨几十 GB；
  └── 连其它无关表的普通查询都要顺着越来越长的 Undo 链条回溯，全站响应断崖跌落！
\`\`\`
*(顺手对比 PostgreSQL：长事务挂起还会直接阻止 **\`VACUUM\`** 回收死元组，导致主堆表与索引永久性物理膨胀 Table Bloat！)*

---

### 2. Go 开发事务边界 & 自有服务器巡检三条铁律

1. **绝不在 DB 事务内调用外部 HTTP / RPC / 文件上传或 \`time.Sleep\`**：所有外部准备和校验先放在 \`db.BeginTx\` 之前算完，事务内只做毫秒级纯 SQL 读写就立刻 \`Commit\`（本节实验把 250ms 休眠移出事务后，持有时长直接降到 1~2ms！）；
2. **只读事务也要随手 \`Commit()\` / \`defer tx.Rollback()\`**：早退 return 忘关闭，ReadView 和数据库连接池连接就一起泄掉了；
3. **线上抓凶手 SQL 别忘了过滤内核线程**：巡检 \`information_schema.INNODB_TRX\` 时一定要加 **\`WHERE trx_mysql_thread_id > 0\`** 排除 InnoDB 内部 \`tid=0\` 系统后台线程，再按时长抓出卡住业务的长事务（同时 \`my.cnf\` 确保 \`innodb_undo_log_truncate = ON\` 允许收缩 Undo 空间）。

> **阶段 04 小结与预告**：至此交易订单域（\`orders\`、\`order_items\`、\`payment_webhooks\`）及 MVCC 并发控制全部通关，商城已建成 **11 张核心表**！接下来 **Day 60（阶段 05）** 商城迎来「爆款秒杀与高并发购物车」大考——用乐观锁 CAS 防秒杀超卖、给 \`skus\` 扩展预占库存与 \`stock_reservations\` + \`SKIP LOCKED\`、再根治多 SKU 购物车 AB-BA 死锁！`,
    pitfalls: [
      {
        wrong: '在 HTTP Handler 入口直接 `BeginTx`，把调支付网关、发短信全包进同一个事务。',
        right: '网络抖动 10 秒就会把连接池、行锁和 ReadView 全部锁死 10 秒！正确模式是「事务外调外部 → 短事务写库提交 → Outbox 异步通知」。'
      },
      {
        wrong: '以为只读报表事务没加写锁，挂着不提交没关系。',
        right: '只要执行过快照读，它的 ReadView 就会卡住全库 InnoDB 的 Purge 回收！'
      }
    ],
    comparison: [
      { name: 'InnoDB Undo Purge 阻塞', strength: 'MySQL 8 开启 innodb_undo_log_truncate 后，长事务结束可自动收缩 Undo', cost: '挂起期间 History List 暴涨，拖慢所有查询版本链回溯' },
      { name: 'PostgreSQL VACUUM 阻塞', strength: '回滚瞬间完成', cost: '长事务阻止 VACUUM 回收死元组，引发持久表/索引膨胀' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · InnoDB Purge Configuration', note: '官方详解 Purge 线程、Undo 回收与长事务影响', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-purge-configuration.html' },
      { title: 'MySQL 8.4 Manual · INFORMATION_SCHEMA.INNODB_TRX Table', note: '在线排查活跃长事务的核心系统视图', url: 'https://dev.mysql.com/doc/refman/8.4/en/information-schema-innodb-trx-table.html' }
    ],
    baseSchema: BASE_SCHEMA_AFTER_L16,
    imports: ['time'],
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tINSERT INTO skus(id, spu_id, backend_cat_id, sku_code, price_cents, stock) VALUES (1001, 101, 102, 'SKU-1001', 29900, 100);
\t\tCREATE TABLE trx_audit (phase VARCHAR(32) PRIMARY KEY, active_trx INT NOT NULL, elapsed_ms INT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\t// 正确示范：外部耗时放事务外，事务内只保留极短 SQL 并及时提交！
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
\t_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM information_schema.INNODB_TRX WHERE trx_mysql_thread_id > 0").Scan(&activeTrx)
\t_, err = db.ExecContext(ctx, "INSERT INTO trx_audit VALUES ('clean', ?, ?)", activeTrx, txMs)
\tfmt.Printf("总耗时=%dms, 事务仅持有=%dms, 提交后悬挂活跃事务=%d\\n", time.Since(start).Milliseconds(), txMs, activeTrx)
\treturn err`,
    challenge: `\t// 故障复现：
\t// 1) 在扣 skus 库存事务内休眠 250ms 模拟外部 HTTP，严重拉长事务与行锁窗口；
\t// 2) 开启了只读导出事务 txLeak 却忘记关闭，导致 INNODB_TRX 残留悬挂长事务卡死 Purge！
\t// 请重构：把外部耗时移出事务，并及时关闭只读事务（active_trx == 0 且 elapsed_ms < 100）。
\t_, err := db.ExecContext(ctx, \`
\t\tINSERT INTO skus(id, spu_id, backend_cat_id, sku_code, price_cents, stock) VALUES (1001, 101, 102, 'SKU-1001', 29900, 100);
\t\tCREATE TABLE trx_audit (phase VARCHAR(32) PRIMARY KEY, active_trx INT NOT NULL, elapsed_ms INT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\t// Bug 1: 只读事务开启并读了快照却忘关闭，卡死全库 Purge！
\ttxLeak, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tvar leakStock int
\t_ = txLeak.QueryRowContext(ctx, "SELECT stock FROM skus WHERE id = 1001").Scan(&leakStock)

\ttxStart := time.Now()
\ttx, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tdefer tx.Rollback()
\t// Bug 2: 事务内夹带耗时 250ms 外部调用！
\ttime.Sleep(250 * time.Millisecond)
\tif _, err := tx.ExecContext(ctx, "UPDATE skus SET stock = stock - 1 WHERE id = 1001"); err != nil { return err }
\tif err := tx.Commit(); err != nil { return err }
\ttxMs := int(time.Since(txStart).Milliseconds())

\tvar activeTrx int
\t_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM information_schema.INNODB_TRX WHERE trx_mysql_thread_id > 0").Scan(&activeTrx)
\t_, err = db.ExecContext(ctx, "INSERT INTO trx_audit VALUES ('clean', ?, ?)", activeTrx, txMs)
\tfmt.Printf("当前结果 -> 事务持有=%dms, 悬挂活跃长事务=%d\\n", txMs, activeTrx)
\treturn err`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tINSERT INTO skus(id, spu_id, backend_cat_id, sku_code, price_cents, stock) VALUES (1001, 101, 102, 'SKU-1001', 29900, 100);
\t\tCREATE TABLE trx_audit (phase VARCHAR(32) PRIMARY KEY, active_trx INT NOT NULL, elapsed_ms INT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\ttxRead, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tvar readStock int
\t_ = txRead.QueryRowContext(ctx, "SELECT stock FROM skus WHERE id = 1001").Scan(&readStock)
\t_ = txRead.Commit()

\ttime.Sleep(80 * time.Millisecond)

\ttxStart := time.Now()
\ttx, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tdefer tx.Rollback()
\tif _, err := tx.ExecContext(ctx, "UPDATE skus SET stock = stock - 1 WHERE id = 1001"); err != nil { return err }
\tif err := tx.Commit(); err != nil { return err }
\ttxMs := int(time.Since(txStart).Milliseconds())

\tvar activeTrx int
\t_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM information_schema.INNODB_TRX WHERE trx_mysql_thread_id > 0").Scan(&activeTrx)
\t_, err = db.ExecContext(ctx, "INSERT INTO trx_audit VALUES ('clean', ?, ?)", activeTrx, txMs)
\tfmt.Printf("修复后 -> 事务持有=%dms, 悬挂活跃事务=%d\\n", txMs, activeTrx)
\treturn err`,
    verify: `var stock, activeTrx, elapsedMs int
_ = db.QueryRowContext(ctx, "SELECT stock FROM skus WHERE id = 1001").Scan(&stock)
err := db.QueryRowContext(ctx, "SELECT active_trx, elapsed_ms FROM trx_audit WHERE phase = 'clean'").Scan(&activeTrx, &elapsedMs)
expect("SKU 1001 库存正确扣减为 99", stock == 99, fmt.Sprintf("stock=%d", stock))
expect("所有事务已关闭，INNODB_TRX 悬挂事务数为 0", err == nil && activeTrx == 0, fmt.Sprintf("active_trx=%d", activeTrx))
expect("外部耗时已移出事务，事务持有时间 < 100ms", err == nil && elapsedMs < 100, fmt.Sprintf("elapsed_ms=%d", elapsedMs))`,
    task: '把 `time.Sleep` 移出事务边界，并在只读查询后及时 `Commit/Rollback`，使 `skus.stock == 99`、`INNODB_TRX` 悬挂事务数为 0 且事务持有时长 `< 100ms`。',
    hints: [
      '在 `txLeak` 读完数据后立即 `txLeak.Commit()` 关闭它的 ReadView。',
      '把 `time.Sleep(...)` 移到 `db.BeginTx` 之前，保持事务内只执行轻量 SQL。'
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
