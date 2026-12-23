import {
  CreateBucketCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { type EnvoyStorageEnv, getEnv } from "./env";

export function getS3ClientOptions(env: EnvoyStorageEnv) {
  return {
    region: env.ENVOY_S3_REGION,
    endpoint: env.ENVOY_S3_ENDPOINT.replace(/\/+$/, ""),
    // The denizlg24 cloud gateway exposes buckets below /v2 and intentionally
    // supports path-style addressing only.
    forcePathStyle: true,
    credentials: {
      accessKeyId: env.ENVOY_S3_ACCESS_KEY_ID,
      secretAccessKey: env.ENVOY_S3_SECRET_ACCESS_KEY,
    },
  } as const;
}

let primaryClient: S3Client | undefined;
let ensureBucketPromise: Promise<void> | undefined;

function getPrimaryClient() {
  primaryClient ??= new S3Client(getS3ClientOptions(getEnv()));
  return primaryClient;
}

function isNotFound(error: unknown) {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as {
    name?: string;
    $metadata?: { httpStatusCode?: number };
  };
  return (
    candidate.name === "NoSuchBucket" ||
    candidate.name === "NoSuchKey" ||
    candidate.name === "NotFound" ||
    candidate.$metadata?.httpStatusCode === 404
  );
}

async function objectExistsAt(client: S3Client, bucket: string, key: string) {
  try {
    await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return true;
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
}

export async function ensureBucket() {
  ensureBucketPromise ??= (async () => {
    const env = getEnv();
    try {
      await getPrimaryClient().send(
        new HeadBucketCommand({ Bucket: env.ENVOY_S3_BUCKET }),
      );
    } catch (error) {
      if (!isNotFound(error)) throw error;
      await getPrimaryClient().send(
        new CreateBucketCommand({ Bucket: env.ENVOY_S3_BUCKET }),
      );
    }
  })();

  try {
    await ensureBucketPromise;
  } catch (error) {
    ensureBucketPromise = undefined;
    throw error;
  }
}

export async function getUploadUrl(key: string, expiresInSeconds = 300) {
  await ensureBucket();
  const command = new PutObjectCommand({
    Bucket: getEnv().ENVOY_S3_BUCKET,
    Key: key,
  });
  const url = await getSignedUrl(getPrimaryClient(), command, {
    expiresIn: expiresInSeconds,
  });
  return { method: "PUT", url } as const;
}

export async function getDownloadUrl(key: string, expiresInSeconds = 300) {
  await ensureBucket();
  const url = await getSignedUrl(
    getPrimaryClient(),
    new GetObjectCommand({ Bucket: getEnv().ENVOY_S3_BUCKET, Key: key }),
    { expiresIn: expiresInSeconds },
  );
  return { method: "GET", url } as const;
}

export async function objectExists(key: string) {
  await ensureBucket();
  return objectExistsAt(getPrimaryClient(), getEnv().ENVOY_S3_BUCKET, key);
}

export function blobKey(userId: string, projectId: string, hash: string) {
  return `${userId}/${projectId}/blobs/${hash}.blob`;
}

export function manifestKey(userId: string, projectId: string, hash: string) {
  return `${userId}/${projectId}/manifests/${hash}.enc`;
}

export function commitKey(userId: string, projectId: string, hash: string) {
  return `${userId}/${projectId}/commits/${hash}.enc`;
}
