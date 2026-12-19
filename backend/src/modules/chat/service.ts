import { ContractStatus, UserRole } from '@prisma/client';
import { getTenantDb, prismaSystem, type TenantContext } from '../../lib/db';
import { ApiError } from '../../lib/ApiError';
import type { MessageListQuery, OpenThreadInput, SendMessageInput } from './schema';

function requireUserId(context: TenantContext): string {
  if (!context.userId) {
    throw ApiError.forbidden('NO_USER', 'Tài khoản không hợp lệ');
  }
  return context.userId;
}

async function resolveLandlord(tenantId: string): Promise<{ id: string; fullName: string }> {
  // prismaSystem: Renter bị RLS hạn chế trên bảng users nên không tự SELECT được row LANDLORD.
  // tenantId luôn lấy từ JWT đã xác thực; chỉ lấy id và fullName.
  const landlord = await prismaSystem.user.findFirst({
    where: { tenantId, role: UserRole.LANDLORD },
    select: { id: true, fullName: true },
  });
  if (!landlord) {
    throw ApiError.notFound('LANDLORD_NOT_FOUND', 'Không tìm thấy chủ nhà trọ');
  }
  return landlord;
}

/**
 * Liệt kê danh sách cuộc trò chuyện:
 * - LANDLORD: thấy toàn bộ luồng chat hiện có với các người thuê trong Tenant.
 * - RENTER: tự động tìm hoặc khởi tạo luồng chat duy nhất với Chủ trọ của mình.
 */
export async function listThreads(context: TenantContext) {
  const db = getTenantDb(context);
  const userId = requireUserId(context);

  if (context.role === UserRole.RENTER) {
    const landlord = await resolveLandlord(context.tenantId);
    let thread = await db.chatThread.findFirst({
      where: { renterId: userId },
      select: {
        id: true,
        tenantId: true,
        landlordId: true,
        renterId: true,
        lastMessageAt: true,
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { id: true, content: true, senderId: true, createdAt: true },
        },
      },
    });

    if (!thread) {
      thread = await db.chatThread.create({
        data: {
          tenantId: context.tenantId,
          landlordId: landlord.id,
          renterId: userId,
        },
        select: {
          id: true,
          tenantId: true,
          landlordId: true,
          renterId: true,
          lastMessageAt: true,
          messages: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { id: true, content: true, senderId: true, createdAt: true },
          },
        },
      });
    }

    const unreadCount = await db.chatMessage.count({
      where: { threadId: thread.id, senderId: { not: userId }, isRead: false },
    });

    return [
      {
        id: thread.id,
        renterId: thread.renterId,
        landlordId: thread.landlordId,
        peerName: landlord.fullName,
        roomCode: null,
        propertyName: null,
        lastMessageAt: thread.lastMessageAt,
        lastMessage: thread.messages[0] ?? null,
        unreadCount,
      },
    ];
  }

  // LANDLORD: trả các thread hiện có + phòng ACTIVE của từng người thuê.
  const threads = await db.chatThread.findMany({
    orderBy: [{ lastMessageAt: 'desc' }, { createdAt: 'desc' }],
    select: {
      id: true,
      renterId: true,
      landlordId: true,
      lastMessageAt: true,
      renter: {
        select: {
          id: true,
          fullName: true,
          contracts: {
            where: { status: ContractStatus.ACTIVE },
            take: 1,
            select: {
              room: { select: { roomCode: true, property: { select: { name: true } } } },
            },
          },
        },
      },
      messages: {
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: { id: true, content: true, senderId: true, createdAt: true },
      },
    },
  });

  const unreadGroups = await db.chatMessage.groupBy({
    by: ['threadId'],
    where: { senderId: { not: userId }, isRead: false },
    _count: { _all: true },
  });
  const unreadByThread = new Map(unreadGroups.map((g) => [g.threadId, g._count._all]));

  return threads.map((t) => {
    const activeContract = t.renter.contracts[0];
    return {
      id: t.id,
      renterId: t.renterId,
      landlordId: t.landlordId,
      peerName: t.renter.fullName,
      roomCode: activeContract?.room.roomCode ?? null,
      propertyName: activeContract?.room.property.name ?? null,
      lastMessageAt: t.lastMessageAt,
      lastMessage: t.messages[0] ?? null,
      unreadCount: unreadByThread.get(t.id) ?? 0,
    };
  });
}

