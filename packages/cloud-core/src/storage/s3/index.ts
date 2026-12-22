export {
  assertPayloadHash,
  extractS3AccessKeyId,
  normalizeS3HeaderValue,
  requestPayloadHash,
  type S3SigningCredential,
  verifyS3Request,
} from "./auth";
export {
  decryptS3Secret,
  encryptS3Secret,
  ensureLegacyS3Credential,
  hashS3Secret,
  issueS3Credential,
  listLegacyS3Credentials,
  listProjectS3Credentials,
  type ProjectS3CredentialMetadata,
  type ResolvedS3Credential,
  revokeProjectS3Credential,
  type S3CredentialProvider,
  S3CredentialResolver,
} from "./credentials";
export {
  escapeXml,
  S3Error,
  s3ErrorResponse,
  xmlResponse,
} from "./errors";
export {
  renderS3ReadCacheMetrics,
  S3ReadCache,
  type S3ReadCacheConfig,
  type S3ReadCacheStats,
} from "./read-cache";
export {
  initializeS3,
  type S3ApiConfig,
  s3Routes,
} from "./routes";
export {
  type BucketUsage,
  bucketUsage,
  createBucket,
  deleteBucket,
  deleteObject,
  getObjectFile,
  getObjectMetadata,
  headBucket,
  initS3Store,
  listBuckets,
  listBucketUsage,
  listObjects,
  putObject,
  type S3StoreConfig,
  validateObjectKey,
} from "./store";
export {
  type CompletedPart,
  decodeXml,
  parseCompletedParts,
  parseDeleteObjects,
} from "./xml";
