// Development storage: files in a private folder outside /public, served only
// via HMAC-signed, expiring URLs at /media/<key>?e=<expiry>&s=<signature>.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { KEY_PATTERN } from './keys.js';

export function createLocalStorage(cfg) {
  const dir = cfg.storage.localDir;
  const secret = crypto.createHmac('sha256', cfg.appSecret).update('local-media').digest();
  const filePath = (key) => {
    if (!KEY_PATTERN.test(key)) throw new Error('Invalid storage key');
    return path.join(dir, key);
  };
  const sign = (key, exp) => crypto.createHmac('sha256', secret).update(`${key}\n${exp}`).digest('base64url');

  return {
    kind: 'local',
    async put(key, srcFile, _contentType) {
      const dest = filePath(key);
      await fs.mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
      await fs.copyFile(srcFile, dest);
      await fs.chmod(dest, 0o600);
    },
    async signedUrl(key, ttlSeconds = cfg.storage.signedUrlTtlSeconds) {
      const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
      return `/media/${key}?e=${exp}&s=${sign(key, exp)}`;
    },
    async delete(key) {
      await fs.rm(filePath(key), { force: true });
    },
    async exists(key) {
      try { await fs.access(filePath(key)); return true; } catch { return false; }
    },
    // Used by the /media route.
    verify(key, exp, sig) {
      if (!KEY_PATTERN.test(key)) return false;
      const e = Number(exp);
      if (!Number.isInteger(e) || e < Date.now() / 1000) return false;
      const expected = Buffer.from(sign(key, e));
      const given = Buffer.from(String(sig || ''));
      return expected.length === given.length && crypto.timingSafeEqual(expected, given);
    },
    localPath: filePath,
  };
}
