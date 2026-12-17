// Encryption, using the browser's Web Crypto API only.
//
// Main data file: AES-GCM (256-bit) with a key derived from the passphrase by PBKDF2-HMAC-SHA-256.
// The header (format, version, KDF parameters) is bound to the ciphertext as additional authenticated
// data, so it can't be altered without decryption failing.
//
// Quick-add inbox items: ECDH P-256 with a fresh ephemeral key per item, HKDF-SHA-256, AES-GCM.
// Devices hold only the public key, so they can add tasks but never read them.
import { bytesToB64, b64ToBytes, utf8, fromUtf8, uid } from './util.js';

export const FORMAT = 'tasks-encrypted';
export const FORMAT_VERSION = 1;
export const KDF_ITERATIONS = 600000; // OWASP guidance for PBKDF2-HMAC-SHA-256
export const INBOX_FORMAT = 'tasks-inbox-item';
const INBOX_INFO = 'tasks-inbox-v1';
const subtle = () => {
  if (!globalThis.crypto || !crypto.subtle) throw new Error('This browser can\u2019t do encryption here. Open the app over https.');
  return crypto.subtle;
};

export class DecryptError extends Error {}

export function newSalt() { return bytesToB64(crypto.getRandomValues(new Uint8Array(16))); }

export function kdfParams(salt, iterations = KDF_ITERATIONS) { return { name: 'PBKDF2', hash: 'SHA-256', iterations, salt }; }

/** Derive the AES key from the passphrase. Non-extractable, so it can be stored in IndexedDB without exposing the raw key. */
export async function deriveKey(passphrase, kdf) {
  if (!kdf || kdf.name !== 'PBKDF2' || kdf.hash !== 'SHA-256' || !(kdf.iterations >= 100000) || typeof kdf.salt !== 'string') throw new DecryptError('Unsupported key settings in this file.');
  const base = await subtle().importKey('raw', utf8(passphrase.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
  return subtle().deriveKey({ name: 'PBKDF2', hash: 'SHA-256', iterations: kdf.iterations, salt: b64ToBytes(kdf.salt) },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

function headerAAD(env) { return utf8(JSON.stringify([env.format, env.version, env.kdf.name, env.kdf.hash, env.kdf.iterations, env.kdf.salt])); }

export async function encryptDoc(doc, key, kdf) {
  const env = { format: FORMAT, version: FORMAT_VERSION, kdf: Object.assign({}, kdf), cipher: { name: 'AES-GCM', iv: '' }, ciphertext: '' };
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: headerAAD(env) }, key, utf8(JSON.stringify(doc)));
  env.cipher.iv = bytesToB64(iv); env.ciphertext = bytesToB64(new Uint8Array(ct));
  return env;
}

export async function decryptDoc(env, key) {
  checkEnvelope(env);
  let pt;
  try { pt = await subtle().decrypt({ name: 'AES-GCM', iv: b64ToBytes(env.cipher.iv), additionalData: headerAAD(env) }, key, b64ToBytes(env.ciphertext)); }
  catch (e) { throw new DecryptError('Wrong passphrase, or the file is damaged.'); }
  let doc;
  try { doc = JSON.parse(fromUtf8(new Uint8Array(pt))); } catch (e) { throw new DecryptError('The file decrypted but its contents are not valid.'); }
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.tasks)) throw new DecryptError('The file decrypted but its contents are not valid.');
  return doc;
}

export function checkEnvelope(env) {
  if (!env || env.format !== FORMAT) throw new DecryptError('This is not an encrypted task file.');
  if (env.version !== FORMAT_VERSION) throw new DecryptError(`This file uses format version ${env.version}, which this version of the app can\u2019t read.`);
  if (!env.kdf || !env.cipher || env.cipher.name !== 'AES-GCM' || typeof env.ciphertext !== 'string') throw new DecryptError('This encrypted file is incomplete.');
  return env;
}
export function parseEnvelope(text) {
  let env; try { env = JSON.parse(text); } catch (e) { throw new DecryptError('This is not an encrypted task file.'); }
  return checkEnvelope(env);
}

/* ---------- Quick-add keys ---------- */
const EC = { name: 'ECDH', namedCurve: 'P-256' };
const pubOnly = j => ({ kty: j.kty, crv: j.crv, x: j.x, y: j.y });

export async function generateQuickKey() {
  const kp = await subtle().generateKey(EC, true, ['deriveBits']);
  return { id: uid().slice(0, 8), createdAt: Date.now(), retiredAt: null,
    publicJwk: pubOnly(await subtle().exportKey('jwk', kp.publicKey)), privateJwk: await subtle().exportKey('jwk', kp.privateKey) };
}

async function itemKey(sharedBits, salt, usage) {
  const hk = await subtle().importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
  return subtle().deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: utf8(INBOX_INFO) }, hk, { name: 'AES-GCM', length: 256 }, false, [usage]);
}

/** Encrypt a quick-add payload for the holder of the private key. pub = { id, publicJwk }. */
export async function encryptInboxItem(payload, pub) {
  const recipient = await subtle().importKey('jwk', pubOnly(pub.publicJwk), EC, false, []);
  const eph = await subtle().generateKey(EC, true, ['deriveBits']);
  const bits = await subtle().deriveBits({ name: 'ECDH', public: recipient }, eph.privateKey, 256);
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await itemKey(bits, salt, 'encrypt');
  const item = { format: INBOX_FORMAT, version: 1, keyId: pub.id, epk: pubOnly(await subtle().exportKey('jwk', eph.publicKey)), salt: bytesToB64(salt), iv: bytesToB64(iv), ciphertext: '' };
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: utf8(INBOX_FORMAT + '|' + item.keyId) }, key, utf8(JSON.stringify(payload)));
  item.ciphertext = bytesToB64(new Uint8Array(ct));
  return item;
}

/** Decrypt an inbox item with whichever of the stored keys it names. */
export async function decryptInboxItem(item, keys) {
  if (!item || item.format !== INBOX_FORMAT || item.version !== 1) throw new DecryptError('Not a quick-add item.');
  const k = keys.find(x => x.id === item.keyId);
  if (!k) throw new DecryptError('This quick-add item was made with a key this app no longer has.');
  try {
    const priv = await subtle().importKey('jwk', k.privateJwk, EC, false, ['deriveBits']);
    const epk = await subtle().importKey('jwk', pubOnly(item.epk), EC, false, []);
    const bits = await subtle().deriveBits({ name: 'ECDH', public: epk }, priv, 256);
    const key = await itemKey(bits, b64ToBytes(item.salt), 'decrypt');
    const pt = await subtle().decrypt({ name: 'AES-GCM', iv: b64ToBytes(item.iv), additionalData: utf8(INBOX_FORMAT + '|' + item.keyId) }, key, b64ToBytes(item.ciphertext));
    return JSON.parse(fromUtf8(new Uint8Array(pt)));
  } catch (e) { throw new DecryptError('A quick-add item could not be decrypted.'); }
}
