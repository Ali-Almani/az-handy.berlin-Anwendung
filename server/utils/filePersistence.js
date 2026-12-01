import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Absoluter Pfad – funktioniert auch bei PM2/verschiedenen Arbeitsverzeichnissen
const DATA_DIR = path.resolve(__dirname, '..', 'data');

export const ensureDataDir = () => {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      console.log(`📁 Datenverzeichnis erstellt: ${DATA_DIR}`);
    }
  } catch (err) {
    console.error(`❌ Datenverzeichnis konnte nicht erstellt werden (${DATA_DIR}):`, err.message);
  }
};

export const getDataDir = () => DATA_DIR;

export const loadJson = (filename) => {
  ensureDataDir();
  const filepath = path.join(DATA_DIR, filename);
  try {
    if (fs.existsSync(filepath)) {
      const content = fs.readFileSync(filepath, 'utf-8');
      if (!String(content || '').trim()) {
        console.warn(`Could not load ${filename}: empty file`);
        return null;
      }
      return JSON.parse(content);
    }
  } catch (err) {
    console.warn(`Could not load ${filename}:`, err.message);
  }
  return null;
};

/** True wenn Datei existiert und Bytes hat, aber JSON nicht lesbar ist. */
export const isCorruptJsonFile = (filename) => {
  ensureDataDir();
  const filepath = path.join(DATA_DIR, filename);
  try {
    if (!fs.existsSync(filepath)) return false;
    const stat = fs.statSync(filepath);
    if (!stat.size) return true;
    const content = fs.readFileSync(filepath, 'utf-8');
    if (!String(content || '').trim()) return true;
    JSON.parse(content);
    return false;
  } catch {
    return true;
  }
};

export const saveJson = (filename, data) => {
  ensureDataDir();
  const filepath = path.join(DATA_DIR, filename);
  const tmpPath = `${filepath}.${process.pid}.${Date.now()}.tmp`;
  try {
    const payload = JSON.stringify(data, null, 2);
    const fd = fs.openSync(tmpPath, 'w');
    try {
      fs.writeFileSync(fd, payload, 'utf-8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpPath, filepath);
    try {
      const dirFd = fs.openSync(DATA_DIR, 'r');
      try {
        fs.fsyncSync(dirFd);
      } finally {
        fs.closeSync(dirFd);
      }
    } catch {
      /* Directory-fsync nicht auf allen FS nötig */
    }
  } catch (err) {
    console.error(`❌ Could not save ${filename} (${filepath}):`, err.message);
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      /* ignore */
    }
    throw err;
  }
};
