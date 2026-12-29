/**
 * @fileoverview Canonical 6-table SQLite DDL, kv_cfg consolidation, RBAC SQL guard, and FK ordering.
 * Main responsibility: Define schema/migrations, unify legacy nutrition/energy configs, enforce
 * bitmask SQL access boundaries, and compute FK-safe sqlite_master dump order.
 * Side effects: None (pure stateless).
 * Architectural context: Layer-2 std module consumed by core/kernel.js and cart/vault.js.
 * Dependencies: None.
 */
export const PERM = Object.freeze({ BIO: 1, SESS: 2, PLAN: 4, MESH: 8, OWN: 16, SEC: 32 });
export const SECRET_KEYS = Object.freeze(['pin_hash', 'auth_tokens_enc', 'rbac_keypair', 'active_role_sess']);
const LEGACY_DEL = ['nutr_cfg', 'energy_cfg', 'cardio_prof', 'kine_cfg', 'sleep_prefs', 'step_cfg', 'report_mute'];

export const SPINE_DDL = Object.freeze([
  `CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,kind TEXT,ts INT,dur_s INT,meta TEXT,blob TEXT)`,
  `CREATE TABLE IF NOT EXISTS daily_bio(day TEXT,kind TEXT,key TEXT,val REAL,meta TEXT,PRIMARY KEY(day,kind,key))`,
  `CREATE TABLE IF NOT EXISTS catalog(id TEXT PRIMARY KEY,kind TEXT,name TEXT,meta TEXT)`,
  `CREATE TABLE IF NOT EXISTS schedule(id TEXT PRIMARY KEY,day TEXT,kind TEXT,ref_id TEXT,start_m INT,dur_m INT,prio INT DEFAULT 2,status TEXT,meta TEXT)`,
  `CREATE TABLE IF NOT EXISTS kv_cfg(k TEXT PRIMARY KEY,v TEXT,ts INT)`,
  `CREATE TABLE IF NOT EXISTS vault_items(id TEXT PRIMARY KEY,kind TEXT,ts INT,meta TEXT,blob TEXT)`,
  `CREATE INDEX IF NOT EXISTS idx_sched_day ON schedule(day,kind)`,
  `CREATE INDEX IF NOT EXISTS idx_sess_ts ON sessions(kind,ts)`
]);

export const migrateKvCfg = (kvMap) => {
  const get = (k) => (typeof kvMap[k] === 'string' ? JSON.parse(kvMap[k]) : kvMap[k]) || null;
  const merged = Object.assign({}, get('energy_cfg'), get('nutr_cfg'), get('nutri_cfg'));
  const del = LEGACY_DEL.filter((k) => k in kvMap);
  return { set: Object.keys(merged).length ? { nutri_cfg: merged } : {}, del };
};

export const guardSql = (sql, mask = 0, params = []) => {
  const q = sql.trim(), isRead = /^(SELECT|WITH|PRAGMA)\b/i.test(q);
  const tbl = (q.match(/\b(?:FROM|INTO|UPDATE|TABLE)\s+["`]?(\w+)/i)?.[1] || '').toLowerCase();
  const flat = `${q} ${params.join(' ')}`;
  if (SECRET_KEYS.some((k) => flat.includes(k)) && !(mask & PERM.OWN)) return { ok: false, reason: 'secret' };
  if (tbl === 'vault_items' && /\b(photo|grant)\b/i.test(flat) && !(mask & PERM.SEC) && !(mask & PERM.OWN))
    return { ok: false, reason: 'vault_sec' };
  if (mask & PERM.OWN) return { ok: true };
  if (!isRead) return (mask & PERM.PLAN) && (tbl === 'catalog' || tbl === 'schedule')
    ? { ok: true } : { ok: false, reason: 'write_denied' };
  if (tbl === 'daily_bio' && !(mask & PERM.BIO)) return { ok: false, reason: 'no_bio' };
  if (tbl === 'sessions' && !(mask & PERM.SESS)) return { ok: false, reason: 'no_sess' };
  return (mask & (PERM.BIO | PERM.SESS | PERM.PLAN)) ? { ok: true } : { ok: false, reason: 'read_denied' };
};

export const sortTablesFk = (names, edges = []) => {
  const out = [], seen = new Set(), deps = new Map(names.map((n) => [n, []]));
  for (const [child, parent] of edges) if (deps.has(child) && parent !== child) deps.get(child).push(parent);
  const visit = (n) => {
    if (seen.has(n)) return;
    seen.add(n);
    for (const p of deps.get(n) || []) visit(p);
    out.push(n);
  };
  names.forEach(visit);
  return out;
};
