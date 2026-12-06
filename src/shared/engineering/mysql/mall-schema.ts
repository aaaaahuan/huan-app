export const MALL_CORE_TABLES = [
  'spus',
  'skus',
  'categories',
  'category_mappings',
  'shelves',
  'shelf_items',
  'spu_drafts',
  'spu_details',
  'orders',
  'order_items',
  'payment_webhooks',
  'stock_reservations',
  'outbox_events',
  'shelf_cards_read'
] as const;

export type MallCoreTable = (typeof MALL_CORE_TABLES)[number];

const DDL_SPUS_V1 = `CREATE TABLE spus (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  category_id INT UNSIGNED NOT NULL DEFAULT 0,
  title VARCHAR(120) NOT NULL,
  detail_html MEDIUMTEXT NULL,
  status TINYINT UNSIGNED NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;`;

const DDL_SKUS_V1 = `CREATE TABLE skus (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  spu_id BIGINT UNSIGNED NOT NULL,
  sku_code VARCHAR(32) NOT NULL,
  spec_name VARCHAR(64) NOT NULL DEFAULT '',
  price_dec DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  price_cents BIGINT UNSIGNED NOT NULL DEFAULT 0,
  stock INT UNSIGNED NOT NULL DEFAULT 0,
  on_sale TINYINT UNSIGNED NOT NULL DEFAULT 1,
  UNIQUE KEY uk_sku_code (sku_code),
  KEY idx_spu (spu_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;`;

const DDL_CATEGORIES = `CREATE TABLE categories (
  id INT UNSIGNED NOT NULL PRIMARY KEY,
  kind ENUM('backend', 'frontend') NOT NULL,
  name VARCHAR(64) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE category_mappings (
  frontend_id INT UNSIGNED NOT NULL,
  backend_id INT UNSIGNED NOT NULL,
  PRIMARY KEY (frontend_id, backend_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;`;

const DDL_SPUS_V2_CAT = `CREATE TABLE spus (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  backend_cat_id INT UNSIGNED NOT NULL DEFAULT 0,
  title VARCHAR(120) NOT NULL,
  detail_html MEDIUMTEXT NULL,
  status TINYINT UNSIGNED NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;`;

const DDL_SKUS_V2_SPECS = `CREATE TABLE skus (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  spu_id BIGINT UNSIGNED NOT NULL,
  backend_cat_id INT UNSIGNED NOT NULL DEFAULT 0,
  sku_code VARCHAR(32) NOT NULL,
  spec_name VARCHAR(64) NOT NULL DEFAULT '',
  attrs JSON NULL,
  spec_color VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.color'))) VIRTUAL,
  spec_storage VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.storage'))) VIRTUAL,
  price_dec DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  price_cents BIGINT UNSIGNED NOT NULL DEFAULT 0,
  stock INT UNSIGNED NOT NULL DEFAULT 0,
  on_sale TINYINT UNSIGNED NOT NULL DEFAULT 1,
  UNIQUE KEY uk_sku_code (sku_code),
  KEY idx_spu (spu_id),
  KEY idx_cat_specs (backend_cat_id, spec_color, spec_storage)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;`;

const DDL_SHELVES = `CREATE TABLE shelves (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  shelf_code VARCHAR(32) NOT NULL,
  name VARCHAR(64) NOT NULL,
  subtitle VARCHAR(120) NULL,
  visible TINYINT UNSIGNED NOT NULL DEFAULT 1,
  start_at DATETIME NULL,
  end_at DATETIME NULL,
  UNIQUE KEY uk_shelf_code (shelf_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE shelf_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  shelf_id BIGINT UNSIGNED NOT NULL,
  spu_id BIGINT UNSIGNED NOT NULL,
  pin_slot INT UNSIGNED NULL,
  sort_weight INT NOT NULL DEFAULT 0,
  on_sale TINYINT UNSIGNED NOT NULL DEFAULT 1,
  start_at DATETIME NULL,
  end_at DATETIME NULL,
  UNIQUE KEY uk_shelf_spu (shelf_id, spu_id),
  KEY idx_shelf_rank (shelf_id, on_sale, sort_weight, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;`;

const DDL_SPUS_V3_SALES = `CREATE TABLE spus (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  backend_cat_id INT UNSIGNED NOT NULL DEFAULT 0,
  title VARCHAR(120) NOT NULL,
  detail_html MEDIUMTEXT NULL,
  status TINYINT UNSIGNED NOT NULL DEFAULT 1,
  sales_count INT UNSIGNED NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_cat_sales (backend_cat_id, status, sales_count)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;`;

