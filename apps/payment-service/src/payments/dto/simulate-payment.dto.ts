import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export type SimulatedPaymentOutcome = 'succeeded' | 'failed';

export class SimulatePaymentDto {
  @ApiProperty({
    description: 'Simulated payment outcome in non-production MOCK mode',
    enum: ['succeeded', 'failed'],
    example: 'succeeded',
  })
  @IsIn(['succeeded', 'failed'])
  outcome!: SimulatedPaymentOutcome;

  @ApiPropertyOptional({
    description: 'Optional failure reason when simulating a failed payment',
    example: 'Card declined by issuer',
    maxLength: 500,
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  failureReason?: string;
}
