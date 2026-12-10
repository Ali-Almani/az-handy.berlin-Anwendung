import express from 'express';
import { authenticateToken } from '../middleware/auth.js';
import {
  listVorvertraege,
  getVorvertrag,
  createVorvertrag,
  updateVorvertrag,
  updateVorvertragTicketStatus,
  addVorvertragPhoto,
  deleteVorvertragPhoto,
  deleteVorvertrag,
  serveVorvertragPhoto,
  getInboxAnweisung,
  saveInboxAnweisung,
  markInboxAnweisungRead,
  translateInboxMessage
} from '../controllers/vorvertrag.controller.js';
import { vorvertragPhotoUpload } from '../middleware/vorvertragPhotoUpload.js';

const router = express.Router();

router.get('/files/:name', serveVorvertragPhoto);
router.use(authenticateToken);

router.get('/', listVorvertraege);
router.get('/anweisung', getInboxAnweisung);
router.put('/anweisung', saveInboxAnweisung);
router.post('/anweisung/read', markInboxAnweisungRead);
router.post('/translate', translateInboxMessage);
router.get('/:id', getVorvertrag);
router.post('/', createVorvertrag);
router.patch('/:id/status', updateVorvertragTicketStatus);
router.post('/:id/photos', (req, res, next) => {
  vorvertragPhotoUpload.single('photo')(req, res, (err) => {
    if (err) {
      return res.status(400).json({ success: false, message: err.message || 'Upload fehlgeschlagen.' });
    }
    return next();
  });
}, addVorvertragPhoto);
router.delete('/:id/photos/:photoId', deleteVorvertragPhoto);
router.patch('/:id', updateVorvertrag);
router.delete('/:id', deleteVorvertrag);

export default router;
