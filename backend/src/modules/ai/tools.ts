import { z } from 'zod';
import type { FunctionDeclaration } from '@google/genai';
import { getTenantDb, TenantContext } from '../../lib/db';
import { ApiError } from '../../lib/ApiError';
import { getCurrentYearMonth, getTodayDateOnly } from '../../lib/timezone';
import { listRooms, previewRoomStatus } from '../rooms/service';
import { getUnpaidInvoices, getInvoiceSummary, previewInvoice } from '../invoices/service';
import { previewContract } from '../contracts/service';
import { listMeterReadings } from '../meter-readings/service';
import type { CreateInvoiceInput } from '../invoices/schema';
import type { CreateContractInput } from '../contracts/schema';
import type { UpdateRoomStatusInput } from '../rooms/schema';
import {
  normalizeText,
  resolveActiveContract,
  resolvePropertyId,
  resolveRenter,
  resolveRoom,
  resolveService,
} from './resolver';

/** Loại hành động ghi được phép tạo đề xuất (khớp action_type trong audit_logs). */
export type ProposalActionType = 'createInvoice' | 'createContract' | 'setRoomStatus';

export type ToolOutcome =
  | { type: 'result'; data: unknown }
  | { type: 'clarification'; message: string }
  | { type: 'error'; message: string }
  | {
    type: 'proposal';
    actionType: ProposalActionType;
    params: CreateInvoiceInput | CreateContractInput | { roomId: string; status: string };
    preview: unknown;
  };

const billingMonthRegex = /^\d{4}-(0[1-9]|1[0-2])$/;
const dateOnlyRegex = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

// Giới hạn kết quả gửi cho model: tránh nhồi ngữ cảnh và giảm bề mặt dữ liệu không tin cậy.
const MAX_ROWS = 50;
const MAX_STRING_CHARS = 500;

function capRows<T>(rows: T[]): T[] {
  return rows.slice(0, MAX_ROWS);
}

function truncate(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return value.length > MAX_STRING_CHARS ? `${value.slice(0, MAX_STRING_CHARS)}…` : value;
}

function currentYearMonth(): string {
  const { year, month } = getCurrentYearMonth();
  return `${year}-${String(month).padStart(2, '0')}`;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Ngày Date (@db.Date, UTC midnight) -> chuỗi YYYY-MM-DD. */
function toDateOnlyString(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
      return `${path}${issue.message}`;
    })
    .join('; ');
}

/* -------------------------------------------------------------------------- */
/* Tham số công cụ (Zod — kiểm tra TRƯỚC khi thực thi)                         */
/* -------------------------------------------------------------------------- */

const readPropertyName = z.string().trim().min(1).max(150);
const roomCode = z.string().trim().min(1).max(30);

const getVacantRoomsSchema = z
  .object({ propertyName: readPropertyName.optional() })
  .strict('Chỉ nhận propertyName');

const getRoomDetailsSchema = z
  .object({
    propertyName: readPropertyName.optional(),
    roomCode: roomCode.optional(),
    keyword: z.string().trim().min(1).max(80).optional(),
    status: z.enum(['AVAILABLE', 'OCCUPIED', 'MAINTENANCE']).optional(),
  })
  .strict('Chỉ nhận propertyName, roomCode, keyword, status');

const getUnpaidInvoicesSchema = z
  .object({ billingMonth: z.string().regex(billingMonthRegex, 'Kỳ phải có định dạng YYYY-MM').optional() })
  .strict('Chỉ nhận billingMonth');

const getMonthlyRevenueSchema = z
  .object({ month: z.string().regex(billingMonthRegex, 'Tháng phải có định dạng YYYY-MM').optional() })
  .strict('Chỉ nhận month');

const getMeterReadingsSchema = z
  .object({
    propertyName: readPropertyName.optional(),
    roomCode: roomCode.optional(),
    billingMonth: z.string().regex(billingMonthRegex, 'Kỳ phải có định dạng YYYY-MM').optional(),
  })
  .strict('Chỉ nhận propertyName, roomCode, billingMonth');

const getExpiringContractsSchema = z
  .object({
    days: z.coerce.number().int().min(1).max(180).default(30),
    propertyName: readPropertyName.optional(),
  })
  .strict('Chỉ nhận days, propertyName');

