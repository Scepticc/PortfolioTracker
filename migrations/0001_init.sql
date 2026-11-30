-- Single-user portfolio tracker schema
CREATE TABLE users (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  password_iter INTEGER NOT NULL,
  totp_secret TEXT,
  totp_last_step INTEGER NOT NULL DEFAULT 0,
  webauthn_user_id TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'EUR' CHECK (currency IN ('EUR','USD')),
  autolock_minutes INTEGER NOT NULL DEFAULT 5,
  created_at INTEGER NOT NULL
);

CREATE TABLE passkeys (
  id TEXT PRIMARY KEY,               -- credential id (base64url)
  public_key TEXT NOT NULL,          -- base64url COSE key
  counter INTEGER NOT NULL DEFAULT 0,
  transports TEXT,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);

CREATE TABLE sessions (
  id_hash TEXT PRIMARY KEY,          -- sha256 of the cookie token, never the token itself
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  auth_at INTEGER NOT NULL,          -- last time the user proved presence (for step-up)
  expires_at INTEGER NOT NULL,
  method TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT
);

CREATE TABLE login_failures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX idx_login_failures_at ON login_failures(at);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  event TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT,
  detail TEXT
);

CREATE TABLE assets (
  symbol TEXT PRIMARY KEY,           -- Yahoo-style symbol: AAPL, VWCE.DE, BTC-USD
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('stock','etf','crypto')),
  currency TEXT NOT NULL,
  exchange TEXT
);

CREATE TABLE transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL REFERENCES assets(symbol),
  type TEXT NOT NULL CHECK (type IN ('buy','sell','transfer_in','transfer_out')),
  quantity REAL NOT NULL CHECK (quantity > 0),
  price REAL NOT NULL CHECK (price >= 0),  -- per unit, in `currency`
  fee REAL NOT NULL DEFAULT 0,
  currency TEXT NOT NULL,
  rate_usd REAL NOT NULL,                  -- USD per 1 unit of `currency` on `date`
  rate_eur REAL NOT NULL,                  -- EUR per 1 unit of `currency` on `date`
  date INTEGER NOT NULL,                   -- unix ms
  note TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_tx_symbol ON transactions(symbol, date);

CREATE TABLE watchlist (
  symbol TEXT PRIMARY KEY REFERENCES assets(symbol),
  added_at INTEGER NOT NULL
);

CREATE TABLE alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL REFERENCES assets(symbol),
  condition TEXT NOT NULL CHECK (condition IN ('above','below','change_up','change_down')),
  threshold REAL NOT NULL,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'watching' CHECK (status IN ('watching','triggered','paused')),
  repeat INTEGER NOT NULL DEFAULT 0,
  last_price REAL,
  triggered_at INTEGER,
  created_at INTEGER NOT NULL
);
