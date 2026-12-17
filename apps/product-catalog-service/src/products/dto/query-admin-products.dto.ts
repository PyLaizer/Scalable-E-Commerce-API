import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import {
  ADMIN_STATUS_FILTERS,
  type AdminStatusFilter,
} from '../../categories/dto/query-admin-categories.dto';
import { QueryProductsDto } from './query-products.dto';

export class QueryAdminProductsDto extends QueryProductsDto {
  @ApiPropertyOptional({
    enum: ADMIN_STATUS_FILTERS,
    default: 'all',
    description: 'Filter products by active status',
  })
  @IsOptional()
  @IsIn(ADMIN_STATUS_FILTERS)
  status?: AdminStatusFilter;
}
