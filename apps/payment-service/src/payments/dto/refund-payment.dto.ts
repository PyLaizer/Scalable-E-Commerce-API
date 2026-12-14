import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';

export class RefundPaymentDto {
  @ApiPropertyOptional({
    description:
      'Optional refund amount in cents (defaults to full payment amount if omitted)',
    example: 2500,
    minimum: 1,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  amountCents?: number;

  @ApiPropertyOptional({
    description: 'Optional reason for issuing the refund',
    example: 'Customer requested cancellation before shipment',
    maxLength: 500,
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
