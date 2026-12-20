import crypto from 'node:crypto';

// Unguessable object key. The extension only helps content-type detection.
export function newStorageKey(ext) {
  return `clips/${crypto.randomBytes(24).toString('base64url')}.${ext}`;
}

export const KEY_PATTERN = /^clips\/[A-Za-z0-9_-]{32}\.(mp4|webm)$/;
