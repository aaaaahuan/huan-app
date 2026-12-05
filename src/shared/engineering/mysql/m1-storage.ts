import type { LessonSeed } from '../course';

export const mysqlModule1Storage: LessonSeed[] = [
  {
    id: 'db-page-clustered',
    module: '03 · C 端高并发货架读优化与执行计划',
    tag: '聚簇索引 · 16KB 页',
    shortTitle: 'Day 25：百万 SKU 查货架、16KB 页与回表',
    title: '为什么货架查一款商品突然变慢？聚簇索引、16KB 页与回表',
    minutes: 20,
    kind: '真实实验',
    goal: '用「新华字典正文 vs 偏旁目录」建立直观画面，彻底理解 InnoDB 为何按 16KB 数据页和聚簇索引存放商品，并亲手用 EXPLAIN 验证建二级索引前后从全表扫到瞬间命中的差距。',
    scenario: {
      title: '【小欢甄选 Day 15】货架 SKU 涨到几十万，按商品编码 `sku_code` 查详情竟把磁盘 I/O 打满！',
      problem: '第一阶段我们建好了 `skus` 表，运营和扫码枪每天高频执行 `SELECT id, sku_code, price_cents, stock FROM skus WHERE sku_code = ?`。某天为了导数快把 `sku_code` 上的索引删了忘重建，高峰期每次查 1 个商品都要从头到尾翻完整个表，P99 飙到 1.8 秒！',
      impact: '没有二级索引时，InnoDB 只能沿着聚簇索引把所有 16KB 数据页挨个翻一遍（全表扫描 `Table scan`）；而建了二级索引后，先查目录拿到主键 `id`，再翻一次正文拿到完整商品（即“回表”）。'
    },
    commands: [
      { cmd: 'SHOW VARIABLES LIKE \'innodb_page_size\'', desc: '查看 InnoDB 默认页大小（16384 字节 = 16KB）' },
      { cmd: 'EXPLAIN FORMAT=TREE SELECT ...', desc: '看清查询走的是 Table scan（全表扫）还是 Index lookup（索引查找）' },
      { cmd: 'EXPLAIN ANALYZE SELECT ...', desc: '真正执行 SQL 并打印实际扫描行数与毫秒耗时' },
      { cmd: 'CREATE UNIQUE INDEX uk_sku_code ON skus(sku_code)', desc: '为商品编码建立二级唯一索引，存放 (sku_code, id) 映射' }
    ],
    body: `### 承接上一阶段：从“能查出来”到“百万货架也能 1ms 查出来”

第一阶段货架上只有几十款商品，不管怎么查都是 0.1ms。但随着 小欢甄选 业务增长到几十万、上千万个 SKU，**“数据在磁盘里是怎么摆的”** 立刻成了决定生死的问题。

### 1. 一个秒懂的类比：新华字典正文 = 聚簇索引，偏旁部首表 = 二级索引

想象一本 1 万页的新华字典，**每一页固定 16KB**：
- **聚簇索引（Clustered Index，主键 B+Tree）= 按页码（\`id\`）装订好的字典正文**：
  - 在 InnoDB 中，**“表本身就是按主键 \`id\` 排好序的一棵 B+Tree”**，最底层叶子页里直接装着完整的商品行数据（\`id, sku_code, price_cents, stock...\`）！
  - 如果你按主键 \`WHERE id = 1500\` 查，就像直接翻到第 1500 页，**一步直达正文，零回表**。
- **二级索引（Secondary Index，如 \`uk_sku_code\`）= 书前面的“拼音/偏旁目录”**：
  - 你只知道商品编码 \`sku_code = 'SKU-001500'\`，不知道它的主键 \`id\`；
  - 没有目录（无索引）时，你只能把整本 1 万页字典从第 1 页翻到第 1 万页（**全表扫描 \`Table scan\`**）！
  - 建了 \`uk_sku_code\` 二级索引后：先在极薄的目录树里 3 步找到 \`('SKU-001500' → id=1500)\`，再拿着 \`id=1500\` 翻回正文拿到 \`price_cents\` 和 \`stock\`——这第二次翻正文的动作，就叫 **回表（Back-to-Table）**！

### 2. 为什么 3 层 B+Tree 就能装下两千万个商品？

算一笔非常直观的账（每页 16KB）：
- **目录页（非叶子节点）**：每条指路牌只存「主键 8B + 子页地址 6B = 14B」，一页能放约 **1,000 个子页指针**；
- **正文页（叶子节点）**：假设每条商品记录约 1KB，一页能放 ~15 条；
- **3 层容量**：\`1 根页 × 1,000 中间页 × 1,000 叶页 × 15 行 ≈ 1,500 万商品\`！而且顶层和中间目录页几乎永远常驻内存 Buffer Pool，查任意一个商品最多只需 **0~1 次磁盘 I/O**！

### 3. 顺手对照：PostgreSQL 怎么存表？

| 维度 | MySQL InnoDB（聚簇索引） | PostgreSQL（堆表 Heap + 独立索引） |
| --- | --- | --- |
| 表数据存放 | 按主键排好序直接存在主键 B+Tree 叶子中 | 数据无序追加写在 Heap 堆页中，主键索引和普通索引地位平等 |
| 二级索引叶子存什么 | **二级索引列 + 主键值 \`id\`**（回表再查主键树） | **索引列 + 物理行号 \`ctid\`**（一步直达堆页） |
| 如果没建 \`PRIMARY KEY\` | InnoDB 自动造隐藏 6B 全局自增 \`DB_ROW_ID\`（高并发争抢全局锁！） | 允许无主键堆表，但逻辑复制和运维更新同样强烈建议建主键 |

> **下一步预告**：单列查 \`sku_code\` 搞定了！但 C 端货架真正高频的是「类目 + 上架状态 + 价格区间」多条件组合筛选——第 6 节我们马上揭开**联合索引**的排序奥秘！`,
    pitfalls: [
      {
        wrong: '建表时不写 `PRIMARY KEY`，或者把很长的业务字符串（如 64 字节订单号）直接当聚簇主键。',
        right: '二级索引的每一条叶子记录都会冗余拷贝一份主键值！主键越大，所有二级索引体积成倍膨胀，单页扇出下降，树高增加。'
      },
      {
        wrong: '只看开发环境几百行数据查询耗时 1ms，不跑 `EXPLAIN` 确认访问路径。',
        right: '上千行就能通过 `EXPLAIN` 看出 `type=ALL`（全表扫）与 `type=ref`/`const` 的本质差距；上线前必须用 `EXPLAIN` 检查所有核心 SQL。'
      }
    ],
    comparison: [
      { name: '主键点查（const）', strength: '直达聚簇索引叶节点，零回表，路径最短', cost: '要求业务查询条件天然具备主键 ID' },
      { name: '二级索引回表（ref）', strength: '按业务键（手机号/订单号）快速定位少量行，避开全表扫', cost: '先查二级索引拿主键，再查聚簇索引取完整行（2 次 B+Tree）' },
      { name: '全表扫描（ALL）', strength: '当过滤比例超过 ~25%-30% 时，顺序扫全表反而少于大量随机回表', cost: '小结果集查询下会冲刷 Buffer Pool 并把 CPU/I/O 打满' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · Clustered and Secondary Indexes', note: '官方详解聚簇索引组织方式、回表机制与隐式 DB_ROW_ID', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-index-types.html' },
      { title: 'MySQL 8.4 Manual · InnoDB Physical Structure & Pages', note: 'InnoDB 16KB 页结构与表空间物理布局', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-physical-structure.html' }
    ],
    imports: ['strings'],
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE skus (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
\t\t\tspu_id BIGINT UNSIGNED NOT NULL,
\t\t\tsku_code VARCHAR(24) NOT NULL,
\t\t\tprice_cents BIGINT UNSIGNED NOT NULL,
\t\t\tstock INT UNSIGNED NOT NULL,
\t\t\tspec_desc VARCHAR(255) NOT NULL,
\t\t\tPRIMARY KEY (id),
\t\t\tUNIQUE KEY uk_sku_code (sku_code)
\t\t) ENGINE=InnoDB
\t\`)
\tif err != nil {
\t\treturn err
\t}

\ttx, err := db.BeginTx(ctx, nil)
\tif err != nil {
\t\treturn err
\t}
\tstmt, err := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, sku_code, price_cents, stock, spec_desc) VALUES (?, ?, ?, ?, ?)")
\tif err != nil {
\t\t_ = tx.Rollback()
\t\treturn err
\t}
\tfor i := 1; i <= 2000; i++ {
\t\tif _, err := stmt.ExecContext(ctx, i%200+1, fmt.Sprintf("SKU-%06d", i), 9900+i*10, 50, strings.Repeat("小欢甄选旗舰版规格参数", 6)); err != nil {
\t\t\t_ = stmt.Close()
\t\t\t_ = tx.Rollback()
\t\t\treturn err
\t\t}
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil {
\t\treturn err
\t}
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE skus")

\tvar plan string
\tif err := db.QueryRowContext(ctx, "EXPLAIN ANALYZE SELECT id, sku_code, price_cents, stock FROM skus WHERE sku_code = 'SKU-001500'").Scan(&plan); err != nil {
\t\treturn err
\t}
\tfmt.Println("小欢甄选 SKU 二级索引查找 EXPLAIN ANALYZE:")
\tfmt.Println(plan)
\treturn nil`,
    challenge: `\t// 故障复现：小欢甄选 的 skus 表缺少 sku_code 索引，导致扫码/详情页按商品编码查询退化为全表扫描（Table scan）。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE skus (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
\t\t\tspu_id BIGINT UNSIGNED NOT NULL,
\t\t\tsku_code VARCHAR(24) NOT NULL,
\t\t\tprice_cents BIGINT UNSIGNED NOT NULL,
\t\t\tstock INT UNSIGNED NOT NULL,
\t\t\tspec_desc VARCHAR(255) NOT NULL,
\t\t\tPRIMARY KEY (id)
\t\t) ENGINE=InnoDB
\t\`)
\tif err != nil {
\t\treturn err
\t}

\ttx, err := db.BeginTx(ctx, nil)
\tif err != nil {
\t\treturn err
\t}
\tstmt, err := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, sku_code, price_cents, stock, spec_desc) VALUES (?, ?, ?, ?, ?)")
\tif err != nil {
\t\t_ = tx.Rollback()
\t\treturn err
\t}
\tfor i := 1; i <= 2000; i++ {
\t\tif _, err := stmt.ExecContext(ctx, i%200+1, fmt.Sprintf("SKU-%06d", i), 9900+i*10, 50, strings.Repeat("小欢甄选旗舰版规格参数", 6)); err != nil {
\t\t\t_ = stmt.Close()
\t\t\t_ = tx.Rollback()
\t\t\treturn err
\t\t}
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil {
\t\treturn err
\t}
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE skus")

\tvar plan string
\tif err := db.QueryRowContext(ctx, "EXPLAIN ANALYZE SELECT id, sku_code, price_cents, stock FROM skus WHERE sku_code = 'SKU-001500'").Scan(&plan); err != nil {
\t\treturn err
\t}
\tfmt.Println("当前执行计划（注意全表扫描 2000 行）:")
\tfmt.Println(plan)
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE skus (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
\t\t\tspu_id BIGINT UNSIGNED NOT NULL,
\t\t\tsku_code VARCHAR(24) NOT NULL,
\t\t\tprice_cents BIGINT UNSIGNED NOT NULL,
\t\t\tstock INT UNSIGNED NOT NULL,
\t\t\tspec_desc VARCHAR(255) NOT NULL,
\t\t\tPRIMARY KEY (id),
\t\t\tUNIQUE KEY uk_sku_code (sku_code)
\t\t) ENGINE=InnoDB
\t\`)
\tif err != nil {
\t\treturn err
\t}

\ttx, err := db.BeginTx(ctx, nil)
\tif err != nil {
\t\treturn err
\t}
\tstmt, err := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, sku_code, price_cents, stock, spec_desc) VALUES (?, ?, ?, ?, ?)")
\tif err != nil {
\t\t_ = tx.Rollback()
\t\treturn err
\t}
\tfor i := 1; i <= 2000; i++ {
\t\tif _, err := stmt.ExecContext(ctx, i%200+1, fmt.Sprintf("SKU-%06d", i), 9900+i*10, 50, strings.Repeat("小欢甄选旗舰版规格参数", 6)); err != nil {
\t\t\t_ = stmt.Close()
\t\t\t_ = tx.Rollback()
\t\t\treturn err
\t\t}
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil {
\t\treturn err
\t}
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE skus")

\tvar plan string
\tif err := db.QueryRowContext(ctx, "EXPLAIN ANALYZE SELECT id, sku_code, price_cents, stock FROM skus WHERE sku_code = 'SKU-001500'").Scan(&plan); err != nil {
\t\treturn err
\t}
\tfmt.Println("修复后执行计划:")
\tfmt.Println(plan)
\treturn nil`,
    verify: `var cnt int
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM skus").Scan(&cnt)
expect("写入 2000 条 小欢甄选 SKU 数据", cnt == 2000, fmt.Sprintf("rows=%d", cnt))

var tree string
err := db.QueryRowContext(ctx, "EXPLAIN FORMAT=TREE SELECT id, sku_code, price_cents, stock FROM skus WHERE sku_code = 'SKU-001500'").Scan(&tree)
expect("EXPLAIN FORMAT=TREE 查询可执行", err == nil, fmt.Sprintf("err=%v", err))
isIndexed := !strings.Contains(tree, "Table scan") && (strings.Contains(tree, "Index lookup") || strings.Contains(tree, "Rows fetched before execution") || strings.Contains(tree, "Covering index"))
expect("按 sku_code 查询命中二级索引（无 Table scan 全表扫）", isIndexed, strings.TrimSpace(tree))`,
    task: '为 小欢甄选 `skus` 表的 `sku_code` 列添加唯一二级索引（并保持 `id` 为自增聚簇主键），使按 `sku_code` 查询的执行计划从全表扫描 2000 行优化为二级索引精准定位 1 行。',
    hints: [
      '在 `CREATE TABLE skus (...)` 中加入 `UNIQUE KEY uk_sku_code (sku_code)`，或建表后执行 `CREATE UNIQUE INDEX uk_sku_code ON skus(sku_code)`。',
      '唯一索引等值查找在 `EXPLAIN FORMAT=TREE` 中会显示 `Rows fetched before execution`（const 优化），彻底消除 `Table scan`。'
    ],
    question: '在 InnoDB 中，一张有 3 个二级索引的表把主键从 8 字节 `BIGINT` 改成 36 字节 `CHAR(36)` UUID，会产生什么直接物理后果？',
    options: [
      '只有主键索引变大，3 个二级索引不受影响',
      '主键和 3 个二级索引全部显著膨胀，因为每个二级索引叶节点都必须存储完整主键值用于回表',
      '二级索引会改用行号指针替代主键值，查询反而变快',
      'InnoDB 会自动把 `CHAR(36)` 压缩成 8 字节整数存储'
    ],
    answer: 1,
    explanation: 'InnoDB 二级索引的叶子节点不存磁盘物理地址，而是存「二级索引列 + 主键值」。主键从 8B 膨胀到 36B，会导致所有二级索引的每一条记录都多占 28B，同时降低单页扇出、拉高 B+Tree 层级并挤占 Buffer Pool。',
    source: 'MySQL 8.4 Reference Manual - Clustered and Secondary Indexes'
  },
  {
    id: 'db-draft-publish',
    module: '02 · 商品状态机与 InnoDB 物理存储',
    tag: '草稿发布隔离 · 状态机',
    shortTitle: 'Day 12：B 端草稿审核与 C 端发布态隔离',
    title: 'B 端改货架绝不伤 C 端：商品草稿/审核/发布状态机与原子切换',
    minutes: 22,
    kind: '真实实验',
    goal: '攻克成熟 C 端货架最关键的读写边界设计：将 B 端编辑草稿表（`spu_drafts`）与 C 端线上发布表（`spus`）物理分离，通过状态机 CAS + 单事务原子发布实现“审核中不泄露半成品、审批通过瞬间全量生效、历史版本可追溯回滚”！',
    scenario: {
      title: '【小欢甄选 Day 12】运营刚在后台把爆款耳机的标题改成“测试标题待换图”，C 端首页 10 万用户瞬间全看见了！',
      problem: '第一版没有区分「编辑草稿」和「线上发布态」，运营在后台点一次保存就直接 `UPDATE spus SET title = ...`。结果图片还没传完、法务审核还没通过，C 端用户已经刷到了残缺文案甚至写错少打一个 0 的价格！',
      impact: '任何成熟电商的货架域都严禁 B 端直接改线上表！必须用 **「草稿表 `spu_drafts`（draft → pending_audit → approved → published）+ 线上表 `spus`（带单调递增 `published_version`）」** 实现发布隔离与并发防覆盖！'
    },
    commands: [
      { cmd: "UPDATE spu_drafts SET audit_status='published' WHERE id=? AND audit_status='approved'", desc: '状态机原子 CAS 跃迁：只有已审核通过的草稿才允许发布，防重复发布或越权发布' },
      { cmd: 'UPDATE spus SET title=?, published_version=published_version+1 WHERE id=? AND published_version=?', desc: '带基线版本号更新线上表，防两个运营同时发布互相覆盖' },
      { cmd: 'BEGIN; UPDATE spu_drafts ...; UPDATE spus ...; COMMIT;', desc: '草稿归档与线上发布必须在同一 ACID 事务内原子切换' }
    ],
    body: `### 1. 模块关键设计：从商品领域建模（DDD）看，为什么草稿表和线上发布表必须分离？

在电商商品域里，**“编辑审核中的商品草稿”和“线上正在售卖的商品”本质上是两个不同的领域聚合（Aggregate）**，它们的变更频率、权限校验和读取路径完全不同：
- 如果在同一张 \`spus\` 表里只靠一个 \`status\` 字段（\`draft / online / offline\`）管理生命周期，商品**一旦上线之后，运营就再也没法“边卖边改”**——只要一改就立刻污染正在卖的 C 端详情页，而且 B 端频繁保存草稿产生的行锁与脏页还会干扰 C 端热读！

成熟 C 端货架采用 **双表版本隔离设计**：
- **\`spus\`（C 端线上生效表）**：永远只存**已过审、正在对外售卖**的稳定版本，带 \`published_version\`（v1 → v2 → v3）；C 端查询完全不需要关心审核状态！
- **\`spu_drafts\`（B 端编辑与审核工作台表）**：每次运营要修改线上商品，都先新建或编辑一条草稿记录（\`base_version\` 记录基于哪版线上数据改的），走完状态机 \`draft → pending_audit → approved\`；
- **原子发布（Publish）**：审批通过点击「发布上线」时，在一个事务内同时完成：
  1. 校验并推进草稿状态 \`WHERE id = ? AND audit_status = 'approved'\`（未过审的 \`draft\` / \`rejected\` 直接拒绝！）；
  2. 用乐观基线 \`WHERE id = ? AND published_version = base_version\` 把新标题、副标题覆盖到 \`spus\` 并将 \`published_version + 1\`；
  3. 同步写一条版本审计/Outbox 事件（后续阶段用来刷新 C 端宽表和缓存！）。

### 2. 底层技术与原理：为什么状态机校验必须下推到 SQL \`WHERE\`？

- **防止 TOCTOU（检查与执行分离）竞态**：如果在 Go 里先 \`SELECT audit_status\` 看到 \`approved\`，下一毫秒另一个审核员驳回了它或另一个并发请求发布了它，没有 \`WHERE audit_status = 'approved'\` 护航就会出现「已驳回草稿居然发布上线」的 P0 事故！
- **\`RowsAffected() == 1\` 是状态机跃迁的唯一真相**：InnoDB 在执行带条件的 \`UPDATE\` 时会给命中行加排他锁（X Lock），天然保证同一条草稿在任意并发下只能成功跃迁一次！

> **自有服务器生产建议**：在自己的服务器上部署货架后端时，建议把 \`spu_drafts\`（B 端低频、含大量历史草稿与审核备注）和 \`spus\`（C 端超高频热读）严格分表，甚至在读写分离架构下把 B 端审核流路由到主库，C 端商品读走从库/读宽表，避免 B 端运维导出草稿干扰 C 端热数据页！`,
    pitfalls: [
      {
        wrong: '为了省一张表，运营每次修改商品直接 `UPDATE spus`，靠人工半夜操作来“尽量少影响用户”。',
        right: '只要业务有审核、定时改版或多人协作需求，必须分离 `spu_drafts` 与 `spus`，否则一次手滑误保存就会造成全站 P0 展示事故。'
      },
      {
        wrong: '发布接口不校验 `audit_status = \'approved\'` 和 `base_version`，直接拿草稿覆盖线上表。',
        right: '跳过审核校验会泄露未过审文案；不校验 `base_version` 会导致运营 A 基于 v1 改的草稿把运营 B 刚发布的 v2 悄悄覆盖回滚！'
      }
    ],
    comparison: [
      { name: '单表 status 切换', strength: '表少，适合极简个人博客/Demo', cost: '已上架商品无法“在售同时编辑新版本审核”，极易泄露半成品' },
      { name: '草稿表 + 线上发布表 + 版本号 CAS', strength: 'C 端永远读干净发布态，支持多人审核流、并发防覆盖与版本回滚', cost: '发布时需要单事务同步更新两张表并触发读模型/缓存失效' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · InnoDB Transaction Model', note: '单事务原子更新多表与排他行锁状态机跃迁原理', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-transaction-model.html' }
    ],
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE spus (
\t\t\tid BIGINT UNSIGNED PRIMARY KEY,
\t\t\ttitle VARCHAR(120) NOT NULL,
\t\t\tpublished_version INT UNSIGNED NOT NULL DEFAULT 1
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE spu_drafts (
\t\t\tid BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
\t\t\tspu_id BIGINT UNSIGNED NOT NULL,
\t\t\tbase_version INT UNSIGNED NOT NULL,
\t\t\tdraft_title VARCHAR(120) NOT NULL,
\t\t\taudit_status ENUM('draft','pending_audit','approved','rejected','published') NOT NULL DEFAULT 'draft',
\t\t\tKEY idx_spu_status (spu_id, audit_status)
\t\t) ENGINE=InnoDB;
\t\tINSERT INTO spus VALUES (101, '小欢甄选降噪耳机 v1（线上稳定版）', 1);
\t\tINSERT INTO spu_drafts(id, spu_id, base_version, draft_title, audit_status) VALUES
\t\t\t(1, 101, 1, '未过审半成品草稿-勿展示', 'pending_audit'),
\t\t\t(2, 101, 1, '小欢甄选降噪耳机 v2（双11法务已审版）', 'approved');
\t\`)
\tif err != nil { return err }

\tpublishDraft := func(draftID int64) (bool, error) {
\t\ttx, err := db.BeginTx(ctx, nil)
\t\tif err != nil { return false, err }
\t\tdefer tx.Rollback()

\t\tvar spuID int64
\t\tvar baseVer int
\t\tvar newTitle string
\t\terr = tx.QueryRowContext(ctx,
\t\t\t"SELECT spu_id, base_version, draft_title FROM spu_drafts WHERE id = ? AND audit_status = 'approved' FOR UPDATE",
\t\t\tdraftID,
\t\t).Scan(&spuID, &baseVer, &newTitle)
\t\tif err == sql.ErrNoRows { return false, nil } // 未过审或已发布，安全拒绝！
\t\tif err != nil { return false, err }

\t\tres, err := tx.ExecContext(ctx,
\t\t\t"UPDATE spus SET title = ?, published_version = published_version + 1 WHERE id = ? AND published_version = ?",
\t\t\tnewTitle, spuID, baseVer,
\t\t)
\t\tif err != nil { return false, err }
\t\tif aff, _ := res.RowsAffected(); aff != 1 { return false, nil } // 版本基线过期，防覆盖！

\t\tif _, err := tx.ExecContext(ctx, "UPDATE spu_drafts SET audit_status = 'published' WHERE id = ?", draftID); err != nil { return false, err }
\t\tif err := tx.Commit(); err != nil { return false, err }
\t\treturn true, nil
\t}

\tok1, err := publishDraft(1) // pending_audit 必须被拒绝
\tif err != nil { return err }
\tok2, err := publishDraft(2) // approved 允许原子发布
\tif err != nil { return err }
\tok2Again, err := publishDraft(2) // 重复发布必须幂等拒绝
\tif err != nil { return err }

\tfmt.Printf("未审草稿发布=%v(应为false) | 已审草稿发布=%v(应为true) | 重复发布=%v(应为false)\\n", ok1, ok2, ok2Again)
\treturn nil`,
    challenge: `\t// 故障复现：publishDraft 既没有校验草稿是否为 approved 状态，也没有校验 spus.published_version == base_version，
\t// 结果把未过审的 1 号草稿（pending_audit）直接刷上了 C 端线上表，且把 2 号已审草稿覆盖掉了！
\t// 请用事务 + audit_status='approved' FOR UPDATE + published_version CAS 修复。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE spus (
\t\t\tid BIGINT UNSIGNED PRIMARY KEY,
\t\t\ttitle VARCHAR(120) NOT NULL,
\t\t\tpublished_version INT UNSIGNED NOT NULL DEFAULT 1
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE spu_drafts (
\t\t\tid BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
\t\t\tspu_id BIGINT UNSIGNED NOT NULL,
\t\t\tbase_version INT UNSIGNED NOT NULL,
\t\t\tdraft_title VARCHAR(120) NOT NULL,
\t\t\taudit_status ENUM('draft','pending_audit','approved','rejected','published') NOT NULL DEFAULT 'draft',
\t\t\tKEY idx_spu_status (spu_id, audit_status)
\t\t) ENGINE=InnoDB;
\t\tINSERT INTO spus VALUES (101, '小欢甄选降噪耳机 v1（线上稳定版）', 1);
\t\tINSERT INTO spu_drafts(id, spu_id, base_version, draft_title, audit_status) VALUES
\t\t\t(1, 101, 1, '未过审半成品草稿-勿展示', 'pending_audit'),
\t\t\t(2, 101, 1, '小欢甄选降噪耳机 v2（双11法务已审版）', 'approved');
\t\`)
\tif err != nil { return err }

\tpublishDraft := func(draftID int64) (bool, error) {
\t\tvar spuID int64
\t\tvar newTitle string
\t\t// Bug: 未过滤 audit_status='approved'，未加事务与 published_version 乐观基线校验！
\t\tif err := db.QueryRowContext(ctx, "SELECT spu_id, draft_title FROM spu_drafts WHERE id = ?", draftID).Scan(&spuID, &newTitle); err != nil {
\t\t\treturn false, err
\t\t}
\t\t_, err := db.ExecContext(ctx, "UPDATE spus SET title = ?, published_version = published_version + 1 WHERE id = ?", newTitle, spuID)
\t\treturn err == nil, err
\t}

\tok1, _ := publishDraft(1)
\tok2, _ := publishDraft(2)
\tok2Again, _ := publishDraft(2)
\tfmt.Printf("当前发布结果 -> 草稿1=%v 草稿2=%v 草稿2重复=%v\\n", ok1, ok2, ok2Again)
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE spus (
\t\t\tid BIGINT UNSIGNED PRIMARY KEY,
\t\t\ttitle VARCHAR(120) NOT NULL,
\t\t\tpublished_version INT UNSIGNED NOT NULL DEFAULT 1
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE spu_drafts (
\t\t\tid BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
\t\t\tspu_id BIGINT UNSIGNED NOT NULL,
\t\t\tbase_version INT UNSIGNED NOT NULL,
\t\t\tdraft_title VARCHAR(120) NOT NULL,
\t\t\taudit_status ENUM('draft','pending_audit','approved','rejected','published') NOT NULL DEFAULT 'draft',
\t\t\tKEY idx_spu_status (spu_id, audit_status)
\t\t) ENGINE=InnoDB;
\t\tINSERT INTO spus VALUES (101, '小欢甄选降噪耳机 v1（线上稳定版）', 1);
\t\tINSERT INTO spu_drafts(id, spu_id, base_version, draft_title, audit_status) VALUES
\t\t\t(1, 101, 1, '未过审半成品草稿-勿展示', 'pending_audit'),
\t\t\t(2, 101, 1, '小欢甄选降噪耳机 v2（双11法务已审版）', 'approved');
\t\`)
\tif err != nil { return err }

\tpublishDraft := func(draftID int64) (bool, error) {
\t\ttx, err := db.BeginTx(ctx, nil)
\t\tif err != nil { return false, err }
\t\tdefer tx.Rollback()

\t\tvar spuID int64
\t\tvar baseVer int
\t\tvar newTitle string
\t\terr = tx.QueryRowContext(ctx,
\t\t\t"SELECT spu_id, base_version, draft_title FROM spu_drafts WHERE id = ? AND audit_status = 'approved' FOR UPDATE",
\t\t\tdraftID,
\t\t).Scan(&spuID, &baseVer, &newTitle)
\t\tif err == sql.ErrNoRows { return false, nil }
\t\tif err != nil { return false, err }

\t\tres, err := tx.ExecContext(ctx,
\t\t\t"UPDATE spus SET title = ?, published_version = published_version + 1 WHERE id = ? AND published_version = ?",
\t\t\tnewTitle, spuID, baseVer,
\t\t)
\t\tif err != nil { return false, err }
\t\tif aff, _ := res.RowsAffected(); aff != 1 { return false, nil }

\t\tif _, err := tx.ExecContext(ctx, "UPDATE spu_drafts SET audit_status = 'published' WHERE id = ?", draftID); err != nil { return false, err }
\t\tif err := tx.Commit(); err != nil { return false, err }
\t\treturn true, nil
\t}

\tok1, err := publishDraft(1)
\tif err != nil { return err }
\tok2, err := publishDraft(2)
\tif err != nil { return err }
\tok2Again, err := publishDraft(2)
\tif err != nil { return err }
\tfmt.Printf("修复后发布结果 -> 未审草稿1=%v | 已审草稿2=%v | 草稿2重复=%v\\n", ok1, ok2, ok2Again)
\treturn nil`,
    verify: `var title, st1, st2 string
var ver int
_ = db.QueryRowContext(ctx, "SELECT title, published_version FROM spus WHERE id = 101").Scan(&title, &ver)
_ = db.QueryRowContext(ctx, "SELECT audit_status FROM spu_drafts WHERE id = 1").Scan(&st1)
_ = db.QueryRowContext(ctx, "SELECT audit_status FROM spu_drafts WHERE id = 2").Scan(&st2)
expect("C 端线上表准确切换为已审 v2 标题，且版本号严格递增 1 次（v1 -> v2）", title == "小欢甄选降噪耳机 v2（双11法务已审版）" && ver == 2, fmt.Sprintf("title=%q ver=%d", title, ver))
expect("未过审草稿 1 保持 pending_audit 未泄露上线，草稿 2 归档为 published", st1 == "pending_audit" && st2 == "published", fmt.Sprintf("st1=%s st2=%s", st1, st2))`,
    task: '用事务改造 `publishDraft`：① `SELECT ... WHERE id = ? AND audit_status = \'approved\' FOR UPDATE` 拦截未过审草稿；② 用 `WHERE id = ? AND published_version = ?` 防版本覆盖；③ 同步将草稿状态推进为 `published`，确保版本号严格从 1 升至 2 且未审草稿不泄露。',
    hints: [
      '把 `SELECT`、`UPDATE spus` 和 `UPDATE spu_drafts SET audit_status = \'published\'` 放进同一个 `db.BeginTx` 事务中。',
      '当 `QueryRowContext` 返回 `sql.ErrNoRows` 时直接返回 `false, nil`，代表该草稿未过审或已被发布。'
    ],
    question: '为什么电商 B 端商品发布时，除了校验 `audit_status = \'approved\'`，还要给 `UPDATE spus` 加上 `WHERE published_version = base_version`？',
    options: [
      'MySQL 要求所有 UPDATE 必须带版本号列',
      '防止两个运营基于同一个旧版本 v1 各自提交草稿后，后发布的草稿静默覆盖掉先发布的新版本 v2（丢失更新）',
      '可以让 InnoDB 跳过 Redo Log 写入',
      '用来替代主键索引'
    ],
    answer: 1,
    explanation: '这就是典型的跨 HTTP 请求长周期乐观锁（CAS）：当运营 A 已把线上商品从 v1 发布到 v2 时，基于 v1 修改的草稿 B 发布时会因 `RowsAffected == 0` 被安全拦下，提醒运营先合并差异再发布！',
    source: 'MySQL 8.4 Reference Manual - InnoDB Locking & Transactions'
  },
  {
    id: 'db-uuid-page-split',
    module: '02 · 商品状态机与 InnoDB 物理存储',
    tag: '页分裂 · 写放大',
    shortTitle: 'Day 14：随机 UUID 主键与页分裂写放大',
    title: '货架主键踩坑：随机 UUIDv4 如何引爆 B+Tree 页分裂与膨胀？',
    minutes: 22,
    kind: '真实实验',
    goal: '承接上一阶段的 16KB 数据页知识，量化对比随机 UUIDv4 主键与自增 BIGINT 主键在 小欢甄选 货架表上的物理空间占用差距，彻底明白为什么二级索引也会跟着膨胀。',
    scenario: {
      title: '【小欢甄选 Day 30】商品中台把主键改成随机 UUIDv4 后，磁盘暴涨、写入抖动飙升！',
      problem: '为了不对外暴露商品自增 ID，团队直接把随机 UUIDv4（`CHAR(36)`）设成了货架订单/SKU 表的 `PRIMARY KEY`。才存了几千上万条数据，就发现聚簇数据页和所有二级索引体积全面膨胀，高峰期新商品批量入库 IOPS 居高不下。',
      impact: '回头想想“新华字典”类比：自增主键永远是在字典**最后一页往后追加写新页**；而随机 UUID 相当于每来一个新词，都让你硬塞进字典**早就写满的中间某一页**——只能把那一页撕开拆成两张半空的页（页分裂），同时书前所有偏旁目录也得跟着多抄 36 个字符！'
    },
    commands: [
      { cmd: 'SELECT TABLE_NAME, DATA_LENGTH, INDEX_LENGTH FROM information_schema.TABLES', desc: '量化对比表聚簇索引与二级索引的真实字节占用' },
      { cmd: 'OPTIMIZE TABLE t', desc: '重建表整理 B+Tree 页碎片（线上大表需谨慎）' },
      { cmd: 'UUID_TO_BIN(UUID(), 1)', desc: 'MySQL 8 内置将时间序 UUIDv1 重排为有序 16 字节 BINARY(16)' }
    ],
    body: `### 承接上一阶段：查得快之后，为什么写入越跑越胖？

第二阶段我们彻底驯服了各种查询索引。现在 小欢甄选 迈入 **Day 30**，每天新增几十万条订单和商品记录，运维突然告警：**磁盘空间莫名其妙翻倍，新商品批量入库毛刺严重！** 这一阶段我们扒开表皮，直击 InnoDB 物理存储页的两大“隐形膨胀元凶”：**随机主键页分裂** 和 **中等大字段行溢出**。

### 1. 顺序追加 vs 随机插入：把“新华字典”类比推演到底

InnoDB 聚簇索引的所有数据行必须按主键严格有序排列：
- **单调递增主键（\`BIGINT AUTO_INCREMENT\` / Snowflake / UUIDv7）**：新行永远追加在字典**最后一页的末尾**。页面写满到约 15/16（InnoDB 预留 1/16 给后续更新）时，只需翻开新的一页继续往后写，**几乎不搬动已有数据**，页填充率高达 **90%+**。
- **完全随机主键（UUIDv4 \`CHAR(36)\`）**：新行可能要插进早已被写满的任意历史叶页中间：
  1. 如果目标页不在内存，先触发一次随机磁盘读把旧页载入 Buffer Pool；
  2. 目标页已满，只能**把这页撕开拆成两张半空的页**（**Page Split 页分裂**），并同步更新父目录页；
  3. 分裂后的两个页各自只剩 ~50% 填充率，产生大量物理碎片；
  4. **Redo Log 写放大**：页分裂移动半页数据意味着更多脏页刷盘和更多的 Redo 记录。

### 2. 二级索引的二次放大效应

假设 小欢甄选 订单表上建了 3 个二级索引（\`idx_user\`、\`idx_status\`、\`idx_amount\`）：
- 主键是 \`BIGINT\`（8B）：二级索引每行额外开销 = 8B；
- 主键是 \`CHAR(36) utf8mb4\`（utf8mb4 定长在内存中可按 36×4=144B 预留）：所有二级索引的每一条记录都要多抄一份超长主键，体积直接暴涨！

### 3. 既不想暴露自增 ID，又要高性能，小欢甄选 怎么选？

| 方案 | 聚簇写入顺序 | 空间占用 | 小欢甄选 工程建议 |
| --- | --- | --- | --- |
| 自增 \`BIGINT\` 主键 + \`UNIQUE(order_no)\` | 严格顺序追加 | 主键 8B，最省内存 | **单体/常规业务首选**：对外 URL/接口暴露 \`order_no\`（ASCII），内部联表和主键用 \`id\` |
| 趋势递增 64-bit ID（Snowflake / Sonyflake） | 近似顺序 | 8B \`BIGINT\` | 分库分表/多节点发号器首选，需注意时钟回拨 |
| UUIDv7（RFC 9562）存 \`BINARY(16)\` | 按毫秒时间戳递增 | 16B | 必须使用原生 UUID 作为主键时的现代标准，切忌用随机 UUIDv4 存 \`CHAR(36)\` |

> **自有服务器底层原理（Linux Page Cache vs InnoDB \`O_DIRECT\`）**：
> 在自有 Linux 服务器跑 MySQL 时，强烈建议在 \`my.cnf\` 设置 \`innodb_flush_method = O_DIRECT\`！默认模式下，InnoDB 刷页会先写进 Linux 内核的 Page Cache，相当于同一份 16KB 数据页在 InnoDB Buffer Pool 和 OS 内存里各存了一份（**双重缓存 Double Buffering**），不仅浪费宝贵内存，在随机 UUID 引发大量脏页刷盘时还会造成 OS 刷脏抖动。开启 \`O_DIRECT\` 后数据页直通 SSD，把省下来的内存全配给 \`innodb_buffer_pool_size\`（独立 DB 机通常占物理内存 60%~75%）！
>
> **下一步预告**：主键选对了，为什么货架商品表依然把服务器 16GB Buffer Pool 瞬间吃光？下一节（Day 16）我们亲手拆掉 5KB 商品富文本详情，彻底看懂 **InnoDB 行溢出与 Buffer Pool 冷热分代 LRU**！`,
    pitfalls: [
      {
        wrong: '为了不暴露自增 ID 规律，直接把 `VARCHAR(36)` 随机 UUIDv4 设成 InnoDB `PRIMARY KEY`。',
        right: '内部主键继续用 `BIGINT AUTO_INCREMENT`，对外接口暴露独立的 `public_id`（`CHAR(36)` 或 `BINARY(16)` 加唯一索引），兼顾安全与 B+Tree 性能。'
      },
      {
        wrong: '用 `CHAR(36)` 在 `utf8mb4` 字符集下存 ASCII UUID，以为只占 36 字节。',
        right: '`utf8mb4` 下 `CHAR(36)` 在 InnoDB 固定宽度计算和内存中按 36×4=144 字节预留！ASCII 固定码请显式指定 `CHARACTER SET ascii` 或直接存 `BINARY(16)`。'
      }
    ],
    comparison: [
      { name: 'BIGINT AUTO_INCREMENT', strength: '8 字节极简、严格顺序追加、零页分裂、二级索引最小', cost: '跨分片合并需配合步长或外部发号器，不宜直接暴露给外部 URL' },
      { name: 'UUIDv4 CHAR(36)', strength: '客户端离线可生成、无中心协调', cost: '随机写入引发高频页分裂、碎片严重、所有二级索引体积膨胀' },
      { name: 'UUIDv7 BINARY(16)', strength: '全局唯一且按时间单调递增，16 字节较紧凑', cost: '比 BIGINT 多占 8 字节，排查需 HEX()/BIN_TO_UUID() 转换' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · InnoDB Clustered Index & Primary Key Design', note: '官方建议主键尽量短小且按顺序插入以减少页分裂', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-index-types.html' },
      { title: 'MySQL 8.4 Manual · UUID_TO_BIN() Function', note: '官方时间序重排 UUID 压缩为 BINARY(16) 的内置方法', url: 'https://dev.mysql.com/doc/refman/8.4/en/miscellaneous-functions.html#function_uuid-to-bin' }
    ],
    imports: ['math/rand'],
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE orders_bad (
\t\t\tid CHAR(36) NOT NULL,
\t\t\tuser_id BIGINT NOT NULL,
\t\t\tstatus TINYINT NOT NULL,
\t\t\tamount INT NOT NULL,
\t\t\tPRIMARY KEY (id),
\t\t\tKEY idx_user (user_id),
\t\t\tKEY idx_status (status),
\t\t\tKEY idx_amount (amount)
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE orders_good (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
\t\t\torder_no CHAR(36) CHARACTER SET ascii NOT NULL,
\t\t\tuser_id BIGINT NOT NULL,
\t\t\tstatus TINYINT NOT NULL,
\t\t\tamount INT NOT NULL,
\t\t\tPRIMARY KEY (id),
\t\t\tUNIQUE KEY uk_order_no (order_no),
\t\t\tKEY idx_user (user_id),
\t\t\tKEY idx_status (status),
\t\t\tKEY idx_amount (amount)
\t\t) ENGINE=InnoDB;
\t\`)
\tif err != nil {
\t\treturn err
\t}

\trng := rand.New(rand.NewSource(42))
\ttx, err := db.BeginTx(ctx, nil)
\tif err != nil {
\t\treturn err
\t}
\ts1, _ := tx.PrepareContext(ctx, "INSERT INTO orders_bad(id, user_id, status, amount) VALUES (?, ?, ?, ?)")
\ts2, _ := tx.PrepareContext(ctx, "INSERT INTO orders_good(order_no, user_id, status, amount) VALUES (?, ?, ?, ?)")
\tfor i := 0; i < 4000; i++ {
\t\tu := fmt.Sprintf("%08x-%04x-4%03x-a%03x-%012x", rng.Uint32(), rng.Uint32()&0xffff, rng.Uint32()&0xfff, rng.Uint32()&0xfff, rng.Uint64()&0xffffffffffff)
\t\tuid := int64(i%500 + 1)
\t\tst := i % 4
\t\tif _, err := s1.ExecContext(ctx, u, uid, st, 100+i%500); err != nil { return err }
\t\tif _, err := s2.ExecContext(ctx, u, uid, st, 100+i%500); err != nil { return err }
\t}
\t_ = s1.Close()
\t_ = s2.Close()
\tif err := tx.Commit(); err != nil {
\t\treturn err
\t}
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE orders_bad, orders_good")

\tfor _, tbl := range []string{"orders_bad", "orders_good"} {
\t\tvar dataLen, idxLen int64
\t\t_ = db.QueryRowContext(ctx, "SELECT DATA_LENGTH, INDEX_LENGTH FROM information_schema.TABLES WHERE TABLE_SCHEMA='lab' AND TABLE_NAME=?", tbl).Scan(&dataLen, &idxLen)
\t\tfmt.Printf("%-12s -> 聚簇数据页: %6d KB | 二级索引页: %6d KB | 总计: %6d KB\\n", tbl, dataLen/1024, idxLen/1024, (dataLen+idxLen)/1024)
\t}
\treturn nil`,
    challenge: `\t// 故障复现：orders_bad 直接使用随机 UUIDv4 (utf8mb4 CHAR(36)) 做聚簇主键，导致聚簇页分裂严重、二级索引膨胀。
\t// 请重构 orders_good（表名保持 orders_good）：使用 BIGINT AUTO_INCREMENT 主键 + ascii 编码的 order_no 唯一键，
\t// 并保留 idx_user(user_id)、idx_status(status)、idx_amount(amount) 二级索引，导入相同 4000 条订单。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE orders_bad (
\t\t\tid CHAR(36) NOT NULL,
\t\t\tuser_id BIGINT NOT NULL,
\t\t\tstatus TINYINT NOT NULL,
\t\t\tamount INT NOT NULL,
\t\t\tPRIMARY KEY (id),
\t\t\tKEY idx_user (user_id),
\t\t\tKEY idx_status (status),
\t\t\tKEY idx_amount (amount)
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE orders_good (
\t\t\tid CHAR(36) NOT NULL,
\t\t\torder_no CHAR(36) NOT NULL,
\t\t\tuser_id BIGINT NOT NULL,
\t\t\tstatus TINYINT NOT NULL,
\t\t\tamount INT NOT NULL,
\t\t\tPRIMARY KEY (id),
\t\t\tKEY idx_user (user_id),
\t\t\tKEY idx_status (status),
\t\t\tKEY idx_amount (amount)
\t\t) ENGINE=InnoDB;
\t\`)
\tif err != nil {
\t\treturn err
\t}

\trng := rand.New(rand.NewSource(42))
\ttx, err := db.BeginTx(ctx, nil)
\tif err != nil {
\t\treturn err
\t}
\ts1, _ := tx.PrepareContext(ctx, "INSERT INTO orders_bad(id, user_id, status, amount) VALUES (?, ?, ?, ?)")
\ts2, _ := tx.PrepareContext(ctx, "INSERT INTO orders_good(id, order_no, user_id, status, amount) VALUES (?, ?, ?, ?, ?)")
\tfor i := 0; i < 4000; i++ {
\t\tu := fmt.Sprintf("%08x-%04x-4%03x-a%03x-%012x", rng.Uint32(), rng.Uint32()&0xffff, rng.Uint32()&0xfff, rng.Uint32()&0xfff, rng.Uint64()&0xffffffffffff)
\t\tif _, err := s1.ExecContext(ctx, u, int64(i%500+1), i%4, 100+i%500); err != nil { return err }
\t\tif _, err := s2.ExecContext(ctx, u, u, int64(i%500+1), i%4, 100+i%500); err != nil { return err }
\t}
\t_ = s1.Close()
\t_ = s2.Close()
\tif err := tx.Commit(); err != nil {
\t\treturn err
\t}
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE orders_bad, orders_good")
\tfmt.Println("已写入 4000 条随机订单，请查看下方 InnoDB 空间对比与验收结果。")
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE orders_bad (
\t\t\tid CHAR(36) NOT NULL,
\t\t\tuser_id BIGINT NOT NULL,
\t\t\tstatus TINYINT NOT NULL,
\t\t\tamount INT NOT NULL,
\t\t\tPRIMARY KEY (id),
\t\t\tKEY idx_user (user_id),
\t\t\tKEY idx_status (status),
\t\t\tKEY idx_amount (amount)
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE orders_good (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
\t\t\torder_no CHAR(36) CHARACTER SET ascii NOT NULL,
\t\t\tuser_id BIGINT NOT NULL,
\t\t\tstatus TINYINT NOT NULL,
\t\t\tamount INT NOT NULL,
\t\t\tPRIMARY KEY (id),
\t\t\tUNIQUE KEY uk_order_no (order_no),
\t\t\tKEY idx_user (user_id),
\t\t\tKEY idx_status (status),
\t\t\tKEY idx_amount (amount)
\t\t) ENGINE=InnoDB;
\t\`)
\tif err != nil {
\t\treturn err
\t}

\trng := rand.New(rand.NewSource(42))
\ttx, err := db.BeginTx(ctx, nil)
\tif err != nil {
\t\treturn err
\t}
\ts1, _ := tx.PrepareContext(ctx, "INSERT INTO orders_bad(id, user_id, status, amount) VALUES (?, ?, ?, ?)")
\ts2, _ := tx.PrepareContext(ctx, "INSERT INTO orders_good(order_no, user_id, status, amount) VALUES (?, ?, ?, ?)")
\tfor i := 0; i < 4000; i++ {
\t\tu := fmt.Sprintf("%08x-%04x-4%03x-a%03x-%012x", rng.Uint32(), rng.Uint32()&0xffff, rng.Uint32()&0xfff, rng.Uint32()&0xfff, rng.Uint64()&0xffffffffffff)
\t\tif _, err := s1.ExecContext(ctx, u, int64(i%500+1), i%4, 100+i%500); err != nil { return err }
\t\tif _, err := s2.ExecContext(ctx, u, int64(i%500+1), i%4, 100+i%500); err != nil { return err }
\t}
\t_ = s1.Close()
\t_ = s2.Close()
\tif err := tx.Commit(); err != nil {
\t\treturn err
\t}
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE orders_bad, orders_good")
\tfmt.Println("重构完成：orders_good 使用自增 BIGINT 聚簇主键 + ascii order_no 唯一键。")
\treturn nil`,
    verify: `var cnt int
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM orders_good").Scan(&cnt)
expect("orders_good 完整写入 4000 条订单", cnt == 4000, fmt.Sprintf("rows=%d", cnt))

var pkType string
_ = db.QueryRowContext(ctx, "SELECT DATA_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='lab' AND TABLE_NAME='orders_good' AND COLUMN_NAME='id'").Scan(&pkType)
expect("orders_good 主键 id 改为整数类型", pkType == "bigint" || pkType == "int", fmt.Sprintf("id type=%s", pkType))

var hasUk int
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA='lab' AND TABLE_NAME='orders_good' AND COLUMN_NAME='order_no' AND NON_UNIQUE=0").Scan(&hasUk)
expect("orders_good 为 order_no 建立唯一索引", hasUk >= 1, fmt.Sprintf("unique_indexes=%d", hasUk))

var badTotal, goodTotal int64
_ = db.QueryRowContext(ctx, "SELECT DATA_LENGTH + INDEX_LENGTH FROM information_schema.TABLES WHERE TABLE_SCHEMA='lab' AND TABLE_NAME='orders_bad'").Scan(&badTotal)
_ = db.QueryRowContext(ctx, "SELECT DATA_LENGTH + INDEX_LENGTH FROM information_schema.TABLES WHERE TABLE_SCHEMA='lab' AND TABLE_NAME='orders_good'").Scan(&goodTotal)
expect("orders_good 虽多建 1 个 order_no 唯一索引，物理总占用仍比 orders_bad 节省至少 25%", badTotal > 0 && float64(goodTotal) <= float64(badTotal)*0.75, fmt.Sprintf("bad=%dKB good=%dKB saved=%.1f%%", badTotal/1024, goodTotal/1024, (1-float64(goodTotal)/float64(badTotal))*100))`,
    task: '重构 `orders_good` 表结构：将聚簇主键改为 `BIGINT UNSIGNED AUTO_INCREMENT`，对外订单号 `order_no` 改用 `CHAR(36) CHARACTER SET ascii` 并建唯一索引，同时保留 `idx_user`、`idx_status` 与 `idx_amount`，验证物理总空间比 `orders_bad` 节省至少 25%。',
    hints: [
      '把 `orders_good` 的 `id` 改为 `BIGINT UNSIGNED NOT NULL AUTO_INCREMENT`，插入时省略 `id` 只传 `order_no, user_id, status, amount`。',
      '`order_no` 指定 `CHARACTER SET ascii` 并加 `UNIQUE KEY uk_order_no (order_no)`，避免 utf8mb4 下 CHAR(36) 按 144 字节分配。'
    ],
    question: '为什么向以随机 UUIDv4 为主键的 InnoDB 表持续插入数据时，即便硬件没变，写入延迟会随着表变大越来越抖动？',
    options: [
      'MySQL 无法缓存 UUID 字符串的哈希值',
      '随机主键落在历史任意位置，导致目标叶页频繁未命中 Buffer Pool 且触发 B+Tree 页分裂与脏页写放大',
      'UUID 会关闭 InnoDB 的 Redo Log 组提交',
      'InnoDB 对字符主键默认开启全表锁'
    ],
    answer: 1,
    explanation: '有序主键永远只热写 B+Tree 最右端的极少数叶页（几乎 100% 命中 Buffer Pool）；而随机 UUID 会把写流量均匀打散到整棵树的所有叶页，一旦表大于 Buffer Pool，每次插入都伴随随机读页 + 页分裂 + 大量随机脏页刷盘。',
    source: 'MySQL 8.4 Reference Manual - InnoDB Index Types & Page Structure'
  },
  {
    id: 'db-row-overflow',
    module: '02 · 商品状态机与 InnoDB 物理存储',
    tag: '行溢出 · 冷热拆表',
    shortTitle: 'Day 16：SPU 富文本行溢出与冷热垂直拆表',
    title: '富文本详情拖垮货架列表：SPU 大字段行溢出与冷热拆表',
    minutes: 20,
    kind: '真实实验',
    goal: '揭秘为什么一个 5KB 的商品 HTML 图文详情塞在 `spus` 主表里会把 16KB 页密度打低 20 倍、冲垮服务器 Buffer Pool，亲手通过 `spus`（热表）+ `spu_details`（冷表）把主表物理体积压缩 85% 以上！',
    scenario: {
      title: '【小欢甄选 Day 16】C 端货架列表只展示商品标题和类目，却把服务器 16GB Buffer Pool 瞬间吃光！',
      problem: '商品宽表 `spus_wide` 把标题、类目、销量和 5KB 的商品图文详情 HTML（`detail_html`）全塞在同一张表里。C 端刷货架列表根本不需要看详情页 HTML，InnoDB 却不得不把整张装满 5KB 富文本的 16KB 数据页搬进内存！',
      impact: '16KB 的一页原本能装 **100 款商品热元数据**，硬塞进 5KB 富文本后每页只能塞 **2~3 款商品**——翻一页货架要多读 30 倍磁盘页，直接把 Buffer Pool 里的热点商品全挤出内存！'
    },
    commands: [
      { cmd: "SHOW TABLE STATUS LIKE 'spus'", desc: '观察 Row_format（Dynamic）、Avg_row_length 与 Data_length' },
      { cmd: 'SELECT id, title, category_id FROM spus', desc: '永远按需列举热字段，禁止生产代码写 SELECT *' },
      { cmd: 'CREATE TABLE spu_details (spu_id BIGINT UNSIGNED PRIMARY KEY, detail_html MEDIUMTEXT)', desc: '冷热垂直拆表：把大富文本/长规格说明书剥离出主表聚簇页' },
      { cmd: "SHOW VARIABLES LIKE 'innodb_old_blocks_pct'", desc: '查看 InnoDB Buffer Pool LRU 冷区占比（默认 37% 防全表扫污染热区）' }
    ],
    body: `### 1. 16KB 页的“每页至少 2 行”铁律与 Off-Page 行溢出

B+Tree 节点如果连 2 条记录都装不下，就退化成了双向链表。因此 InnoDB 在 16KB 页下，**单行内联字节上限约 8KB**（扣除页头/页尾/事务字段后）。

在 MySQL 8 默认的 **\`DYNAMIC\` 行格式**下：
- 若某 \`VARCHAR\` / \`MEDIUMTEXT\` / \`JSON\` 列导致整行超过 ~8KB 阈值，InnoDB 会把最长的大字段**完全移到外部溢出页（Off-Page）**，只在主记录页留下一个 **20 字节指针**；
- **最隐蔽的坑在于“中等大字段”（如 2KB~6KB 的商品图文详情 HTML）**：它们**没有超过 8KB 行阈值，不会溢出**，而是硬生生内联塞在 \`spus\` 聚簇页里！结果一个 16KB 页原本能塞 **100 款商品元数据**，现在只能塞 **2~3 款**！扫描 1,000 款货架商品要多读 30 倍磁盘页！

### 2. 自有服务器底层原理：InnoDB Buffer Pool 改进型 LRU 如何防“大表扫冲刷热点”？

普通 LRU 缓存只要来一次后台导出扫描，热点商品就会全被挤出内存。InnoDB 把 Buffer Pool 的 LRU 链表切成了 **热区（Young，默认 63%）** 和 **冷区（Old，默认 \`innodb_old_blocks_pct = 37\`%）**：
1. 从磁盘新读入的数据页**不会直接放进热区头部**，而是插在冷热交界处（Midpoint）；
2. 只有当该页在冷区停留超过 **\`innodb_old_blocks_time\`（默认 1000ms）** 后再次被访问，才会晋升到热区头部！
3. **即便如此**：如果你的 \`spus\` 主表因为塞了 5KB 富文本膨胀了 20 倍，全站热销商品本身加起来都塞不进热区，依然会引发剧烈的磁盘换页（Page Thrashing）！

### 3. 小欢甄选 工程最佳实践：冷热垂直拆表（\`spus\` + \`spu_details\`）

1. **热表 \`spus\`**：只保留货架列表、筛选、排序需要的轻量字段（\`id, category_id, title, status, published_version\`），每页装上百款商品，整张主表轻松常驻 Buffer Pool 热区；
2. **冷表 \`spu_details\`**：\`(spu_id BIGINT UNSIGNED PRIMARY KEY, detail_html MEDIUMTEXT)\`，只有用户真正点进商详页才按主键点查一次（或走 CDN 静态化）！

> **进入下一阶段预告**：阶段 02 物理存储与状态机通关！现在我们的 小欢甄选 货架表结构已经干净紧凑、版本隔离、零页分裂。从 **Day 25（阶段 03）** 开始，百万 SKU 与高并发 C 端读流量压过来——我们系统攻克**聚簇索引、多维联合索引、覆盖索引、函数索引、JOIN 算法与优化器直方图**！`,
    pitfalls: [
      {
        wrong: '把 5KB 的 `detail_html`、`extra_json`、售后文案全塞在 `spus` 核心主表里，还习惯写 `SELECT *`。',
        right: '列表高频字段留在 `spus` 热表，长 HTML / 规格说明书拆到 1:1 扩展表 `spu_details`；查询永远按需列举字段，既省 Buffer Pool 又省网络与反序列化开销。'
      },
      {
        wrong: '以为只要列类型声明成 `MEDIUMTEXT`，MySQL 就一定把它存在表外、不占主表页空间。',
        right: '在 `DYNAMIC` 行格式下，只要整行没超过 ~8KB 阈值，5KB 的 `MEDIUMTEXT` 依然完整内联在 `spus` 聚簇索引页中！'
      }
    ],
    comparison: [
      { name: '商品宽表 spus_wide', strength: '写入和详情读取只需 1 次 SQL，无需 JOIN', cost: '几 KB 的富文本把主表聚簇页密度打低 10~30 倍，拖慢所有货架列表查询' },
      { name: '热表 spus + 冷表 spu_details 垂直拆分', strength: '主表极度紧凑常驻 Buffer Pool 热区，货架列表毫秒响应', cost: '新增/发布商品需同事务写两张表；进入商详页按主键多查 1 次' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · InnoDB Row Formats (DYNAMIC)', note: '官方详解 DYNAMIC 行格式与 20 字节 Off-Page 指针机制', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-row-format.html' },
      { title: 'MySQL 8.4 Manual · Making the Buffer Pool Scan Resistant', note: 'InnoDB Buffer Pool 冷热分代 LRU（Midpoint Insertion）底层原理', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-buffer-pool.html#innodb-buffer-pool-lru-algorithm' }
    ],
    imports: ['strings'],
    example: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE spus_wide (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\ttitle VARCHAR(100) NOT NULL,
\t\t\tcategory_id INT UNSIGNED NOT NULL,
\t\t\tdetail_html MEDIUMTEXT NOT NULL
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE spus (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\ttitle VARCHAR(100) NOT NULL,
\t\t\tcategory_id INT UNSIGNED NOT NULL
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE spu_details (
\t\t\tspu_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
\t\t\tdetail_html MEDIUMTEXT NOT NULL
\t\t) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\tdetailHTML := strings.Repeat("<section class='xhselect-detail'>旗舰声学单元与人体工学参数</section>", 70) // ~5.3 KB（未超 8KB 阈值，内联进主表页！）
\ttx, _ := db.BeginTx(ctx, nil)
\tsw, _ := tx.PrepareContext(ctx, "INSERT INTO spus_wide(title, category_id, detail_html) VALUES (?, ?, ?)")
\tsm, _ := tx.PrepareContext(ctx, "INSERT INTO spus(id, title, category_id) VALUES (?, ?, ?)")
\tsd, _ := tx.PrepareContext(ctx, "INSERT INTO spu_details(spu_id, detail_html) VALUES (?, ?)")
\tfor i := 1; i <= 500; i++ {
\t\ttitle := fmt.Sprintf("小欢甄选旗舰商品 #%d", i)
\t\tif _, err := sw.ExecContext(ctx, title, i%20+1, detailHTML); err != nil { return err }
\t\tif _, err := sm.ExecContext(ctx, i, title, i%20+1); err != nil { return err }
\t\tif _, err := sd.ExecContext(ctx, i, detailHTML); err != nil { return err }
\t}
\t_ = sw.Close(); _ = sm.Close(); _ = sd.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE spus_wide, spus, spu_details")

\tfor _, tbl := range []string{"spus_wide", "spus", "spu_details"} {
\t\tvar dataLen, avgRow int64
\t\t_ = db.QueryRowContext(ctx, "SELECT DATA_LENGTH, AVG_ROW_LENGTH FROM information_schema.TABLES WHERE TABLE_SCHEMA='lab' AND TABLE_NAME=?", tbl).Scan(&dataLen, &avgRow)
\t\tfmt.Printf("%-12s -> DATA_LENGTH=%5d KB | AVG_ROW_LENGTH=%5d B\\n", tbl, dataLen/1024, avgRow)
\t}
\treturn nil`,
    challenge: `\t// 故障复现：当前 小欢甄选 的 spus 表依然内联了 5KB 的 detail_html 富文本详情，导致货架主表物理页极度膨胀！
\t// 请将 detail_html 剥离到冷表 spu_details(spu_id BIGINT UNSIGNED PRIMARY KEY, detail_html MEDIUMTEXT)，
\t// 让热表 spus 只保留 (id, title, category_id)，同时完整保存全部 500 款商品元数据与图文详情。
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE spus_wide (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\ttitle VARCHAR(100) NOT NULL,
\t\t\tcategory_id INT UNSIGNED NOT NULL,
\t\t\tdetail_html MEDIUMTEXT NOT NULL
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE spus (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\ttitle VARCHAR(100) NOT NULL,
\t\t\tcategory_id INT UNSIGNED NOT NULL,
\t\t\tdetail_html MEDIUMTEXT NOT NULL
\t\t) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\tdetailHTML := strings.Repeat("<section class='xhselect-detail'>旗舰声学单元与人体工学参数</section>", 70)
\ttx, _ := db.BeginTx(ctx, nil)
\tsw, _ := tx.PrepareContext(ctx, "INSERT INTO spus_wide(title, category_id, detail_html) VALUES (?, ?, ?)")
\tsm, _ := tx.PrepareContext(ctx, "INSERT INTO spus(id, title, category_id, detail_html) VALUES (?, ?, ?, ?)")
\tfor i := 1; i <= 500; i++ {
\t\ttitle := fmt.Sprintf("小欢甄选旗舰商品 #%d", i)
\t\tif _, err := sw.ExecContext(ctx, title, i%20+1, detailHTML); err != nil { return err }
\t\tif _, err := sm.ExecContext(ctx, i, title, i%20+1, detailHTML); err != nil { return err }
\t}
\t_ = sw.Close(); _ = sm.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE spus_wide, spus")
\tfmt.Println("当前 spus 未做冷热垂直拆表，请查看物理体积膨胀情况。")
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE spus_wide (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\ttitle VARCHAR(100) NOT NULL,
\t\t\tcategory_id INT UNSIGNED NOT NULL,
\t\t\tdetail_html MEDIUMTEXT NOT NULL
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE spus (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\ttitle VARCHAR(100) NOT NULL,
\t\t\tcategory_id INT UNSIGNED NOT NULL
\t\t) ENGINE=InnoDB;
\t\tCREATE TABLE spu_details (
\t\t\tspu_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
\t\t\tdetail_html MEDIUMTEXT NOT NULL
\t\t) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\tdetailHTML := strings.Repeat("<section class='xhselect-detail'>旗舰声学单元与人体工学参数</section>", 70)
\ttx, _ := db.BeginTx(ctx, nil)
\tsw, _ := tx.PrepareContext(ctx, "INSERT INTO spus_wide(title, category_id, detail_html) VALUES (?, ?, ?)")
\tsm, _ := tx.PrepareContext(ctx, "INSERT INTO spus(id, title, category_id) VALUES (?, ?, ?)")
\tsd, _ := tx.PrepareContext(ctx, "INSERT INTO spu_details(spu_id, detail_html) VALUES (?, ?)")
\tfor i := 1; i <= 500; i++ {
\t\ttitle := fmt.Sprintf("小欢甄选旗舰商品 #%d", i)
\t\tif _, err := sw.ExecContext(ctx, title, i%20+1, detailHTML); err != nil { return err }
\t\tif _, err := sm.ExecContext(ctx, i, title, i%20+1); err != nil { return err }
\t\tif _, err := sd.ExecContext(ctx, i, detailHTML); err != nil { return err }
\t}
\t_ = sw.Close(); _ = sm.Close(); _ = sd.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE spus_wide, spus, spu_details")
\tfmt.Println("已完成 小欢甄选 热表 spus 与冷表 spu_details 垂直拆分。")
\treturn nil`,
    verify: `var metaCnt, detailCnt int
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM spus").Scan(&metaCnt)
err := db.QueryRowContext(ctx, "SELECT COUNT(*) FROM spu_details").Scan(&detailCnt)
expect("热表 spus 完整保留 500 款商品元数据", metaCnt == 500, fmt.Sprintf("spus=%d", metaCnt))
expect("冷表 spu_details 存在并保存 500 份富文本详情", err == nil && detailCnt == 500, fmt.Sprintf("details=%d err=%v", detailCnt, err))

var joinedLen int
_ = db.QueryRowContext(ctx, "SELECT LENGTH(d.detail_html) FROM spus s JOIN spu_details d ON s.id = d.spu_id WHERE s.id = 42").Scan(&joinedLen)
expect("商详页按主键 JOIN 可完整还原 5KB 图文详情", joinedLen > 4000, fmt.Sprintf("html_bytes=%d", joinedLen))

var wideBytes, hotBytes int64
_ = db.QueryRowContext(ctx, "SELECT DATA_LENGTH FROM information_schema.TABLES WHERE TABLE_SCHEMA='lab' AND TABLE_NAME='spus_wide'").Scan(&wideBytes)
_ = db.QueryRowContext(ctx, "SELECT DATA_LENGTH FROM information_schema.TABLES WHERE TABLE_SCHEMA='lab' AND TABLE_NAME='spus'").Scan(&hotBytes)
expect("热表 spus 物理页体积比宽表压缩 85% 以上", wideBytes > 0 && float64(hotBytes) <= float64(wideBytes)*0.15, fmt.Sprintf("wide=%dKB hot=%dKB", wideBytes/1024, hotBytes/1024))`,
    task: '将 5KB `detail_html` 从 `spus` 垂直拆出至 `spu_details(spu_id PRIMARY KEY, detail_html MEDIUMTEXT)`，保证 500 款商品元数据与图文详情按主键完整关联，且热表 `spus` 体积比原宽表 `spus_wide` 压缩 85% 以上。',
    hints: [
      '删掉 `spus` 的 `detail_html` 列，新增 `spu_details(spu_id BIGINT UNSIGNED NOT NULL PRIMARY KEY, detail_html MEDIUMTEXT NOT NULL)`。',
      '在同一事务里分别写入 `spus` 和 `spu_details`，最后执行 `ANALYZE TABLE` 刷新统计信息。'
    ],
    question: '在 InnoDB 默认 `DYNAMIC` 行格式下，为什么一个 5KB 左右的商品图文详情 `MEDIUMTEXT` 往往比 50KB 的详情更容易严重拖慢货架列表扫描？',
    options: [
      'InnoDB 无法为 5KB 的文本分配磁盘块',
      '5KB 未超过 ~8KB 单行内联阈值，会直接塞在 `spus` 聚簇索引页里，使每个 16KB 页只能放 2~3 款商品；而 50KB 会溢出到页外只留 20 字节指针',
      '50KB 的文本会自动存入 Redis 不占 MySQL 空间',
      '5KB 的文本会强制把表切换成 MyISAM 引擎'
    ],
    answer: 1,
    explanation: '这是 InnoDB 页布局的经典反直觉点：真正超大字段在 DYNAMIC 格式下会被整体溢出到 Off-Page，主表只留 20B 指针；而 2KB~6KB 的“中等大字段”恰好留在主聚簇页内，直接把主表页密度打低 10~30 倍！',
    source: 'MySQL 8.4 Reference Manual - InnoDB Row Formats & Buffer Pool LRU'
  }
];
