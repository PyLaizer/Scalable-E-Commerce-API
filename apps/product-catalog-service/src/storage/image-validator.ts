import { BadRequestException } from '@nestjs/common';

export const MIN_IMAGE_DIMENSION = 200;
export const MAX_IMAGE_DIMENSION = 4096;
export const MAX_IMAGES_PER_PRODUCT = 5;
export const MAX_IMAGE_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MiB

export type ValidatedImageMimeType = 'image/jpeg' | 'image/png' | 'image/webp';

export interface ValidatedImageMetadata {
  mimeType: ValidatedImageMimeType;
  width: number;
  height: number;
}

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

const JPEG_SOF_MARKERS = new Set<number>([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

function parsePng(buffer: Buffer): ValidatedImageMetadata | null {
  if (buffer.length < 24 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return null;
  }

  const chunkType = buffer.subarray(12, 16).toString('ascii');
  if (chunkType !== 'IHDR') {
    throw new BadRequestException('Invalid PNG image header (missing IHDR chunk)');
  }

  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  return { mimeType: 'image/png', width, height };
}

function parseJpeg(buffer: Buffer): ValidatedImageMetadata | null {
  if (
    buffer.length < 4 ||
    buffer[0] !== 0xff ||
    buffer[1] !== 0xd8 ||
    buffer[2] !== 0xff
  ) {
    return null;
  }

  let offset = 2;
  while (offset + 4 <= buffer.length) {
    // Skip any 0xFF fill bytes before marker
    while (offset < buffer.length && buffer[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= buffer.length) {
      break;
    }

    const marker = buffer[offset]!;
    offset += 1;

    // Standalone markers without length (SOI, EOI, RST0..RST7, TEM)
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }

    if (offset + 2 > buffer.length) {
      break;
    }

    const segmentLength = buffer.readUInt16BE(offset);
    if (segmentLength < 2) {
      throw new BadRequestException('Malformed JPEG segment length');
    }

    if (JPEG_SOF_MARKERS.has(marker)) {
      if (offset + 7 > buffer.length) {
        throw new BadRequestException('Truncated JPEG SOF header');
      }
      const height = buffer.readUInt16BE(offset + 3);
      const width = buffer.readUInt16BE(offset + 5);
      return { mimeType: 'image/jpeg', width, height };
    }

    // SOS (0xDA) marks start of entropy-coded image data — dimensions must appear before SOS
    if (marker === 0xda) {
      break;
    }

    offset += segmentLength;
  }

  throw new BadRequestException(
    'Unable to read JPEG dimensions from image header',
  );
}

function parseWebp(buffer: Buffer): ValidatedImageMetadata | null {
  if (
    buffer.length < 30 ||
    buffer.subarray(0, 4).toString('ascii') !== 'RIFF' ||
    buffer.subarray(8, 12).toString('ascii') !== 'WEBP'
  ) {
    return null;
  }

  const chunkHeader = buffer.subarray(12, 16).toString('ascii');

  if (chunkHeader === 'VP8 ') {
    // Lossy WebP: 3-byte sync code 0x9D 0x01 0x2A at offset 23
    if (
      buffer[23] !== 0x9d ||
      buffer[24] !== 0x01 ||
      buffer[25] !== 0x2a
    ) {
      throw new BadRequestException('Invalid lossy WebP (VP8) header');
    }
    const width = buffer.readUInt16LE(26) & 0x3fff;
    const height = buffer.readUInt16LE(28) & 0x3fff;
    return { mimeType: 'image/webp', width, height };
  }

  if (chunkHeader === 'VP8L') {
    // Lossless WebP: signature byte 0x2F at offset 20
    if (buffer[20] !== 0x2f) {
      throw new BadRequestException('Invalid lossless WebP (VP8L) header');
    }
    const bits = buffer.readUInt32LE(21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    return { mimeType: 'image/webp', width, height };
  }

  if (chunkHeader === 'VP8X') {
    // Extended WebP: 24-bit (width - 1) at offset 24, 24-bit (height - 1) at offset 27
    const width =
      1 + (buffer[24]! | (buffer[25]! << 8) | (buffer[26]! << 16));
    const height =
      1 + (buffer[27]! | (buffer[28]! << 8) | (buffer[29]! << 16));
    return { mimeType: 'image/webp', width, height };
  }

  throw new BadRequestException(`Unsupported WebP chunk format "${chunkHeader}"`);
}

export function validateImageBuffer(buffer: Buffer): ValidatedImageMetadata {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
    throw new BadRequestException(
      'Uploaded file is empty or too small to be a valid image',
    );
  }

  const metadata = parsePng(buffer) ?? parseJpeg(buffer) ?? parseWebp(buffer);
  if (!metadata) {
    throw new BadRequestException(
      'Uploaded file is not a valid JPEG, PNG, or WebP image',
    );
  }

  if (
    metadata.width < MIN_IMAGE_DIMENSION ||
    metadata.height < MIN_IMAGE_DIMENSION
  ) {
    throw new BadRequestException(
      `Image dimensions (${metadata.width}x${metadata.height}) are too small. Minimum allowed is ${MIN_IMAGE_DIMENSION}x${MIN_IMAGE_DIMENSION} pixels.`,
    );
  }

  if (
    metadata.width > MAX_IMAGE_DIMENSION ||
    metadata.height > MAX_IMAGE_DIMENSION
  ) {
    throw new BadRequestException(
      `Image dimensions (${metadata.width}x${metadata.height}) exceed the maximum allowed ${MAX_IMAGE_DIMENSION}x${MAX_IMAGE_DIMENSION} pixels.`,
    );
  }

  return metadata;
}
