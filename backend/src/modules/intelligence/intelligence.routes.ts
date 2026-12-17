import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireMeetingRole } from '../../middleware/rbac.middleware.js';
import {
  getMeetingSummary,
  listGroupTasks,
  processMeetingWithAi,
  searchMeetings,
  updateTask,
} from './intelligence.controller.js';

const router = Router();

router.use(requireAuth);
router.get('/meetings/search', searchMeetings);
router.post('/meetings/:id/process-ai', requireMeetingRole(['OWNER', 'MANAGER']), processMeetingWithAi);
router.get('/meetings/:id/summary', requireMeetingRole(['OWNER', 'MANAGER', 'MEMBER']), getMeetingSummary);
router.get('/tasks', listGroupTasks);
router.patch('/tasks/:taskId', updateTask);
router.get('/groups/:groupId/tasks', listGroupTasks);

export default router;