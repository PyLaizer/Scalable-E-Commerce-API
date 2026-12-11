import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    url:
      process.env['PAYMENTS_DATABASE_URL'] ??
      'postgresql://postgres:postgres@localhost:5433/payments_db?schema=public',
  },
});
