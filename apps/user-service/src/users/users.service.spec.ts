import { NotFoundException, UnauthorizedException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { USER_ROLES } from '@ecommerce/contracts';
import type { PrismaService } from '../prisma/prisma.service';
import { UsersService } from './users.service';
import type { ShippingAddressEntity, UserEntity } from './users.types';

jest.mock('bcryptjs', () => ({
  hash: jest.fn(),
  compare: jest.fn(),
}));

interface MockTransactionClient {
  user: {
    update: jest.Mock;
  };
  refreshToken: {
    updateMany: jest.Mock;
  };
  shippingAddress: {
    count: jest.Mock;
    updateMany: jest.Mock;
    create: jest.Mock;
    update: jest.Mock;
  };
}

interface MockPrismaService {
  user: {
    findUnique: jest.Mock;
    update: jest.Mock;
    findMany: jest.Mock;
    count: jest.Mock;
  };
  shippingAddress: {
    findMany: jest.Mock;
    findFirst: jest.Mock;
    delete: jest.Mock;
  };
  $transaction: jest.Mock;
}

function createUserEntity(overrides: Partial<UserEntity> = {}): UserEntity {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    id: 'user-1',
    email: 'jane.doe@example.com',
    passwordHash: '$2b$12$secret-hash',
    firstName: 'Jane',
    lastName: 'Doe',
    phone: '+1-555-0100',
    role: USER_ROLES.CUSTOMER,
    isActive: true,
    emailVerified: false,
    emailVerifiedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function createAddressEntity(
  overrides: Partial<ShippingAddressEntity> = {},
): ShippingAddressEntity {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    id: 'addr-1',
    userId: 'user-1',
    label: 'Home',
    fullName: 'Jane Doe',
    line1: '123 Market St',
    line2: 'Apt 4B',
    city: 'San Francisco',
    state: 'CA',
    postalCode: '94105',
    country: 'US',
    isDefault: true,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('UsersService', () => {
  let service: UsersService;
  let prisma: MockPrismaService;

  beforeEach(() => {
    prisma = {
      user: {
        findUnique: jest.fn(),
        update: jest.fn(),
        findMany: jest.fn(),
        count: jest.fn(),
      },
      shippingAddress: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
        delete: jest.fn(),
      },
      $transaction: jest.fn(),
    };

    service = new UsersService(prisma as unknown as PrismaService);
  });

  describe('getProfile', () => {
    it('returns sanitized user without passwordHash', async () => {
      prisma.user.findUnique.mockResolvedValue(createUserEntity());

      const profile = await service.getProfile('user-1');

      expect(profile).not.toHaveProperty('passwordHash');
      expect(profile.id).toBe('user-1');
      expect(profile.email).toBe('jane.doe@example.com');
    });

    it('throws NotFoundException when user does not exist', async () => {
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(service.getProfile('missing-id')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('updateProfile', () => {
    it('updates allowed profile fields and returns sanitized user', async () => {
      const existing = createUserEntity();
      const updated = createUserEntity({
        firstName: 'Janet',
        phone: '+1-555-9999',
      });
      prisma.user.findUnique.mockResolvedValue(existing);
      prisma.user.update.mockResolvedValue(updated);

      const result = await service.updateProfile('user-1', {
        firstName: ' Janet ',
        phone: ' +1-555-9999 ',
      });

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { firstName: 'Janet', phone: '+1-555-9999' },
      });
      expect(result).not.toHaveProperty('passwordHash');
      expect(result.firstName).toBe('Janet');
    });
  });

  describe('changePassword', () => {
    it('throws UnauthorizedException (401) when currentPassword is wrong', async () => {
      prisma.user.findUnique.mockResolvedValue(createUserEntity());
      (bcrypt.compare as jest.Mock).mockResolvedValue(false);

      await expect(
        service.changePassword('user-1', {
          currentPassword: 'WrongPassword',
          newPassword: 'NewStrongPassword123',
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('updates passwordHash and revokes all active refresh tokens in a transaction', async () => {
      prisma.user.findUnique.mockResolvedValue(createUserEntity());
      (bcrypt.compare as jest.Mock).mockResolvedValue(true);
      (bcrypt.hash as jest.Mock).mockResolvedValue('$2b$12$new-hash');

      const txMock: MockTransactionClient = {
        user: { update: jest.fn().mockResolvedValue(createUserEntity()) },
        refreshToken: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
        shippingAddress: {
          count: jest.fn(),
          updateMany: jest.fn(),
          create: jest.fn(),
          update: jest.fn(),
        },
      };
      prisma.$transaction.mockImplementation(
        async (callback: (tx: MockTransactionClient) => Promise<void>) => callback(txMock),
      );

      const result = await service.changePassword('user-1', {
        currentPassword: 'CurrentPassword123',
        newPassword: 'NewStrongPassword123',
      });

      expect(bcrypt.hash).toHaveBeenCalledWith('NewStrongPassword123', 12);
      expect(txMock.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { passwordHash: '$2b$12$new-hash' },
      });
      expect(txMock.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { userId: 'user-1', revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      });
      expect(result).toEqual({ message: 'Password updated successfully' });
    });
  });

  describe('shipping addresses', () => {
    it('unsets previous defaults in a transaction when creating a new default address', async () => {
      const created = createAddressEntity({ id: 'addr-2', label: 'Work', isDefault: true });
      const txMock: MockTransactionClient = {
        user: { update: jest.fn() },
        refreshToken: { updateMany: jest.fn() },
        shippingAddress: {
          count: jest.fn().mockResolvedValue(1),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          create: jest.fn().mockResolvedValue(created),
          update: jest.fn(),
        },
      };
      prisma.$transaction.mockImplementation(
        async (
          callback: (tx: MockTransactionClient) => Promise<ShippingAddressEntity>,
        ) => callback(txMock),
      );

      const result = await service.createAddress('user-1', {
        label: 'Work',
        fullName: 'Jane Doe',
        line1: '456 Howard St',
        city: 'San Francisco',
        state: 'CA',
        postalCode: '94105',
        country: 'US',
        isDefault: true,
      });

      expect(txMock.shippingAddress.updateMany).toHaveBeenCalledWith({
        where: { userId: 'user-1', isDefault: true },
        data: { isDefault: false },
      });
      expect(txMock.shippingAddress.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: 'user-1',
          isDefault: true,
        }),
      });
      expect(result.id).toBe('addr-2');
    });

    it('throws NotFoundException (404) when updating an address owned by another user', async () => {
      prisma.shippingAddress.findFirst.mockResolvedValue(null);

      await expect(
        service.updateAddress('user-2', 'addr-1', { label: 'Stolen' }),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(prisma.shippingAddress.findFirst).toHaveBeenCalledWith({
        where: { id: 'addr-1', userId: 'user-2' },
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('swaps default address atomically when updating with isDefault: true', async () => {
      const existing = createAddressEntity({ id: 'addr-2', isDefault: false });
      const updated = createAddressEntity({ id: 'addr-2', isDefault: true });
      prisma.shippingAddress.findFirst.mockResolvedValue(existing);

      const txMock: MockTransactionClient = {
        user: { update: jest.fn() },
        refreshToken: { updateMany: jest.fn() },
        shippingAddress: {
          count: jest.fn(),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          create: jest.fn(),
          update: jest.fn().mockResolvedValue(updated),
        },
      };
      prisma.$transaction.mockImplementation(
        async (
          callback: (tx: MockTransactionClient) => Promise<ShippingAddressEntity>,
        ) => callback(txMock),
      );

      const result = await service.updateAddress('user-1', 'addr-2', {
        isDefault: true,
      });

      expect(txMock.shippingAddress.updateMany).toHaveBeenCalledWith({
        where: { userId: 'user-1', isDefault: true, id: { not: 'addr-2' } },
        data: { isDefault: false },
      });
      expect(result.isDefault).toBe(true);
    });

    it('enforces ownership on deleteAddress and throws NotFoundException (404) if not owned', async () => {
      prisma.shippingAddress.findFirst.mockResolvedValue(null);

      await expect(
        service.deleteAddress('user-2', 'addr-1'),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(prisma.shippingAddress.delete).not.toHaveBeenCalled();
    });
  });

  describe('listUsers', () => {
    it('returns paginated sanitized users with accurate pagination metadata', async () => {
      const users = [
        createUserEntity({ id: 'user-1', email: 'one@example.com' }),
        createUserEntity({ id: 'user-2', email: 'two@example.com' }),
      ];
      prisma.user.findMany.mockResolvedValue(users);
      prisma.user.count.mockResolvedValue(5);

      const result = await service.listUsers(2, 2);

      expect(prisma.user.findMany).toHaveBeenCalledWith({
        skip: 2,
        take: 2,
        orderBy: { createdAt: 'desc' },
      });
      expect(result.items).toHaveLength(2);
      expect(result.items[0]).not.toHaveProperty('passwordHash');
      expect(result.meta).toEqual({
        page: 2,
        limit: 2,
        totalItems: 5,
        totalPages: 3,
        hasNextPage: true,
        hasPreviousPage: true,
      });
    });
  });
});
