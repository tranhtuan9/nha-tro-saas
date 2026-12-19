import { Router } from 'express';
import { UserRole } from '@prisma/client';
import { authenticateJwt, requireRole } from '../../middleware/auth';
import * as chatController from './controller';

const router = Router();
const chatParticipant = requireRole(UserRole.LANDLORD, UserRole.RENTER);

router.use(authenticateJwt);

router.get('/threads', chatParticipant, chatController.listThreads);
router.post('/threads', requireRole(UserRole.LANDLORD), chatController.openThread);
router.get('/threads/:id/messages', chatParticipant, chatController.listMessages);
router.post('/threads/:id/messages', chatParticipant, chatController.sendMessage);
router.patch('/threads/:id/read', chatParticipant, chatController.markRead);

export default router;
