import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  MinLength,
} from 'class-validator';

export class AttachProductImageDto {
  @ApiProperty({
    example: 'products/65f1a2b3c4d5e6f7a8b9c0d1/uuid-front-view.png',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(512)
  key!: string;

  @ApiProperty({
    example:
      'http://localhost:9000/product-images/products/65f1a2b3c4d5e6f7a8b9c0d1/uuid-front-view.png',
  })
  @IsUrl({ require_tld: false })
  url!: string;

  @ApiPropertyOptional({ example: 'Front view of wireless headphones' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  alt?: string;

  @ApiPropertyOptional({ example: true, default: false })
  @IsOptional()
  @IsBoolean()
  isPrimary?: boolean;
}
