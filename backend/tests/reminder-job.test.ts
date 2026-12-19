import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import bcrypt from 'bcrypt';
import { prismaSystem } from '../src/lib/db';
import { runReminderSweep } from '../src/jobs/reminderJob';
import {
  ContractStatus,
  InvoiceStatus,
  RoomStatus,
  TenantStatus,
  UserRole,
  UserStatus,
} from '@prisma/client';

describe('Background Job nhắc hạn hóa đơn & hợp đồng (reminderJob)', () => {
  const ts = Date.now();
  let planId = '';
  let tenantId = '';
  let landlordId = '';
  let renterId = '';
  let dueSoonInvoiceId = '';
  let overdueInvoiceId = '';
  let expiringContractId = '';

  beforeAll(async () => {
    const hash = await bcrypt.hash('Password123!', 10);
    const now = new Date();
    const end = new Date(now.getTime() + 60 * 24 * 60 * 60 * 1000);

    const plan = await prismaSystem.plan.create({
      data: {
        name: `Gói Job ${ts}`,
        maxProperties: 5,
        maxRooms: 20,
        price: 100000,
        durationDays: 30,
        isActive: true,
      },
    });
    planId = plan.id;

    const tenant = await prismaSystem.tenant.create({
      data: {
        name: `Tenant Job ${ts}`,
        planId,
        status: TenantStatus.ACTIVE,
        subscriptionStart: now,
        subscriptionEnd: end,
      },
    });
    tenantId = tenant.id;

    const landlord = await prismaSystem.user.create({
      data: {
        tenantId,
        email: `job.ll.${ts}@example.com`,
        passwordHash: hash,
        fullName: 'Chủ trọ Job',
        role: UserRole.LANDLORD,
        status: UserStatus.ACTIVE,
      },
    });
    landlordId = landlord.id;

    const renter = await prismaSystem.user.create({
      data: {
        tenantId,
        email: `job.r.${ts}@example.com`,
        passwordHash: hash,
        fullName: 'Người thuê Job',
        role: UserRole.RENTER,
        status: UserStatus.ACTIVE,
      },
    });
    renterId = renter.id;

    const prop = await prismaSystem.property.create({
      data: {
        tenantId,
        name: 'Nhà trọ Job',
        address: '123 Test',
        electricityUnitPrice: 3500,
        waterUnitPrice: 15000,
      },
    });

    const room = await prismaSystem.room.create({
      data: {
        tenantId,
        propertyId: prop.id,
        roomCode: `J${ts}`.slice(0, 12),
        basePrice: 3000000,
        status: RoomStatus.OCCUPIED,
      },
    });

    const fixedNow = new Date('2026-12-19T03:00:00.000Z'); // 10:00 sáng VN
    const contract = await prismaSystem.contract.create({
      data: {
        tenantId,
        roomId: room.id,
        renterId,
        startDate: new Date('2026-01-01T00:00:00.000Z'),
        endDate: new Date('2026-12-28T00:00:00.000Z'), // còn 9 ngày (<= 15)
        monthlyRent: 3000000,
        deposit: 3000000,
        status: ContractStatus.ACTIVE,
      },
    });
    expiringContractId = contract.id;

    const mr1 = await prismaSystem.meterReading.create({
      data: {
        tenantId,
        roomId: room.id,
        billingMonth: new Date('2026-12-01T00:00:00.000Z'),
        electricityIndex: 100,
        waterIndex: 10,
        electricityUsage: 0,
        waterUsage: 0,
      },
    });
    const mr2 = await prismaSystem.meterReading.create({
      data: {
        tenantId,
        roomId: room.id,
        billingMonth: new Date('2026-11-01T00:00:00.000Z'),
        electricityIndex: 100,
        waterIndex: 10,
        electricityUsage: 0,
        waterUsage: 0,
      },
    });

    const invSoon = await prismaSystem.invoice.create({
      data: {
        tenantId,
        contractId: contract.id,
        meterReadingId: mr1.id,
        billingMonth: new Date('2026-12-01T00:00:00.000Z'),
        issueDate: fixedNow,
        dueDate: new Date('2026-12-21T00:00:00.000Z'), // còn 2 ngày (<= 3)
        rentAmount: 3000000,
        electricityUnitPrice: 3500,
        waterUnitPrice: 15000,
        electricityAmount: 0,
        waterAmount: 0,
        serviceAmount: 0,
        totalAmount: 3000000,
        status: InvoiceStatus.UNPAID,
      },
    });
    dueSoonInvoiceId = invSoon.id;

    const invOverdue = await prismaSystem.invoice.create({
      data: {
        tenantId,
        contractId: contract.id,
        meterReadingId: mr2.id,
        billingMonth: new Date('2026-11-01T00:00:00.000Z'),
        issueDate: new Date('2026-11-05T00:00:00.000Z'),
        dueDate: new Date('2026-11-15T00:00:00.000Z'), // quá hạn
        rentAmount: 3000000,
        electricityUnitPrice: 3500,
        waterUnitPrice: 15000,
        electricityAmount: 0,
        waterAmount: 0,
        serviceAmount: 0,
        totalAmount: 3000000,
        status: InvoiceStatus.UNPAID,
      },
    });
    overdueInvoiceId = invOverdue.id;
  });

  afterAll(async () => {
    if (tenantId) {
      await prismaSystem.notification.deleteMany({ where: { tenantId } });
      await prismaSystem.invoice.deleteMany({ where: { tenantId } });
      await prismaSystem.meterReading.deleteMany({ where: { tenantId } });
      await prismaSystem.contract.deleteMany({ where: { tenantId } });
      await prismaSystem.room.deleteMany({ where: { tenantId } });
      await prismaSystem.property.deleteMany({ where: { tenantId } });
      await prismaSystem.user.deleteMany({ where: { tenantId } });
      await prismaSystem.tenant.delete({ where: { id: tenantId } });
    }
    if (planId) await prismaSystem.plan.delete({ where: { id: planId } });
    await prismaSystem.$disconnect();
  });

  it('Tạo đủ 3 loại thông báo nhắc hạn và không gửi trùng khi chạy lại (idempotent)', async () => {
    const fixedNow = new Date('2026-12-19T03:00:00.000Z');
    await runReminderSweep(fixedNow);

    const notifs = await prismaSystem.notification.findMany({
      where: { tenantId },
    });

    expect(
      notifs.some((n) => n.userId === renterId && n.type === 'INVOICE_DUE_SOON' && n.entityId === dueSoonInvoiceId)
    ).toBe(true);
    expect(
      notifs.some((n) => n.userId === renterId && n.type === 'INVOICE_OVERDUE' && n.entityId === overdueInvoiceId)
    ).toBe(true);
    expect(
      notifs.some((n) => n.userId === landlordId && n.type === 'CONTRACT_EXPIRING_SOON' && n.entityId === expiringContractId)
    ).toBe(true);

    const countFirst = notifs.length;
    await runReminderSweep(fixedNow);
    const countSecond = await prismaSystem.notification.count({ where: { tenantId } });
    expect(countSecond).toBe(countFirst);
  });
});
