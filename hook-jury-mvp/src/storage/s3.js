// Production storage: any S3-compatible private bucket (AWS S3, Cloudflare R2,
// Backblaze B2, MinIO). Objects are encrypted at rest (SSE) and only served via
// presigned GET URLs that expire after a few minutes.
import fs from 'node:fs';
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export function createS3Storage(cfg) {
  const s = cfg.storage.s3;
  if (!s.bucket) throw new Error('S3_BUCKET is required when STORAGE_DRIVER=s3');
  const client = new S3Client({
    region: s.region,
    endpoint: s.endpoint,
    forcePathStyle: s.forcePathStyle,
    credentials: s.accessKeyId ? { accessKeyId: s.accessKeyId, secretAccessKey: s.secretAccessKey } : undefined,
  });
  // R2 encrypts everything at rest automatically and rejects the SSE header.
  const sse = process.env.S3_SSE === 'none' ? {} : { ServerSideEncryption: 'AES256' };

  return {
    kind: 's3',
    async put(key, srcFile, contentType) {
      const { size } = fs.statSync(srcFile);
      await client.send(new PutObjectCommand({
        Bucket: s.bucket, Key: key, Body: fs.createReadStream(srcFile), ContentLength: size,
        ContentType: contentType, CacheControl: 'private, no-store', ...sse,
      }));
    },
    async signedUrl(key, ttlSeconds = cfg.storage.signedUrlTtlSeconds) {
      return getSignedUrl(client, new GetObjectCommand({
        Bucket: s.bucket, Key: key, ResponseCacheControl: 'private, no-store',
      }), { expiresIn: ttlSeconds });
    },
    async delete(key) {
      await client.send(new DeleteObjectCommand({ Bucket: s.bucket, Key: key }));
    },
    async exists(key) {
      try { await client.send(new HeadObjectCommand({ Bucket: s.bucket, Key: key })); return true; }
      catch { return false; }
    },
  };
}
