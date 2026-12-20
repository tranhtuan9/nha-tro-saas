import { z } from 'zod';

export const threadIdParamSchema = z.object({
  id: z.string().uuid('ID cuộc trò chuyện không hợp lệ'),
});

export const openThreadSchema = z.object({
  renterId: z.string().uuid('ID người thuê không hợp lệ'),
});

export const sendMessageSchema = z
  .object({
    content: z.string().trim().max(2000, 'Tin nhắn tối đa 2000 ký tự').optional().default(''),
    attachments: z
      .array(z.string().min(1))
      .max(3, 'Chỉ được đính kèm tối đa 3 ảnh')
      .optional()
      .default([]),
    card: z
      .object({
        type: z.enum(['INVOICE', 'CONTRACT']),
        id: z.string().uuid('ID thẻ đính kèm không hợp lệ'),
      })
      .optional(),
  })
  .refine(
    (data) => data.content.length > 0 || data.attachments.length > 0 || Boolean(data.card),
    {
      message: 'Tin nhắn phải có nội dung, ảnh hoặc thẻ hóa đơn/hợp đồng',
      path: ['content'],
    }
  );

export const messageListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export type OpenThreadInput = z.infer<typeof openThreadSchema>;
export type SendMessageInput = z.infer<typeof sendMessageSchema>;
export type MessageListQuery = z.infer<typeof messageListQuerySchema>;
