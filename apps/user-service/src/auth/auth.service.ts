import { createHash, randomUUID } from 'node:crypto';
import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { RabbitMqService } from '@ecommerce/common';
import {
  ROUTING_KEYS,
  USER_ROLES,
  type UserRegisteredPayload,
  type UserRole,
} from '@ecommerce/contracts';
import {
  USER_SERVICE_CONFIG,
  type UserServiceConfig,
} from '../config/user-service.config';
import { PrismaService } from '../prisma/prisma.service';
import { toSanitizedUser } from '../users/users.types';
import type { AuthResponse, JwtTokenPayload, TokenPair } from './auth.types';
import type { LoginDto } from './dto/login.dto';
import type { LogoutDto } from './dto/logout.dto';
import type { RefreshTokenDto } from './dto/refresh-token.dto';
import type { RegisterDto } from './dto/register.dto';

const BCRYPT_SALT_ROUNDS = 12;
const DEFAULT_ACCESS_TTL_SECONDS = 15 * 60;
const DEFAULT_REFRESH_TTL_SECONDS = 7 * 24 * 60 * 60;

export function parseDurationToSeconds(
  duration: string,
  fallbackSeconds: number,
): number {
  const match = /^(\d+)\s*([smhd])?$/i.exec(duration.trim());
  if (!match) {
    return fallbackSeconds;
  }

  const amount = Number.parseInt(match[1], 10);
  if (!Number.isFinite(amount) || amount <= 0) {
    return fallbackSeconds;
  }

  const unit = (match[2] ?? 's').toLowerCase();
  switch (unit) {
    case 's':
      return amount;
    case 'm':
      return amount * 60;
    case 'h':
      return amount * 60 * 60;
    case 'd':
      return amount * 24 * 60 * 60;
    default:
      return fallbackSeconds;
  }
}

export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly accessTtlSeconds: number;
  private readonly refreshTtlSeconds: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly rabbitMqService: RabbitMqService,
    @Inject(USER_SERVICE_CONFIG) private readonly config: UserServiceConfig,
  ) {
    this.accessTtlSeconds = parseDurationToSeconds(
      config.jwtAccessExpiresIn,
      DEFAULT_ACCESS_TTL_SECONDS,
    );
    this.refreshTtlSeconds = parseDurationToSeconds(
      config.jwtRefreshExpiresIn,
      DEFAULT_REFRESH_TTL_SECONDS,
    );
  }

  async register(dto: RegisterDto, correlationId?: string): Promise<AuthResponse> {
    const email = dto.email.trim().toLowerCase();

    const existingUser = await this.prisma.user.findUnique({
      where: { email },
    });
    if (existingUser) {
      throw new ConflictException('Email is already registered');
    }

    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_SALT_ROUNDS);

    const user = await this.prisma.user.create({
      data: {
        email,
        passwordHash,
        firstName: dto.firstName.trim(),
        lastName: dto.lastName.trim(),
        phone: dto.phone?.trim() ?? null,
        role: USER_ROLES.CUSTOMER,
      },
    });

    const tokens = await this.issueAndStoreTokenPair(user.id, user.email, user.role);

    const eventPayload: UserRegisteredPayload = {
      userId: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      registeredAt: user.createdAt.toISOString(),
    };
    await this.rabbitMqService.publish<UserRegisteredPayload>(
      ROUTING_KEYS.USER_REGISTERED,
      eventPayload,
      correlationId,
    );

    return {
      user: toSanitizedUser(user),
      ...tokens,
    };
  }

  async login(dto: LoginDto): Promise<AuthResponse> {
    const email = dto.email.trim().toLowerCase();

    const user = await this.prisma.user.findUnique({
      where: { email },
    });

    if (!user || !user.isActive) {
      throw new UnauthorizedException('Invalid email or password');
    }

    const passwordMatches = await bcrypt.compare(dto.password, user.passwordHash);
    if (!passwordMatches) {
      throw new UnauthorizedException('Invalid email or password');
    }

    const tokens = await this.issueAndStoreTokenPair(user.id, user.email, user.role);

    return {
      user: toSanitizedUser(user),
      ...tokens,
    };
  }

  async refresh(dto: RefreshTokenDto): Promise<TokenPair> {
    try {
      await this.jwtService.verifyAsync<JwtTokenPayload>(dto.refreshToken, {
        secret: this.config.jwtRefreshSecret,
      });
    } catch {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    const tokenHash = hashRefreshToken(dto.refreshToken);
    const record = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: { user: true },
    });

    if (!record) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    if (record.revokedAt !== null) {
      await this.prisma.refreshToken.updateMany({
        where: { userId: record.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      this.logger.warn(
        `Refresh token reuse detected for user "${record.userId}"; revoked all active sessions`,
      );
      throw new UnauthorizedException('Refresh token reuse detected');
    }

    const now = new Date();
    if (record.expiresAt.getTime() <= now.getTime()) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    if (!record.user || !record.user.isActive) {
      throw new UnauthorizedException('Account is inactive');
    }

    const nextTokens = await this.generateTokenPair(
      record.user.id,
      record.user.email,
      record.user.role,
    );
    const nextTokenHash = hashRefreshToken(nextTokens.refreshToken);
    const nextExpiresAt = new Date(now.getTime() + this.refreshTtlSeconds * 1000);

    await this.prisma.$transaction(async (tx) => {
      const created = await tx.refreshToken.create({
        data: {
          userId: record.userId,
          tokenHash: nextTokenHash,
          expiresAt: nextExpiresAt,
        },
      });

      await tx.refreshToken.update({
        where: { id: record.id },
        data: {
          revokedAt: now,
          replacedByTokenId: created.id,
        },
      });
    });

    return nextTokens;
  }

  async logout(dto: LogoutDto): Promise<{ message: string }> {
    const tokenHash = hashRefreshToken(dto.refreshToken);

    await this.prisma.refreshToken.updateMany({
      where: { tokenHash, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    return { message: 'Logged out successfully' };
  }

  async logoutAll(userId: string): Promise<{ message: string }> {
    await this.prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    return { message: 'All sessions revoked successfully' };
  }

  private async generateTokenPair(
    userId: string,
    email: string,
    role: UserRole,
  ): Promise<TokenPair> {
    const accessPayload: JwtTokenPayload = {
      sub: userId,
      email,
      role,
    };
    const refreshPayload: JwtTokenPayload = {
      sub: userId,
      email,
      role,
      jti: randomUUID(),
    };

    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(accessPayload, {
        secret: this.config.jwtAccessSecret,
        expiresIn: this.accessTtlSeconds,
      }),
      this.jwtService.signAsync(refreshPayload, {
        secret: this.config.jwtRefreshSecret,
        expiresIn: this.refreshTtlSeconds,
      }),
    ]);

    return { accessToken, refreshToken };
  }

  private async issueAndStoreTokenPair(
    userId: string,
    email: string,
    role: UserRole,
  ): Promise<TokenPair> {
    const tokens = await this.generateTokenPair(userId, email, role);
    const tokenHash = hashRefreshToken(tokens.refreshToken);
    const expiresAt = new Date(Date.now() + this.refreshTtlSeconds * 1000);

    await this.prisma.refreshToken.create({
      data: {
        userId,
        tokenHash,
        expiresAt,
      },
    });

    return tokens;
  }
}
