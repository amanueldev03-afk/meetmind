import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireSystemAdmin } from '../../middleware/rbac.middleware.js';
import {
  getAdminOverview,
  listAdminGroups,
  listAdminUsers,
  updateAdminGroup,
  updateUserBan,
} from './admin.controller.js';

const router = Router();

router.use(requireAuth, requireSystemAdmin);
router.get('/overview', getAdminOverview);
router.get('/groups', listAdminGroups);
router.patch('/groups/:groupId', updateAdminGroup);
router.get('/users', listAdminUsers);
router.patch('/users/:userId/ban', updateUserBan);

export default router;

