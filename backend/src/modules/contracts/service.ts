import { Prisma, ContractStatus, InvoiceStatus, RoomStatus, UserRole } from '@prisma/client';
import { getTenantDb, prismaSystem, TenantContext } from '../../lib/db';
import { ApiError } from '../../lib/ApiError';
import { getTodayDateOnly } from '../../lib/timezone';
import { saveHandoverImages } from '../../lib/uploads';
import {
  ContractListQuery,
  CreateContractInput,
  UpdateContractInput,
  TerminateContractInput,
  CreateCheckoutRequestInput,
  RespondCheckoutRequestInput,
  SaveHandoverChecklistInput,
  CreateOccupantInput,
  UpdateOccupantInput,
} from './schema';

const contractSelect = {
  id: true,
  tenantId: true,
  roomId: true,
  renterId: true,
  startDate: true,
  endDate: true,
  monthlyRent: true,
  deposit: true,
  terms: true,
  status: true,
  terminatedReason: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.ContractSelect;

type ContractRow = Prisma.ContractGetPayload<{ select: typeof contractSelect }>;
// List select: kem room + propertyName de frontend hien thi ten nha tro, so phong.
const contractListSelect = {
  ...contractSelect,
  room: {
    select: {
      id: true,
      roomCode: true,
      propertyId: true,
      property: { select: { id: true, name: true } },
    },
  },
} satisfies Prisma.ContractSelect;

type ContractListRow = Prisma.ContractGetPayload<{ select: typeof contractListSelect }>;


// Q2: chi tiáº¿t tráº£ kÃ¨m room (pháº³ng, cÃ³ propertyName) vÃ  renter (KHÃ”NG passwordHash/nationalId).
const contractDetailSelect = {
  ...contractSelect,
  room: {
    select: {
      id: true,
      roomCode: true,
      propertyId: true,
      property: { select: { id: true, name: true } },
    },
  },
  renter: { select: { id: true, fullName: true, email: true, phone: true } },
} satisfies Prisma.ContractSelect;

type ContractDetailRow = Prisma.ContractGetPayload<{ select: typeof contractDetailSelect }>;

/**
 * Q2/Pháº§n C: tiá»n tá»‡ Decimal (monthlyRent, deposit) tráº£ JSON dáº¡ng string.
 */
function serializeContract(contract: ContractRow) {
  return {
    ...contract,
    monthlyRent: contract.monthlyRent.toString(),
    deposit: contract.deposit.toString(),
  };
}


function serializeContractList(contract: ContractListRow) {
  const { room, ...rest } = contract;
  return {
    ...serializeContract(rest),
    room: {
      id: room.id,
      roomCode: room.roomCode,
      propertyId: room.propertyId,
      propertyName: room.property.name,
    },
  };
}

function serializeContractDetail(contract: ContractDetailRow) {
  const { room, renter, ...rest } = contract;
  return {
    ...serializeContract(rest),
    room: {
      id: room.id,
      roomCode: room.roomCode,
      propertyId: room.propertyId,
      propertyName: room.property.name,
    },
    renter,
  };
}

function buildContractWhere(query: ContractListQuery): Prisma.ContractWhereInput {
  const where: Prisma.ContractWhereInput = {};
  if (query.roomId) where.roomId = query.roomId;
  if (query.renterId) where.renterId = query.renterId;
  if (query.status) where.status = query.status;
  if (query.propertyId) where.room = { propertyId: query.propertyId };
  return where;
}

function isUniqueViolation(err: unknown): err is Prisma.PrismaClientKnownRequestError {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError &&
    err.code === 'P2002'
  );
}

