import type { UserRole } from '@ecommerce/contracts';
import type { SanitizedUser } from '../users/users.types';

export interface JwtTokenPayload {
  sub: string;
  email: string;
  role: UserRole;
  jti?: string;
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

export interface AuthResponse extends TokenPair {
  user: SanitizedUser;
}

export interface VerifyEmailResponse {
  message: string;
  emailVerified: boolean;
  emailVerifiedAt: string;
}

export interface ResendVerificationResponse {
  message: string;
  expiresAt: string;
}
