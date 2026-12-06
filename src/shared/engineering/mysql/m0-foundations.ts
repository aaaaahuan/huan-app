import type { LessonSeed } from '../course';
import {
  BASE_SCHEMA_AFTER_L01,
  BASE_SCHEMA_AFTER_L02,
  BASE_SCHEMA_AFTER_L03
} from './mall-schema';

export const mysqlModule0Foundations: LessonSeed[] = [
  {
    id: 'db-schema-types',
    module: '01 · 货架领域建模与 MVP 建表',
    tag: 'SPU/SKU · 类型规范',
    shortTitle: 'Day 1：SPU/SKU 建模与头两张表',
    title: '从 0 设计小欢甄选：为什么必须拆 SPU 与 SKU，建出头两张核心表？',
    minutes: 22,
    kind: '真实实验',
    goal: '迈出搭建「小欢甄选货架商城」的第一步：认识电商四大领域子域，完成展示层 `spus` 与交易层 `skus` 的 1:N 拆表建模，亲手验证 `FLOAT` 存钱的精度灾难，用 `DECIMAL` / `BIGINT` 存分与 `utf8mb4` 打下商城头两张规范基石表。',
    scenario: {
      title: '【小欢甄选 Day 1】商城刚起步，一款手机 4 色 × 3 容量改标题要改 12 行，财务对账每天还差几分钱！',
      problem: '初版方案图省事把所有信息塞进一张 `products` 大表：同一款「小欢甄选无线耳机 Pro」重复存了 12 行标题与详情；价格图省事用了 `FLOAT` 且允许 `NULL`。刚上线就爆出两连坑：① 改一次营销副标题漏改 2 行导致页面文案分裂；② 200 个 0.10/0.20 元营销 SKU 累加总额竟不是 30.00！',
      impact: '在 C 端货架体系中，**“展示概念（SPU）”与“交易库存单元（SKU）”混表会让维护瞬间失控**；而金额一旦选错浮点型，后续千万行数据时停机改字段类型的迁移代价更是灾难性的。'
    },
    deliverable: {
      inherited: '空数据库 `lab`（小欢甄选后端从 Day 1 起步）',
      items: [
        { action: 'add', target: 'spus 表 (V1)', detail: '展示层主表：承载标题、类目 ID、上架状态与初版 detail_html（后续第 8 节演进冷热拆表）' },
        { action: 'add', target: 'skus 表 (V1)', detail: '交易库存层：承载 uk_sku_code、DECIMAL(12,2) + BIGINT 存分、stock 与 on_sale' },
        { action: 'service', target: 'createProductWithSKUs', detail: 'Go 服务层方法：单事务创建 SPU 并批量写入多规格 SKU' }
      ],
      serviceOutput: 'CatalogRepo.CreateProductWithSKUs(title, skus)：支持 Emoji 标题与零误差定价入库',
      verificationGoal: '拆分 spus/skus，200 个 SKU 汇总金额严格等于 30.00 元 / 3000 分',
      mallTables: ['spus', 'skus']
    },
    commands: [
      { cmd: 'price_cents BIGINT UNSIGNED NOT NULL DEFAULT 0', desc: '金额首选整型存“分”：8 字节定长、运算快、绝对零精度误差' },
      { cmd: 'DECIMAL(12, 2) NOT NULL DEFAULT 0.00', desc: '定点数精确存元（12 位有效数字含 2 位小数），绝不用 FLOAT/DOUBLE 存钱' },
      { cmd: 'DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci', desc: '完整支持中文与 4 字节营销 Emoji（🔥/✨）的标准字符集' },
      { cmd: 'SHOW CREATE TABLE skus', desc: '查看 MySQL 补全后的真实建表 DDL、InnoDB 引擎与字符集' }
    ],
    body: `### 欢迎来到「小欢甄选」：用生产视角从 0 搭出 14 张电商核心表与 Go 服务

很多同学学 MySQL 时只记住了 \`CREATE TABLE\` 语法，一做真实项目还是不知道**“到底该建几张表、字段类型怎么选、高并发锁在哪里”**。这门课带你从 Day 1 一张白纸起步，沿着 **「遇业务新需求 / 遇线上瓶颈 → 推导数据模型与内核原理 → 建表改索引写 Go 服务 → 压测验收」** 的真实演进节奏，走完 30 节，亲手攒出一套可上线的 **14 表「小欢甄选货架商城」与 Go 服务底座**！

#### 先立第一条铁律：为什么不能一张表走天下？

做电商数据建模只守一条根本准则：**把变化频率不同、读写比例不同、并发加锁粒度不同的数据拆进不同表！**

先看一眼后面 30 节要逐步长出来的四大核心子域（今天只建前 2 张，其它在后面遇需求再自然演进）：

| 电商子域（限界上下文） | 演进出的核心表 | 什么时候建？为什么要划在这儿？ |
| --- | --- | --- |
| **① 商品与类目属性域** | \`spus\`、\`skus\`、\`categories\`、\`category_mappings\`、\`spu_drafts\`、\`spu_details\` | 阶段 01~02 建成：先拆商品壳与规格库存，再挂类目与草稿/冷热表 |
| **② 货架与陈列编排域** | \`shelves\`、\`shelf_items\`、\`shelf_cards_read\` | 阶段 01 建货架坑位，阶段 06 面对高并发读再投影成单表宽表 |
| **③ 交易、快照与支付域** | \`orders\`、\`order_items\`、\`payment_webhooks\` | 阶段 04 建成：订单流水主键、下单商品快照与支付回调防重 |
| **④ 库存预占与可靠事件域** | \`stock_reservations\`、\`outbox_events\` | 阶段 05~06 建成：超时预占回补与事务发件箱异步投影 |

---

### 1. 本节模型设计：先把反面单表画出来，瞬间看懂为什么拆 \`spus\` + \`skus\`

假如 Day 1 图省事，只建一张叫 \`products\` 的混杂宽表，存 1 款手机 3 个版本，表里长这样：

| \`id\` | \`title\`（商品标题） | \`spec_name\`（规格） | \`price_dec (FLOAT)\` | \`stock\` |
| --- | --- | --- | --- | --- |
| 1 | 小欢手机 Pro | 黑色 128G | \`0.1\`（二进制近似） | 50 |
| 2 | 小欢手机 Pro | 黑色 256G | \`0.2\`（二进制近似） | 30 |
| 3 | 小欢手机 Pro | 白色 256G | \`0.2\`（二进制近似） | 20 |

立刻暴露出 **3 个致命病根**：
1. **改共性字段要多行重改**：运营把标题改成「小欢手机 Pro（旗舰版）」，只要漏改第 3 行，页面就出现标题分裂；如果把图文详情 \`detail_html\` 也放进来，等于同一份几 KB 图文冗余存 3~12 份！
2. **行锁粒度打架**：运营改标题要锁全部 3 行，正好撞上正在下单扣 \`id=1\` 库存的买家，彼此阻塞；
3. **浮点存钱直接算错账**：\`FLOAT\` / \`DOUBLE\` 底层用二进制小数逼近十进制，连最简单的 \`0.1 + 0.2\` 在计算机内部都存不准，累加 200 个规格总额会变成 \`29.9999997\` 而不是 \`30.00\`！

因此，商城第一天就把**「展示壳（SPU）」**和**「交易实体（SKU）」**彻底切开成 \`1 : N\` 两张表：

- **\`spus\`（Standard Product Unit，标准产品单元）**：管**整款商品共用的描述**（\`title\` 标题、\`category_id\` 类目、\`status\` 上下架状态、\`detail_html\` 初版详情）——改标题只改 \`spus\` 的 **1 行**；
- **\`skus\`（Stock Keeping Unit，最小库存单元）**：管**真正用来标价、扫码盘点和下单扣减的最小规格**（\`sku_code\` 业务编码、\`spec_name\`、\`price_cents\` 单价、\`stock\` 库存、\`spu_id\` 所属商品 ID）——秒杀下单只精确锁 \`skus\` 对应的 **1 行**！

---

### 2. 拆开后两张表怎么连？为什么不用物理 \`FOREIGN KEY\` 外键？

初学者常顺手写一句 \`CONSTRAINT fk_spu FOREIGN KEY (spu_id) REFERENCES spus(id)\`。但在生产高并发电商库里，**几乎都改用“逻辑外键（普通索引 \`KEY idx_spu (spu_id)\`）+ 应用层事务”**，原因很实际：
1. **避免跨表隐式锁争抢**：每次往子表 \`skus\` 插入或修改，物理外键都会在父表 \`spus\` 上加共享检查锁，高并发写入时互相牵制；
2. **不卡死后期 Online DDL 演进**：后续第 8 节要把 \`spus\` 冷热拆表或大促归档时，物理外键经常触发约束阻塞或失败；
3. **跨分库/微服务不可用**：一旦将来商品表和订单表拆到不同物理库，物理外键直接失效。

所以标准做法是：**表结构上给 \`skus.spu_id\` 建普通索引 \`KEY idx_spu (spu_id)\` 保证联查速度，一致性交给 Go 服务的数据库事务 \`db.BeginTx\` 守护**。

---

### 3. 商城建表四条“Day 1 防返工铁律”（老表改类型停机极痛）

| 字段设计维度 | 反面踩坑写法 | 本节生产标准写法 | 为什么要这么选？ |
| --- | --- | --- | --- |
| **主键 ID** | \`INT AUTO_INCREMENT\` | **\`BIGINT UNSIGNED AUTO_INCREMENT\`** | 有符号 \`INT\` 最大约 21 亿，高并发订单/规格流水几年就可能顶穿 |
| **金额存储** | \`FLOAT\` / \`DOUBLE\` | **\`BIGINT UNSIGNED\` 存分 / \`DECIMAL(12, 2)\`** | 整数分算力快、零误差；定点数报表直观（Go 传 \`DECIMAL\` 要传字符串 \`"0.10"\` 别传 \`float64\`） |
| **空值约束** | 到处允许 \`NULL\` | **非必要全 \`NOT NULL DEFAULT ...\`** | 可空列在 \`WHERE\`、\`COUNT\` 容易误杀数据，且二级索引每行多占 1 字节位图空间 |
| **字符与时间** | \`CHARSET=utf8\` + \`TIMESTAMP\` | **\`utf8mb4\` + \`DATETIME\`** | 老 \`utf8\`（\`utf8mb3\`）存不了 4 字节 Emoji \`🔥\` 直接报错；\`TIMESTAMP\` 在 2038 年溢出 |

*(注：本节挑战为做 \`DECIMAL\` 与 \`BIGINT\` 存分双精度对照验证，\`skus\` 同时保留了 \`price_dec\` 与 \`price_cents\`；日常生产只需保留其中一个真相列，高并发 Go 后端首选 \`price_cents\`。另外 \`skus\` 上的 \`UNIQUE KEY uk_sku_code\` 用来做外部条码防重与点查索引，内部关联仍用 8 字节 \`id\`。)*

---

### 4. Go 服务代码怎么跟这两张表配合？

建完 \`spus\` 和 \`skus\`，Go 服务写入一款新商品必须套进**同一个 ACID 事务**里（对应本节产出 \`createProductWithSKUs\`）：
1. \`tx, _ := db.BeginTx(ctx, nil)\` 开启事务，并立即挂上 \`defer tx.Rollback()\`（哪怕中间任何一步 \`return err\` 退出了，也能保证自动回滚，绝不留下“只有 SPU 没有 SKU”的孤儿商品）；
2. \`INSERT INTO spus(...)\` 后通过 \`res.LastInsertId()\` 拿到数据库刚刚分配的自增 \`spuID\`；
3. 用 \`tx.PrepareContext(...)\` 预编译模板批量把 200 条 \`skus\` 绑定同一个 \`spuID\` 写入，最后统一 \`tx.Commit()\` 提交！

> **动手小建议**：如果你在自己的 Docker + Trae GUI 里建完表，可以顺手跑一下 \`SHOW CREATE TABLE skus;\` 看看 MySQL 自动补全的真实引擎与排序规则，并试插一条带 \`🔥\` Emoji 的 \`spus\` 记录验证编码。
> **下一步演进预告**：头两张基石表落地了！但第二天运营就要开「极客数码馆」前台专题频道，而且手机有颜色、容量等千差万别的规格——**第 2 节**我们立刻新增 \`categories\` 与桥接表 \`category_mappings\`，并用 \`ALTER TABLE\` 改造已有 \`skus\` 表支持 JSON 规格筛选索引！`,
    pitfalls: [
      {
        wrong: '为了少写一个 `JOIN`，把 SPU 标题/类目和 SKU 价格/库存全揉在一张 `products` 宽表里。',
        right: '一旦商品有 10 个颜色尺码，改一次标题就要更新 10 行，货架按 SPU 展示还得强行去重！从 Day 1 拆出 `spus` 和 `skus` 是最低成本的架构决策。'
      },
      {
        wrong: '在千万级高并发电商表上习惯性加上物理 `FOREIGN KEY` 外键约束。',
        right: '物理外键会让子表写入额外对父表加共享锁、严重拖慢批量导入并阻碍 Online DDL；生产电商靠逻辑外键索引 + 服务事务保障一致性。'
      }
    ],
    comparison: [
      { name: 'BIGINT 存“分”（price_cents）', strength: '8 字节整数、计算飞快、Go 端 int64 零精度转换', cost: '展示给用户前需除以 100 格式化为元' },
      { name: 'DECIMAL(12, 2)', strength: 'SQL 原生精确十进制小数，对账报表直观', cost: '空间略大于 BIGINT，Go 端切勿转 float64 再算' },
      { name: 'FLOAT / DOUBLE', strength: '仅适合经纬度、评分权重等允许近似误差的数值', cost: '无法精确表示 0.1，严禁用于任何商品定价与交易账务！' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · Fixed-Point Types (DECIMAL)', note: '官方明确说明 DECIMAL 用于金额等精确计算场景', url: 'https://dev.mysql.com/doc/refman/8.4/en/fixed-point-types.html' },
      { title: 'MySQL 8.4 Manual · Problems with Floating-Point Values', note: '官方详解 FLOAT/DOUBLE 二进制精度误差原因', url: 'https://dev.mysql.com/doc/refman/8.4/en/problems-with-float.html' }
    ],
    example: `\t// 本节产出 1：构建 小欢甄选 V1 核心商品表 spus 与 skus
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE spus (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tcategory_id INT UNSIGNED NOT NULL DEFAULT 0,
\t\t\ttitle VARCHAR(120) NOT NULL,
\t\t\tdetail_html MEDIUMTEXT NULL,
\t\t\tstatus TINYINT UNSIGNED NOT NULL DEFAULT 1,
\t\t\tcreated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tCREATE TABLE skus (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tspu_id BIGINT UNSIGNED NOT NULL,
\t\t\tsku_code VARCHAR(32) NOT NULL,
\t\t\tspec_name VARCHAR(64) NOT NULL DEFAULT '',
\t\t\tprice_dec DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
\t\t\tprice_cents BIGINT UNSIGNED NOT NULL DEFAULT 0,
\t\t\tstock INT UNSIGNED NOT NULL DEFAULT 0,
\t\t\ton_sale TINYINT UNSIGNED NOT NULL DEFAULT 1,
\t\t\tUNIQUE KEY uk_sku_code (sku_code),
\t\t\tKEY idx_spu (spu_id)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\`)
\tif err != nil { return err }

\t// 本节产出 2：Go 服务方法 createProductWithSKUs（原子建品与录入 200 个营销规格）
\tcreateProductWithSKUs := func(catID int, title, detail string) (int64, error) {
\t\ttx, err := db.BeginTx(ctx, nil)
\t\tif err != nil { return 0, err }
\t\tdefer tx.Rollback()

\t\tres, err := tx.ExecContext(ctx, "INSERT INTO spus(category_id, title, detail_html, status) VALUES (?, ?, ?, 1)", catID, title, detail)
\t\tif err != nil { return 0, err }
\t\tspuID, _ := res.LastInsertId()

\t\tstmt, err := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, sku_code, spec_name, price_dec, price_cents, stock) VALUES (?, ?, ?, ?, ?, 10)")
\t\tif err != nil { return 0, err }
\t\tdefer stmt.Close()
\t\tfor i := 1; i <= 100; i++ {
\t\t\tif _, err := stmt.ExecContext(ctx, spuID, fmt.Sprintf("SKU-A-%03d", i), "基础款", "0.10", 10); err != nil { return 0, err }
\t\t\tif _, err := stmt.ExecContext(ctx, spuID, fmt.Sprintf("SKU-B-%03d", i), "升级款", "0.20", 20); err != nil { return 0, err }
\t\t}
\t\tif err := tx.Commit(); err != nil { return 0, err }
\t\treturn spuID, nil
\t}

\tspuID, err := createProductWithSKUs(101, "小欢甄选旗舰盲盒 🔥", "<p>小欢甄选官方首发</p>")
\tif err != nil { return err }

\tvar sumDec string
\tvar sumCents int64
\t_ = db.QueryRowContext(ctx, "SELECT CAST(SUM(price_dec) AS CHAR), SUM(price_cents) FROM skus WHERE spu_id = ?", spuID).Scan(&sumDec, &sumCents)
\tfmt.Printf("小欢甄选头两张表落地 (spu_id=%d) -> 200 SKU 总额: DECIMAL=%s 元 | BIGINT=%d 分（零误差！）\\n", spuID, sumDec, sumCents)
\treturn nil`,
    challenge: `\t// 故障复现：小欢甄选 初版 skus 表错误地把 price_dec 设成了 FLOAT NULL，导致 200 个 SKU（0.10 + 0.20）累加发生精度漂移，
\t// 且没有拆出 spus 主表来管理公共标题与状态！
\t// 请改造为规范的 V1 表结构：
\t// 1) 建立 spus(id, category_id, title, detail_html, status, created_at) 并写入带 🔥 Emoji 的商品；
\t// 2) 将 skus.price_dec 改为 DECIMAL(12, 2) NOT NULL，price_cents 改为 BIGINT UNSIGNED NOT NULL，写入全部 200 个 SKU。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE skus (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tspu_id BIGINT UNSIGNED NOT NULL DEFAULT 1,
\t\t\tsku_code VARCHAR(32) NOT NULL,
\t\t\tspec_name VARCHAR(64) NOT NULL DEFAULT '',
\t\t\tprice_dec FLOAT NULL,
\t\t\tprice_cents INT NULL,
\t\t\tstock INT NOT NULL DEFAULT 0,
\t\t\ton_sale TINYINT UNSIGNED NOT NULL DEFAULT 1
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, sku_code, spec_name, price_dec, price_cents, stock) VALUES (1, ?, ?, ?, ?, 10)")
\tfor i := 1; i <= 100; i++ {
\t\tif _, err := stmt.ExecContext(ctx, fmt.Sprintf("SKU-A-%03d", i), "基础款", 0.1, 10); err != nil { return err }
\t\tif _, err := stmt.ExecContext(ctx, fmt.Sprintf("SKU-B-%03d", i), "升级款", 0.2, 20); err != nil { return err }
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }

\tvar sumDec string
\t_ = db.QueryRowContext(ctx, "SELECT SUM(price_dec) FROM skus").Scan(&sumDec)
\tfmt.Printf("当前用 FLOAT 汇总 200 SKU 金额 = %s（理论应严格为 30.00，已发生浮点漂移！）\\n", sumDec)
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE spus (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tcategory_id INT UNSIGNED NOT NULL DEFAULT 0,
\t\t\ttitle VARCHAR(120) NOT NULL,
\t\t\tdetail_html MEDIUMTEXT NULL,
\t\t\tstatus TINYINT UNSIGNED NOT NULL DEFAULT 1,
\t\t\tcreated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tCREATE TABLE skus (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tspu_id BIGINT UNSIGNED NOT NULL,
\t\t\tsku_code VARCHAR(32) NOT NULL,
\t\t\tspec_name VARCHAR(64) NOT NULL DEFAULT '',
\t\t\tprice_dec DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
\t\t\tprice_cents BIGINT UNSIGNED NOT NULL DEFAULT 0,
\t\t\tstock INT UNSIGNED NOT NULL DEFAULT 0,
\t\t\ton_sale TINYINT UNSIGNED NOT NULL DEFAULT 1,
\t\t\tUNIQUE KEY uk_sku_code (sku_code),
\t\t\tKEY idx_spu (spu_id)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\`)
\tif err != nil { return err }

\tres, err := db.ExecContext(ctx, "INSERT INTO spus(category_id, title, detail_html, status) VALUES (101, '小欢甄选旗舰盲盒 🔥', '<p>小欢甄选官方首发</p>', 1)")
\tif err != nil { return err }
\tspuID, _ := res.LastInsertId()

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, sku_code, spec_name, price_dec, price_cents, stock) VALUES (?, ?, ?, ?, ?, 10)")
\tfor i := 1; i <= 100; i++ {
\t\tif _, err := stmt.ExecContext(ctx, spuID, fmt.Sprintf("SKU-A-%03d", i), "基础款", "0.10", 10); err != nil { return err }
\t\tif _, err := stmt.ExecContext(ctx, spuID, fmt.Sprintf("SKU-B-%03d", i), "升级款", "0.20", 20); err != nil { return err }
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }
\tfmt.Println("修复完成：已建成规范 spus + skus 基石表，金额零浮点误差。")
\treturn nil`,
    verify: `var spuCnt int
errSpu := db.QueryRowContext(ctx, "SELECT COUNT(*) FROM spus WHERE title LIKE '%🔥%'").Scan(&spuCnt)
expect("已拆出 spus 主表并写入带 4 字节 Emoji 的商品标题", errSpu == nil && spuCnt >= 1, fmt.Sprintf("spu_cnt=%d err=%v", spuCnt, errSpu))

var dataType, nullable string
_ = db.QueryRowContext(ctx, "SELECT DATA_TYPE, IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='lab' AND TABLE_NAME='skus' AND COLUMN_NAME='price_dec'").Scan(&dataType, &nullable)
expect("skus.price_dec 使用定点数 decimal 且 NOT NULL", dataType == "decimal" && nullable == "NO", fmt.Sprintf("type=%s nullable=%s", dataType, nullable))

var sumDec string
var sumCents int64
_ = db.QueryRowContext(ctx, "SELECT CAST(SUM(price_dec) AS CHAR), SUM(price_cents) FROM skus").Scan(&sumDec, &sumCents)
expect("200 个 SKU 金额累加严格等于 30.00 元 / 3000 分（零误差）", sumDec == "30.00" && sumCents == 3000, fmt.Sprintf("decimal=%s cents=%d", sumDec, sumCents))`,
    task: '为「小欢甄选」建立规范的 `spus`（含 `utf8mb4` Emoji 标题）与 `skus` 两张表，将 `price_dec` 改为 `DECIMAL(12, 2) NOT NULL`，`price_cents` 改为 `BIGINT UNSIGNED NOT NULL`，确保 200 个 SKU 金额汇总严格等于 `30.00` 元 / `3000` 分。',
    hints: [
      '新建 `spus(id, category_id, title, detail_html, status, created_at)` 并写入带 `🔥` 的商品记录。',
      '将 `skus.price_dec` 改为 `DECIMAL(12, 2) NOT NULL`，Go 中用字符串 `"0.10"` / `"0.20"` 传参，防止 Go `float64` 精度污染。'
    ],
    question: '在面向 C 端的货架商品系统中，为什么要把 SPU 和 SKU 拆成两张表，而不是把所有字段放在一张商品表里？',
    options: [
      'MySQL 规定一张表最多只能有 5 个字段',
      'SPU 承载展示层公共属性（标题/类目/详情），SKU 承载交易层规格与独立价格/库存；拆分后改公共信息不冗余更新多行，秒杀扣库存也能精准锁单条规格',
      'SKU 表不能建主键，必须靠 SPU 表代理',
      '拆表可以自动跳过 SQL 语法检查'
    ],
    answer: 1,
    explanation: 'SPU（展示维度）与 SKU（库存/履约维度）的 1:N 拆分是所有 C 端电商货架的基石模型，后续的货架挂载、冷热拆表、库存预占与购物车锁序全部建立在这两张核心表之上。',
    source: 'MySQL 8.4 Reference Manual - Data Types & Fixed-Point DECIMAL'
  },
  {
    id: 'db-category-specs',
    module: '01 · 货架领域建模与 MVP 建表',
    tag: '前后台类目 · 生成列索引',
    shortTitle: 'Day 2：类目分离与重构 SKU 规格生成列',
    title: '承接上节演进：前后台类目映射 & 改造 skus 支持 JSON 规格生成列索引',
    minutes: 25,
    kind: '真实实验',
    goal: '承接第 1 节已建成的 `spus` 和 `skus`：新增 `categories` 与 `category_mappings` 实现前后台类目解耦，并反过来用 `ALTER TABLE skus` 增加 `attrs JSON`、`VIRTUAL` 生成列与联合索引，既免去稀疏加列又实现多维规格毫秒筛选！',
    scenario: {
      title: '【小欢甄选 Day 2】运营要开「极客数码馆」前台频道，C 端还要求按“颜色=black + 容量=256G”秒级筛选！',
      problem: '第 1 节的 `spus.category_id` 只有一层类目，一旦把耳机从「降噪耳机」挪去「七夕礼盒」，商家后台库存报表立刻乱套；同时手机有颜色/容量、衣服有尺码/面料，给 `skus` 硬加 50 个列会稀疏爆炸，塞进 `JSON` 直接查 `attrs->>"$.color"` 又会触发全表扫描！',
      impact: '成熟电商货架的标准解法：① 建 `categories` + `category_mappings` 把前台展示类目与后台物理类目彻底解耦；② **改造已有 `skus` 表**：全量规格存 `attrs JSON`，把高频筛选项抽成 MySQL 8 `VIRTUAL` 生成列并建联合索引 `idx_cat_specs`！'
    },
    deliverable: {
      inherited: '第 1 节建成的 `spus`（V1）与 `skus`（V1）两张基石表（已在运行前自动载入 `lab` 库）',
      items: [
        { action: 'add', target: 'categories & category_mappings', detail: '前后台类目主表与 M:N 映射表，支撑运营自由配置前台主题馆' },
        { action: 'evolve', target: 'ALTER TABLE spus / skus', detail: 'spus 语义对齐 backend_cat_id；skus 新增 backend_cat_id、attrs JSON 与 VIRTUAL 生成列' },
        { action: 'index', target: 'idx_cat_specs', detail: '在虚拟生成列上建联合索引 (backend_cat_id, spec_color, spec_storage)' },
        { action: 'service', target: 'filterChannelSKUs', detail: 'Go 服务：按前台馆 ID + 多维规格筛选在售 SKU' }
      ],
      serviceOutput: 'ShelfService.FilterChannelSKUs(frontendID, color, storage)：前后台映射 + 生成列索引毫秒筛选',
      verificationGoal: '前台极客数码馆覆盖两个后台类目命中 150 条 black+256G SKU，EXPLAIN 无 Table scan',
      mallTables: ['spus', 'skus', 'categories', 'category_mappings']
    },
    commands: [
      { cmd: "spec_color VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.color'))) VIRTUAL", desc: '虚拟生成列：不占主表磁盘空间，按表达式实时解析 JSON 属性' },
      { cmd: 'ALTER TABLE skus ADD KEY idx_cat_specs (backend_cat_id, spec_color, spec_storage)', desc: '在虚拟生成列上建联合索引：B+Tree 物理持久化索引值' },
      { cmd: 'CREATE TABLE category_mappings (frontend_id INT UNSIGNED, backend_id INT UNSIGNED, PRIMARY KEY (frontend_id, backend_id))', desc: '前后台类目多对多映射表：运营调频道不扰动后台货品' },
      { cmd: 'EXPLAIN FORMAT=TREE SELECT ...', desc: '验证多维规格筛选走 Index lookup 而非全表扫' }
    ],
    body: `### 承接第 1 节：基于已有 \`spus\` + \`skus\` 扩展商城类目与规格能力

第 1 节我们建好了 \`spus\` 和 \`skus\`（沙箱已经自动预置进 \`lab\` 库）。今天运营提出两个立刻上线的新需求：
1. 首页开一个大促会场 **「极客数码馆（901）」**，里面既放手机又放耳机；下周再开 **「七夕送礼专区（902）」**，也要包含部分耳机；
2. C 端商品列表支持**按“颜色 = black 且 容量 = 256G”毫秒级多条件筛选**。

本节我们不推倒重写，而是**加建类目与映射表**，再用 \`ALTER TABLE\` 升级已有 \`spus\` 和 \`skus\`！

---

### 1. 什么是 \`category_mappings\`？为什么只靠一个 \`category_id\` 会卡死？

#### 先看旧方案（只在 \`spus\` 留一列 \`category_id\`）怎么翻车：

| \`spus.id\` | \`title\` | \`category_id\` |
| --- | --- | --- |
| 1 | 小欢手机 Pro | \`101\`（智能手机） |
| 2 | 小欢降噪耳机 | \`102\`（降噪耳机） |

遇到新需求时，旧设计当场两难：
- **死路 A（直接改值）**：把耳机 \`category_id\` 从 \`102\` 改成 \`901（极客数码馆）\` → 仓库和财务按“降噪耳机（102）”盘点报表时，这款耳机直接失踪！
- **死路 B（逗号拼接 \`'102,901,902'\`）**：MySQL B+Tree 索引看不懂逗号分隔的字符串，查询只能写极慢的 \`LIKE '%901%'\` 全表扫，且删改某个活动极其困难。

#### 关系型数据库标准解法：多对多“桥接表 / 映射表（Mapping Table）”

什么是 **\`category_mappings(frontend_id, backend_id)\`**？它**不存商品，只专门存“哪两个编号连在一起”的绑定关系连线**！先把所有类目放进 \`categories\` 表，再把连线放进 \`category_mappings\`：

1. **\`categories\`（登记所有前台与后台分类名称）**：

| \`id\` | \`kind\` | \`name\` |
| --- | --- | --- |
| \`101\` | \`backend\`（后台物理类目） | 智能手机 |
| \`102\` | \`backend\`（后台物理类目） | 降噪耳机 |
| \`901\` | \`frontend\`（前台展示频道） | 极客数码馆 |
| \`902\` | \`frontend\`（前台展示频道） | 七夕送礼专区 |

2. **\`spus\` / \`skus\` 只认唯一、永远稳定的 \`backend_cat_id\`**（\`101\` 或 \`102\`），运营怎么折腾专题活动都**绝不改动商品表**；
3. **\`category_mappings\`（核心连线表：1 行 = 1 条归属连线）**：

| \`frontend_id\`（前台频道） | \`backend_id\`（后台类目） | 业务含义 |
| --- | --- | --- |
| \`901\` | \`101\` | 极客数码馆 展示 智能手机 |
| \`901\` | \`102\` | 极客数码馆 展示 降噪耳机 |
| \`902\` | \`102\` | 七夕送礼专区 也展示 降噪耳机 |

- **SQL 怎么查前台馆？** 从 \`category_mappings\` 顺着 \`frontend_id = 901\` 取出 \`[101, 102]\`，再去连 \`skus\`：
  \`\`\`sql
  SELECT COUNT(*)
  FROM category_mappings m
  JOIN skus k ON k.backend_cat_id = m.backend_id
  WHERE m.frontend_id = 901 AND k.spec_color = 'black' AND k.spec_storage = '256G';
  \`\`\`
- **为什么这样设计极其划算？** ① 把 \`(frontend_id, backend_id)\` 设为联合主键 \`PRIMARY KEY\`，既天然防重绑定，又支持按 \`frontend_id\` 瞬间定位；② 运营每天上下线几十个专题馆，只增删 \`category_mappings\` 里的几行小数字，**百万行 \`spus\`/\`skus\` 一行不用改、一点行锁不触发**！

---

### 2. SKU 规格矩阵怎么存？4 种真实方案一行行对比

假如商城卖手机（颜色/容量）、T 恤（尺码/面料）、咖啡豆（烘焙度/研磨度），属性五花八门。数据库里有 4 种常见设计路子：

#### ① 方案一：在 \`skus\` 建超宽表（每种属性加一列）
\`\`\`text
id | sku_code | color | storage | shirt_size | fabric | roast_level | ... (80列)
1  | PH-001   | black | 256G    | NULL       | NULL   | NULL
2  | CF-001   | NULL  | NULL    | NULL       | NULL   | 深烘
\`\`\`
- **痛点**：每扩一个新品类就得 \`ALTER TABLE\` 加列；且绝大多数格子是空值 \`NULL\`，白白拖垮行存储密度。

#### ② 方案二：传统 EAV 纵表（单独建 \`sku_attrs(sku_id, attr_key, attr_val)\`）
\`\`\`text
sku_id | attr_key | attr_val
1      | color    | black
1      | storage  | 256G
\`\`\`
- **痛点**：写入灵活了，但**多条件组合筛选是查询噩梦**——想找“\`color=black\` 且 \`storage=256G\`”必须同一张表自己连自己（\`JOIN sku_attrs a2 ON a1.sku_id = a2.sku_id\`），勾 5 个条件就自连接 5 次，极慢且无法走单棵联合索引！

#### ③ 方案三：裸存 \`attrs JSON\` 但不建索引
- \`attrs = '{"color":"black", "storage":"256G", "warranty":"1年"}'\`。写入极自由，但 MySQL 普通索引看不懂大坨 JSON 内部内容——写 \`WHERE attrs->>'$.color' = 'black'\` 会触发全表逐行解包 JSON，10 万行直接打满 CPU。

#### ④ 方案四（本节推荐）：\`attrs JSON\` + \`VIRTUAL\` 虚拟生成列 + 联合索引

思路非常优雅：**“全量长尾属性（重量/保修/材质等）全塞进 \`attrs JSON\`，只把 C 端真要在列表筛选的高频轴（\`color\`、\`storage\`）抽成虚拟列并建索引！”**

\`\`\`sql
ALTER TABLE skus
  ADD COLUMN attrs JSON NULL,
  ADD COLUMN spec_color VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.color'))) VIRTUAL,
  ADD COLUMN spec_storage VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.storage'))) VIRTUAL,
  ADD KEY idx_cat_specs (backend_cat_id, spec_color, spec_storage);
\`\`\`

### 3. 为什么 \`VIRTUAL\` 列能“主表 0 空间 + 查起来毫秒级”？

- **主表数据页（\`0\` 额外磁盘空间）**：\`VIRTUAL\` 虚拟列**不会写进 \`skus\` 的聚簇数据页里**，所以不会让商品行变胖，在 MySQL 8 中新增 \`VIRTUAL\` 列还能走 \`ALGORITHM=INSTANT\` 瞬间完成；
- **二级索引目录页（真实存值排序）**：当你建上 \`KEY idx_cat_specs (backend_cat_id, spec_color, spec_storage)\`，InnoDB 在写入/修改 \`attrs\` 时会自动算好 \`'black'\`、\`'256G'\`，并**实打实排好序放进索引 B+Tree 叶子节点**；
- 查询时无需再解包 JSON，走二级索引两次二分直达目标行！（注意：千万别把 \`VIRTUAL\` 写成 \`STORED\`，后者既在主表占双份空间，又丧失 \`INSTANT\` 毫秒加列能力。）

> **下一步演进预告**：商品、类目映射、多维规格索引都齐备了！第 3 节我们正式设计货架运营域（\`shelves\`、\`shelf_items\`），把商品挂载到首页精选等运营货架，并筑牢防 SQL 注入防线！`,
    pitfalls: [
      {
        wrong: '把 SKU 规格存进 `JSON` 后，直接写 `WHERE JSON_EXTRACT(attrs, "$.color") = "black"` 却不建生成列索引。',
        right: '无索引时 MySQL 只能全表扫逐行解包 JSON，10 万个 SKU 一次筛选就能打满 CPU！必须为高频筛选维度建 `VIRTUAL` 生成列 + 联合索引。'
      },
      {
        wrong: '为了给生成列建索引，把 `VIRTUAL` 改成了 `STORED`。',
        right: 'InnoDB 原生支持在 `VIRTUAL` 列上建二级索引！用 `STORED` 会在主表和二级索引存两份冗余数据，且丧失 `INSTANT` 在线加列能力。'
      }
    ],
    comparison: [
      { name: '前后台类目分离（Mapping 表）', strength: '运营频道自由重组，零扰动后台货品与财务归集', cost: '查询前台馆需先经映射表关联 backend_id（极小表常驻内存）' },
      { name: 'JSON + VIRTUAL 生成列索引', strength: '兼具灵活扩展与关系型多列联合 B+Tree 毫秒检索', cost: '仅针对高频筛选轴建生成列索引，长尾属性走 ES 或应用层过滤' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · Secondary Indexes and Generated Columns', note: '官方详解在 VIRTUAL 生成列上建立二级索引加速 JSON 查询', url: 'https://dev.mysql.com/doc/refman/8.4/en/create-table-secondary-indexes.html' },
      { title: 'MySQL 8.4 Manual · The JSON Data Type', note: 'MySQL 二进制 JSON 存储与生成列索引说明', url: 'https://dev.mysql.com/doc/refman/8.4/en/json.html' }
    ],
    baseSchema: BASE_SCHEMA_AFTER_L01,
    imports: ['strings'],
    example: `\t// 1) 在第 1 节已建成的 spus + skus 基础上，新增类目映射表并演进 skus 规格生成列
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE categories (
\t\t\tid INT UNSIGNED PRIMARY KEY,
\t\t\tkind ENUM('backend','frontend') NOT NULL,
\t\t\tname VARCHAR(64) NOT NULL
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tCREATE TABLE category_mappings (
\t\t\tfrontend_id INT UNSIGNED NOT NULL,
\t\t\tbackend_id INT UNSIGNED NOT NULL,
\t\t\tPRIMARY KEY (frontend_id, backend_id)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tALTER TABLE spus CHANGE COLUMN category_id backend_cat_id INT UNSIGNED NOT NULL DEFAULT 0;
\t\tALTER TABLE skus
\t\t\tADD COLUMN backend_cat_id INT UNSIGNED NOT NULL DEFAULT 0 AFTER spu_id,
\t\t\tADD COLUMN attrs JSON NULL AFTER spec_name,
\t\t\tADD COLUMN spec_color VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.color'))) VIRTUAL,
\t\t\tADD COLUMN spec_storage VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.storage'))) VIRTUAL,
\t\t\tADD KEY idx_cat_specs (backend_cat_id, spec_color, spec_storage);
\t\tINSERT INTO categories VALUES (101, 'backend', '智能手机'), (102, 'backend', '降噪耳机'), (901, 'frontend', '极客数码馆');
\t\tINSERT INTO category_mappings VALUES (901, 101), (901, 102);
\t\tINSERT INTO spus(id, backend_cat_id, title) VALUES (1, 101, '小欢甄选 Pro Max'), (2, 102, '小欢甄选降噪耳机');
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, backend_cat_id, sku_code, attrs, price_cents, stock) VALUES (?, ?, ?, ?, ?, 20)")
\tcolors := []string{"black", "silver", "blue", "titanium"}
\tstorages := []string{"128G", "256G", "512G"}
\tfor i := 1; i <= 1800; i++ {
\t\tcatID, spuID := 101, 1
\t\tif i%2 == 0 { catID, spuID = 102, 2 }
\t\tattrJSON := fmt.Sprintf(\`{"color":"%s","storage":"%s","brand":"XiaohuanSelect"}\`, colors[i%4], storages[(i/4)%3])
\t\tif _, err := stmt.ExecContext(ctx, spuID, catID, fmt.Sprintf("SKU-%05d", i), attrJSON, 199900+i*10); err != nil { return err }
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE skus")

\t// 2) Go 服务能力：按前台频道 + 规格轴筛选在售 SKU
\tfilterChannelSKUs := func(frontendID int, color, storage string) (int, string, error) {
\t\tvar cnt int
\t\terr := db.QueryRowContext(ctx, \`
\t\t\tSELECT COUNT(*)
\t\t\tFROM category_mappings m
\t\t\tJOIN skus k ON k.backend_cat_id = m.backend_id
\t\t\tWHERE m.frontend_id = ? AND k.spec_color = ? AND k.spec_storage = ?
\t\t\`, frontendID, color, storage).Scan(&cnt)
\t\tvar plan string
\t\t_ = db.QueryRowContext(ctx, \`
\t\t\tEXPLAIN FORMAT=TREE
\t\t\tSELECT k.id, k.sku_code, k.price_cents
\t\t\tFROM category_mappings m
\t\t\tJOIN skus k ON k.backend_cat_id = m.backend_id
\t\t\tWHERE m.frontend_id = ? AND k.spec_color = ? AND k.spec_storage = ?
\t\t\`, frontendID, color, storage).Scan(&plan)
\t\treturn cnt, strings.TrimSpace(plan), err
\t}

\tcnt, plan, err := filterChannelSKUs(901, "black", "256G")
\tif err != nil { return err }
\tfmt.Printf("极客数码馆(901) 命中 black+256G SKU=%d 个\\n执行计划:\\n%s\\n", cnt, plan)
\treturn nil`,
    challenge: `\t// 故障复现（基于第 1 节继承的 spus + skus）：
\t// 1) category_mappings 漏映射了后台类目 102（降噪耳机），前台「极客数码馆(901)」少了一半商品！
\t// 2) 改造 skus 时只加了 backend_cat_id 和 attrs JSON，忘了添加 spec_color / spec_storage VIRTUAL 生成列与 idx_cat_specs 联合索引，
\t//    导致筛选 black + 256G 退化成全表扫描 1800 行！
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE categories (
\t\t\tid INT UNSIGNED PRIMARY KEY,
\t\t\tkind ENUM('backend','frontend') NOT NULL,
\t\t\tname VARCHAR(64) NOT NULL
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tCREATE TABLE category_mappings (
\t\t\tfrontend_id INT UNSIGNED NOT NULL,
\t\t\tbackend_id INT UNSIGNED NOT NULL,
\t\t\tPRIMARY KEY (frontend_id, backend_id)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tALTER TABLE spus CHANGE COLUMN category_id backend_cat_id INT UNSIGNED NOT NULL DEFAULT 0;
\t\tALTER TABLE skus
\t\t\tADD COLUMN backend_cat_id INT UNSIGNED NOT NULL DEFAULT 0 AFTER spu_id,
\t\t\tADD COLUMN attrs JSON NULL AFTER spec_name;
\t\tINSERT INTO categories VALUES (101, 'backend', '智能手机'), (102, 'backend', '降噪耳机'), (901, 'frontend', '极客数码馆');
\t\tINSERT INTO category_mappings VALUES (901, 101);
\t\tINSERT INTO spus(id, backend_cat_id, title) VALUES (1, 101, '小欢甄选 Pro Max'), (2, 102, '小欢甄选降噪耳机');
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, backend_cat_id, sku_code, attrs, price_cents, stock) VALUES (?, ?, ?, ?, ?, 20)")
\tcolors := []string{"black", "silver", "blue", "titanium"}
\tstorages := []string{"128G", "256G", "512G"}
\tfor i := 1; i <= 1800; i++ {
\t\tcatID, spuID := 101, 1
\t\tif i%2 == 0 { catID, spuID = 102, 2 }
\t\tattrJSON := fmt.Sprintf(\`{"color":"%s","storage":"%s","brand":"XiaohuanSelect"}\`, colors[i%4], storages[(i/4)%3])
\t\tif _, err := stmt.ExecContext(ctx, spuID, catID, fmt.Sprintf("SKU-%05d", i), attrJSON, 199900+i*10); err != nil { return err }
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE skus")

\tvar plan string
\t_ = db.QueryRowContext(ctx, \`
\t\tEXPLAIN FORMAT=TREE
\t\tSELECT k.id, k.sku_code, k.price_cents
\t\tFROM category_mappings m
\t\tJOIN skus k ON k.backend_cat_id = m.backend_id
\t\tWHERE m.frontend_id = 901 AND JSON_UNQUOTE(JSON_EXTRACT(k.attrs, '$.color')) = 'black' AND JSON_UNQUOTE(JSON_EXTRACT(k.attrs, '$.storage')) = '256G'
\t\`).Scan(&plan)
\tfmt.Println("当前未建生成列索引的执行计划:\\n", strings.TrimSpace(plan))
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE categories (
\t\t\tid INT UNSIGNED PRIMARY KEY,
\t\t\tkind ENUM('backend','frontend') NOT NULL,
\t\t\tname VARCHAR(64) NOT NULL
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tCREATE TABLE category_mappings (
\t\t\tfrontend_id INT UNSIGNED NOT NULL,
\t\t\tbackend_id INT UNSIGNED NOT NULL,
\t\t\tPRIMARY KEY (frontend_id, backend_id)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tALTER TABLE spus CHANGE COLUMN category_id backend_cat_id INT UNSIGNED NOT NULL DEFAULT 0;
\t\tALTER TABLE skus
\t\t\tADD COLUMN backend_cat_id INT UNSIGNED NOT NULL DEFAULT 0 AFTER spu_id,
\t\t\tADD COLUMN attrs JSON NULL AFTER spec_name,
\t\t\tADD COLUMN spec_color VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.color'))) VIRTUAL,
\t\t\tADD COLUMN spec_storage VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.storage'))) VIRTUAL,
\t\t\tADD KEY idx_cat_specs (backend_cat_id, spec_color, spec_storage);
\t\tINSERT INTO categories VALUES (101, 'backend', '智能手机'), (102, 'backend', '降噪耳机'), (901, 'frontend', '极客数码馆');
\t\tINSERT INTO category_mappings VALUES (901, 101), (901, 102);
\t\tINSERT INTO spus(id, backend_cat_id, title) VALUES (1, 101, '小欢甄选 Pro Max'), (2, 102, '小欢甄选降噪耳机');
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, backend_cat_id, sku_code, attrs, price_cents, stock) VALUES (?, ?, ?, ?, ?, 20)")
\tcolors := []string{"black", "silver", "blue", "titanium"}
\tstorages := []string{"128G", "256G", "512G"}
\tfor i := 1; i <= 1800; i++ {
\t\tcatID, spuID := 101, 1
\t\tif i%2 == 0 { catID, spuID = 102, 2 }
\t\tattrJSON := fmt.Sprintf(\`{"color":"%s","storage":"%s","brand":"XiaohuanSelect"}\`, colors[i%4], storages[(i/4)%3])
\t\tif _, err := stmt.ExecContext(ctx, spuID, catID, fmt.Sprintf("SKU-%05d", i), attrJSON, 199900+i*10); err != nil { return err }
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE skus")

\tvar plan string
\t_ = db.QueryRowContext(ctx, \`
\t\tEXPLAIN FORMAT=TREE
\t\tSELECT k.id, k.sku_code, k.price_cents
\t\tFROM category_mappings m
\t\tJOIN skus k ON k.backend_cat_id = m.backend_id
\t\tWHERE m.frontend_id = 901 AND k.spec_color = 'black' AND k.spec_storage = '256G'
\t\`).Scan(&plan)
\tfmt.Println("修复后执行计划:\\n", strings.TrimSpace(plan))
\treturn nil`,
    verify: `var matched int
errCnt := db.QueryRowContext(ctx, \`
	SELECT COUNT(*)
	FROM category_mappings m
	JOIN skus k ON k.backend_cat_id = m.backend_id
	WHERE m.frontend_id = 901
	  AND JSON_UNQUOTE(JSON_EXTRACT(k.attrs, '$.color')) = 'black'
	  AND JSON_UNQUOTE(JSON_EXTRACT(k.attrs, '$.storage')) = '256G'
\`).Scan(&matched)
expect("前台极客数码馆覆盖两个后台类目，精准命中 150 个 black+256G SKU", errCnt == nil && matched == 150, fmt.Sprintf("matched=%d err=%v", matched, errCnt))

var genColCnt int
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='lab' AND TABLE_NAME='skus' AND EXTRA LIKE '%VIRTUAL GENERATED%'").Scan(&genColCnt)
expect("skus 已演进增加 spec_color / spec_storage 虚拟生成列", genColCnt >= 2, fmt.Sprintf("virtual_cols=%d", genColCnt))

var tree string
errTree := db.QueryRowContext(ctx, \`
	EXPLAIN FORMAT=TREE
	SELECT k.id, k.sku_code, k.price_cents
	FROM category_mappings m
	JOIN skus k ON k.backend_cat_id = m.backend_id
	WHERE m.frontend_id = 901 AND k.spec_color = 'black' AND k.spec_storage = '256G'
\`).Scan(&tree)
expect("多维规格筛选命中生成列联合索引（无 Table scan）", errTree == nil && strings.Contains(tree, "Index lookup") && !strings.Contains(tree, "Table scan"), strings.TrimSpace(tree))`,
    task: '在已有 `spus`/`skus` 基线上：① 在 `category_mappings` 补齐 `901 → 102` 映射；② 用 `ALTER TABLE skus` 新增 `spec_color`、`spec_storage` 两个 `VIRTUAL` 生成列并建立 `idx_cat_specs (backend_cat_id, spec_color, spec_storage)`，使前台筛选命中 150 条且无全表扫描。',
    hints: [
      '在 `ALTER TABLE skus` 中加上 `ADD COLUMN spec_color VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, \'$.color\'))) VIRTUAL` 与 `spec_storage`。',
      '补上 `ADD KEY idx_cat_specs (backend_cat_id, spec_color, spec_storage)` 并往 `category_mappings` 插入 `(901, 102)`。'
    ],
    question: '为什么电商 SKU 规格表在 MySQL 8 中推荐用 `JSON + VIRTUAL 生成列二级索引`，而不是把生成列设为 `STORED`？',
    options: [
      '`STORED` 生成列不能建索引',
      '`VIRTUAL` 生成列不占聚簇表主数据页空间、支持 `ALGORITHM=INSTANT` 在线新增，且二级索引 B+Tree 仍会物理存储其值供极速查询',
      '`VIRTUAL` 生成列会自动跳过 SQL 类型检查',
      '`JSON` 列只能配合 `VIRTUAL` 使用，不能用 `STORED`'
    ],
    answer: 1,
    explanation: '`VIRTUAL` 列把“灵活无冗余的聚簇表”与“物理有序的高效二级索引”合二为一，是现代 MySQL 8 电商规格体系的标准解法。',
    source: 'MySQL 8.4 Reference Manual - Secondary Indexes and Generated Columns'
  },
  {
    id: 'db-sql-safety',
    module: '01 · 货架领域建模与 MVP 建表',
    tag: '货架坑位 · 定时上下架 · 防注入',
    shortTitle: 'Day 3：货架陈列建表与安全查询服务',
    title: '货架运营域设计：M:N 坑位编排表（shelves/shelf_items）与防 SQL 注入',
    minutes: 20,
    kind: '真实实验',
    goal: '把已建成的 `spus` 正式挂上运营货架！设计并创建 `shelves` 与 `shelf_items` M:N 坑位编排表（支持锁坑置顶 `pin_slot` 与定时上下架），并用 `?` 参数化查询 + `ErrNoRows` + `sql.NullString` 筑牢 Go 服务接口防线。',
    scenario: {
      title: '【小欢甄选 Day 3】商品要摆上多个主题货架，但按货架编码查询刚上线就被 `\' OR \'1\'=\'1` 拖出未公开新品！',
      problem: '商品与类目已经就位，运营需要在「首页精选」「新人特惠」等货架中挂载多个商品（同一商品可上多个货架，且每个货架有独立的锁坑置顶与权重排序）。同时开发写 `GetPublicShelf(code)` 时用了 `fmt.Sprintf` 拼接 SQL，被测试一行注入载荷绕过了 `visible = 1` 限制，还因 `subtitle` 为 NULL 导致 `Scan` 崩溃！',
      impact: '多对多关系绝不能在 `spus` 里塞逗号拼接的 `shelf_ids = "1,3,5"`，必须建中间表 `shelf_items`；而 Go 后端任何未走 `?` 参数化占位符的外部输入，都是敞开大门的拖库漏洞！'
    },
    deliverable: {
      inherited: '已建成 `categories`、`category_mappings`、`spus`、`skus`',
      items: [
        { action: 'add', target: 'shelves 表', detail: 'C 端货架频道表：含唯一 shelf_code、可空 subtitle、visible 与定时 start_at/end_at' },
        { action: 'add', target: 'shelf_items 表', detail: 'M:N 坑位表：uk_shelf_spu 唯一约束、pin_slot 锁坑置顶与 sort_weight 排序' },
        { action: 'service', target: 'getPublicShelf & mountSPU', detail: 'Go 服务：参数化防注入查询货架元信息，挂载首批商品进首页货架' }
      ],
      serviceOutput: 'ShelfService.GetPublicShelf(code)：免疫 SQL 注入、优雅区分 ErrNoRows 与 NULL 副标题',
      verificationGoal: '建成 shelves + shelf_items 挂载商品，阻断 SQL 注入载荷且 NULL 副标题正常展示',
      mallTables: ['spus', 'skus', 'categories', 'category_mappings', 'shelves', 'shelf_items']
    },
    commands: [
      { cmd: 'UNIQUE KEY uk_shelf_spu (shelf_id, spu_id)', desc: '货架-商品中间表复合唯一键：防同一货架重复挂同一商品' },
      { cmd: 'db.QueryRowContext(ctx, "SELECT ... WHERE shelf_code = ? AND visible = 1", code)', desc: '参数化占位符 ?：让用户输入永远被当作纯字符串数据' },
      { cmd: 'errors.Is(err, sql.ErrNoRows)', desc: '区分“货架不存在/未公开”与数据库系统异常' },
      { cmd: 'var subtitle sql.NullString', desc: '安全扫描允许为 NULL 的副标题，防止 Scan 直接报错' }
    ],
    body: `### 承接第 2 节：把已有商品（\`spus\`）正式摆上运营货架

前两节我们建好了商品、类目与规格索引底座。今天进入**货架陈列编排域**：运营要建「首页精选 \`home_featured\`」「清仓特惠」等多个主题货架，把 \`spus\` 里的商品按规则摆上去，还要给货架接口加上“防 SQL 注入”和“防空值崩溃”防护！

---

### 1. 本节模型设计：先看数据行，理解为什么必须建 \`shelves\` + \`shelf_items\`

运营常提一个需求：“**款 A 手机**在「首页精选」锁定第 1 坑位且周五限时开卖；同一款手机在「新人专享」则排第 8 位，不用锁坑！”

- 如果偷懒在 \`spus\` 表加字段（比如 \`shelf_ids = "1,2"\` + \`sort_weight\`）：
  1. \`spus\` 只有 1 行，根本放不下同一个商品在两个货架**各自独立**的排名、锁坑位和上线时间；
  2. 逗号字符串 \`"1,2"\` 照样走不了索引！
- **正解（和第 2 节类似的多对多关系表，只是这次连线本身带着属性）**：拆出 **货架主表 \`shelves\`** 和 **货架坑位表 \`shelf_items\`**：

**① \`shelves\`（管货架容器本身）：**
| \`id\` | \`shelf_code\` | \`name\` | \`subtitle\` | \`visible\` |
| --- | --- | --- | --- | --- |
| 1 | \`home_featured\` | 首页精选 | 每日甄选爆款 | 1（公开） |
| 2 | \`internal_secret\` | 内部预展 | \`NULL\`（尚未填） | 0（未公开） |

**② \`shelf_items\`（管“哪个商品摆在哪个货架的哪个坑位”）：**
| \`shelf_id\` | \`spu_id\` | \`pin_slot\`（置顶坑位） | \`sort_weight\` | \`on_sale\` |
| --- | --- | --- | --- | --- |
| 1 | 101 | \`1\`（强锁第 1 坑） | 10 | 1 |
| 1 | 102 | \`NULL\`（不强锁，按权重排） | 90 | 1 |
| 2 | 101 | \`NULL\` | 20 | 1 |

看表结构里两条关键约束/索引的设计用意：
- **\`UNIQUE KEY uk_shelf_spu (shelf_id, spu_id)\`**：用复合唯一键从物理层锁死“同一款商品在同一个货架上只能挂 1 次”，防止重复插两条导致页面出现两张一模一样的卡片；
- **\`KEY idx_shelf_rank (shelf_id, on_sale, sort_weight, id)\`**：按货架、上架状态和权重排好顺序，后续查询货架商品列表就能顺着这棵索引树直接拿走有序结果。

---

### 2. SQL 注入是怎么发生的？一行拼接如何变成“拖库漏洞”？

千万不要用字符串拼接构造 SQL！对比这两种写法的语法解析过程：

- **错误写法（字符串拼接）**：
  \`\`\`go
  sqlStr := fmt.Sprintf("SELECT name, subtitle FROM shelves WHERE shelf_code = '%s' AND visible = 1", input)
  \`\`\`
  假如黑客在前端接口传参：\`input = "' OR '1'='1' -- "\`，拼完之后送给 MySQL 解析器看到的是：
  \`\`\`sql
  SELECT name, subtitle FROM shelves WHERE shelf_code = '' OR '1'='1' -- ' AND visible = 1
  \`\`\`
  - \`'1'='1'\` **永远为真**，导致全表所有货架全部命中；
  - 后面的 \`-- \` 是 SQL 单行注释符，**直接把后面的 \`AND visible = 1\` 全部注释作废**！本该隐藏的 \`internal_secret\` 未公开货架当场泄漏！

- **正确写法（\`?\` 参数化占位符）**：
  \`\`\`go
  db.QueryRowContext(ctx, "SELECT name, subtitle FROM shelves WHERE shelf_code = ? AND visible = 1", input)
  \`\`\`
  MySQL 先把 SQL 语法树固定编译好（\`?\` 就是一个纯字符串参数槽位），再把 \`input\` 当成普通字面值塞进槽位里查找——哪怕 \`input\` 里写满单引号和 \`--\`，MySQL 也只会老老实实去找一个名字真的叫 \`"' OR '1'='1' -- "\` 的货架，结果查不到，安全返回空！
  *(注：\`?\` 只能替换“值”，不能替换列名或 \`ASC/DESC\`。如果前台要选排序字段，必须在 Go 代码用 \`switch\` 白名单写死映射！)*

---

### 3. Go \`database/sql\` 新手必防的两个运行时错误

1. **查不到行不是系统错误**：当 \`QueryRowContext(...).Scan(...)\` 查无数据时，Go 会返回 \`sql.ErrNoRows\`。一定要用 \`errors.Is(err, sql.ErrNoRows)\` 判断并返回正常的业务 404，不要当成 500 报错报警；
2. **表里可空 \`NULL\` 列直接 \`Scan\` 到 \`string\` 会报错**：上面示例表里 \`internal_secret\` 的 \`subtitle\` 是 \`NULL\`，Go 原生 \`string\` 类型接不住 \`NULL\`，会报 \`converting NULL to string is unsupported\`！要么在 Go 用 **\`sql.NullString\`** 接收，要么在 SQL 里写 \`COALESCE(subtitle, '')\` 兜底成空字符串。

> **下一步演进预告**：货架 \`shelves\`、坑位 \`shelf_items\` 与 \`spus\` / \`skus\` 已经连成一片！第 4 节我们立刻把这 4 张真表用 SQL 拼成 C 端货架商品卡列表（\`ListShelfCards\`），亲手踩一踩 \`LEFT JOIN\` 把右表条件写进 \`WHERE\` 的经典天坑！`,
    pitfalls: [
      {
        wrong: '在 `spus` 表里加一列 `shelf_ids = "1,2,5"` 存所属货架。',
        right: '反范式逗号拼接既无法走索引查某货架商品，也无法维护各自货架的 `pin_slot` 置顶与 `sort_weight` 权重！必须建中间表 `shelf_items`。'
      },
      {
        wrong: '想让 C 端动态选择“按价格升序”或“按销量降序”，把列名传给 `ORDER BY ?`。',
        right: '`?` 只能绑定值，不能绑定列名或排序关键字！动态排序必须用 Go 白名单 `switch/map` 映射写死的合法 SQL 片段。'
      }
    ],
    comparison: [
      { name: 'M:N 中间表 shelf_items', strength: '支持独立置顶坑位、排序权重、定时上下架与唯一约束', cost: '查询货架商品需联查 shelf_items' },
      { name: '参数化占位符 (?)', strength: '从词法/协议层根治 SQL 注入，零绕过可能', cost: '列名/排序方向需辅以白名单映射' }
    ],
    references: [
      { title: 'Go Official Docs · Avoiding SQL injection risk', note: 'Go 官方 database/sql 参数化防注入与白名单规范', url: 'https://go.dev/doc/database/sql-injection' }
    ],
    baseSchema: BASE_SCHEMA_AFTER_L02,
    imports: ['errors'],
    example: `\t// 1) 在已有 categories/spus/skus 基础上，新增货架表 shelves 与坑位关系表 shelf_items
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE shelves (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tshelf_code VARCHAR(32) NOT NULL,
\t\t\tname VARCHAR(64) NOT NULL,
\t\t\tsubtitle VARCHAR(120) NULL,
\t\t\tvisible TINYINT UNSIGNED NOT NULL DEFAULT 1,
\t\t\tstart_at DATETIME NULL,
\t\t\tend_at DATETIME NULL,
\t\t\tUNIQUE KEY uk_shelf_code (shelf_code)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tCREATE TABLE shelf_items (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tshelf_id BIGINT UNSIGNED NOT NULL,
\t\t\tspu_id BIGINT UNSIGNED NOT NULL,
\t\t\tpin_slot INT UNSIGNED NULL,
\t\t\tsort_weight INT NOT NULL DEFAULT 0,
\t\t\ton_sale TINYINT UNSIGNED NOT NULL DEFAULT 1,
\t\t\tstart_at DATETIME NULL,
\t\t\tend_at DATETIME NULL,
\t\t\tUNIQUE KEY uk_shelf_spu (shelf_id, spu_id),
\t\t\tKEY idx_shelf_rank (shelf_id, on_sale, sort_weight, id)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tCREATE TABLE shelf_audit (case_name VARCHAR(32) PRIMARY KEY, passed TINYINT NOT NULL, detail VARCHAR(120) NOT NULL) ENGINE=InnoDB;

\t\tINSERT INTO spus(id, backend_cat_id, title) VALUES (101, 102, '小欢甄选降噪耳机 Pro');
\t\tINSERT INTO shelves(id, shelf_code, name, subtitle, visible) VALUES
\t\t\t(1, 'internal_secret', '双11内部底价预展', NULL, 0),
\t\t\t(2, 'home_featured', '首页精选货架', NULL, 1);
\t\tINSERT INTO shelf_items(shelf_id, spu_id, pin_slot, sort_weight) VALUES (2, 101, 1, 100);
\t\`)
\tif err != nil { return err }

\t// 2) Go 服务能力：安全查询公开货架元信息
\tgetPublicShelf := func(code string) (found bool, name, subtitle string, err error) {
\t\tvar nullSub sql.NullString
\t\terr = db.QueryRowContext(ctx,
\t\t\t"SELECT name, subtitle FROM shelves WHERE shelf_code = ? AND visible = 1",
\t\t\tcode,
\t\t).Scan(&name, &nullSub)
\t\tif errors.Is(err, sql.ErrNoRows) { return false, "", "", nil }
\t\tif err != nil { return false, "", "", err }
\t\treturn true, name, nullSub.String, nil
\t}

\tf1, n1, _, err := getPublicShelf("' OR '1'='1' -- ")
\tif err != nil { return err }
\t_, _ = db.ExecContext(ctx, "INSERT INTO shelf_audit VALUES ('injection_blocked', ?, ?)", !f1, fmt.Sprintf("found=%v name=%s", f1, n1))

\tf2, n2, sub2, err := getPublicShelf("home_featured")
\tif err != nil { return err }
\t_, _ = db.ExecContext(ctx, "INSERT INTO shelf_audit VALUES ('public_null_subtitle', ?, ?)", f2 && n2 == "首页精选货架", fmt.Sprintf("found=%v name=%s sub=%q", f2, n2, sub2))

\tfmt.Printf("已建成 shelves + shelf_items 挂载商品 -> 注入拦截=%v | 公开货架(NULL副标题)展示=%v\\n", !f1, f2)
\treturn nil`,
    challenge: `\t// 故障复现：新增 shelves + shelf_items 后，getPublicShelf 使用 fmt.Sprintf 拼接 shelf_code 造成 SQL 注入泄露内部货架，
\t// 且直接用普通 string Scan 允许为 NULL 的 subtitle 导致正常访问 home_featured 崩溃！
\t// 请用 ? 参数化查询 + sql.NullString + errors.Is(err, sql.ErrNoRows) 修复。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE shelves (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tshelf_code VARCHAR(32) NOT NULL,
\t\t\tname VARCHAR(64) NOT NULL,
\t\t\tsubtitle VARCHAR(120) NULL,
\t\t\tvisible TINYINT UNSIGNED NOT NULL DEFAULT 1,
\t\t\tstart_at DATETIME NULL,
\t\t\tend_at DATETIME NULL,
\t\t\tUNIQUE KEY uk_shelf_code (shelf_code)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tCREATE TABLE shelf_items (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tshelf_id BIGINT UNSIGNED NOT NULL,
\t\t\tspu_id BIGINT UNSIGNED NOT NULL,
\t\t\tpin_slot INT UNSIGNED NULL,
\t\t\tsort_weight INT NOT NULL DEFAULT 0,
\t\t\ton_sale TINYINT UNSIGNED NOT NULL DEFAULT 1,
\t\t\tstart_at DATETIME NULL,
\t\t\tend_at DATETIME NULL,
\t\t\tUNIQUE KEY uk_shelf_spu (shelf_id, spu_id),
\t\t\tKEY idx_shelf_rank (shelf_id, on_sale, sort_weight, id)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tCREATE TABLE shelf_audit (case_name VARCHAR(32) PRIMARY KEY, passed TINYINT NOT NULL, detail VARCHAR(120) NOT NULL) ENGINE=InnoDB;

\t\tINSERT INTO spus(id, backend_cat_id, title) VALUES (101, 102, '小欢甄选降噪耳机 Pro');
\t\tINSERT INTO shelves(id, shelf_code, name, subtitle, visible) VALUES
\t\t\t(1, 'internal_secret', '双11内部底价预展', NULL, 0),
\t\t\t(2, 'home_featured', '首页精选货架', NULL, 1);
\t\tINSERT INTO shelf_items(shelf_id, spu_id, pin_slot, sort_weight) VALUES (2, 101, 1, 100);
\t\`)
\tif err != nil { return err }

\tgetPublicShelf := func(code string) (found bool, name, subtitle string, err error) {
\t\t// Bug 1: 字符串拼接 SQL 注入漏洞！
\t\tq := fmt.Sprintf("SELECT name, subtitle FROM shelves WHERE shelf_code = '%s' AND visible = 1", code)
\t\t// Bug 2: 普通 string 扫描 NULL 列报错！
\t\terr = db.QueryRowContext(ctx, q).Scan(&name, &subtitle)
\t\tif errors.Is(err, sql.ErrNoRows) { return false, "", "", nil }
\t\tif err != nil { return false, "", "", err }
\t\treturn true, name, subtitle, nil
\t}

\tf1, n1, _, err1 := getPublicShelf("' OR '1'='1' -- ")
\t_, _ = db.ExecContext(ctx, "INSERT INTO shelf_audit VALUES ('injection_blocked', ?, ?)", err1 == nil && !f1, fmt.Sprintf("found=%v name=%s err=%v", f1, n1, err1))

\tf2, n2, sub2, err2 := getPublicShelf("home_featured")
\t_, _ = db.ExecContext(ctx, "INSERT INTO shelf_audit VALUES ('public_null_subtitle', ?, ?)", err2 == nil && f2 && n2 == "首页精选货架", fmt.Sprintf("found=%v name=%s sub=%q err=%v", f2, n2, sub2, err2))

\tfmt.Printf("当前结果 -> 注入拦截=%v (err=%v) | 公开货架展示=%v (err=%v)\\n", !f1, err1, f2, err2)
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE shelves (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tshelf_code VARCHAR(32) NOT NULL,
\t\t\tname VARCHAR(64) NOT NULL,
\t\t\tsubtitle VARCHAR(120) NULL,
\t\t\tvisible TINYINT UNSIGNED NOT NULL DEFAULT 1,
\t\t\tstart_at DATETIME NULL,
\t\t\tend_at DATETIME NULL,
\t\t\tUNIQUE KEY uk_shelf_code (shelf_code)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tCREATE TABLE shelf_items (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tshelf_id BIGINT UNSIGNED NOT NULL,
\t\t\tspu_id BIGINT UNSIGNED NOT NULL,
\t\t\tpin_slot INT UNSIGNED NULL,
\t\t\tsort_weight INT NOT NULL DEFAULT 0,
\t\t\ton_sale TINYINT UNSIGNED NOT NULL DEFAULT 1,
\t\t\tstart_at DATETIME NULL,
\t\t\tend_at DATETIME NULL,
\t\t\tUNIQUE KEY uk_shelf_spu (shelf_id, spu_id),
\t\t\tKEY idx_shelf_rank (shelf_id, on_sale, sort_weight, id)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tCREATE TABLE shelf_audit (case_name VARCHAR(32) PRIMARY KEY, passed TINYINT NOT NULL, detail VARCHAR(120) NOT NULL) ENGINE=InnoDB;

\t\tINSERT INTO spus(id, backend_cat_id, title) VALUES (101, 102, '小欢甄选降噪耳机 Pro');
\t\tINSERT INTO shelves(id, shelf_code, name, subtitle, visible) VALUES
\t\t\t(1, 'internal_secret', '双11内部底价预展', NULL, 0),
\t\t\t(2, 'home_featured', '首页精选货架', NULL, 1);
\t\tINSERT INTO shelf_items(shelf_id, spu_id, pin_slot, sort_weight) VALUES (2, 101, 1, 100);
\t\`)
\tif err != nil { return err }

\tgetPublicShelf := func(code string) (found bool, name, subtitle string, err error) {
\t\tvar nullSub sql.NullString
\t\terr = db.QueryRowContext(ctx,
\t\t\t"SELECT name, subtitle FROM shelves WHERE shelf_code = ? AND visible = 1",
\t\t\tcode,
\t\t).Scan(&name, &nullSub)
\t\tif errors.Is(err, sql.ErrNoRows) { return false, "", "", nil }
\t\tif err != nil { return false, "", "", err }
\t\treturn true, name, nullSub.String, nil
\t}

\tf1, n1, _, err1 := getPublicShelf("' OR '1'='1' -- ")
\t_, _ = db.ExecContext(ctx, "INSERT INTO shelf_audit VALUES ('injection_blocked', ?, ?)", err1 == nil && !f1, fmt.Sprintf("found=%v name=%s err=%v", f1, n1, err1))

\tf2, n2, sub2, err2 := getPublicShelf("home_featured")
\t_, _ = db.ExecContext(ctx, "INSERT INTO shelf_audit VALUES ('public_null_subtitle', ?, ?)", err2 == nil && f2 && n2 == "首页精选货架", fmt.Sprintf("found=%v name=%s sub=%q err=%v", f2, n2, sub2, err2))

\tfmt.Printf("修复完成 -> 注入拦截=%v | 公开货架展示=%v\\n", !f1, f2)
\treturn nil`,
    verify: `var p1, p2, itemCnt int
var d1, d2 string
_ = db.QueryRowContext(ctx, "SELECT passed, detail FROM shelf_audit WHERE case_name='injection_blocked'").Scan(&p1, &d1)
_ = db.QueryRowContext(ctx, "SELECT passed, detail FROM shelf_audit WHERE case_name='public_null_subtitle'").Scan(&p2, &d2)
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM shelf_items").Scan(&itemCnt)
expect("已建 shelf_items 并将商品挂载至公开货架", itemCnt >= 1, fmt.Sprintf("shelf_items=%d", itemCnt))
expect("SQL 注入载荷无法拖出内部隐藏货架", p1 == 1, d1)
expect("subtitle 为 NULL 的公开货架正常渲染无 Scan 崩溃", p2 == 1, d2)`,
    task: '修复 `getPublicShelf`：① 使用 `?` 参数化占位符拦截 SQL 注入；② 使用 `sql.NullString` 安全扫描可空副标题 `subtitle`，保证隐藏货架不泄露且公开货架正常展示。',
    hints: [
      '删掉 `fmt.Sprintf`，改用 `db.QueryRowContext(ctx, "SELECT name, subtitle FROM shelves WHERE shelf_code = ? AND visible = 1", code)`。',
      '用 `var nullSub sql.NullString` 接收 `subtitle`，再返回 `nullSub.String`。'
    ],
    question: 'C 端商品详情接口允许前端传 `sort=price_asc` 或 `sort=sales_desc` 动态决定排序，怎样写才安全？',
    options: [
      '用 `ORDER BY ?` 直接绑定前端参数',
      '用白名单 `switch/map` 把前端枚举值映射到写死的合法 SQL 排序子句，拒绝一切未知值',
      '过滤掉前端字符串里的空格和分号后直接拼接',
      '把排序逻辑全部改成在 MySQL 触发器里完成'
    ],
    answer: 1,
    explanation: '`?` 只能绑定值，绑定到 `ORDER BY ?` 会失效；黑名单替换永远有绕过风险。只有白名单映射既防注入又代码清晰。',
    source: 'Go Official Docs - Avoiding SQL Injection'
  },
  {
    id: 'db-joins-null',
    module: '01 · 货架领域建模与 MVP 建表',
    tag: '货架拼装 · LEFT JOIN',
    shortTitle: 'Day 4：货架商品卡 4 表联查与 NULL 陷阱',
    title: '组装 C 端货架商品卡：shelves + shelf_items + spus + skus 联查与 NULL 三值逻辑',
    minutes: 20,
    kind: '真实实验',
    goal: '直接基于前 3 节建好的 4 张真表（`shelves`、`shelf_items`、`spus`、`skus`），编写 C 端货架商品卡聚合查询 `ListShelfCards`；亲手排查“右表过滤写进 `WHERE` 导致缺货与预售品从货架蒸发”的经典 Bug！',
    scenario: {
      title: '【小欢甄选 Day 4】货架上配置的“限量键盘（售罄）”和“预售手表（待配 SKU）”在 App 列表里凭空消失了！',
      problem: 'C 端打开「首页精选」货架时，需要展示坑位上全部在售 SPU 的「在售 SKU 数量」与「最低起售价（无在售规格则展示 0 元“补货中”）」。开发写了 `FROM shelf_items si JOIN spus s ... LEFT JOIN skus k ON k.spu_id = s.id WHERE k.on_sale = 1`——结果两款无在售 SKU 的货架商品瞬间消失！',
      impact: '在 SQL 中，**`ON` 决定右表哪些行参与配对，`WHERE` 在配对完成后对整行做生死裁决**。右表条件放进 `WHERE` 后，原本被 `LEFT JOIN` 贴心补出 `NULL` 的左表商品全因 `NULL = 1` 判为 UNKNOWN 而被误杀！'
    },
    deliverable: {
      inherited: '已建成 `categories`、`category_mappings`、`spus`、`skus`、`shelves`、`shelf_items`（6 张基石表）',
      items: [
        { action: 'service', target: 'listShelfCards(shelfCode)', detail: '4 表联查货架商品卡：坑位置顶排序 + 在售规格数 + 最低起售价' },
        { action: 'evolve', target: '修正 JOIN 过滤位置', detail: '将 k.on_sale = 1 从 WHERE 移入 LEFT JOIN ON，并用 COUNT(k.id) + COALESCE' }
      ],
      serviceOutput: 'ShelfService.ListShelfCards(shelfCode)：正确渲染含在售/售罄/预售全状态货架卡',
      verificationGoal: '保留全部 3 款货架商品，耳机(29900)、键盘(0 规格 0 元)、手表(0 规格 0 元)统计精确',
      mallTables: ['spus', 'skus', 'categories', 'category_mappings', 'shelves', 'shelf_items']
    },
    commands: [
      { cmd: 'LEFT JOIN skus k ON k.spu_id = s.id AND k.on_sale = 1', desc: '右表过滤放 ON：保留全部货架 SPU，无在售 SKU 时右表补 NULL' },
      { cmd: 'COUNT(k.id) -- 而非 COUNT(*)', desc: '统计在售规格数必须写 COUNT(右表非空列)，避免 NULL 行被误算成 1' },
      { cmd: 'COALESCE(MIN(k.price_cents), 0)', desc: '把缺货商品的 NULL 最低价安全转为 0，防止 Go Scan 报错' }
    ],
    body: `### 承接第 3 节：用建好的 4 张真表拼出「首页精选」C 端货架商品卡

前 3 节我们已经把商品、规格和货架建在数据库里。现在来拼首页第一屏接口：**列出「首页精选」货架上每款商品的“标题、当前有几个在售 SKU、最低起售价是多少（缺货或预售先展示 0 元补货中）”**。

先看此时库里的 3 款测试商品数据，心里有具体画面再看 SQL：

| \`spus.id\` | 商品名称 | 下属 \`skus\` 明细行现状 | 首页期望展示 |
| --- | --- | --- | --- |
| \`101\` | 旗舰无线耳机 | 2 条在售 SKU（\`on_sale=1\`：299 元、399 元） | 2 个在售规格，最低 **299 元** |
| \`102\` | 限量机械键盘 | 1 条下架 SKU（\`on_sale=0\`，暂售罄） | **必须保留卡片！**显示 0 规格、0 元（补货中） |
| \`103\` | 预售智能手表 | **0 条 SKU**（刚挂上货架预热，尚未配规格） | **必须保留卡片！**显示 0 规格、0 元（敬请期待） |

---

### 1. 步步拆解：为什么把 \`k.on_sale = 1\` 写进 \`WHERE\` 会误杀售罄与预售商品？

初学者极容易顺手写出这条看似很合理的 SQL：
\`\`\`sql
FROM shelf_items si
JOIN spus s ON s.id = si.spu_id
LEFT JOIN skus k ON k.spu_id = s.id
WHERE k.on_sale = 1;  -- ❌ 致命错误位置！
\`\`\`

看 MySQL 执行这条语句时**中间两步生成的真实临时结果集**，一切瞬间明白：

**第一步：先执行 \`LEFT JOIN skus k ON k.spu_id = s.id\`（左表全部保留，右表配不上补 \`NULL\`）**
| \`s.id\` | 商品名称 | 配对到的 \`k.id\` | 配对到的 \`k.on_sale\` | \`k.price_cents\` |
| --- | --- | --- | --- | --- |
| 101 | 无线耳机 | 1001 | \`1\` | 29900 |
| 101 | 无线耳机 | 1002 | \`1\` | 39900 |
| 102 | 机械键盘 | 1003 | \`0\` | 59900 |
| 103 | 智能手表 | \`NULL\` | \`NULL\` | \`NULL\` |

**第二步：再拿着上面 4 行去执行 \`WHERE k.on_sale = 1\`（注意 SQL 的三值逻辑！）**
- 前两行耳机 \`1 = 1\` → 真，**留下**；
- 第 3 行机械键盘 \`0 = 1\` → 假，**整行踢掉！**
- 第 4 行智能手表 \`NULL = 1\` → 在 SQL 里，**任何东西和 \`NULL\` 比较（包括 \`= NULL\`、\`!= 1\`）都不是 TRUE，而是 \`UNKNOWN\`**，而 \`WHERE\` 只放行判定为 TRUE 的行 → **也被整行踢掉！**
- 最终货架只剩耳机 1 款商品，你辛辛苦苦写的 \`LEFT JOIN\` 在不知不觉中**退化成了 \`INNER JOIN\`**！

---

### 2. 正确解法：右表过滤写进 \`ON\` + 用 \`COUNT(k.id)\` 代替 \`COUNT(*)\`

把对右表 \`skus\` 的筛选挪到 \`ON\` 里，并补上坑位置顶排序与空值兜底：
\`\`\`sql
SELECT s.id, s.title,
       COUNT(k.id) AS active_sku_cnt,
       COALESCE(MIN(k.price_cents), 0) AS min_price_cents
FROM shelves sh
JOIN shelf_items si ON si.shelf_id = sh.id AND si.on_sale = 1
JOIN spus s ON s.id = si.spu_id AND s.status = 1
LEFT JOIN skus k ON k.spu_id = s.id AND k.on_sale = 1
WHERE sh.shelf_code = 'home_featured' AND sh.visible = 1
GROUP BY s.id, s.title, si.pin_slot, si.sort_weight
ORDER BY (si.pin_slot IS NULL), si.pin_slot ASC, si.sort_weight DESC, s.id ASC;
\`\`\`

逐一拆解上面 SQL 里 **4 个生产级关键写法**：
1. **\`LEFT JOIN ... ON k.spu_id = s.id AND k.on_sale = 1\`**：先筛出右表里在售的 SKU 再去配对左表；机械键盘配不到在售 SKU，**左表行依然完整保留**，只是右表列全部补 \`NULL\`，然后再也没有后面的 \`WHERE\` 去杀它；
2. **为什么统计在售数必须写 \`COUNT(k.id)\` 而不是 \`COUNT(*)\`？**
   - \`COUNT(*)\` 统计的是**分组里一共有多少行**——智能手表经过 \`LEFT JOIN\` 占着 1 行（只是右半边全为 \`NULL\`），\`COUNT(*)\` 会**错误地算出 1 个在售规格**！
   - **\`COUNT(列名)\` 会自动跳过 \`NULL\` 值**！手表的 \`k.id\` 为 \`NULL\`，\`COUNT(k.id)\` 才会准确返回 \`0\`；
3. **\`COALESCE(MIN(k.price_cents), 0)\`**：手表和缺货键盘算 \`MIN(k.price_cents)\` 得到 \`NULL\`，直接往 Go \`int64\` 扫描会报类型错误，\`COALESCE(..., 0)\` 把 \`NULL\` 安全转成 \`0\`；
4. **置顶排序技巧 \`ORDER BY (si.pin_slot IS NULL), si.pin_slot ASC\`**：为什么不用直接 \`ORDER BY si.pin_slot ASC\`？因为在 MySQL 里升序排序会把 \`NULL\` 排在最前面（把没置顶的商品全排到置顶坑前面去了）！先按 \`(si.pin_slot IS NULL)\` 排（有值的为 \`0 = FALSE\`，\`NULL\` 的为 \`1 = TRUE\`），就能稳稳保证锁定第 1、第 2 坑位的商品排在最前，其余再按 \`sort_weight DESC\`！

> **下一步演进预告**：货架列表卡片能精准渲染了！紧接着第 5 节运营要给每个垂直类目自动计算「爆款 Top-2 榜单」，我们给 \`spus\` 扩展销量列并使用 MySQL 8 CTE + 窗口函数一招搞定分组 Top-N！`,
    pitfalls: [
      {
        wrong: '用 `WHERE k.id = NULL` 去找还没有配 SKU 的空壳商品。',
        right: 'SQL 中任何值与 `NULL` 用 `=` 或 `!=` 比较结果都是 `UNKNOWN`，查空必须写 `IS NULL`！'
      },
      {
        wrong: '`LEFT JOIN skus k` 后写 `COUNT(*)` 统计每个 SPU 的在售 SKU 数。',
        right: '没有在售 SKU 的 SPU 经 `LEFT JOIN` 后仍占 1 行（右表全为 NULL），`COUNT(*)` 会把 0 算成 1！必须写 `COUNT(k.id)`。'
      }
    ],
    comparison: [
      { name: 'INNER JOIN', strength: '只展示确定有在售 SKU 的商品（纯可购列表）', cost: '预售/缺货商品会自动隐藏，无法做“到货提醒”运营位' },
      { name: 'LEFT JOIN（右表过滤放 ON）', strength: '完整保留所有货架 SPU，灵活区分“在售”与“预售/补货中”', cost: '聚合计数务必写 COUNT(右表列) 并 COALESCE 处理 NULL' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · JOIN Clause & Working with NULL', note: '官方 JOIN 配对规则与三值逻辑说明', url: 'https://dev.mysql.com/doc/refman/8.4/en/join.html' }
    ],
    baseSchema: BASE_SCHEMA_AFTER_L03,
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE shelf_card_view (spu_id BIGINT UNSIGNED PRIMARY KEY, active_sku_cnt INT NOT NULL, min_price_cents BIGINT UNSIGNED NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO shelves(id, shelf_code, name, visible) VALUES (1, 'home_featured', '首页精选', 1);
\t\tINSERT INTO spus(id, backend_cat_id, title, status) VALUES
\t\t\t(101, 102, '旗舰无线耳机', 1), (102, 102, '限量机械键盘', 1), (103, 101, '预售智能手表', 1);
\t\tINSERT INTO shelf_items(shelf_id, spu_id, pin_slot, sort_weight, on_sale) VALUES
\t\t\t(1, 101, 1, 100, 1), (1, 102, NULL, 90, 1), (1, 103, NULL, 80, 1);
\t\tINSERT INTO skus(spu_id, sku_code, price_cents, stock, on_sale) VALUES
\t\t\t(101, 'SKU-101-A', 29900, 20, 1), (101, 'SKU-101-B', 39900, 10, 1), (102, 'SKU-102-A', 59900, 0, 0);
\t\`)
\tif err != nil { return err }

\t// Go 服务能力：4 表联查拼装首页精选货架卡片
\t_, err = db.ExecContext(ctx, \`
\t\tINSERT INTO shelf_card_view(spu_id, active_sku_cnt, min_price_cents)
\t\tSELECT s.id, COUNT(k.id), COALESCE(MIN(k.price_cents), 0)
\t\tFROM shelves sh
\t\tJOIN shelf_items si ON si.shelf_id = sh.id AND si.on_sale = 1
\t\tJOIN spus s ON s.id = si.spu_id AND s.status = 1
\t\tLEFT JOIN skus k ON k.spu_id = s.id AND k.on_sale = 1
\t\tWHERE sh.shelf_code = 'home_featured' AND sh.visible = 1
\t\tGROUP BY s.id
\t\`)
\tif err != nil { return err }

\trows, _ := db.QueryContext(ctx, "SELECT spu_id, active_sku_cnt, min_price_cents FROM shelf_card_view ORDER BY spu_id")
\tdefer rows.Close()
\tfor rows.Next() {
\t\tvar id, cnt, minP int
\t\t_ = rows.Scan(&id, &cnt, &minP)
\t\tfmt.Printf("SPU %d -> 在售 SKU=%d 个 | 起售价=%d 分\\n", id, cnt, minP)
\t}
\treturn nil`,
    challenge: `\t// 故障复现：货架卡片 4 表联查 SQL 把 k.on_sale = 1 写进了 WHERE 并误用 COUNT(*)，
\t// 导致缺货键盘(102)与预售手表(103)全部从货架蒸发！
\t// 请将过滤移入 LEFT JOIN ... ON 子句并改用 COUNT(k.id)，让全部 3 款在架商品完整呈现。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE shelf_card_view (spu_id BIGINT UNSIGNED PRIMARY KEY, active_sku_cnt INT NOT NULL, min_price_cents BIGINT UNSIGNED NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO shelves(id, shelf_code, name, visible) VALUES (1, 'home_featured', '首页精选', 1);
\t\tINSERT INTO spus(id, backend_cat_id, title, status) VALUES
\t\t\t(101, 102, '旗舰无线耳机', 1), (102, 102, '限量机械键盘', 1), (103, 101, '预售智能手表', 1);
\t\tINSERT INTO shelf_items(shelf_id, spu_id, pin_slot, sort_weight, on_sale) VALUES
\t\t\t(1, 101, 1, 100, 1), (1, 102, NULL, 90, 1), (1, 103, NULL, 80, 1);
\t\tINSERT INTO skus(spu_id, sku_code, price_cents, stock, on_sale) VALUES
\t\t\t(101, 'SKU-101-A', 29900, 20, 1), (101, 'SKU-101-B', 39900, 10, 1), (102, 'SKU-102-A', 59900, 0, 0);
\t\`)
\tif err != nil { return err }

\t// Bug: 右表过滤写在 WHERE 里，且误用 COUNT(*)！
\t_, err = db.ExecContext(ctx, \`
\t\tINSERT INTO shelf_card_view(spu_id, active_sku_cnt, min_price_cents)
\t\tSELECT s.id, COUNT(*), COALESCE(MIN(k.price_cents), 0)
\t\tFROM shelves sh
\t\tJOIN shelf_items si ON si.shelf_id = sh.id AND si.on_sale = 1
\t\tJOIN spus s ON s.id = si.spu_id AND s.status = 1
\t\tLEFT JOIN skus k ON k.spu_id = s.id
\t\tWHERE sh.shelf_code = 'home_featured' AND sh.visible = 1 AND k.on_sale = 1
\t\tGROUP BY s.id
\t\`)
\tif err != nil { return err }
\tfmt.Println("当前货架卡片已生成，请检查 102 与 103 是否消失！")
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE shelf_card_view (spu_id BIGINT UNSIGNED PRIMARY KEY, active_sku_cnt INT NOT NULL, min_price_cents BIGINT UNSIGNED NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO shelves(id, shelf_code, name, visible) VALUES (1, 'home_featured', '首页精选', 1);
\t\tINSERT INTO spus(id, backend_cat_id, title, status) VALUES
\t\t\t(101, 102, '旗舰无线耳机', 1), (102, 102, '限量机械键盘', 1), (103, 101, '预售智能手表', 1);
\t\tINSERT INTO shelf_items(shelf_id, spu_id, pin_slot, sort_weight, on_sale) VALUES
\t\t\t(1, 101, 1, 100, 1), (1, 102, NULL, 90, 1), (1, 103, NULL, 80, 1);
\t\tINSERT INTO skus(spu_id, sku_code, price_cents, stock, on_sale) VALUES
\t\t\t(101, 'SKU-101-A', 29900, 20, 1), (101, 'SKU-101-B', 39900, 10, 1), (102, 'SKU-102-A', 59900, 0, 0);
\t\`)
\tif err != nil { return err }

\t_, err = db.ExecContext(ctx, \`
\t\tINSERT INTO shelf_card_view(spu_id, active_sku_cnt, min_price_cents)
\t\tSELECT s.id, COUNT(k.id), COALESCE(MIN(k.price_cents), 0)
\t\tFROM shelves sh
\t\tJOIN shelf_items si ON si.shelf_id = sh.id AND si.on_sale = 1
\t\tJOIN spus s ON s.id = si.spu_id AND s.status = 1
\t\tLEFT JOIN skus k ON k.spu_id = s.id AND k.on_sale = 1
\t\tWHERE sh.shelf_code = 'home_featured' AND sh.visible = 1
\t\tGROUP BY s.id
\t\`)
\tif err != nil { return err }
\tfmt.Println("修复完成：3 款货架商品完整保留且在售规格与起售价准确。")
\treturn nil`,
    verify: `var total, c1, p1, c2, p2, c3, p3 int
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM shelf_card_view").Scan(&total)
_ = db.QueryRowContext(ctx, "SELECT active_sku_cnt, min_price_cents FROM shelf_card_view WHERE spu_id = 101").Scan(&c1, &p1)
_ = db.QueryRowContext(ctx, "SELECT active_sku_cnt, min_price_cents FROM shelf_card_view WHERE spu_id = 102").Scan(&c2, &p2)
_ = db.QueryRowContext(ctx, "SELECT active_sku_cnt, min_price_cents FROM shelf_card_view WHERE spu_id = 103").Scan(&c3, &p3)
expect("保留全部 3 款货架商品（含缺货与预售款）", total == 3, fmt.Sprintf("cards=%d", total))
expect("耳机(101) 有 2 个在售 SKU 且最低起售价 29900 分", c1 == 2 && p1 == 29900, fmt.Sprintf("cnt=%d min=%d", c1, p1))
expect("键盘(102) 与手表(103) 均准确统计为 0 规格 0 元", c2 == 0 && p2 == 0 && c3 == 0 && p3 == 0, fmt.Sprintf("102=(%d,%d) 103=(%d,%d)", c2, p2, c3, p3))`,
    task: '将 `k.on_sale = 1` 移入 `LEFT JOIN skus k ON ...` 子句并改用 `COUNT(k.id)`，使全部 3 款在架 SPU 出现在 `shelf_card_view` 中且在售数与起售价准确。',
    hints: [
      '把 `AND k.on_sale = 1` 从 `WHERE` 移到 `LEFT JOIN skus k ON k.spu_id = s.id AND k.on_sale = 1`。',
      '将 `COUNT(*)` 改为 `COUNT(k.id)`，确保没有在售 SKU 的商品算出 0 而不是 1。'
    ],
    question: '在 `spus s LEFT JOIN skus k ON k.spu_id = s.id WHERE k.on_sale = 1` 中，为什么预售无 SKU 的商品会消失？',
    options: [
      'MySQL 自动删除了没有 SKU 的 SPU',
      '`LEFT JOIN` 为预售商品补出的 `k.on_sale` 是 `NULL`，随后执行的 `WHERE k.on_sale = 1` 对 `NULL` 判定为 UNKNOWN 并踢掉整行，导致退化为内连接',
      '因为没有写 `ORDER BY`',
      '因为 `on_sale` 是 `TINYINT`'
    ],
    answer: 1,
    explanation: '记住：`ON` 管“配对过滤”，`WHERE` 管“配完后的整行生死”。右表条件放 `ON` 才能保住左表缺失项！',
    source: 'MySQL 8.4 Reference Manual - JOIN & NULL Values'
  },
  {
    id: 'db-groupby-window',
    module: '01 · 货架领域建模与 MVP 建表',
    tag: '类目榜单 · 窗口函数',
    shortTitle: 'Day 5：扩展销量字段与类目爆款 Top-N',
    title: '货架类目爆款榜：扩展 spus 销量、SQL 执行顺序与窗口函数',
    minutes: 22,
    kind: '真实实验',
    goal: '在已有 `spus` 和 `categories` 表上演进增加 `sales_count` 销量列，彻底理顺 SQL 逻辑执行顺序（FROM → WHERE → GROUP BY → HAVING → SELECT/WINDOW → ORDER BY → LIMIT），用 MySQL 8 CTE + `ROW_NUMBER()` 算出每个类目的销量 Top-2 爆款！',
    scenario: {
      title: '【小欢甄选 Day 5】首页按类目展示“精选图书前 2 名 + 极客外设前 2 名”，用 `ORDER BY sales DESC LIMIT 2` 全砸成一锅粥！',
      problem: '运营要给每个类目自动生成「本类目爆款 Top-2」榜单。开发在 `spus` 上直接写 `ORDER BY sales_count DESC LIMIT 2`，结果两个名额全被同一个高销量类目占走，还漏掉了 `status = 1` 过滤把已下架样品排上了榜！',
      impact: '分组折叠（`GROUP BY`）会压扁明细行，而窗口函数（`OVER (PARTITION BY ...)`）能在保留单品标题与销量的前提下按类目切块编号，一招解决分组 Top-N！'
    },
    deliverable: {
      inherited: '已建成 `categories`、`category_mappings`、`spus`、`skus`、`shelves`、`shelf_items`',
      items: [
        { action: 'evolve', target: 'ALTER TABLE spus', detail: '新增 sales_count 销量统计字段与 idx_cat_sales (backend_cat_id, status, sales_count) 索引' },
        { action: 'service', target: 'listCategoryTopN', detail: 'Go 服务：用 CTE + ROW_NUMBER() 产出每个类目在售前 2 名榜单' }
      ],
      serviceOutput: 'ShelfService.ListCategoryTopN(2)：严格过滤下架商品，按类目精准产出 Top-2',
      verificationGoal: '排除下架样品，book(101) 与 gear(102) 两个类目各选出销量前 2 名共 4 款',
      mallTables: ['spus', 'skus', 'categories', 'category_mappings', 'shelves', 'shelf_items']
    },
    commands: [
      { cmd: 'WHERE status = 1 GROUP BY backend_cat_id HAVING SUM(sales_count) >= 500', desc: 'WHERE 在分组前滤行（可走索引），HAVING 在分组汇总后筛组' },
      { cmd: 'ROW_NUMBER() OVER (PARTITION BY backend_cat_id ORDER BY sales_count DESC, id ASC)', desc: '按类目分区内连续编号，不折叠明细行，一招解决分组 Top-N' },
      { cmd: 'WITH ranked AS (...) SELECT * FROM ranked WHERE rn <= 2', desc: 'CTE 公共表表达式：把窗口计算和外层名次过滤拆成清晰流水线' }
    ],
    body: `### 承接第 4 节：扩展 \`spus\` 销量指标并构建「每个类目的爆款 Top-2」榜单

前 4 节建好商品、类目和货架后，今天先在已有 \`spus\` 表用 \`ALTER TABLE\` 加上销量字段 \`sales_count\` 与索引 \`idx_cat_sales\`，做一个运营常见报表：**“按后台类目分别取出销量前 2 名（只能算 \`status = 1\` 在售商品）！”**

先看库里这几条具体数据：

| \`id\` | \`backend_cat_id\`（类目） | \`title\` | \`status\` | \`sales_count\` | 目标结果 |
| --- | --- | --- | --- | --- | --- |
| 1 | \`101\`（图书） | Go 高并发实战 | 1（在售） | 900 | ✅ 101 类目第 1 名 |
| 2 | \`101\`（图书） | InnoDB 内核笔记 | 1（在售） | 750 | ✅ 101 类目第 2 名 |
| 3 | \`101\`（图书） | 算法图解旧版 | 1（在售） | 300 | 第 3 名（不要） |
| 4 | \`102\`（外设） | 旗舰降噪耳机 | 0（已下架） | 9999 | ❌ 下架商品不进榜 |
| 5 | \`102\`（外设） | 人体工学键盘 | 1（在售） | 600 | ✅ 102 类目第 1 名 |
| 6 | \`102\`（外设） | 无线静音鼠标 | 1（在售） | 420 | ✅ 102 类目第 2 名 |

---

### 1. 为什么常规 \`ORDER BY ... LIMIT 2\` 和 \`GROUP BY\` 都算不对？

1. **直接 \`ORDER BY sales_count DESC LIMIT 2\`**：全局只切前 2 名——结果把图书类的 900 和 750 拿走了，外设类（600、420）**一个都没选上**！
2. **用 \`GROUP BY backend_cat_id\` 呢？** \`GROUP BY\` 的天性是**“折叠明细”**——它能算出 101 类目 \`MAX(sales_count) = 900\`、102 类目 \`MAX(sales_count) = 600\`，但**既压扁成了一行拿不出具体商品名，也取不出第 2 名**！

---

### 2. 先搞懂 SQL 真正的“流水线执行顺序”（写对复杂查询的总钥匙）

虽然我们写 SQL 时把 \`SELECT\` 写在最上面，但 MySQL 内核是**严格按下面从前到后的顺序逐级加工数据的**：

\`\`\`text
① FROM / JOIN          → 找出涉及哪些表
② WHERE                → 先过滤掉 status = 0 的下架商品（趁早减少行数，还能走索引！）
③ GROUP BY             → 如果要做汇总统计，在此折叠分组
④ HAVING               → 对③折叠完的小组结果再筛一遍（因此不能用来替代 WHERE 过滤普通行）
⑤ SELECT & 窗口函数 OVER → 在这里才正式算列别名，以及给行贴分组排名 rn！
⑥ ORDER BY → LIMIT     → 最终排序并截断返回
\`\`\`

**看懂这张顺序图，很多报错和困惑瞬间解释通了**：
- 为什么不能在同一条 SQL 里写 \`WHERE rn <= 2\`？因为跑到第 ② 步 \`WHERE\` 时，第 ⑤ 步的窗口排名 \`rn\` **根本还没算出来**！
- 所以必须借助 **CTE 公共表表达式（\`WITH ranked AS (...)\`）**：先在内层算完第 ⑤ 步贴好 \`rn\`，再在外层从 \`ranked\` 里当成一张临时结果表走一次 \`WHERE rn <= 2\`！

---

### 3. 一条优雅 SQL 搞定分组 Top-N：CTE + \`ROW_NUMBER()\`

\`\`\`sql
WITH ranked AS (
  SELECT id, backend_cat_id, title, sales_count,
         ROW_NUMBER() OVER (
           PARTITION BY backend_cat_id
           ORDER BY sales_count DESC, id ASC
         ) AS rn
  FROM spus
  WHERE status = 1
)
SELECT id, backend_cat_id, title, sales_count, rn
FROM ranked
WHERE rn <= 2
ORDER BY backend_cat_id ASC, rn ASC;
\`\`\`

拆解窗口函数里的 3 个关键细节：
1. **\`PARTITION BY backend_cat_id\`**：把数据在逻辑上切成 \`101\`、\`102\` 两个小窗口各自单独算排名，**但不像 \`GROUP BY\` 那样把多行压扁**，每个商品原本的 \`id\`、\`title\` 全部完整保留！
2. **为什么要写 \`ORDER BY sales_count DESC, id ASC\`（末尾追加 \`id ASC\`）？**
   - 假如两款商品销量碰巧都是 \`600\`，不加 \`id ASC\` 打破平局，每次查询谁排第 2、谁被淘汰可能随机抖动，用户刷新页面榜单会乱跳！
3. **顺手建上的联合索引 \`idx_cat_sales (backend_cat_id, status, sales_count)\`**：后续第 9~10 节你会亲眼看到它怎样帮这类按类目+状态排序的查询跳过临时文件排序。

> **阶段 01 小结与预告**：至此「小欢甄选」货架与商品 MVP 的 **6 张核心表**（\`spus\`、\`skus\`、\`categories\`、\`category_mappings\`、\`shelves\`、\`shelf_items\`）与基础查询服务全部跑通！但真上线第 12 天就遇到三个硬骨头：运营在后台边卖边改把草稿半成品刷到首页、上千 SKU 查起来全表扫描、5KB 详情图文把内存撑爆——**阶段 02（Day 12~18）** 我们马上攻克**商品发布状态机与 InnoDB 物理存储重构**！`,
    pitfalls: [
      {
        wrong: '把普通行过滤条件 `status = 1` 写进 `HAVING` 里。',
        right: '`HAVING` 是在分组后才过滤，既浪费算力又无法走索引！普通行条件永远放 `WHERE`，聚合结果条件才放 `HAVING`。'
      },
      {
        wrong: '窗口排序只写 `ORDER BY sales_count DESC`，两款商品销量相同时名次随机抖动。',
        right: '永远在最后追加唯一主键 `id ASC` 打破平局，确保刷新页面时榜单顺序稳定不闪烁！'
      }
    ],
    comparison: [
      { name: 'GROUP BY + HAVING', strength: '按类目/商家输出汇总指标（总销量、均价）', cost: '会折叠掉单品明细行，无法直接取组内 Top-N 详情' },
      { name: 'CTE + 窗口函数 ROW_NUMBER()', strength: '不丢明细行，5 行代码优雅搞定分组 Top-N 与排名', cost: '需 MySQL 8.0+ / PostgreSQL 支持' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · Window Functions Usage', note: '官方 ROW_NUMBER / PARTITION BY 窗口函数详解', url: 'https://dev.mysql.com/doc/refman/8.4/en/window-functions-usage.html' }
    ],
    baseSchema: BASE_SCHEMA_AFTER_L03,
    example: `\t// 1) 在已有 spus 表上演进新增销量字段 sales_count 与联合索引
\t_, err := db.ExecContext(ctx, \`
\t\tALTER TABLE spus
\t\t\tADD COLUMN sales_count INT UNSIGNED NOT NULL DEFAULT 0 AFTER status,
\t\t\tADD KEY idx_cat_sales (backend_cat_id, status, sales_count);
\t\tCREATE TABLE shelf_top2 (id BIGINT UNSIGNED PRIMARY KEY, category VARCHAR(32) NOT NULL, title VARCHAR(120) NOT NULL, sales_count INT NOT NULL, rn INT NOT NULL) ENGINE=InnoDB;

\t\tINSERT INTO categories VALUES (101, 'backend', 'book'), (102, 'backend', 'gear');
\t\tINSERT INTO spus(id, backend_cat_id, title, sales_count, status) VALUES
\t\t\t(1, 101, 'DDIA', 900, 1), (2, 101, 'MySQL实战', 750, 1), (3, 101, '算法导论', 400, 1),
\t\t\t(4, 102, '机械键盘', 620, 1), (5, 102, '人体工学椅', 880, 1), (6, 102, '降噪耳机', 510, 1),
\t\t\t(7, 102, '已下架样品', 9999, 0);
\t\`)
\tif err != nil { return err }

\t// 2) Go 服务能力：用 CTE + 窗口函数生成各类目在售 Top-2 爆款榜
\t_, err = db.ExecContext(ctx, \`
\t\tINSERT INTO shelf_top2(id, category, title, sales_count, rn)
\t\tWITH ranked AS (
\t\t\tSELECT s.id, c.name AS category, s.title, s.sales_count,
\t\t\t\tROW_NUMBER() OVER (PARTITION BY s.backend_cat_id ORDER BY s.sales_count DESC, s.id ASC) AS rn
\t\t\tFROM spus s
\t\t\tJOIN categories c ON c.id = s.backend_cat_id
\t\t\tWHERE s.status = 1
\t\t)
\t\tSELECT id, category, title, sales_count, rn FROM ranked WHERE rn <= 2
\t\`)
\tif err != nil { return err }

\trows, _ := db.QueryContext(ctx, "SELECT category, rn, title, sales_count FROM shelf_top2 ORDER BY category, rn")
\tdefer rows.Close()
\tfor rows.Next() {
\t\tvar cat, title string
\t\tvar rn, sales int
\t\t_ = rows.Scan(&cat, &rn, &title, &sales)
\t\tfmt.Printf("[%s 类目] TOP %d: %s (销量 %d)\\n", cat, rn, title, sales)
\t}
\treturn nil`,
    challenge: `\t// 故障复现：首页要展示【每个类目在售（status=1）销量前 2 名】（共 4 款，排除已下架 id=7）。
\t// 当前 SQL 直接全表 LIMIT 2 且漏了 status=1 过滤，导致已下架样品霸榜、另一个类目漏选！
\t// 请用 CTE + WHERE s.status=1 + ROW_NUMBER() OVER (PARTITION BY s.backend_cat_id ORDER BY s.sales_count DESC, s.id ASC) 修复。
\t_, err := db.ExecContext(ctx, \`
\t\tALTER TABLE spus
\t\t\tADD COLUMN sales_count INT UNSIGNED NOT NULL DEFAULT 0 AFTER status,
\t\t\tADD KEY idx_cat_sales (backend_cat_id, status, sales_count);
\t\tCREATE TABLE shelf_top2 (id BIGINT UNSIGNED PRIMARY KEY, category VARCHAR(32) NOT NULL, title VARCHAR(120) NOT NULL, sales_count INT NOT NULL, rn INT NOT NULL) ENGINE=InnoDB;

\t\tINSERT INTO categories VALUES (101, 'backend', 'book'), (102, 'backend', 'gear');
\t\tINSERT INTO spus(id, backend_cat_id, title, sales_count, status) VALUES
\t\t\t(1, 101, 'DDIA', 900, 1), (2, 101, 'MySQL实战', 750, 1), (3, 101, '算法导论', 400, 1),
\t\t\t(4, 102, '机械键盘', 620, 1), (5, 102, '人体工学椅', 880, 1), (6, 102, '降噪耳机', 510, 1),
\t\t\t(7, 102, '已下架样品', 9999, 0);
\t\`)
\tif err != nil { return err }

\t// Bug: 未过滤下架商品，且全局 LIMIT 2 不是按类目各取前 2！
\t_, err = db.ExecContext(ctx, \`
\t\tINSERT INTO shelf_top2(id, category, title, sales_count, rn)
\t\tSELECT s.id, c.name, s.title, s.sales_count, 1
\t\tFROM spus s
\t\tJOIN categories c ON c.id = s.backend_cat_id
\t\tORDER BY s.sales_count DESC
\t\tLIMIT 2
\t\`)
\tif err != nil { return err }
\tfmt.Println("当前榜单未按类目分区且混入了下架商品，请使用窗口函数重构。")
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tALTER TABLE spus
\t\t\tADD COLUMN sales_count INT UNSIGNED NOT NULL DEFAULT 0 AFTER status,
\t\t\tADD KEY idx_cat_sales (backend_cat_id, status, sales_count);
\t\tCREATE TABLE shelf_top2 (id BIGINT UNSIGNED PRIMARY KEY, category VARCHAR(32) NOT NULL, title VARCHAR(120) NOT NULL, sales_count INT NOT NULL, rn INT NOT NULL) ENGINE=InnoDB;

\t\tINSERT INTO categories VALUES (101, 'backend', 'book'), (102, 'backend', 'gear');
\t\tINSERT INTO spus(id, backend_cat_id, title, sales_count, status) VALUES
\t\t\t(1, 101, 'DDIA', 900, 1), (2, 101, 'MySQL实战', 750, 1), (3, 101, '算法导论', 400, 1),
\t\t\t(4, 102, '机械键盘', 620, 1), (5, 102, '人体工学椅', 880, 1), (6, 102, '降噪耳机', 510, 1),
\t\t\t(7, 102, '已下架样品', 9999, 0);
\t\`)
\tif err != nil { return err }

\t_, err = db.ExecContext(ctx, \`
\t\tINSERT INTO shelf_top2(id, category, title, sales_count, rn)
\t\tWITH ranked AS (
\t\t\tSELECT s.id, c.name AS category, s.title, s.sales_count,
\t\t\t\tROW_NUMBER() OVER (PARTITION BY s.backend_cat_id ORDER BY s.sales_count DESC, s.id ASC) AS rn
\t\t\tFROM spus s
\t\t\tJOIN categories c ON c.id = s.backend_cat_id
\t\t\tWHERE s.status = 1
\t\t)
\t\tSELECT id, category, title, sales_count, rn FROM ranked WHERE rn <= 2
\t\`)
\tif err != nil { return err }
\tfmt.Println("已生成干净的各类目在售 Top-2 货架榜单。")
\treturn nil`,
    verify: `var total, bookCnt, gearCnt, topBookID, topGear2ID, offlineCnt int
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM shelf_top2").Scan(&total)
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM shelf_top2 WHERE category = 'book'").Scan(&bookCnt)
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM shelf_top2 WHERE category = 'gear'").Scan(&gearCnt)
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM shelf_top2 WHERE id = 7").Scan(&offlineCnt)
_ = db.QueryRowContext(ctx, "SELECT id FROM shelf_top2 WHERE category = 'book' AND rn = 1").Scan(&topBookID)
_ = db.QueryRowContext(ctx, "SELECT id FROM shelf_top2 WHERE category = 'gear' AND rn = 2").Scan(&topGear2ID)
expect("排除已下架商品，且两类目各选出前 2 名（共 4 条）", offlineCnt == 0 && total == 4 && bookCnt == 2 && gearCnt == 2, fmt.Sprintf("total=%d book=%d gear=%d offline=%d", total, bookCnt, gearCnt, offlineCnt))
expect("book 第 1 名为 DDIA(1)，gear 第 2 名为机械键盘(4)", topBookID == 1 && topGear2ID == 4, fmt.Sprintf("book#1=%d gear#2=%d", topBookID, topGear2ID))`,
    task: '在已有 `spus` 基础上扩充 `sales_count`，先用 `WHERE s.status = 1` 过滤下架商品，再用 `CTE + ROW_NUMBER() OVER (PARTITION BY s.backend_cat_id ORDER BY s.sales_count DESC, s.id ASC)` 选出每个类目销量前 2 名写入 `shelf_top2`（共 4 条）。',
    hints: [
      '在 `WITH ranked AS (...)` 内部加上 `WHERE s.status = 1` 把 id=7 的下架样品在排名前滤掉。',
      '外层执行 `SELECT id, category, title, sales_count, rn FROM ranked WHERE rn <= 2`。'
    ],
    question: '为什么不能直接写 `SELECT id, ROW_NUMBER() OVER (...) AS rn FROM spus WHERE rn <= 2`？',
    options: [
      'MySQL 禁止给窗口函数起别名',
      '按 SQL 逻辑执行顺序，`WHERE` 在 `SELECT`（及窗口函数计算）之前执行，此时 `rn` 尚未生成，必须套一层 CTE 或子查询在外层过滤',
      '窗口函数只能写在 `HAVING` 中',
      '因为 `rn` 是保留字'
    ],
    answer: 1,
    explanation: '记牢执行顺序 `FROM/JOIN → WHERE → GROUP BY → HAVING → SELECT/窗口 → ORDER BY → LIMIT`，所有类似报错一眼看穿！',
    source: 'MySQL 8.4 Reference Manual - Window Functions'
  }
];
