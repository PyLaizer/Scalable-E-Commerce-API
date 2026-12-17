import { BadRequestException, ConflictException } from '@nestjs/common';
import { Model, Types } from 'mongoose';
import {
  CATALOG_CACHE_KEYS,
  type CatalogCacheService,
} from '../cache/catalog-cache.service';
import type { CategoryDocument, CategoryImage } from '../schemas/category.schema';
import type { ProductDocument } from '../schemas/product.schema';
import type { StoragePort } from '../storage/storage.port';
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
  let storage: {
    createPresignedUploadUrl: jest.Mock;
    getObjectHeader: jest.Mock;
    deleteObject: jest.Mock;
  };
  let service: CategoriesService;

  const validPngHeader = (() => {
    const buf = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
    buf.writeUInt32BE(13, 8);
    buf.write('IHDR', 12, 'ascii');
    buf.writeUInt32BE(800, 16);
    buf.writeUInt32BE(600, 20);
    return buf;
  })();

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

    storage = {
      createPresignedUploadUrl: jest.fn(),
      getObjectHeader: jest.fn().mockResolvedValue({
        contentType: 'image/png',
        contentLength: 102400,
        headerBytes: validPngHeader,
      }),
      deleteObject: jest.fn().mockResolvedValue(undefined),
    };

    service = new CategoriesService(
      categoryModel as unknown as Model<CategoryDocument>,
      productModel as unknown as Model<ProductDocument>,
      cache as unknown as CatalogCacheService,
      storage as unknown as StoragePort,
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
          image: null,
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
          image: null,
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

  describe('listAllAdmin', () => {
    it('queries all, active, or inactive categories directly without touching public cache', async () => {
      const exec = jest.fn().mockResolvedValue([
        {
          _id: categoryId,
          name: 'Archived Electronics',
          slug: 'archived-electronics',
          parentId: null,
          image: null,
          isActive: false,
          createdAt: now,
          updatedAt: now,
        },
      ]);
      const sort = jest.fn().mockReturnValue({ exec });
      categoryModel.find.mockReturnValue({ sort });

      const allResult = await service.listAllAdmin('all');
      expect(categoryModel.find).toHaveBeenCalledWith({});
      expect(allResult[0]?.isActive).toBe(false);

      await service.listAllAdmin('inactive');
      expect(categoryModel.find).toHaveBeenCalledWith({ isActive: false });

      await service.listAllAdmin('active');
      expect(categoryModel.find).toHaveBeenCalledWith({ isActive: true });
      expect(cache.get).not.toHaveBeenCalled();
    });
  });

  describe('create', () => {
    it('throws ConflictException when category slug already exists', async () => {
      categoryModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          _id: categoryId,
          name: 'Electronics',
          slug: 'electronics',
          isActive: true,
        }),
      });

      await expect(
        service.create({ name: 'Electronics' }),
      ).rejects.toThrow(ConflictException);
      expect(categoryModel.create).not.toHaveBeenCalled();
    });

    it('throws structured CATEGORY_ARCHIVED ConflictException when matching slug is soft-deleted', async () => {
      categoryModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          _id: categoryId,
          name: 'Electronics',
          slug: 'electronics',
          isActive: false,
        }),
      });

      try {
        await service.create({ name: 'Electronics' });
        fail('Expected ConflictException');
      } catch (error) {
        expect(error).toBeInstanceOf(ConflictException);
        expect((error as ConflictException).getResponse()).toEqual(
          expect.objectContaining({
            code: 'CATEGORY_ARCHIVED',
            categoryId: categoryId.toHexString(),
            message: expect.stringContaining('Reactivate it instead'),
          }),
        );
      }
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

  describe('category image upload, replace, and removal', () => {
    it('generates presigned URL, sets image, replaces old image, and removes image', async () => {
      const doc = {
        _id: categoryId,
        name: 'Electronics',
        slug: 'electronics',
        description: 'Gadgets',
        parentId: null,
        image: null as CategoryImage | null,
        isActive: true,
        createdAt: now,
        updatedAt: now,
        save: jest.fn(),
      };
      doc.save.mockResolvedValue(doc);

      categoryModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue(doc),
      });

      storage.createPresignedUploadUrl.mockImplementation(
        async (req: { key: string }) => ({
          uploadUrl: `http://localhost:9000/signed/${req.key}`,
          publicUrl: `http://localhost:9000/product-images/${req.key}`,
          key: req.key,
          expiresInSeconds: 300,
        }),
      );

      const upload = await service.requestImageUploadUrl(
        categoryId.toHexString(),
        {
          fileName: 'Electronics Banner.png',
          contentType: 'image/png',
          fileSize: 102400,
        },
      );

      expect(upload.key).toMatch(
        new RegExp(`^categories/${categoryId.toHexString()}/.+electronics-banner\\.png$`),
      );

      const firstAttached = await service.setImage(categoryId.toHexString(), {
        key: upload.key,
        url: upload.publicUrl,
        alt: 'Electronics cover',
      });

      expect(firstAttached.image).toEqual({
        key: upload.key,
        url: upload.publicUrl,
        alt: 'Electronics cover',
      });

      const secondKey = `categories/${categoryId.toHexString()}/new-cover.png`;
      const replaced = await service.setImage(categoryId.toHexString(), {
        key: secondKey,
        url: `http://localhost:9000/product-images/${secondKey}`,
        alt: 'Updated cover',
      });

      expect(replaced.image?.key).toBe(secondKey);
      expect(storage.deleteObject).toHaveBeenCalledWith(upload.key);

      const afterRemove = await service.removeImage(categoryId.toHexString());
      expect(afterRemove.image).toBeNull();
      expect(storage.deleteObject).toHaveBeenCalledWith(secondKey);
    });

    it('rejects disguised non-image upload and deletes the bad object from storage', async () => {
      const doc = {
        _id: categoryId,
        name: 'Electronics',
        slug: 'electronics',
        parentId: null,
        image: null as CategoryImage | null,
        isActive: true,
        createdAt: now,
        updatedAt: now,
        save: jest.fn(),
      };
      categoryModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue(doc),
      });

      const badKey = `categories/${categoryId.toHexString()}/disguised.png`;
      storage.getObjectHeader.mockResolvedValueOnce({
        contentType: 'image/png',
        contentLength: 50,
        headerBytes: Buffer.from('<script>alert(1)</script>', 'utf-8'),
      });

      await expect(
        service.setImage(categoryId.toHexString(), {
          key: badKey,
          url: `http://localhost:9000/product-images/${badKey}`,
        }),
      ).rejects.toThrow(BadRequestException);

      expect(storage.deleteObject).toHaveBeenCalledWith(badKey);
      expect(doc.save).not.toHaveBeenCalled();
    });
  });
});
