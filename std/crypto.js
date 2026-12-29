/**
 * @fileoverview Pure cryptographic verification, key derivation, and CRDT grant algebra.
 * Main responsibility: Verify Ed25519/P-256/HMAC capability tokens (pck1/pckr1/pckh),
 * compute offline-grace CRDT grant unions, derive WebAuthn PRF HKDF-SHA256 keys, and hash PINs.
 * Side effects: None (pure stateless).
 * Architectural context: Layer-2 std module consumed by core/kernel.js, cart/vault.js, opt/edge.js.
 * Dependencies: None (WebCrypto SubtleCrypto injected or via globalThis.crypto.subtle).
 */
const te = new TextEncoder(), td = new TextDecoder();
const subOf = (s) => s || globalThis.crypto.subtle;

export const b64uToBytes = (s) => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '='));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};
export const bytesToB64u = (u) =>
  btoa(String.fromCharCode(...new Uint8Array(u))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export const sha256Hex = async (str, sub) => {
  const buf = await subOf(sub).digest('SHA-256', te.encode(str));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
};

export const hmacSign = async (msg, key, sub) =>
  bytesToB64u(await subOf(sub).sign('HMAC', key, te.encode(msg)));

export const verifyToken = async (tok, key, alg, sub) => {
  const parts = String(tok || '').split('.');
  if (parts.length !== 3 || !/^(pck1|pckr1|pckh)$/.test(parts[0])) return { ok: false };
  const sig = b64uToBytes(parts[2]), msg = te.encode(`${parts[0]}.${parts[1]}`);
  const spec = alg || (parts[0] === 'pckh' ? 'HMAC' : key.algorithm?.name === 'ECDSA'
    ? { name: 'ECDSA', hash: 'SHA-256' } : 'Ed25519');
  const ok = await subOf(sub).verify(spec, key, sig, msg);
  return ok ? { ok, prefix: parts[0], claims: JSON.parse(td.decode(b64uToBytes(parts[1]))) } : { ok: false };
};

export const isGrantActive = (g, nowS, defGrace = 1209600) =>
  !!g && !g.revoked && nowS <= (g.exp ?? Infinity) + (g.grace ?? defGrace);

export const unionGrants = (local = [], remote = [], revoked = new Set()) => {
  const m = new Map();
  for (const g of [...local, ...remote]) {
    if (!g?.id || revoked.has(g.id)) continue;
    const prev = m.get(g.id);
    if (!prev || (g.iat || 0) >= (prev.iat || 0)) m.set(g.id, g);
  }
  return [...m.values()];
};

export const derivePrfKey = async (prfRaw, salt, info, mode = 'aes', sub) => {
  const s = subOf(sub);
  const base = await s.importKey('raw', prfRaw, 'HKDF', false, ['deriveKey', 'deriveBits']);
  const p = { name: 'HKDF', hash: 'SHA-256', salt: te.encode(salt), info: te.encode(info) };
  return mode === 'bits'
    ? new Uint8Array(await s.deriveBits(p, base, 256))
    : s.deriveKey(p, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
};
