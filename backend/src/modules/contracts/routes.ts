import { Router } from 'express';
import * as contractController from './controller';
import { authenticateJwt, requireRole } from '../../middleware/auth';
import { requireActiveSubscription } from '../../middleware/tenantGuard';
import { UserRole } from '@prisma/client';

const router = Router();

router.use(authenticateJwt);

// GET: Landlord và Renter (UC28 - Renter chỉ thấy hợp đồng của mình nhờ RLS).
router.get('/', requireRole(UserRole.LANDLORD, UserRole.RENTER), contractController.list);
router.get('/:id', requireRole(UserRole.LANDLORD, UserRole.RENTER), contractController.getById);
router.get(
  '/:id/settlement-preview',
  requireRole(UserRole.LANDLORD),
  contractController.settlementPreview
);

// Ghi/sửa: chỉ Landlord.
// Chỉ route TẠO MỚI mới yêu cầu gói còn hiệu lực; GET/PATCH vẫn cho phép khi hết hạn.
router.post(
  '/',
  requireRole(UserRole.LANDLORD),
  requireActiveSubscription,
  contractController.create
);
router.patch('/:id', requireRole(UserRole.LANDLORD), contractController.update);
router.patch('/:id/terminate', requireRole(UserRole.LANDLORD), contractController.terminate);
router.patch('/:id/end', requireRole(UserRole.LANDLORD), contractController.end);

// Yêu cầu trả phòng & Checklist bàn giao
router.post('/:id/checkout-request', requireRole(UserRole.RENTER), contractController.createCheckoutRequest);
router.get(
  '/:id/checkout-requests',
  requireRole(UserRole.LANDLORD, UserRole.RENTER),
  contractController.listCheckoutRequests
);
router.patch(
  '/checkout-requests/:requestId/respond',
  requireRole(UserRole.LANDLORD),
  contractController.respondCheckoutRequest
);
router.get(
  '/:id/handover',
  requireRole(UserRole.LANDLORD, UserRole.RENTER),
  contractController.listHandover
);
router.post('/:id/handover', requireRole(UserRole.LANDLORD), contractController.saveHandover);

// Người ở cùng / tạm trú thuộc hợp đồng
router.get(
  '/:id/occupants',
  requireRole(UserRole.LANDLORD, UserRole.RENTER),
  contractController.listOccupants
);
router.post('/:id/occupants', requireRole(UserRole.LANDLORD), contractController.addOccupant);
router.patch(
  '/occupants/:occupantId',
  requireRole(UserRole.LANDLORD),
  contractController.updateOccupant
);
router.delete(
  '/occupants/:occupantId',
  requireRole(UserRole.LANDLORD),
  contractController.removeOccupant
);

export default router;
