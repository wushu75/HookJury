// Disk storage: files in a private folder outside /public, served only via
// HMAC-signed, expiring URLs at /media/<key>?e=<expiry>&s=<signature>.
//
// Files are encrypted at rest by the app itself (AES-256-CTR, random IV per
// file), so clips stay encrypted even on hosts whose disks aren't. CTR mode is
// seekable, which lets us decrypt just the byte range a video player asks for.
// File layout: [16-byte IV][ciphertext].
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { KEY_PATTERN } from './keys.js';

const IV_LEN = 16;
const BLOCK = 16;

function counterAt(iv, blockIndex) {
  let n = BigInt(`0x${iv.toString('hex')}`) + BigInt(blockIndex);
  n &= (1n << 128n) - 1n;
  return Buffer.from(n.toString(16).padStart(32, '0'), 'hex');
}

export function createLocalStorage(cfg) {
  const dir = cfg.storage.localDir;
  const signKey = crypto.createHmac('sha256', cfg.appSecret).update('local-media').digest();
  // Separate key if provided; otherwise derived from APP_SECRET.
  const encKey = cfg.storage.encryptionKey
    ? crypto.createHash('sha256').update(cfg.storage.encryptionKey).digest()
    : crypto.createHmac('sha256', cfg.appSecret).update('local-media-encryption').digest();

  const filePath = (key) => {
    if (!KEY_PATTERN.test(key)) throw new Error('Invalid storage key');
    return path.join(dir, key);
  };
  const sign = (key, exp) => crypto.createHmac('sha256', signKey).update(`${key}\n${exp}`).digest('base64url');

  async function readIv(fh) {
    const iv = Buffer.alloc(IV_LEN);
    const { bytesRead } = await fh.read(iv, 0, IV_LEN, 0);
    if (bytesRead !== IV_LEN) throw new Error('Corrupt file');
    return iv;
  }

  // Returns a readable stream of plaintext bytes [start, end] (inclusive).
  async function decryptRange(key, start, end) {
    const file = filePath(key);
    const fh = await fsp.open(file, 'r');
    let iv;
    try { iv = await readIv(fh); } finally { await fh.close(); }
    const block = Math.floor(start / BLOCK);
    const skip = start - block * BLOCK;
    const decipher = crypto.createDecipheriv('aes-256-ctr', encKey, counterAt(iv, block));
    const src = fs.createReadStream(file, { start: IV_LEN + block * BLOCK, end: IV_LEN + end });
    let toSkip = skip;
    const out = src.pipe(decipher);
    const trimmed = new Transform({
      transform(chunk, _enc, cb) {
        if (toSkip >= chunk.length) { toSkip -= chunk.length; return cb(); }
        const c = toSkip ? chunk.subarray(toSkip) : chunk;
        toSkip = 0;
        cb(null, c);
      },
    });
    src.on('error', (e) => trimmed.destroy(e));
    return out.pipe(trimmed);
  }

  async function size(key) {
    const { size: bytes } = await fsp.stat(filePath(key));
    return bytes - IV_LEN;
  }

  return {
    kind: 'local',
    async put(key, srcFile, _contentType) {
      const dest = filePath(key);
      await fsp.mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
      const iv = crypto.randomBytes(IV_LEN);
      const cipher = crypto.createCipheriv('aes-256-ctr', encKey, iv);
      const tmp = `${dest}.part`;
      const out = fs.createWriteStream(tmp, { mode: 0o600 });
      out.write(iv);
      await pipeline(fs.createReadStream(srcFile), cipher, out);
      await fsp.rename(tmp, dest);
    },
    async signedUrl(key, ttlSeconds = cfg.storage.signedUrlTtlSeconds) {
      const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
      return `/media/${key}?e=${exp}&s=${sign(key, exp)}`;
    },
    async delete(key) {
      await fsp.rm(filePath(key), { force: true });
    },
    async exists(key) {
      try { await fsp.access(filePath(key)); return true; } catch { return false; }
    },
    verify(key, exp, sig) {
      if (!KEY_PATTERN.test(key)) return false;
      const e = Number(exp);
      if (!Number.isInteger(e) || e < Date.now() / 1000) return false;
      const expected = Buffer.from(sign(key, e));
      const given = Buffer.from(String(sig || ''));
      return expected.length === given.length && crypto.timingSafeEqual(expected, given);
    },
    size,
    decryptRange,
    // Writes the decrypted file to dest (used by tests and admin tooling).
    async readToFile(key, dest) {
      const total = await size(key);
      await pipeline(await decryptRange(key, 0, total - 1), fs.createWriteStream(dest));
    },
    localPath: filePath,
  };
}

/** Express handler body: serves a decrypted file with HTTP Range support. */
export async function serveLocal(storage, key, req, res) {
  const total = await storage.size(key);
  let start = 0;
  let end = total - 1;
  const range = req.get('range');
  res.set('Accept-Ranges', 'bytes');
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!m || (m[1] === '' && m[2] === '')) {
      res.status(416).set('Content-Range', `bytes */${total}`).end();
      return;
    }
    if (m[1] === '') { start = Math.max(0, total - Number(m[2])); }
    else { start = Number(m[1]); if (m[2] !== '') end = Math.min(Number(m[2]), total - 1); }
    if (start > end || start >= total) {
      res.status(416).set('Content-Range', `bytes */${total}`).end();
      return;
    }
    res.status(206).set('Content-Range', `bytes ${start}-${end}/${total}`);
  }
  res.set('Content-Length', String(end - start + 1));
  if (req.method === 'HEAD') { res.end(); return; }
  const stream = await storage.decryptRange(key, start, end);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}
