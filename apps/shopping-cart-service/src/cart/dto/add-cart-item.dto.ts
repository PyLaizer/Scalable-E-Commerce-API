import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsNotEmpty, IsString, Max, Min } from 'class-validator';

export class AddCartItemDto {
  @ApiProperty({
    description: 'Product identifier from Product Catalog Service',
    example: '6650c2b3f1a4c8d9e0f1a2b3',
  })
  @IsString()
  @IsNotEmpty()
  productId!: string;

  @ApiProperty({
    description: 'Quantity to add to the cart (1 to 99)',
    minimum: 1,
    maximum: 99,
    example: 1,
  })
  @IsInt()
  @Min(1)
  @Max(99)
  quantity!: number;
}
