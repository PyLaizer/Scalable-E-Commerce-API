import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  CATALOG_CACHE_KEYS,
  CatalogCacheService,
} from '../cache/catalog-cache.service';
import { slugify } from '../common/slug.util';
import type { RequestImageUploadDto } from '../products/dto/request-image-upload.dto';
import {
  Category,
  type CategoryDocument,
  type CategoryImage,
} from '../schemas/category.schema';
import { Product, type ProductDocument } from '../schemas/product.schema';
import {
  MAX_IMAGE_FILE_SIZE_BYTES,
  validateImageBuffer,
} from '../storage/image-validator';
import {
  STORAGE_PORT,
  type PresignedUploadResult,
  type StoragePort,
} from '../storage/storage.port';
import type { CreateCategoryDto } from './dto/create-category.dto';
import type { AdminStatusFilter } from './dto/query-admin-categories.dto';
import type { SetCategoryImageDto } from './dto/set-category-image.dto';
import type { UpdateCategoryDto } from './dto/update-category.dto';

export interface CategoryView {
  id: string;
  name: string;
  slug: string;
  description?: string;
  parentId: string | null;
  image: CategoryImage | null;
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
export class CategoriesService {
  constructor(
    @InjectModel(Category.name)
    private readonly categoryModel: Model<CategoryDocument>,
    @InjectModel(Product.name)
    private readonly productModel: Model<ProductDocument>,
    private readonly cache: CatalogCacheService,
    @Inject(STORAGE_PORT)
    private readonly storage: StoragePort,
  ) {}

  async listActive(): Promise<CategoryView[]> {
    const cached = await this.cache.get<CategoryView[]>(
      CATALOG_CACHE_KEYS.CATEGORIES_ACTIVE,
    );
    if (cached) {
      return cached;
    }

    const categories = await this.categoryModel
      .find({ isActive: true })
      .sort({ name: 1 })
      .exec();

    const views = categories.map((category) => this.toView(category));
    await this.cache.set(CATALOG_CACHE_KEYS.CATEGORIES_ACTIVE, views);
    return views;
  }

  async listAllAdmin(
    status: AdminStatusFilter = 'all',
  ): Promise<CategoryView[]> {
    const filter =
      status === 'active'
        ? { isActive: true }
        : status === 'inactive'
          ? { isActive: false }
          : {};

    const categories = await this.categoryModel
      .find(filter)
      .sort({ name: 1 })
      .exec();

    return categories.map((category) => this.toView(category));
  }

  async findByIdOrSlug(idOrSlug: string): Promise<CategoryView> {
    const normalized = idOrSlug.trim();
    const filter = Types.ObjectId.isValid(normalized)
      ? { $or: [{ _id: new Types.ObjectId(normalized) }, { slug: normalized.toLowerCase() }] }
      : { slug: normalized.toLowerCase() };

    const category = await this.categoryModel.findOne(filter).exec();
    if (!category) {
      throw new NotFoundException(`Category "${idOrSlug}" not found`);
    }

    return this.toView(category);
  }

  async create(dto: CreateCategoryDto): Promise<CategoryView> {
    const slug = slugify(dto.slug ?? dto.name);
    if (!slug) {
      throw new BadRequestException('Category slug cannot be empty');
    }

    const existing = await this.categoryModel.findOne({ slug }).exec();
    if (existing) {
      if (existing.isActive === false) {
        throw new ConflictException({
          statusCode: 409,
          error: 'Conflict',
          code: 'CATEGORY_ARCHIVED',
          categoryId: existing._id.toHexString(),
          message: `Category "${existing.name}" (slug "${slug}") was previously deactivated and archived. Reactivate it instead of creating a new one.`,
        });
      }
      throw new ConflictException(`Category with slug "${slug}" already exists`);
    }

    let parentObjectId: Types.ObjectId | null = null;
    if (dto.parentId) {
      const parent = await this.categoryModel.findById(dto.parentId).exec();
      if (!parent) {
        throw new NotFoundException(`Parent category "${dto.parentId}" not found`);
      }
      parentObjectId = parent._id;
    }

    const created = await this.categoryModel.create({
      name: dto.name.trim(),
      slug,
      description: dto.description?.trim(),
      parentId: parentObjectId,
      isActive: true,
    });

    await this.cache.invalidateCategories();
    return this.toView(created);
  }

  async update(id: string, dto: UpdateCategoryDto): Promise<CategoryView> {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException(`Invalid category id "${id}"`);
    }

    const category = await this.categoryModel.findById(id).exec();
    if (!category) {
      throw new NotFoundException(`Category "${id}" not found`);
    }