function toDateOnly(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`);
}

function dateOnlyToString(value: Date): string {
  return value.toISOString().slice(0, 10);
}

export async function listContracts(context: TenantContext, query: ContractListQuery) {
  const db = getTenantDb(context);
  const where = buildContractWhere(query);

  const total = await db.contract.count({ where });
  const rows = await db.contract.findMany({
    where,
    select: contractListSelect,
    orderBy: { createdAt: 'desc' },
    skip: (query.page - 1) * query.pageSize,
    take: query.pageSize,
  });

  return {
    data: rows.map(serializeContractList),
    pagination: { page: query.page, pageSize: query.pageSize, total },
  };
}

/**
 * Validate dá»¯ liá»‡u táº¡o há»£p Ä‘á»“ng (renter, phÃ²ng, há»£p Ä‘á»“ng Ä‘ang hiá»‡u lá»±c cá»§a phÃ²ng).
 * DÃ¹ng CHUNG cho previewContract vÃ  create hai Ä‘Æ°á»ng khÃ´ng bao giá» lá»‡ch luáº­t.
 * Gá»i bÃªn trong transaction (tx).
 */
async function buildContractData(
  tx: Prisma.TransactionClient,
  input: CreateContractInput
): Promise<{ room: { id: string; roomCode: string } }> {
  // Q1: endDate pháº£i lá»›n hÆ¡n startDate (startDate quÃ¡ khá»© thÃ¬ váº«n cho phÃ©p).
  if (input.endDate <= input.startDate) {
    throw ApiError.badRequest(
      'INVALID_DATE_RANGE',
      'NgÃ y káº¿t thÃºc pháº£i lá»›n hÆ¡n ngÃ y báº¯t Ä‘áº§u'
    );
  }

  // renterId pháº£i trá» tá»›i User RENTER trong cÃ¹ng Tenant (RLS tá»± lá»c Tenant khÃ¡c).
  const renter = await tx.user.findUnique({
    where: { id: input.renterId },
    select: { id: true, role: true },
  });
  if (!renter || renter.role !== UserRole.RENTER) {
    throw ApiError.badRequest(
      'INVALID_RENTER',
      'renterId khÃ´ng há»£p lá»‡: ngÆ°á»i dÃ¹ng khÃ´ng tá»“n táº¡i hoáº·c khÃ´ng pháº£i NgÆ°á»i thuÃª'
    );
  }

  const room = await tx.room.findUnique({
    where: { id: input.roomId },
    select: {
      id: true,
      roomCode: true,
      status: true,
      availableFrom: true,
      property: { select: { isActive: true } },
    },
  });
  if (!room) throw ApiError.notFound('ROOM_NOT_FOUND', 'KhÃ´ng tÃ¬m tháº¥y phÃ²ng');

  // NhÃ  trá» cá»§a phÃ²ng Ä‘Ã£ bá»‹ áº©n -> khÃ´ng thá»ƒ táº¡o há»£p Ä‘á»“ng má»›i.
  if (!room.property.isActive) {
    throw ApiError.badRequest(
      'PROPERTY_INACTIVE',
      'NhÃ  trá» cá»§a phÃ²ng Ä‘Ã£ bá»‹ áº©n, khÃ´ng thá»ƒ táº¡o há»£p Ä‘á»“ng'
    );
  }

  // PhÃ²ng Ä‘ang báº£o trÃ¬ -> khÃ´ng kháº£ dá»¥ng.
  if (room.status === RoomStatus.MAINTENANCE) {
    throw ApiError.conflict(
      'ROOM_NOT_AVAILABLE',
      'PhÃ²ng Ä‘ang báº£o trÃ¬, khÃ´ng thá»ƒ táº¡o há»£p Ä‘á»“ng'
    );
  }

  // NgÃ y Ä‘á»‡m dá»n phÃ²ng (turnover_days): khÃ´ng cho thuÃª trÆ°á»›c ngÃ y sáºµn sÃ ng.
  const startDateObj = new Date(`${input.startDate}T00:00:00.000Z`);
  if (room.availableFrom && startDateObj < room.availableFrom) {
    const readyDateStr = room.availableFrom.toISOString().slice(0, 10);
    throw ApiError.conflict(
      'ROOM_IN_TURNOVER',
      `PhÃ²ng Ä‘ang trong thá»i gian dá»n dáº¹p/báº£o trÃ¬, chá»‰ sáºµn sÃ ng tá»« ngÃ y ${readyDateStr}`,
      { availableFrom: readyDateStr }
    );
  }

  // Má»—i phÃ²ng chá»‰ má»™t há»£p Ä‘á»“ng ACTIVE (cháº·n sá»›m; race váº«n báº¯t bá»Ÿi uq_contract_active_room).
  const activeContract = await tx.contract.findFirst({
    where: { roomId: input.roomId, status: ContractStatus.ACTIVE },
    select: { id: true },
  });
  if (activeContract) {
    throw ApiError.conflict(
      'ROOM_ALREADY_OCCUPIED',
      'PhÃ²ng Ä‘Ã£ cÃ³ há»£p Ä‘á»“ng hiá»‡u lá»±c, khÃ´ng thá»ƒ táº¡o há»£p Ä‘á»“ng má»›i'
    );
  }

  return { room: { id: room.id, roomCode: room.roomCode } };
}

/**
 * UC15 (xem trÆ°á»›c): validate nhÆ° create nhÆ°ng KHÃ”NG ghi gÃ¬.
 * DÃ¹ng cho AI táº¡o Ä‘á» xuáº¥t (UC22) vÃ  kiá»ƒm tra láº¡i khi xÃ¡c nháº­n (UC23).
 */
export async function previewContract(context: TenantContext, input: CreateContractInput) {
  const db = getTenantDb(context);

  return db.tenantTransaction(async (tx) => {
    const { room } = await buildContractData(tx, input);
    return {
      roomId: room.id,
      roomCode: room.roomCode,
      renterId: input.renterId,
      startDate: input.startDate,
      endDate: input.endDate,
      monthlyRent: input.monthlyRent.toString(),
      deposit: input.deposit.toString(),
      terms: input.terms ?? null,
      status: ContractStatus.ACTIVE,
      willSetRoomStatus: RoomStatus.OCCUPIED,
    };
  });
}

/**
 * UC15: Táº¡o há»£p Ä‘á»“ng. Táº¡o Contract + chuyá»ƒn Room sang OCCUPIED trong Má»˜T transaction
 * (khÃ´ng cáº§n khÃ³a dÃ²ng Tenant vÃ¬ khÃ´ng liÃªn quan giá»›i háº¡n gÃ³i).
 */
export async function createContract(context: TenantContext, input: CreateContractInput) {
  const db = getTenantDb(context);

  try {
    return await db.tenantTransaction(async (tx) => {
      await buildContractData(tx, input);

      const contract = await tx.contract.create({
        data: {
          tenantId: context.tenantId,
          roomId: input.roomId,
          renterId: input.renterId,
          startDate: toDateOnly(input.startDate),
          endDate: toDateOnly(input.endDate),
          monthlyRent: input.monthlyRent,
          deposit: input.deposit,
          terms: input.terms ?? null,
          status: ContractStatus.ACTIVE,
        },
        select: contractSelect,
      });

      // CÃ¹ng transaction: phÃ²ng vá»«a cÃ³ há»£p Ä‘á»“ng ACTIVE -> OCCUPIED.
      await tx.room.update({
        where: { id: input.roomId },
        data: { status: RoomStatus.OCCUPIED },
      });

      return serializeContract(contract);
    });
  } catch (err) {
    // Partial unique index uq_contract_active_room (má»—i phÃ²ng chá»‰ 1 há»£p Ä‘á»“ng ACTIVE).
    if (isUniqueViolation(err)) {
      throw ApiError.conflict(
        'ROOM_ALREADY_OCCUPIED',
        'PhÃ²ng Ä‘Ã£ cÃ³ há»£p Ä‘á»“ng hiá»‡u lá»±c, khÃ´ng thá»ƒ táº¡o há»£p Ä‘á»“ng má»›i'
      );
    }
    throw err;
  }
}

export async function getContract(context: TenantContext, contractId: string) {
  const db = getTenantDb(context);
  const contract = await db.contract.findUnique({
    where: { id: contractId },
    select: contractDetailSelect,
  });

  if (!contract) throw ApiError.notFound('CONTRACT_NOT_FOUND', 'KhÃ´ng tÃ¬m tháº¥y há»£p Ä‘á»“ng');
  return serializeContractDetail(contract);
}

/**
 * Äá»‘i chiáº¿u tiá»n cá»c vá»›i cÃ´ng ná»£ trÆ°á»›c khi tráº£ phÃ²ng.
 * Chá»‰ Ä‘áº¿m hÃ³a Ä‘Æ¡n UNPAID (Ä‘Ã£ gá»“m hÃ³a Ä‘Æ¡n quÃ¡ háº¡n); khÃ´ng tÃ­nh hÃ³a Ä‘Æ¡n CANCELLED/PAID.
 */
export async function getContractSettlementPreview(context: TenantContext, contractId: string) {
  const db = getTenantDb(context);

  return db.tenantTransaction(async (tx) => {
    const contract = await tx.contract.findUnique({
      where: { id: contractId },
      select: { id: true, deposit: true },
    });
    if (!contract) throw ApiError.notFound('CONTRACT_NOT_FOUND', 'KhÃ´ng tÃ¬m tháº¥y há»£p Ä‘á»“ng');

    const unpaid = await tx.invoice.aggregate({
      where: { contractId, status: InvoiceStatus.UNPAID },
      _count: { _all: true },
      _sum: { totalAmount: true },
    });

    const unpaidTotalAmount = unpaid._sum.totalAmount ?? new Prisma.Decimal(0);
    return {
      contractId: contract.id,
      deposit: contract.deposit.toString(),
      unpaidInvoiceCount: unpaid._count._all,
      unpaidTotalAmount: unpaidTotalAmount.toString(),
      estimatedRefundAmount: contract.deposit.minus(unpaidTotalAmount).toString(),
    };
  });
}

/**
 * Sá»­a há»£p Ä‘á»“ng: chá»‰ sá»­a Ä‘Æ°á»£c há»£p Ä‘á»“ng ACTIVE; khÃ´ng Ä‘á»•i roomId/renterId/startDate.
 */
export async function updateContract(
  context: TenantContext,
  contractId: string,
  input: UpdateContractInput
) {
  const db = getTenantDb(context);

  return db.tenantTransaction(async (tx) => {
    const existing = await tx.contract.findUnique({
      where: { id: contractId },
      select: { id: true, status: true, startDate: true },
    });
    if (!existing) throw ApiError.notFound('CONTRACT_NOT_FOUND', 'KhÃ´ng tÃ¬m tháº¥y há»£p Ä‘á»“ng');
    if (existing.status !== ContractStatus.ACTIVE) {
      throw ApiError.conflict(
        'CONTRACT_NOT_ACTIVE',
        'Chá»‰ chá»‰nh sá»­a Ä‘Æ°á»£c há»£p Ä‘á»“ng Ä‘ang hiá»‡u lá»±c'
      );
    }

    if (input.endDate !== undefined && input.endDate <= dateOnlyToString(existing.startDate)) {
      throw ApiError.badRequest(
        'INVALID_DATE_RANGE',
        'NgÃ y káº¿t thÃºc pháº£i lá»›n hÆ¡n ngÃ y báº¯t Ä‘áº§u'
      );
    }

    const updated = await tx.contract.update({
      where: { id: contractId },
      data: {
        ...(input.endDate !== undefined && { endDate: toDateOnly(input.endDate) }),
        ...(input.monthlyRent !== undefined && { monthlyRent: input.monthlyRent }),
        ...(input.deposit !== undefined && { deposit: input.deposit }),
        ...(input.terms !== undefined && { terms: input.terms }),
      },
      select: contractSelect,
    });

    return serializeContract(updated);
  });
}

/**
 * Cháº¥m dá»©t há»£p Ä‘á»“ng sá»›m: status = TERMINATED + Room -> AVAILABLE trong Má»˜T transaction.
 * reason lÆ°u vÃ o cá»™t terminated_reason (Ä‘Ã£ thÃªm migration riÃªng).
 */
export async function terminateContract(
  context: TenantContext,
  contractId: string,
  input: TerminateContractInput
) {
  const db = getTenantDb(context);

  return db.tenantTransaction(async (tx) => {
    const existing = await tx.contract.findUnique({
      where: { id: contractId },
      select: {
        id: true,
        status: true,
        roomId: true,
        room: { select: { property: { select: { turnoverDays: true } } } },
      },
    });
    if (!existing) throw ApiError.notFound('CONTRACT_NOT_FOUND', 'KhÃ´ng tÃ¬m tháº¥y há»£p Ä‘á»“ng');
    if (existing.status !== ContractStatus.ACTIVE) {
      throw ApiError.conflict(
        'CONTRACT_NOT_ACTIVE',
        'Chá»‰ cháº¥m dá»©t Ä‘Æ°á»£c há»£p Ä‘á»“ng Ä‘ang hiá»‡u lá»±c'
      );
    }

    const updated = await tx.contract.update({
      where: { id: contractId },
      data: {
        status: ContractStatus.TERMINATED,
        terminatedReason: input.reason || null,
      },
      select: contractSelect,
    });

    const turnoverDays = existing.room.property.turnoverDays ?? 0;
    const availableFrom =
      turnoverDays > 0
        ? new Date(getTodayDateOnly().getTime() + turnoverDays * 24 * 60 * 60 * 1000)
        : null;

    // CÃ¹ng transaction: tráº£ phÃ²ng vá» AVAILABLE vÃ  Ä‘áº·t ngÃ y sáºµn sÃ ng theo turnover_days.
    await tx.room.update({
      where: { id: existing.roomId },
      data: { status: RoomStatus.AVAILABLE, availableFrom },
    });

    return serializeContract(updated);
  });
}

export async function createCheckoutRequest(
  context: TenantContext,
  contractId: string,
  input: CreateCheckoutRequestInput
) {
  const db = getTenantDb(context);
  if (!context.userId) {
    throw ApiError.forbidden('NO_USER', 'TÃ i khoáº£n khÃ´ng há»£p lá»‡');
  }

  const contract = await db.contract.findUnique({
    where: { id: contractId },
    select: { id: true, status: true, renterId: true, room: { select: { roomCode: true } } },
  });
  if (!contract) throw ApiError.notFound('CONTRACT_NOT_FOUND', 'KhÃ´ng tÃ¬m tháº¥y há»£p Ä‘á»“ng');
  if (contract.status !== ContractStatus.ACTIVE) {
    throw ApiError.conflict('CONTRACT_NOT_ACTIVE', 'Chá»‰ gá»­i yÃªu cáº§u tráº£ phÃ²ng cho há»£p Ä‘á»“ng Ä‘ang hiá»‡u lá»±c');
  }

  const pending = await db.checkoutRequest.findFirst({
    where: { contractId, status: 'PENDING' },
    select: { id: true },
  });
  if (pending) {
    throw ApiError.conflict('CHECKOUT_REQUEST_PENDING', 'Há»£p Ä‘á»“ng nÃ y Ä‘ang cÃ³ yÃªu cáº§u tráº£ phÃ²ng chá» duyá»‡t');
  }

  const created = await db.checkoutRequest.create({
    data: {
      tenantId: context.tenantId,
      contractId,
      renterId: context.userId,
      requestedDate: new Date(`${input.requestedDate}T00:00:00.000Z`),
      reason: input.reason,
    },
  });

  // Renter ghi notification cho Landlord (ngÆ°á»i khÃ¡c) â€” dÃ¹ng prismaSystem (BYPASSRLS).
  // tenantId luÃ´n láº¥y tá»« JWT Ä‘Ã£ xÃ¡c thá»±c.
  try {
    const landlord = await prismaSystem.user.findFirst({
      where: { tenantId: context.tenantId, role: UserRole.LANDLORD },
      select: { id: true },
    });
    if (landlord) {
      await prismaSystem.notification.create({
        data: {
          tenantId: context.tenantId,
          userId: landlord.id,
          type: 'CHECKOUT_REQUEST',
          title: 'YÃªu cáº§u tráº£ phÃ²ng má»›i',
          content: `NgÆ°á»i thuÃª phÃ²ng ${contract.room.roomCode} vá»«a gá»­i yÃªu cáº§u tráº£ phÃ²ng ngÃ y ${input.requestedDate}.`,
          entityId: created.id,
        },
      });
    }
  } catch (err) {
    console.error('[CheckoutRequestNotification]', err);
  }

  return {
    ...created,
    requestedDate: created.requestedDate.toISOString().slice(0, 10),
  };
}

export async function listCheckoutRequests(context: TenantContext, contractId: string) {
  const db = getTenantDb(context);
  const rows = await db.checkoutRequest.findMany({
    where: { contractId },
    orderBy: { createdAt: 'desc' },
  });
  return rows.map((row) => ({
    ...row,
    requestedDate: row.requestedDate.toISOString().slice(0, 10),
  }));
}

export async function respondCheckoutRequest(
  context: TenantContext,
  requestId: string,
  input: RespondCheckoutRequestInput
) {
  const db = getTenantDb(context);
  const existing = await db.checkoutRequest.findUnique({
    where: { id: requestId },
    select: { id: true, status: true, renterId: true },
  });
  if (!existing) throw ApiError.notFound('CHECKOUT_REQUEST_NOT_FOUND', 'KhÃ´ng tÃ¬m tháº¥y yÃªu cáº§u tráº£ phÃ²ng');

  const updated = await db.checkoutRequest.update({
    where: { id: requestId },
    data: {
      status: input.status,
      ...(input.landlordNote !== undefined && { landlordNote: input.landlordNote }),
    },
  });

  try {
    await db.notification.create({
      data: {
        tenantId: context.tenantId,
        userId: existing.renterId,
        type: 'CHECKOUT_RESPONDED',
        title: input.status === 'APPROVED' ? 'YÃªu cáº§u tráº£ phÃ²ng Ä‘Æ°á»£c duyá»‡t' : 'YÃªu cáº§u tráº£ phÃ²ng bá»‹ tá»« chá»‘i',
        content:
          input.landlordNote ||
          (input.status === 'APPROVED'
            ? 'Chá»§ trá» Ä‘Ã£ duyá»‡t yÃªu cáº§u tráº£ phÃ²ng cá»§a báº¡n.'
            : 'Chá»§ trá» Ä‘Ã£ tá»« chá»‘i yÃªu cáº§u tráº£ phÃ²ng cá»§a báº¡n.'),
        entityId: updated.id,
      },
    });
  } catch (err) {
    console.error('[CheckoutRespondNotification]', err);
  }

  return {
    ...updated,
    requestedDate: updated.requestedDate.toISOString().slice(0, 10),
  };
}

export async function listHandoverChecklists(context: TenantContext, contractId: string) {
  const db = getTenantDb(context);
  return db.handoverChecklist.findMany({
    where: { contractId },
    orderBy: { createdAt: 'asc' },
  });
}

export async function saveHandoverChecklist(
  context: TenantContext,
  contractId: string,
  input: SaveHandoverChecklistInput
) {
  const db = getTenantDb(context);
  const contract = await db.contract.findUnique({
    where: { id: contractId },
    select: { id: true },
  });
  if (!contract) throw ApiError.notFound('CONTRACT_NOT_FOUND', 'KhÃ´ng tÃ¬m tháº¥y há»£p Ä‘á»“ng');

  const attachmentUrls = await saveHandoverImages(input.attachments ?? []);
  return db.handoverChecklist.upsert({
    where: {
      uq_handover_contract_phase: {
        contractId,
        phase: input.phase,
      },
    },
    create: {
      tenantId: context.tenantId,
      contractId,
      phase: input.phase,
      items: input.items,
      attachmentUrls,
      note: input.note ?? null,
    },
    update: {
      items: input.items,
      attachmentUrls,
      note: input.note ?? null,
    },
  });
}

function maskNationalId(value: string | null): string | null {
  if (!value) return null;
  if (value.length <= 4) return 'â€¢â€¢â€¢â€¢';
  return `${value.slice(0, 3)}${'â€¢'.repeat(Math.max(2, value.length - 5))}${value.slice(-2)}`;
}

export async function listOccupants(context: TenantContext, contractId: string) {
  const db = getTenantDb(context);
  const rows = await db.contractOccupant.findMany({
    where: { contractId },
    orderBy: { createdAt: 'asc' },
  });
  return rows.map((row) => ({
    ...row,
    nationalId: maskNationalId(row.nationalId),
  }));
}

export async function addOccupant(
  context: TenantContext,
  contractId: string,
  input: CreateOccupantInput
) {
  const db = getTenantDb(context);
  const contract = await db.contract.findUnique({
    where: { id: contractId },
    select: { id: true },
  });
  if (!contract) throw ApiError.notFound('CONTRACT_NOT_FOUND', 'KhÃ´ng tÃ¬m tháº¥y há»£p Ä‘á»“ng');

  const created = await db.contractOccupant.create({
    data: {
      tenantId: context.tenantId,
      contractId,
      fullName: input.fullName,
      phone: input.phone || null,
      nationalId: input.nationalId || null,
      relationship: input.relationship || null,
    },
  });
  return {
    ...created,
    nationalId: maskNationalId(created.nationalId),
  };
}

export async function updateOccupant(
  context: TenantContext,
  occupantId: string,
  input: UpdateOccupantInput
) {
  const db = getTenantDb(context);
  const existing = await db.contractOccupant.findUnique({
    where: { id: occupantId },
    select: { id: true },
  });
  if (!existing) throw ApiError.notFound('OCCUPANT_NOT_FOUND', 'Không tìm thấy người ở cùng');

  const updated = await db.contractOccupant.update({
    where: { id: occupantId },
    data: {
      tempResidenceStatus: input.tempResidenceStatus,
      tempResidenceRegisteredAt:
        input.tempResidenceStatus === 'REGISTERED' ? new Date() : null,
    },
  });
  return {
    ...updated,
    nationalId: maskNationalId(updated.nationalId),
  };
}

export async function removeOccupant(context: TenantContext, occupantId: string) {
  const db = getTenantDb(context);
  const existing = await db.contractOccupant.findUnique({
    where: { id: occupantId },
    select: { id: true },
  });
  if (!existing) throw ApiError.notFound('OCCUPANT_NOT_FOUND', 'KhÃ´ng tÃ¬m tháº¥y ngÆ°á»i á»Ÿ cÃ¹ng');
  await db.contractOccupant.delete({ where: { id: occupantId } });
  return { deleted: true };
}

/**
 * Káº¿t thÃºc há»£p Ä‘á»“ng theo ká»³: status = ENDED + Room -> AVAILABLE trong Má»˜T transaction.
 */
export async function endContract(context: TenantContext, contractId: string) {
  const db = getTenantDb(context);

  return db.tenantTransaction(async (tx) => {
    const existing = await tx.contract.findUnique({
      where: { id: contractId },
      select: {
        id: true,
        status: true,
        roomId: true,
        room: { select: { property: { select: { turnoverDays: true } } } },
      },
    });
    if (!existing) throw ApiError.notFound('CONTRACT_NOT_FOUND', 'KhÃ´ng tÃ¬m tháº¥y há»£p Ä‘á»“ng');
    if (existing.status !== ContractStatus.ACTIVE) {
      throw ApiError.conflict(
        'CONTRACT_NOT_ACTIVE',
        'Chá»‰ káº¿t thÃºc Ä‘Æ°á»£c há»£p Ä‘á»“ng Ä‘ang hiá»‡u lá»±c'
      );
    }

    const updated = await tx.contract.update({
      where: { id: contractId },
      data: { status: ContractStatus.ENDED },
      select: contractSelect,
    });

    const turnoverDays = existing.room.property.turnoverDays ?? 0;
    const availableFrom =
      turnoverDays > 0
        ? new Date(getTodayDateOnly().getTime() + turnoverDays * 24 * 60 * 60 * 1000)
        : null;

    await tx.room.update({
      where: { id: existing.roomId },
      data: { status: RoomStatus.AVAILABLE, availableFrom },
    });

    return serializeContract(updated);
  });
}
