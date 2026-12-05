import {
  CreateBucketCommand,
  GetObjectCommand,
  HeadBucketCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { env } from './env';

// Services keep keys in Postgres and immutable bytes (snapshots, PDFs, OMR sheets) here.

function client(endpoint: string) {
  return new S3Client({
    endpoint,
    region: env.s3.region,
    forcePathStyle: true,
    credentials: { accessKeyId: env.s3.accessKey, secretAccessKey: env.s3.secretKey },
  });
}

// Two clients: internal endpoint for reads/writes, public endpoint only to sign URLs browsers can reach.
const s3 = client(env.s3.endpoint);
const publicS3 = client(env.s3.publicEndpoint);
const Bucket = env.s3.bucket;

export const storage = {
  // Tolerates another service creating the bucket concurrently at boot.
  async ensureBucket(): Promise<void> {
    try {
      await s3.send(new HeadBucketCommand({ Bucket }));
    } catch {
      try {
        await s3.send(new CreateBucketCommand({ Bucket }));
      } catch (e: any) {
        if (!/BucketAlready/.test(e?.name ?? '')) throw e;
      }
    }
  },

  async put(key: string, body: Buffer | string, contentType: string): Promise<void> {
    await s3.send(new PutObjectCommand({ Bucket, Key: key, Body: body, ContentType: contentType }));
  },

  async get(key: string): Promise<Buffer> {
    const out = await s3.send(new GetObjectCommand({ Bucket, Key: key }));
    return Buffer.from(await out.Body!.transformToByteArray());
  },

  async remove(key: string): Promise<void> {
    await s3.send(new DeleteObjectCommand({ Bucket, Key: key }));
  },

  async exists(key: string): Promise<boolean> {
    try {
      await s3.send(new HeadObjectCommand({ Bucket, Key: key }));
      return true;
    } catch {
      return false;
    }
  },

  async signedUrl(key: string, seconds = 300): Promise<string> {
    return getSignedUrl(publicS3, new GetObjectCommand({ Bucket, Key: key }), { expiresIn: seconds });
  },
};