    if (dto.name !== undefined) {
      category.name = dto.name.trim();
    }

    if (dto.slug !== undefined) {
      const nextSlug = slugify(dto.slug);
      if (!nextSlug) {
        throw new BadRequestException('Category slug cannot be empty');
      }
      if (nextSlug !== category.slug) {
        const conflict = await this.categoryModel
          .findOne({ slug: nextSlug, _id: { $ne: category._id } })
          .exec();
        if (conflict) {
          throw new ConflictException(
            `Category with slug "${nextSlug}" already exists`,
          );
        }
        category.slug = nextSlug;
      }
    }

    if (dto.description !== undefined) {
      category.description = dto.description.trim();
    }

    if (dto.parentId !== undefined) {
      if (dto.parentId === null) {
        category.parentId = null;
      } else {
        if (dto.parentId === category._id.toHexString()) {
          throw new BadRequestException('Category cannot be its own parent');
        }
        const parent = await this.categoryModel.findById(dto.parentId).exec();
        if (!parent) {
          throw new NotFoundException(
            `Parent category "${dto.parentId}" not found`,
          );
        }
        category.parentId = parent._id;
      }
    }

    if (dto.isActive !== undefined) {
      category.isActive = dto.isActive;
    }

    const updated = await category.save();
    await this.cache.invalidateCategories();
    return this.toView(updated);
  }

  async deactivate(id: string): Promise<CategoryView> {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException(`Invalid category id "${id}"`);
    }

    const category = await this.categoryModel.findById(id).exec();
    if (!category) {
      throw new NotFoundException(`Category "${id}" not found`);
    }

    const activeProductsCount = await this.productModel
      .countDocuments({ categoryId: category._id, isActive: true })
      .exec();

    if (activeProductsCount > 0) {
      throw new ConflictException(
        `Cannot deactivate category "${category.name}" while ${activeProductsCount} active product(s) belong to it`,
      );
    }

    category.isActive = false;
    const saved = await category.save();
    await this.cache.invalidateCategories();
    return this.toView(saved);
  }

  async requestImageUploadUrl(
    id: string,
    dto: RequestImageUploadDto,
  ): Promise<PresignedUploadResult> {
    const category = await this.findCategoryDocumentById(id);
    const sanitizedName = sanitizeFileName(dto.fileName);
    const key = `categories/${category._id.toHexString()}/${randomUUID()}-${sanitizedName}`;

    return this.storage.createPresignedUploadUrl({
      key,
      contentType: dto.contentType,
      contentLength: dto.fileSize,
    });
  }

  async setImage(id: string, dto: SetCategoryImageDto): Promise<CategoryView> {
    const category = await this.findCategoryDocumentById(id);

    const expectedPrefix = `categories/${category._id.toHexString()}/`;
    if (!dto.key.startsWith(expectedPrefix)) {
      throw new BadRequestException(
        'Image key does not belong to this category',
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

    const previousKey = category.image?.key;
    category.image = {
      key: dto.key,
      url: dto.url,
      alt: dto.alt?.trim(),
    };

    const saved = await category.save();

    if (previousKey && previousKey !== dto.key) {
      await this.storage.deleteObject(previousKey).catch(() => undefined);
    }

    await this.cache.invalidateCategories();
    return this.toView(saved);
  }

  async removeImage(id: string): Promise<CategoryView> {
    const category = await this.findCategoryDocumentById(id);
    const existingKey = category.image?.key;

    if (!existingKey) {
      throw new NotFoundException(`Category "${id}" does not have an image`);
    }

    category.image = null;
    const saved = await category.save();
    await this.storage.deleteObject(existingKey);
    await this.cache.invalidateCategories();
    return this.toView(saved);
  }

  private async findCategoryDocumentById(
    id: string,
  ): Promise<CategoryDocument> {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException(`Invalid category id "${id}"`);
    }

    const category = await this.categoryModel.findById(id).exec();
    if (!category) {
      throw new NotFoundException(`Category "${id}" not found`);
    }

    return category;
  }

  private toView(category: CategoryDocument): CategoryView {
    return {
      id: category._id.toHexString(),
      name: category.name,
      slug: category.slug,
      description: category.description,
      parentId: category.parentId ? category.parentId.toHexString() : null,
      image: category.image
        ? {
            key: category.image.key,
            url: category.image.url,
            alt: category.image.alt,
          }
        : null,
      isActive: category.isActive,
      createdAt: (category.createdAt ?? new Date()).toISOString(),
      updatedAt: (category.updatedAt ?? new Date()).toISOString(),
    };
  }
}
