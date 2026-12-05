import { ConflictException } from '@nestjs/common';
import { Model, Types } from 'mongoose';
import {
  CATALOG_CACHE_KEYS,
  type CatalogCacheService,
} from '../cache/catalog-cache.service';
import type { CategoryDocument } from '../schemas/category.schema';
import type { ProductDocument } from '../schemas/product.schema';
import { CategoriesService, type CategoryView } from './categories.service';

describe('CategoriesService', () => {
  const categoryId = new Types.ObjectId();
  const now = new Date('2026-01-01T00:00:00.000Z');

  let categoryModel: {
    find: jest.Mock;
    findOne: jest.Mock;
    findById: jest.Mock;
    create: jest.Mock;
  };
  let productModel: {
    countDocuments: jest.Mock;
  };
  let cache: {
    get: jest.Mock;
    set: jest.Mock;
    invalidateCategories: jest.Mock;
  };
  let service: CategoriesService;

  beforeEach(() => {
    categoryModel = {
      find: jest.fn(),
      findOne: jest.fn(),
      findById: jest.fn(),
      create: jest.fn(),
    };

    productModel = {
      countDocuments: jest.fn(),
    };

    cache = {
      get: jest.fn(),
      set: jest.fn().mockResolvedValue(undefined),
      invalidateCategories: jest.fn().mockResolvedValue(undefined),
    };

    service = new CategoriesService(
      categoryModel as unknown as Model<CategoryDocument>,
      productModel as unknown as Model<ProductDocument>,
      cache as unknown as CatalogCacheService,
    );
  });

  describe('listActive', () => {
    it('returns cached categories on cache hit without querying MongoDB', async () => {
      const cached: CategoryView[] = [
        {
          id: categoryId.toHexString(),
          name: 'Electronics',
          slug: 'electronics',
          description: 'Gadgets',
          parentId: null,
          isActive: true,
          createdAt: now.toISOString(),
          updatedAt: now.toISOString(),
        },
      ];
      cache.get.mockResolvedValue(cached);

      const result = await service.listActive();

      expect(result).toEqual(cached);
      expect(cache.get).toHaveBeenCalledWith(CATALOG_CACHE_KEYS.CATEGORIES_ACTIVE);
      expect(categoryModel.find).not.toHaveBeenCalled();
    });

    it('queries MongoDB and populates cache on cache miss', async () => {
      cache.get.mockResolvedValue(null);
      const exec = jest.fn().mockResolvedValue([
        {
          _id: categoryId,
          name: 'Electronics',
          slug: 'electronics',
          description: 'Gadgets',
          parentId: null,
          isActive: true,
          createdAt: now,
          updatedAt: now,
        },
      ]);
      const sort = jest.fn().mockReturnValue({ exec });
      categoryModel.find.mockReturnValue({ sort });

      const result = await service.listActive();

      expect(result).toHaveLength(1);
      expect(result[0]?.slug).toBe('electronics');
      expect(categoryModel.find).toHaveBeenCalledWith({ isActive: true });
      expect(cache.set).toHaveBeenCalledWith(
        CATALOG_CACHE_KEYS.CATEGORIES_ACTIVE,
        result,
      );
    });
  });

  describe('create', () => {
    it('throws ConflictException when category slug already exists', async () => {
      categoryModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ _id: categoryId, slug: 'electronics' }),
      });

      await expect(
        service.create({ name: 'Electronics' }),
      ).rejects.toThrow(ConflictException);
      expect(categoryModel.create).not.toHaveBeenCalled();
    });

    it('creates a category, auto-generates slug, and invalidates cache', async () => {
      categoryModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue(null),
      });
      categoryModel.create.mockResolvedValue({
        _id: categoryId,
        name: 'Smart Home',
        slug: 'smart-home',
        description: 'Connected devices',
        parentId: null,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      });

      const result = await service.create({
        name: 'Smart Home',
        description: 'Connected devices',
      });

      expect(result.slug).toBe('smart-home');
      expect(cache.invalidateCategories).toHaveBeenCalledTimes(1);
    });
  });

  describe('deactivate', () => {
    it('throws ConflictException when active products belong to the category', async () => {
      categoryModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          _id: categoryId,
          name: 'Electronics',
          slug: 'electronics',
          isActive: true,
        }),
      });
      productModel.countDocuments.mockReturnValue({
        exec: jest.fn().mockResolvedValue(3),
      });

      await expect(
        service.deactivate(categoryId.toHexString()),
      ).rejects.toThrow(ConflictException);
      expect(cache.invalidateCategories).not.toHaveBeenCalled();
    });

    it('deactivates category and invalidates cache when no active products exist', async () => {
      const save = jest.fn().mockResolvedValue({
        _id: categoryId,
        name: 'Electronics',
        slug: 'electronics',
        parentId: null,
        isActive: false,
        createdAt: now,
        updatedAt: now,
      });
      categoryModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          _id: categoryId,
          name: 'Electronics',
          slug: 'electronics',
          parentId: null,
          isActive: true,
          save,
        }),
      });
      productModel.countDocuments.mockReturnValue({
        exec: jest.fn().mockResolvedValue(0),
      });

      const result = await service.deactivate(categoryId.toHexString());

      expect(result.isActive).toBe(false);
      expect(save).toHaveBeenCalledTimes(1);
      expect(cache.invalidateCategories).toHaveBeenCalledTimes(1);
    });
  });
});
