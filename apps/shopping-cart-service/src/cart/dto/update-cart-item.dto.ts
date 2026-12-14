import { ApiProperty } from '@nestjs/swagger';
import { IsInt, Max, Min } from 'class-validator';

export class UpdateCartItemDto {
  @ApiProperty({
    description: 'New item quantity (0 removes the item from the cart)',
    minimum: 0,
    maximum: 99,
    example: 2,
  })
  @IsInt()
  @Min(0)
  @Max(99)
  quantity!: number;
}
