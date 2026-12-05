import { ApiProperty } from '@nestjs/swagger';
import { IsInt, Min } from 'class-validator';

export class UpdateInventoryDto {
  @ApiProperty({
    example: 100,
    description: 'New total stock quantity (must be >= currently reserved quantity)',
  })
  @IsInt()
  @Min(0)
  stockQuantity!: number;
}
