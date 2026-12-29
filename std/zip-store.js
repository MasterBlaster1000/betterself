/**
 * @fileoverview std/zip-store.js — Zero-dependency Method-0 STORE ZIP codec and backup merger.
 * Responsibility: Bitwise CRC32, STORE .zip pack/unpack, and FK-safe idempotent backup filtering/migration.
 * Side effects: None (pure stateless transforms).
 * Architectural context: Pure std/ module loaded on demand by cart/vault.js.
 * Dependencies: Browser-native TextEncoder, TextDecoder, DataView only (zero external/std imports).
 */
const E = new TextEncoder(), D = new TextDecoder();
const SECRET_K = new Set(['auth_tokens_enc', 'rbac_keypair', 'active_role_sess']);
const FK_ORD = ['kv_cfg', 'catalog', 'schedule', 'sessions', 'daily_bio', 'vault_items'];
let T;

export const crc32 = u8 => {
  if (!T) { T = new Uint32Array(256); for (let i = 0, c; i < 256; i++) { c = i; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); T[i] = c >>> 0; } }
  let c = 0xffffffff;
  for (let i = 0; i < u8.length; i++) c = T[(c ^ u8[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

export const packZip = files => {
  const loc = [], dir = [];
  let off = 0, dLen = 0;
  for (const f of files) {
    const nb = E.encode(f.name), b = typeof f.data === 'string' ? E.encode(f.data) : f.data;
    const c = crc32(b), l = new Uint8Array(30 + nb.length + b.length), lv = new DataView(l.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x800, true);
    lv.setUint32(14, c, true); lv.setUint32(18, b.length, true); lv.setUint32(22, b.length, true);
    lv.setUint16(26, nb.length, true); l.set(nb, 30); l.set(b, 30 + nb.length);
    const d = new Uint8Array(46 + nb.length), dv = new DataView(d.buffer);
    dv.setUint32(0, 0x02014b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 20, true); dv.setUint16(8, 0x800, true);
    dv.setUint32(16, c, true); dv.setUint32(20, b.length, true); dv.setUint32(24, b.length, true);
    dv.setUint16(28, nb.length, true); dv.setUint32(42, off, true); d.set(nb, 46);
    loc.push(l); dir.push(d); off += l.length; dLen += d.length;
  }
  const out = new Uint8Array(off + dLen + 22), ev = new DataView(out.buffer, off + dLen);
  let p = 0;
  for (const x of loc) { out.set(x, p); p += x.length; }
  for (const x of dir) { out.set(x, p); p += x.length; }
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true);
  ev.setUint32(12, dLen, true); ev.setUint32(16, off, true);
  return out;
};

export const unpackZip = u8 => {
  const v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let e = u8.length - 22;
  while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('BAD_ZIP');
  const cnt = v.getUint16(e + 10, true), out = [];
  let p = v.getUint32(e + 16, true);
  for (let i = 0; i < cnt; i++) {
    if (v.getUint32(p, true) !== 0x02014b50) throw new Error('BAD_CD');
    const meth = v.getUint16(p + 10, true), crc = v.getUint32(p + 16, true), sz = v.getUint32(p + 20, true);
    const nl = v.getUint16(p + 28, true), xl = v.getUint16(p + 30, true), cl = v.getUint16(p + 32, true), lo = v.getUint32(p + 42, true);
    if (meth !== 0) throw new Error('UNSUPPORTED_METHOD');
    const name = D.decode(u8.subarray(p + 46, p + 46 + nl));
    const ds = lo + 30 + v.getUint16(lo + 26, true) + v.getUint16(lo + 28, true), data = u8.slice(ds, ds + sz);
    if (crc32(data) !== crc) throw new Error('CRC_MISMATCH');
    out.push({ name, data }); p += 46 + nl + xl + cl;
  }
  return out;
};

export const mergeBackup = (dump = {}, { owner = true } = {}) => {
  const kv = {}, tables = {};
  for (const r of (dump.kv_cfg || [])) if (!SECRET_K.has(r.k)) kv[r.k] = r.v;
  if (kv.nutr_cfg || kv.energy_cfg) { kv.nutri_cfg = { ...(kv.energy_cfg || {}), ...(kv.nutr_cfg || {}), ...(kv.nutri_cfg || {}) }; delete kv.nutr_cfg; delete kv.energy_cfg; }
  const order = [...FK_ORD, ...Object.keys(dump).filter(t => !FK_ORD.includes(t))];
  for (const t of order) {
    if (t === 'kv_cfg') tables[t] = Object.entries(kv).map(([k, v]) => ({ k, v }));
    else if (t === 'vault_items') tables[t] = (dump[t] || []).filter(r => owner || (r.kind !== 'photo' && r.kind !== 'meal_photo'));
    else if (dump[t]) tables[t] = dump[t];
  }
  return { order: Object.keys(tables), tables };
};
