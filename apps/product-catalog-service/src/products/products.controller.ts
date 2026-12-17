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
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { USER_ROLES, type PaginatedResponse } from '@ecommerce/contracts';
import { GatewayAuthGuard } from '../common/gateway-auth.guard';
import { Roles } from '../common/roles.decorator';
import { RolesGuard } from '../common/roles.guard';
import type { PresignedUploadResult } from '../storage/storage.port';
import { AttachProductImageDto } from './dto/attach-product-image.dto';
import { BatchProductsDto } from './dto/batch-products.dto';
import { CreateProductDto } from './dto/create-product.dto';
import { QueryAdminProductsDto } from './dto/query-admin-products.dto';
import { QueryProductsDto } from './dto/query-products.dto';
import { RequestImageUploadDto } from './dto/request-image-upload.dto';
import { UpdateInventoryDto } from './dto/update-inventory.dto';
import { UpdateProductDto } from './dto/update-product.dto';
import { ProductsService, type ProductView } from './products.service';

@ApiTags('Products')
@Controller('api/v1/products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get()
  @ApiOperation({ summary: 'List active products with filtering and pagination' })
  @ApiResponse({ status: 200, description: 'Paginated list of products' })
  findAll(
    @Query() query: QueryProductsDto,
  ): Promise<PaginatedResponse<ProductView>> {
    return this.productsService.findAll(query);
  }

  @Get('admin/all')
  @UseGuards(GatewayAuthGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'List all products including inactive ones with filtering and pagination (Admin)',
  })
  @ApiResponse({ status: 200, description: 'Paginated list of products' })
  findAllAdmin(
    @Query() query: QueryAdminProductsDto,
  ): Promise<PaginatedResponse<ProductView>> {
    return this.productsService.findAllAdmin(query);
  }

  @Post('batch')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Fetch multiple active products by IDs (used by Cart Service)',
  })
  @ApiResponse({ status: 200, description: 'Matching active products retrieved' })
  findBatch(@Body() dto: BatchProductsDto): Promise<ProductView[]> {
    return this.productsService.findBatch(dto.productIds);
  }

  @Get(':idOrSlug')
  @ApiOperation({ summary: 'Get active product by ID or slug' })
  @ApiResponse({ status: 200, description: 'Product retrieved' })
  @ApiResponse({ status: 404, description: 'Product not found' })
  findByIdOrSlug(@Param('idOrSlug') idOrSlug: string): Promise<ProductView> {
    return this.productsService.findByIdOrSlug(idOrSlug);
  }

  @Post()
  @UseGuards(GatewayAuthGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create a new product (Admin)' })
  @ApiResponse({ status: 201, description: 'Product created' })
  @ApiResponse({ status: 409, description: 'SKU or slug already exists' })
  create(@Body() dto: CreateProductDto): Promise<ProductView> {
    return this.productsService.create(dto);
  }

  @Patch(':id')
  @UseGuards(GatewayAuthGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update product details (Admin)' })
  @ApiResponse({ status: 200, description: 'Product updated' })
  @ApiResponse({ status: 404, description: 'Product not found' })
  update(
    @Param('id') id: string,
    @Body() dto: UpdateProductDto,
  ): Promise<ProductView> {
    return this.productsService.update(id, dto);
  }

  @Patch(':id/inventory')
  @UseGuards(GatewayAuthGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Adjust product stock quantity (Admin)' })
  @ApiResponse({ status: 200, description: 'Inventory updated' })
  @ApiResponse({
    status: 400,
    description: 'Stock quantity cannot be lower than reserved quantity',
  })
  adjustInventory(
    @Param('id') id: string,
    @Body() dto: UpdateInventoryDto,
  ): Promise<ProductView> {
    return this.productsService.adjustInventory(id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @UseGuards(GatewayAuthGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Soft-deactivate a product (Admin)' })
  @ApiResponse({ status: 200, description: 'Product deactivated' })
  deactivate(@Param('id') id: string): Promise<ProductView> {
    return this.productsService.deactivate(id);
  }

  @Post(':id/images/upload-url')
  @UseGuards(GatewayAuthGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Generate a presigned S3/MinIO upload URL for a product image (Admin)',
  })
  @ApiResponse({ status: 201, description: 'Presigned upload URL generated' })
  requestImageUploadUrl(
    @Param('id') id: string,
    @Body() dto: RequestImageUploadDto,
  ): Promise<PresignedUploadResult> {
    return this.productsService.requestImageUploadUrl(id, dto);
  }

  @Post(':id/images')
  @UseGuards(GatewayAuthGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Attach an uploaded image to a product (Admin)',
  })
  @ApiResponse({ status: 201, description: 'Image attached to product' })
  attachImage(
    @Param('id') id: string,
    @Body() dto: AttachProductImageDto,
  ): Promise<ProductView> {
    return this.productsService.attachImage(id, dto);
  }

  @Delete(':id/images')
  @HttpCode(HttpStatus.OK)
  @UseGuards(GatewayAuthGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Remove an image from a product and delete from storage (Admin)',
  })
  @ApiQuery({
    name: 'key',
    required: true,
    description: 'Object storage key of the image to remove',
  })
  @ApiResponse({ status: 200, description: 'Image removed' })
  removeImage(
    @Param('id') id: string,
    @Query('key') key: string,
  ): Promise<ProductView> {
    return this.productsService.removeImage(id, key);
  }
}
