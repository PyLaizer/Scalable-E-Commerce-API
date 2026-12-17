export const STORAGE_PORT = Symbol('STORAGE_PORT');

export interface PresignedUploadRequest {
  key: string;
  contentType: string;
  contentLength: number;
}

export interface PresignedUploadResult {
  uploadUrl: string;
  publicUrl: string;
  key: string;
  expiresInSeconds: number;
}

export interface StoredObjectHeader {
  contentType?: string;
  contentLength: number;
  headerBytes: Buffer;
}

export interface StoragePort {
  createPresignedUploadUrl(
    request: PresignedUploadRequest,
  ): Promise<PresignedUploadResult>;
  getObjectHeader(
    key: string,
    maxBytes?: number,
  ): Promise<StoredObjectHeader | null>;
  deleteObject(key: string): Promise<void>;
}
