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

export interface StoragePort {
  createPresignedUploadUrl(
    request: PresignedUploadRequest,
  ): Promise<PresignedUploadResult>;
  deleteObject(key: string): Promise<void>;
}
