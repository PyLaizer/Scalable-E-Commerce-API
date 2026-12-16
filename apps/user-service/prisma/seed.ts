import { PrismaPg } from '@prisma/adapter-pg';
import * as bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { PrismaClient, UserRole } from '../src/generated/prisma';

const BCRYPT_SALT_ROUNDS = 12;

async function main(): Promise<void> {
  const databaseUrl =
    process.env['USERS_DATABASE_URL'] ??
    'postgresql://postgres:postgres@localhost:5433/users_db?schema=public';

  const email = (process.env['SEED_ADMIN_EMAIL'] ?? 'admin@ecommerce.local')
    .trim()
    .toLowerCase();
  const password = process.env['SEED_ADMIN_PASSWORD'] ?? 'Admin1234!';
  const firstName = (process.env['SEED_ADMIN_FIRST_NAME'] ?? 'Platform').trim();
  const lastName = (process.env['SEED_ADMIN_LAST_NAME'] ?? 'Admin').trim();

  if (password.length < 8) {
    throw new Error('SEED_ADMIN_PASSWORD must be at least 8 characters long');
  }

  const pool = new Pool({ connectionString: databaseUrl });
  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter });

  try {
    const passwordHash = await bcrypt.hash(password, BCRYPT_SALT_ROUNDS);
    const now = new Date();

    const admin = await prisma.user.upsert({
      where: { email },
      update: {
        role: UserRole.ADMIN,
        isActive: true,
        emailVerified: true,
        emailVerifiedAt: now,
      },
      create: {
        email,
        passwordHash,
        firstName,
        lastName,
        role: UserRole.ADMIN,
        isActive: true,
        emailVerified: true,
        emailVerifiedAt: now,
      },
    });

    console.log(
      `Admin user seeded successfully: ${admin.email} (id: ${admin.id}, role: ${admin.role}, emailVerified: ${admin.emailVerified})`,
    );
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error('Failed to seed admin user:', error);
  process.exit(1);
});