const DDL_SPUS_V4_VERSION = `CREATE TABLE spus (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  backend_cat_id INT UNSIGNED NOT NULL DEFAULT 0,
  title VARCHAR(120) NOT NULL,
  detail_html MEDIUMTEXT NULL,
  status TINYINT UNSIGNED NOT NULL DEFAULT 1,
  sales_count INT UNSIGNED NOT NULL DEFAULT 0,
  published_version INT UNSIGNED NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_cat_sales (backend_cat_id, status, sales_count)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;`;

const DDL_SPU_DRAFTS = `CREATE TABLE spu_drafts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  spu_id BIGINT UNSIGNED NOT NULL,
  base_version INT UNSIGNED NOT NULL,
  draft_title VARCHAR(120) NOT NULL,
  audit_status ENUM('draft', 'pending_audit', 'approved', 'rejected', 'published') NOT NULL DEFAULT 'draft',
  KEY idx_spu_status (spu_id, audit_status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;`;

const DDL_SKUS_V3_DESC = `CREATE TABLE skus (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  spu_id BIGINT UNSIGNED NOT NULL,
  backend_cat_id INT UNSIGNED NOT NULL DEFAULT 0,
  sku_code VARCHAR(32) NOT NULL,
  spec_name VARCHAR(64) NOT NULL DEFAULT '',
  spec_desc VARCHAR(255) NOT NULL DEFAULT '',
  attrs JSON NULL,
  spec_color VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.color'))) VIRTUAL,
  spec_storage VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.storage'))) VIRTUAL,
  price_dec DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  price_cents BIGINT UNSIGNED NOT NULL DEFAULT 0,
  stock INT UNSIGNED NOT NULL DEFAULT 0,
  on_sale TINYINT UNSIGNED NOT NULL DEFAULT 1,
  UNIQUE KEY uk_sku_code (sku_code),
  KEY idx_spu (spu_id),
  KEY idx_cat_specs (backend_cat_id, spec_color, spec_storage)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;`;

const DDL_SPUS_V5_HOT = `CREATE TABLE spus (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  backend_cat_id INT UNSIGNED NOT NULL DEFAULT 0,
  title VARCHAR(120) NOT NULL,
  status TINYINT UNSIGNED NOT NULL DEFAULT 1,
  sales_count INT UNSIGNED NOT NULL DEFAULT 0,
  published_version INT UNSIGNED NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_cat_sales (backend_cat_id, status, sales_count)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE spu_details (
  spu_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  detail_html MEDIUMTEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;`;

const DDL_SKUS_V4_COMPOSITE = `CREATE TABLE skus (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  spu_id BIGINT UNSIGNED NOT NULL,
  backend_cat_id INT UNSIGNED NOT NULL DEFAULT 0,
  sku_code VARCHAR(32) NOT NULL,
  spec_name VARCHAR(64) NOT NULL DEFAULT '',
  spec_desc VARCHAR(255) NOT NULL DEFAULT '',
  attrs JSON NULL,
  spec_color VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.color'))) VIRTUAL,
  spec_storage VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.storage'))) VIRTUAL,
  price_dec DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  price_cents BIGINT UNSIGNED NOT NULL DEFAULT 0,
  stock INT UNSIGNED NOT NULL DEFAULT 0,
  on_sale TINYINT UNSIGNED NOT NULL DEFAULT 1,
  UNIQUE KEY uk_sku_code (sku_code),
  KEY idx_spu (spu_id),
  KEY idx_cat_specs (backend_cat_id, spec_color, spec_storage),
  KEY idx_cat_sale_price (backend_cat_id, on_sale, price_cents)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;`;

const DDL_SKUS_V5_COVERING = `CREATE TABLE skus (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  spu_id BIGINT UNSIGNED NOT NULL,
  backend_cat_id INT UNSIGNED NOT NULL DEFAULT 0,
  sku_code VARCHAR(32) NOT NULL,
  spec_name VARCHAR(64) NOT NULL DEFAULT '',
  spec_desc VARCHAR(255) NOT NULL DEFAULT '',
  attrs JSON NULL,
  spec_color VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.color'))) VIRTUAL,
  spec_storage VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.storage'))) VIRTUAL,
  price_dec DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  price_cents BIGINT UNSIGNED NOT NULL DEFAULT 0,
  stock INT UNSIGNED NOT NULL DEFAULT 0,
  on_sale TINYINT UNSIGNED NOT NULL DEFAULT 1,
  UNIQUE KEY uk_sku_code (sku_code),
  KEY idx_spu (spu_id),
  KEY idx_cat_specs (backend_cat_id, spec_color, spec_storage),
  KEY idx_cat_sale_price_stock (backend_cat_id, on_sale, price_cents, stock)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;`;

