import { Request, Response } from 'express';
import { asyncHandler } from '../../lib/asyncHandler';
import { ApiError } from '../../lib/ApiError';
import { TenantContext } from '../../lib/db';
import {
  messageListQuerySchema,
  openThreadSchema,
  sendMessageSchema,
  threadIdParamSchema,
} from './schema';
import * as chatService from './service';

function getContext(req: Request): TenantContext {
  const user = req.user;
  if (!user || !user.tenantId) {
    throw ApiError.forbidden('NO_TENANT', 'Tài khoản không thuộc Tenant hợp lệ');
  }
  return { tenantId: user.tenantId, userId: user.userId, role: user.role };
}

export const listThreads = asyncHandler(async (req: Request, res: Response) => {
  const context = getContext(req);
  const data = await chatService.listThreads(context);
  res.status(200).json({ data });
});

export const openThread = asyncHandler(async (req: Request, res: Response) => {
  const context = getContext(req);
  const input = openThreadSchema.parse(req.body);
  const data = await chatService.openThreadForLandlord(context, input);
  res.status(200).json({ data });
});

export const listMessages = asyncHandler(async (req: Request, res: Response) => {
  const context = getContext(req);
  const { id } = threadIdParamSchema.parse(req.params);
  const query = messageListQuerySchema.parse(req.query);
  const data = await chatService.listMessages(context, id, query);
  res.status(200).json({ data });
});

export const sendMessage = asyncHandler(async (req: Request, res: Response) => {
  const context = getContext(req);
  const { id } = threadIdParamSchema.parse(req.params);
  const input = sendMessageSchema.parse(req.body);
  const data = await chatService.sendMessage(context, id, input);
  res.status(201).json({ data });
});

export const markRead = asyncHandler(async (req: Request, res: Response) => {
  const context = getContext(req);
  const { id } = threadIdParamSchema.parse(req.params);
  const data = await chatService.markThreadRead(context, id);
  res.status(200).json({ data });
});
