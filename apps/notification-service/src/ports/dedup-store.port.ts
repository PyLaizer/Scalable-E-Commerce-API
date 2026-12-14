export const DEDUP_STORE_PORT = Symbol('DEDUP_STORE_PORT');

export interface DedupStorePort {
  hasProcessed(eventId: string): Promise<boolean>;
  markProcessed(eventId: string): Promise<void>;
}
