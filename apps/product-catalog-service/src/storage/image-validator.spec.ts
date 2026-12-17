import { BadRequestException } from '@nestjs/common';
import {
  MAX_IMAGE_DIMENSION,
  MIN_IMAGE_DIMENSION,
  validateImageBuffer,
} from './image-validator';

function buildPngHeader(width: number, height: number): Buffer {
  const buf = Buffer.alloc(24);
  // PNG magic signature
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  // IHDR length (13) + chunk type "IHDR"
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function buildJpegHeader(width: number, height: number): Buffer {
  const buf = Buffer.alloc(13);
  buf[0] = 0xff;
  buf[1] = 0xd8; // SOI
  buf[2] = 0xff;
  buf[3] = 0xc0; // SOF0
  buf.writeUInt16BE(9, 4); // segment length
  buf[6] = 8; // precision
  buf.writeUInt16BE(height, 7);
  buf.writeUInt16BE(width, 9);
  return buf;
}

function buildWebpVp8xHeader(width: number, height: number): Buffer {
  const buf = Buffer.alloc(30);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(22, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  buf.writeUInt32LE(10, 16);
  const wMinus1 = width - 1;
  const hMinus1 = height - 1;
  buf[24] = wMinus1 & 0xff;
  buf[25] = (wMinus1 >> 8) & 0xff;
  buf[26] = (wMinus1 >> 16) & 0xff;
  buf[27] = hMinus1 & 0xff;
  buf[28] = (hMinus1 >> 8) & 0xff;
  buf[29] = (hMinus1 >> 16) & 0xff;
  return buf;
}

describe('validateImageBuffer', () => {
  it('accepts valid PNG, JPEG, and WebP buffers within allowed dimensions', () => {
    expect(validateImageBuffer(buildPngHeader(800, 600))).toEqual({
      mimeType: 'image/png',
      width: 800,
      height: 600,
    });

    expect(validateImageBuffer(buildJpegHeader(1200, 900))).toEqual({
      mimeType: 'image/jpeg',
      width: 1200,
      height: 900,
    });

    expect(validateImageBuffer(buildWebpVp8xHeader(1024, 1024))).toEqual({
      mimeType: 'image/webp',
      width: 1024,
      height: 1024,
    });
  });

  it('accepts exact min and max boundary dimensions', () => {
    expect(
      validateImageBuffer(
        buildPngHeader(MIN_IMAGE_DIMENSION, MIN_IMAGE_DIMENSION),
      ),
    ).toEqual({
      mimeType: 'image/png',
      width: MIN_IMAGE_DIMENSION,
      height: MIN_IMAGE_DIMENSION,
    });

    expect(
      validateImageBuffer(
        buildPngHeader(MAX_IMAGE_DIMENSION, MAX_IMAGE_DIMENSION),
      ),
    ).toEqual({
      mimeType: 'image/png',
      width: MAX_IMAGE_DIMENSION,
      height: MAX_IMAGE_DIMENSION,
    });
  });

  it('rejects disguised non-image files (HTML, JS, ELF/EXE)', () => {
    const fakeHtml = Buffer.from('<html><script>alert(1)</script></html>', 'utf-8');
    const fakeExe = Buffer.from('MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00\xff\xff', 'binary');

    expect(() => validateImageBuffer(fakeHtml)).toThrow(BadRequestException);
    expect(() => validateImageBuffer(fakeExe)).toThrow(BadRequestException);
    expect(() => validateImageBuffer(Buffer.alloc(4))).toThrow(BadRequestException);
  });

  it('rejects images smaller than 200x200 or larger than 4096x4096', () => {
    expect(() => validateImageBuffer(buildPngHeader(199, 500))).toThrow(
      BadRequestException,
    );
    expect(() => validateImageBuffer(buildJpegHeader(500, 100))).toThrow(
      BadRequestException,
    );
    expect(() => validateImageBuffer(buildPngHeader(4097, 1000))).toThrow(
      BadRequestException,
    );
    expect(() => validateImageBuffer(buildWebpVp8xHeader(1000, 5000))).toThrow(
      BadRequestException,
    );
  });
});
