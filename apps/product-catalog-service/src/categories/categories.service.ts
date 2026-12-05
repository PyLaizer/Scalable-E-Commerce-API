import {
  BadRequestException,
  ConflictException,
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
import { Category, type CategoryDocument } from '../schemas/category.schema';
import { Product, type ProductDocument } from '../schemas/product.schema';
import type { CreateCategoryDto } from './dto/create-category.dto';
import type { UpdateCategoryDto } from './dto/update-category.dto';

export interface CategoryView {
  id: string;
  name: string;
  slug: string;
  description?: string;
  parentId: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

@Injectable()
export class CategoriesService {
  constructor(
    @InjectModel(Category.name)
    private readonly categoryModel: Model<CategoryDocument>,
    @InjectModel(Product.name)
    private readonly productModel: Model<ProductDocument>,
    private readonly cache: CatalogCacheService,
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

  private toView(category: CategoryDocument): CategoryView {
    return {
      id: category._id.toHexString(),
      name: category.name,
      slug: category.slug,
      description: category.description,
      parentId: category.parentId ? category.parentId.toHexString() : null,
      isActive: category.isActive,
      createdAt: (category.createdAt ?? new Date()).toISOString(),
      updatedAt: (category.updatedAt ?? new Date()).toISOString(),
    };
  }
}
