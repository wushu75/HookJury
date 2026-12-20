// Private object storage. Videos never live in the public web directory or the
// database; they are only reachable through short-lived signed URLs.
import { createLocalStorage } from './local.js';
import { createS3Storage } from './s3.js';

export function createStorage(cfg) {
  if (cfg.storage.driver === 's3') return createS3Storage(cfg);
  if (cfg.storage.driver === 'local') {
    if (cfg.isProd && process.env.ALLOW_LOCAL_STORAGE_IN_PRODUCTION !== 'true') {
      throw new Error('STORAGE_DRIVER=local is for development. Use STORAGE_DRIVER=s3 in production.');
    }
    return createLocalStorage(cfg);
  }
  throw new Error(`Unknown STORAGE_DRIVER "${cfg.storage.driver}"`);
}

export { newStorageKey, KEY_PATTERN } from './keys.js';
