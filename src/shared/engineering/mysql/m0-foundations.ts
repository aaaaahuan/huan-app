import type { LessonSeed } from '../course';

export const mysqlModule0Foundations: LessonSeed[] = [
  {
    id: 'db-schema-types',
    module: '01 · 货架领域建模与核心查询',
    tag: 'SPU/SKU · 类型规范',
    shortTitle: 'Day 1：SPU/SKU 建模与金额规范',
    title: '从 0 设计 C 端货架模型：为什么必须拆 SPU 与 SKU？',
    minutes: 22,
    kind: '真实实验',
    goal: '作为「小欢甄选」后端一号员工，迈出第一步：掌握 C 端电商最经典的 SPU / SKU 拆表建模，亲手验证 FLOAT 存价格丢精度的事故，用 BIGINT 存分 / DECIMAL 与 utf8mb4 打下扎实表结构地基。',
    scenario: {
      title: '【小欢甄选 Day 1】商城刚上线，一款手机 4 个颜色 × 3 个容量，改标题要改 12 行，对账每天还差几分钱！',
      problem: '第一版图省事把所有商品塞进一张 `products` 大表：同一款「iPhone 17 Pro」重复存了 12 行标题和类目；价格图省事用了 `FLOAT`，还允许 `NULL`。上线第一周就爆出两连坑：① 运营改个商品副标题漏改了 2 行导致页面文案分裂；② 200 笔 0.1/0.2 元营销单累加后总额竟然不是 30.00，财务天天对不上账！',
      impact: '在 C 端货架体系里，**“展示概念（SPU）”和“交易库存单元（SKU）”混在一张表里会让维护瞬间失控**；而一旦金额选错成浮点型，后续千万行数据时改字段类型的停机迁移代价更是灾难性的。'
    },
    commands: [
      { cmd: 'price_cents BIGINT UNSIGNED NOT NULL DEFAULT 0', desc: '金额首选整型存“分”：8 字节定长、运算快、绝对零精度误差' },
      { cmd: 'DECIMAL(12, 2) NOT NULL DEFAULT 0.00', desc: '定点数精确存元（12 位有效数字含 2 位小数），绝不用 FLOAT/DOUBLE 存钱' },
      { cmd: 'DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci', desc: '支持中文与 4 字节商品营销 Emoji（🔥/✨）的标准字符集' },
      { cmd: 'SHOW CREATE TABLE skus', desc: '查看 MySQL 补全后的真实建表 DDL、引擎与字符集' }
    ],
    body: `### 欢迎来到「小欢甄选」：用一套真实货架商城，吃透数据库与电商商品数据领域模型

我们带着**两个清晰的目标**开启这 30 节实战：
- **核心主目标**：系统吃透 **MySQL 8 / InnoDB 数据库底层内核** + **电商商品与货架的数据领域模型**（怎么划子域边界、怎么定表粒度、怎么处理强一致与读写分离）；
- **落地副目标**：走完 7 个阶段后，你手里会顺理成章长出一套可部署到自有服务器的 **「小欢甄选」C 端货架商城后端数据底座**！

#### 先看一眼「小欢甄选」的四大电商数据子域全景（12 张核心表）

做电商数据建模的第一铁律：**绝不把不同变化频率、不同读写比、不同一致性要求的数据塞进一张表！** 整门课围绕下面四个核心子域层层展开：

| 数据子域（限界上下文） | 核心表清单 | 领域职责与一致性特征 |
| --- | --- | --- |
| **① 商品与类目属性域** | \`categories\`、\`category_mappings\`、\`spus\`、\`spu_details\`、\`spu_drafts\`、\`skus\` | 管“卖什么、有哪些规格、怎么审核发布”；低频写、超高频读，需要冷热拆表与草稿/发布态隔离 |
| **② 货架与陈列编排域** | \`shelves\`、\`shelf_items\`、\`shelf_cards_read\` | 管“摆在哪个频道、怎么锁坑置顶、定时上下架”；读 QPS 是写的 1000 倍，最终演进为 CQRS 读宽表 |
| **③ 库存与预占履约域** | \`skus(stock, reserved_stock)\`、\`stock_reservations\` | 管“可售多少、下单怎么预占、15 分钟未付怎么自动回补”；高并发热点写，核心依赖行锁/CAS 与 \`SKIP LOCKED\` |
| **④ 交易与快照域** | \`orders\`、\`order_items\`、\`payment_webhooks\`、\`outbox_events\` | 管“买了什么（不可变商品快照）、防重幂等、多 SKU 防死锁与异步事件”；要求最高等级 ACID 强持久 |

---

### 1. 商品域第一课：为什么必须把 SPU 和 SKU 拆成两张表？

逛任何电商 App（淘宝、京东、盒马）时，你点进一个商品详情页看到的是 **SPU（Standard Product Unit，标准商品单元）**——比如「小欢甄选旗舰无线耳机 Pro」，它决定标题、品牌、类目、封面图、是否上架；而在底部弹窗里选择「曜石黑 / 降噪版」准备下单扣库存时，选中的是 **SKU（Stock Keeping Unit，最小库存与交易单元）**——真正挂载**条码、价格、库存**的实体！

用具体数据一眼看清拆表后的清爽结构：

**\`spus\`（展示层：1 款商品 = 1 行）**
| id | category_id | title | status |
| --- | --- | --- | --- |
| 101 | 10 | 小欢甄选旗舰无线耳机 Pro 🔥 | 1（上架） |

**\`skus\`（交易层：1 个规格 = 1 行，通过 \`spu_id\` 关联）**
| id | spu_id | sku_code | spec_name | price_cents | stock |
| --- | --- | --- | --- | --- | --- |
| 1001 | 101 | SKU-EAR-BLK | 曜石黑·标准版 | 29900（299元） | 50 |
| 1002 | 101 | SKU-EAR-WHT | 云霜白·降噪版 | 39900（399元） | 20 |

改标题？只改 \`spus\` 的 1 行！秒杀扣库存？只锁 \`skus\` 对应的 1 行！职责彻底解耦。

### 2. 为什么“钱”绝对不能用 \`FLOAT\` / \`DOUBLE\`？

就像十进制永远写不尽 \`1/3 = 0.3333...\`，计算机的二进制浮点（\`FLOAT/DOUBLE\`）永远无法精确表示十进制的 \`0.1\` 和 \`0.2\`。单笔打印时四舍五入骗过了你的眼睛，**可只要累加一两百笔，误差就会滚雪球变成几分钱**！
- **生产首选（整型存分）**：\`price_cents BIGINT UNSIGNED NOT NULL\`，\`19.90 元\` 存成 \`1990\`，Go 端直接对应 \`int64\`，计算快且零误差；
- **财务精确小数**：\`DECIMAL(12, 2) NOT NULL\`，MySQL 底层按十进制组打包，精确到分毫。

### 3. 建表四条日常“防坑铁律”

1. **主键直接用 \`BIGINT UNSIGNED AUTO_INCREMENT\`**：别用 \`INT\`（21 亿上限，订单/流水表跑几年就爆）；
2. **字段默认全加 \`NOT NULL\` + 合理 \`DEFAULT\`**：允许 \`NULL\` 会让后续比较逻辑踩坑（第 3 节会重点演示），还增加索引字节开销；
3. **字符集永远选 \`utf8mb4\`**：老 \`utf8\`（\`utf8mb3\`）只有 3 字节，运营在商品标题里打个 🔥 Emoji 就直接报错；
4. **通用时间用 \`DATETIME\`**：\`TIMESTAMP\` 受 32 位时间戳限制到 **2038 年就会溢出**，商品定时下架、长期有效券用 \`DATETIME\` 更省心。

> **自有服务器底层提示**：在自己的 Linux 服务器部署 MySQL 8 时，建议在 \`my.cnf\` 开启 \`sql_mode = STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION\`，让越界金额、非法字符或静默截断在写入瞬间直接报错而不是悄悄写进脏数据！
>
> **下一步预告**：有了 SPU 和 SKU，电商马上遇到第二个绕不开的建模难题：**“手机有颜色/容量，衣服有尺码/面料，怎么既灵活存规格、又能走索引按颜色和容量筛选？运营还要建‘七夕送礼’前台专题馆！”**——下一节（Day 2）我们搞定**前后台类目分离与 JSON 生成列规格矩阵**！`,
    pitfalls: [
      {
        wrong: '为了少写一个 `JOIN`，把 SPU 标题/类目和 SKU 价格/库存全揉在一张 `products` 宽表里。',
        right: '一旦一个商品有 10 个尺码颜色，改一次商品名就要更新 10 行，还会导致首页按 SPU 展示列表时必须费力 `GROUP BY` 去重！从 Day 1 就拆分 `spus` 和 `skus` 是最省成本的决定。'
      },
      {
        wrong: '所有字符串列懒得想长度，一律写 `VARCHAR(255)`。',
        right: '虽然 InnoDB 磁盘按实际字节存储，但查询排序缓冲（Sort Buffer）和内存临时表会按声明上限预分配内存！按合理上限声明（如 `sku_code VARCHAR(32)`）更省内存。'
      }
    ],
    comparison: [
      { name: 'BIGINT 存“分”（price_cents）', strength: '8 字节整数、运算飞快、Go 端直接 int64 零精度转换', cost: '展示给用户时需除以 100 格式化为元' },
      { name: 'DECIMAL(12, 2)', strength: 'SQL 原生精确十进制小数，财务报表直接可读', cost: '空间与计算开销略高于 BIGINT，Go 端切勿转成 float64 再算' },
      { name: 'FLOAT / DOUBLE', strength: '适合经纬度、评分权重等允许微小误差的科学近似值', cost: '二进制浮点无法精确表示 0.1，严禁用于任何商品价格与交易账务！' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · Fixed-Point Types (DECIMAL)', note: '官方明确说明 DECIMAL 用于金额等精确计算场景', url: 'https://dev.mysql.com/doc/refman/8.4/en/fixed-point-types.html' },
      { title: 'MySQL 8.4 Manual · Problems with Floating-Point Values', note: '官方详解 FLOAT/DOUBLE 二进制精度误差原因', url: 'https://dev.mysql.com/doc/refman/8.4/en/problems-with-float.html' }
    ],
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE spus (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tcategory_id INT UNSIGNED NOT NULL,
\t\t\ttitle VARCHAR(120) NOT NULL,
\t\t\tstatus TINYINT UNSIGNED NOT NULL DEFAULT 1
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tCREATE TABLE skus (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tspu_id BIGINT UNSIGNED NOT NULL,
\t\t\tsku_code VARCHAR(32) NOT NULL,
\t\t\tspec_name VARCHAR(64) NOT NULL DEFAULT '',
\t\t\tprice_dec DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
\t\t\tprice_cents BIGINT UNSIGNED NOT NULL DEFAULT 0,
\t\t\tstock INT UNSIGNED NOT NULL DEFAULT 0,
\t\t\tUNIQUE KEY uk_sku_code (sku_code),
\t\t\tKEY idx_spu (spu_id)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\`)
\tif err != nil { return err }

\t// 上架 1 款带 Emoji 标题的 SPU，下挂 200 个营销规格单（100 个 0.10 元 + 100 个 0.20 元，理论总额 30.00 元 / 3000 分）
\tres, err := db.ExecContext(ctx, "INSERT INTO spus(category_id, title, status) VALUES (10, '小欢甄选旗舰盲盒 🔥', 1)")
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

\tvar sumDec string
\tvar sumCents int64
\t_ = db.QueryRowContext(ctx, "SELECT CAST(SUM(price_dec) AS CHAR), SUM(price_cents) FROM skus").Scan(&sumDec, &sumCents)
\tfmt.Printf("小欢甄选 首批货架搭建完成 -> 200 SKU 精确标价和: DECIMAL=%s 元 | BIGINT=%d 分（零误差！）\\n", sumDec, sumCents)
\treturn nil`,
    challenge: `\t// 故障复现：小欢甄选 初版 skus 表错误地把 price_dec 设成了 FLOAT NULL，导致 200 个 SKU（0.10 + 0.20）累加结果漂移，
\t// 且没有拆出 spus 主表来管理公共标题！
\t// 请完善建表：
\t// 1) 建立 spus(id, category_id, title, status) 并插入 1 条带 🔥 Emoji 的商品；
\t// 2) 将 skus.price_dec 改为 DECIMAL(12, 2) NOT NULL，price_cents 改为 BIGINT UNSIGNED NOT NULL，写入全部 200 个 SKU。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE skus (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tspu_id BIGINT UNSIGNED NOT NULL DEFAULT 1,
\t\t\tsku_code VARCHAR(32) NOT NULL,
\t\t\tprice_dec FLOAT NULL,
\t\t\tprice_cents INT NULL,
\t\t\tstock INT NOT NULL DEFAULT 0
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, sku_code, price_dec, price_cents, stock) VALUES (1, ?, ?, ?, 10)")
\tfor i := 1; i <= 100; i++ {
\t\tif _, err := stmt.ExecContext(ctx, fmt.Sprintf("SKU-A-%03d", i), 0.1, 10); err != nil { return err }
\t\tif _, err := stmt.ExecContext(ctx, fmt.Sprintf("SKU-B-%03d", i), 0.2, 20); err != nil { return err }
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
\t\t\tcategory_id INT UNSIGNED NOT NULL,
\t\t\ttitle VARCHAR(120) NOT NULL,
\t\t\tstatus TINYINT UNSIGNED NOT NULL DEFAULT 1
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tCREATE TABLE skus (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tspu_id BIGINT UNSIGNED NOT NULL,
\t\t\tsku_code VARCHAR(32) NOT NULL,
\t\t\tspec_name VARCHAR(64) NOT NULL DEFAULT '',
\t\t\tprice_dec DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
\t\t\tprice_cents BIGINT UNSIGNED NOT NULL DEFAULT 0,
\t\t\tstock INT UNSIGNED NOT NULL DEFAULT 0,
\t\t\tUNIQUE KEY uk_sku_code (sku_code),
\t\t\tKEY idx_spu (spu_id)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\`)
\tif err != nil { return err }

\tres, err := db.ExecContext(ctx, "INSERT INTO spus(category_id, title, status) VALUES (10, '小欢甄选旗舰盲盒 🔥', 1)")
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
\tfmt.Println("修复完成：已拆分 spus/skus 并改用 DECIMAL + BIGINT 分精确存价。")
\treturn nil`,
    verify: `var spuCnt int
errSpu := db.QueryRowContext(ctx, "SELECT COUNT(*) FROM spus WHERE title LIKE '%🔥%'").Scan(&spuCnt)
expect("已拆分 spus 表并完整写入带 4 字节 Emoji 的商品标题", errSpu == nil && spuCnt >= 1, fmt.Sprintf("spu_cnt=%d err=%v", spuCnt, errSpu))

var dataType, nullable string
_ = db.QueryRowContext(ctx, "SELECT DATA_TYPE, IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='lab' AND TABLE_NAME='skus' AND COLUMN_NAME='price_dec'").Scan(&dataType, &nullable)
expect("skus.price_dec 使用定点数 decimal 且 NOT NULL", dataType == "decimal" && nullable == "NO", fmt.Sprintf("type=%s nullable=%s", dataType, nullable))

var sumDec string
var sumCents int64
_ = db.QueryRowContext(ctx, "SELECT CAST(SUM(price_dec) AS CHAR), SUM(price_cents) FROM skus").Scan(&sumDec, &sumCents)
expect("200 个 SKU 金额累加严格等于 30.00 元 / 3000 分（零误差）", sumDec == "30.00" && sumCents == 3000, fmt.Sprintf("decimal=%s cents=%d", sumDec, sumCents))`,
    task: '为 小欢甄选 拆出 `spus`（含 `utf8mb4` Emoji 标题）与 `skus` 两张规范表，将 `price_dec` 改为 `DECIMAL(12, 2) NOT NULL`，`price_cents` 改为 `BIGINT UNSIGNED NOT NULL`，确保 200 个 SKU 金额汇总严格等于 `30.00` 元 / `3000` 分。',
    hints: [
      '新建 `spus(id, category_id, title, status)` 并用 `utf8mb4` 存入带 `🔥` 的商品标题。',
      '将 `skus.price_dec` 改为 `DECIMAL(12, 2) NOT NULL`，Go 中用字符串 `"0.10"` / `"0.20"` 传参，避免 Go 端 `float64` 精度污染。'
    ],
    question: '在面向 C 端的货架商品系统中，为什么要把 SPU 和 SKU 拆成两张表，而不是把所有字段放在一张商品表里？',
    options: [
      'MySQL 规定一张表最多只能有 5 个字段',
      'SPU 承载展示层公共属性（标题/品牌/类目），SKU 承载交易层规格与独立价格/库存；拆分后改公共信息不冗余更新多行，秒杀扣库存也能精准锁单条规格',
      'SKU 表不能建主键，必须靠 SPU 表代理',
      '拆表可以自动跳过 SQL 语法检查'
    ],
    answer: 1,
    explanation: 'SPU（展示维度）与 SKU（库存/履约维度）的 1:N 拆分是所有 C 端电商货架的基石模型，后续的货架挂载、价格汇总、秒杀扣库存、购物车多 SKU 锁序全部建立在这对核心表之上。',
    source: 'MySQL 8.4 Reference Manual - Data Types & Fixed-Point DECIMAL'
  },
  {
    id: 'db-category-specs',
    module: '01 · 货架领域建模与核心查询',
    tag: '前后台类目 · 生成列索引',
    shortTitle: 'Day 2：前后台类目与 SKU 规格生成列',
    title: '成熟货架核心设计：前后台类目分离与 SKU JSON 规格生成列索引',
    minutes: 25,
    kind: '真实实验',
    goal: '攻克 C 端货架最核心的两个领域设计难题：① 前台运营类目与后台物理类目解耦映射；② 用 MySQL 8 `JSON` + 虚拟生成列（Generated Column）二级索引，既告别无限加列与慢 EAV 表，又实现毫秒级多维规格筛选！',
    scenario: {
      title: '【小欢甄选 Day 2】运营要开「七夕送礼馆」前台频道，C 端还要求按“颜色=曜石黑 + 容量=256G”毫秒级筛选！',
      problem: '如果只有一张 `categories` 表，把耳机从「数码配件」挪进「七夕礼盒」，商家后台库存报表立刻乱套；同时手机有颜色/容量、衣服有尺码/面料，往 `skus` 表硬加 50 个列会稀疏爆炸，塞进 `JSON` 里直接写 `WHERE attrs->>"$.color" = "black"` 又会触发全表扫描！',
      impact: '成熟电商货架的标准解法是：**① 后台标准类目（管物理归属与规格模板）与前台展示类目（管运营频道，M:N 映射后台类目）彻底分离；② SKU 灵活规格存 `JSON`，把高频筛选维度抽成 MySQL 8 虚拟生成列（`GENERATED ALWAYS AS (...) VIRTUAL`）并建联合索引**，不占数据行空间却享受完整 B+Tree 加速！'
    },
    commands: [
      { cmd: "spec_color VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.color'))) VIRTUAL", desc: '虚拟生成列：不占主表磁盘空间，按表达式实时解析 JSON 属性' },
      { cmd: 'KEY idx_color_storage (spec_color, spec_storage)', desc: '在虚拟生成列上建联合索引：B+Tree 持久化索引值，查询毫秒命中' },
      { cmd: 'CREATE TABLE category_mappings (frontend_id INT, backend_id INT, PRIMARY KEY (frontend_id, backend_id))', desc: '前后台类目多对多映射表：运营随心调整前台频道不扰动后台货品' },
      { cmd: 'EXPLAIN FORMAT=TREE SELECT ...', desc: '验证 JSON 规格筛选走 Index lookup 而非全表扫' }
    ],
    body: `### 1. 模块关键设计一：为什么必须拆分「后台类目」与「前台类目」？

任何做到一定规模的 C 端货架（淘宝、京东、盒马），类目一定拆成两层：
- **后台标准类目（\`kind = 'backend'\`）**：按物理商品属性稳定划分（如 \`101: 无线耳机\`、\`102: 机械键盘\`），**1 个 SPU 只归属 1 个后台类目**，用来挂载品牌、质检规则、税率与规格模板，几乎不轻易变动；
- **前台展示类目（\`kind = 'frontend'\`）**：面向 C 端用户的导航栏和运营会场（如 \`901: 极客桌面好物\`、\`902: 七夕送礼专区\`），通过 **\`category_mappings(frontend_id, backend_id)\`** 把多个后台类目映射进同一个前台馆！运营随时上下线专题馆，**一行商品数据都不用改！**

### 2. 电商商品中心最经典的心法：商品属性三层领域模型

在真实大厂（淘宝/京东/盒马）的商品域里，**绝不会把所有属性一视同仁地全塞进同一列**，而是先按领域用途切成三层：
1. **类目筛选属性（关键/导购属性）**：挂在 SPU 或 SKU 上用于货架列表筛选（如 \`品牌\`、\`是否降噪\`、\`屏幕尺寸\`），需要建索引支撑 C 端多维过滤；
2. **销售属性（决定 SKU 笛卡尔积的规格轴）**：直接决定买家在商详页点选的规格按钮（如 \`颜色：曜石黑/云霜白\` × \`容量：128G/256G\` = 4 个独立库存和定价的 SKU）；
3. **普通描述属性（非筛选参数）**：只放在商详页参数表里展示（如 \`包装清单\`、\`电池重量\`、\`产地\`），**永远不建索引**，直接随 \`JSON\` 或冷表 \`spu_details\` 存放即可！

### 3. 模块关键设计二：SKU 规格矩阵怎么存，才能既灵活又走索引？

对比电商历史上的三种规格建模方案：

| 方案 | 做法 | 优点 | 致命短板 |
| --- | --- | --- | --- |
| **宽表硬加列** | \`color, size, memory, flavor...\` 不断 \`ALTER\` | 查询直觉、好建索引 | 跨品类出现上百个 NULL 稀疏列，每次上新品类都要改表结构 |
| **纯 EAV 属性表** | \`(sku_id, attr_name, attr_val)\` 纵表 | 扩展无限灵活 | 查「颜色=黑 AND 容量=256G」要自连接 2~3 次，高并发下优化器极易选错计划 |
| **JSON + 虚拟生成列索引（现代首选）** | 完整规格存 \`attrs JSON\`，高频筛选项建 \`VIRTUAL\` 生成列并加联合索引 | **零额外主表空间、Schema 灵活、单表联合索引毫秒筛选！** | 筛选维度变化时需加生成列索引（MySQL 8 加 \`VIRTUAL\` 列为 \`INSTANT\` 毫秒完成） |

### 4. 深入 MySQL 8 底层原理：\`VIRTUAL\` 生成列为什么“既省空间又能建索引”？

- **数据页零占用**：声明为 \`VIRTUAL\`（默认）的生成列**不会写进聚簇索引的 16KB 数据页**，只有在读取或维护二级索引时，由 Server 层按表达式从 \`attrs\` 的二进制 JSON（BSON-like 紧凑树结构，支持按 key 二分定位而不用全文 parse JSON 字符串！）里瞬时抽取值；
- **二级索引真落盘**：当你在 \`(spec_color, spec_storage)\` 上创建二级索引时，InnoDB 会把算出来的属性值**实实在在存进二级索引 B+Tree 叶子中**！
- **优化器表达式重写**：即使业务 SQL 直接写 \`WHERE spec_color = 'black' AND spec_storage = '256G'\`（甚至直接写匹配的 \`attrs->>'$.color' = 'black'\`），优化器都会精准命中 \`idx_color_storage\`！

> **自有服务器底层提示**：在自有服务器上开启 MySQL 8 \`JSON\` 存储时，注意 \`JSON\` 字段底层采用 \`LONGBLOB\` 类变长二进制结构存储，建议单条 SKU 的 \`attrs\` 保持在 1KB 以内（只存规格键值对，别把几 KB 详情图塞进 \`attrs\`），避免撑低聚簇页密度（阶段 02 会实测行溢出！）。
>
> **下一步预告**：商品类目与规格矩阵齐备了！接下来 Day 3，我们把这些商品正式摆上 C 端运营货架——实现**固定坑位置顶（\`pin_slot\`）+ 定时上下架（\`start_at/end_at\`）**，并堵死 SQL 注入漏洞！`,
    pitfalls: [
      {
        wrong: '把 SKU 规格存进 `JSON` 后，直接写 `WHERE JSON_EXTRACT(attrs, "$.color") = "black"` 却不建生成列索引。',
        right: '没有索引时，MySQL 必须全表扫描每一行并逐行解析 JSON，10 万个 SKU 一次筛选就能把 CPU 打满！必须为高频筛选维度建立 `VIRTUAL` 生成列 + 联合索引。'
      },
      {
        wrong: '为了给生成列建索引，把 `VIRTUAL` 改成了 `STORED`（持久化存储）。',
        right: 'InnoDB 完美支持在 `VIRTUAL` 列上直接建二级索引！用 `STORED` 会把数据在主聚簇页和二级索引里存两份，既浪费磁盘又无法使用 `ALGORITHM=INSTANT` 在线秒加列。'
      }
    ],
    comparison: [
      { name: '前后台类目分离（Mapping 表）', strength: '运营频道自由重组，不影响商家后台货品分类与财务报表', cost: '查询前台频道需先经映射表取 backend_id 列表（极小表常驻内存）' },
      { name: 'JSON + VIRTUAL 生成列索引', strength: '兼具 NoSQL 灵活规格与关系型 B+Tree 毫秒级联合索引能力', cost: '仅针对高频筛选字段建索引，长尾属性仍需走 ES 或应用层过滤' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · Secondary Indexes and Generated Columns', note: '官方详解如何在 VIRTUAL 生成列上建立二级索引加速 JSON 查询', url: 'https://dev.mysql.com/doc/refman/8.4/en/create-table-secondary-indexes.html' },
      { title: 'MySQL 8.4 Manual · The JSON Data Type', note: 'MySQL 8 二进制 JSON 存储格式与路径查询优化说明', url: 'https://dev.mysql.com/doc/refman/8.4/en/json.html' }
    ],
    imports: ['strings'],
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE categories (
\t\t\tid INT UNSIGNED PRIMARY KEY,
\t\t\tkind ENUM('backend','frontend') NOT NULL,
\t\t\tname VARCHAR(64) NOT NULL
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE category_mappings (
\t\t\tfrontend_id INT UNSIGNED NOT NULL,
\t\t\tbackend_id INT UNSIGNED NOT NULL,
\t\t\tPRIMARY KEY (frontend_id, backend_id)
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE skus (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tbackend_cat_id INT UNSIGNED NOT NULL,
\t\t\tsku_code VARCHAR(32) NOT NULL,
\t\t\tattrs JSON NOT NULL,
\t\t\tspec_color VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.color'))) VIRTUAL,
\t\t\tspec_storage VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.storage'))) VIRTUAL,
\t\t\tprice_cents BIGINT UNSIGNED NOT NULL,
\t\t\tKEY idx_cat_specs (backend_cat_id, spec_color, spec_storage)
\t\t) ENGINE=InnoDB;
\t\tINSERT INTO categories VALUES (101, 'backend', '智能手机'), (102, 'backend', '降噪耳机'), (901, 'frontend', '极客数码馆');
\t\tINSERT INTO category_mappings VALUES (901, 101), (901, 102);
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO skus(backend_cat_id, sku_code, attrs, price_cents) VALUES (?, ?, ?, ?)")
\tcolors := []string{"black", "silver", "blue", "titanium"}
\tstorages := []string{"128G", "256G", "512G"}
\tfor i := 1; i <= 1800; i++ {
\t\tcatID := 101
\t\tif i%2 == 0 { catID = 102 }
\t\tattrJSON := fmt.Sprintf(\`{"color":"%s","storage":"%s","brand":"XiaohuanSelect"}\`, colors[i%4], storages[(i/4)%3])
\t\tif _, err := stmt.ExecContext(ctx, catID, fmt.Sprintf("SKU-%05d", i), attrJSON, 199900+i*10); err != nil { return err }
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
\tfmt.Println("前台频道 + JSON 虚拟生成列联合索引执行计划:")
\tfmt.Println(strings.TrimSpace(plan))
\treturn nil`,
    challenge: `\t// 故障复现：
\t// 1) skus 把规格塞进了 JSON，却没有建 VIRTUAL 生成列与联合索引，查前台馆(901)下 black + 256G 退化成全表扫描 1800 行！
\t// 2) category_mappings 漏映射了后台类目 102（降噪耳机），导致前台「极客数码馆」少了一半商品！
\t// 请补齐 category_mappings 映射、为 skus 添加 spec_color/spec_storage VIRTUAL 生成列与联合索引 (backend_cat_id, spec_color, spec_storage)。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE categories (
\t\t\tid INT UNSIGNED PRIMARY KEY,
\t\t\tkind ENUM('backend','frontend') NOT NULL,
\t\t\tname VARCHAR(64) NOT NULL
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE category_mappings (
\t\t\tfrontend_id INT UNSIGNED NOT NULL,
\t\t\tbackend_id INT UNSIGNED NOT NULL,
\t\t\tPRIMARY KEY (frontend_id, backend_id)
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE skus (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tbackend_cat_id INT UNSIGNED NOT NULL,
\t\t\tsku_code VARCHAR(32) NOT NULL,
\t\t\tattrs JSON NOT NULL,
\t\t\tprice_cents BIGINT UNSIGNED NOT NULL
\t\t) ENGINE=InnoDB;
\t\tINSERT INTO categories VALUES (101, 'backend', '智能手机'), (102, 'backend', '降噪耳机'), (901, 'frontend', '极客数码馆');
\t\tINSERT INTO category_mappings VALUES (901, 101);
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO skus(backend_cat_id, sku_code, attrs, price_cents) VALUES (?, ?, ?, ?)")
\tcolors := []string{"black", "silver", "blue", "titanium"}
\tstorages := []string{"128G", "256G", "512G"}
\tfor i := 1; i <= 1800; i++ {
\t\tcatID := 101
\t\tif i%2 == 0 { catID = 102 }
\t\tattrJSON := fmt.Sprintf(\`{"color":"%s","storage":"%s","brand":"XiaohuanSelect"}\`, colors[i%4], storages[(i/4)%3])
\t\tif _, err := stmt.ExecContext(ctx, catID, fmt.Sprintf("SKU-%05d", i), attrJSON, 199900+i*10); err != nil { return err }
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
\tfmt.Println("当前未建生成列索引的执行计划:", strings.TrimSpace(plan))
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE categories (
\t\t\tid INT UNSIGNED PRIMARY KEY,
\t\t\tkind ENUM('backend','frontend') NOT NULL,
\t\t\tname VARCHAR(64) NOT NULL
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE category_mappings (
\t\t\tfrontend_id INT UNSIGNED NOT NULL,
\t\t\tbackend_id INT UNSIGNED NOT NULL,
\t\t\tPRIMARY KEY (frontend_id, backend_id)
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE skus (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tbackend_cat_id INT UNSIGNED NOT NULL,
\t\t\tsku_code VARCHAR(32) NOT NULL,
\t\t\tattrs JSON NOT NULL,
\t\t\tspec_color VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.color'))) VIRTUAL,
\t\t\tspec_storage VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.storage'))) VIRTUAL,
\t\t\tprice_cents BIGINT UNSIGNED NOT NULL,
\t\t\tKEY idx_cat_specs (backend_cat_id, spec_color, spec_storage)
\t\t) ENGINE=InnoDB;
\t\tINSERT INTO categories VALUES (101, 'backend', '智能手机'), (102, 'backend', '降噪耳机'), (901, 'frontend', '极客数码馆');
\t\tINSERT INTO category_mappings VALUES (901, 101), (901, 102);
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tstmt, _ := tx.PrepareContext(ctx, "INSERT INTO skus(backend_cat_id, sku_code, attrs, price_cents) VALUES (?, ?, ?, ?)")
\tcolors := []string{"black", "silver", "blue", "titanium"}
\tstorages := []string{"128G", "256G", "512G"}
\tfor i := 1; i <= 1800; i++ {
\t\tcatID := 101
\t\tif i%2 == 0 { catID = 102 }
\t\tattrJSON := fmt.Sprintf(\`{"color":"%s","storage":"%s","brand":"XiaohuanSelect"}\`, colors[i%4], storages[(i/4)%3])
\t\tif _, err := stmt.ExecContext(ctx, catID, fmt.Sprintf("SKU-%05d", i), attrJSON, 199900+i*10); err != nil { return err }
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
\tfmt.Println("修复后执行计划:", strings.TrimSpace(plan))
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
expect("skus 已定义 spec_color / spec_storage 虚拟生成列", genColCnt >= 2, fmt.Sprintf("virtual_cols=%d", genColCnt))

var tree string
errTree := db.QueryRowContext(ctx, \`
	EXPLAIN FORMAT=TREE
	SELECT k.id, k.sku_code, k.price_cents
	FROM category_mappings m
	JOIN skus k ON k.backend_cat_id = m.backend_id
	WHERE m.frontend_id = 901 AND k.spec_color = 'black' AND k.spec_storage = '256G'
\`).Scan(&tree)
expect("多维规格筛选命中生成列联合索引（无 Table scan）", errTree == nil && strings.Contains(tree, "Index lookup") && !strings.Contains(tree, "Table scan"), strings.TrimSpace(tree))`,
    task: '① 在 `category_mappings` 中补齐前台馆 `901 → 102` 映射；② 为 `skus` 新增 `spec_color`、`spec_storage` 两个 `VIRTUAL` 生成列并建立联合索引 `(backend_cat_id, spec_color, spec_storage)`，使前台频道多维规格筛选命中 150 条且无全表扫描。',
    hints: [
      '虚拟生成列语法：`spec_color VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, \'$.color\'))) VIRTUAL`。',
      '在 `skus` 建表定义里加入 `KEY idx_cat_specs (backend_cat_id, spec_color, spec_storage)`，并在 `category_mappings` 插入 `(901, 102)`。'
    ],
    question: '为什么电商 SKU 规格表在 MySQL 8 中推荐用 `JSON + VIRTUAL 生成列二级索引`，而不是把生成列设为 `STORED`？',
    options: [
      '`STORED` 生成列不能建索引',
      '`VIRTUAL` 生成列不占聚簇表主数据页空间、支持 `ALGORITHM=INSTANT` 毫秒在线新增，且二级索引 B+Tree 仍会物理存储其值供极速查询',
      '`VIRTUAL` 生成列会自动跳过 SQL 类型检查',
      '`JSON` 列只能配合 `VIRTUAL` 使用，不能用 `STORED`'
    ],
    answer: 1,
    explanation: '`VIRTUAL` 列把“灵活无冗余的聚簇表”与“物理有序的高效二级索引”合二为一，是现代 MySQL 8 电商规格体系的标准解法。',
    source: 'MySQL 8.4 Reference Manual - Secondary Indexes and Generated Columns'
  },
  {
    id: 'db-sql-safety',
    module: '01 · 货架领域建模与核心查询',
    tag: '货架坑位 · 定时上下架 · 防注入',
    shortTitle: 'Day 3：货架坑位编排、定时上下架与防注入',
    title: '货架运营域设计：M:N 坑位置顶、定时上下架与防 SQL 注入',
    minutes: 20,
    kind: '真实实验',
    goal: '把同一款商品同时挂上「首页精选」「新人特惠」等多个 C 端货架（标准 M:N 中间表建模），并亲手复现搜索框 SQL 注入漏洞、用 `?` 参数化查询 + `ErrNoRows` + `sql.NullString` 筑牢接口防线。',
    scenario: {
      title: '【小欢甄选 Day 3】运营要配置多个主题货架，结果 C 端货架搜索接口刚上线就被 `' + "' OR '1'='1" + '` 拖出全部未上架新品！',
      problem: '商品已经建好，运营需要在「首页精选」「爆款清仓」等货架里按不同排序权重自由挂载商品（一个商品可出现在多个货架，一个货架包含多个商品）。与此同时，开发写 C 端按货架编码查商品的接口时，偷懒用了 `fmt.Sprintf` 拼接 `shelf_code`，被测试同学一行注入载荷直接绕过了上架状态校验，把后台隐藏的内部测试货架全拖了出来！',
      impact: '在关系型数据库里，**多对多关系必须通过中间关联表解耦**（不能在商品表里塞逗号拼接的 `shelf_ids = "1,3,5"`）；而 Go 后端任何拼进 SQL 的外部输入，只要没走 `?` 参数化占位符，就是敞开大门的拖库漏洞！'
    },
    commands: [
      { cmd: 'UNIQUE KEY uk_shelf_spu (shelf_id, spu_id)', desc: '货架-商品中间表的复合唯一键：防同一货架重复挂同一商品' },
      { cmd: 'db.QueryRowContext(ctx, "SELECT ... WHERE shelf_code = ? AND visible = 1", code)', desc: '参数化占位符 ?：让数据库把用户输入永远当作纯字符串数据而非 SQL 语法' },
      { cmd: 'errors.Is(err, sql.ErrNoRows)', desc: '区分“货架不存在/已下线”与“数据库异常”，不把正常空结果报成 500' },
      { cmd: 'var subtitle sql.NullString', desc: '安全扫描允许为 NULL 的营销副标题，防止 Scan 直接崩溃' }
    ],
    body: `### 1. 货架和商品是典型的「多对多（M:N）」关系，千万别用逗号拼接！

初学者常想在 \`spus\` 表里加一列 \`shelf_ids VARCHAR(100)\` 存 \`"1,3,5"\`。这么干不出三天就会崩溃：
- 无法给“第 3 号货架上的所有商品”走索引查询（只能全表 \`LIKE '%,3,%'\`）；
- 无法表达**每个货架独立的展示顺序**（同一款耳机在首页排第 1，在数码馆排第 8）！

**标准关系建模：三张表搞定多货架陈列 + 锁坑置顶 + 定时上下架**
- \`shelves(id, shelf_code, name, subtitle, visible, start_at, end_at)\`：货架频道本身，\`start_at/end_at\` 实现大促零点自动定时生效与自动下线，不用半夜人工守点改库！
- \`shelf_items(id, shelf_id, spu_id, pin_slot, sort_weight, start_at, end_at)\`：货架坑位关系表：
  - \`UNIQUE KEY uk_shelf_spu (shelf_id, spu_id)\` 防同一货架重复挂同一商品；
  - \`pin_slot INT NULL\` 支持运营锁死第 1、第 3 广告坑位，其余未锁坑位按 \`sort_weight DESC\` 自动补位（\`ORDER BY (pin_slot IS NULL), pin_slot ASC, sort_weight DESC\`）！

### 2. 字符串拼接如何把 C 端搜索框变成“拖库工具”？（协议层原理）

假设接口只允许 C 端查询 \`visible = 1\` 的公开货架：
- **危险拼接**：\`fmt.Sprintf("SELECT id, name, subtitle FROM shelves WHERE shelf_code = '%s' AND visible = 1", input)\`
- 当黑客传入 \`input = "' OR '1'='1' -- "\`，拼出的 SQL 瞬间变成：
  \`\`\`sql
  SELECT id, name, subtitle FROM shelves WHERE shelf_code = '' OR '1'='1' -- ' AND visible = 1
  \`\`\`
  后面的 \`AND visible = 1\` 被 \`--\` 注释掉，未公开的内部预展货架直接泄露！
- **参数化查询（\`?\`）**：驱动把 \`input\` 作为独立数据值传给 MySQL，引擎只找 \`shelf_code\` 字面量等于 \`"' OR '1'='1' -- "\` 的货架——查无此架，安全返回 \`sql.ErrNoRows\`！

### 3. Go \`database/sql\` 处理空行与可空字段

1. **\`errors.Is(err, sql.ErrNoRows)\`**：\`QueryRowContext\` 查不到行时会返回这个哨兵错误，业务层应优雅返回“货架不存在”，不要把它当成系统故障抛 500；
2. **\`sql.NullString\`**：像货架副标题 \`subtitle\` 这种可空列，如果数据库存的是 \`NULL\`，直接 \`Scan(&str)\` 会直接报错！用 \`sql.NullString\` 或 SQL 里写 \`COALESCE(subtitle, '')\` 即可稳健读取。

> **下一步预告**：货架和商品的关系已经建好了！现在 C 端打开「首页精选」货架时，需要把货架上的 SPU 和它下面各个 SKU 的起售价、总库存拼成商品卡片——第 3 节我们就用 4 行迷你表彻底吃透 \`LEFT JOIN\` 与 \`NULL\` 陷阱！`,
    pitfalls: [
      {
        wrong: '在 `spus` 表里加一列 `shelf_ids = "1,2,5"` 存所属货架。',
        right: '反范式逗号拼接既无法走索引查某货架商品，也无法为不同货架单独维护排序权重 `sort_order` 与促销角标！多对多必须建中间关联表 `shelf_items`。'
      },
      {
        wrong: '想让 C 端动态选择“按价格升序”或“按销量降序”，把列名传给 `ORDER BY ?`。',
        right: '`?` 只能绑定数据值，不能绑定列名/排序关键词！动态排序必须用 Go 白名单 `map/switch` 映射到写死的合法 SQL 片段。'
      }
    ],
    comparison: [
      { name: 'M:N 中间表 shelf_items', strength: '支持独立排序权重、促销角标、唯一约束与高效索引检索', cost: '查询货架商品时需要多做一次轻量 JOIN' },
      { name: '参数化占位符 (?)', strength: '从协议/词法层根治 SQL 注入，零绕过可能', cost: '仅绑定值，表名/列名需白名单映射' }
    ],
    references: [
      { title: 'Go Official Docs · Avoiding SQL injection risk', note: 'Go 官方 database/sql 参数化防注入与白名单规范', url: 'https://go.dev/doc/database/sql-injection' }
    ],
    imports: ['errors'],
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE shelves (
\t\t\tid BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
\t\t\tshelf_code VARCHAR(32) NOT NULL UNIQUE,
\t\t\tname VARCHAR(64) NOT NULL,
\t\t\tsubtitle VARCHAR(120) NULL,
\t\t\tvisible TINYINT UNSIGNED NOT NULL DEFAULT 1
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE shelf_items (
\t\t\tid BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
\t\t\tshelf_id BIGINT UNSIGNED NOT NULL,
\t\t\tspu_id BIGINT UNSIGNED NOT NULL,
\t\t\tsort_order INT NOT NULL DEFAULT 0,
\t\t\tUNIQUE KEY uk_shelf_spu (shelf_id, spu_id),
\t\t\tKEY idx_shelf_sort (shelf_id, sort_order)
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE shelf_audit (case_name VARCHAR(32) PRIMARY KEY, passed TINYINT NOT NULL, detail VARCHAR(120) NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO shelves(shelf_code, name, subtitle, visible) VALUES
\t\t\t('internal_secret', '双11内部底价预展', NULL, 0),
\t\t\t('home_featured', '首页精选货架', NULL, 1);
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

\tf1, n1, _, err := getPublicShelf("' OR '1'='1' -- ")
\tif err != nil { return err }
\t_, _ = db.ExecContext(ctx, "INSERT INTO shelf_audit VALUES ('injection_blocked', ?, ?)", !f1, fmt.Sprintf("found=%v name=%s", f1, n1))

\tf2, n2, sub2, err := getPublicShelf("home_featured")
\tif err != nil { return err }
\t_, _ = db.ExecContext(ctx, "INSERT INTO shelf_audit VALUES ('public_null_subtitle', ?, ?)", f2 && n2 == "首页精选货架", fmt.Sprintf("found=%v name=%s sub=%q", f2, n2, sub2))

\tfmt.Printf("注入拦截=%v | 公开货架(NULL 副标题)正常展示=%v\\n", !f1, f2)
\treturn nil`,
    challenge: `\t// 故障复现：
\t// 1) getPublicShelf 用 fmt.Sprintf 拼接 shelf_code，攻击载荷 "' OR '1'='1' -- " 直接把内部隐藏货架 internal_secret 拖了出来！
\t// 2) 直接用普通 string Scan 允许为 NULL 的 subtitle，导致合法访问 home_featured 时直接报错！
\t// 请用 ? 参数化查询 + sql.NullString + errors.Is(err, sql.ErrNoRows) 修复。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE shelves (
\t\t\tid BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
\t\t\tshelf_code VARCHAR(32) NOT NULL UNIQUE,
\t\t\tname VARCHAR(64) NOT NULL,
\t\t\tsubtitle VARCHAR(120) NULL,
\t\t\tvisible TINYINT UNSIGNED NOT NULL DEFAULT 1
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE shelf_audit (case_name VARCHAR(32) PRIMARY KEY, passed TINYINT NOT NULL, detail VARCHAR(120) NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO shelves(shelf_code, name, subtitle, visible) VALUES
\t\t\t('internal_secret', '双11内部底价预展', NULL, 0),
\t\t\t('home_featured', '首页精选货架', NULL, 1);
\t\`)
\tif err != nil { return err }

\tgetPublicShelf := func(code string) (found bool, name, subtitle string, err error) {
\t\t// Bug 1: 字符串拼接 SQL 注入漏洞！
\t\tq := fmt.Sprintf("SELECT name, subtitle FROM shelves WHERE shelf_code = '%s' AND visible = 1", code)
\t\t// Bug 2: 普通 string 扫描 NULL 列崩溃！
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
\t\t\tid BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
\t\t\tshelf_code VARCHAR(32) NOT NULL UNIQUE,
\t\t\tname VARCHAR(64) NOT NULL,
\t\t\tsubtitle VARCHAR(120) NULL,
\t\t\tvisible TINYINT UNSIGNED NOT NULL DEFAULT 1
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE shelf_audit (case_name VARCHAR(32) PRIMARY KEY, passed TINYINT NOT NULL, detail VARCHAR(120) NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO shelves(shelf_code, name, subtitle, visible) VALUES
\t\t\t('internal_secret', '双11内部底价预展', NULL, 0),
\t\t\t('home_featured', '首页精选货架', NULL, 1);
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
    verify: `var p1, p2 int
var d1, d2 string
_ = db.QueryRowContext(ctx, "SELECT passed, detail FROM shelf_audit WHERE case_name='injection_blocked'").Scan(&p1, &d1)
_ = db.QueryRowContext(ctx, "SELECT passed, detail FROM shelf_audit WHERE case_name='public_null_subtitle'").Scan(&p2, &d2)
expect("SQL 注入载荷无法拖出内部隐藏货架", p1 == 1, d1)
expect("subtitle 为 NULL 的公开货架正常渲染无 Scan 崩溃", p2 == 1, d2)`,
    task: '修复 `getPublicShelf`：① 使用 `?` 参数化占位符拦截 SQL 注入，确保隐藏货架不泄露；② 使用 `sql.NullString` 安全扫描可空副标题 `subtitle`。',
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
    module: '01 · 货架领域建模与核心查询',
    tag: '货架拼装 · LEFT JOIN',
    shortTitle: 'Day 4：货架商品卡 JOIN 与 NULL 陷阱',
    title: '组装 C 端货架商品卡：LEFT JOIN、ON vs WHERE 与 NULL 三值逻辑',
    minutes: 20,
    kind: '真实实验',
    goal: '用 3 款 小欢甄选 真实商品（正常在售、全规格缺货下架、预售未配 SKU）肉眼推演 LEFT JOIN 全过程，根治“右表条件写进 WHERE 导致预售品从货架消失”的经典线上 Bug。',
    scenario: {
      title: '【小欢甄选 Day 4】货架上刚配置的“新品预售”和“待补货爆款”，在 App 列表里全凭空消失了！',
      problem: 'C 端货架卡片需要展示每个上架 SPU 的「在售 SKU 数量」和「最低起售价（无在售规格则显示 0，前端展示“补货中”）」。开发写了 `FROM spus s LEFT JOIN skus k ON k.spu_id = s.id WHERE k.on_sale = 1`——结果两款待补货/预售商品连同卡片一起从货架上彻底蒸发了！',
      impact: '在 SQL 中，**`ON` 决定右表哪些行参与配对，`WHERE` 在配对完成后对整行做生死裁决**。右表条件放进 `WHERE` 后，原本被 `LEFT JOIN` 贴心补出 `NULL` 的左表商品全因 `NULL = 1` 判为 UNKNOWN 而被误杀！'
    },
    commands: [
      { cmd: 'FROM spus s LEFT JOIN skus k ON k.spu_id = s.id AND k.on_sale = 1', desc: '右表过滤放 ON：保留全部货架 SPU，无在售 SKU 时右表补 NULL' },
      { cmd: 'COUNT(k.id) -- 而非 COUNT(*)', desc: '统计在售规格数必须写 COUNT(右表非空列)，避免 NULL 行被误算成 1' },
      { cmd: 'COALESCE(MIN(k.price_cents), 0)', desc: '把缺货商品的 NULL 最低价优雅转为 0，前端据此展示“补货中”' }
    ],
    body: `### 用 3 款 小欢甄选 商品，一步步看清货架卡是怎么拼出来的！

假设当前首页货架挂了 3 款已上架的 SPU（\`spus\`）：
- **\`101\` · 旗舰无线耳机**（下有 2 个在售 SKU：299 元、399 元）
- **\`102\` · 限量机械键盘**（下有 1 个 SKU，但暂时售罄停售 \`on_sale = 0\`）
- **\`103\` · 预售智能手表**（运营刚建好 SPU 预热，还没录入任何 SKU）

现在产品要渲染货架列表：**3 款 SPU 都必须出现**，有在售规格的展示「最低起售价 + 在售规格数」，没有的展示「0 规格 / 0 元（补货中）」。

#### 看看错误写法（\`WHERE k.on_sale = 1\`）中间发生了什么：
1. \`LEFT JOIN\` 先按 \`spu_id\` 配对，得到 4 行中间结果：
   - \`(101 耳机, SKU-1, on_sale=1, 29900)\`
   - \`(101 耳机, SKU-2, on_sale=1, 39900)\`
   - \`(102 键盘, SKU-3, on_sale=0, 59900)\`
   - \`(103 手表, NULL,  NULL,      NULL)\`
2. 紧接着执行 \`WHERE k.on_sale = 1\`：
   - 键盘 \`on_sale = 0\` → **被踢出！**
   - 手表 \`on_sale = NULL\` → SQL 三值逻辑中 \`NULL = 1\` 是 **UNKNOWN（非真）** → **被踢出！**
   - 货架上只剩 1 款耳机，预售和补货商品全消失了！

#### 正确写法（把 \`k.on_sale = 1\` 移进 \`ON\` + \`COUNT(k.id)\`）：
\`\`\`sql
SELECT s.id, s.title,
       COUNT(k.id) AS active_sku_cnt,
       COALESCE(MIN(k.price_cents), 0) AS min_price_cents
FROM spus s
LEFT JOIN skus k
  ON k.spu_id = s.id AND k.on_sale = 1
GROUP BY s.id, s.title;
\`\`\`
- 配对时只拿 \`on_sale = 1\` 的 SKU 去配：耳机配到 2 行；键盘和手表没配到，\`LEFT JOIN\` **忠实保留它们并把右表补 NULL**；
- 聚合时 **\`COUNT(k.id)\` 会自动忽略 NULL**（准确算出 0 个在售规格！如果粗心写 \`COUNT(*)\` 会错算成 1 个！）；
- \`COALESCE(MIN(k.price_cents), 0)\` 把 NULL 转成 \`0\`，三款商品整整齐齐出现在货架上！

> **下一步预告**：货架列表能正确展示了，接下来运营想给每个类目货架自动挂出「销量 Top-2 爆款」榜单——第 4 节我们用 SQL 逻辑执行顺序与窗口函数优雅搞定！`,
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
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE spus (id INT PRIMARY KEY, title VARCHAR(64) NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE skus (id INT AUTO_INCREMENT PRIMARY KEY, spu_id INT NOT NULL, on_sale TINYINT NOT NULL, price_cents INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE shelf_cards (spu_id INT PRIMARY KEY, active_sku_cnt INT NOT NULL, min_price_cents INT NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO spus VALUES (101, '旗舰无线耳机'), (102, '限量机械键盘'), (103, '预售智能手表');
\t\tINSERT INTO skus(spu_id, on_sale, price_cents) VALUES
\t\t\t(101, 1, 29900), (101, 1, 39900), (102, 0, 59900);
\t\`)
\tif err != nil { return err }

\t_, err = db.ExecContext(ctx, \`
\t\tINSERT INTO shelf_cards(spu_id, active_sku_cnt, min_price_cents)
\t\tSELECT s.id, COUNT(k.id), COALESCE(MIN(k.price_cents), 0)
\t\tFROM spus s
\t\tLEFT JOIN skus k ON k.spu_id = s.id AND k.on_sale = 1
\t\tGROUP BY s.id
\t\`)
\tif err != nil { return err }

\trows, _ := db.QueryContext(ctx, "SELECT spu_id, active_sku_cnt, min_price_cents FROM shelf_cards ORDER BY spu_id")
\tdefer rows.Close()
\tfor rows.Next() {
\t\tvar id, cnt, minP int
\t\t_ = rows.Scan(&id, &cnt, &minP)
\t\tfmt.Printf("SPU %d -> 在售 SKU=%d 个 | 起售价=%d 分\\n", id, cnt, minP)
\t}
\treturn nil`,
    challenge: `\t// 故障复现：货架卡片 SQL 把 k.on_sale = 1 写进了 WHERE，导致缺货键盘(102)与预售手表(103)全部从货架蒸发！
\t// 请修正 SQL（把过滤移入 ON 并用 COUNT(k.id)），让 3 款 SPU 全部展示且统计精准。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE spus (id INT PRIMARY KEY, title VARCHAR(64) NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE skus (id INT AUTO_INCREMENT PRIMARY KEY, spu_id INT NOT NULL, on_sale TINYINT NOT NULL, price_cents INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE shelf_cards (spu_id INT PRIMARY KEY, active_sku_cnt INT NOT NULL, min_price_cents INT NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO spus VALUES (101, '旗舰无线耳机'), (102, '限量机械键盘'), (103, '预售智能手表');
\t\tINSERT INTO skus(spu_id, on_sale, price_cents) VALUES
\t\t\t(101, 1, 29900), (101, 1, 39900), (102, 0, 59900);
\t\`)
\tif err != nil { return err }

\t// Bug: 右表过滤写在 WHERE 里，且误用 COUNT(*)！
\t_, err = db.ExecContext(ctx, \`
\t\tINSERT INTO shelf_cards(spu_id, active_sku_cnt, min_price_cents)
\t\tSELECT s.id, COUNT(*), COALESCE(MIN(k.price_cents), 0)
\t\tFROM spus s
\t\tLEFT JOIN skus k ON k.spu_id = s.id
\t\tWHERE k.on_sale = 1
\t\tGROUP BY s.id
\t\`)
\tif err != nil { return err }
\tfmt.Println("当前货架卡片已生成，请检查 102 与 103 是否消失！")
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE spus (id INT PRIMARY KEY, title VARCHAR(64) NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE skus (id INT AUTO_INCREMENT PRIMARY KEY, spu_id INT NOT NULL, on_sale TINYINT NOT NULL, price_cents INT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE shelf_cards (spu_id INT PRIMARY KEY, active_sku_cnt INT NOT NULL, min_price_cents INT NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO spus VALUES (101, '旗舰无线耳机'), (102, '限量机械键盘'), (103, '预售智能手表');
\t\tINSERT INTO skus(spu_id, on_sale, price_cents) VALUES
\t\t\t(101, 1, 29900), (101, 1, 39900), (102, 0, 59900);
\t\`)
\tif err != nil { return err }

\t_, err = db.ExecContext(ctx, \`
\t\tINSERT INTO shelf_cards(spu_id, active_sku_cnt, min_price_cents)
\t\tSELECT s.id, COUNT(k.id), COALESCE(MIN(k.price_cents), 0)
\t\tFROM spus s
\t\tLEFT JOIN skus k ON k.spu_id = s.id AND k.on_sale = 1
\t\tGROUP BY s.id
\t\`)
\tif err != nil { return err }
\tfmt.Println("修复完成：3 款货架商品完整保留且在售规格与起售价准确。")
\treturn nil`,
    verify: `var total, c1, p1, c2, p2, c3, p3 int
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM shelf_cards").Scan(&total)
_ = db.QueryRowContext(ctx, "SELECT active_sku_cnt, min_price_cents FROM shelf_cards WHERE spu_id = 101").Scan(&c1, &p1)
_ = db.QueryRowContext(ctx, "SELECT active_sku_cnt, min_price_cents FROM shelf_cards WHERE spu_id = 102").Scan(&c2, &p2)
_ = db.QueryRowContext(ctx, "SELECT active_sku_cnt, min_price_cents FROM shelf_cards WHERE spu_id = 103").Scan(&c3, &p3)
expect("保留全部 3 款货架商品（含缺货与预售款）", total == 3, fmt.Sprintf("cards=%d", total))
expect("耳机(101) 有 2 个在售 SKU 且最低起售价 29900 分", c1 == 2 && p1 == 29900, fmt.Sprintf("cnt=%d min=%d", c1, p1))
expect("键盘(102) 与手表(103) 均准确统计为 0 规格 0 元", c2 == 0 && p2 == 0 && c3 == 0 && p3 == 0, fmt.Sprintf("102=(%d,%d) 103=(%d,%d)", c2, p2, c3, p3))`,
    task: '将 `k.on_sale = 1` 移入 `LEFT JOIN ... ON` 子句并改用 `COUNT(k.id)`，使全部 3 款 SPU 出现在 `shelf_cards` 中且在售数与起售价准确。',
    hints: [
      '把 `LEFT JOIN skus k ON k.spu_id = s.id WHERE k.on_sale = 1` 改为 `LEFT JOIN skus k ON k.spu_id = s.id AND k.on_sale = 1`。',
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
    module: '01 · 货架领域建模与核心查询',
    tag: '类目榜单 · 窗口函数',
    shortTitle: 'Day 5：类目爆款 Top-N 与窗口函数',
    title: '货架类目爆款榜：SQL 真实执行顺序、HAVING 与窗口函数',
    minutes: 22,
    kind: '真实实验',
    goal: '彻底理顺 SQL 逻辑执行流水线（FROM → WHERE → GROUP BY → HAVING → SELECT/窗口 → ORDER BY → LIMIT），用 MySQL 8 CTE + `ROW_NUMBER()` 轻松算出每个货架类目的销量前 2 名爆款！',
    scenario: {
      title: '【小欢甄选 Day 5】首页要按类目展示“数码馆前 2 名 + 图书馆前 2 名”，用 `ORDER BY sales DESC LIMIT 2` 全砸成一锅粥！',
      problem: '运营想给首页每个垂直货架自动生成「本类目热销 Top-2」榜单。开发一开始直接 `ORDER BY sales DESC LIMIT 2`，结果两个名额全被数码馆拿走了，图书馆 1 款都没上榜；试着用 `GROUP BY category_id` 又把单品名称全压扁弄丢了！',
      impact: '在业务分析与 C 端榜单场景中，**分组折叠（`GROUP BY`）和分组内保留明细排名（窗口函数 `OVER (PARTITION BY ...)`）** 是两把完全不同的工具，分清它们能让你的 SQL 功力瞬间上一个台阶！'
    },
    commands: [
      { cmd: 'WHERE status = 1 GROUP BY category_id HAVING SUM(sales) >= 500', desc: 'WHERE 在分组前滤行（可走索引），HAVING 在分组汇总后筛组' },
      { cmd: 'ROW_NUMBER() OVER (PARTITION BY category_id ORDER BY sales DESC, id ASC)', desc: '按类目分区内连续编号，不折叠明细行，一招解决分组 Top-N' },
      { cmd: 'WITH ranked AS (...) SELECT * FROM ranked WHERE rn <= 2', desc: 'CTE 公共表表达式：把两步逻辑拆成清晰的流水线' }
    ],
    body: `### 1. 先记住这张“数据库执行流水线”地图

我们写 SQL 时 \`SELECT\` 排第一，但 MySQL 真正按这个顺序消化你的 SQL：
1. **\`FROM / JOIN\`**：拉出 \`spus\` 表并完成关联；
2. **\`WHERE\`**：先滤掉下架商品（**趁早减负，能走索引！**）；
3. **\`GROUP BY\`**：把剩下的行按类目压成汇总组；
4. **\`HAVING\`**：分组算完 \`SUM(sales)\` 后，淘汰不达标的类目组；
5. **\`SELECT\` & 窗口函数 \`OVER(...)\`**：产出列别名和组内名次 \`rn\`；
6. **\`ORDER BY\` → \`LIMIT\`**：最后排序截断返回。

现在你一眼就能解释两个经典困惑：
- 为什么 \`WHERE SUM(sales) > 500\` 报错？因为跑到第 2 步 \`WHERE\` 时还没分组呢！
- 为什么 \`WHERE rn <= 2\` 报错？因为跑到第 2 步时，第 5 步的窗口函数 \`rn\` 还没算出来！必须用 \`WITH ranked AS (...)\` 包一层，再在外层 \`WHERE rn <= 2\`！

### 2. \`GROUP BY\`（压扁汇总）vs 窗口函数（贴名次标签）

- **\`GROUP BY category_id\`**：把数码馆 3 款商品压成 1 行汇总（总销量 2010），单品名字消失；
- **\`ROW_NUMBER() OVER (PARTITION BY category_id ORDER BY sales DESC, id ASC)\`**：保留全部 6 款商品的明细，只在每款商品旁边贴一张“本类目第几名”的徽章：
  - 数码馆：人体工学椅(880) → \`rn=1\`，机械键盘(620) → \`rn=2\`，降噪耳机(510) → \`rn=3\`
  - 图书馆：DDIA(900) → \`rn=1\`，MySQL实战(750) → \`rn=2\`，算法导论(400) → \`rn=3\`
  最后外层取 \`WHERE rn <= 2\`，两个类目各 2 款爆品整齐上榜！

> **阶段 01 小结与预告**：至此 小欢甄选 货架域的 5 大建模基石（SPU/SKU、前后台类目与 JSON 生成列、坑位与定时上下架、商品卡 JOIN、类目爆款榜）全部就位！接下来进入 **阶段 02（Day 12–16）：商品发布状态机与 InnoDB 物理存储**——先解决「B 端改草稿不影响 C 端线上展示」，再钻进 16KB 物理页消灭随机 UUID 页分裂和富文本行溢出！`,
    pitfalls: [
      {
        wrong: '把普通行过滤条件 `status = 1` 写进 `HAVING` 里。',
        right: '`HAVING` 是在全表分组之后才过滤的，既浪费算力又无法走索引！普通条件永远放 `WHERE`，只有聚合结果条件才放 `HAVING`。'
      },
      {
        wrong: '窗口排序只写 `ORDER BY sales DESC`，两款商品销量相同时名次随机抖动。',
        right: '永远在最后追加唯一主键 `id ASC` 打破平局，确保刷新页面时榜单顺序稳定不闪烁！'
      }
    ],
    comparison: [
      { name: 'GROUP BY + HAVING', strength: '按类目/商家折叠输出汇总指标（总销量、客单价）', cost: '会折叠掉单品明细行，无法直接取组内 Top-N 详情' },
      { name: 'CTE + 窗口函数 ROW_NUMBER()', strength: '不丢明细行，5 行代码优雅搞定分组 Top-N、累计求和与环比', cost: '需 MySQL 8.0+ / PostgreSQL 支持' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · Window Functions Usage', note: '官方 ROW_NUMBER / PARTITION BY 窗口函数详解', url: 'https://dev.mysql.com/doc/refman/8.4/en/window-functions-usage.html' }
    ],
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE shelf_spus (id INT PRIMARY KEY, category VARCHAR(16) NOT NULL, title VARCHAR(32) NOT NULL, sales INT NOT NULL, status TINYINT NOT NULL DEFAULT 1) ENGINE=InnoDB;
\t\tCREATE TABLE shelf_top2 (id INT PRIMARY KEY, category VARCHAR(16) NOT NULL, title VARCHAR(32) NOT NULL, sales INT NOT NULL, rn INT NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO shelf_spus VALUES
\t\t\t(1, 'book', 'DDIA', 900, 1), (2, 'book', 'MySQL实战', 750, 1), (3, 'book', '算法导论', 400, 1),
\t\t\t(4, 'gear', '机械键盘', 620, 1), (5, 'gear', '人体工学椅', 880, 1), (6, 'gear', '降噪耳机', 510, 1),
\t\t\t(7, 'gear', '已下架样品', 9999, 0);
\t\`)
\tif err != nil { return err }

\t_, err = db.ExecContext(ctx, \`
\t\tINSERT INTO shelf_top2(id, category, title, sales, rn)
\t\tWITH ranked AS (
\t\t\tSELECT id, category, title, sales,
\t\t\t\tROW_NUMBER() OVER (PARTITION BY category ORDER BY sales DESC, id ASC) AS rn
\t\t\tFROM shelf_spus
\t\t\tWHERE status = 1
\t\t)
\t\tSELECT id, category, title, sales, rn FROM ranked WHERE rn <= 2
\t\`)
\tif err != nil { return err }

\trows, _ := db.QueryContext(ctx, "SELECT category, rn, title, sales FROM shelf_top2 ORDER BY category, rn")
\tdefer rows.Close()
\tfor rows.Next() {
\t\tvar cat, title string
\t\tvar rn, sales int
\t\t_ = rows.Scan(&cat, &rn, &title, &sales)
\t\tfmt.Printf("[%s 货架] TOP %d: %s (销量 %d)\\n", cat, rn, title, sales)
\t}
\treturn nil`,
    challenge: `\t// 故障复现：首页要展示【每个类目货架在售（status=1）销量前 2 名】（共 4 款，且过滤掉已下架的 id=7）。
\t// 当前 SQL 直接全表 LIMIT 2 且漏了 status=1 过滤，导致已下架样品霸榜、gear 漏选！
\t// 请用 CTE + WHERE status=1 + ROW_NUMBER() OVER (PARTITION BY category ORDER BY sales DESC, id ASC) 修复。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE shelf_spus (id INT PRIMARY KEY, category VARCHAR(16) NOT NULL, title VARCHAR(32) NOT NULL, sales INT NOT NULL, status TINYINT NOT NULL DEFAULT 1) ENGINE=InnoDB;
\t\tCREATE TABLE shelf_top2 (id INT PRIMARY KEY, category VARCHAR(16) NOT NULL, title VARCHAR(32) NOT NULL, sales INT NOT NULL, rn INT NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO shelf_spus VALUES
\t\t\t(1, 'book', 'DDIA', 900, 1), (2, 'book', 'MySQL实战', 750, 1), (3, 'book', '算法导论', 400, 1),
\t\t\t(4, 'gear', '机械键盘', 620, 1), (5, 'gear', '人体工学椅', 880, 1), (6, 'gear', '降噪耳机', 510, 1),
\t\t\t(7, 'gear', '已下架样品', 9999, 0);
\t\`)
\tif err != nil { return err }

\t// Bug: 未过滤下架商品，且全局 LIMIT 2 不是按类目各取前 2！
\t_, err = db.ExecContext(ctx, \`
\t\tINSERT INTO shelf_top2(id, category, title, sales, rn)
\t\tSELECT id, category, title, sales, 1
\t\tFROM shelf_spus
\t\tORDER BY sales DESC
\t\tLIMIT 2
\t\`)
\tif err != nil { return err }
\tfmt.Println("当前榜单未按类目分区且混入了下架商品，请使用窗口函数重构。")
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE shelf_spus (id INT PRIMARY KEY, category VARCHAR(16) NOT NULL, title VARCHAR(32) NOT NULL, sales INT NOT NULL, status TINYINT NOT NULL DEFAULT 1) ENGINE=InnoDB;
\t\tCREATE TABLE shelf_top2 (id INT PRIMARY KEY, category VARCHAR(16) NOT NULL, title VARCHAR(32) NOT NULL, sales INT NOT NULL, rn INT NOT NULL) ENGINE=InnoDB;
\t\tINSERT INTO shelf_spus VALUES
\t\t\t(1, 'book', 'DDIA', 900, 1), (2, 'book', 'MySQL实战', 750, 1), (3, 'book', '算法导论', 400, 1),
\t\t\t(4, 'gear', '机械键盘', 620, 1), (5, 'gear', '人体工学椅', 880, 1), (6, 'gear', '降噪耳机', 510, 1),
\t\t\t(7, 'gear', '已下架样品', 9999, 0);
\t\`)
\tif err != nil { return err }

\t_, err = db.ExecContext(ctx, \`
\t\tINSERT INTO shelf_top2(id, category, title, sales, rn)
\t\tWITH ranked AS (
\t\t\tSELECT id, category, title, sales,
\t\t\t\tROW_NUMBER() OVER (PARTITION BY category ORDER BY sales DESC, id ASC) AS rn
\t\t\tFROM shelf_spus
\t\t\tWHERE status = 1
\t\t)
\t\tSELECT id, category, title, sales, rn FROM ranked WHERE rn <= 2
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
    task: '先用 `WHERE status = 1` 过滤掉下架商品，再用 `CTE + ROW_NUMBER() OVER (PARTITION BY category ORDER BY sales DESC, id ASC)` 选出每个类目货架的销量前 2 名写入 `shelf_top2`（共 4 条）。',
    hints: [
      '在 `WITH ranked AS (...)` 内部加上 `WHERE status = 1` 把 id=7 的下架样品在排名前就滤掉。',
      '外层执行 `SELECT id, category, title, sales, rn FROM ranked WHERE rn <= 2`。'
    ],
    question: '为什么不能直接写 `SELECT id, ROW_NUMBER() OVER (...) AS rn FROM shelf_spus WHERE rn <= 2`？',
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
