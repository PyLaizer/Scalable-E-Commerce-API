import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import {
  ORDER_STATUSES,
  type OrderStatusType,
} from '../../domain/order-state-machine';

export class UpdateOrderStatusDto {
  @ApiProperty({ enum: Object.values(ORDER_STATUSES) })
  @IsIn(Object.values(ORDER_STATUSES))
  status!: OrderStatusType;

  @ApiPropertyOptional({ example: 'Fulfilled at warehouse', maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @ApiPropertyOptional({ example: 'UPS', maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  carrier?: string;

  @ApiPropertyOptional({ example: '1Z999AA10123456784', maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  trackingNumber?: string;
}
