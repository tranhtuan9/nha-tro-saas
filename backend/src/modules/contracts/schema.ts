import { z } from 'zod';

// Ngày kiểu ISO dạng YYYY-MM-DD (chỉ nhận ngày, không nhận giờ).
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày phải có định dạng YYYY-MM-DD')
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return (
      !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
    );
  }, 'Ngày không hợp lệ');

export const contractIdParamSchema = z.object({
  id: z.string().uuid('ID hợp đồng không hợp lệ'),
});

export const contractListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  roomId: z.string().uuid('ID phòng không hợp lệ').optional(),
  renterId: z.string().uuid('ID người thuê không hợp lệ').optional(),
  propertyId: z.string().uuid('ID nhà trọ không hợp lệ').optional(),
  status: z.enum(['ACTIVE', 'ENDED', 'TERMINATED']).optional(),
});

export const createContractSchema = z.object({
  roomId: z.string().uuid('ID phòng không hợp lệ'),
  renterId: z.string().uuid('ID người thuê không hợp lệ'),
  startDate: isoDate,
  endDate: isoDate,
  monthlyRent: z.number().min(0, 'Tiền thuê không được âm'),
  deposit: z.number().min(0, 'Tiền cọc không được âm').default(0),
  terms: z.string().trim().max(5000).optional(),
});

export const updateContractSchema = z
  .object({
    endDate: isoDate.optional(),
    monthlyRent: z.number().min(0, 'Tiền thuê không được âm').optional(),
    deposit: z.number().min(0, 'Tiền cọc không được âm').optional(),
    terms: z.string().trim().max(5000).optional(),
  })
  .refine(
    (data) =>
      data.endDate !== undefined ||
      data.monthlyRent !== undefined ||
      data.deposit !== undefined ||
      data.terms !== undefined,
    { message: 'Cần cung cấp ít nhất một trường để cập nhật' }
  );

// PATCH /:id/terminate — reason lưu vào cột terminated_reason của hợp đồng.
export const terminateContractSchema = z.object({
  reason: z.string().trim().max(500, 'Lý do tối đa 500 ký tự').optional().or(z.literal('')),
});

export const createCheckoutRequestSchema = z.object({
  requestedDate: isoDate,
  reason: z.string().trim().min(1, 'Vui lòng nhập lý do trả phòng').max(2000),
});

export const checkoutRequestIdParamSchema = z.object({
  requestId: z.string().uuid('ID yêu cầu trả phòng không hợp lệ'),
});

export const respondCheckoutRequestSchema = z.object({
  status: z.enum(['APPROVED', 'REJECTED']),
  landlordNote: z.string().trim().max(2000).optional(),
});

export const saveHandoverChecklistSchema = z.object({
  phase: z.enum(['CHECK_IN', 'CHECK_OUT']),
  items: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(150),
        condition: z.string().trim().min(1).max(150),
        note: z.string().trim().max(300).optional(),
      })
    )
    .max(30)
    .default([]),
  attachments: z.array(z.string().min(1)).max(5, 'Chỉ được đính kèm tối đa 5 ảnh').optional().default([]),
  note: z.string().trim().max(2000).optional(),
});

export const occupantIdParamSchema = z.object({
  occupantId: z.string().uuid('ID người ở cùng không hợp lệ'),
});

export const createOccupantSchema = z.object({
  fullName: z.string().trim().min(2, 'Họ tên phải từ 2 ký tự trở lên').max(150),
  phone: z.string().trim().max(20).optional().or(z.literal('')),
  nationalId: z.string().trim().max(20).optional().or(z.literal('')),
  relationship: z.string().trim().max(60).optional().or(z.literal('')),
});

export const updateOccupantSchema = z.object({
  tempResidenceStatus: z.enum(['NOT_REGISTERED', 'REGISTERED']),
});

export type ContractIdParam = z.infer<typeof contractIdParamSchema>;
export type ContractListQuery = z.infer<typeof contractListQuerySchema>;
export type CreateContractInput = z.infer<typeof createContractSchema>;
export type UpdateContractInput = z.infer<typeof updateContractSchema>;
export type TerminateContractInput = z.infer<typeof terminateContractSchema>;
export type CreateCheckoutRequestInput = z.infer<typeof createCheckoutRequestSchema>;
export type RespondCheckoutRequestInput = z.infer<typeof respondCheckoutRequestSchema>;
export type SaveHandoverChecklistInput = z.infer<typeof saveHandoverChecklistSchema>;
export type CreateOccupantInput = z.infer<typeof createOccupantSchema>;
export type UpdateOccupantInput = z.infer<typeof updateOccupantSchema>;