const DDL_SKUS_V6_BARCODE = `CREATE TABLE skus (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  spu_id BIGINT UNSIGNED NOT NULL,
  backend_cat_id INT UNSIGNED NOT NULL DEFAULT 0,
  sku_code VARCHAR(32) NOT NULL,
  barcode VARCHAR(20) NOT NULL DEFAULT '',
  brand_code VARCHAR(64) COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  spec_name VARCHAR(64) NOT NULL DEFAULT '',
  spec_desc VARCHAR(255) NOT NULL DEFAULT '',
  attrs JSON NULL,
  spec_color VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.color'))) VIRTUAL,
  spec_storage VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.storage'))) VIRTUAL,
  price_dec DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  price_cents BIGINT UNSIGNED NOT NULL DEFAULT 0,
  stock INT UNSIGNED NOT NULL DEFAULT 0,
  on_sale TINYINT UNSIGNED NOT NULL DEFAULT 1,
  UNIQUE KEY uk_sku_code (sku_code),
  KEY idx_spu (spu_id),
  KEY idx_cat_specs (backend_cat_id, spec_color, spec_storage),
  KEY idx_cat_sale_price_stock (backend_cat_id, on_sale, price_cents, stock),
  KEY idx_barcode (barcode),
  KEY idx_lower_brand ((LOWER(brand_code)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;`;

const DDL_SPUS_V6_FEATURED = `CREATE TABLE spus (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  backend_cat_id INT UNSIGNED NOT NULL DEFAULT 0,
  title VARCHAR(120) NOT NULL,
  status TINYINT UNSIGNED NOT NULL DEFAULT 1,
  is_featured TINYINT UNSIGNED NOT NULL DEFAULT 0,
  sales_count INT UNSIGNED NOT NULL DEFAULT 0,
  published_version INT UNSIGNED NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_cat_sales (backend_cat_id, status, sales_count),
  KEY idx_featured (is_featured)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE spu_details (
  spu_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  detail_html MEDIUMTEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;`;

const DDL_SKUS_V7_INLJ = `CREATE TABLE skus (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  spu_id BIGINT UNSIGNED NOT NULL,
  backend_cat_id INT UNSIGNED NOT NULL DEFAULT 0,
  sku_code VARCHAR(32) NOT NULL,
  barcode VARCHAR(20) NOT NULL DEFAULT '',
  brand_code VARCHAR(64) COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  spec_name VARCHAR(64) NOT NULL DEFAULT '',
  spec_desc VARCHAR(255) NOT NULL DEFAULT '',
  attrs JSON NULL,
  spec_color VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.color'))) VIRTUAL,
  spec_storage VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.storage'))) VIRTUAL,
  price_dec DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  price_cents BIGINT UNSIGNED NOT NULL DEFAULT 0,
  stock INT UNSIGNED NOT NULL DEFAULT 0,
  on_sale TINYINT UNSIGNED NOT NULL DEFAULT 1,
  UNIQUE KEY uk_sku_code (sku_code),
  KEY idx_spu_sale_price (spu_id, on_sale, price_cents),
  KEY idx_cat_specs (backend_cat_id, spec_color, spec_storage),
  KEY idx_cat_sale_price_stock (backend_cat_id, on_sale, price_cents, stock),
  KEY idx_barcode (barcode),
  KEY idx_lower_brand ((LOWER(brand_code)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;`;

const DDL_SKUS_V8_ALERT = `CREATE TABLE skus (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  spu_id BIGINT UNSIGNED NOT NULL,
  backend_cat_id INT UNSIGNED NOT NULL DEFAULT 0,
  sku_code VARCHAR(32) NOT NULL,
  barcode VARCHAR(20) NOT NULL DEFAULT '',
  brand_code VARCHAR(64) COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  spec_name VARCHAR(64) NOT NULL DEFAULT '',
  spec_desc VARCHAR(255) NOT NULL DEFAULT '',
  attrs JSON NULL,
  spec_color VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.color'))) VIRTUAL,
  spec_storage VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.storage'))) VIRTUAL,
  price_dec DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  price_cents BIGINT UNSIGNED NOT NULL DEFAULT 0,
  stock INT UNSIGNED NOT NULL DEFAULT 0,
  on_sale TINYINT UNSIGNED NOT NULL DEFAULT 1,
  alert_level TINYINT UNSIGNED NOT NULL DEFAULT 1,
  warehouse_id TINYINT UNSIGNED NOT NULL DEFAULT 0,
  UNIQUE KEY uk_sku_code (sku_code),
  KEY idx_spu_sale_price (spu_id, on_sale, price_cents),
  KEY idx_cat_specs (backend_cat_id, spec_color, spec_storage),
  KEY idx_cat_sale_price_stock (backend_cat_id, on_sale, price_cents, stock),
  KEY idx_barcode (barcode),
  KEY idx_lower_brand ((LOWER(brand_code))),
  KEY idx_alert_wh (alert_level, warehouse_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;`;

