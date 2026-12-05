import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import {
  DeleteObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  CATALOG_CONFIG,
  type CatalogConfig,
} from '../config/catalog.config';
import type {
  PresignedUploadRequest,
  PresignedUploadResult,
  StoragePort,
} from './storage.port';

const ALLOWED_IMAGE_MIME_TYPES = new Set<string>([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

const MAX_IMAGE_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MiB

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