/**
 * Landlord mở (hoặc lấy lại) luồng chat với một người thuê cụ thể trong Tenant.
 */
export async function openThreadForLandlord(context: TenantContext, input: OpenThreadInput) {
  const db = getTenantDb(context);
  const landlordId = requireUserId(context);

  const renter = await db.user.findFirst({
    where: { id: input.renterId, role: UserRole.RENTER },
    select: {
      id: true,
      fullName: true,
      contracts: {
        where: { status: ContractStatus.ACTIVE },
        take: 1,
        select: {
          room: { select: { roomCode: true, property: { select: { name: true } } } },
        },
      },
    },
  });
  if (!renter) {
    throw ApiError.notFound('RENTER_NOT_FOUND', 'Không tìm thấy người thuê');
  }

  let thread = await db.chatThread.findUnique({
    where: {
      uq_chat_thread_tenant_renter: {
        tenantId: context.tenantId,
        renterId: renter.id,
      },
    },
    select: {
      id: true,
      renterId: true,
      landlordId: true,
      lastMessageAt: true,
      messages: {
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: { id: true, content: true, senderId: true, createdAt: true },
      },
    },
  });

  if (!thread) {
    thread = await db.chatThread.create({
      data: {
        tenantId: context.tenantId,
        landlordId,
        renterId: renter.id,
      },
      select: {
        id: true,
        renterId: true,
        landlordId: true,
        lastMessageAt: true,
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { id: true, content: true, senderId: true, createdAt: true },
        },
      },
    });
  }

  const activeContract = renter.contracts[0];
  return {
    id: thread.id,
    renterId: thread.renterId,
    landlordId: thread.landlordId,
    peerName: renter.fullName,
    roomCode: activeContract?.room.roomCode ?? null,
    propertyName: activeContract?.room.property.name ?? null,
    lastMessageAt: thread.lastMessageAt,
    lastMessage: thread.messages[0] ?? null,
    unreadCount: 0,
  };
}

export async function listMessages(
  context: TenantContext,
  threadId: string,
  query: MessageListQuery
) {
  const db = getTenantDb(context);
  const thread = await db.chatThread.findUnique({
    where: { id: threadId },
    select: { id: true },
  });
  if (!thread) {
    throw ApiError.notFound('THREAD_NOT_FOUND', 'Không tìm thấy cuộc trò chuyện');
  }

  const rows = await db.chatMessage.findMany({
    where: { threadId },
    orderBy: { createdAt: 'desc' },
    take: query.limit,
    select: {
      id: true,
      threadId: true,
      senderId: true,
      content: true,
      isRead: true,
      createdAt: true,
    },
  });

  return rows.reverse();
}

export async function sendMessage(
  context: TenantContext,
  threadId: string,
  input: SendMessageInput
) {
  const db = getTenantDb(context);
  const senderId = requireUserId(context);

  return db.tenantTransaction(async (tx) => {
    const thread = await tx.chatThread.findUnique({
      where: { id: threadId },
      select: { id: true },
    });
    if (!thread) {
      throw ApiError.notFound('THREAD_NOT_FOUND', 'Không tìm thấy cuộc trò chuyện');
    }

    const message = await tx.chatMessage.create({
      data: {
        tenantId: context.tenantId,
        threadId,
        senderId,
        content: input.content,
      },
      select: {
        id: true,
        threadId: true,
        senderId: true,
        content: true,
        isRead: true,
        createdAt: true,
      },
    });

    await tx.chatThread.update({
      where: { id: threadId },
      data: { lastMessageAt: message.createdAt },
    });

    return message;
  });
}

export async function markThreadRead(context: TenantContext, threadId: string) {
  const db = getTenantDb(context);
  const userId = requireUserId(context);

  const thread = await db.chatThread.findUnique({
    where: { id: threadId },
    select: { id: true },
  });
  if (!thread) {
    throw ApiError.notFound('THREAD_NOT_FOUND', 'Không tìm thấy cuộc trò chuyện');
  }

  const result = await db.chatMessage.updateMany({
    where: { threadId, senderId: { not: userId }, isRead: false },
    data: { isRead: true },
  });

  return { updatedCount: result.count };
}
