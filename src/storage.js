import { S3Client } from '@aws-sdk/client-s3'

const bucket = process.env.S3_BUCKET
if (!bucket) throw new Error('S3_BUCKET is required')

export const storageBucket = bucket
const s3Options = {
  endpoint: process.env.S3_ENDPOINT || undefined,
  region: process.env.S3_REGION || 'us-east-1',
  forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
  credentials: process.env.S3_ACCESS_KEY_ID && process.env.S3_SECRET_ACCESS_KEY
    ? { accessKeyId: process.env.S3_ACCESS_KEY_ID, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY }
    : undefined,
}
export const s3 = new S3Client(s3Options)
export const s3Presign = new S3Client({ ...s3Options, endpoint: process.env.S3_PUBLIC_ENDPOINT || s3Options.endpoint })
