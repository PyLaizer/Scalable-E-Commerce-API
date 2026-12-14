import type { Request } from 'express';
import type { AuthenticatedUser } from '@ecommerce/contracts';

export interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUser;
  rawBody?: Buffer;
}
