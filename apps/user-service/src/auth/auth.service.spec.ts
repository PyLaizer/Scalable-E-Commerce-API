import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  UnauthorizedException,
} from '@nestjs/common';
import type { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import type { RabbitMqService } from '@ecommerce/common';
import { ROUTING_KEYS, USER_ROLES } from '@ecommerce/contracts';
import type { UserServiceConfig } from '../config/user-service.config';
import type { PrismaService } from '../prisma/prisma.service';
import type { UserEntity } from '../users/users.types';
import {
  AuthService,
  hashRefreshToken,
  hashVerificationToken,
} from './auth.service';

jest.mock('bcryptjs', () => ({
  hash: jest.fn(),
  compare: jest.fn(),
}));

interface MockTransactionClient {
  user?: {
    update: jest.Mock;
  };
  refreshToken: {
    create: jest.Mock;
    update: jest.Mock;
    updateMany: jest.Mock;
  };
  emailVerificationToken?: {
    create: jest.Mock;
    updateMany: jest.Mock;
  };
}

interface MockPrismaService {
  user: {
    findUnique: jest.Mock;
    create: jest.Mock;
    update: jest.Mock;
  };
  refreshToken: {
    findUnique: jest.Mock;
    create: jest.Mock;
    update: jest.Mock;
    updateMany: jest.Mock;
  };
  emailVerificationToken: {
    findUnique: jest.Mock;
    findFirst: jest.Mock;
    create: jest.Mock;
    update: jest.Mock;
    updateMany: jest.Mock;
  };
  $transaction: jest.Mock;
}

const TEST_CONFIG: UserServiceConfig = {
  port: 3001,
  nodeEnv: 'test',
  logLevel: 'silent',
  databaseUrl: 'postgresql://postgres:postgres@localhost:5432/users_db',
  jwtAccessSecret: 'test-access-secret-min-32-characters',
  jwtRefreshSecret: 'test-refresh-secret-min-32-characters',
  jwtAccessExpiresIn: '15m',
  jwtRefreshExpiresIn: '7d',
  consulHost: 'localhost',
  consulPort: 8500,
  rabbitmqUrl: 'amqp://guest:guest@localhost:5672',
  frontendUrl: 'http://localhost:4000',
  emailVerificationTtlSeconds: 24 * 60 * 60,
  emailVerificationCooldownSeconds: 60,
};

function createUserEntity(overrides: Partial<UserEntity> = {}): UserEntity {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    id: 'user-1',
    email: 'jane.doe@example.com',
    passwordHash: '$2b$12$hashedpassword',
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

describe('AuthService', () => {
  let service: AuthService;
  let prisma: MockPrismaService;
  let jwtService: { signAsync: jest.Mock; verifyAsync: jest.Mock };
  let rabbitMqService: { publish: jest.Mock };

  beforeEach(() => {
    prisma = {
      user: {
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      refreshToken: {
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      emailVerificationToken: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      $transaction: jest.fn(),
    };

    jwtService = {
      signAsync: jest.fn(),
      verifyAsync: jest.fn(),
    };

    rabbitMqService = {
      publish: jest.fn().mockResolvedValue(true),
    };

    service = new AuthService(
      prisma as unknown as PrismaService,
      jwtService as unknown as JwtService,
      rabbitMqService as unknown as RabbitMqService,
      TEST_CONFIG,
    );
  });

  describe('register', () => {
    it('creates user, stores hashed refresh token, emits user.registered event, and returns sanitized user', async () => {
      const createdUser = createUserEntity();
      prisma.user.findUnique.mockResolvedValue(null);
      (bcrypt.hash as jest.Mock).mockResolvedValue('$2b$12$hashedpassword');
      prisma.user.create.mockResolvedValue(createdUser);
      jwtService.signAsync
        .mockResolvedValueOnce('access-token-1')
        .mockResolvedValueOnce('refresh-token-1');
      prisma.refreshToken.create.mockResolvedValue({ id: 'rt-1' });
      const txClient: Partial<MockTransactionClient> = {
        emailVerificationToken: {
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
          create: jest.fn().mockResolvedValue({ id: 'evt-1' }),
        },
      };
      prisma.$transaction.mockImplementation(
        async (cb: (tx: Partial<MockTransactionClient>) => Promise<unknown>) => cb(txClient),
      );

      const result = await service.register(
        {
          email: '  Jane.Doe@Example.COM ',
          password: 'StrongPassword123',
          firstName: 'Jane',
          lastName: 'Doe',
          phone: '+1-555-0100',
        },
        'corr-123',
      );

      expect(prisma.user.findUnique).toHaveBeenCalledWith({
        where: { email: 'jane.doe@example.com' },
      });
      expect(bcrypt.hash).toHaveBeenCalledWith('StrongPassword123', 12);
      expect(prisma.refreshToken.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: 'user-1',
          tokenHash: hashRefreshToken('refresh-token-1'),
        }),
      });
      expect(rabbitMqService.publish).toHaveBeenCalledWith(
        ROUTING_KEYS.USER_REGISTERED,
        {
          userId: createdUser.id,
          email: createdUser.email,
          firstName: createdUser.firstName,
          lastName: createdUser.lastName,
          registeredAt: createdUser.createdAt.toISOString(),
        },
        'corr-123',
      );
      expect(result.accessToken).toBe('access-token-1');
      expect(result.refreshToken).toBe('refresh-token-1');
      expect(result.user).not.toHaveProperty('passwordHash');
      expect(result.user.email).toBe('jane.doe@example.com');
      expect(result.user.emailVerified).toBe(false);
      expect(rabbitMqService.publish).toHaveBeenCalledWith(
        ROUTING_KEYS.USER_EMAIL_VERIFICATION_REQUESTED,
        expect.objectContaining({
          userId: createdUser.id,
          email: createdUser.email,
          firstName: createdUser.firstName,
          verificationUrl: expect.stringContaining(
            'http://localhost:4000/verify-email?token=',
          ),
        }),
        'corr-123',
      );
    });

    it('throws ConflictException (409) when email is already registered', async () => {
      prisma.user.findUnique.mockResolvedValue(createUserEntity());

      await expect(
        service.register({
          email: 'jane.doe@example.com',
          password: 'StrongPassword123',
          firstName: 'Jane',
          lastName: 'Doe',
        }),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(prisma.user.create).not.toHaveBeenCalled();
      expect(rabbitMqService.publish).not.toHaveBeenCalled();
    });
  });

  describe('login', () => {
    it('authenticates active user and issues token pair', async () => {
      const user = createUserEntity();
      prisma.user.findUnique.mockResolvedValue(user);
      (bcrypt.compare as jest.Mock).mockResolvedValue(true);
      jwtService.signAsync
        .mockResolvedValueOnce('access-token-login')
        .mockResolvedValueOnce('refresh-token-login');
      prisma.refreshToken.create.mockResolvedValue({ id: 'rt-2' });

      const result = await service.login({
        email: 'JANE.DOE@example.com',
        password: 'StrongPassword123',
      });

      expect(result.accessToken).toBe('access-token-login');
      expect(result.refreshToken).toBe('refresh-token-login');
      expect(result.user).not.toHaveProperty('passwordHash');
      expect(prisma.refreshToken.create).toHaveBeenCalledTimes(1);
    });

    it('throws UnauthorizedException (401) when password is invalid', async () => {
      prisma.user.findUnique.mockResolvedValue(createUserEntity());
      (bcrypt.compare as jest.Mock).mockResolvedValue(false);

      await expect(
        service.login({
          email: 'jane.doe@example.com',
          password: 'WrongPassword',
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('throws UnauthorizedException (401) when user is inactive', async () => {
      prisma.user.findUnique.mockResolvedValue(createUserEntity({ isActive: false }));

      await expect(
        service.login({
          email: 'jane.doe@example.com',
          password: 'StrongPassword123',
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(bcrypt.compare).not.toHaveBeenCalled();
    });
  });

  describe('refresh', () => {
    it('rotates refresh token atomically inside a transaction', async () => {
      const user = createUserEntity();
      const oldToken = 'old-refresh-token';
      const futureDate = new Date(Date.now() + 60_000);

      jwtService.verifyAsync.mockResolvedValue({
        sub: user.id,
        email: user.email,
        role: user.role,
      });
      prisma.refreshToken.findUnique.mockResolvedValue({
        id: 'rt-old',
        userId: user.id,
        tokenHash: hashRefreshToken(oldToken),
        expiresAt: futureDate,
        revokedAt: null,
        replacedByTokenId: null,
        createdAt: new Date(),
        user,
      });
      jwtService.signAsync
        .mockResolvedValueOnce('new-access-token')
        .mockResolvedValueOnce('new-refresh-token');

      const txMock: MockTransactionClient = {
        refreshToken: {
          create: jest.fn().mockResolvedValue({ id: 'rt-new' }),
          update: jest.fn().mockResolvedValue({ id: 'rt-old' }),
          updateMany: jest.fn(),
        },
      };
      prisma.$transaction.mockImplementation(
        async (callback: (tx: MockTransactionClient) => Promise<void>) => callback(txMock),
      );

      const result = await service.refresh({ refreshToken: oldToken });

      expect(result).toEqual({
        accessToken: 'new-access-token',
        refreshToken: 'new-refresh-token',
      });
      expect(txMock.refreshToken.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: user.id,
          tokenHash: hashRefreshToken('new-refresh-token'),
        }),
      });
      expect(txMock.refreshToken.update).toHaveBeenCalledWith({
        where: { id: 'rt-old' },
        data: expect.objectContaining({
          replacedByTokenId: 'rt-new',
        }),
      });
    });

    it('detects refresh token reuse and revokes all active sessions for the user', async () => {
      const user = createUserEntity();
      const reusedToken = 'reused-refresh-token';

      jwtService.verifyAsync.mockResolvedValue({
        sub: user.id,
        email: user.email,
        role: user.role,
      });
      prisma.refreshToken.findUnique.mockResolvedValue({
        id: 'rt-revoked',
        userId: user.id,
        tokenHash: hashRefreshToken(reusedToken),
        expiresAt: new Date(Date.now() + 60_000),
        revokedAt: new Date(Date.now() - 10_000),
        replacedByTokenId: 'rt-next',
        createdAt: new Date(),
        user,
      });
      prisma.refreshToken.updateMany.mockResolvedValue({ count: 3 });

      await expect(service.refresh({ refreshToken: reusedToken })).rejects.toThrow(
        new UnauthorizedException('Refresh token reuse detected'),
      );

      expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      });
    });

    it('throws UnauthorizedException (401) when stored refresh token is expired', async () => {
      const user = createUserEntity();
      const expiredToken = 'expired-refresh-token';

      jwtService.verifyAsync.mockResolvedValue({
        sub: user.id,
        email: user.email,
        role: user.role,
      });
      prisma.refreshToken.findUnique.mockResolvedValue({
        id: 'rt-expired',
        userId: user.id,
        tokenHash: hashRefreshToken(expiredToken),
        expiresAt: new Date(Date.now() - 1_000),
        revokedAt: null,
        replacedByTokenId: null,
        createdAt: new Date(),
        user,
      });

      await expect(
        service.refresh({ refreshToken: expiredToken }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });
  });

  describe('logout and logoutAll', () => {
    it('revokes a single refresh token hash on logout', async () => {
      prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });

      const result = await service.logout({ refreshToken: 'token-to-revoke' });

      expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
        where: {
          tokenHash: hashRefreshToken('token-to-revoke'),
          revokedAt: null,
        },
        data: { revokedAt: expect.any(Date) },
      });
      expect(result).toEqual({ message: 'Logged out successfully' });
    });

    it('revokes all active refresh tokens for a user on logoutAll', async () => {
      prisma.refreshToken.updateMany.mockResolvedValue({ count: 4 });

      const result = await service.logoutAll('user-1');

      expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { userId: 'user-1', revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      });
      expect(result).toEqual({ message: 'All sessions revoked successfully' });
    });
  });

  describe('email verification', () => {
    it('verifies email with a valid single-use token and marks user verified', async () => {
      const rawToken = 'a'.repeat(64);
      const user = createUserEntity({ emailVerified: false, emailVerifiedAt: null });
      prisma.emailVerificationToken.findUnique.mockResolvedValue({
        id: 'ver-1',
        userId: user.id,
        tokenHash: hashVerificationToken(rawToken),
        expiresAt: new Date(Date.now() + 60_000),
        usedAt: null,
        createdAt: new Date(),
        user,
      });

      const txUserUpdate = jest.fn().mockResolvedValue({ ...user, emailVerified: true });
      const txTokenUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
      prisma.$transaction.mockImplementation(
        async (cb: (tx: Partial<MockTransactionClient>) => Promise<unknown>) =>
          cb({
            user: { update: txUserUpdate },
            emailVerificationToken: {
              create: jest.fn(),
              updateMany: txTokenUpdateMany,
            },
          }),
      );

      const result = await service.verifyEmail({ token: rawToken });

      expect(txUserUpdate).toHaveBeenCalledWith({
        where: { id: user.id },
        data: {
          emailVerified: true,
          emailVerifiedAt: expect.any(Date),
        },
      });
      expect(txTokenUpdateMany).toHaveBeenCalledWith({
        where: { userId: user.id, usedAt: null },
        data: { usedAt: expect.any(Date) },
      });
      expect(result.emailVerified).toBe(true);
      expect(result.message).toBe('Email verified successfully');
    });

    it('throws BadRequestException (400) when verification token is expired or already used', async () => {
      prisma.emailVerificationToken.findUnique.mockResolvedValue({
        id: 'ver-expired',
        userId: 'user-1',
        tokenHash: hashVerificationToken('b'.repeat(64)),
        expiresAt: new Date(Date.now() - 1_000),
        usedAt: null,
        createdAt: new Date(),
        user: createUserEntity(),
      });

      await expect(service.verifyEmail({ token: 'b'.repeat(64) })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('resends verification email when user is unverified and cooldown has elapsed', async () => {
      const user = createUserEntity({ emailVerified: false });
      prisma.user.findUnique.mockResolvedValue(user);
      prisma.emailVerificationToken.findFirst.mockResolvedValue({
        id: 'old-ver',
        userId: user.id,
        tokenHash: 'hash',
        expiresAt: new Date(Date.now() + 3600_000),
        usedAt: null,
        createdAt: new Date(Date.now() - 120_000),
      });

      const txClient: Partial<MockTransactionClient> = {
        emailVerificationToken: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          create: jest.fn().mockResolvedValue({ id: 'new-ver' }),
        },
      };
      prisma.$transaction.mockImplementation(
        async (cb: (tx: Partial<MockTransactionClient>) => Promise<unknown>) => cb(txClient),
      );

      const result = await service.resendVerification(user.id, 'corr-resend');

      expect(result.message).toBe('Verification email sent');
      expect(rabbitMqService.publish).toHaveBeenCalledWith(
        ROUTING_KEYS.USER_EMAIL_VERIFICATION_REQUESTED,
        expect.objectContaining({
          userId: user.id,
          email: user.email,
        }),
        'corr-resend',
      );
    });

    it('throws BadRequestException (400) on resend when email is already verified', async () => {
      prisma.user.findUnique.mockResolvedValue(
        createUserEntity({ emailVerified: true, emailVerifiedAt: new Date() }),
      );

      await expect(service.resendVerification('user-1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('throws 429 Too Many Requests when resending inside cooldown window', async () => {
      const user = createUserEntity({ emailVerified: false });
      prisma.user.findUnique.mockResolvedValue(user);
      prisma.emailVerificationToken.findFirst.mockResolvedValue({
        id: 'recent-ver',
        userId: user.id,
        tokenHash: 'hash',
        expiresAt: new Date(Date.now() + 3600_000),
        usedAt: null,
        createdAt: new Date(Date.now() - 10_000),
      });

      try {
        await service.resendVerification(user.id);
        fail('Expected TOO_MANY_REQUESTS exception');
      } catch (error) {
        expect(error).toBeInstanceOf(HttpException);
        expect((error as HttpException).getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
      }
    });
  });
});
