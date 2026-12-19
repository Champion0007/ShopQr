import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { env } from "../config/env.js";

export type StorageUploadInput = {
  key: string;
  buffer: Buffer;
  contentType: string;
};

export interface StorageAdapter {
  upload(input: StorageUploadInput): Promise<void>;
  readBuffer(key: string): Promise<Buffer>;
  delete(key: string): Promise<boolean>;
  exists(key: string): Promise<boolean>;
  getSignedDownloadUrl(
    key: string,
    options?: { expiresInSeconds?: number },
  ): Promise<string>;
}

function normalizeKey(key: string) {
  const cleanedKey = key.replace(/^\/+/, "").replace(/\\/g, "/");
  if (!cleanedKey || cleanedKey.includes("..") || cleanedKey.startsWith("/")) {
    throw new Error("Invalid storage key");
  }
  return cleanedKey;
}

function validateSignedUrlTtl(value: number) {
  if (!Number.isInteger(value) || value < 1 || value > 604800) {
    throw new Error("Signed download URL lifetime must be between 1 and 604800 seconds");
  }
  return value;
}

export function isValidDocumentStorageKey(key: unknown): key is string {
  return typeof key === "string" &&
    /^documents\/[a-f\d]{24}\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:pdf|png|jpg)$/i.test(key);
}

function isNotFoundError(error: unknown) {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return candidate.$metadata?.httpStatusCode === 404 ||
    candidate.name === "NoSuchKey" || candidate.name === "NotFound";
}

class LocalStorageAdapter implements StorageAdapter {
  private getAbsolutePath(key: string) {
    const storageKey = normalizeKey(key);
    const absoluteBase = path.resolve(env.UPLOAD_DIR);
    const absolutePath = path.resolve(absoluteBase, storageKey);
    if (
      absolutePath !== absoluteBase &&
      !absolutePath.startsWith(`${absoluteBase}${path.sep}`)
    ) {
      throw new Error("Invalid storage key");
    }
    return absolutePath;
  }

  async upload({ key, buffer }: StorageUploadInput) {
    const resolvedPath = this.getAbsolutePath(key);
    await mkdir(path.dirname(resolvedPath), { recursive: true });
    await writeFile(resolvedPath, buffer, { flag: "wx", mode: 0o600 });
  }

  async readBuffer(key: string) {
    return readFile(this.getAbsolutePath(key));
  }

  async delete(key: string) {
    const resolvedPath = this.getAbsolutePath(key);
    if (!(await this.exists(key))) return false;
    await rm(resolvedPath, { force: true });
    return true;
  }

  async exists(key: string) {
    try {
      await stat(this.getAbsolutePath(key));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }

  async getSignedDownloadUrl(
    key: string,
    options: { expiresInSeconds?: number } = {},
  ) {
    const expiresInSeconds = validateSignedUrlTtl(options.expiresInSeconds ?? 60);
    return `local-private://document:${encodeURIComponent(normalizeKey(key))}?expiresIn=${expiresInSeconds}`;
  }
}

export class S3StorageAdapter implements StorageAdapter {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(client?: S3Client, bucket?: string) {
    if (client && bucket) {
      this.client = client;
      this.bucket = bucket;
      return;
    }
    if (!env.S3_BUCKET || !env.S3_REGION) {
      throw new Error("S3 storage is configured but bucket/region values are missing");
    }
    this.bucket = env.S3_BUCKET;
    this.client = new S3Client({
      region: env.S3_REGION,
      endpoint: env.S3_ENDPOINT,
      credentials:
        env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY
          ? {
              accessKeyId: env.S3_ACCESS_KEY_ID,
              secretAccessKey: env.S3_SECRET_ACCESS_KEY,
            }
          : undefined,
      forcePathStyle: true,
    });
  }

  async upload({ key, buffer, contentType }: StorageUploadInput) {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: normalizeKey(key),
        Body: buffer,
        ContentType: contentType,
        ACL: "private",
      }),
    );
  }

  async readBuffer(key: string) {
    const result = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: normalizeKey(key),
      }),
    );
    const body = result.Body;
    if (!body) {
      throw new Error("Document content was not returned by the storage provider");
    }
    const chunks: Buffer[] = [];
    for await (const chunk of body as AsyncIterable<Uint8Array>) {
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }

  async delete(key: string) {
    const normalizedKey = normalizeKey(key);
    if (!(await this.exists(normalizedKey))) return false;
    let keyMarker: string | undefined;
    let versionIdMarker: string | undefined;
    let isTruncated = false;
    do {
      const listed = await this.client.send(new ListObjectVersionsCommand({
        Bucket: this.bucket,
        Prefix: normalizedKey,
        KeyMarker: keyMarker,
        VersionIdMarker: versionIdMarker,
      }));
      const versions = [...(listed.Versions ?? []), ...(listed.DeleteMarkers ?? [])]
        .filter((version) => version.Key === normalizedKey && version.VersionId)
        .map((version) => ({ Key: normalizedKey, VersionId: version.VersionId }));
      if (versions.length > 0) {
        const deleted = await this.client.send(new DeleteObjectsCommand({
          Bucket: this.bucket,
          Delete: { Objects: versions, Quiet: true },
        }));
        if (deleted.Errors?.length) {
          throw Object.assign(new Error("S3 object version deletion failed"), { code: "S3_VERSION_DELETE_FAILED" });
        }
      }
      isTruncated = listed.IsTruncated === true;
      keyMarker = listed.NextKeyMarker;
      versionIdMarker = listed.NextVersionIdMarker;
      if (isTruncated && !keyMarker && !versionIdMarker) {
        throw Object.assign(new Error("S3 object version listing did not advance"), { code: "S3_VERSION_LIST_STALLED" });
      }
    } while (isTruncated);
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: normalizedKey }));
    return !(await this.exists(normalizedKey));
  }

  async exists(key: string) {
    try {
      await this.client.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: normalizeKey(key),
        }),
      );
      return true;
    } catch (error) {
      if (isNotFoundError(error)) return false;
      throw error;
    }
  }

  async getSignedDownloadUrl(
    key: string,
    options: { expiresInSeconds?: number } = {},
  ) {
    const expiresInSeconds = validateSignedUrlTtl(options.expiresInSeconds ?? 60);
    return getSignedUrl(
      this.client,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: normalizeKey(key),
      }),
      { expiresIn: expiresInSeconds },
    );
  }
}

export const storageService: StorageAdapter =
  env.STORAGE_PROVIDER === "s3" ? new S3StorageAdapter() : new LocalStorageAdapter();