const DDL_ORDERS_V1 = `CREATE TABLE orders (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_no CHAR(36) CHARACTER SET ascii NOT NULL,
  request_id VARCHAR(64) NULL,
  tenant_id INT UNSIGNED NOT NULL DEFAULT 1,
  user_id BIGINT UNSIGNED NOT NULL,
  buyer_email VARCHAR(80) COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  status TINYINT UNSIGNED NOT NULL DEFAULT 0,
  total_cents BIGINT UNSIGNED NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_order_no (order_no),
  KEY idx_user (user_id),
  KEY idx_status (status),
  KEY idx_total (total_cents)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;`;

const DDL_ORDER_ITEMS = `CREATE TABLE order_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_id BIGINT UNSIGNED NOT NULL,
  order_no CHAR(36) CHARACTER SET ascii NOT NULL,
  sku_id BIGINT UNSIGNED NOT NULL,
  spu_title_snap VARCHAR(120) NOT NULL,
  spec_snap VARCHAR(64) NOT NULL DEFAULT '',
  unit_price_cents BIGINT UNSIGNED NOT NULL,
  qty INT UNSIGNED NOT NULL,
  KEY idx_order_id (order_id),
  KEY idx_order_no (order_no)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;`;

const DDL_PAYMENT_WEBHOOKS = `CREATE TABLE payment_webhooks (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  event_id VARCHAR(64) NOT NULL,
  order_no CHAR(36) CHARACTER SET ascii NOT NULL DEFAULT '',
  payload VARCHAR(128) NOT NULL,
  seen_count INT UNSIGNED NOT NULL DEFAULT 1,
  UNIQUE KEY uk_event_id (event_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;`;

const DDL_SKUS_V9_VERSION = `CREATE TABLE skus (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  spu_id BIGINT UNSIGNED NOT NULL,
  backend_cat_id INT UNSIGNED NOT NULL DEFAULT 0,
  sku_code VARCHAR(32) NOT NULL,
  barcode VARCHAR(20) NOT NULL DEFAULT '',
  brand_code VARCHAR(64) COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  spec_name VARCHAR(64) NOT NULL DEFAULT '',
  spec_desc VARCHAR(255) NOT NULL DEFAULT '',
  attrs JSON NULL,
  spec_color VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.color'))) VIRTUAL,
  spec_storage VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.storage'))) VIRTUAL,
  price_dec DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  price_cents BIGINT UNSIGNED NOT NULL DEFAULT 0,
  stock INT UNSIGNED NOT NULL DEFAULT 0,
  on_sale TINYINT UNSIGNED NOT NULL DEFAULT 1,
  alert_level TINYINT UNSIGNED NOT NULL DEFAULT 1,
  warehouse_id TINYINT UNSIGNED NOT NULL DEFAULT 0,
  version INT UNSIGNED NOT NULL DEFAULT 0,
  UNIQUE KEY uk_sku_code (sku_code),
  KEY idx_spu_sale_price (spu_id, on_sale, price_cents),
  KEY idx_cat_specs (backend_cat_id, spec_color, spec_storage),
  KEY idx_cat_sale_price_stock (backend_cat_id, on_sale, price_cents, stock),
  KEY idx_barcode (barcode),
  KEY idx_lower_brand ((LOWER(brand_code))),
  KEY idx_alert_wh (alert_level, warehouse_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;`;

