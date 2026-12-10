import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import initSqlJs from 'sql.js';

const require = createRequire(import.meta.url);
const wasmPath = require.resolve('sql.js/dist/sql-wasm.wasm');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS fleets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  code_lookup TEXT,
  revision INTEGER NOT NULL DEFAULT 0,
  super_admin_node_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS nodes (
  fleet_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  secret_hash TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  role TEXT NOT NULL DEFAULT 'member',
  created_at TEXT NOT NULL,
  approved_at TEXT,
  approved_by TEXT,
  last_seen_at TEXT,
  PRIMARY KEY (fleet_id, node_id)
);

CREATE TABLE IF NOT EXISTS node_tokens (
  token_hash TEXT PRIMARY KEY,
  fleet_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  client_id TEXT,
  platform TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS groups (
  fleet_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  owner_node_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  PRIMARY KEY (fleet_id, id)
);

CREATE TABLE IF NOT EXISTS group_members (
  fleet_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  status TEXT NOT NULL,
  invited_by TEXT NOT NULL,
  invited_at TEXT NOT NULL,
  responded_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (fleet_id, group_id, node_id)
);

CREATE TABLE IF NOT EXISTS sync_ops (
  fleet_id TEXT NOT NULL,
  op_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (fleet_id, op_id)
);

CREATE TABLE IF NOT EXISTS node_positions (
  fleet_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  boot_id INTEGER,
  seq INTEGER,
  has_fix INTEGER NOT NULL DEFAULT 0,
  lat REAL,
  lon REAL,
  accuracy REAL,
  altitude_m INTEGER,
  satellites INTEGER,
  gps_source INTEGER,
  fix_age_ms INTEGER,
  rssi INTEGER,
  node_name TEXT,
  vessel_name TEXT,
  uplink_node_id TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (fleet_id, node_id)
);

CREATE TABLE IF NOT EXISTS node_messages (
  fleet_id TEXT NOT NULL,
  message_key TEXT NOT NULL,
  from_node_id TEXT NOT NULL,
  to_node_id TEXT NOT NULL,
  boot_id INTEGER,
  msg_id INTEGER,
  text TEXT NOT NULL,
  sent_at TEXT,
  received_at TEXT NOT NULL,
  uplink_node_id TEXT NOT NULL,
  PRIMARY KEY (fleet_id, message_key)
);

CREATE TABLE IF NOT EXISTS admin_users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'fleet_admin',
  created_at TEXT NOT NULL,
  disabled_at TEXT
);

CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_user_fleets (
  user_id TEXT NOT NULL,
  fleet_id TEXT NOT NULL,
  PRIMARY KEY (user_id, fleet_id)
);

CREATE INDEX IF NOT EXISTS idx_nodes_status ON nodes (fleet_id, status);
CREATE INDEX IF NOT EXISTS idx_tokens_node ON node_tokens (fleet_id, node_id);
CREATE INDEX IF NOT EXISTS idx_groups_updated ON groups (fleet_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_members_node ON group_members (fleet_id, node_id, status);
CREATE INDEX IF NOT EXISTS idx_positions_updated ON node_positions (fleet_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_messages_received ON node_messages (fleet_id, received_at);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_user ON admin_sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_admin_user_fleets_fleet ON admin_user_fleets (fleet_id);
`;

function readRows(statement) {
  const rows = [];
  while (statement.step()) {
    rows.push(statement.getAsObject());
  }
  return rows;
}

export async function openDatabase({ filename = ':memory:' } = {}) {
  const SQL = await initSqlJs({ locateFile: () => wasmPath });
  const existing =
    filename !== ':memory:' && fs.existsSync(filename)
      ? fs.readFileSync(filename)
      : null;
  const raw = existing ? new SQL.Database(existing) : new SQL.Database();

  raw.run('PRAGMA foreign_keys = ON');
  raw.run(SCHEMA);

  function columnExists(table, column) {
    const statement = raw.prepare(`PRAGMA table_info(${table})`);
    try {
      while (statement.step()) {
        if (statement.getAsObject().name === column) {
          return true;
        }
      }
      return false;
    } finally {
      statement.free();
    }
  }

  function ensureColumn(table, column, definition) {
    if (!columnExists(table, column)) {
      raw.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  ensureColumn('fleets', 'code_lookup', 'TEXT');
  ensureColumn('node_positions', 'node_name', 'TEXT');
  ensureColumn('node_positions', 'vessel_name', 'TEXT');
  raw.run(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_fleets_code_lookup ON fleets (code_lookup)',
  );

  const memory = filename === ':memory:';
  const absolute = memory ? '' : path.resolve(filename);

  function persist() {
    if (memory) {
      return;
    }
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, Buffer.from(raw.export()));
  }

  function all(sql, params = []) {
    const statement = raw.prepare(sql);
    try {
      statement.bind(params);
      return readRows(statement);
    } finally {
      statement.free();
    }
  }

  function get(sql, params = []) {
    return all(sql, params)[0] || null;
  }

  function run(sql, params = []) {
    raw.run(sql, params);
    return raw.getRowsModified();
  }

  function transaction(callback) {
    raw.run('BEGIN IMMEDIATE');
    try {
      const result = callback();
      raw.run('COMMIT');
      persist();
      return result;
    } catch (error) {
      try {
        raw.run('ROLLBACK');
      } catch (_) {}
      throw error;
    }
  }

  function close() {
    persist();
    raw.close();
  }

  persist();

  return {
    filename: absolute,
    all,
    get,
    run,
    transaction,
    persist,
    close,
    raw,
  };
}
