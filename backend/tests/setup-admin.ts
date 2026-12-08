import { beforeAll } from 'vitest';
import bcrypt from 'bcrypt';
import { UserRole, UserStatus } from '@prisma/client';
import '../src/config/env';
import { prismaSystem } from '../src/lib/db';

beforeAll(async () => {
  const email = process.env.SEED_ADMIN_EMAIL || 'admin@example.com';
  const password = process.env.SEED_ADMIN_PASSWORD || 'change_me';
  const passwordHash = await bcrypt.hash(password, 10);
  const existing = await prismaSystem.user.findUnique({ where: { email } });

  if (existing) {
    await prismaSystem.user.update({
      where: { id: existing.id },
      data: {
        tenantId: null,
        passwordHash,
        role: UserRole.ADMIN,
        status: UserStatus.ACTIVE,
      },
    });
    return;
  }

  await prismaSystem.user.create({
    data: {
      tenantId: null,
      email,
      passwordHash,
      fullName: 'Admin mặc định',
      role: UserRole.ADMIN,
      status: UserStatus.ACTIVE,
    },
  });
});