const getOpenSupportRequestsSchema = z
  .object({
    status: z.enum(['OPEN', 'IN_PROGRESS']).optional(),
    type: z.enum(['COMPLAINT', 'REPAIR', 'OTHER']).optional(),
  })
  .strict('Chỉ nhận status, type');

const getTenantRentersSchema = z
  .object({
    roomCode: roomCode.optional(),
    renterName: z.string().trim().min(1).max(150).optional(),
  })
  .strict('Chỉ nhận roomCode, renterName');

const createInvoiceToolSchema = z
  .object({
    roomCode,
    propertyName: readPropertyName.optional(),
    billingMonth: z.string().regex(billingMonthRegex, 'Kỳ phải có định dạng YYYY-MM'),
    serviceNames: z
      .array(
        z
          .object({
            name: z.string().trim().min(1).max(150),
            quantity: z.coerce.number().positive().max(999999.99),
          })
          .strict('Mỗi dịch vụ chỉ gồm name và quantity')
      )
      .max(20)
      .optional()
      .default([]),
    dueDate: z.string().regex(dateOnlyRegex, 'Ngày đáo hạn phải có định dạng YYYY-MM-DD').optional(),
  })
  .strict('Chỉ nhận roomCode, propertyName, billingMonth, serviceNames, dueDate');

const createContractToolSchema = z
  .object({
    roomCode,
    propertyName: readPropertyName.optional(),
    renterPhone: z.string().trim().min(6).max(20).optional(),
    renterName: z.string().trim().min(1).max(150).optional(),
    startDate: z.string().regex(dateOnlyRegex, 'Ngày bắt đầu phải có định dạng YYYY-MM-DD'),
    endDate: z.string().regex(dateOnlyRegex, 'Ngày kết thúc phải có định dạng YYYY-MM-DD'),
    monthlyRent: z.coerce.number().min(0, 'Tiền thuê không được âm'),
    deposit: z.coerce.number().min(0, 'Tiền cọc không được âm').optional(),
    terms: z.string().trim().max(5000).optional(),
  })
  .strict('Chỉ nhận roomCode, propertyName, renterPhone, renterName, startDate, endDate, monthlyRent, deposit, terms')
  .refine((data) => Boolean(data.renterPhone || data.renterName), {
    message: 'Cần cung cấp renterPhone hoặc renterName',
    path: ['renterPhone'],
  });

const setRoomStatusToolSchema = z
  .object({
    roomCode,
    propertyName: readPropertyName.optional(),
    status: z.enum(['AVAILABLE', 'MAINTENANCE'], {
      errorMap: () => ({ message: 'Chỉ được đặt AVAILABLE hoặc MAINTENANCE' }),
    }),
  })
  .strict('Chỉ nhận roomCode, propertyName, status');

/* -------------------------------------------------------------------------- */
/* Định nghĩa công cụ (registry)                                              */
/* -------------------------------------------------------------------------- */

type ToolDefinition = {
  name: string;
  description: string;
  kind: 'read' | 'write';
  parametersJsonSchema: Record<string, unknown>;
  schema: z.ZodTypeAny;
  run: (args: any, context: TenantContext) => Promise<ToolOutcome>;
};

