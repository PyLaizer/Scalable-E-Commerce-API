import { BadRequestException, ConflictException } from '@nestjs/common';
import { Model, Types } from 'mongoose';
import {
  CATALOG_CACHE_KEYS,
  type CatalogCacheService,
} from '../cache/catalog-cache.service';
import type { CategoryDocument } from '../schemas/category.schema';
import type { ProductDocument, ProductImage } from '../schemas/product.schema';
import type { StoragePort } from '../storage/storage.port';
import { ProductsService, type ProductView } from './products.service';

describe('ProductsService', () => {
  const productId = new Types.ObjectId();
  const categoryId = new Types.ObjectId();
  const now = new Date('2026-01-01T00:00:00.000Z');

  let productModel: {
    find: jest.Mock;
    findOne: jest.Mock;
    findById: jest.Mock;
    create: jest.Mock;
    countDocuments: jest.Mock;
  };
  let categoryModel: {
    findById: jest.Mock;
  };
  let cache: {
    get: jest.Mock;
    set: jest.Mock;
    invalidateProduct: jest.Mock;
  };
  let storage: {
    createPresignedUploadUrl: jest.Mock;
    getObjectHeader: jest.Mock;
    deleteObject: jest.Mock;
  };
  let service: ProductsService;

  const validPngHeader = (() => {
    const buf = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
    buf.writeUInt32BE(13, 8);
    buf.write('IHDR', 12, 'ascii');
    buf.writeUInt32BE(800, 16);
    buf.writeUInt32BE(800, 20);
    return buf;
  })();

  beforeEach(() => {
    productModel = {
      find: jest.fn(),
      findOne: jest.fn(),
      findById: jest.fn(),
      create: jest.fn(),
      countDocuments: jest.fn(),
    };

    categoryModel = {
      findById: jest.fn(),
    };

    cache = {
      get: jest.fn(),
      set: jest.fn().mockResolvedValue(undefined),
      invalidateProduct: jest.fn().mockResolvedValue(undefined),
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

    service = new ProductsService(
      productModel as unknown as Model<ProductDocument>,
      categoryModel as unknown as Model<CategoryDocument>,
      cache as unknown as CatalogCacheService,
      storage as unknown as StoragePort,
    );
  });

  describe('findByIdOrSlug', () => {
    it('returns cached product on cache hit', async () => {
      const cachedProduct: ProductView = {
        id: productId.toHexString(),
        sku: 'SKU-100',
        name: 'Mechanical Keyboard',
        slug: 'mechanical-keyboard',
        description: 'Tactile switches',
        priceCents: 12999,
        currency: 'USD',
        categoryId: categoryId.toHexString(),
        attributes: { layout: '75%' },
        images: [],
        stockQuantity: 25,
        reservedQuantity: 5,
        availableQuantity: 20,
        isActive: true,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      };
      cache.get.mockResolvedValue(cachedProduct);

      const result = await service.findByIdOrSlug('mechanical-keyboard');

      expect(result).toEqual(cachedProduct);
      expect(cache.get).toHaveBeenCalledWith(
        CATALOG_CACHE_KEYS.productBySlug('mechanical-keyboard'),
      );
      expect(productModel.findOne).not.toHaveBeenCalled();
    });

    it('queries MongoDB and populates cache on cache miss', async () => {
      cache.get.mockResolvedValue(null);
      productModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          _id: productId,
          sku: 'SKU-100',
          name: 'Mechanical Keyboard',
          slug: 'mechanical-keyboard',
          description: 'Tactile switches',
          priceCents: 12999,
          currency: 'USD',
          categoryId,
          attributes: { layout: '75%' },
          images: [],
          stockQuantity: 25,
          reservedQuantity: 5,
          isActive: true,
          createdAt: now,
          updatedAt: now,
        }),
      });

      const result = await service.findByIdOrSlug(productId.toHexString());

      expect(result.availableQuantity).toBe(20);
      expect(cache.set).toHaveBeenCalledWith(
        CATALOG_CACHE_KEYS.productById(productId.toHexString()),
        result,
      );
      expect(cache.set).toHaveBeenCalledWith(
        CATALOG_CACHE_KEYS.productBySlug('mechanical-keyboard'),
        result,
      );
    });
  });

  describe('create', () => {
    it('creates a product and invalidates product cache', async () => {
      categoryModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ _id: categoryId }),
      });
      productModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue(null),
      });
      productModel.create.mockResolvedValue({
        _id: productId,
        sku: 'SKU-200',
        name: 'USB-C Hub',
        slug: 'usb-c-hub',
        description: '7-in-1 hub',
        priceCents: 4999,
        currency: 'USD',
        categoryId,
        attributes: {},
        images: [],
        stockQuantity: 10,
        reservedQuantity: 0,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      });

      const result = await service.create({
        sku: 'SKU-200',
        name: 'USB-C Hub',
        description: '7-in-1 hub',
        priceCents: 4999,
        categoryId: categoryId.toHexString(),
        stockQuantity: 10,
      });

      expect(result.slug).toBe('usb-c-hub');
      expect(result.availableQuantity).toBe(10);
      expect(cache.invalidateProduct).toHaveBeenCalledWith(
        productId.toHexString(),
        'usb-c-hub',
      );
    });
  });

  describe('adjustInventory', () => {
    it('rejects stockQuantity below reservedQuantity', async () => {
      productModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          _id: productId,
          sku: 'SKU-100',
          slug: 'mechanical-keyboard',
          stockQuantity: 20,
          reservedQuantity: 8,
        }),
      });

      await expect(
        service.adjustInventory(productId.toHexString(), { stockQuantity: 5 }),
      ).rejects.toThrow(BadRequestException);
      expect(cache.invalidateProduct).not.toHaveBeenCalled();
    });
  });

  describe('product images workflow', () => {
    it('requests presigned upload URL, attaches image, and removes image', async () => {
      const images: ProductImage[] = [];
      const doc = {
        _id: productId,
        sku: 'SKU-100',
        name: 'Mechanical Keyboard',
        slug: 'mechanical-keyboard',
        description: 'Tactile switches',
        priceCents: 12999,
        currency: 'USD',
        categoryId,
        attributes: {},
        images,
        stockQuantity: 20,
        reservedQuantity: 0,
        isActive: true,
        createdAt: now,
        updatedAt: now,
        save: jest.fn(),
      };
      doc.save.mockResolvedValue(doc);

      productModel.findById.mockReturnValue({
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

      const uploadResult = await service.requestImageUploadUrl(
        productId.toHexString(),
        {
          fileName: 'Front View.png',
          contentType: 'image/png',
          fileSize: 102400,
        },
      );

      expect(uploadResult.key).toMatch(
        new RegExp(`^products/${productId.toHexString()}/.+front-view\\.png$`),
      );
      expect(storage.createPresignedUploadUrl).toHaveBeenCalledWith({
        key: uploadResult.key,
        contentType: 'image/png',
        contentLength: 102400,
      });

      const attached = await service.attachImage(productId.toHexString(), {
        key: uploadResult.key,
        url: uploadResult.publicUrl,
        alt: 'Front view',
        isPrimary: true,
      });

      expect(attached.images).toHaveLength(1);
      expect(attached.images[0]?.isPrimary).toBe(true);
      expect(cache.invalidateProduct).toHaveBeenCalledWith(
        productId.toHexString(),
        'mechanical-keyboard',
      );

      const afterRemove = await service.removeImage(
        productId.toHexString(),
        uploadResult.key,
      );

      expect(afterRemove.images).toHaveLength(0);
      expect(storage.deleteObject).toHaveBeenCalledWith(uploadResult.key);
    });

    it('rejects upload URL and attach when product already has 5 images', async () => {
      const fiveImages: ProductImage[] = Array.from({ length: 5 }, (_, idx) => ({
        key: `products/${productId.toHexString()}/img-${idx}.png`,
        url: `http://localhost:9000/product-images/products/${productId.toHexString()}/img-${idx}.png`,
        isPrimary: idx === 0,
      }));

      const doc = {
        _id: productId,
        sku: 'SKU-100',
        name: 'Mechanical Keyboard',
        slug: 'mechanical-keyboard',
        description: 'Tactile switches',
        priceCents: 12999,
        currency: 'USD',
        categoryId,
        attributes: {},
        images: fiveImages,
        stockQuantity: 10,
        reservedQuantity: 0,
        isActive: true,
        createdAt: now,
        updatedAt: now,
        save: jest.fn(),
      };

      productModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue(doc),
      });

      await expect(
        service.requestImageUploadUrl(productId.toHexString(), {
          fileName: 'sixth.png',
          contentType: 'image/png',
          fileSize: 102400,
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.attachImage(productId.toHexString(), {
          key: `products/${productId.toHexString()}/sixth.png`,
          url: `http://localhost:9000/product-images/products/${productId.toHexString()}/sixth.png`,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects disguised non-image uploads and deletes the bad object from storage', async () => {
      const doc = {
        _id: productId,
        sku: 'SKU-100',
        name: 'Mechanical Keyboard',
        slug: 'mechanical-keyboard',
        description: 'Tactile switches',
        priceCents: 12999,
        currency: 'USD',
        categoryId,
        attributes: {},
        images: [] as ProductImage[],
        stockQuantity: 10,
        reservedQuantity: 0,
        isActive: true,
        createdAt: now,
        updatedAt: now,
        save: jest.fn(),
      };

      productModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue(doc),
      });

      const key = `products/${productId.toHexString()}/fake-image.png`;
      storage.getObjectHeader.mockResolvedValueOnce({
        contentType: 'image/png',
        contentLength: 64,
        headerBytes: Buffer.from('<html><script>alert(1)</script></html>', 'utf-8'),
      });

      await expect(
        service.attachImage(productId.toHexString(), {
          key,
          url: `http://localhost:9000/product-images/${key}`,
        }),
      ).rejects.toThrow(BadRequestException);

      expect(storage.deleteObject).toHaveBeenCalledWith(key);
      expect(doc.save).not.toHaveBeenCalled();
    });

    it('rejects attaching an image key that belongs to another product', async () => {
      const doc = {
        _id: productId,
        sku: 'SKU-100',
        name: 'Mechanical Keyboard',
        slug: 'mechanical-keyboard',
        description: 'Tactile switches',
        priceCents: 12999,
        currency: 'USD',
        categoryId,
        attributes: {},
        images: [] as ProductImage[],
        stockQuantity: 10,
        reservedQuantity: 0,
        isActive: true,
        createdAt: now,
        updatedAt: now,
        save: jest.fn(),
      };

      productModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue(doc),
      });

      await expect(
        service.attachImage(productId.toHexString(), {
          key: 'products/another-product-id/stolen.png',
          url: 'http://localhost:9000/product-images/products/another-product-id/stolen.png',
        }),
      ).rejects.toThrow(BadRequestException);

      expect(storage.getObjectHeader).not.toHaveBeenCalled();
    });
  });

  describe('findAllAdmin', () => {
    it('supports status=all and status=inactive filtering', async () => {
      const exec = jest.fn().mockResolvedValue([
        {
          _id: productId,
          sku: 'SKU-OLD',
          name: 'Discontinued Keyboard',
          slug: 'discontinued-keyboard',
          description: 'Archived item',
          priceCents: 9900,
          currency: 'USD',
          categoryId,
          attributes: {},
          images: [],
          stockQuantity: 0,
          reservedQuantity: 0,
          isActive: false,
          createdAt: now,
          updatedAt: now,
        },
      ]);
      const limit = jest.fn().mockReturnValue({ exec });
      const skip = jest.fn().mockReturnValue({ limit });
      const sort = jest.fn().mockReturnValue({ skip });
      productModel.find.mockReturnValue({ sort });
      productModel.countDocuments.mockReturnValue({
        exec: jest.fn().mockResolvedValue(1),
      });

      const allRes = await service.findAllAdmin({ status: 'all' });
      expect(productModel.find).toHaveBeenCalledWith({});
      expect(allRes.items[0]?.isActive).toBe(false);

      await service.findAllAdmin({ status: 'inactive' });
      expect(productModel.find).toHaveBeenCalledWith({ isActive: false });
    });

    it('throws structured PRODUCT_ARCHIVED ConflictException when creating a product matching an archived SKU or slug', async () => {
      categoryModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ _id: categoryId }),
      });
      productModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          _id: productId,
          sku: 'SKU-OLD',
          name: 'Discontinued Keyboard',
          slug: 'discontinued-keyboard',
          isActive: false,
        }),
      });

      try {
        await service.create({
          sku: 'SKU-OLD',
          name: 'Discontinued Keyboard',
          description: 'Archived item',
          priceCents: 9900,
          categoryId: categoryId.toHexString(),
        });
        fail('Expected ConflictException');
      } catch (error) {
        expect(error).toBeInstanceOf(ConflictException);
        expect((error as ConflictException).getResponse()).toEqual(
          expect.objectContaining({
            code: 'PRODUCT_ARCHIVED',
            productId: productId.toHexString(),
            message: expect.stringContaining('Reactivate it instead'),
          }),
        );
      }
    });
  });
});
