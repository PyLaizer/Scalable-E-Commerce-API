import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';

export const ADMIN_STATUS_FILTERS = ['all', 'active', 'inactive'] as const;
export type AdminStatusFilter = (typeof ADMIN_STATUS_FILTERS)[number];

export class QueryAdminCategoriesDto {
  @ApiPropertyOptional({
    enum: ADMIN_STATUS_FILTERS,
    default: 'all',
    description: 'Filter categories by active status',
  })
  @IsOptional()
  @IsIn(ADMIN_STATUS_FILTERS)
  status?: AdminStatusFilter;
}
