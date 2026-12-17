import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { USER_ROLES } from '@ecommerce/contracts';
import { GatewayAuthGuard } from '../common/gateway-auth.guard';
import { Roles } from '../common/roles.decorator';
import { RolesGuard } from '../common/roles.guard';
import { RequestImageUploadDto } from '../products/dto/request-image-upload.dto';
import type { PresignedUploadResult } from '../storage/storage.port';
import {
  CategoriesService,
  type CategoryView,
} from './categories.service';
import { CreateCategoryDto } from './dto/create-category.dto';
import { QueryAdminCategoriesDto } from './dto/query-admin-categories.dto';
import { SetCategoryImageDto } from './dto/set-category-image.dto';
import { UpdateCategoryDto } from './dto/update-category.dto';

@ApiTags('Categories')
@Controller('api/v1/categories')
export class CategoriesController {
  constructor(private readonly categoriesService: CategoriesService) {}

  @Get()
  @ApiOperation({ summary: 'List all active categories' })
  @ApiResponse({ status: 200, description: 'Active categories retrieved' })
  listActive(): Promise<CategoryView[]> {
    return this.categoriesService.listActive();
  }

  @Get('admin/all')
  @UseGuards(GatewayAuthGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'List all categories including inactive ones (Admin)',
  })
  @ApiResponse({ status: 200, description: 'Categories retrieved' })
  listAllAdmin(
    @Query() query: QueryAdminCategoriesDto,
  ): Promise<CategoryView[]> {
    return this.categoriesService.listAllAdmin(query.status);
  }

  @Get(':idOrSlug')
  @ApiOperation({ summary: 'Get category by ID or slug' })
  @ApiResponse({ status: 200, description: 'Category retrieved' })
  @ApiResponse({ status: 404, description: 'Category not found' })
  findByIdOrSlug(@Param('idOrSlug') idOrSlug: string): Promise<CategoryView> {
    return this.categoriesService.findByIdOrSlug(idOrSlug);
  }

  @Post()
  @UseGuards(GatewayAuthGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create a new category (Admin)' })
  @ApiResponse({ status: 201, description: 'Category created' })
  @ApiResponse({ status: 409, description: 'Category slug already exists' })
  create(@Body() dto: CreateCategoryDto): Promise<CategoryView> {
    return this.categoriesService.create(dto);
  }

  @Patch(':id')
  @UseGuards(GatewayAuthGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update a category (Admin)' })
  @ApiResponse({ status: 200, description: 'Category updated' })
  @ApiResponse({ status: 404, description: 'Category not found' })
  update(
    @Param('id') id: string,
    @Body() dto: UpdateCategoryDto,
  ): Promise<CategoryView> {
    return this.categoriesService.update(id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @UseGuards(GatewayAuthGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Deactivate a category (Admin)' })
  @ApiResponse({ status: 200, description: 'Category deactivated' })
  @ApiResponse({
    status: 409,
    description: 'Category still has active products',
  })
  deactivate(@Param('id') id: string): Promise<CategoryView> {
    return this.categoriesService.deactivate(id);
  }

  @Post(':id/image/upload-url')
  @UseGuards(GatewayAuthGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Generate a presigned S3/MinIO upload URL for a category image (Admin)',
  })
  @ApiResponse({ status: 201, description: 'Presigned upload URL generated' })
  requestImageUploadUrl(
    @Param('id') id: string,
    @Body() dto: RequestImageUploadDto,
  ): Promise<PresignedUploadResult> {
    return this.categoriesService.requestImageUploadUrl(id, dto);
  }

  @Patch(':id/image')
  @UseGuards(GatewayAuthGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Attach or replace a category cover image (Admin)',
  })
  @ApiResponse({ status: 200, description: 'Category image updated' })
  setImage(
    @Param('id') id: string,
    @Body() dto: SetCategoryImageDto,
  ): Promise<CategoryView> {
    return this.categoriesService.setImage(id, dto);
  }

  @Delete(':id/image')
  @HttpCode(HttpStatus.OK)
  @UseGuards(GatewayAuthGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Remove a category cover image and delete from storage (Admin)',
  })
  @ApiResponse({ status: 200, description: 'Category image removed' })
  removeImage(@Param('id') id: string): Promise<CategoryView> {
    return this.categoriesService.removeImage(id);
  }
}