const DDL_SKUS_V10_RESERVED = `CREATE TABLE skus (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  spu_id BIGINT UNSIGNED NOT NULL,
  backend_cat_id INT UNSIGNED NOT NULL DEFAULT 0,
  sku_code VARCHAR(32) NOT NULL,
  barcode VARCHAR(20) NOT NULL DEFAULT '',
  brand_code VARCHAR(64) COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  spec_name VARCHAR(64) NOT NULL DEFAULT '',
  spec_desc VARCHAR(255) NOT NULL DEFAULT '',
  attrs JSON NULL,
  spec_color VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.color'))) VIRTUAL,
  spec_storage VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(attrs, '$.storage'))) VIRTUAL,
  price_dec DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  price_cents BIGINT UNSIGNED NOT NULL DEFAULT 0,
  stock INT UNSIGNED NOT NULL DEFAULT 0,
  reserved_stock INT UNSIGNED NOT NULL DEFAULT 0,
  on_sale TINYINT UNSIGNED NOT NULL DEFAULT 1,
  alert_level TINYINT UNSIGNED NOT NULL DEFAULT 1,
  warehouse_id TINYINT UNSIGNED NOT NULL DEFAULT 0,
  version INT UNSIGNED NOT NULL DEFAULT 0,
  UNIQUE KEY uk_sku_code (sku_code),
  KEY idx_spu_sale_price (spu_id, on_sale, price_cents),
  KEY idx_cat_specs (backend_cat_id, spec_color, spec_storage),
  KEY idx_cat_sale_price_stock (backend_cat_id, on_sale, price_cents, stock),
  KEY idx_barcode (barcode),
  KEY idx_lower_brand ((LOWER(brand_code))),
  KEY idx_alert_wh (alert_level, warehouse_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;`;

const DDL_STOCK_RESERVATIONS = `CREATE TABLE stock_reservations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_no CHAR(36) CHARACTER SET ascii NOT NULL DEFAULT '',
  sku_id BIGINT UNSIGNED NOT NULL,
  qty INT UNSIGNED NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'held',
  expire_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  worker_id INT NOT NULL DEFAULT 0,
  KEY idx_status_id (status, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;`;

const DDL_SPUS_V7_LEGACY_TAG = `CREATE TABLE spus (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  backend_cat_id INT UNSIGNED NOT NULL DEFAULT 0,
  title VARCHAR(120) NOT NULL,
  legacy_tag VARCHAR(32) NOT NULL DEFAULT '常规',
  status TINYINT UNSIGNED NOT NULL DEFAULT 1,
  is_featured TINYINT UNSIGNED NOT NULL DEFAULT 0,
  sales_count INT UNSIGNED NOT NULL DEFAULT 0,
  published_version INT UNSIGNED NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_cat_sales (backend_cat_id, status, sales_count),
  KEY idx_featured (is_featured)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE spu_details (
  spu_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  detail_html MEDIUMTEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;`;

const DDL_SPUS_V8_BADGE = `CREATE TABLE spus (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  backend_cat_id INT UNSIGNED NOT NULL DEFAULT 0,
  title VARCHAR(120) NOT NULL,
  legacy_tag VARCHAR(32) NOT NULL DEFAULT '常规',
  display_badge VARCHAR(32) NULL,
  status TINYINT UNSIGNED NOT NULL DEFAULT 1,
  is_featured TINYINT UNSIGNED NOT NULL DEFAULT 0,
  sales_count INT UNSIGNED NOT NULL DEFAULT 0,
  published_version INT UNSIGNED NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_cat_sales (backend_cat_id, status, sales_count),
  KEY idx_featured (is_featured)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE spu_details (
  spu_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  detail_html MEDIUMTEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;`;

const DDL_CQRS_OUTBOX = `CREATE TABLE outbox_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  aggregate_id BIGINT UNSIGNED NOT NULL,
  topic VARCHAR(64) NOT NULL,
  payload VARCHAR(255) NOT NULL DEFAULT '',
  status VARCHAR(16) NOT NULL DEFAULT 'pending',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_status_id (status, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE shelf_cards_read (
  spu_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  backend_cat_id INT UNSIGNED NOT NULL DEFAULT 0,
  title VARCHAR(120) NOT NULL,
  display_badge VARCHAR(32) NOT NULL DEFAULT '',
  min_price_cents BIGINT UNSIGNED NOT NULL DEFAULT 0,
  total_stock INT UNSIGNED NOT NULL DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;`;

const join = (...parts: string[]) => parts.join('\n\n');

