import { z } from 'zod';

export const threadIdParamSchema = z.object({
  id: z.string().uuid('ID cuộc trò chuyện không hợp lệ'),
});

export const openThreadSchema = z.object({
  renterId: z.string().uuid('ID người thuê không hợp lệ'),
});

export const sendMessageSchema = z.object({
  content: z
    .string()
    .trim()
    .min(1, 'Nội dung tin nhắn không được để trống')
    .max(2000, 'Tin nhắn tối đa 2000 ký tự'),
});

export const messageListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export type OpenThreadInput = z.infer<typeof openThreadSchema>;
export type SendMessageInput = z.infer<typeof sendMessageSchema>;
export type MessageListQuery = z.infer<typeof messageListQuerySchema>;
