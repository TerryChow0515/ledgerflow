-- 智帳通 LedgerFlow PostgreSQL Schema (Phase 1 + v1.1 非破壞性前瞻結構)
-- 所有金額以 BIGINT (cents 分/仙) 儲存，所有時間以 TIMESTAMPTZ 儲存。

-- 1. 帳戶表（複式五類帳戶：資產、負債、支出、收入、權益校準）
CREATE TABLE IF NOT EXISTS accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('asset', 'liability', 'expense', 'revenue', 'equity')),
  sub_type TEXT NOT NULL DEFAULT 'general', -- 'bank' | 'ewallet' | 'octopus' | 'cash' | 'credit_card' | 'adjustment' | 'general'
  currency TEXT NOT NULL DEFAULT 'HKD',
  icon TEXT NOT NULL DEFAULT '',
  sort_order INT NOT NULL DEFAULT 0,
  balance_cents BIGINT NOT NULL DEFAULT 0, -- asset 為可用餘額; liability 為未還欠款 (>= 0)
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE accounts ADD COLUMN IF NOT EXISTS icon TEXT NOT NULL DEFAULT '';
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0;

-- 2. 信封預算表（按記帳週期分配各支出分類上限）
CREATE TABLE IF NOT EXISTS envelopes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  expense_account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  month_key TEXT NOT NULL, -- 格式: 'YYYY-MM'
  icon TEXT NOT NULL DEFAULT '📌',
  allocated_cents BIGINT NOT NULL DEFAULT 0,
  is_essential BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE (expense_account_id, month_key)
);

-- 3. 商戶關鍵字自動分類規則表（零 AI 成本，內建香港常見商戶字典）
CREATE TABLE IF NOT EXISTS merchant_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  keyword TEXT NOT NULL,
  expense_account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  priority INT NOT NULL DEFAULT 100,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

-- 4. 固定開支與訂閱時間軸表（供 Safe-to-Spend 扣除未來固定支出與加價偵測）
CREATE TABLE IF NOT EXISTS recurring_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  merchant_pattern TEXT,
  amount_cents BIGINT NOT NULL,
  last_amount_cents BIGINT,
  day_of_month INT NOT NULL CHECK (day_of_month BETWEEN 1 AND 31),
  expense_account_id UUID REFERENCES accounts(id),
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

-- 5. 系統週期設定表（出糧日預設每月 7 號、儲蓄目標、預留基金）
CREATE TABLE IF NOT EXISTS budget_settings (
  id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  payday_of_month INT NOT NULL DEFAULT 7 CHECK (payday_of_month BETWEEN 1 AND 31),
  monthly_savings_goal_cents BIGINT NOT NULL DEFAULT 0,
  reserved_fund_cents BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. 交易主表（預留外幣與 R2 收據欄位，並支援 v1.1 計入收支開關 exclude_from_budget）
CREATE TABLE IF NOT EXISTS journal_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tx_kind TEXT NOT NULL CHECK (tx_kind IN ('expense', 'income', 'transfer', 'refund', 'adjustment')),
  merchant_name TEXT NOT NULL,
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0), -- 統一折算為 HKD（分/仙）
  original_currency TEXT NOT NULL DEFAULT 'HKD',       -- Phase 2 外幣支援
  original_amount_cents BIGINT,                        -- Phase 2 原幣金額
  fx_rate NUMERIC(12, 6) DEFAULT 1.0,                  -- Phase 2 匯率
  receipt_key TEXT,                                    -- Phase 2 收據檔案路徑
  source TEXT NOT NULL DEFAULT 'manual',               -- 'ios_shortcut' | 'csv_import' | 'email_worker' | 'manual' | 'reconcile'
  status TEXT NOT NULL DEFAULT 'pending_review',       -- 'confirmed' | 'pending_review' | 'reconciled'
  is_recurring BOOLEAN NOT NULL DEFAULT FALSE,
  exclude_from_budget BOOLEAN NOT NULL DEFAULT FALSE,  -- v1.1 代買/報銷等不計入浮動收支開關
  is_user_locked BOOLEAN NOT NULL DEFAULT FALSE,       -- 用戶手動確認後鎖定，防止自動規則覆寫
  dedupe_key TEXT UNIQUE,
  note TEXT,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 非破壞性補齊 v1.1 / v1.2 欄位（兼容舊有已建好的資料表）
ALTER TABLE journal_entries
  ADD COLUMN IF NOT EXISTS exclude_from_budget BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE journal_entries
  ADD COLUMN IF NOT EXISTS note TEXT;

-- 7. 複式分錄明細表（1 筆交易對應 >= 2 行，天然支援 Phase 2 單筆拆分類）
CREATE TABLE IF NOT EXISTS journal_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_id UUID NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES accounts(id),
  side TEXT NOT NULL CHECK (side IN ('debit', 'credit')),
  delta_cents BIGINT NOT NULL,
  note TEXT
);

ALTER TABLE journal_lines
  ADD COLUMN IF NOT EXISTS note TEXT;

