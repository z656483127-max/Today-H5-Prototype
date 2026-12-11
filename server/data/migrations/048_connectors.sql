-- G2 · 能力层 · 连接器框架（2026-12-11，DSH）
-- 连接器登记（名称/作用域/授权类型）是代码里的声明（capabilities/connector/contract.js）；
-- 这里只落「谁连了哪个连接器、现在什么状态、令牌密文、授权变更留痕」。
-- 令牌只存 AES-256-GCM 密封后的信封（server/store/connectors.js 内加解密），不落明文。
-- 状态机：unconnected（无行）→ connected → expired / revoked；撤销与过期都删除令牌行（撤销后清理）。

CREATE TABLE IF NOT EXISTS connector_accounts (
  owner_id TEXT NOT NULL,
  connector_id TEXT NOT NULL,
  state TEXT NOT NULL,
  auth_type TEXT NOT NULL,
  scopes_json TEXT NOT NULL DEFAULT '[]',
  connected_at TEXT,
  expires_at TEXT,
  revoked_at TEXT,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (owner_id, connector_id)
);

CREATE TABLE IF NOT EXISTS connector_tokens (
  owner_id TEXT NOT NULL,
  connector_id TEXT NOT NULL,
  envelope TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  PRIMARY KEY (owner_id, connector_id)
);

CREATE TABLE IF NOT EXISTS connector_audit (
  audit_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  connector_id TEXT NOT NULL,
  event TEXT NOT NULL,
  detail_json TEXT,
  at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_connector_audit_owner ON connector_audit(owner_id, connector_id, at DESC);
