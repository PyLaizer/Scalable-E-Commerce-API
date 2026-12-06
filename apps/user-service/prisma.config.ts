import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    url:
      process.env['USERS_DATABASE_URL'] ??
      'postgresql://postgres:postgres@localhost:5433/users_db?schema=public',
  },
});
