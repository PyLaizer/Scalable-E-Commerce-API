import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  MinLength,
} from 'class-validator';

export class SetCategoryImageDto {
  @ApiProperty({
    example: 'categories/65f1a2b3c4d5e6f7a8b9c0d1/uuid-electronics.png',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(512)
  key!: string;

  @ApiProperty({
    example:
      'http://localhost:9000/product-images/categories/65f1a2b3c4d5e6f7a8b9c0d1/uuid-electronics.png',
  })
  @IsUrl({ require_tld: false })
  url!: string;

  @ApiPropertyOptional({ example: 'Electronics category cover' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  alt?: string;
}
