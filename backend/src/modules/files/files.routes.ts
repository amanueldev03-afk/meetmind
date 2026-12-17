import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.middleware.js';
import {
  deleteSharedFile,
  listSharedFiles,
  saveSharedFile,
  signFileUpload,
} from './files.controller.js';

const router = Router();

router.use(requireAuth);
router.post('/sign-upload', signFileUpload);
router.post('/', saveSharedFile);
router.get('/', listSharedFiles);
router.delete('/:id', deleteSharedFile);

export default router;
