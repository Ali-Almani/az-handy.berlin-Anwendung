import fs from 'fs';
import path from 'path';
import multer from 'multer';
import { getDataDir } from '../utils/filePersistence.js';

export const VORVERTRAG_PHOTO_MAX_BYTES = 8 * 1024 * 1024;
export const VORVERTRAG_PHOTO_DIR = () => path.join(getDataDir(), 'uploads', 'vorvertrag');

function photoExt(file) {
  const mime = String(file?.mimetype || '').toLowerCase();
  const name = String(file?.originalname || '').toLowerCase();
  if (mime === 'image/png' || name.endsWith('.png')) return '.png';
  if (mime === 'image/webp' || name.endsWith('.webp')) return '.webp';
  return '.jpg';
}

export const vorvertragPhotoUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      const dir = VORVERTRAG_PHOTO_DIR();
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (req, file, cb) => {
      cb(null, `${Date.now()}-${Math.random().toString(36).slice(2, 10)}${photoExt(file)}`);
    }
  }),
  limits: { fileSize: VORVERTRAG_PHOTO_MAX_BYTES, files: 1 },
  fileFilter: (req, file, cb) => {
    const mime = String(file?.mimetype || '').toLowerCase();
    const name = String(file?.originalname || '').toLowerCase();
    const mimeOk = mime === 'image/jpeg' || mime === 'image/jpg' || mime === 'image/png' || mime === 'image/webp';
    const extOk = /\.(jpe?g|png|webp)$/.test(name) && (mimeOk || !mime || mime === 'application/octet-stream');
    if (mimeOk || extOk) cb(null, true);
    else cb(new Error('Nur Bilder sind erlaubt.'));
  }
});
