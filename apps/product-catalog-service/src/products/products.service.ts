import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { PaginatedResponse } from '@ecommerce/contracts';
import { FilterQuery, Model, SortOrder, Types } from 'mongoose';
import {
  CATALOG_CACHE_KEYS,
  CatalogCacheService,
} from '../cache/catalog-cache.service';
import { slugify } from '../common/slug.util';
import { Category, type CategoryDocument } from '../schemas/category.schema';
import {
  Product,
  type ProductDocument,
  type ProductImage,
} from '../schemas/product.schema';
import {
  MAX_IMAGE_FILE_SIZE_BYTES,
  MAX_IMAGES_PER_PRODUCT,
  validateImageBuffer,
} from '../storage/image-validator';
import {
  STORAGE_PORT,
  type PresignedUploadResult,
  type StoragePort,
} from '../storage/storage.port';
import type { AttachProductImageDto } from './dto/attach-product-image.dto';
import type { CreateProductDto } from './dto/create-product.dto';
import type { QueryAdminProductsDto } from './dto/query-admin-products.dto';
import type { QueryProductsDto } from './dto/query-products.dto';
import type { RequestImageUploadDto } from './dto/request-image-upload.dto';
import type { UpdateInventoryDto } from './dto/update-inventory.dto';
import type { UpdateProductDto } from './dto/update-product.dto';

export interface ProductView {
  id: string;
  sku: string;
  name: string;
  slug: string;
  description: string;
  priceCents: number;
  currency: string;
  categoryId: string;
  attributes: Record<string, string | number | boolean>;
  images: ProductImage[];
  stockQuantity: number;
  reservedQuantity: number;
  availableQuantity: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

function sanitizeFileName(fileName: string): string {
  const baseName = fileName.split(/[\\/]/).pop() ?? 'image';
  const cleaned = baseName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned.length > 0 ? cleaned : 'image';
}

@Injectable()
export class ProductsService {
  constructor(
    @InjectModel(Product.name)
    private readonly productModel: Model<ProductDocument>,
    @InjectModel(Category.name)
    private readonly categoryModel: Model<CategoryDocument>,
    private readonly cache: CatalogCacheService,
    @Inject(STORAGE_PORT)
    private readonly storage: StoragePort,
  ) {}

  async findAll(
    query: QueryProductsDto,
  ): Promise<PaginatedResponse<ProductView>> {
    return this.queryProducts(query, true);
  }

  async findAllAdmin(
    query: QueryAdminProductsDto,
  ): Promise<PaginatedResponse<ProductView>> {
    const isActiveFilter =
      query.status === 'active'
        ? true
        : query.status === 'inactive'
          ? false
          : undefined;
    return this.queryProducts(query, isActiveFilter);
  }

  private async queryProducts(
    query: QueryProductsDto,
    isActiveFilter: boolean | undefined,
  ): Promise<PaginatedResponse<ProductView>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;

    const filter: FilterQuery<ProductDocument> = {};
    if (isActiveFilter !== undefined) {
      filter.isActive = isActiveFilter;
    }

    if (query.categoryId) {
      filter.categoryId = new Types.ObjectId(query.categoryId);
    }

    if (
      query.minPriceCents !== undefined ||
      query.maxPriceCents !== undefined
    ) {
      const priceFilter: Record<string, number> = {};
      if (query.minPriceCents !== undefined) {
        priceFilter['$gte'] = query.minPriceCents;
      }
      if (query.maxPriceCents !== undefined) {
        priceFilter['$lte'] = query.maxPriceCents;
      }
      filter.priceCents = priceFilter;
    }

    if (query.inStock === true) {
      filter.$expr = {
        $gt: [{ $subtract: ['$stockQuantity', '$reservedQuantity'] }, 0],
      };
    }

    if (query.search && query.search.trim().length > 0) {
      filter.$text = { $search: query.search.trim() };
    }

    const sortSpec = this.resolveSort(query.sort);