const toolDefinitions: ToolDefinition[] = [
  {
    name: 'getVacantRooms',
    description:
      'Liệt kê các phòng đang trống (AVAILABLE). Có thể lọc theo tên nhà trọ. Trả về mã phòng, diện tích, giá thuê.',
    kind: 'read',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        propertyName: { type: 'string', description: 'Tên nhà trọ (tùy chọn)' },
      },
      additionalProperties: false,
    },
    schema: getVacantRoomsSchema,
    run: async (args, context) => {
      const db = getTenantDb(context);
      let propertyId: string | undefined;
      if (args.propertyName) {
        const resolved = await resolvePropertyId(db, args.propertyName);
        if (!resolved.ok) return { type: 'clarification', message: resolved.message };
        propertyId = resolved.value;
      }
      const rooms = await listRooms(context, {
        page: 1,
        pageSize: 100,
        status: 'AVAILABLE',
        propertyId,
      });
      return {
        type: 'result',
        data: capRows(
          rooms.data.map((room) => ({
            roomCode: room.roomCode,
            propertyName: room.propertyName,
            areaM2: room.areaM2,
            basePrice: room.basePrice,
            status: room.status,
            availableFrom: room.availableFrom,
            amenities: room.amenities,
            imageCount: room.imageUrls.length,
            description: truncate(room.description),
          }))
        ),
      };
    },
  },
  {
    name: 'getRoomDetails',
    description:
      'Tra cứu chi tiết phòng và nhà trọ: nội thất, tiện nghi (máy lạnh, tủ lạnh, gác lửng...), mô tả, giá phòng, giá điện nước và dịch vụ đi kèm. Dùng khi người dùng hỏi phòng nào có nội thất/máy lạnh hoặc hỏi chi tiết phòng/nhà trọ.',
    kind: 'read',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        propertyName: { type: 'string', description: 'Tên nhà trọ (tùy chọn)' },
        roomCode: { type: 'string', description: 'Mã phòng (tùy chọn)' },
        keyword: {
          type: 'string',
          description: 'Từ khóa tiện nghi hoặc dịch vụ cần lọc, vd: máy lạnh, nội thất, giữ xe (tùy chọn)',
        },
        status: {
          type: 'string',
          enum: ['AVAILABLE', 'OCCUPIED', 'MAINTENANCE'],
          description: 'Trạng thái phòng (tùy chọn)',
        },
      },
      additionalProperties: false,
    },
    schema: getRoomDetailsSchema,
    run: async (args, context) => {
      const db = getTenantDb(context);
      let propertyId: string | undefined;
      if (args.propertyName) {
        const resolved = await resolvePropertyId(db, args.propertyName);
        if (!resolved.ok) return { type: 'clarification', message: resolved.message };
        propertyId = resolved.value;
      }

      const where: Record<string, unknown> = {
        property: { isActive: true },
      };
      if (propertyId) where.propertyId = propertyId;
      if (args.status) where.status = args.status;
      if (args.roomCode) {
        where.roomCode = { equals: args.roomCode, mode: 'insensitive' };
      }

      const rooms = await db.room.findMany({
        where,
        select: {
          roomCode: true,
          areaM2: true,
          basePrice: true,
          status: true,
          availableFrom: true,
          amenities: true,
          imageUrls: true,
          description: true,
          property: {
            select: {
              name: true,
              address: true,
              description: true,
              electricityUnitPrice: true,
              waterUnitPrice: true,
              services: {
                where: { isActive: true },
                select: { name: true, unit: true, unitPrice: true },
                orderBy: { name: 'asc' },
              },
            },
          },
        },
        orderBy: [{ property: { name: 'asc' } }, { roomCode: 'asc' }],
        take: 100,
      });

      const keywordLower = args.keyword?.toLowerCase();
      const filtered = keywordLower
        ? rooms.filter((room) => {
            const haystack = [
              ...room.amenities,
              room.description ?? '',
              room.property.description ?? '',
              ...room.property.services.map((s) => s.name),
            ]
              .join(' ')
              .toLowerCase();
            return haystack.includes(keywordLower);
          })
        : rooms;

      return {
        type: 'result',
        data: capRows(
          filtered.map((room) => ({
            roomCode: room.roomCode,
            propertyName: room.property.name,
            address: room.property.address,
            areaM2: room.areaM2 === null ? null : room.areaM2.toString(),
            basePrice: room.basePrice.toString(),
            status: room.status,
            availableFrom: room.availableFrom ? room.availableFrom.toISOString().slice(0, 10) : null,
            amenities: room.amenities,
            imageCount: room.imageUrls.length,
            description: truncate(room.description),
            propertyDescription: truncate(room.property.description),
            electricityUnitPrice: room.property.electricityUnitPrice.toString(),
            waterUnitPrice: room.property.waterUnitPrice.toString(),
            services: room.property.services.map((s) => ({
              name: s.name,
              unit: s.unit,
              unitPrice: s.unitPrice.toString(),
            })),
          }))
        ),
      };
    },
  },
  {
    name: 'getUnpaidInvoices',
    description:
      'Liệt kê hóa đơn chưa thanh toán (gồm cả quá hạn) của toàn bộ nhà trọ. Có thể lọc theo kỳ YYYY-MM.',
    kind: 'read',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        billingMonth: { type: 'string', description: 'Kỳ dạng YYYY-MM (tùy chọn)' },
      },
      additionalProperties: false,
    },
    schema: getUnpaidInvoicesSchema,
    run: async (args, context) => {
      const invoices = await getUnpaidInvoices(context, { billingMonth: args.billingMonth });
      return {
        type: 'result',
        data: capRows(
          invoices.map((invoice) => ({
            billingMonth: invoice.billingMonth,
            status: invoice.status,
            totalAmount: invoice.totalAmount,
            dueDate: invoice.dueDate,
            issueDate: invoice.issueDate,
            room: { roomCode: invoice.room.roomCode, propertyName: invoice.room.propertyName },
            renter: { fullName: invoice.renter.fullName },
          }))
        ),
      };
    },
  },
  {
    name: 'getMonthlyRevenue',
    description: 'Thống kê doanh thu và số hóa đơn theo kỳ (mặc định kỳ hiện tại).',
    kind: 'read',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        month: { type: 'string', description: 'Tháng dạng YYYY-MM (tùy chọn, mặc định tháng hiện tại)' },
      },
      additionalProperties: false,
    },
    schema: getMonthlyRevenueSchema,
    run: async (args, context) => {
      const summary = await getInvoiceSummary(context, { month: args.month ?? currentYearMonth() });
      return { type: 'result', data: summary };
    },
  },
  {
    name: 'getMeterReadings',
    description:
      'Liệt kê chỉ số điện nước đã ghi. Lọc theo tên nhà trọ, mã phòng và/hoặc kỳ YYYY-MM.',
    kind: 'read',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        propertyName: { type: 'string', description: 'Tên nhà trọ (tùy chọn)' },
        roomCode: { type: 'string', description: 'Mã phòng (tùy chọn)' },
        billingMonth: { type: 'string', description: 'Kỳ dạng YYYY-MM (tùy chọn)' },
      },
      additionalProperties: false,
    },
    schema: getMeterReadingsSchema,
    run: async (args, context) => {
      const db = getTenantDb(context);
      let propertyId: string | undefined;
      let roomId: string | undefined;

      if (args.propertyName) {
        const resolved = await resolvePropertyId(db, args.propertyName);
        if (!resolved.ok) return { type: 'clarification', message: resolved.message };
        propertyId = resolved.value;
      }
      if (args.roomCode) {
        const resolved = await resolveRoom(db, args.roomCode, args.propertyName);
        if (!resolved.ok) return { type: 'clarification', message: resolved.message };
        roomId = resolved.value.id;
      }

      const readings = await listMeterReadings(context, {
        page: 1,
        pageSize: 100,
        roomId,
        propertyId,
        billingMonth: args.billingMonth,
      });
      return {
        type: 'result',
        data: capRows(
          readings.data.map((reading) => ({
            billingMonth: reading.billingMonth.slice(0, 7),
            room: {
              roomCode: reading.room.roomCode,
              propertyName: reading.room.propertyName,
            },
            electricityIndex: reading.electricityIndex,
            waterIndex: reading.waterIndex,
            electricityUsage: reading.electricityUsage,
            waterUsage: reading.waterUsage,
          }))
        ),
      };
    },
  },
  {
    name: 'getExpiringContracts',
    description:
      'Liệt kê các hợp đồng ACTIVE sắp hết hạn trong N ngày tới (mặc định 30 ngày, tối đa 180). Có thể lọc theo tên nhà trọ. Trả về mã phòng, tên nhà trọ, người thuê, ngày hết hạn và số ngày còn lại.',
    kind: 'read',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        days: { type: 'number', description: 'Số ngày tới hạn, 1-180 (tùy chọn, mặc định 30)' },
        propertyName: { type: 'string', description: 'Tên nhà trọ (tùy chọn)' },
      },
      additionalProperties: false,
    },
    schema: getExpiringContractsSchema,
    run: async (args, context) => {
      const db = getTenantDb(context);
      let propertyId: string | undefined;
      if (args.propertyName) {
        const resolved = await resolvePropertyId(db, args.propertyName);
        if (!resolved.ok) return { type: 'clarification', message: resolved.message };
        propertyId = resolved.value;
      }

      const today = getTodayDateOnly();
      const horizon = new Date(today.getTime() + args.days * MS_PER_DAY);

      const contracts = await db.contract.findMany({
        where: {
          status: 'ACTIVE',
          endDate: { gte: today, lte: horizon },
          ...(propertyId ? { room: { propertyId } } : {}),
        },
        select: {
          endDate: true,
          room: { select: { roomCode: true, property: { select: { name: true } } } },
          renter: { select: { fullName: true } },
        },
        orderBy: { endDate: 'asc' },
        take: 100,
      });

      return {
        type: 'result',
        data: capRows(
          contracts.map((contract) => ({
            roomCode: contract.room.roomCode,
            propertyName: contract.room.property.name,
            renterName: contract.renter.fullName,
            endDate: toDateOnlyString(contract.endDate),
            daysRemaining: Math.round((contract.endDate.getTime() - today.getTime()) / MS_PER_DAY),
          }))
        ),
      };
    },
  },
  {
    name: 'getOpenSupportRequests',
    description:
      'Liệt kê phản ánh/sự cố của người thuê chưa hoàn thành (mặc định cả OPEN lẫn IN_PROGRESS). Có thể lọc theo trạng thái hoặc loại phản ánh.',
    kind: 'read',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['OPEN', 'IN_PROGRESS'], description: 'Trạng thái (tùy chọn)' },
        type: { type: 'string', enum: ['COMPLAINT', 'REPAIR', 'OTHER'], description: 'Loại phản ánh (tùy chọn)' },
      },
      additionalProperties: false,
    },
    schema: getOpenSupportRequestsSchema,
    run: async (args, context) => {
      const db = getTenantDb(context);
      const rows = await db.supportRequest.findMany({
        where: {
          status: args.status ?? { in: ['OPEN', 'IN_PROGRESS'] },
          ...(args.type ? { type: args.type } : {}),
        },
        select: {
          title: true,
          type: true,
          status: true,
          createdAt: true,
          renter: { select: { fullName: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });

      return {
        type: 'result',
        data: capRows(
          rows.map((row) => ({
            title: truncate(row.title),
            type: row.type,
            status: row.status,
            renterName: row.renter.fullName,
            createdAt: row.createdAt.toISOString(),
          }))
        ),
      };
    },
  },
  {
    name: 'getTenantRenters',
    description:
      'Tra cứu khách thuê: khách tên X đang ở phòng nào, hoặc ai đang thuê phòng có mã Y. Lọc theo mã phòng và/hoặc họ tên (không phân biệt hoa/thường và dấu). Chỉ trả họ tên, mã phòng, tên nhà trọ và trạng thái hợp đồng — không trả CCCD, email, SĐT.',
    kind: 'read',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        roomCode: { type: 'string', description: 'Mã phòng (tùy chọn)' },
        renterName: { type: 'string', description: 'Họ tên người thuê, khớp một phần (tùy chọn)' },
      },
      additionalProperties: false,
    },
    schema: getTenantRentersSchema,
    run: async (args, context) => {
      const db = getTenantDb(context);
      let roomId: string | undefined;
      if (args.roomCode) {
        const resolved = await resolveRoom(db, args.roomCode);
        if (!resolved.ok) return { type: 'clarification', message: resolved.message };
        roomId = resolved.value.id;
      }

      const contracts = await db.contract.findMany({
        where: { ...(roomId ? { roomId } : {}) },
        select: {
          status: true,
          room: { select: { roomCode: true, property: { select: { name: true } } } },
          renter: { select: { fullName: true } },
        },
        orderBy: [{ status: 'asc' }, { endDate: 'desc' }],
        take: 100,
      });

      const target = args.renterName ? normalizeText(args.renterName) : '';
      const filtered = target
        ? contracts.filter((contract) => normalizeText(contract.renter.fullName).includes(target))
        : contracts;

      return {
        type: 'result',
        data: capRows(
          filtered.map((contract) => ({
            fullName: contract.renter.fullName,
            roomCode: contract.room.roomCode,
            propertyName: contract.room.property.name,
            contractStatus: contract.status,
          }))
        ),
      };
    },
  },
  {
    name: 'createInvoice',
    description:
      'ĐỀ XUẤT lập hóa đơn cho một phòng. Hệ thống chỉ tạo đề xuất, người dùng phải xác nhận trên giao diện. Cần mã phòng, kỳ (YYYY-MM), danh sách dịch vụ (tên + số lượng) nếu có.',
    kind: 'write',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        roomCode: { type: 'string', description: 'Mã phòng' },
        propertyName: { type: 'string', description: 'Tên nhà trọ (nếu mã phòng trùng)' },
        billingMonth: { type: 'string', description: 'Kỳ dạng YYYY-MM' },
        serviceNames: {
          type: 'array',
          description: 'Dịch vụ chọn từ danh mục của nhà trọ (tùy chọn)',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              quantity: { type: 'number' },
            },
            required: ['name', 'quantity'],
            additionalProperties: false,
          },
        },
        dueDate: { type: 'string', description: 'Ngày đáo hạn dạng YYYY-MM-DD (tùy chọn)' },
      },
      required: ['roomCode', 'billingMonth'],
      additionalProperties: false,
    },
    schema: createInvoiceToolSchema,
    run: async (args, context) => {
      const db = getTenantDb(context);
      const resolvedRoom = await resolveRoom(db, args.roomCode, args.propertyName);
      if (!resolvedRoom.ok) return { type: 'clarification', message: resolvedRoom.message };

      const resolvedContract = await resolveActiveContract(db, resolvedRoom.value.id);
      if (!resolvedContract.ok) return { type: 'clarification', message: resolvedContract.message };

      const services: Array<{ serviceId: string; quantity: number }> = [];
      const serviceNameInputs = (args.serviceNames ?? []) as Array<{ name: string; quantity: number }>;
      if (serviceNameInputs.length > 0) {
        for (const item of serviceNameInputs) {
          const resolved = await resolveService(db, resolvedRoom.value.propertyId, item.name);
          if (!resolved.ok) return { type: 'clarification', message: resolved.message };
          services.push({ serviceId: resolved.value, quantity: item.quantity });
        }
      } else {
        // CƠ CHẾ THÔNG MINH:
        // 1. Kế thừa dịch vụ từ hóa đơn kỳ gần nhất của chính hợp đồng này (đúng thói quen tiêu dùng thực tế của phòng)
        const activeServices = await db.service.findMany({
          where: { propertyId: resolvedRoom.value.propertyId, isActive: true },
          select: { id: true },
          orderBy: { name: 'asc' },
        });
        const activeIds = new Set(activeServices.map((s) => s.id));

        const lastInvoice = await db.invoice.findFirst({
          where: { contractId: resolvedContract.value },
          orderBy: [{ billingMonth: 'desc' }, { createdAt: 'desc' }],
          include: { lineItems: { select: { serviceId: true, quantity: true } } },
        });

        if (lastInvoice && lastInvoice.lineItems.length > 0) {
          for (const item of lastInvoice.lineItems) {
            // Chỉ kế thừa các dịch vụ vẫn đang hoạt động của nhà trọ
            if (activeIds.has(item.serviceId)) {
              services.push({ serviceId: item.serviceId, quantity: Number(item.quantity) });
            }
          }
        }

        // 2. Nếu phòng mới (chưa có hóa đơn trước đó hoặc hóa đơn trước không có dịch vụ nào):
        // Mặc định áp dụng tất cả dịch vụ đang hoạt động với số lượng 1
        if (services.length === 0) {
          for (const s of activeServices) {
            services.push({ serviceId: s.id, quantity: 1 });
          }
        }
      }

      const input: CreateInvoiceInput = {
        contractId: resolvedContract.value,
        billingMonth: args.billingMonth,
        services,
        ...(args.dueDate ? { dueDate: args.dueDate } : {}),
      };
      const preview = await previewInvoice(context, input);
      return { type: 'proposal', actionType: 'createInvoice', params: input, preview };
    },
  },
  {
    name: 'createContract',
    description:
      'ĐỀ XUẤT tạo hợp đồng thuê cho một phòng. Hệ thống chỉ tạo đề xuất, người dùng phải xác nhận. Cần mã phòng, người thuê (SĐT hoặc họ tên), ngày bắt đầu/kết thúc, tiền thuê.',
    kind: 'write',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        roomCode: { type: 'string', description: 'Mã phòng' },
        propertyName: { type: 'string', description: 'Tên nhà trọ (nếu mã phòng trùng)' },
        renterPhone: { type: 'string', description: 'Số điện thoại người thuê' },
        renterName: { type: 'string', description: 'Họ tên người thuê (phụ trợ khi không có SĐT)' },
        startDate: { type: 'string', description: 'Ngày bắt đầu YYYY-MM-DD' },
        endDate: { type: 'string', description: 'Ngày kết thúc YYYY-MM-DD' },
        monthlyRent: { type: 'number', description: 'Tiền thuê mỗi tháng (VND)' },
        deposit: { type: 'number', description: 'Tiền cọc (VND, tùy chọn)' },
        terms: { type: 'string', description: 'Điều khoản (tùy chọn)' },
      },
      required: ['roomCode', 'startDate', 'endDate', 'monthlyRent'],
      additionalProperties: false,
    },
    schema: createContractToolSchema,
    run: async (args, context) => {
      const db = getTenantDb(context);
      const resolvedRoom = await resolveRoom(db, args.roomCode, args.propertyName);
      if (!resolvedRoom.ok) return { type: 'clarification', message: resolvedRoom.message };

      // Ưu tiên SĐT; chỉ khi không có SĐT mới phân giải theo họ tên.
      const resolvedRenter = await resolveRenter(db, {
        ...(args.renterPhone ? { renterPhone: args.renterPhone } : {}),
        ...(!args.renterPhone && args.renterName ? { renterName: args.renterName } : {}),
      });
      if (!resolvedRenter.ok) return { type: 'clarification', message: resolvedRenter.message };

      const input: CreateContractInput = {
        roomId: resolvedRoom.value.id,
        renterId: resolvedRenter.value,
        startDate: args.startDate,
        endDate: args.endDate,
        monthlyRent: args.monthlyRent,
        deposit: args.deposit ?? 0,
        ...(args.terms ? { terms: args.terms } : {}),
      };
      const preview = await previewContract(context, input);
      return { type: 'proposal', actionType: 'createContract', params: input, preview };
    },
  },
  {
    name: 'setRoomStatus',
    description:
      'ĐỀ XUẤT đổi trạng thái phòng sang AVAILABLE (trống) hoặc MAINTENANCE (bảo trì). Hệ thống chỉ tạo đề xuất, người dùng phải xác nhận.',
    kind: 'write',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        roomCode: { type: 'string', description: 'Mã phòng' },
        propertyName: { type: 'string', description: 'Tên nhà trọ (nếu mã phòng trùng)' },
        status: { type: 'string', enum: ['AVAILABLE', 'MAINTENANCE'], description: 'Trạng thái mới' },
      },
      required: ['roomCode', 'status'],
      additionalProperties: false,
    },
    schema: setRoomStatusToolSchema,
    run: async (args, context) => {
      const db = getTenantDb(context);
      const resolvedRoom = await resolveRoom(db, args.roomCode, args.propertyName);
      if (!resolvedRoom.ok) return { type: 'clarification', message: resolvedRoom.message };

      const params = { roomId: resolvedRoom.value.id, status: args.status as string };
      const preview = await previewRoomStatus(context, resolvedRoom.value.id, {
        status: args.status,
      } as UpdateRoomStatusInput);
      return { type: 'proposal', actionType: 'setRoomStatus', params, preview };
    },
  },
];

