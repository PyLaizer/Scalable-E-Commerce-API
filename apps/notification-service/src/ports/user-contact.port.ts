export const USER_CONTACT_PORT = Symbol('USER_CONTACT_PORT');

export interface UserContact {
  userId: string;
  email: string;
  firstName: string;
  lastName?: string;
  phone?: string | null;
}

export interface UserContactPort {
  cacheContact(contact: UserContact): Promise<void>;
  resolveContact(
    userId: string,
    correlationId?: string,
  ): Promise<UserContact | null>;
}
