import { ApiProperty } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export const ALLOWED_UPLOAD_CONTENT_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export class RequestImageUploadDto {
  @ApiProperty({ example: 'front-view.png' })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  fileName!: string;

  @ApiProperty({
    enum: ALLOWED_UPLOAD_CONTENT_TYPES,
    example: 'image/png',
  })
  @IsString()
  @IsIn(ALLOWED_UPLOAD_CONTENT_TYPES)
  contentType!: string;

  @ApiProperty({
    example: 245760,
    description: 'File size in bytes (max 5 MiB)',
  })
  @IsInt()
  @Min(1)
  @Max(5 * 1024 * 1024)
  fileSize!: number;
}