const toolByName = new Map(toolDefinitions.map((tool) => [tool.name, tool]));

/**
 * Khai báo hàm gửi cho Gemini — CHỈ từ danh sách trắng này, không bao giờ sinh động.
 */
export const TOOL_DECLARATIONS: FunctionDeclaration[] = toolDefinitions.map((tool) => ({
  name: tool.name,
  description: tool.description,
  parametersJsonSchema: tool.parametersJsonSchema,
}));

export function isWriteTool(name: string): boolean {
  return toolByName.get(name)?.kind === 'write';
}

/**
 * Thực thi một lời gọi hàm của model. Mọi tham số do model sinh đều đi qua Zod strict;
 * tên hàm ngoài danh sách trắng bị từ chối. Delegate sang service nghiệp vụ .
 * Không nhận tenantId từ tham số — context (từ JWT) được truyền vào service.
 */
export async function executeTool(
  name: string,
  rawArgs: unknown,
  context: TenantContext,
  options: { allowWrite: boolean }
): Promise<ToolOutcome> {
  const tool = toolByName.get(name);
  if (!tool) {
    return { type: 'error', message: `Hàm "${name}" không nằm trong danh sách cho phép.` };
  }
  if (tool.kind === 'write' && !options.allowWrite) {
    return {
      type: 'error',
      message:
        'Mỗi lượt trò chuyện chỉ được tạo tối đa một đề xuất. Hãy để người dùng xác nhận đề xuất hiện có.',
    };
  }

  const parsed = tool.schema.safeParse(rawArgs);
  if (!parsed.success) {
    return { type: 'error', message: `Tham số không hợp lệ cho "${name}": ${formatIssues(parsed.error)}` };
  }

  try {
    return await tool.run(parsed.data, context);
  } catch (err) {
    if (err instanceof ApiError) {
      return { type: 'error', message: err.message };
    }
    throw err;
  }
}