    const [docs, totalItems] = await Promise.all([
      this.productModel
        .find(filter)
        .sort(sortSpec)
        .skip(skip)
        .limit(limit)
        .exec(),
      this.productModel.countDocuments(filter).exec(),
    ]);

    const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / limit);

    return {
      items: docs.map((doc) => this.toView(doc)),
      meta: {
        page,
        limit,
        totalItems,
        totalPages,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1,
      },
    };
  }

  async findByIdOrSlug(idOrSlug: string): Promise<ProductView> {
    const normalized = idOrSlug.trim();
    const isObjectId = Types.ObjectId.isValid(normalized);
    const cacheKey = isObjectId
      ? CATALOG_CACHE_KEYS.productById(normalized)
      : CATALOG_CACHE_KEYS.productBySlug(normalized.toLowerCase());

    const cached = await this.cache.get<ProductView>(cacheKey);
    if (cached) {
      return cached;
    }

    const filter: FilterQuery<ProductDocument> = isObjectId
      ? {
          isActive: true,
          $or: [
            { _id: new Types.ObjectId(normalized) },
            { slug: normalized.toLowerCase() },
          ],
        }
      : { isActive: true, slug: normalized.toLowerCase() };

    const product = await this.productModel.findOne(filter).exec();
    if (!product) {
      throw new NotFoundException(`Product "${idOrSlug}" not found`);
    }

    const view = this.toView(product);
    await Promise.all([
      this.cache.set(CATALOG_CACHE_KEYS.productById(view.id), view),
      this.cache.set(CATALOG_CACHE_KEYS.productBySlug(view.slug), view),
    ]);

    return view;
  }

  async findBatch(productIds: string[]): Promise<ProductView[]> {
    const uniqueIds = Array.from(new Set(productIds)).filter((id) =>
      Types.ObjectId.isValid(id),
    );
    if (uniqueIds.length === 0) {
      return [];
    }

    const objectIds = uniqueIds.map((id) => new Types.ObjectId(id));
    const products = await this.productModel
      .find({ _id: { $in: objectIds }, isActive: true })
      .exec();

    return products.map((product) => this.toView(product));
  }

  async create(dto: CreateProductDto): Promise<ProductView> {
    const category = await this.categoryModel.findById(dto.categoryId).exec();
    if (!category) {
      throw new NotFoundException(`Category "${dto.categoryId}" not found`);
    }

    const slug = slugify(dto.slug ?? dto.name);
    if (!slug) {
      throw new BadRequestException('Product slug cannot be empty');
    }

    const normalizedSku = dto.sku.trim();
    const conflict = await this.productModel
      .findOne({ $or: [{ sku: normalizedSku }, { slug }] })
      .exec();
    if (conflict) {
      if (conflict.isActive === false) {
        throw new ConflictException({
          statusCode: 409,
          error: 'Conflict',
          code: 'PRODUCT_ARCHIVED',
          productId: conflict._id.toHexString(),
          message: `Product "${conflict.name}" (SKU "${conflict.sku}", slug "${conflict.slug}") was previously deactivated and archived. Reactivate it instead of creating a new one.`,
        });
      }
      throw new ConflictException(
        `Product with SKU "${normalizedSku}" or slug "${slug}" already exists`,
      );
    }

    const created = await this.productModel.create({
      sku: normalizedSku,
      name: dto.name.trim(),
      slug,
      description: dto.description.trim(),
      priceCents: dto.priceCents,
      currency: (dto.currency ?? 'USD').trim().toUpperCase(),
      categoryId: category._id,
      attributes: dto.attributes ?? {},
      images: [],
      stockQuantity: dto.stockQuantity ?? 0,
      reservedQuantity: 0,
      isActive: true,
    });

    const view = this.toView(created);
    await this.cache.invalidateProduct(view.id, view.slug);
    return view;
  }

  async update(id: string, dto: UpdateProductDto): Promise<ProductView> {
    const product = await this.findProductDocumentById(id);
    const previousSlug = product.slug;

    if (dto.sku !== undefined) {
      const normalizedSku = dto.sku.trim();
      if (normalizedSku !== product.sku) {
        const skuConflict = await this.productModel
          .findOne({ sku: normalizedSku, _id: { $ne: product._id } })
          .exec();
        if (skuConflict) {
          throw new ConflictException(
            `Product with SKU "${normalizedSku}" already exists`,
          );
        }
        product.sku = normalizedSku;
      }
    }

    if (dto.slug !== undefined) {
      const nextSlug = slugify(dto.slug);
      if (!nextSlug) {
        throw new BadRequestException('Product slug cannot be empty');
      }
      if (nextSlug !== product.slug) {
        const slugConflict = await this.productModel
          .findOne({ slug: nextSlug, _id: { $ne: product._id } })
          .exec();
        if (slugConflict) {
          throw new ConflictException(
            `Product with slug "${nextSlug}" already exists`,
          );
        }
        product.slug = nextSlug;
      }
    }

    if (dto.categoryId !== undefined) {
      const category = await this.categoryModel.findById(dto.categoryId).exec();
      if (!category) {
        throw new NotFoundException(`Category "${dto.categoryId}" not found`);
      }
      product.categoryId = category._id;
    }

    if (dto.name !== undefined) {
      product.name = dto.name.trim();
    }
    if (dto.description !== undefined) {
      product.description = dto.description.trim();
    }
    if (dto.priceCents !== undefined) {
      product.priceCents = dto.priceCents;
    }
    if (dto.currency !== undefined) {
      product.currency = dto.currency.trim().toUpperCase();
    }
    if (dto.attributes !== undefined) {
      product.attributes = dto.attributes;
    }
    if (dto.isActive !== undefined) {
      product.isActive = dto.isActive;
    }

    const updated = await product.save();
    const view = this.toView(updated);

    await this.cache.invalidateProduct(view.id, previousSlug);
    if (view.slug !== previousSlug) {
      await this.cache.invalidateProduct(view.id, view.slug);
    }

    return view;
  }

  async adjustInventory(
    id: string,
    dto: UpdateInventoryDto,
  ): Promise<ProductView> {
    const product = await this.findProductDocumentById(id);

    if (dto.stockQuantity < product.reservedQuantity) {
      throw new BadRequestException(
        `Stock quantity (${dto.stockQuantity}) cannot be less than currently reserved quantity (${product.reservedQuantity})`,
      );
    }

    product.stockQuantity = dto.stockQuantity;
    const saved = await product.save();
    const view = this.toView(saved);

    await this.cache.invalidateProduct(view.id, view.slug);
    return view;
  }

  async deactivate(id: string): Promise<ProductView> {
    const product = await this.findProductDocumentById(id);
    product.isActive = false;

    const saved = await product.save();
    const view = this.toView(saved);

    await this.cache.invalidateProduct(view.id, view.slug);
    return view;
  }

  async requestImageUploadUrl(
    productId: string,
    dto: RequestImageUploadDto,
  ): Promise<PresignedUploadResult> {
    const product = await this.findProductDocumentById(productId);
    if (product.images.length >= MAX_IMAGES_PER_PRODUCT) {
      throw new BadRequestException(
        `Product cannot have more than ${MAX_IMAGES_PER_PRODUCT} images`,
      );
    }

    const sanitizedName = sanitizeFileName(dto.fileName);
    const key = `products/${product._id.toHexString()}/${randomUUID()}-${sanitizedName}`;

    return this.storage.createPresignedUploadUrl({
      key,
      contentType: dto.contentType,
      contentLength: dto.fileSize,
    });
  }

  async attachImage(
    productId: string,
    dto: AttachProductImageDto,
  ): Promise<ProductView> {
    const product = await this.findProductDocumentById(productId);

    if (product.images.length >= MAX_IMAGES_PER_PRODUCT) {
      throw new BadRequestException(
        `Product cannot have more than ${MAX_IMAGES_PER_PRODUCT} images`,
      );
    }

    const expectedPrefix = `products/${product._id.toHexString()}/`;
    if (!dto.key.startsWith(expectedPrefix)) {
      throw new BadRequestException(
        'Image key does not belong to this product',
      );
    }

    const alreadyExists = product.images.some((image) => image.key === dto.key);
    if (alreadyExists) {
      throw new ConflictException(
        `Image with key "${dto.key}" is already attached to this product`,
      );
    }

    const storedObject = await this.storage.getObjectHeader(dto.key);
    if (!storedObject) {
      throw new BadRequestException(
        'Uploaded image was not found in storage. Please upload the file before attaching it.',
      );
    }

    try {
      if (
        storedObject.contentLength <= 0 ||
        storedObject.contentLength > MAX_IMAGE_FILE_SIZE_BYTES
      ) {
        throw new BadRequestException(
          `Uploaded image exceeds the maximum allowed size of ${MAX_IMAGE_FILE_SIZE_BYTES} bytes (5 MiB).`,
        );
      }

      validateImageBuffer(storedObject.headerBytes);
    } catch (error: unknown) {
      await this.storage.deleteObject(dto.key).catch(() => undefined);
      throw error;
    }

    const shouldBePrimary = dto.isPrimary === true || product.images.length === 0;
    if (shouldBePrimary) {
      for (const existingImage of product.images) {
        existingImage.isPrimary = false;
      }
    }

    product.images.push({
      key: dto.key,
      url: dto.url,
      alt: dto.alt?.trim(),
      isPrimary: shouldBePrimary,
    });

    const saved = await product.save();
    const view = this.toView(saved);
    await this.cache.invalidateProduct(view.id, view.slug);
    return view;
  }

  async removeImage(productId: string, key: string): Promise<ProductView> {
    const trimmedKey = key?.trim();
    if (!trimmedKey) {
      throw new BadRequestException('Image key query parameter is required');
    }

    const product = await this.findProductDocumentById(productId);
    const imageIndex = product.images.findIndex(
      (image) => image.key === trimmedKey,
    );
    if (imageIndex === -1) {
      throw new NotFoundException(
        `Image with key "${trimmedKey}" not found on product "${productId}"`,
      );
    }

    const [removed] = product.images.splice(imageIndex, 1);
    if (removed?.isPrimary && product.images.length > 0 && product.images[0]) {
      product.images[0].isPrimary = true;
    }

    const saved = await product.save();
    await this.storage.deleteObject(trimmedKey);

    const view = this.toView(saved);
    await this.cache.invalidateProduct(view.id, view.slug);
    return view;
  }

  private async findProductDocumentById(id: string): Promise<ProductDocument> {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException(`Invalid product id "${id}"`);
    }

    const product = await this.productModel.findById(id).exec();
    if (!product) {
      throw new NotFoundException(`Product "${id}" not found`);
    }

    return product;
  }

  private resolveSort(
    sort?: QueryProductsDto['sort'],
  ): Record<string, SortOrder> {
    switch (sort) {
      case 'price_asc':
        return { priceCents: 1, _id: 1 };
      case 'price_desc':
        return { priceCents: -1, _id: -1 };
      case 'newest':
      default:
        return { createdAt: -1, _id: -1 };
    }
  }

  private toView(product: ProductDocument): ProductView {
    const availableQuantity = Math.max(
      0,
      product.stockQuantity - product.reservedQuantity,
    );

    return {
      id: product._id.toHexString(),
      sku: product.sku,
      name: product.name,
      slug: product.slug,
      description: product.description,
      priceCents: product.priceCents,
      currency: product.currency,
      categoryId: product.categoryId.toHexString(),
      attributes: product.attributes ?? {},
      images: (product.images ?? []).map((img) => ({
        key: img.key,
        url: img.url,
        alt: img.alt,
        isPrimary: img.isPrimary,
      })),
      stockQuantity: product.stockQuantity,
      reservedQuantity: product.reservedQuantity,
      availableQuantity,
      isActive: product.isActive,
      createdAt: (product.createdAt ?? new Date()).toISOString(),
      updatedAt: (product.updatedAt ?? new Date()).toISOString(),
    };
  }
}
