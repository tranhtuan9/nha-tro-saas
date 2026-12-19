import { ContractStatus, InvoiceStatus, TenantStatus, UserRole } from '@prisma/client';
import { prismaSystem } from '../lib/db';
import { getTodayDateOnly } from '../lib/timezone';

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const INVOICE_DUE_SOON_DAYS = 3;
const CONTRACT_EXPIRING_SOON_DAYS = 15;
const SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 giờ

export interface ReminderSweepResult {
  invoiceDueSoonCount: number;
  invoiceOverdueCount: number;
  contractExpiringCount: number;
}

function addDaysUtc(date: Date, days: number): Date {
  return new Date(date.getTime() + days * MS_PER_DAY);
}

function formatDateVi(date: Date): string {
  const day = String(date.getUTCDate()).padStart(2, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const year = date.getUTCFullYear();
  return `${day}/${month}/${year}`;
}

function formatYearMonthVi(date: Date): string {
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const year = date.getUTCFullYear();
  return `${month}/${year}`;
}

async function createReminderIfNotSent(input: {
  tenantId: string;
  userId: string;
  type: string;
  entityId: string;
  title: string;
  content: string;
}): Promise<boolean> {
  // prismaSystem: job nền hệ thống chạy định kỳ không có JWT phiên người dùng.
  const existed = await prismaSystem.notification.findFirst({
    where: {
      tenantId: input.tenantId,
      userId: input.userId,
      type: input.type,
      entityId: input.entityId,
    },
    select: { id: true },
  });
  if (existed) return false;

  await prismaSystem.notification.create({
    data: {
      tenantId: input.tenantId,
      userId: input.userId,
      type: input.type,
      entityId: input.entityId,
      title: input.title,
      content: input.content,
    },
  });
  return true;
}

/**
 * Quét định kỳ hóa đơn sắp đến hạn (<= 3 ngày), hóa đơn quá hạn và hợp đồng sắp hết hạn (<= 15 ngày).
 * Có chống gửi trùng theo (tenantId, userId, type, entityId).
 */
export async function runReminderSweep(now: Date = new Date()): Promise<ReminderSweepResult> {
  const today = getTodayDateOnly(now);
  const dueSoonLimit = addDaysUtc(today, INVOICE_DUE_SOON_DAYS);
  const contractSoonLimit = addDaysUtc(today, CONTRACT_EXPIRING_SOON_DAYS);

  let invoiceDueSoonCount = 0;
  let invoiceOverdueCount = 0;
  let contractExpiringCount = 0;

  // 1. Hóa đơn sắp đến hạn (trong 3 ngày tới)
  const dueSoonInvoices = await prismaSystem.invoice.findMany({
    where: {
      status: InvoiceStatus.UNPAID,
      dueDate: { gte: today, lte: dueSoonLimit },
      tenant: { status: TenantStatus.ACTIVE },
    },
    select: {
      id: true,
      tenantId: true,
      billingMonth: true,
      dueDate: true,
      totalAmount: true,
      contract: {
        select: {
          renterId: true,
          room: { select: { roomCode: true } },
        },
      },
    },
  });

  for (const inv of dueSoonInvoices) {
    const created = await createReminderIfNotSent({
      tenantId: inv.tenantId,
      userId: inv.contract.renterId,
      type: 'INVOICE_DUE_SOON',
      entityId: inv.id,
      title: 'Hóa đơn sắp đến hạn thanh toán',
      content: `Hóa đơn phòng ${inv.contract.room.roomCode} kỳ ${formatYearMonthVi(inv.billingMonth)} (${inv.totalAmount.toString()} đ) sẽ đến hạn vào ${formatDateVi(inv.dueDate)}.`,
    });
    if (created) invoiceDueSoonCount += 1;
  }

  // 2. Hóa đơn đã quá hạn
  const overdueInvoices = await prismaSystem.invoice.findMany({
    where: {
      status: InvoiceStatus.UNPAID,
      dueDate: { lt: today },
      tenant: { status: TenantStatus.ACTIVE },
    },
    select: {
      id: true,
      tenantId: true,
      billingMonth: true,
      dueDate: true,
      totalAmount: true,
      contract: {
        select: {
          renterId: true,
          room: { select: { roomCode: true } },
        },
      },
    },
  });

  for (const inv of overdueInvoices) {
    const created = await createReminderIfNotSent({
      tenantId: inv.tenantId,
      userId: inv.contract.renterId,
      type: 'INVOICE_OVERDUE',
      entityId: inv.id,
      title: 'Hóa đơn đã quá hạn thanh toán',
      content: `Hóa đơn phòng ${inv.contract.room.roomCode} kỳ ${formatYearMonthVi(inv.billingMonth)} (${inv.totalAmount.toString()} đ) đã quá hạn từ ngày ${formatDateVi(inv.dueDate)}.`,
    });
    if (created) invoiceOverdueCount += 1;
  }

  // 3. Hợp đồng sắp hết hạn (trong 15 ngày tới) -> nhắc Chủ trọ
  const expiringContracts = await prismaSystem.contract.findMany({
    where: {
      status: ContractStatus.ACTIVE,
      endDate: { gte: today, lte: contractSoonLimit },
      tenant: { status: TenantStatus.ACTIVE },
    },
    select: {
      id: true,
      tenantId: true,
      endDate: true,
      room: { select: { roomCode: true } },
      renter: { select: { fullName: true } },
    },
  });

  const landlordCache = new Map<string, string | null>();
  for (const contract of expiringContracts) {
    let landlordId = landlordCache.get(contract.tenantId);
    if (landlordId === undefined) {
      const landlord = await prismaSystem.user.findFirst({
        where: { tenantId: contract.tenantId, role: UserRole.LANDLORD },
        select: { id: true },
      });
      landlordId = landlord?.id ?? null;
      landlordCache.set(contract.tenantId, landlordId);
    }
    if (!landlordId) continue;

    const created = await createReminderIfNotSent({
      tenantId: contract.tenantId,
      userId: landlordId,
      type: 'CONTRACT_EXPIRING_SOON',
      entityId: contract.id,
      title: 'Hợp đồng sắp hết hạn',
      content: `Hợp đồng phòng ${contract.room.roomCode} (${contract.renter.fullName}) sẽ hết hạn vào ngày ${formatDateVi(contract.endDate)}.`,
    });
    if (created) contractExpiringCount += 1;
  }

  return { invoiceDueSoonCount, invoiceOverdueCount, contractExpiringCount };
}

export function startReminderScheduler(): void {
  const safeSweep = () => {
    runReminderSweep()
      .then((res) => {
        const total =
          res.invoiceDueSoonCount + res.invoiceOverdueCount + res.contractExpiringCount;
        if (total > 0) {
          console.log('[ReminderJob]', res);
        }
      })
      .catch((err) => {
        console.error('[ReminderJob]', err);
      });
  };

  const initialTimer = setTimeout(safeSweep, 5000);
  initialTimer.unref();

  const interval = setInterval(safeSweep, SWEEP_INTERVAL_MS);
  interval.unref();
}