-- 8. 常用快捷記帳範本表（v1.4 一秒入帳範本）
CREATE TABLE IF NOT EXISTS quick_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  icon TEXT NOT NULL DEFAULT '⚡',
  tx_kind TEXT NOT NULL CHECK (tx_kind IN ('expense', 'income', 'transfer', 'refund')),
  merchant_name TEXT NOT NULL,
  amount_cents BIGINT CHECK (amount_cents IS NULL OR amount_cents > 0),
  account_id UUID REFERENCES accounts(id) ON DELETE SET NULL,
  counter_account_id UUID REFERENCES accounts(id) ON DELETE SET NULL,
  expense_account_id UUID REFERENCES accounts(id) ON DELETE SET NULL,
  note TEXT,
  exclude_from_budget BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_accounts_kind_sort ON accounts (kind, sort_order, created_at);
CREATE INDEX IF NOT EXISTS idx_accounts_kind_active ON accounts (kind, is_active, sort_order ASC);
CREATE INDEX IF NOT EXISTS idx_je_occurred ON journal_entries (occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_je_tx_kind_occurred ON journal_entries (tx_kind, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_je_status ON journal_entries (status);
CREATE INDEX IF NOT EXISTS idx_jl_account ON journal_lines (account_id);
CREATE INDEX IF NOT EXISTS idx_jl_entry ON journal_lines (entry_id);
CREATE INDEX IF NOT EXISTS idx_merchant_rules_active_prio ON merchant_rules (is_active, priority ASC);
CREATE INDEX IF NOT EXISTS idx_envelopes_month_key ON envelopes (month_key);
CREATE INDEX IF NOT EXISTS idx_quick_templates_sort ON quick_templates (sort_order ASC, created_at ASC);

-- 9. 大額目標儲蓄罐表（v1.5 R3 Sinking Funds，虛擬鎖定流動資產以扣減 Safe-to-Spend）
CREATE TABLE IF NOT EXISTS sinking_funds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  icon TEXT NOT NULL DEFAULT '🎯',
  color TEXT NOT NULL DEFAULT '#007AFF',
  target_amount_cents BIGINT NOT NULL CHECK (target_amount_cents > 0),
  current_amount_cents BIGINT NOT NULL DEFAULT 0 CHECK (current_amount_cents >= 0),
  target_date DATE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 10. 儲蓄罐存入／提取異動紀錄表（v1.5 R3）
CREATE TABLE IF NOT EXISTS sinking_fund_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  fund_id UUID NOT NULL REFERENCES sinking_funds(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN ('contribution', 'withdrawal')),
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sinking_funds_active_sort
  ON sinking_funds (is_active, sort_order ASC, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_sinking_fund_events_fund_created
  ON sinking_fund_events (fund_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_je_receipt_key
  ON journal_entries (receipt_key) WHERE receipt_key IS NOT NULL;

-- 11. v1.6 非破壞性欄位擴充（信用卡截數日／還款日、固定開支綁定帳戶與已生成週期）
ALTER TABLE accounts
  ADD COLUMN IF NOT EXISTS statement_day INT CHECK (statement_day IS NULL OR (statement_day BETWEEN 1 AND 31));
ALTER TABLE accounts
  ADD COLUMN IF NOT EXISTS payment_due_day INT CHECK (payment_due_day IS NULL OR (payment_due_day BETWEEN 1 AND 31));

ALTER TABLE recurring_rules
  ADD COLUMN IF NOT EXISTS account_id UUID REFERENCES accounts(id) ON DELETE SET NULL;
ALTER TABLE recurring_rules
  ADD COLUMN IF NOT EXISTS last_generated_cycle TEXT;

-- 12. 交易標籤關聯表（v1.6 U2 #標籤／專案跨分類統計）
CREATE TABLE IF NOT EXISTS entry_tags (
  entry_id UUID NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  tag TEXT NOT NULL CHECK (char_length(tag) BETWEEN 1 AND 32),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (entry_id, tag)
);
CREATE INDEX IF NOT EXISTS idx_entry_tags_tag ON entry_tags (tag);

-- 13. AA 夾錢／墊支追數清單（v1.6 U3 AA Receivables Tracker）
CREATE TABLE IF NOT EXISTS aa_receivables (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_entry_id UUID REFERENCES journal_entries(id) ON DELETE SET NULL,
  counterparty_name TEXT NOT NULL CHECK (char_length(counterparty_name) BETWEEN 1 AND 60),
  merchant_name TEXT NOT NULL CHECK (char_length(merchant_name) BETWEEN 1 AND 120),
  total_cents BIGINT NOT NULL CHECK (total_cents > 0),
  settled_cents BIGINT NOT NULL DEFAULT 0 CHECK (settled_cents >= 0 AND settled_cents <= total_cents),
  expense_account_id UUID REFERENCES accounts(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'settled')),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_aa_receivables_status_created
  ON aa_receivables (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_aa_receivables_source_entry
  ON aa_receivables (source_entry_id) WHERE source_entry_id IS NOT NULL;

-- 14. 原生 App 配對裝置權杖表（v2.0 Capacitor iOS / Android 安全存取）
CREATE TABLE IF NOT EXISTS device_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  platform TEXT NOT NULL DEFAULT 'ios' CHECK (platform IN ('ios', 'android', 'web')),
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_device_tokens_active_hash
  ON device_tokens (token_hash) WHERE revoked_at IS NULL;

-- 15. Web Push 推播訂閱表（v2.0 VAPID RFC 8291/8292 + Worker Cron 背景推播）
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT,
  last_notified_date TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
