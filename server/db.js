const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');

// DB_PATH lets production point at a persistent volume (e.g. /data/data.sqlite)
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data.sqlite');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');

db.exec(`
CREATE TABLE IF NOT EXISTS watchlists (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS watchlist_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  watchlist_id INTEGER NOT NULL REFERENCES watchlists(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  name TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  UNIQUE(watchlist_id, symbol)
);

CREATE TABLE IF NOT EXISTS notes (
  symbol TEXT PRIMARY KEY,
  text TEXT NOT NULL DEFAULT '',
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS drawings (
  symbol TEXT PRIMARY KEY,
  json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,
  name TEXT,
  condition TEXT NOT NULL CHECK(condition IN ('above','below')),
  price REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','triggered')),
  created_at TEXT NOT NULL,
  triggered_at TEXT,
  triggered_price REAL
);
`);

db.exec('PRAGMA foreign_keys = ON;');

// Seed a default watchlist on first run
const count = db.prepare('SELECT COUNT(*) AS c FROM watchlists').get().c;
if (count === 0) {
  db.prepare('INSERT INTO watchlists (name, position) VALUES (?, 0)').run('My Watchlist');
}

// ---------- multi-user schema ----------

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  google_id TEXT UNIQUE,
  email TEXT,
  name TEXT,
  avatar TEXT,
  telegram_chat_id TEXT,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT,
  expires_at TEXT
);
`);

const hasColumn = (table, col) =>
  db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col);

// Owner placeholder (id 1): the FIRST Google login adopts this account,
// so all pre-auth data stays with the owner.
if (db.prepare('SELECT COUNT(*) AS c FROM users').get().c === 0) {
  db.prepare(`INSERT INTO users (google_id, name, created_at) VALUES ('pending-first-login', 'Owner', datetime('now'))`).run();
}

// Migrate legacy single-user tables: everything belongs to user 1
if (!hasColumn('watchlists', 'user_id')) {
  db.exec('ALTER TABLE watchlists ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;');
}
if (!hasColumn('alerts', 'user_id')) {
  db.exec('ALTER TABLE alerts ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;');
}
if (!hasColumn('notes', 'user_id')) {
  db.exec(`
    CREATE TABLE notes_new (
      user_id INTEGER NOT NULL DEFAULT 1,
      symbol TEXT NOT NULL,
      text TEXT NOT NULL DEFAULT '',
      updated_at TEXT,
      PRIMARY KEY (user_id, symbol)
    );
    INSERT INTO notes_new (user_id, symbol, text, updated_at) SELECT 1, symbol, text, updated_at FROM notes;
    DROP TABLE notes;
    ALTER TABLE notes_new RENAME TO notes;
  `);
}
if (!hasColumn('drawings', 'user_id')) {
  db.exec(`
    CREATE TABLE drawings_new (
      user_id INTEGER NOT NULL DEFAULT 1,
      symbol TEXT NOT NULL,
      json TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT,
      PRIMARY KEY (user_id, symbol)
    );
    INSERT INTO drawings_new (user_id, symbol, json, updated_at) SELECT 1, symbol, json, updated_at FROM drawings;
    DROP TABLE drawings;
    ALTER TABLE drawings_new RENAME TO drawings;
  `);
}

// ---------- MFA ----------

for (const [col, ddl] of [
  ['mfa_secret', 'TEXT'],
  ['mfa_enabled', 'INTEGER NOT NULL DEFAULT 0'],
  ['mfa_failed', 'INTEGER NOT NULL DEFAULT 0'],
  ['mfa_locked_until', 'TEXT'],
  ['mfa_email_code', 'TEXT'],
  ['mfa_email_expires', 'TEXT'],
  ['mfa_email_last', 'TEXT']
]) {
  if (!hasColumn('users', col)) db.exec(`ALTER TABLE users ADD COLUMN ${col} ${ddl};`);
}
if (!hasColumn('sessions', 'mfa_ok')) {
  db.exec('ALTER TABLE sessions ADD COLUMN mfa_ok INTEGER NOT NULL DEFAULT 0;');
}
// eth=1 → the alert may also trigger on pre/after-market trades
if (!hasColumn('alerts', 'eth')) {
  db.exec('ALTER TABLE alerts ADD COLUMN eth INTEGER NOT NULL DEFAULT 0;');
}
// alerts can be linked to a chart drawing (S/R line) and follow it
if (!hasColumn('alerts', 'drawing_key')) {
  db.exec('ALTER TABLE alerts ADD COLUMN drawing_key TEXT;');
}

db.exec(`
CREATE TABLE IF NOT EXISTS manual_holdings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  symbol TEXT NOT NULL,
  name TEXT,
  quantity REAL NOT NULL,
  avg_cost REAL NOT NULL,
  updated_at TEXT,
  UNIQUE(user_id, symbol)
);
`);

db.exec(`
CREATE TABLE IF NOT EXISTS ipo_watch (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  company_name TEXT NOT NULL,
  expected_symbol TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','listed')),
  listed_symbol TEXT,
  listed_name TEXT,
  listed_at TEXT,
  created_at TEXT NOT NULL
);
`);

// sector / industry per symbol (from Yahoo's company profile) — changes rarely,
// so it is cached here and refreshed in the background
db.exec(`
CREATE TABLE IF NOT EXISTS symbol_sectors (
  symbol TEXT PRIMARY KEY,
  sector TEXT,
  industry TEXT,
  quote_type TEXT,
  updated_at TEXT NOT NULL
);
`);

// how each user last looked at each stock's chart (range, candle size, zoom)
db.exec(`
CREATE TABLE IF NOT EXISTS chart_views (
  user_id INTEGER NOT NULL,
  symbol TEXT NOT NULL,
  json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, symbol)
);
`);

// logins that ended long ago are of no use to anyone
db.exec("DELETE FROM sessions WHERE expires_at < datetime('now');");

module.exports = db;
