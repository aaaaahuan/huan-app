import type { LessonSeed } from '../course';
import { BASE_SCHEMA_AFTER_L28 } from './mall-schema';

export const mysqlModule7Capstone: LessonSeed[] = [
  {
    id: 'db-capstone-order',
    module: '07 · 小欢甄选 终极毕业双实战',
    tag: '毕业实战一 · HTTP 商城服务',
    shortTitle: 'Day 100-A：小欢甄选 HTTP 服务与高并发下单引擎',
    title: '小欢甄选 毕业实战一：完整 Go HTTP 货架与高并发多 SKU 下单引擎',
    minutes: 35,
    kind: '综合实战',
    goal: '把前 6 阶段逐步搭建的 14 张核心表串联成一套完整的 **Go `net/http`「小欢甄选」商城服务**！通过 `GET /shelf` 读宽表与 `POST /orders` 交易引擎，在 24 路乱序并发 + 重复重试下实现 0 死锁、0 超卖、严格幂等、冻结快照与财务四方对账守恒！',
    scenario: {
      title: '【小欢甄选 Day 100 终极考核 A】大促零点同时爆发：货架高并发刷榜 + 弱网重推下单 + 多 SKU 交叉死锁 + 负库存超卖！',
      problem: '今天把前 28 节零散搭建的商品、货架宽表、订单、快照、幂等与发件箱全部组装成真实可运行的 Go HTTP 服务！如果任一环偷工减料（没加 `uk_req` 幂等键、没按 `sku_id` 升序加锁、没加 `FOR UPDATE` 锁定库存），24 并发撞击瞬间就会资损雪崩！',
      impact: '小欢甄选 线上服务必须同时守住五条铁律：① **CQRS 单表查货架**（`GET /shelf` 零 JOIN 读宽表）；② **严格幂等**（`orders.uk_req` 封死并发重推）；③ **死锁免疫**（多 SKU 升序加锁）；④ **防超卖 + 冻结快照**（`order_items` 锁单价不受后续涨价影响）；⑤ **账实四方守恒 + Outbox**（`orders == 扣减库存货值 == order_items 快照总额 == payment_ledger`）！'
    },
    deliverable: {
      inherited: '阶段 01~06 建成的全部 14 张「小欢甄选」核心表（`spus`~`shelf_cards_read`）',
      items: [
        { action: 'index', target: 'ALTER TABLE orders ADD UNIQUE KEY uk_req', detail: '为订单主表正式补上 request_id 唯一幂等约束' },
        { action: 'service', target: 'NewMallHandler (net/http)', detail: '完整 Go HTTP 服务：GET /shelf（读宽表）+ POST /orders（排序加锁 + 快照 + Outbox + 账务）' }
      ],
      serviceOutput: 'NewMallHandler()：可直接在生产跑起来的 Go HTTP 货架浏览与高并发下单服务骨架',
      verificationGoal: '24 路并发乱序请求 0 死锁、0 超卖、严格幂等、商品快照冻结、Outbox 落盘且账务四方守恒',
      mallTables: ['spus', 'skus', 'categories', 'category_mappings', 'shelves', 'shelf_items', 'spu_drafts', 'spu_details', 'orders', 'order_items', 'payment_webhooks', 'stock_reservations', 'outbox_events', 'shelf_cards_read']
    },
    commands: [
      { cmd: 'sort.Slice(items, func(i, j int) bool { return items[i].SKU < items[j].SKU })', desc: '加锁前按 sku_id 升序排序，从数学上消灭 AB-BA 死锁' },
      { cmd: 'ALTER TABLE orders ADD UNIQUE KEY uk_req (request_id)', desc: '为 orders 加上唯一幂等键，配合 INSERT IGNORE 事务抢占' },
      { cmd: 'SELECT k.stock, k.price_cents, s.title FROM skus k JOIN spus s ON s.id=k.spu_id WHERE k.id = ? FOR UPDATE', desc: '按升序锁定 SKU 并读取权威商品标题写入 order_items 快照' }
    ],
    body: `### 承接全部前 28 节积木：把 14 张核心表真正跑成一套可扛并发的 Go HTTP 服务！

前 28 节我们像搭积木一样，一节一节解决实际痛点，攒齐了 **14 张电商核心表**。今天是 **Day 100 毕业实战一**——不讲零散语法，我们直接用标准库 \`net/http\` 写出两个线上级接口（并用 \`httptest\` 发起 **24 路乱序并发 + 重复重推压测**），检验整套架构能否在零资损、零死锁下稳稳扛住！

---

### 1. 两个核心接口的请求全生命周期拆解

1. **读链路：\`GET /shelf\`（直读 CQRS 宽表，零压力）**
   - 直接查第 28 节建成的单表宽表 \`shelf_cards_read\` 返回货架商品列表 JSON，**0 次多表 \`JOIN\`**，把主库宝贵连接与 CPU 全部省给交易链路！

2. **写链路：\`POST /orders\`（5 步守死并发、幂等、超卖、快照与四方守恒）**

| 执行步骤 | 底层依赖表 / 索引 | 对应的核心防线（来自前面哪一节？） |
| --- | --- | --- |
| **① 事务外对 \`Items\` 升序排序** | 内存预处理 \`sort.Slice\` | 无论用户购物车怎么乱序传 \`[2,1,3]\`，统一按 \`sku_id\` 从小到大加锁 → **DAG 灭 AB-BA 死锁**（第 22 节） |
| **② 开启事务 + 抢占唯一幂等键** | \`orders uk_req (request_id)\` | \`INSERT IGNORE INTO orders(...)\` 事务内抢占；\`RowsAffected() == 0\` 说明是重复重推，**直接返回 \`200 OK\`**；若后面库存不足，\`Rollback()\` 会把这条占位单干干净净一起撤销！（第 16 节） |
| **③ 升序逐一锁定 SKU 并冻结快照** | \`skus\` + \`spus\` → \`order_items\` | 用 \`SELECT ... FOR UPDATE\` 锁住并验库存，不足就回滚；充足就扣减 \`skus.stock\`，把此刻的商品标题/规格/单价死死抄进 \`order_items\` 快照（第 15、20 节） |
| **④ 更新总额 + 写账 + 写 Outbox** | \`orders\` + \`payment_ledger\` + \`outbox_events\` | 同一个事务更新 \`orders.total_cents\`、记录流水、插入 \`outbox_events('order.created')\` |
| **⑤ \`Commit()\` 原子提交** | 统一落盘 Redo Log | 保证四方账实 **100% 绝对守恒**：\`orders总额 == 扣减库存货值 == order_items快照总额 == payment_ledger流水\`！（第 23~24、28 节） |`,
    pitfalls: [
      {
        wrong: '先扣完所有 SKU 库存提交事务，再另开事务写订单表、快照和流水。',
        right: '中间一旦崩溃就会出现“库存凭空蒸发却没有订单”的 P0 资损！核心交易表与 Outbox 必须在**同一个 ACID 事务**内提交。'
      },
      {
        wrong: '只在事务外用 `SELECT COUNT(*) FROM orders WHERE request_id = ?` 判重，不给 `request_id` 加 `UNIQUE KEY`。',
        right: '并发重推必定穿透应用层判重！只有物理 `UNIQUE KEY` + 事务内原子抢占占位才能 100% 锁死重复下单。'
      }
    ],
    comparison: [
      { name: '单库事务内强一致下单', strength: '天然 ACID、零对账差异、架构极简', cost: '受单主写入限制，极热单品需前置限流或库存分桶' },
      { name: 'Redis 预扣 + 异步落库', strength: '抗十万级秒杀峰值', cost: '需引入异步对账、回补与幂等消费，复杂度高一个数量级' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · InnoDB Transaction Model & Locking', note: 'InnoDB 事务、行锁与死锁防护综合官方参考', url: 'https://dev.mysql.com/doc/refman/8.4/en/innodb-locking-transaction-model.html' }
    ],
    baseSchema: BASE_SCHEMA_AFTER_L28,
    imports: ['encoding/json', 'net/http', 'net/http/httptest', 'sort', 'strings', 'sync', 'sync/atomic'],
    runtimeOptions: { lockWaitTimeout: 5, innodbDeadlockDetect: true },
    example: `\t// 1) 为继承的 orders 补上唯一幂等键，并初始化商品与货架宽表数据
\t_, err := db.ExecContext(ctx, \`
\t\tALTER TABLE orders ADD UNIQUE KEY uk_req (request_id);
\t\tCREATE TABLE payment_ledger (id BIGINT AUTO_INCREMENT PRIMARY KEY, order_id BIGINT NOT NULL, amount_cents BIGINT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE engine_audit (id INT PRIMARY KEY, deadlocks INT NOT NULL, shelf_http INT NOT NULL) ENGINE=InnoDB;

\t\tINSERT INTO spus(id, backend_cat_id, title, display_badge) VALUES
\t\t\t(1, 102, '小欢甄选降噪耳机', '热卖'),
\t\t\t(2, 102, '小欢甄选机械键盘', '新品'),
\t\t\t(3, 101, '小欢甄选智能手表', '推荐');
\t\tINSERT INTO skus(id, spu_id, backend_cat_id, sku_code, spec_name, price_cents, stock) VALUES
\t\t\t(1, 1, 102, 'SKU-1', '曜石黑', 10000, 8),
\t\t\t(2, 2, 102, 'SKU-2', '茶轴版', 20000, 8),
\t\t\t(3, 3, 101, 'SKU-3', '钛金属', 15000, 8);
\t\tINSERT INTO shelf_cards_read(spu_id, backend_cat_id, title, display_badge, min_price_cents, total_stock) VALUES
\t\t\t(1, 102, '小欢甄选降噪耳机', '热卖', 10000, 8),
\t\t\t(2, 102, '小欢甄选机械键盘', '新品', 20000, 8);
\t\`)
\tif err != nil { return err }

\ttype item struct{ SKU, Qty int }
\ttype orderReq struct {
\t\tRequestID string \`json:"request_id"\`
\t\tItems     []item \`json:"items"\`
\t}

\t// 2) 构建完整 Go HTTP 商城服务（GET /shelf 读宽表 + POST /orders 高并发交易引擎）
\tmux := http.NewServeMux()
\tmux.HandleFunc("/shelf", func(w http.ResponseWriter, r *http.Request) {
\t\trows, err := db.QueryContext(r.Context(), "SELECT spu_id, title, display_badge, min_price_cents FROM shelf_cards_read ORDER BY spu_id")
\t\tif err != nil { http.Error(w, err.Error(), http.StatusInternalServerError); return }
\t\tdefer rows.Close()
\t\ttype card struct { ID int; Title, Badge string; Price int64 }
\t\tvar cards []card
\t\tfor rows.Next() {
\t\t\tvar c card
\t\t\t_ = rows.Scan(&c.ID, &c.Title, &c.Badge, &c.Price)
\t\t\tcards = append(cards, c)
\t\t}
\t\t_ = json.NewEncoder(w).Encode(cards)
\t})

\tmux.HandleFunc("/orders", func(w http.ResponseWriter, r *http.Request) {
\t\tvar rq orderReq
\t\tif err := json.NewDecoder(r.Body).Decode(&rq); err != nil { http.Error(w, err.Error(), http.StatusBadRequest); return }
\t\tordered := append([]item(nil), rq.Items...)
\t\tsort.Slice(ordered, func(i, j int) bool { return ordered[i].SKU < ordered[j].SKU })

\t\ttx, err := db.BeginTx(r.Context(), nil)
\t\tif err != nil { http.Error(w, err.Error(), http.StatusInternalServerError); return }
\t\tdefer tx.Rollback()

\t\tres, err := tx.ExecContext(r.Context(), "INSERT IGNORE INTO orders(order_no, request_id, user_id, status, total_cents) VALUES (?, ?, 1001, 1, 0)", "NO-"+rq.RequestID, rq.RequestID)
\t\tif err != nil { http.Error(w, err.Error(), http.StatusInternalServerError); return }
\t\tif aff, _ := res.RowsAffected(); aff == 0 {
\t\t\tw.WriteHeader(http.StatusOK) // 幂等命中
\t\t\treturn
\t\t}
\t\torderID, _ := res.LastInsertId()

\t\tvar total int64
\t\tfor _, it := range ordered {
\t\t\tvar stock int
\t\t\tvar price int64
\t\t\tvar title, spec string
\t\t\tif err := tx.QueryRowContext(r.Context(), \`
\t\t\t\tSELECT k.stock, k.price_cents, s.title, k.spec_name
\t\t\t\tFROM skus k JOIN spus s ON s.id = k.spu_id
\t\t\t\tWHERE k.id = ? FOR UPDATE
\t\t\t\`, it.SKU).Scan(&stock, &price, &title, &spec); err != nil { http.Error(w, err.Error(), http.StatusInternalServerError); return }
\t\t\tif stock < it.Qty { http.Error(w, "out of stock", http.StatusConflict); return }
\t\t\tif _, err := tx.ExecContext(r.Context(), "UPDATE skus SET stock = stock - ? WHERE id = ?", it.Qty, it.SKU); err != nil { http.Error(w, err.Error(), http.StatusInternalServerError); return }
\t\t\tif _, err := tx.ExecContext(r.Context(), "INSERT INTO order_items(order_id, order_no, sku_id, spu_title_snap, spec_snap, unit_price_cents, qty) VALUES (?, ?, ?, ?, ?, ?, ?)", orderID, "NO-"+rq.RequestID, it.SKU, title, spec, price, it.Qty); err != nil { http.Error(w, err.Error(), http.StatusInternalServerError); return }
\t\t\ttotal += price * int64(it.Qty)
\t\t}
\t\tif _, err := tx.ExecContext(r.Context(), "UPDATE orders SET total_cents = ? WHERE id = ?", total, orderID); err != nil { http.Error(w, err.Error(), http.StatusInternalServerError); return }
\t\tif _, err := tx.ExecContext(r.Context(), "INSERT INTO payment_ledger(order_id, amount_cents) VALUES (?, ?)", orderID, total); err != nil { http.Error(w, err.Error(), http.StatusInternalServerError); return }
\t\tif _, err := tx.ExecContext(r.Context(), "INSERT INTO outbox_events(aggregate_id, topic, status) VALUES (?, 'order.created', 'pending')", orderID); err != nil { http.Error(w, err.Error(), http.StatusInternalServerError); return }
\t\tif err := tx.Commit(); err != nil { http.Error(w, err.Error(), http.StatusInternalServerError); return }
\t\tw.WriteHeader(http.StatusCreated)
\t})

\t// 验证 GET /shelf 读宽表接口
\tshelfRec := httptest.NewRecorder()
\tmux.ServeHTTP(shelfRec, httptest.NewRequest("GET", "/shelf", nil).WithContext(ctx))

\t// 24 路高并发乱序多 SKU 下单 + 重复 request_id 压测
\tvar requests []orderReq
\tfor i := 0; i < 12; i++ {
\t\treqID := fmt.Sprintf("req-%d", i%8)
\t\trequests = append(requests,
\t\t\torderReq{RequestID: reqID, Items: []item{{1, 1}, {2, 1}}},
\t\t\torderReq{RequestID: fmt.Sprintf("rev-%d", i), Items: []item{{2, 1}, {1, 1}, {3, 1}}},
\t\t)
\t}

\tvar deadlocks int64
\tvar wg sync.WaitGroup
\tfor _, r := range requests {
\t\twg.Add(1)
\t\tgo func(rq orderReq) {
\t\t\tdefer wg.Done()
\t\t\tbody, _ := json.Marshal(rq)
\t\t\trec := httptest.NewRecorder()
\t\t\tmux.ServeHTTP(rec, httptest.NewRequest("POST", "/orders", strings.NewReader(string(body))).WithContext(ctx))
\t\t\tif rec.Code >= 500 {
\t\t\t\tfmt.Println("下单异常:", rec.Code, rec.Body.String())
\t\t\t\tatomic.AddInt64(&deadlocks, 1)
\t\t\t}
\t\t}(r)
\t}
\twg.Wait()
\t_, err = db.ExecContext(ctx, "INSERT INTO engine_audit VALUES (1, ?, ?)", deadlocks, shelfRec.Code)
\tfmt.Printf("小欢甄选 HTTP 服务压测完毕 -> GET /shelf=%d | 24 并发下单 5xx/死锁=%d\\n", shelfRec.Code, deadlocks)
\treturn err`,
    challenge: `\t// 故障复现（三重并发危机）：
\t// 1) orders 表尚未加 UNIQUE KEY uk_req (request_id)，靠 SELECT COUNT(*) 判重导致并发重推生成重复订单！
\t// 2) POST /orders 未按 sku 升序排序，[1,2] 与 [2,1,3] 并发必爆 Error 1213 死锁！
\t// 3) 查库存没加 FOR UPDATE 锁检查，高并发直接打穿库存或导致账务对不上！
\t// 请逐一修复全部三处缺陷，使 GET /shelf 返回 200，24 路并发零死锁、零超卖、严格幂等、四方金额 100% 守恒！
\t_, err := db.ExecContext(ctx, \`
\t\tCREATE TABLE payment_ledger (id BIGINT AUTO_INCREMENT PRIMARY KEY, order_id BIGINT NOT NULL, amount_cents BIGINT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE engine_audit (id INT PRIMARY KEY, deadlocks INT NOT NULL, shelf_http INT NOT NULL) ENGINE=InnoDB;

\t\tINSERT INTO spus(id, backend_cat_id, title, display_badge) VALUES
\t\t\t(1, 102, '小欢甄选降噪耳机', '热卖'),
\t\t\t(2, 102, '小欢甄选机械键盘', '新品'),
\t\t\t(3, 101, '小欢甄选智能手表', '推荐');
\t\tINSERT INTO skus(id, spu_id, backend_cat_id, sku_code, spec_name, price_cents, stock) VALUES
\t\t\t(1, 1, 102, 'SKU-1', '曜石黑', 10000, 8),
\t\t\t(2, 2, 102, 'SKU-2', '茶轴版', 20000, 8),
\t\t\t(3, 3, 101, 'SKU-3', '钛金属', 15000, 8);
\t\tINSERT INTO shelf_cards_read(spu_id, backend_cat_id, title, display_badge, min_price_cents, total_stock) VALUES
\t\t\t(1, 102, '小欢甄选降噪耳机', '热卖', 10000, 8),
\t\t\t(2, 102, '小欢甄选机械键盘', '新品', 20000, 8);
\t\`)
\tif err != nil { return err }

\ttype item struct{ SKU, Qty int }
\ttype orderReq struct {
\t\tRequestID string \`json:"request_id"\`
\t\tItems     []item \`json:"items"\`
\t}

\tmux := http.NewServeMux()
\tmux.HandleFunc("/shelf", func(w http.ResponseWriter, r *http.Request) {
\t\trows, err := db.QueryContext(r.Context(), "SELECT spu_id, title, display_badge, min_price_cents FROM shelf_cards_read ORDER BY spu_id")
\t\tif err != nil { http.Error(w, err.Error(), http.StatusInternalServerError); return }
\t\tdefer rows.Close()
\t\ttype card struct { ID int; Title, Badge string; Price int64 }
\t\tvar cards []card
\t\tfor rows.Next() {
\t\t\tvar c card
\t\t\t_ = rows.Scan(&c.ID, &c.Title, &c.Badge, &c.Price)
\t\t\tcards = append(cards, c)
\t\t}
\t\t_ = json.NewEncoder(w).Encode(cards)
\t})

\tmux.HandleFunc("/orders", func(w http.ResponseWriter, r *http.Request) {
\t\tvar rq orderReq
\t\tif err := json.NewDecoder(r.Body).Decode(&rq); err != nil { http.Error(w, err.Error(), http.StatusBadRequest); return }
\t\t// Bug 1: 未对 rq.Items 按 SKU 升序排序！
\t\ttx, err := db.BeginTx(r.Context(), nil)
\t\tif err != nil { http.Error(w, err.Error(), http.StatusInternalServerError); return }
\t\tdefer tx.Rollback()

\t\t// Bug 2: 缺少 uk_req + 原子幂等占位
\t\tvar dup int
\t\t_ = tx.QueryRowContext(r.Context(), "SELECT COUNT(*) FROM orders WHERE request_id = ?", rq.RequestID).Scan(&dup)
\t\tif dup > 0 { w.WriteHeader(http.StatusOK); return }

\t\tvar total int64
\t\tfor _, it := range rq.Items {
\t\t\tvar stock int
\t\t\tvar price int64
\t\t\t// Bug 3: 普通快照读不加 FOR UPDATE，并发超卖 + 乱序 UPDATE 死锁！
\t\t\tif err := tx.QueryRowContext(r.Context(), "SELECT stock, price_cents FROM skus WHERE id = ?", it.SKU).Scan(&stock, &price); err != nil { http.Error(w, err.Error(), http.StatusInternalServerError); return }
\t\t\tif stock < it.Qty { http.Error(w, "out of stock", http.StatusConflict); return }
\t\t\tif _, err := tx.ExecContext(r.Context(), "UPDATE skus SET stock = stock - ? WHERE id = ?", it.Qty, it.SKU); err != nil { http.Error(w, err.Error(), http.StatusInternalServerError); return }
\t\t\ttotal += price * int64(it.Qty)
\t\t}
\t\tres, err := tx.ExecContext(r.Context(), "INSERT INTO orders(order_no, request_id, user_id, status, total_cents) VALUES (?, ?, 1001, 1, ?)", "NO-"+rq.RequestID, rq.RequestID, total)
\t\tif err != nil { http.Error(w, err.Error(), http.StatusInternalServerError); return }
\t\torderID, _ := res.LastInsertId()
\t\tif _, err := tx.ExecContext(r.Context(), "INSERT INTO payment_ledger(order_id, amount_cents) VALUES (?, ?)", orderID, total); err != nil { http.Error(w, err.Error(), http.StatusInternalServerError); return }
\t\tif err := tx.Commit(); err != nil { http.Error(w, err.Error(), http.StatusInternalServerError); return }
\t\tw.WriteHeader(http.StatusCreated)
\t})

\tshelfRec := httptest.NewRecorder()
\tmux.ServeHTTP(shelfRec, httptest.NewRequest("GET", "/shelf", nil).WithContext(ctx))

\tvar requests []orderReq
\tfor i := 0; i < 12; i++ {
\t\treqID := fmt.Sprintf("req-%d", i%8)
\t\trequests = append(requests,
\t\t\torderReq{RequestID: reqID, Items: []item{{1, 1}, {2, 1}}},
\t\t\torderReq{RequestID: fmt.Sprintf("rev-%d", i), Items: []item{{2, 1}, {1, 1}, {3, 1}}},
\t\t)
\t}

\tvar deadlocks int64
\tvar wg sync.WaitGroup
\tfor _, r := range requests {
\t\twg.Add(1)
\t\tgo func(rq orderReq) {
\t\t\tdefer wg.Done()
\t\t\tbody, _ := json.Marshal(rq)
\t\t\trec := httptest.NewRecorder()
\t\t\tmux.ServeHTTP(rec, httptest.NewRequest("POST", "/orders", strings.NewReader(string(body))).WithContext(ctx))
\t\t\tif rec.Code >= 500 {
\t\t\t\tfmt.Println("下单异常:", rec.Code, rec.Body.String())
\t\t\t\tatomic.AddInt64(&deadlocks, 1)
\t\t\t}
\t\t}(r)
\t}
\twg.Wait()
\t_, err = db.ExecContext(ctx, "INSERT INTO engine_audit VALUES (1, ?, ?)", deadlocks, shelfRec.Code)
\tfmt.Printf("当前压测完毕 -> 5xx/死锁=%d（保留 sort 导入供修复使用：%v）\\n", deadlocks, sort.IntsAreSorted([]int{1, 2}))
\treturn err`,
    solution: `\t_, err := db.ExecContext(ctx, \`
\t\tALTER TABLE orders ADD UNIQUE KEY uk_req (request_id);
\t\tCREATE TABLE payment_ledger (id BIGINT AUTO_INCREMENT PRIMARY KEY, order_id BIGINT NOT NULL, amount_cents BIGINT NOT NULL) ENGINE=InnoDB;
\t\tCREATE TABLE engine_audit (id INT PRIMARY KEY, deadlocks INT NOT NULL, shelf_http INT NOT NULL) ENGINE=InnoDB;

\t\tINSERT INTO spus(id, backend_cat_id, title, display_badge) VALUES
\t\t\t(1, 102, '小欢甄选降噪耳机', '热卖'),
\t\t\t(2, 102, '小欢甄选机械键盘', '新品'),
\t\t\t(3, 101, '小欢甄选智能手表', '推荐');
\t\tINSERT INTO skus(id, spu_id, backend_cat_id, sku_code, spec_name, price_cents, stock) VALUES
\t\t\t(1, 1, 102, 'SKU-1', '曜石黑', 10000, 8),
\t\t\t(2, 2, 102, 'SKU-2', '茶轴版', 20000, 8),
\t\t\t(3, 3, 101, 'SKU-3', '钛金属', 15000, 8);
\t\tINSERT INTO shelf_cards_read(spu_id, backend_cat_id, title, display_badge, min_price_cents, total_stock) VALUES
\t\t\t(1, 102, '小欢甄选降噪耳机', '热卖', 10000, 8),
\t\t\t(2, 102, '小欢甄选机械键盘', '新品', 20000, 8);
\t\`)
\tif err != nil { return err }

\ttype item struct{ SKU, Qty int }
\ttype orderReq struct {
\t\tRequestID string \`json:"request_id"\`
\t\tItems     []item \`json:"items"\`
\t}

\tmux := http.NewServeMux()
\tmux.HandleFunc("/shelf", func(w http.ResponseWriter, r *http.Request) {
\t\trows, err := db.QueryContext(r.Context(), "SELECT spu_id, title, display_badge, min_price_cents FROM shelf_cards_read ORDER BY spu_id")
\t\tif err != nil { http.Error(w, err.Error(), http.StatusInternalServerError); return }
\t\tdefer rows.Close()
\t\ttype card struct { ID int; Title, Badge string; Price int64 }
\t\tvar cards []card
\t\tfor rows.Next() {
\t\t\tvar c card
\t\t\t_ = rows.Scan(&c.ID, &c.Title, &c.Badge, &c.Price)
\t\t\tcards = append(cards, c)
\t\t}
\t\t_ = json.NewEncoder(w).Encode(cards)
\t})

\tmux.HandleFunc("/orders", func(w http.ResponseWriter, r *http.Request) {
\t\tvar rq orderReq
\t\tif err := json.NewDecoder(r.Body).Decode(&rq); err != nil { http.Error(w, err.Error(), http.StatusBadRequest); return }
\t\tordered := append([]item(nil), rq.Items...)
\t\tsort.Slice(ordered, func(i, j int) bool { return ordered[i].SKU < ordered[j].SKU })

\t\ttx, err := db.BeginTx(r.Context(), nil)
\t\tif err != nil { http.Error(w, err.Error(), http.StatusInternalServerError); return }
\t\tdefer tx.Rollback()

\t\tres, err := tx.ExecContext(r.Context(), "INSERT IGNORE INTO orders(order_no, request_id, user_id, status, total_cents) VALUES (?, ?, 1001, 1, 0)", "NO-"+rq.RequestID, rq.RequestID)
\t\tif err != nil { http.Error(w, err.Error(), http.StatusInternalServerError); return }
\t\tif aff, _ := res.RowsAffected(); aff == 0 {
\t\t\tw.WriteHeader(http.StatusOK)
\t\t\treturn
\t\t}
\t\torderID, _ := res.LastInsertId()

\t\tvar total int64
\t\tfor _, it := range ordered {
\t\t\tvar stock int
\t\t\tvar price int64
\t\t\tvar title, spec string
\t\t\tif err := tx.QueryRowContext(r.Context(), \`
\t\t\t\tSELECT k.stock, k.price_cents, s.title, k.spec_name
\t\t\t\tFROM skus k JOIN spus s ON s.id = k.spu_id
\t\t\t\tWHERE k.id = ? FOR UPDATE
\t\t\t\`, it.SKU).Scan(&stock, &price, &title, &spec); err != nil { http.Error(w, err.Error(), http.StatusInternalServerError); return }
\t\t\tif stock < it.Qty { http.Error(w, "out of stock", http.StatusConflict); return }
\t\t\tif _, err := tx.ExecContext(r.Context(), "UPDATE skus SET stock = stock - ? WHERE id = ?", it.Qty, it.SKU); err != nil { http.Error(w, err.Error(), http.StatusInternalServerError); return }
\t\t\tif _, err := tx.ExecContext(r.Context(), "INSERT INTO order_items(order_id, order_no, sku_id, spu_title_snap, spec_snap, unit_price_cents, qty) VALUES (?, ?, ?, ?, ?, ?, ?)", orderID, "NO-"+rq.RequestID, it.SKU, title, spec, price, it.Qty); err != nil { http.Error(w, err.Error(), http.StatusInternalServerError); return }
\t\t\ttotal += price * int64(it.Qty)
\t\t}
\t\tif _, err := tx.ExecContext(r.Context(), "UPDATE orders SET total_cents = ? WHERE id = ?", total, orderID); err != nil { http.Error(w, err.Error(), http.StatusInternalServerError); return }
\t\tif _, err := tx.ExecContext(r.Context(), "INSERT INTO payment_ledger(order_id, amount_cents) VALUES (?, ?)", orderID, total); err != nil { http.Error(w, err.Error(), http.StatusInternalServerError); return }
\t\tif _, err := tx.ExecContext(r.Context(), "INSERT INTO outbox_events(aggregate_id, topic, status) VALUES (?, 'order.created', 'pending')", orderID); err != nil { http.Error(w, err.Error(), http.StatusInternalServerError); return }
\t\tif err := tx.Commit(); err != nil { http.Error(w, err.Error(), http.StatusInternalServerError); return }
\t\tw.WriteHeader(http.StatusCreated)
\t})

\tshelfRec := httptest.NewRecorder()
\tmux.ServeHTTP(shelfRec, httptest.NewRequest("GET", "/shelf", nil).WithContext(ctx))

\tvar requests []orderReq
\tfor i := 0; i < 12; i++ {
\t\treqID := fmt.Sprintf("req-%d", i%8)
\t\trequests = append(requests,
\t\t\torderReq{RequestID: reqID, Items: []item{{1, 1}, {2, 1}}},
\t\t\torderReq{RequestID: fmt.Sprintf("rev-%d", i), Items: []item{{2, 1}, {1, 1}, {3, 1}}},
\t\t)
\t}

\tvar deadlocks int64
\tvar wg sync.WaitGroup
\tfor _, r := range requests {
\t\twg.Add(1)
\t\tgo func(rq orderReq) {
\t\t\tdefer wg.Done()
\t\t\tbody, _ := json.Marshal(rq)
\t\t\trec := httptest.NewRecorder()
\t\t\tmux.ServeHTTP(rec, httptest.NewRequest("POST", "/orders", strings.NewReader(string(body))).WithContext(ctx))
\t\t\tif rec.Code >= 500 { atomic.AddInt64(&deadlocks, 1) }
\t\t}(r)
\t}
\twg.Wait()
\t_, err = db.ExecContext(ctx, "INSERT INTO engine_audit VALUES (1, ?, ?)", deadlocks, shelfRec.Code)
\tfmt.Printf("修复完成：GET /shelf=%d | 24 路并发 5xx/死锁=%d\\n", shelfRec.Code, deadlocks)
\treturn err`,
    verify: `var deadlocks, shelfHTTP, minStock, orderCnt, distinctReq, itemCnt, outboxCnt int
var orderSum, ledgerSum, itemSum, remStockVal int64
_ = db.QueryRowContext(ctx, "SELECT deadlocks, shelf_http FROM engine_audit WHERE id = 1").Scan(&deadlocks, &shelfHTTP)
_ = db.QueryRowContext(ctx, "SELECT MIN(stock), SUM(stock * price_cents) FROM skus").Scan(&minStock, &remStockVal)
_ = db.QueryRowContext(ctx, "SELECT COUNT(*), COUNT(DISTINCT request_id), COALESCE(SUM(total_cents), 0) FROM orders").Scan(&orderCnt, &distinctReq, &orderSum)
_ = db.QueryRowContext(ctx, "SELECT COUNT(*), COALESCE(SUM(unit_price_cents * qty), 0) FROM order_items").Scan(&itemCnt, &itemSum)
_ = db.QueryRowContext(ctx, "SELECT COALESCE(SUM(amount_cents), 0) FROM payment_ledger").Scan(&ledgerSum)
_ = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM outbox_events WHERE topic = 'order.created'").Scan(&outboxCnt)

const initStockVal int64 = 8*10000 + 8*20000 + 8*15000 // 360000 分
soldStockVal := initStockVal - remStockVal
expect("CQRS 读宽表接口 GET /shelf 正常返回 200 且 24 并发下单 0 死锁", shelfHTTP == 200 && deadlocks == 0, fmt.Sprintf("shelf_http=%d deadlocks=%d", shelfHTTP, deadlocks))
expect("全部 SKU 库存 >= 0（严格零超卖）", minStock >= 0, fmt.Sprintf("min_stock=%d", minStock))
expect("orders 按 request_id 严格幂等去重且生成冻结 order_items 快照与 outbox 事件", orderCnt >= 6 && orderCnt == distinctReq && itemCnt > 0 && outboxCnt == orderCnt, fmt.Sprintf("orders=%d distinct_req=%d items=%d outbox=%d", orderCnt, distinctReq, itemCnt, outboxCnt))
expect("财务四方对账 100% 守恒（orders == 扣减库存货值 == order_items 快照总额 == payment_ledger）", orderSum > 0 && orderSum == soldStockVal && orderSum == itemSum && orderSum == ledgerSum, fmt.Sprintf("orders=%d sold=%d items=%d ledger=%d", orderSum, soldStockVal, itemSum, ledgerSum))`,
    task: '修复完整 Go HTTP 商城服务的三大并发漏洞：① 执行 `ALTER TABLE orders ADD UNIQUE KEY uk_req (request_id)` 配合 `INSERT IGNORE` 原子判重；② 下单加锁前用 `sort.Slice` 按 `sku` 升序排序；③ 使用 `SELECT ... FOR UPDATE` 锁定 SKU 并落盘 `order_items` 快照与 `outbox_events`，实现 0 死锁、0 超卖、严格幂等与财务四方守恒。',
    hints: [
      '先给 `orders` 加上 `ADD UNIQUE KEY uk_req (request_id)`，在事务最开头用 `INSERT IGNORE INTO orders(order_no, request_id, user_id, status, total_cents) VALUES (?, ?, 1001, 1, 0)` 抢占幂等键。',
      '用 `sort.Slice(ordered, ...)` 排序后，再逐一执行 `SELECT ... FOR UPDATE`、扣库存、写入 `order_items` 快照，以及写 `payment_ledger` 与 `outbox_events`。',
      '本关已自动引入 `"strings"` 与 `"sort"` 标准库，可用 `strings.NewReader(string(body))` 构造 HTTP 请求体，并用 `sort.Slice` 对 `rq.Items` 升序加锁。'
    ],
    question: '在事务最开头用 `INSERT IGNORE INTO orders(order_no, request_id, ...) VALUES (?, ?, ...)` 抢占幂等键，若后续步骤发现库存不足执行 `tx.Rollback()`，会发生什么？',
    options: [
      '订单占位行依然留在表里，以后永远无法再用该 `request_id`',
      '整个事务回滚，订单占位行随 Undo Log 一起撤销，数据保持干净无脏占位',
      '会直接触发死锁报错 1213',
      '库存会被扣成负数'
    ],
    answer: 1,
    explanation: '同事务内抢占幂等键的美妙之处在于：如果库存不足或校验失败，事务回滚会把占位行一并清除；一旦提交成功，唯一索引就永久封死了后续重复请求！',
    source: 'MySQL 8.4 Reference Manual - InnoDB Locking & Transactions'
  },
  {
    id: 'db-capstone-tuning',
    module: '07 · 小欢甄选 终极毕业双实战',
    tag: '毕业实战二 · 慢 SQL 调优 & 全图交付',
    shortTitle: 'Day 100-B：1.5 万行订单调优与 14 表架构交付',
    title: '小欢甄选 毕业实战二：1.5 万行 orders 慢 SQL 端到端调优 & 生产架构总交付',
    minutes: 30,
    kind: '综合实战',
    goal: '综合运用联合覆盖索引、MySQL 8 函数索引、Keyset 游标分页与 `ANALYZE TABLE`，直接把小欢甄选继承的 `orders` 大表（15,000 行）两条全表扫 + filesort 慢查询端到端调优至毫秒级精准命中，并收官交付完整 14 表架构与自有服务器 `my.cnf` 基线！',
    scenario: {
      title: '【小欢甄选 Day 100 终极考核 B】大促商户订单中心 P99 飙到 2.5 秒，`orders` 表 CPU 持续 95%！',
      problem: '商城订单量涨到 15,000+ 行后，`orders` 上两条高频后台检索全部亮红灯：① 商户按 `tenant_id + status` 倒序翻页查订单金额与时间（全表扫 + filesort + `OFFSET 200`）；② 客服按忽略大小写的买家邮箱精确搜单（`LOWER(buyer_email)` 全表扫）！',
      impact: '这是整门课的收官大考：把你在第 1 到第 29 节积累的「`EXPLAIN ANALYZE` 定位 → 覆盖联合索引消回表/消排序 → Keyset 灭深分页 → 函数索引治表达式失效 → `ANALYZE TABLE` 校准」全套功力落地到真实 `orders` 表！'
    },
    deliverable: {
      inherited: '阶段 01~06 建成的全部 14 张「小欢甄选」核心表（直接调优生产 `orders` 大表）',
      items: [
        { action: 'index', target: 'orders idx_list_cover & idx_lower_email', detail: '添加覆盖联合索引 (tenant_id, status, id, total_cents, created_at) 与函数索引 ((LOWER(buyer_email)))' },
        { action: 'service', target: 'listTenantOrdersCursor & findByEmail', detail: 'Go 服务：Keyset 游标替代 OFFSET，刷新统计信息完成压测交付' }
      ],
      serviceOutput: 'OrderService.ListTenantOrdersCursor() + 完整 14 表生产 DDL 与自有服务器 my.cnf 交付清单',
      verificationGoal: 'Q1 命中 Covering index 且无 Sort/offset/Table scan；Q2 命中函数索引且无 Table scan',
      mallTables: ['spus', 'skus', 'categories', 'category_mappings', 'shelves', 'shelf_items', 'spu_drafts', 'spu_details', 'orders', 'order_items', 'payment_webhooks', 'stock_reservations', 'outbox_events', 'shelf_cards_read']
    },
    commands: [
      { cmd: 'ALTER TABLE orders ADD KEY idx_list_cover (tenant_id, status, id, total_cents, created_at)', desc: '多维等值 + 排序主键 + 覆盖列，一箭三雕（定位 + 消排序 + 零回表）' },
      { cmd: 'ALTER TABLE orders ADD KEY idx_lower_email ((LOWER(buyer_email)))', desc: 'MySQL 8 函数索引根治大小写不敏感检索全表扫' },
      { cmd: 'WHERE tenant_id = 7 AND status = 2 AND id < 14000 ORDER BY id DESC LIMIT 20', desc: '用 Keyset 游标替代 OFFSET 深分页' }
    ],
    body: `### 毕业大考：把全套慢 SQL 诊断工具打在 1.5 万行 \`orders\` 生产大表上！

毕业实战二直面线上最真实的性能救火场景：订单涨到 **15,000+ 行** 后，商户端与客服后台的两条核心查询同时亮起红灯——先看诊断思路，再看为什么这两把索引与游标改写能一招见效！

---

### 1. 两条线上慢 SQL 的诊断五步法（通用排查模板）

| 慢查询痛点 | 病因诊断（\`EXPLAIN FORMAT=TREE\`） | 精准手术方案 | 为什么一招根治？ |
| --- | --- | --- | --- |
| **Q1：商户翻订单第 11 页**<br>\`WHERE tenant_id=7 AND status=2 ORDER BY id DESC LIMIT 20 OFFSET 200\` | \`Table scan\` + \`Sort\` + \`OFFSET\`：全表扫完 1.5 万行再排序，顺便扔掉前 200 条！ | ① 加覆盖联合索引 **\`(tenant_id, status, id, total_cents, created_at)\`**；<br>② 改成游标 **\`id < 14000 ORDER BY id DESC LIMIT 20\`** | 等值列 \`tenant_id, status\` 精准收缩范围；\`id\` 天然有序消灭 \`Sort\` 且游标直飞起点消灭 \`OFFSET\`；末尾带上 \`total_cents, created_at\` 实现 **\`Covering index\` 零回表**！ |
| **Q2：客服按忽略大小写邮箱找单**<br>\`WHERE LOWER(buyer_email) = 'vip42@huan.dev'\` | 索引列套 \`LOWER()\` 函数导致索引失效，触发全表扫 15,000 行！ | 加 MySQL 8 函数索引 **\`((LOWER(buyer_email)))\`** | B+Tree 目录直接存好全小写邮箱，二分查找精准直达那 **1 行**！ |

**最后别忘第 5 步**：大批灌入或修改索引后执行一次 **\`ANALYZE TABLE orders\`** 刷新统计信息，再跑 \`EXPLAIN ANALYZE\` 验证战果！

---

### 2. 毕业总交付：小欢甄选 14 表架构演进全景 + 生产 \`my.cnf\` 基线

恭喜你一步步亲手建成了「小欢甄选货架商城」的完整数据底座与 Go 服务核心！回顾这 **14 张表**在你手里如何根据实际业务瓶颈一步步长成：

| 电商子域 | 最终交付核心表 | 实战演进与解决的生产问题 |
| --- | --- | --- |
| **① 商品与类目属性域** | \`spus\`、\`skus\`、\`categories\`、\`category_mappings\`、\`spu_drafts\`、\`spu_details\` | Day 1 建 \`spus/skus\` → Day 2 增前后台类目与 \`VIRTUAL\` 生成列 → Day 12~16 回头拆出 \`spu_drafts\` 状态机与 \`spu_details\` 冷表瘦身 85%+ |
| **② 货架与陈列编排域** | \`shelves\`、\`shelf_items\`、\`shelf_cards_read\` | Day 3 建坑位定时编排 → Day 53 治 Write Skew → Day 84~92 治 Keyset/N+1 并演进 CQRS 单表读宽表 |
| **③ 交易、快照与支付域** | \`orders\`、\`order_items\`、\`payment_webhooks\` | Day 45 告别 UUID 页分裂建 \`orders\` → Day 47~49 冻结 \`order_items\` 快照 + \`payment_webhooks\` 幂等 → Day 100 全链路调优 |
| **④ 库存预占与事件域** | \`stock_reservations\`、\`outbox_events\` | Day 60~65 乐观锁 CAS、\`SKIP LOCKED\` 超时回补与升序防死锁 → Day 92~100 Outbox 可靠投影 |

**自有 Linux 服务器（16GB 内存 + NVMe SSD）\`/etc/mysql/my.cnf\` 生产起手基线（每一项都能说出为什么！）：**
\`\`\`ini
[mysqld]
# 1. 内存与 I/O（~60% 物理内存给 Buffer Pool；O_DIRECT 消双重缓存；适配 SSD 高并发刷脏）
innodb_buffer_pool_size = 10G
innodb_buffer_pool_instances = 8
innodb_flush_method = O_DIRECT
innodb_io_capacity = 2000
innodb_io_capacity_max = 6000

# 2. 双 1 强持久与崩溃安全（Redo + Doublewrite 防掉电半页撕裂，Undo 自动收缩防磁盘膨胀）
innodb_flush_log_at_trx_commit = 1
sync_binlog = 1
innodb_redo_log_capacity = 2G
innodb_doublewrite = ON
innodb_undo_log_truncate = ON

# 3. 并发保护、连接防半开与慢查询审计（配 Go MaxOpenConns=32 & systemd LimitNOFILE=65535）
max_connections = 800
wait_timeout = 300
innodb_lock_wait_timeout = 5
slow_query_log = ON
long_query_time = 0.2
log_queries_not_using_indexes = OFF
\`\`\`
*(至此全课程 30 节圆满收官！你现在可以直接把这套 14 表 DDL、\`my.cnf\` 基线与 Go 服务骨架搬到自己的 Docker / 自有服务器上继续拓展功能。)*`,
    pitfalls: [
      {
        wrong: '在 `orders` 上给 `tenant_id`、`status`、`created_at` 分别建 3 个单列索引。',
        right: 'MySQL 很少同时合并多个单列索引（Index Merge 代价高且不稳），应针对高频组合查询建精准联合覆盖索引！'
      },
      {
        wrong: '调优完只看 `EXPLAIN` 预估行数，不核对改写后 SQL 返回的数据是否一致。',
        right: '任何性能优化都必须同时通过「结果正确性验收」和「执行计划验收」！'
      }
    ],
    comparison: [
      { name: '调优前（缺联合索引 + OFFSET + 函数扫）', strength: '写入零索引维护', cost: '每次全表扫 15,000 行 + filesort + 全量回表，并发即崩' },
      { name: '调优后（覆盖联合索引 + Keyset + 函数索引）', strength: 'Q1 覆盖范围扫描 ~20 行零排序零回表；Q2 函数索引精准点查 1 行', cost: '仅增 2 棵紧凑索引，写入成本极低' }
    ],
    references: [
      { title: 'MySQL 8.4 Manual · Optimizing SELECT Statements', note: '官方查询与索引系统调优总纲', url: 'https://dev.mysql.com/doc/refman/8.4/en/select-optimization.html' }
    ],
    baseSchema: BASE_SCHEMA_AFTER_L28,
    imports: ['strings'],
    example: `\t// 1) 为继承的 orders 大表补齐覆盖联合索引与买家邮箱函数索引
\t_, err := db.ExecContext(ctx, \`
\t\tALTER TABLE orders
\t\t\tADD KEY idx_list_cover (tenant_id, status, id, total_cents, created_at),
\t\t\tADD KEY idx_lower_email ((LOWER(buyer_email)));
\t\tCREATE TABLE tuning_audit (name VARCHAR(16) PRIMARY KEY, plan TEXT NOT NULL, row_cnt INT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tconst total = 15000
\tfor s := 0; s < total; s += 250 {
\t\tph := strings.TrimSuffix(strings.Repeat("(?,?,?,?,?,?,?,?),", 250), ",")
\t\targs := make([]any, 0, 2000)
\t\tfor i := s + 1; i <= s+250; i++ {
\t\t\temail := fmt.Sprintf("Buyer%d@Shop.COM", i)
\t\t\tif i == 12345 { email = "Vip77@Shop.COM" }
\t\t\targs = append(args, fmt.Sprintf("ORD-T-%06d", i), fmt.Sprintf("req-t-%d", i), i%20+1, i%500+1, email, i%4, 1000+i%900, "2026-10-15 12:00:00")
\t\t}
\t\tif _, err := tx.ExecContext(ctx, "INSERT INTO orders(order_no, request_id, tenant_id, user_id, buyer_email, status, total_cents, created_at) VALUES "+ph, args...); err != nil { _ = tx.Rollback(); return err }
\t}
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE orders")

\tq1 := "SELECT id, total_cents, created_at FROM orders WHERE tenant_id = 7 AND status = 2 AND id < 14000 ORDER BY id DESC LIMIT 20"
\tq2 := "SELECT id, tenant_id, total_cents FROM orders WHERE LOWER(buyer_email) = 'vip77@shop.com'"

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
    challenge: `\t// 故障复现：15,000 行商城 orders 大表缺少商户分页覆盖索引与邮箱函数索引，
\t// 且 Q1 使用了低效的 OFFSET 200，Q2 使用了 LOWER(buyer_email) 导致全表扫！
\t// 请综合运用：
\t// 1) 为 orders 添加 idx_list_cover (tenant_id, status, id, total_cents, created_at) 与函数索引 ((LOWER(buyer_email)))；
\t// 2) 将 q1 改写为 Keyset 游标分页（WHERE tenant_id = 7 AND status = 2 AND id < 14000 ORDER BY id DESC LIMIT 20）；
\t// 3) 刷新统计信息 ANALYZE TABLE orders 并通过全部执行计划与结果验收！
\t_, err := db.ExecContext(ctx, "CREATE TABLE tuning_audit (name VARCHAR(16) PRIMARY KEY, plan TEXT NOT NULL, row_cnt INT NOT NULL) ENGINE=InnoDB")
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tconst total = 15000
\tfor s := 0; s < total; s += 250 {
\t\tph := strings.TrimSuffix(strings.Repeat("(?,?,?,?,?,?,?,?),", 250), ",")
\t\targs := make([]any, 0, 2000)
\t\tfor i := s + 1; i <= s+250; i++ {
\t\t\temail := fmt.Sprintf("Buyer%d@Shop.COM", i)
\t\t\tif i == 12345 { email = "Vip77@Shop.COM" }
\t\t\targs = append(args, fmt.Sprintf("ORD-T-%06d", i), fmt.Sprintf("req-t-%d", i), i%20+1, i%500+1, email, i%4, 1000+i%900, "2026-10-15 12:00:00")
\t\t}
\t\tif _, err := tx.ExecContext(ctx, "INSERT INTO orders(order_no, request_id, tenant_id, user_id, buyer_email, status, total_cents, created_at) VALUES "+ph, args...); err != nil { _ = tx.Rollback(); return err }
\t}
\tif err := tx.Commit(); err != nil { return err }

\t// Bug: 缺索引 + OFFSET 深分页 + 函数全表扫
\tq1 := "SELECT id, total_cents, created_at FROM orders WHERE tenant_id = 7 AND status = 2 ORDER BY id DESC LIMIT 20 OFFSET 200"
\tq2 := "SELECT id, tenant_id, total_cents FROM orders WHERE LOWER(buyer_email) = 'vip77@shop.com'"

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
\t\tALTER TABLE orders
\t\t\tADD KEY idx_list_cover (tenant_id, status, id, total_cents, created_at),
\t\t\tADD KEY idx_lower_email ((LOWER(buyer_email)));
\t\tCREATE TABLE tuning_audit (name VARCHAR(16) PRIMARY KEY, plan TEXT NOT NULL, row_cnt INT NOT NULL) ENGINE=InnoDB;
\t\`)
\tif err != nil { return err }

\ttx, _ := db.BeginTx(ctx, nil)
\tconst total = 15000
\tfor s := 0; s < total; s += 250 {
\t\tph := strings.TrimSuffix(strings.Repeat("(?,?,?,?,?,?,?,?),", 250), ",")
\t\targs := make([]any, 0, 2000)
\t\tfor i := s + 1; i <= s+250; i++ {
\t\t\temail := fmt.Sprintf("Buyer%d@Shop.COM", i)
\t\t\tif i == 12345 { email = "Vip77@Shop.COM" }
\t\t\targs = append(args, fmt.Sprintf("ORD-T-%06d", i), fmt.Sprintf("req-t-%d", i), i%20+1, i%500+1, email, i%4, 1000+i%900, "2026-10-15 12:00:00")
\t\t}
\t\tif _, err := tx.ExecContext(ctx, "INSERT INTO orders(order_no, request_id, tenant_id, user_id, buyer_email, status, total_cents, created_at) VALUES "+ph, args...); err != nil { _ = tx.Rollback(); return err }
\t}
\tif err := tx.Commit(); err != nil { return err }
\t_, _ = db.ExecContext(ctx, "ANALYZE TABLE orders")

\tq1 := "SELECT id, total_cents, created_at FROM orders WHERE tenant_id = 7 AND status = 2 AND id < 14000 ORDER BY id DESC LIMIT 20"
\tq2 := "SELECT id, tenant_id, total_cents FROM orders WHERE LOWER(buyer_email) = 'vip77@shop.com'"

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
    task: '综合调优 15,000 行 `orders` 大表：添加覆盖联合索引 `(tenant_id, status, id, total_cents, created_at)` 与函数索引 `((LOWER(buyer_email)))`，将 Q1 改为 Keyset 游标分页并执行 `ANALYZE TABLE orders`，使 Q1 命中 Covering Index（零排序零 offset）、Q2 命中函数索引。',
    hints: [
      '执行 `ALTER TABLE orders ADD KEY idx_list_cover (tenant_id, status, id, total_cents, created_at), ADD KEY idx_lower_email ((LOWER(buyer_email)))`。',
      '将 `q1` 改为 `SELECT id, total_cents, created_at FROM orders WHERE tenant_id = 7 AND status = 2 AND id < 14000 ORDER BY id DESC LIMIT 20`，查询前跑一次 `ANALYZE TABLE orders`。'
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
