import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  CATALOG_CONFIG,
  type CatalogConfig,
} from '../config/catalog.config';
import { MAX_IMAGE_FILE_SIZE_BYTES } from './image-validator';
import type {
  PresignedUploadRequest,
  PresignedUploadResult,
  StoragePort,
  StoredObjectHeader,
} from './storage.port';

const ALLOWED_IMAGE_MIME_TYPES = new Set<string>([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

const DEFAULT_HEADER_READ_BYTES = 65_536;

function parseTotalSizeFromContentRange(
  contentRange: string | undefined,
  fallbackLength: number | undefined,
): number {
  if (contentRange) {
    const slashIndex = contentRange.lastIndexOf('/');
    if (slashIndex !== -1) {
      const parsed = Number.parseInt(contentRange.slice(slashIndex + 1), 10);
      if (Number.isFinite(parsed) && parsed >= 0) {
        return parsed;
      }
    }
  }
  return fallbackLength ?? 0;
}

function isNotFoundS3Error(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const err = error as {
    name?: string;
    Code?: string;
    $metadata?: { httpStatusCode?: number };
  };
  return (
    err.name === 'NoSuchKey' ||
    err.name === 'NotFound' ||
    err.Code === 'NoSuchKey' ||
    err.$metadata?.httpStatusCode === 404
  );
}

@Injectable()
export class S3StorageAdapter implements StoragePort {
  private readonly logger = new Logger(S3StorageAdapter.name);
  private readonly client: S3Client;

  constructor(
    @Inject(CATALOG_CONFIG)
    private readonly config: CatalogConfig,
  ) {
    this.client = new S3Client({
      endpoint: config.s3.endpoint,
      region: config.s3.region,
      forcePathStyle: config.s3.forcePathStyle,
      credentials: {
        accessKeyId: config.s3.accessKey,
        secretAccessKey: config.s3.secretKey,
      },
    });
  }

  async createPresignedUploadUrl(
    request: PresignedUploadRequest,
  ): Promise<PresignedUploadResult> {
    if (!ALLOWED_IMAGE_MIME_TYPES.has(request.contentType)) {
      throw new BadRequestException(
        `Unsupported content type "${request.contentType}". Allowed types: ${Array.from(ALLOWED_IMAGE_MIME_TYPES).join(', ')}`,
      );
    }

    if (
      !Number.isFinite(request.contentLength) ||
      request.contentLength <= 0 ||
      request.contentLength > MAX_IMAGE_FILE_SIZE_BYTES
    ) {
      throw new BadRequestException(
        `Invalid file size. File must be between 1 byte and ${MAX_IMAGE_FILE_SIZE_BYTES} bytes (5 MiB).`,
      );
    }

    const command = new PutObjectCommand({
      Bucket: this.config.s3.bucket,
      Key: request.key,
      ContentType: request.contentType,
      ContentLength: request.contentLength,
    });

    const expiresInSeconds = this.config.s3.presignedUrlExpiresInSeconds;
    const uploadUrl = await getSignedUrl(this.client, command, {
      expiresIn: expiresInSeconds,
    });

    const normalizedBaseUrl = this.config.s3.publicUrl.replace(/\/+$/, '');
    const publicUrl = `${normalizedBaseUrl}/${this.config.s3.bucket}/${request.key}`;

    return {
      uploadUrl,
      publicUrl,
      key: request.key,
      expiresInSeconds,
    };
  }

  async getObjectHeader(
    key: string,
    maxBytes = DEFAULT_HEADER_READ_BYTES,
  ): Promise<StoredObjectHeader | null> {
    try {
      const safeMaxBytes = Math.max(1, Math.floor(maxBytes));
      const response = await this.client.send(
        new GetObjectCommand({
          Bucket: this.config.s3.bucket,
          Key: key,
          Range: `bytes=0-${safeMaxBytes - 1}`,
        }),
      );

      const bytes = response.Body
        ? Buffer.from(await response.Body.transformToByteArray())
        : Buffer.alloc(0);

      const totalLength = parseTotalSizeFromContentRange(
        response.ContentRange,
        response.ContentLength ?? bytes.length,
      );

      return {
        contentType: response.ContentType,
        contentLength: totalLength,
        headerBytes: bytes,
      };
    } catch (error: unknown) {
      if (isNotFoundS3Error(error)) {
        return null;
      }
      throw error;
    }
  }

  async deleteObject(key: string): Promise<void> {
    try {
      await this.client.send(
        new DeleteObjectCommand({
          Bucket: this.config.s3.bucket,
          Key: key,
        }),
      );
    } catch (error) {
      this.logger.warn(
        `Failed to delete object "${key}" from bucket "${this.config.s3.bucket}": ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      throw error;
    }
  }
}