// 每一节启动前自动载入的前序商城累积基线 DDL（与课程演进严格一一对应）
export const BASE_SCHEMA_AFTER_L01 = join(DDL_SPUS_V1, DDL_SKUS_V1);
export const BASE_SCHEMA_AFTER_L02 = join(DDL_CATEGORIES, DDL_SPUS_V2_CAT, DDL_SKUS_V2_SPECS);
export const BASE_SCHEMA_AFTER_L03 = join(BASE_SCHEMA_AFTER_L02, DDL_SHELVES);
export const BASE_SCHEMA_AFTER_L05 = join(DDL_CATEGORIES, DDL_SPUS_V3_SALES, DDL_SKUS_V2_SPECS, DDL_SHELVES);
export const BASE_SCHEMA_AFTER_L06 = join(DDL_CATEGORIES, DDL_SPUS_V4_VERSION, DDL_SPU_DRAFTS, DDL_SKUS_V2_SPECS, DDL_SHELVES);
export const BASE_SCHEMA_AFTER_L07 = join(DDL_CATEGORIES, DDL_SPUS_V4_VERSION, DDL_SPU_DRAFTS, DDL_SKUS_V3_DESC, DDL_SHELVES);
export const BASE_SCHEMA_AFTER_L08 = join(DDL_CATEGORIES, DDL_SPUS_V5_HOT, DDL_SPU_DRAFTS, DDL_SKUS_V3_DESC, DDL_SHELVES);
export const BASE_SCHEMA_AFTER_L09 = join(DDL_CATEGORIES, DDL_SPUS_V5_HOT, DDL_SPU_DRAFTS, DDL_SKUS_V4_COMPOSITE, DDL_SHELVES);
export const BASE_SCHEMA_AFTER_L10 = join(DDL_CATEGORIES, DDL_SPUS_V5_HOT, DDL_SPU_DRAFTS, DDL_SKUS_V5_COVERING, DDL_SHELVES);
export const BASE_SCHEMA_AFTER_L11 = join(DDL_CATEGORIES, DDL_SPUS_V5_HOT, DDL_SPU_DRAFTS, DDL_SKUS_V6_BARCODE, DDL_SHELVES);
export const BASE_SCHEMA_AFTER_L12 = join(DDL_CATEGORIES, DDL_SPUS_V6_FEATURED, DDL_SPU_DRAFTS, DDL_SKUS_V7_INLJ, DDL_SHELVES);
export const BASE_SCHEMA_AFTER_L13 = join(DDL_CATEGORIES, DDL_SPUS_V6_FEATURED, DDL_SPU_DRAFTS, DDL_SKUS_V8_ALERT, DDL_SHELVES);
export const BASE_SCHEMA_AFTER_L14 = join(BASE_SCHEMA_AFTER_L13, DDL_ORDERS_V1);
export const BASE_SCHEMA_AFTER_L15 = join(BASE_SCHEMA_AFTER_L14, DDL_ORDER_ITEMS);
export const BASE_SCHEMA_AFTER_L16 = join(BASE_SCHEMA_AFTER_L15, DDL_PAYMENT_WEBHOOKS);
export const BASE_SCHEMA_AFTER_L20 = join(
  DDL_CATEGORIES, DDL_SPUS_V6_FEATURED, DDL_SPU_DRAFTS, DDL_SKUS_V9_VERSION, DDL_SHELVES,
  DDL_ORDERS_V1, DDL_ORDER_ITEMS, DDL_PAYMENT_WEBHOOKS
);
export const BASE_SCHEMA_AFTER_L21 = join(
  DDL_CATEGORIES, DDL_SPUS_V6_FEATURED, DDL_SPU_DRAFTS, DDL_SKUS_V10_RESERVED, DDL_SHELVES,
  DDL_STOCK_RESERVATIONS, DDL_ORDERS_V1, DDL_ORDER_ITEMS, DDL_PAYMENT_WEBHOOKS
);
export const BASE_SCHEMA_FOR_L28 = join(
  DDL_CATEGORIES, DDL_SPUS_V7_LEGACY_TAG, DDL_SPU_DRAFTS, DDL_SKUS_V10_RESERVED, DDL_SHELVES,
  DDL_STOCK_RESERVATIONS, DDL_ORDERS_V1, DDL_ORDER_ITEMS, DDL_PAYMENT_WEBHOOKS
);
export const BASE_SCHEMA_AFTER_L28 = join(
  DDL_CATEGORIES, DDL_SPUS_V8_BADGE, DDL_SPU_DRAFTS, DDL_SKUS_V10_RESERVED, DDL_SHELVES,
  DDL_STOCK_RESERVATIONS, DDL_ORDERS_V1, DDL_ORDER_ITEMS, DDL_PAYMENT_WEBHOOKS, DDL_CQRS_OUTBOX
);
