/**
 * @fileoverview std/auth-l3.js — Pure WebAuthn Level 3 Passkey and OAuth 2.0 PKCE helpers.
 * Responsibility: Passkey/Conditional UI/Signal API builders, offline ECDSA P-256 assertion verification, and Google/Apple PKCE URL/body builders.
 * Side effects: None (pure WebCrypto/URL transforms; caller handles credential prompts and storage).
 * Architectural context: Pure std/ module loaded on demand by cart/vault.js and core/kernel.js.
 * Dependencies: Browser-native crypto.subtle, TextEncoder, URLSearchParams only.
 */
const E = new TextEncoder();

export const b64u = u8 => btoa(String.fromCharCode(...new Uint8Array(u8))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const ub64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(s.length + (4 - s.length % 4) % 4, '=')), c => c.charCodeAt(0));

const derToRs = der => {
  const b = new Uint8Array(der);
  if (b.length === 64) return b;
  const rLen = b[3], rOff = 4, sLen = b[rOff + rLen + 1], sOff = rOff + rLen + 2;
  const rs = new Uint8Array(64);
  const put = (src, dst) => { const s = src.length > 32 ? src.subarray(src.length - 32) : src; rs.set(s, dst + 32 - s.length); };
  put(b.subarray(rOff, rOff + rLen), 0); put(b.subarray(sOff, sOff + sLen), 32);
  return rs;
};

export const makePasskeyOpts = (rp, user, challenge, prfSalt) => ({
  rp, user, challenge, pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
  authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
  extensions: prfSalt ? { prf: { eval: { first: prfSalt } } } : {}
});

export const makeAssertOpts = (rpId, ids = [], challenge, prfSalt, conditional = false) => ({
  mediation: conditional ? 'conditional' : 'optional',
  publicKey: {
    rpId, challenge, userVerification: 'preferred',
    allowCredentials: ids.map(id => ({ type: 'public-key', id })),
    extensions: prfSalt ? { prf: { eval: { first: prfSalt } } } : {}
  }
});

export const verifyAssertion = async ({ pubJwk, clientDataJSON, authenticatorData, signature }) => {
  const key = await crypto.subtle.importKey('jwk', pubJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const cHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientDataJSON));
  const auth = new Uint8Array(authenticatorData), msg = new Uint8Array(auth.length + cHash.length);
  msg.set(auth, 0); msg.set(cHash, auth.length);
  return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, derToRs(signature), msg);
};

export const makeSignalPayload = (rpId, userId, allAcceptedCredentialIds) => ({ rpId, userId, allAcceptedCredentialIds });

export const makePkce = async (randBytes = crypto.getRandomValues(new Uint8Array(32))) => {
  const verifier = b64u(randBytes);
  const digest = await crypto.subtle.digest('SHA-256', E.encode(verifier));
  return { verifier, challenge: b64u(digest), method: 'S256' };
};

const OAUTH_EP = {
  google: 'https://accounts.google.com/o/oauth2/v2/auth',
  apple: 'https://appleid.apple.com/auth/authorize'
};

export const buildOAuthUrl = (prov, cfg, pkce, nonce) => {
  const q = new URLSearchParams({
    client_id: cfg.clientId, redirect_uri: cfg.redirectUri, response_type: 'code',
    scope: cfg.scope || (prov === 'apple' ? 'name email' : 'openid email profile'),
    code_challenge: pkce.challenge, code_challenge_method: 'S256', nonce
  });
  if (cfg.tag) q.set('state', cfg.tag);
  return `${OAUTH_EP[prov] || cfg.authUrl}?${q}`;
};

export const buildTokenReq = (cfg, code, verifier) => new URLSearchParams({
  grant_type: 'authorization_code', client_id: cfg.clientId,
  redirect_uri: cfg.redirectUri, code, code_verifier: verifier
}).toString();
