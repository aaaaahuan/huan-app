import type { LessonSeed } from '../course';
import {
  BASE_SCHEMA_AFTER_L05,
  BASE_SCHEMA_AFTER_L06,
  BASE_SCHEMA_AFTER_L07
} from './mall-schema';

export const mysqlModule1Storage: LessonSeed[] = [
  {
    id: 'db-draft-publish',
    module: '02 · 商品状态机与 InnoDB 物理存储',
    tag: '草稿发布隔离 · 状态机',
    shortTitle: 'Day 12：B 端草稿表与 C 端发布态隔离',
    title: 'B 端改货架不伤 C 端：新增 spu_drafts 状态机与原子发布切换',
    minutes: 22,
    kind: '真实实验',
    goal: '承接阶段 01 已建成的 `spus`：将其定位于「C 端线上只读发布态」并新增 `published_version` 版本号，拆出 B 端编辑审核表 `spu_drafts`，通过 `audit_status=\'approved\' FOR UPDATE` + 乐观基线 CAS 实现零泄露原子发布！',
    scenario: {
      title: '【小欢甄选 Day 12】运营在后台把在售爆款标题改成“测试标题待换图”，C 端首页 10 万用户瞬间全看见了！',
      problem: '第一阶段我们只有一张 `spus` 表，运营后台点一次保存就直接 `UPDATE spus SET title = ...`。结果图文还在改、法务还没审核，C 端货架立刻把半成品标题甚至写错的价格刷到了首页！',
      impact: '在成熟电商商品域里，“编辑审核中的草稿”和“线上在售商品”属于两个不同聚合！必须把 `spus` 守住为 C 端稳定发布态，新增 `spu_drafts` 承接 B 端草稿与审核流，发布时单事务 CAS 原子切换！'
    },
    deliverable: {
      inherited: '阶段 01 建成的 6 张核心表（`spus` 已含 `sales_count`）',
      items: [
        { action: 'evolve', target: 'ALTER TABLE spus', detail: '新增 published_version 乐观基线版本号，标记线上发布态' },
        { action: 'add', target: 'spu_drafts 表', detail: 'B 端工作台表：承载 base_version 与 draft→pending_audit→approved→published 状态机' },
        { action: 'service', target: 'publishDraft', detail: 'Go 服务：单事务排他锁审核态 + 版本号 CAS 原子发布上线' }
      ],
      serviceOutput: 'CatalogService.PublishDraft(draftID)：拦截未过审草稿、防并发版本回滚覆盖',
      verificationGoal: '未审草稿 1 保持 pending_audit 不泄露，已审草稿 2 严格推进 spus v1 → v2 且幂等防重',
      mallTables: ['spus', 'skus', 'categories', 'category_mappings', 'shelves', 'shelf_items', 'spu_drafts']
    },
    commands: [
      { cmd: "SELECT spu_id, base_version, draft_title FROM spu_drafts WHERE id=? AND audit_status='approved' FOR UPDATE", desc: '排他锁校验审核态：未过审或已发布草稿一律拒绝' },
      { cmd: 'UPDATE spus SET title=?, published_version=published_version+1 WHERE id=? AND published_version=?', desc: '乐观基线 CAS 更新线上表，防运营后发覆盖先发' },
      { cmd: 'BEGIN; UPDATE spu_drafts ...; UPDATE spus ...; COMMIT;', desc: '草稿归档与线上发布必须在同一 ACID 事务内原子切换' }
    ],
    body: `### 承接阶段 01：给已有 \`spus\` 装上「发布态与草稿态物理隔离」防护罩

阶段 01 我们建好了 \`spus\` 让货架能展示了。但只要有运营后台改商品的需求，单靠一张 \`spus\` 表立刻会出现两类线上事故：
1. **半成品泄露**：商品还在卖 v1 版，运营编辑“双 11 预热标题”点了“保存草稿”想先让法务审核，如果直接 \`UPDATE spus\`，C 端首页瞬间就把没过审的草稿标题甚至错价暴露给 10 万买家！
2. **并发覆盖（Lost Update）**：运营小王和小李同时打开 v1 商品编辑，小王改完标题并抢先发布了 v2；几分钟后小李拿着过期的 v1 副本点了发布，如果直接覆盖写库，小王的改动就静默蒸发了！

---

### 1. 数据表怎么拆？看这两张表的示例数据行就彻底明白了

标准做法是：**让 \`spus\` 永远守住“线上稳定发布态”，新建一张 \`spu_drafts\` 专门收容“B 端编辑、送审与打回历史”！**

**① \`spus\`（新增 \`published_version\`，C 端查询只读它）：**
| \`id\` | \`title\`（当前线上对外标题） | \`published_version\` |
| --- | --- | --- |
| \`101\` | 小欢甄选降噪耳机 v1（线上稳定版） | \`1\` |

**② \`spu_drafts\`（B 端工作台表，记下基于哪个版本修改 \`base_version\` 与审核状态）：**
| \`id\` | \`spu_id\` | \`base_version\` | \`draft_title\` | \`audit_status\` |
| --- | --- | --- | --- | --- |
| \`1\` | \`101\` | \`1\` | 未过审半成品草稿-勿展示 | \`pending_audit\`（审核中） |
| \`2\` | \`101\` | \`1\` | 小欢甄选降噪耳机 v2（双 11 已审版） | \`approved\`（可发布） |

**这样分表的 2 个直接收益**：
- C 端首页和商品卡只查 \`spus\`，**\`spu_drafts\` 里就算堆着一万条未过审、被打回的草稿，也绝不可能流到前台，更不会在编辑时锁住线上热销商品行**；
- 同一款商品还能同时挂着多条改版草案（常规版草稿、双 11 活动草稿）各自走审核流！

---

### 2. 单事务原子发布：\`FOR UPDATE\` + 乐观锁 \`published_version\` 怎么防并发越权？

如果开发图省事，先查一次 \`SELECT audit_status\` 返回 \`approved\`，关掉连接过两秒再开事务 \`UPDATE spus\`，在两步间隙运营总监正好点下了“撤回审核”（TOCTOU 检查后使用漏洞）怎么办？

所以 Go 服务 \`PublishDraft(draftID)\` 必须把下面 3 步全部装进**同一个数据库事务**内：

\`\`\`sql
-- ① 先排他锁锁死这条草稿，并核对当前一瞬间的审核状态确为 approved
SELECT spu_id, base_version, draft_title
FROM spu_drafts
WHERE id = ? AND audit_status = 'approved'
FOR UPDATE;

-- ② 带乐观基线条件原子更新线上表：只有当前版本号还等于草稿的 base_version 才允许生效！
UPDATE spus
SET title = ?, published_version = published_version + 1
WHERE id = ? AND published_version = ?;

-- ③ 把草稿推进为终态 published（防止同一条草稿被重复点两次发布），然后 COMMIT！
UPDATE spu_drafts SET audit_status = 'published' WHERE id = ?;
\`\`\`

- **看第 ② 步怎么拦住并发覆盖**：如果小王已经把 \`spus.published_version\` 从 \`1\` 推进到了 \`2\`，小李那条写着 \`base_version = 1\` 的草稿执行第 ② 步时，\`WHERE id = 101 AND published_version = 1\` 匹配不到任何行，Go 服务检查到 \`RowsAffected() == 0\` 立刻回滚事务并提示“线上已有更新版本，请基于最新版重编”——**既安全又不用长时间锁住全站商品**！

> **下一步演进预告**：草稿和线上发布态隔离好了，随着商城扩品到数千上万个 SKU，运营扫码查商品突然变慢了——**第 7 节（Day 14）** 我们钻进 InnoDB **16KB 数据页与 B+Tree**，彻底搞清聚簇索引、二级索引与“回表”代价！`,
    pitfalls: [
      {
        wrong: '为了省一张表，运营改商品直接 `UPDATE spus`，靠半夜发版尽量少影响用户。',
        right: '只要业务有审核或改版需求，必须分离 `spu_drafts` 与 `spus`，否则一次误点保存就会酿成全站 P0 展示事故。'
      },
      {
        wrong: '发布接口不校验 `audit_status = \'approved\'` 和 `base_version`，直接拿草稿覆盖线上表。',
        right: '跳过审核校验会泄露未过审文案；不校验 `base_version` 会让旧草稿静默覆盖别人刚发布的新版！'
      }
    ],
    comparison: [
      { name: '单表 status 切换', strength: '表少，适合极简 Demo', cost: '已上架商品无法“在售同时改新版审核”，极易泄露半成品' },
      { name: 'spu_drafts + spus + 版本号 CAS', strength: 'C 端永远读干净发布态，支持多人审核与并发防覆盖', cost: '发布时需要单事务同步更新两张表并触发读模型/缓存刷新' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · InnoDB Transaction Model', note: '单事务原子更新多表与排他行锁状态机跃迁原理', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-transaction-model.html' }
    ],
    baseSchema: BASE_SCHEMA_AFTER_L05,
    example: `\t// 1) 演进 spus 增加版本号列，并新建 B 端草稿工作台表 spu_drafts
\t_, err := db.ExecContext(ctx, \`
\t\tALTER TABLE spus ADD COLUMN published_version INT UNSIGNED NOT NULL DEFAULT 1 AFTER sales_count;
\t\tCREATE TABLE spu_drafts (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tspu_id BIGINT UNSIGNED NOT NULL,
\t\t\tbase_version INT UNSIGNED NOT NULL,
\t\t\tdraft_title VARCHAR(120) NOT NULL,
\t\t\taudit_status ENUM('draft','pending_audit','approved','rejected','published') NOT NULL DEFAULT 'draft',
\t\t\tKEY idx_spu_status (spu_id, audit_status)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tINSERT INTO spus(id, backend_cat_id, title, published_version) VALUES (101, 102, '小欢甄选降噪耳机 v1（线上稳定版）', 1);
\t\tINSERT INTO spu_drafts(id, spu_id, base_version, draft_title, audit_status) VALUES
\t\t\t(1, 101, 1, '未过审半成品草稿-勿展示', 'pending_audit'),
\t\t\t(2, 101, 1, '小欢甄选降噪耳机 v2（双11法务已审版）', 'approved');
\t\`)
\tif err != nil { return err }

\t// 2) Go 服务能力：原子发布状态机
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

\tfmt.Printf("未审草稿发布=%v(应为false) | 已审草稿发布=%v(应为true) | 重复发布=%v(应为false)\\n", ok1, ok2, ok2Again)
\treturn nil`,
    challenge: `\t// 故障复现：publishDraft 既没有校验草稿是否为 approved 状态，也没有校验 spus.published_version == base_version，
\t// 结果把未过审的 1 号草稿（pending_audit）直接刷上了 C 端线上表，且把 2 号已审草稿覆盖掉了！
\t// 请用事务 + audit_status='approved' FOR UPDATE + published_version CAS 修复。
\t_, err := db.ExecContext(ctx, \`
\t\tALTER TABLE spus ADD COLUMN published_version INT UNSIGNED NOT NULL DEFAULT 1 AFTER sales_count;
\t\tCREATE TABLE spu_drafts (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tspu_id BIGINT UNSIGNED NOT NULL,
\t\t\tbase_version INT UNSIGNED NOT NULL,
\t\t\tdraft_title VARCHAR(120) NOT NULL,
\t\t\taudit_status ENUM('draft','pending_audit','approved','rejected','published') NOT NULL DEFAULT 'draft',
\t\t\tKEY idx_spu_status (spu_id, audit_status)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tINSERT INTO spus(id, backend_cat_id, title, published_version) VALUES (101, 102, '小欢甄选降噪耳机 v1（线上稳定版）', 1);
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
\t\tALTER TABLE spus ADD COLUMN published_version INT UNSIGNED NOT NULL DEFAULT 1 AFTER sales_count;
\t\tCREATE TABLE spu_drafts (
\t\t\tid BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
\t\t\tspu_id BIGINT UNSIGNED NOT NULL,
\t\t\tbase_version INT UNSIGNED NOT NULL,
\t\t\tdraft_title VARCHAR(120) NOT NULL,
\t\t\taudit_status ENUM('draft','pending_audit','approved','rejected','published') NOT NULL DEFAULT 'draft',
\t\t\tKEY idx_spu_status (spu_id, audit_status)
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tINSERT INTO spus(id, backend_cat_id, title, published_version) VALUES (101, 102, '小欢甄选降噪耳机 v1（线上稳定版）', 1);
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
    id: 'db-page-clustered',
    module: '02 · 商品状态机与 InnoDB 物理存储',
    tag: '聚簇索引 · 16KB 页',
    shortTitle: 'Day 14：16KB 物理页、聚簇索引与 SKU 回表',
    title: '为什么百万 SKU 查一款变慢？认识 InnoDB 16KB 页、聚簇索引与回表',
    minutes: 20,
    kind: '真实实验',
    goal: '用「新华字典正文 vs 偏旁目录」建立 InnoDB 物理存储直观画面，彻底看懂 16KB 数据页、聚簇索引与二级索引“回表”机制；并在已建好的 `skus` 表上诊断并修复索引缺失导致的 2000 行全表扫描事故！',
    scenario: {
      title: '【小欢甄选 Day 14】商城扩展到上千个 SKU，DBA 批量导数后忘了重建 `uk_sku_code`，按编码查商品竟全表扫描！',
      problem: '仓储扫码枪和商详页高频调用 `GetSKUByCode`：`SELECT id, sku_code, price_cents, stock FROM skus WHERE sku_code = ?`。前一天运维做批量导入时删掉了 `skus` 上的 `uk_sku_code` 索引忘了恢复，结果每次查 1 个商品都要把整张 `skus` 的 16KB 数据页从头翻到尾！',
      impact: '没有二级索引时，InnoDB 只能沿着聚簇索引扫描全表（`Table scan`）；恢复 `uk_sku_code` 后，先在极薄的二级目录树定位 `(sku_code → id)`，再按 `id` 回表翻一次聚簇正文！'
    },
    deliverable: {
      inherited: '已建成 7 张表（含 `spus` V4 与 `skus` V2）',
      items: [
        { action: 'evolve', target: 'ALTER TABLE skus', detail: '补充 spec_desc 规格详情摘要，实测 2000 SKU 在 16KB 页中的物理分布' },
        { action: 'index', target: 'uk_sku_code', detail: '恢复/验证 UNIQUE INDEX uk_sku_code (sku_code)，消灭全表扫描' },
        { action: 'service', target: 'getSKUByCode', detail: 'Go 服务：按编码毫秒级定位 SKU 并用 EXPLAIN ANALYZE 校验路径' }
      ],
      serviceOutput: 'CatalogService.GetSKUByCode(code)：1ms 内定位任意 SKU，零 Table scan',
      verificationGoal: '写入 2000 条 SKU 数据，EXPLAIN FORMAT=TREE 显示命中索引（无 Table scan）',
      mallTables: ['spus', 'skus', 'categories', 'category_mappings', 'shelves', 'shelf_items', 'spu_drafts']
    },
    commands: [
      { cmd: "SHOW VARIABLES LIKE 'innodb_page_size'", desc: '查看 InnoDB 默认页大小（16384 字节 = 16KB）' },
      { cmd: 'EXPLAIN FORMAT=TREE SELECT ...', desc: '看清查询走的是 Table scan（全表扫）还是 Index lookup / const' },
      { cmd: 'EXPLAIN ANALYZE SELECT ...', desc: '实际执行 SQL 并打印真实扫描行数与毫秒耗时' },
      { cmd: 'CREATE UNIQUE INDEX uk_sku_code ON skus(sku_code)', desc: '重建商品编码二级唯一索引，存放 (sku_code, id) 映射' }
    ],
    body: `### 承接第 6 节：从“SQL 能跑通”到“看懂数据在 16KB 页里怎么放”

前 6 节我们一直在建业务表。到了 **Day 14**，SKU 涨到上千上万条，很多同学第一次碰到“明明以前 1ms 查完的 SQL 怎么突然拖慢整台机器？加索引到底是在磁盘里加了什么？”——只有用画面看懂 InnoDB 怎么摆放 **16KB 数据页**，后面的索引调优、UUID 页分裂和冷热拆表才全是一通百通！

---

### 1. 先建立两幅物理画面：字典正文（聚簇索引） vs 偏旁目录（二级索引）

把 \`skus\` 表想象成一本装订好的厚新华字典，MySQL 默认规定**书的每一页大小严格固定为 16KB（16,384 字节）**。在 InnoDB 存储引擎里，它帮你维护了**两类完全不同的 B+Tree 树**：

#### ① 聚簇索引（Clustered Index，就是 \`PRIMARY KEY (id)\`）= 字典正文
在 InnoDB 中，**“表数据本身就是一棵按主键 \`id\` 从小到大排好序的 B+Tree”**！它的最底层叶子页里，直接装着整条完整记录：

\`\`\`text
[聚簇索引叶子页（16KB，按 id 升序排列）]
id=1499 | spu_id=101 | sku_code='SKU-001499' | price_cents=19900 | stock=50
id=1500 | spu_id=101 | sku_code='SKU-001500' | price_cents=29900 | stock=20
id=1501 | spu_id=102 | sku_code='SKU-001501' | price_cents=39900 | stock=12
\`\`\`

- 当你按主键查 \`WHERE id = 1500\` 时，InnoDB 顺着这 1 棵树 3 步二分翻到第 \`1500\` 条的位置，**整行字段全在手头，0 次额外跳跃**。

#### ② 二级索引（Secondary Index，如 \`uk_sku_code\`）= 书前面的偏旁目录
当运营扫码查 \`WHERE sku_code = 'SKU-001500'\`，正文是按 \`id\` 排的、不是按 \`sku_code\` 排的！如果没有 \`uk_sku_code\` 索引，MySQL 就只能一页一页把 2000 条正文全翻一遍（\`Table scan\` 全表扫描）。

加上 \`UNIQUE INDEX uk_sku_code (sku_code)\` 后，InnoDB 会按 \`sku_code\` 字母顺序另建一棵“极薄的目录树”。注意看它的叶子节点里**只存两样东西——绝不存价格和库存**：

\`\`\`text
[二级索引 uk_sku_code 叶子页（按 sku_code 字典序排列）]
'SKU-001499'  ──▶  主键 id = 1499
'SKU-001500'  ──▶  主键 id = 1500   ← 查到目录，发现缺 price_cents 和 stock！
'SKU-001501'  ──▶  主键 id = 1501
\`\`\`

于是查询 \`SELECT id, sku_code, price_cents, stock FROM skus WHERE sku_code = 'SKU-001500'\` 真实发生了 **2 步动作**：
1. 先走目录树 \`uk_sku_code\`，二分查到 \`'SKU-001500'\`，拿到背面记着的 **\`主键 id = 1500\`**；
2. 拿着 \`id = 1500\` 再去查**聚簇索引树**，找到正文页读出完整行里的 \`price_cents\` 和 \`stock\`！
这第二步“拿主键跳回正文取完整数据”的动作，就是 DBA 天天说的 **「回表（Back-to-Table）」**！（这也是为什么**主键必须短**——上面每条二级索引叶子都要冗余背一份主键，如果拿 36 字节 UUID 当主键，全表所有二级索引全部跟着膨大！）

---

### 2. 为什么短短 3 层 B+Tree 就能装下上千万条 SKU？

算一笔简单的账就不再对 B+Tree 有距离感了（每页 16KB）：
- **上层目录页（非叶子节点）**：只存「主键值（8 字节）+ 子页指针（6 字节）= 14 字节」，16KB 一页能塞 **~1,000 个指针**；
- **最底正文页（叶子节点）**：假设一条 SKU 行占 500 字节，16KB 一页能塞 **~20~30 条真实数据**；
- **3 层树总容量**：\`1 根页 × 1,000 中间页 × 1,000 叶子页 × 15 行 ≈ 1,500 万条 SKU\`！根节点几乎常驻内存，查两千万商品里的任意一款最多也就 3 次内存比较 + 0~1 次磁盘 I/O。

---

### 3. 顺手看懂 \`EXPLAIN FORMAT=TREE\` ＆ 对照 PostgreSQL

本节实验在 Go 里用 \`EXPLAIN FORMAT=TREE\` 直接透视 MySQL 优化器选路：
- 看到 **\`Table scan on skus\`**：说明没走索引，在逐页扫全表（危险信号！）；
- 看到 **\`Rows fetched before execution\`** 或 **\`Index lookup on skus using uk_sku_code\`**：说明精准命中索引目录树！

*(对比 PostgreSQL 怎么存表，帮你区分两派设计思路)*：

| 维度 | MySQL InnoDB（聚簇索引组织表） | PostgreSQL（堆表 Heap + 独立索引） |
| --- | --- | --- |
| 表数据存放 | 按主键顺序直接存在主键 B+Tree 叶子中 | 数据无序追加写在 Heap 堆页中，主键索引与普通索引平等 |
| 二级索引叶子存什么 | **二级索引列 + 主键值 \`id\`**（回表查主键树） | **索引列 + 物理页行号 \`ctid\`**（直达堆页，且更新若跨页需调整索引） |

> **下一步演进预告**：现在你已经牢牢记住**每一页只有 16KB**！回头看看第 1 节我们图省事塞进 \`spus\` 表里的 \`detail_html\` 富文本——如果每个商品塞 5KB 图文，16KB 一页只能装 2~3 款商品！**第 8 节（Day 16）** 我们亲手把 \`spus\` 里的富文本拆出 \`spu_details\` 冷表！`,
    pitfalls: [
      {
        wrong: '建表时不写 `PRIMARY KEY`，或者把很长的业务字符串（如 64 字节 UUID）直接当聚簇主键。',
        right: '二级索引的每一条叶子记录都会冗余拷贝一份主键值！主键越大，所有二级索引体积成倍膨胀，单页扇出下降。'
      },
      {
        wrong: '只看开发环境几百行数据查询耗时 1ms，上线前不跑 `EXPLAIN`。',
        right: '几千行就能通过 `EXPLAIN FORMAT=TREE` 一眼看出 `Table scan` 与索引查找的本质差距！'
      }
    ],
    comparison: [
      { name: '主键点查（const）', strength: '直达聚簇索引叶节点，零回表，路径最短', cost: '要求业务查询条件天然具备主键 ID' },
      { name: '二级索引回表（ref / unique）', strength: '按 sku_code 精准定位单行，避开全表扫', cost: '先查二级索引拿 id，再查聚簇索引取完整行' },
      { name: '全表扫描（Table scan）', strength: '结果集占全表 >25%~30% 时顺序扫描反而更省随机 I/O', cost: '点查场景下会把 CPU/I/O 打满并冲刷 Buffer Pool' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · Clustered and Secondary Indexes', note: '官方详解聚簇索引组织方式、回表机制与隐式 DB_ROW_ID', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-index-types.html' },
      { title: 'MySQL 8.4 Manual · InnoDB Physical Structure & Pages', note: 'InnoDB 16KB 页结构与表空间物理布局', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-physical-structure.html' }
    ],
    baseSchema: BASE_SCHEMA_AFTER_L06,
    imports: ['strings'],
    example: `\t// 在继承的 skus 表上补充 spec_desc 描述列并导入 2000 条真实 SKU
\t_, err := db.ExecContext(ctx, "ALTER TABLE skus ADD COLUMN spec_desc VARCHAR(255) NOT NULL DEFAULT '' AFTER spec_name")
\tif err != nil { return err }

\ttx, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tstmt, err := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, backend_cat_id, sku_code, spec_desc, price_cents, stock) VALUES (?, 102, ?, ?, ?, 50)")
\tif err != nil { _ = tx.Rollback(); return err }
\tfor i := 1; i <= 2000; i++ {
\t\tif _, err := stmt.ExecContext(ctx, i%200+1, fmt.Sprintf("SKU-%06d", i), strings.Repeat("小欢甄选旗舰版规格参数", 6), 9900+i*10); err != nil {
\t\t\t_ = stmt.Close(); _ = tx.Rollback(); return err
\t\t}
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE skus")

\tvar plan string
\tif err := db.QueryRowContext(ctx, "EXPLAIN ANALYZE SELECT id, sku_code, price_cents, stock FROM skus WHERE sku_code = 'SKU-001500'").Scan(&plan); err != nil {
\t\treturn err
\t}
\tfmt.Println("小欢甄选 skus.uk_sku_code 二级索引查找 EXPLAIN ANALYZE:")
\tfmt.Println(plan)
\treturn nil`,
    challenge: `\t// 故障复现：DBA 批量导数前删除了 skus 表上的 uk_sku_code 索引却忘了重建，
\t// 导致 GetSKUByCode 按商品编码查询退化为全表扫描（Table scan 2000 行）！
\t// 请重建 UNIQUE INDEX uk_sku_code ON skus(sku_code)（或移除删索引语句）恢复毫秒级定位。
\t_, err := db.ExecContext(ctx, \`
\t\tALTER TABLE skus
\t\t\tADD COLUMN spec_desc VARCHAR(255) NOT NULL DEFAULT '' AFTER spec_name,
\t\t\tDROP INDEX uk_sku_code;
\t\`)
\tif err != nil { return err }

\ttx, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tstmt, err := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, backend_cat_id, sku_code, spec_desc, price_cents, stock) VALUES (?, 102, ?, ?, ?, 50)")
\tif err != nil { _ = tx.Rollback(); return err }
\tfor i := 1; i <= 2000; i++ {
\t\tif _, err := stmt.ExecContext(ctx, i%200+1, fmt.Sprintf("SKU-%06d", i), strings.Repeat("小欢甄选旗舰版规格参数", 6), 9900+i*10); err != nil {
\t\t\t_ = stmt.Close(); _ = tx.Rollback(); return err
\t\t}
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE skus")

\tvar plan string
\tif err := db.QueryRowContext(ctx, "EXPLAIN ANALYZE SELECT id, sku_code, price_cents, stock FROM skus WHERE sku_code = 'SKU-001500'").Scan(&plan); err != nil {
\t\treturn err
\t}
\tfmt.Println("当前执行计划（注意 Table scan 全表扫 2000 行）:")
\tfmt.Println(plan)
\treturn nil`,
    solution: `\t_, err := db.ExecContext(ctx, "ALTER TABLE skus ADD COLUMN spec_desc VARCHAR(255) NOT NULL DEFAULT '' AFTER spec_name")
\tif err != nil { return err }

\ttx, err := db.BeginTx(ctx, nil)
\tif err != nil { return err }
\tstmt, err := tx.PrepareContext(ctx, "INSERT INTO skus(spu_id, backend_cat_id, sku_code, spec_desc, price_cents, stock) VALUES (?, 102, ?, ?, ?, 50)")
\tif err != nil { _ = tx.Rollback(); return err }
\tfor i := 1; i <= 2000; i++ {
\t\tif _, err := stmt.ExecContext(ctx, i%200+1, fmt.Sprintf("SKU-%06d", i), strings.Repeat("小欢甄选旗舰版规格参数", 6), 9900+i*10); err != nil {
\t\t\t_ = stmt.Close(); _ = tx.Rollback(); return err
\t\t}
\t}
\t_ = stmt.Close()
\tif err := tx.Commit(); err != nil { return err }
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
    task: '恢复并验证 `skus.sku_code` 上的唯一二级索引 `uk_sku_code`，使按 `sku_code` 查询的执行计划从全表扫描 2000 行优化为二级索引精准定位 1 行。',
    hints: [
      '删掉故障复现代码里的 `DROP INDEX uk_sku_code`，或在导数完成后执行 `CREATE UNIQUE INDEX uk_sku_code ON skus(sku_code)`。',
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
    explanation: 'InnoDB 二级索引的叶子节点不存磁盘物理地址，而是存「二级索引列 + 主键值」。主键从 8B 膨胀到 36B，会导致所有二级索引的每一条记录都多占 28B，同时降低单页扇出并挤占 Buffer Pool。',
    source: 'MySQL 8.4 Reference Manual - Clustered and Secondary Indexes'
  },
  {
    id: 'db-row-overflow',
    module: '02 · 商品状态机与 InnoDB 物理存储',
    tag: '行溢出 · 冷热拆表',
    shortTitle: 'Day 16：SPU 富文本行溢出与冷热垂直拆表',
    title: '回头重构 Day 1 的 spus 表：解决 5KB 富文本行溢出与 Buffer Pool 污染',
    minutes: 22,
    kind: '真实实验',
    goal: '把上一节学的 16KB 页密度落地成真枪实弹的**架构重构**：第 1 节我们把 `detail_html` 直接放在了 `spus` 主表，随着商品涨到数百款，5KB 富文本把 16KB 页密度打低 20 倍！本节亲手创建冷表 `spu_details`、迁移数据、删掉 `spus.detail_html` 并压缩物理空间 85%+！',
    scenario: {
      title: '【小欢甄选 Day 16】C 端货架列表只展示标题和类目，却把服务器 16GB Buffer Pool 瞬间吃光！',
      problem: '回头看第 1 节的 `spus` 表：当时图省事把 5KB 的 `detail_html` 图文详情直接放进了 `spus`。现在货架列表频繁扫描 `spus`，InnoDB 却被迫把装满 5KB HTML 的 16KB 数据页整页搬进内存！',
      impact: '16KB 一页原本能塞 **100 款商品热元数据**，内联 5KB 富文本后每页只能塞 **2~3 款**！必须反过来重构 `spus`：新建 1:1 冷表 `spu_details` 承接富文本，从 `spus` 剥离 `detail_html` 并重建聚簇页！'
    },
    deliverable: {
      inherited: '已建成 7 张表（其中 `spus` 仍内联着 Day 1 的 `detail_html` 列）',
      items: [
        { action: 'add', target: 'spu_details 表', detail: '1:1 冷表 (spu_id PRIMARY KEY, detail_html MEDIUMTEXT NOT NULL)' },
        { action: 'evolve', target: '重构瘦身 spus 表', detail: '迁移 detail_html 到 spu_details，再执行 ALTER TABLE spus DROP COLUMN detail_html, ALGORITHM=COPY' },
        { action: 'service', target: 'getSPUDetail', detail: 'Go 服务：列表只查热表 spus，点进商详页才按主键关联 spu_details' }
      ],
      serviceOutput: 'CatalogService.GetSPUDetail(spuID)：冷热分离读取，热表常驻 Buffer Pool 热区',
      verificationGoal: '500 款商品详情完整迁移至 spu_details，spus 物理 DATA_LENGTH 相比拆表前压缩 ≥ 85%',
      mallTables: ['spus', 'skus', 'categories', 'category_mappings', 'shelves', 'shelf_items', 'spu_drafts', 'spu_details']
    },
    commands: [
      { cmd: 'CREATE TABLE spu_details (spu_id BIGINT UNSIGNED PRIMARY KEY, detail_html MEDIUMTEXT NOT NULL)', desc: '冷热垂直拆表：将大富文本/规格说明书剥离出主表聚簇页' },
      { cmd: 'INSERT INTO spu_details(spu_id, detail_html) SELECT id, COALESCE(detail_html, "") FROM spus', desc: '安全迁出存量商品详情数据' },
      { cmd: 'ALTER TABLE spus DROP COLUMN detail_html, ALGORITHM=COPY', desc: '删除冗余大字段并物理重建 16KB 数据页以立刻回收空间' },
      { cmd: "SHOW VARIABLES LIKE 'innodb_old_blocks_pct'", desc: '查看 Buffer Pool LRU 冷区占比（默认 37% 防全表扫污染热区）' }
    ],
    body: `### 承接第 7 节：用 16KB 页理论，亲手重构我们在 Day 1 建的 \`spus\` 表！

还记得第 1 节为了快速起步，我们在 \`spus\` 里顺手放了一列 \`detail_html MEDIUMTEXT\` 吗？到了 **Day 16**，结合第 7 节刚学的 **16KB 聚簇页**，一笔潜伏的技术债终于引爆了！

---

### 1. 算一笔扎心的页密度账：为什么 5KB 富文本比 50KB 更容易把表拖垮？

很多人有个误区：“反正我声明的是 \`MEDIUMTEXT\` 大字段，MySQL 肯定会自动把它存到外部页去，不占 \`spus\` 主页空间吧？”

错！真实底层规则是这样的：InnoDB 规定每个 16KB B+Tree 数据页必须**至少能装下 2 条完整记录**（避免树退化成链表），因此算出一行内联的临界阈值约 **~8KB（在默认 \`DYNAMIC\` 行格式下）**——看看不同大小分别发生什么：

| 单行大小 | 物理存储行为 | 500 款商品占用 16KB 页数 |
| --- | --- | --- |
| **超级大字段（如 50KB HTML）** | 超过 ~8KB 阈值，触发**行溢出（Off-Page）**：\`detail_html\` 搬去溢出页，\`spus\` 主页只留 **20 字节指针** | 主页稍瘦，但读详情跨越多页链 |
| **最隐蔽的 2KB~6KB 中等大字段（本节 5.3KB）** | **没超过 ~8KB，不会溢出！整块 HTML 硬生生内联在 \`spus\` 聚簇页里！** | **1 页 16KB 只能勉强装 2 款商品！500 款竟吃掉 ~250 个页（> 4MB）！** |
| **拆表瘦身后（去掉 \`detail_html\`，每行仅 ~150B）** | \`spus\` 只存 ID、类目、标题、状态、销量等热元数据 | **1 页能塞 ~100 款商品！500 款只占 ~5 个页（~80KB）！** |

想想看发生了什么：**C 端首页刷货架列表时，根本不需要渲染商详页的长 HTML**；可只要 \`detail_html\` 赖在 \`spus\` 表里，扫 500 款商品就要被迫多读几十倍的磁盘页，并把几百个装满 HTML 的无用页全部挤进宝贵的服务器内存（Buffer Pool）！

---

### 2. Buffer Pool 冷热分代机制：为什么胖表还会连累全站缓存命中率？

MySQL 专门拿一块物理内存做缓存池叫 **Buffer Pool**（线上常配服务器内存的 50%~75%）。为了防止偶尔一条后台导出全表扫描把热销商品缓存冲干净，InnoDB 设计了**冷热分代 LRU 链表**：
- **冷区（Old 区，\`innodb_old_blocks_pct = 37\`%）**：刚从磁盘读进来的数据页先放冷区；
- **热区（Young 区，63%）**：在冷区待超过 **1 秒（\`innodb_old_blocks_time = 1000\`）** 再次被访问，才够格晋升进热区。

可如果你的 \`spus\` 热表本身因为塞满 \`detail_html\` 膨胀了 20~30 倍，就算全是热查询，有限的 Buffer Pool 也装不下这么肥的数据页，被迫频繁淘汰磁盘换页，整个数据库 CPU 与磁盘 I/O 一起拉高！

---

### 3. 线上垂直冷热拆表标准四步曲（含 MySQL 8 空间回收坑！）

把高频访问的“热表”与低频大字段“冷表”做 **1 : 1 垂直拆分**：

\`\`\`sql
-- ① 建 1:1 冷表 spu_details（直接拿 spu_id 当主键，点查最快且不再额外浪费 8B 自增 ID）
CREATE TABLE spu_details (
  spu_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  detail_html MEDIUMTEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ② 把老表里的存量详图安全迁入冷表
INSERT INTO spu_details(spu_id, detail_html)
SELECT id, COALESCE(detail_html, '') FROM spus;

-- ③ 从 spus 主表彻底剥离 detail_html 并强制重建聚簇页释放空间！
ALTER TABLE spus DROP COLUMN detail_html, ALGORITHM=COPY;
\`\`\`

**极容易踩坑的一个 MySQL 8 细节**：从 MySQL 8.0.29 开始，普通写 \`ALTER TABLE spus DROP COLUMN detail_html\` 默认会走 **\`ALGORITHM=INSTANT\`**——它只在数据字典里把这列“隐藏打标”，**并不会立刻重写磁盘上原来的 16KB 数据页**，你去查 \`DATA_LENGTH\` 会惊讶地发现表体积纹丝不动！本实验刻意指定 **\`ALGORITHM=COPY\`**（或在业务低峰用 \`OPTIMIZE TABLE spus\`），强制 InnoDB 把去掉 \`detail_html\` 的瘦行重新紧凑排页，立刻见证 \`spus\` 表体积暴瘦 **85%+**！

> **阶段 02 小结与预告**：至此商品发布态（\`spu_drafts\`）和物理存储优化（\`uk_sku_code\`、\`spus/spu_details\` 冷热拆分）全部完成，商城已累计建成 **8 张核心表**！从 **Day 25（阶段 03）** 开始，百万 SKU 与高并发 C 端读流量压过来——我们系统打通**联合索引、覆盖索引/ICP、条码函数索引、JOIN 算法与优化器直方图**！`,
    pitfalls: [
      {
        wrong: '把 5KB 的 `detail_html` 和标题/状态全塞在 `spus` 主表里，还随手写 `SELECT *`。',
        right: '列表高频字段留在 `spus` 热表，长 HTML 拆到 `spu_details`；查询永远按需列举热字段。'
      },
      {
        wrong: '以为只要列类型声明成 `MEDIUMTEXT`，InnoDB 就一定把它存到页外。',
        right: '`DYNAMIC` 行格式下，只要整行没超 ~8KB 阈值，5KB 富文本照样内联在聚簇数据页中把页密度打烂！'
      }
    ],
    comparison: [
      { name: '宽表混存 spus.detail_html', strength: '写入与详情读取只写 1 张表', cost: '几 KB 富文本把热表物理体积打胀 10~30 倍，拖垮货架扫描并冲刷 Buffer Pool' },
      { name: '热表 spus + 冷表 spu_details 垂直拆分', strength: '热表体积暴瘦 85%+ 常驻内存，货架列表毫秒响应', cost: '发品多写 1 张表，商详页按主键多点查 1 次' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · InnoDB Row Formats (DYNAMIC)', note: '官方详解 DYNAMIC 行格式与 20 字节 Off-Page 指针机制', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-row-format.html' },
      { title: 'MySQL 8.4 Manual · Making the Buffer Pool Scan Resistant', note: 'InnoDB Buffer Pool 冷热分代 LRU（Midpoint Insertion）底层原理', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-buffer-pool.html#innodb-buffer-pool-lru-algorithm' }
    ],
    baseSchema: BASE_SCHEMA_AFTER_L07,
    imports: ['strings'],
    example: `\t// 1) 向继承的 spus 表写入 500 款带 5.3KB 富文本详情的商品，先观察瘦身前的物理页膨胀
\tdetailHTML := strings.Repeat("<section class='xhselect-detail'>旗舰声学单元与人体工学参数</section>", 70)
\ttx, _ := db.BeginTx(ctx, nil)
\tsm, _ := tx.PrepareContext(ctx, "INSERT INTO spus(id, backend_cat_id, title, detail_html) VALUES (?, ?, ?, ?)")
\tfor i := 1; i <= 500; i++ {
\t\tif _, err := sm.ExecContext(ctx, i, i%20+1, fmt.Sprintf("小欢甄选旗舰商品 #%d", i), detailHTML); err != nil { return err }
\t}
\t_ = sm.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE spus")

\tvar beforeBytes int64
\t_ = db.QueryRowContext(ctx, "SELECT DATA_LENGTH FROM information_schema.TABLES WHERE TABLE_SCHEMA='lab' AND TABLE_NAME='spus'").Scan(&beforeBytes)

\t// 2) 反过来重构 Day 1 的 spus：新建冷表 spu_details，迁移数据并重建瘦身 spus！
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE spu_details (
\t\t\tspu_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
\t\t\tdetail_html MEDIUMTEXT NOT NULL
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tINSERT INTO spu_details(spu_id, detail_html) SELECT id, COALESCE(detail_html, '') FROM spus;
\t\tALTER TABLE spus DROP COLUMN detail_html, ALGORITHM=COPY;
\t\tCREATE TABLE split_audit (id INT PRIMARY KEY, before_bytes BIGINT NOT NULL, after_bytes BIGINT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE spus, spu_details")

\tvar afterBytes, detailBytes int64
\t_ = db.QueryRowContext(ctx, "SELECT DATA_LENGTH FROM information_schema.TABLES WHERE TABLE_SCHEMA='lab' AND TABLE_NAME='spus'").Scan(&afterBytes)
\t_ = db.QueryRowContext(ctx, "SELECT DATA_LENGTH FROM information_schema.TABLES WHERE TABLE_SCHEMA='lab' AND TABLE_NAME='spu_details'").Scan(&detailBytes)
\t_, _ = db.ExecContext(ctx, "INSERT INTO split_audit VALUES (1, ?, ?)", beforeBytes, afterBytes)

\tfmt.Printf("重构完成 -> spus 拆表前=%d KB | 拆表后热表=%d KB (压缩 %.1f%%) | 冷表 spu_details=%d KB\\n",
\t\tbeforeBytes/1024, afterBytes/1024, (1-float64(afterBytes)/float64(beforeBytes))*100, detailBytes/1024)
\treturn nil`,
    challenge: `\t// 故障复现：Day 1 的 spus 表依然内联了 5.3KB 的 detail_html 富文本详情，500 款商品就膨胀出数 MB 热表页！
\t// 请重构：
\t// 1) 创建冷表 spu_details(spu_id BIGINT UNSIGNED PRIMARY KEY, detail_html MEDIUMTEXT NOT NULL)；
\t// 2) 将 spus.detail_html 迁入 spu_details；
\t// 3) 执行 ALTER TABLE spus DROP COLUMN detail_html, ALGORITHM=COPY 重建聚簇页，并将前后体积存入 split_audit！
\tdetailHTML := strings.Repeat("<section class='xhselect-detail'>旗舰声学单元与人体工学参数</section>", 70)
\ttx, _ := db.BeginTx(ctx, nil)
\tsm, _ := tx.PrepareContext(ctx, "INSERT INTO spus(id, backend_cat_id, title, detail_html) VALUES (?, ?, ?, ?)")
\tfor i := 1; i <= 500; i++ {
\t\tif _, err := sm.ExecContext(ctx, i, i%20+1, fmt.Sprintf("小欢甄选旗舰商品 #%d", i), detailHTML); err != nil { return err }
\t}
\t_ = sm.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE spus")

\tvar beforeBytes int64
\t_ = db.QueryRowContext(ctx, "SELECT DATA_LENGTH FROM information_schema.TABLES WHERE TABLE_SCHEMA='lab' AND TABLE_NAME='spus'").Scan(&beforeBytes)

\t// Bug: 尚未新建 spu_details，也没有从 spus 剥离 detail_html！
\t_, err := db.ExecContext(ctx, "CREATE TABLE split_audit (id INT PRIMARY KEY, before_bytes BIGINT NOT NULL, after_bytes BIGINT NOT NULL) ENGINE=InnoDB")
\tif err != nil { return err }
\t_, _ = db.ExecContext(ctx, "INSERT INTO split_audit VALUES (1, ?, ?)", beforeBytes, beforeBytes)
\tfmt.Printf("当前 spus 未做冷热拆表，物理体积高达 %d KB！\\n", beforeBytes/1024)
\treturn nil`,
    solution: `\tdetailHTML := strings.Repeat("<section class='xhselect-detail'>旗舰声学单元与人体工学参数</section>", 70)
\ttx, _ := db.BeginTx(ctx, nil)
\tsm, _ := tx.PrepareContext(ctx, "INSERT INTO spus(id, backend_cat_id, title, detail_html) VALUES (?, ?, ?, ?)")
\tfor i := 1; i <= 500; i++ {
\t\tif _, err := sm.ExecContext(ctx, i, i%20+1, fmt.Sprintf("小欢甄选旗舰商品 #%d", i), detailHTML); err != nil { return err }
\t}
\t_ = sm.Close()
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE spus")

\tvar beforeBytes int64
\t_ = db.QueryRowContext(ctx, "SELECT DATA_LENGTH FROM information_schema.TABLES WHERE TABLE_SCHEMA='lab' AND TABLE_NAME='spus'").Scan(&beforeBytes)

\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE spu_details (
\t\t\tspu_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
\t\t\tdetail_html MEDIUMTEXT NOT NULL
\t\t) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
\t\tINSERT INTO spu_details(spu_id, detail_html) SELECT id, COALESCE(detail_html, '') FROM spus;
\t\tALTER TABLE spus DROP COLUMN detail_html, ALGORITHM=COPY;
\t\tCREATE TABLE split_audit (id INT PRIMARY KEY, before_bytes BIGINT NOT NULL, after_bytes BIGINT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE spus, spu_details")

\tvar afterBytes int64
\t_ = db.QueryRowContext(ctx, "SELECT DATA_LENGTH FROM information_schema.TABLES WHERE TABLE_SCHEMA='lab' AND TABLE_NAME='spus'").Scan(&afterBytes)
\t_, _ = db.ExecContext(ctx, "INSERT INTO split_audit VALUES (1, ?, ?)", beforeBytes, afterBytes)
\tfmt.Printf("已完成冷热垂直拆分：spus %d KB -> %d KB\\n", beforeBytes/1024, afterBytes/1024)
\treturn nil`,
    verify: `var metaCnt, detailCnt, detailColCnt int
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM spus").Scan(&metaCnt)
err := db.QueryRowContext(ctx, "SELECT COUNT(*) FROM spu_details").Scan(&detailCnt)
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='lab' AND TABLE_NAME='spus' AND COLUMN_NAME='detail_html'").Scan(&detailColCnt)
expect("热表 spus 完整保留 500 款商品元数据且已剥离 detail_html 列", metaCnt == 500 && detailColCnt == 0, fmt.Sprintf("spus=%d detail_cols=%d", metaCnt, detailColCnt))
expect("冷表 spu_details 存在并保存 500 份富文本详情", err == nil && detailCnt == 500, fmt.Sprintf("details=%d err=%v", detailCnt, err))

var joinedLen int
_ = db.QueryRowContext(ctx, "SELECT LENGTH(d.detail_html) FROM spus s JOIN spu_details d ON s.id = d.spu_id WHERE s.id = 42").Scan(&joinedLen)
expect("商详页按主键 JOIN 可完整还原 5KB 图文详情", joinedLen > 4000, fmt.Sprintf("html_bytes=%d", joinedLen))

var beforeBytes, afterBytes int64
_ = db.QueryRowContext(ctx, "SELECT before_bytes, after_bytes FROM split_audit WHERE id = 1").Scan(&beforeBytes, &afterBytes)
expect("热表 spus 物理页体积相比拆表前压缩 85% 以上", beforeBytes > 0 && float64(afterBytes) <= float64(beforeBytes)*0.15, fmt.Sprintf("before=%dKB after=%dKB", beforeBytes/1024, afterBytes/1024))`,
    task: '将 5KB `detail_html` 从 `spus` 剥离并迁入新建冷表 `spu_details(spu_id PRIMARY KEY, detail_html MEDIUMTEXT)`，执行 `ALTER TABLE spus DROP COLUMN detail_html, ALGORITHM=COPY` 并记录 `split_audit`，验证热表 `spus` 物理体积压缩 85% 以上。',
    hints: [
      '先建 `spu_details`，用 `INSERT INTO spu_details(spu_id, detail_html) SELECT id, COALESCE(detail_html, \'\') FROM spus` 迁移数据。',
      '再用 `ALTER TABLE spus DROP COLUMN detail_html, ALGORITHM=COPY` 物理重构主表页并刷新 `ANALYZE TABLE spus`，否则 `INSTANT` 删列不会立刻减小 `DATA_LENGTH`！'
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
