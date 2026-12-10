import fs from 'fs';
import path from 'path';
import User from '../models/User.js';
import { getDataDir } from '../utils/filePersistence.js';
import { readJsonStore, updateJsonStore } from '../utils/jsonClusterStore.js';
import { normalizeUserId } from '../utils/normalizeUserId.js';
import { FILIALE_OPTIONS, isValidFiliale, normalizeFiliale } from '../constants/einsatzorte.js';
import {
  normalizeVorvertragTicketStatus,
  VORVERTRAG_TICKET_STATUS_DEFAULT
} from '../constants/vorvertragTicketStatus.js';
import { normalizeTicketPriority, TICKET_PRIORITY_DEFAULT } from '../constants/ticketPriority.js';
import { normalizeTicketLanguage, TICKET_LANGUAGE_DEFAULT } from '../constants/ticketLanguage.js';
import { writeAuditLog } from '../utils/auditLog.js';
import {
  backfillTicketIds,
  needsTicketIdBackfill,
  nextTicketId,
  ticketIdPrefixForType
} from '../utils/vorvertragTicketId.js';
import { buildVorvertragEditLog } from '../utils/vorvertragEditLog.js';
import { userRoles, canSeeTicketingAnweisung, canWriteTicketingAnweisung } from '../utils/userRoles.js';

const VORVERTRAG_FILE = 'vorvertrag.json';
const VORVERTRAG_DEFAULT = () => ({ entries: [] });

const ROLE_LABELS = new Set([
  'admin',
  'Administrator',
  'Büro Mitarbeiter',
  'Marketing',
  'Social Media',
  'Mitarbeiter social media',
  'Teamleiter social media',
  'Callcenter',
  'Shops',
  'Buchhaltung',
  'Einkauf',
  'Partner',
  'Teamleiter shop',
  'Mitarbeiter shop',
  'Mitarbeiter'
]);

function isRoleLabel(value) {
  const v = String(value ?? '').trim();
  if (!v) return false;
  if (ROLE_LABELS.has(v)) return true;
  return /^mitarbeiter(\s|$)/i.test(v) && !v.includes('@');
}

function readUserName(user) {
  if (!user) return '';
  return String(user.name ?? user.get?.('name') ?? user.dataValues?.name ?? '').trim();
}

async function resolveUserDisplayName(userId, fallback = '') {
  const safeFallback = isRoleLabel(fallback) ? '' : String(fallback ?? '').trim();
  if (!userId) return safeFallback;

  try {
    const id = normalizeUserId(userId) ?? userId;
    const u = await User.findByPk(id);
    const name = readUserName(u);
    if (name && !isRoleLabel(name)) return name;
  } catch {
    // Fallback unten
  }

  return safeFallback;
}

async function enrichEditor(editor) {
  if (!editor || typeof editor !== 'object') return editor;
  const name = await resolveUserDisplayName(
    editor.userId,
    editor.name || editor.userName || ''
  );
  if (!name) return editor;
  return { ...editor, name, userName: name };
}

async function enrichEntryForClient(entry) {
  const { editHistory, ...rest } = entry;
  const createdBy = await enrichEditor(entry.createdBy);
  const lastEditedBy = await enrichEditor(entry.lastEditedBy);
  const mitarbeiterName =
    createdBy?.name ||
    createdBy?.userName ||
    (await resolveUserDisplayName(entry.createdBy?.userId, entry.createdBy?.userName || ''));
  const editLog = await Promise.all(
    buildVorvertragEditLog(editHistory).map(async (item) => {
      const editorName = await resolveUserDisplayName(item.editorUserId, item.editorUserName);
      return {
        id: item.id,
        timestamp: item.timestamp,
        action: item.action,
        actionLabel: item.actionLabel,
        editorName: editorName || item.editorUserName || item.editorEmail || 'Unbekannt',
        changes: item.changes
      };
    })
  );
  return {
    ...rest,
    fotos: sanitizeTicketFotos(entry?.fotos),
    createdBy,
    lastEditedBy,
    mitarbeiterName,
    editLog,
    historyCount: Array.isArray(editHistory) ? editHistory.length : 0
  };
}

const TICKET_FOTO_PREFIX = '/uploads/vorvertrag/';
const TICKET_FOTO_API_PREFIX = '/api/vorvertrag/files/';
const TICKET_FOTO_LIMIT = 40;

function ticketFotoFileName(src) {
  const value = String(src || '').trim();
  const fromUpload = value.startsWith(TICKET_FOTO_PREFIX) ? value.slice(TICKET_FOTO_PREFIX.length) : '';
  const fromApi = value.startsWith(TICKET_FOTO_API_PREFIX) ? value.slice(TICKET_FOTO_API_PREFIX.length) : '';
  const name = path.basename(fromUpload || fromApi);
  if (!name || !/^[A-Za-z0-9._-]+$/.test(name)) return '';
  return name;
}

function publicTicketFotoSrc(name) {
  return `${TICKET_FOTO_API_PREFIX}${name}`;
}

function sanitizeTicketFotos(list) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const name = ticketFotoFileName(raw?.src);
    if (!name) continue;
    out.push({
      id: String(raw?.id || '').trim() || newId('foto'),
      src: publicTicketFotoSrc(name),
      name: String(raw?.name || 'Foto').trim().slice(0, 80) || 'Foto',
      at: String(raw?.at || '').trim(),
      uploadedBy: String(raw?.uploadedBy || '').trim().slice(0, 80)
    });
  }
  return out.slice(-TICKET_FOTO_LIMIT);
}

export function serveVorvertragPhoto(req, res) {
  const name = ticketFotoFileName(`${TICKET_FOTO_API_PREFIX}${req.params.name || ''}`);
  if (!name) return res.sendStatus(404);
  const full = path.join(getDataDir(), 'uploads', 'vorvertrag', name);
  const ext = path.extname(full).toLowerCase();
  const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
  return res.sendFile(path.resolve(full), {
    headers: {
      'Content-Type': mime,
      'Cache-Control': 'private, max-age=86400',
      'Cross-Origin-Resource-Policy': 'cross-origin'
    }
  }, (err) => {
    if (!err || res.headersSent) return;
    res.sendStatus(err.status || err.statusCode || 404);
  });
}

function unlinkTicketFoto(src) {
  const name = path.basename(String(src || ''));
  if (!name || name !== path.basename(String(src || ''))) return;
  const filePath = path.join(getDataDir(), 'uploads', 'vorvertrag', name);
  fs.promises.unlink(filePath).catch(() => {});
}

function roleText(user) {
  return String(user?.role ?? user?.get?.('role') ?? user?.dataValues?.role ?? '')
    .replace(/\u00a0/g, ' ')
    .trim();
}

function isAdminRole(role) {
  const r = String(role || '').trim();
  return r === 'Administrator' || r === 'admin' || r.toLowerCase().includes('admin');
}

function isTeamleiterSocialMediaRole(role) {
  const k = String(role || '')
    .replace(/\u00a0/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/[-_/]+/g, ' ')
    .replace(/\s+/g, ' ');
  return k === 'teamleiter social media' || (k.includes('teamleiter') && k.includes('social media'));
}

function isSocialMediaRole(role) {
  const k = String(role || '')
    .replace(/\u00a0/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/[-_/]+/g, ' ')
    .replace(/\s+/g, ' ');
  return k === 'mitarbeiter social media' || k === 'social media';
}

async function canManageTicketing(userId) {
  if (!userId) return false;
  try {
    const u = await User.findByPk(userId);
    if (!u) return false;
    const roles = userRoles(u);
    return roles.some(isAdminRole) || roles.some(isTeamleiterSocialMediaRole);
  } catch {
    return false;
  }
}

async function requireTicketingManager(req, res) {
  const ok = await canManageTicketing(req.user?.userId ?? req.user?.id);
  if (!ok) {
    res.status(403).json({ success: false, message: 'Kein Zugriff auf das Ticketing-System.' });
    return false;
  }
  return true;
}

async function canAccessTicketing(userId) {
  if (!userId) return false;
  try {
    const u = await User.findByPk(userId);
    if (!u) return false;
    const roles = userRoles(u);
    return roles.some(isAdminRole) || roles.some(isTeamleiterSocialMediaRole) || roles.some(isSocialMediaRole);
  } catch {
    return false;
  }
}

async function requireTicketingAccess(req, res) {
  const ok = await canAccessTicketing(req.user?.userId ?? req.user?.id);
  if (!ok) {
    res.status(403).json({ success: false, message: 'Kein Zugriff auf das Ticketing-System.' });
    return false;
  }
  return true;
}

const ANWEISUNG_FILE = 'ticketing-anweisung.json';
const ANWEISUNG_DEFAULT = () => ({ text: '', publishedText: '', updatedAt: '', seenBy: {} });

function normalizeAnweisungState(state) {
  if (!state || typeof state !== 'object') return ANWEISUNG_DEFAULT();
  if (!state.seenBy || typeof state.seenBy !== 'object' || Array.isArray(state.seenBy)) {
    state.seenBy = {};
  }
  state.text = String(state.text ?? '');
  state.publishedText = String(state.publishedText ?? '');
  state.updatedAt = String(state.updatedAt ?? '');
  return state;
}

function anweisungUnreadForUser(state, userId, isWriter) {
  if (isWriter) return false;
  const text = String(state?.text ?? '').trim();
  const updatedAt = String(state?.updatedAt ?? '');
  if (!text || !updatedAt) return false;
  const seen = String(state?.seenBy?.[String(userId)] ?? '');
  return !seen || seen < updatedAt;
}

function newId(prefix = 'vv') {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function loadStore() {
  const raw = readJsonStore(VORVERTRAG_FILE, VORVERTRAG_DEFAULT());
  const entries = Array.isArray(raw?.entries) ? raw.entries : [];
  if (!needsTicketIdBackfill(entries)) {
    return { entries };
  }
  return updateJsonStore(VORVERTRAG_FILE, VORVERTRAG_DEFAULT(), (state) => {
    if (!Array.isArray(state.entries)) state.entries = [];
    backfillTicketIds(state.entries);
    return { value: { entries: state.entries } };
  });
}

async function mutateStore(updater) {
  return updateJsonStore(VORVERTRAG_FILE, VORVERTRAG_DEFAULT(), (state) => {
    if (!Array.isArray(state.entries)) state.entries = [];
    return updater(state);
  });
}

function normalizeJaNein(value) {
  const v = String(value || '').trim().toLowerCase();
  if (v === 'ja' || v === 'yes' || v === 'true' || v === '1') return 'ja';
  return 'nein';
}

function normalizeAusgabeDetails(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const verf = String(raw.verfuegbarkeit ?? '').trim();
    let verfuegbarkeit = '';
    if (verf === 'bestellen' || verf === 'in_shop') {
      verfuegbarkeit = verf;
    } else if (isValidFiliale(verf)) {
      verfuegbarkeit = normalizeFiliale(verf);
    }
    return {
      geraet: String(raw.geraet ?? '').trim(),
      farbe: String(raw.farbe ?? '').trim(),
      verfuegbarkeit
    };
  }
  const legacy = String(raw ?? '').trim();
  return { geraet: legacy, farbe: '', verfuegbarkeit: '' };
}

function normalizeMitOhne(value) {
  const v = String(value ?? '').trim().toLowerCase();
  if (v === 'mit' || v === 'ja' || v === 'yes' || v === 'true' || v === '1') return 'Mit';
  return 'Ohne';
}

function normalizeMnpDetails(raw = {}) {
  const source = raw?.mnpDetails && typeof raw.mnpDetails === 'object' && !Array.isArray(raw.mnpDetails)
    ? raw.mnpDetails
    : raw;
  return {
    mitarbeiter: String(source.mitarbeiter ?? '').trim(),
    neuesVertragsdatum: String(source.neuesVertragsdatum ?? '').trim(),
    neueO2Rufnummer: String(source.neueO2Rufnummer ?? '').trim(),
    eposKn: String(source.eposKn ?? '').trim(),
    iban: String(source.iban ?? '').trim(),
    letzten7SimKarte: String(source.letzten7SimKarte ?? '').trim(),
    kundenVorname: String(source.kundenVorname ?? '').trim(),
    kundenNachname: String(source.kundenNachname ?? '').trim(),
    kundenGeburtsdatum: String(source.kundenGeburtsdatum ?? '').trim(),
    kundenAktuellKontaktNummer: String(source.kundenAktuellKontaktNummer ?? '').trim(),
    kundenVollstaendigeAdresse: String(source.kundenVollstaendigeAdresse ?? '').trim(),
    mnpRufnummer: String(source.mnpRufnummer ?? '').trim(),
    originalAnbieter: String(source.originalAnbieter ?? '').trim(),
    postpaidPrepaid: String(source.postpaidPrepaid ?? '').trim(),
    mnpDetails: String(source.mnpDetails ?? '').trim(),
    mnpAltKundenVorname: String(source.mnpAltKundenVorname ?? '').trim(),
    mnpAltKundenNachname: String(source.mnpAltKundenNachname ?? '').trim(),
    mnpAltKundenGeburtsdatum: String(source.mnpAltKundenGeburtsdatum ?? '').trim(),
    freigegebenNachVertragsende: String(source.freigegebenNachVertragsende ?? '').trim(),
    mnpTyp: String(source.mnpTyp ?? '').trim(),
    status: String(source.status ?? '').trim() || 'Offen',
    mnpBestaetigungsdatum: String(source.mnpBestaetigungsdatum ?? '').trim(),
    notiz: String(source.notiz ?? source.mnp ?? raw.mnp ?? '').trim()
  };
}

function normalizeEntryType(value) {
  return String(value ?? '').trim().toLowerCase() === 'mnp' ? 'mnp' : 'vorvertrag';
}

function validateMnpDetailsRequired(details = {}) {
  if (!String(details.postpaidPrepaid ?? '').trim()) {
    return 'Bitte Postpaid/Prepaid wählen.';
  }
  if (!String(details.mnpDetails ?? '').trim()) {
    return 'Bitte MNP-Details wählen.';
  }
  if (!String(details.freigegebenNachVertragsende ?? '').trim()) {
    return 'Bitte freigegeben/nach Vertragsende wählen.';
  }
  if (!String(details.mnpTyp ?? '').trim()) {
    return 'Bitte MNP Typ wählen.';
  }
  return '';
}

function applyMnpCustomerNames(normalized) {
  if (normalizeEntryType(normalized.entryType) !== 'mnp') return normalized;
  const mnp = normalized.eingabeDetails?.mnpDetails || {};
  return {
    ...normalized,
    kundeVorname: String(mnp.kundenVorname ?? '').trim(),
    kundeNachname: String(mnp.kundenNachname ?? '').trim()
  };
}

function normalizeEingabeDetails(raw = {}) {
  const mnpDetails = normalizeMnpDetails(raw);
  return {
    nationalitaet: String(raw.nationalitaet ?? '').trim(),
    passNummer: String(raw.passNummer ?? raw.pass_personalausweis_nummer ?? '').trim(),
    passAblaufDatum: String(raw.passAblaufDatum ?? raw.personalausweis_ablauf_datum ?? '').trim(),
    iban: String(raw.iban ?? '').trim(),
    ibanInhaber: String(raw.ibanInhaber ?? raw.iban_inhaber ?? '').trim(),
    imeisMonate: String(raw.imeisMonate ?? raw.imeis_monate ?? '').trim(),
    hwVoucher: String(raw.hwVoucher ?? raw.hw_voucher ?? '').trim(),
    kombi: normalizeMitOhne(raw.kombi),
    vvl: normalizeMitOhne(raw.vvl),
    eposKundenummer: String(raw.eposKundenummer ?? raw.epos_kundenummer ?? '').trim(),
    mnpDetails,
    notiz: String(raw.notiz ?? '').trim()
  };
}

function normalizeEntryBody(body = {}) {
  const filialeRaw = String(body.filiale ?? '').trim();
  if (filialeRaw && !isValidFiliale(filialeRaw)) {
    return { error: 'Ungültige Filiale.' };
  }
  const filiale = normalizeFiliale(filialeRaw);
  const anschlussJa = normalizeJaNein(body.anschlussJaNein ?? body.anschluss?.jaNein);
  const zuzahlungJa = normalizeJaNein(body.zuzahlungJaNein ?? body.zuzahlung?.jaNein);
  return {
    entryType: normalizeEntryType(body.entryType),
    datum: String(body.datum ?? '').trim(),
    filiale,
    kundeVorname: String(body.kundeVorname ?? body.kunde_vorname ?? '').trim(),
    kundeNachname: String(body.kundeNachname ?? body.kunde_nachname ?? '').trim(),
    ausgabeDetails: normalizeAusgabeDetails(
      body.ausgabeDetails ??
        body.ausgabe_details ??
        (body.ausgabeGeraet != null || body.ausgabeFarbe != null || body.ausgabeVerfuegbarkeit != null
          ? {
              geraet: body.ausgabeGeraet,
              farbe: body.ausgabeFarbe,
              verfuegbarkeit: body.ausgabeVerfuegbarkeit
            }
          : '')
    ),
    anschluss: {
      jaNein: anschlussJa,
      wert: anschlussJa === 'ja' ? String(body.anschlussWert ?? body.anschluss?.wert ?? '').trim() : ''
    },
    zuzahlung: {
      jaNein: zuzahlungJa,
      wert: zuzahlungJa === 'ja' ? String(body.zuzahlungWert ?? body.zuzahlung?.wert ?? '').trim() : ''
    },
    eingabeDetails: normalizeEingabeDetails(body.eingabeDetails ?? body),
    ticketStatus: normalizeVorvertragTicketStatus(body.ticketStatus ?? VORVERTRAG_TICKET_STATUS_DEFAULT),
    priority: normalizeTicketPriority(body.priority ?? TICKET_PRIORITY_DEFAULT),
    sprache: normalizeTicketLanguage(body.sprache ?? TICKET_LANGUAGE_DEFAULT)
  };
}

function entrySnapshot(entry) {
  const { id, createdAt, updatedAt, createdBy, editHistory, ...rest } = entry;
  return JSON.parse(JSON.stringify(rest));
}

async function editorFromReqAsync(req) {
  const userId = String(req.user?.userId ?? req.user?.id ?? '').trim();
  let userName = String(req.user?.name ?? req.user?.userName ?? '').trim();
  let email = String(req.user?.email ?? '').trim();

  if (userId) {
    try {
      const id = normalizeUserId(userId) ?? userId;
      const u = await User.findByPk(id);
      const dbName = readUserName(u);
      if (dbName && !isRoleLabel(dbName)) userName = dbName;
      email = String(u?.email ?? u?.get?.('email') ?? u?.dataValues?.email ?? email).trim();
    } catch {
      // Fallback auf JWT/Request-Werte
    }
  }

  if (isRoleLabel(userName)) userName = '';
  if (!userName) userName = email || 'Unbekannt';
  return { userId, name: userName, userName, email };
}

export async function listVorvertraege(req, res) {
  if (!(await requireTicketingManager(req, res))) return;
  const data = await loadStore();
  const entries = [...data.entries].sort(
    (a, b) => new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0)
  );
  return res.json({
    success: true,
    entries: await Promise.all(entries.map((e) => enrichEntryForClient(e))),
    filialeOptions: ['Zentrale', ...FILIALE_OPTIONS]
  });
}

export async function getVorvertrag(req, res) {
  if (!(await requireTicketingManager(req, res))) return;
  const id = String(req.params.id || '').trim();
  const data = await loadStore();
  const entry = data.entries.find((e) => String(e.id) === id);
  if (!entry) {
    return res.status(404).json({ success: false, message: 'Kundenauftrag nicht gefunden.' });
  }
  return res.json({ success: true, entry });
}

export async function createVorvertrag(req, res) {
  if (!(await requireTicketingManager(req, res))) return;
  let normalized = normalizeEntryBody(req.body);
  if (normalized.error) {
    return res.status(400).json({ success: false, message: normalized.error });
  }
  if (!normalized.datum) {
    return res.status(400).json({ success: false, message: 'Datum ist erforderlich.' });
  }
  if (!normalized.filiale) {
    return res.status(400).json({ success: false, message: 'Filiale ist erforderlich.' });
  }
  normalized = applyMnpCustomerNames(normalized);
  if (normalized.entryType === 'mnp') {
    const mnpErr = validateMnpDetailsRequired(normalized.eingabeDetails?.mnpDetails);
    if (mnpErr) {
      return res.status(400).json({ success: false, message: mnpErr });
    }
  }

  const now = new Date().toISOString();
  const editor = await editorFromReqAsync(req);
  let entry = null;

  await mutateStore((data) => {
    if (needsTicketIdBackfill(data.entries)) backfillTicketIds(data.entries);
    const id = nextTicketId(data.entries, {
      prefix: ticketIdPrefixForType(normalized.entryType),
      datum: normalized.datum,
      createdAt: now
    });
    entry = {
      createdAt: now,
      updatedAt: now,
      createdBy: editor,
      lastEditedBy: editor,
      ...normalized,
      id,
      fotos: [],
      editHistory: [
        {
          id: newId('hist'),
          timestamp: now,
          action: 'created',
          editorUserId: editor.userId,
          editorUserName: editor.userName,
          editorEmail: editor.email,
          snapshot: entrySnapshot({ ...normalized })
        }
      ]
    };
    data.entries.push(entry);
  });
  const customerLabel = [normalized.kundeVorname, normalized.kundeNachname].filter(Boolean).join(' ') || 'Ohne Kundenname';
  writeAuditLog(req, {
    category: 'vorvertrag',
    action: normalized.entryType === 'mnp' ? 'vorvertrag.mnp.create' : 'vorvertrag.create',
    summary: `${normalized.entryType === 'mnp' ? 'MNP' : 'Kundenauftrag'} erstellt: ${customerLabel}`,
    meta: { entryId: entry.id, entryType: normalized.entryType, filiale: normalized.filiale }
  });
  return res.status(201).json({ success: true, entry: await enrichEntryForClient(entry) });
}

export async function updateVorvertrag(req, res) {
  if (!(await requireTicketingManager(req, res))) return;
  const id = String(req.params.id || '').trim();
  let normalized = normalizeEntryBody(req.body);
  if (normalized.error) {
    return res.status(400).json({ success: false, message: normalized.error });
  }
  if (!normalized.datum) {
    return res.status(400).json({ success: false, message: 'Datum ist erforderlich.' });
  }
  if (!normalized.filiale) {
    return res.status(400).json({ success: false, message: 'Filiale ist erforderlich.' });
  }
  normalized = applyMnpCustomerNames(normalized);
  if (normalized.entryType === 'mnp') {
    const mnpErr = validateMnpDetailsRequired(normalized.eingabeDetails?.mnpDetails);
    if (mnpErr) {
      return res.status(400).json({ success: false, message: mnpErr });
    }
  }

  const now = new Date().toISOString();
  const editor = await editorFromReqAsync(req);
  let updated = null;
  const notFound = await mutateStore((data) => {
    const idx = data.entries.findIndex((e) => String(e.id) === id);
    if (idx < 0) return { value: true };

    const prev = data.entries[idx];
    const history = Array.isArray(prev.editHistory) ? [...prev.editHistory] : [];

    history.unshift({
      id: newId('hist'),
      timestamp: now,
      action: 'updated',
      editorUserId: editor.userId,
      editorUserName: editor.userName,
      editorEmail: editor.email,
      snapshot: entrySnapshot({ ...normalized })
    });

    updated = {
      ...prev,
      ...normalized,
      id: prev.id,
      ticketStatus:
        req.body?.ticketStatus != null
          ? normalizeVorvertragTicketStatus(req.body.ticketStatus)
          : normalizeVorvertragTicketStatus(prev.ticketStatus),
      priority:
        req.body?.priority != null
          ? normalizeTicketPriority(req.body.priority)
          : normalizeTicketPriority(prev.priority),
      sprache:
        req.body?.sprache != null
          ? normalizeTicketLanguage(req.body.sprache)
          : normalizeTicketLanguage(prev.sprache),
      updatedAt: now,
      lastEditedBy: editor,
      editHistory: history.slice(0, 200)
    };
    data.entries[idx] = updated;
  });

  if (notFound === true) {
    return res.status(404).json({ success: false, message: 'Kundenauftrag nicht gefunden.' });
  }
  const customerLabel = [updated?.kundeVorname, updated?.kundeNachname].filter(Boolean).join(' ') || id;
  writeAuditLog(req, {
    category: 'vorvertrag',
    action: updated?.entryType === 'mnp' ? 'vorvertrag.mnp.update' : 'vorvertrag.update',
    summary: `${updated?.entryType === 'mnp' ? 'MNP' : 'Kundenauftrag'} bearbeitet: ${customerLabel}`,
    meta: { entryId: id, entryType: updated?.entryType }
  });
  return res.json({ success: true, entry: await enrichEntryForClient(updated) });
}

export async function updateVorvertragTicketStatus(req, res) {
  if (!(await requireTicketingAccess(req, res))) return;
  const id = String(req.params.id || '').trim();
  const ticketStatus = normalizeVorvertragTicketStatus(req.body?.ticketStatus);
  if (!String(req.body?.ticketStatus ?? '').trim()) {
    return res.status(400).json({ success: false, message: 'Status ist erforderlich.' });
  }

  const now = new Date().toISOString();
  const editor = await editorFromReqAsync(req);
  let updated = null;
  const notFound = await mutateStore((data) => {
    const idx = data.entries.findIndex((e) => String(e.id) === id);
    if (idx < 0) return { value: true };

    const prev = data.entries[idx];
    const history = Array.isArray(prev.editHistory) ? [...prev.editHistory] : [];

    history.unshift({
      id: newId('hist'),
      timestamp: now,
      action: 'status_changed',
      editorUserId: editor.userId,
      editorUserName: editor.userName,
      editorEmail: editor.email,
      snapshot: entrySnapshot({ ...prev, ticketStatus })
    });

    const kundenbesuchDatum = String(
      req.body?.kundenbesuchDatum ?? prev.kundenbesuchDatum ?? ''
    ).trim().slice(0, 10);
    const statusGeaendertDatum = String(
      req.body?.statusGeaendertDatum ?? prev.statusGeaendertDatum ?? ''
    ).trim().slice(0, 10);
    const statusGeaendertZeit = String(
      req.body?.statusGeaendertZeit ?? prev.statusGeaendertZeit ?? ''
    ).trim().slice(0, 5);
    const filiale = String(req.body?.filiale ?? prev.filiale ?? '').trim();

    updated = {
      ...prev,
      ticketStatus,
      kundenbesuchDatum,
      statusGeaendertDatum,
      statusGeaendertZeit,
      filiale: filiale || prev.filiale,
      updatedAt: now,
      lastEditedBy: editor,
      editHistory: history.slice(0, 200)
    };
    data.entries[idx] = updated;
  });

  if (notFound === true) {
    return res.status(404).json({ success: false, message: 'Kundenauftrag nicht gefunden.' });
  }
  writeAuditLog(req, {
    category: 'vorvertrag',
    action: 'vorvertrag.status',
    summary: `Ticket-Status geändert: ${ticketStatus} (${id})`,
    meta: { entryId: id, ticketStatus }
  });
  return res.json({ success: true, entry: await enrichEntryForClient(updated) });
}

export async function addVorvertragPhoto(req, res) {
  if (!(await requireTicketingManager(req, res))) return;
  const id = String(req.params.id || '').trim();
  if (!req.file?.filename) {
    return res.status(400).json({ success: false, message: 'Kein Bild empfangen.' });
  }
  const editor = await editorFromReqAsync(req);
  const now = new Date().toISOString();
  const photo = {
    id: newId('foto'),
    src: publicTicketFotoSrc(req.file.filename),
    name: `Foto ${now.slice(0, 16).replace('T', ' ')}`,
    at: now,
    uploadedBy: editor.name || ''
  };
  let updated = null;
  const notFound = await mutateStore((data) => {
    const idx = data.entries.findIndex((e) => String(e.id) === id);
    if (idx < 0) return { value: true };
    const prev = data.entries[idx];
    const fotos = sanitizeTicketFotos([...(Array.isArray(prev.fotos) ? prev.fotos : []), photo]).slice(-TICKET_FOTO_LIMIT);
    updated = { ...prev, fotos, updatedAt: now };
    data.entries[idx] = updated;
  });
  if (notFound === true) {
    unlinkTicketFoto(photo.src);
    return res.status(404).json({ success: false, message: 'Ticket nicht gefunden.' });
  }
  return res.json({ success: true, fotos: updated.fotos, entry: await enrichEntryForClient(updated) });
}

export async function deleteVorvertragPhoto(req, res) {
  if (!(await requireTicketingManager(req, res))) return;
  const id = String(req.params.id || '').trim();
  const photoId = String(req.params.photoId || '').trim();
  let removedSrc = '';
  let updated = null;
  const notFound = await mutateStore((data) => {
    const idx = data.entries.findIndex((e) => String(e.id) === id);
    if (idx < 0) return { value: true };
    const prev = data.entries[idx];
    const fotos = sanitizeTicketFotos(prev.fotos);
    const removed = fotos.find((item) => item.id === photoId);
    if (!removed) return { value: 'missing' };
    removedSrc = removed.src;
    updated = {
      ...prev,
      fotos: fotos.filter((item) => item.id !== photoId),
      updatedAt: new Date().toISOString()
    };
    data.entries[idx] = updated;
  });
  if (notFound === true) {
    return res.status(404).json({ success: false, message: 'Ticket nicht gefunden.' });
  }
  if (notFound === 'missing') {
    return res.status(404).json({ success: false, message: 'Foto nicht gefunden.' });
  }
  unlinkTicketFoto(removedSrc);
  return res.json({ success: true, fotos: updated.fotos, entry: await enrichEntryForClient(updated) });
}

export async function deleteVorvertrag(req, res) {
  if (!(await requireTicketingManager(req, res))) return;
  const id = String(req.params.id || '').trim();
  let removedFotos = [];
  const notFound = await mutateStore((data) => {
    const prev = data.entries.find((e) => String(e.id) === id);
    if (!prev) return { value: true };
    removedFotos = sanitizeTicketFotos(prev.fotos);
    data.entries = data.entries.filter((e) => String(e.id) !== id);
  });
  if (notFound === true) {
    return res.status(404).json({ success: false, message: 'Kundenauftrag nicht gefunden.' });
  }
  removedFotos.forEach((item) => unlinkTicketFoto(item.src));
  writeAuditLog(req, {
    category: 'vorvertrag',
    action: 'vorvertrag.delete',
    summary: `Eintrag gelöscht: ${id}`,
    meta: { entryId: id }
  });
  return res.json({ success: true });
}

export async function getInboxAnweisung(req, res) {
  if (!(await requireTicketingAccess(req, res))) return;
  const userId = req.user?.userId ?? req.user?.id;
  let user = null;
  try {
    user = await User.findByPk(normalizeUserId(userId) ?? userId);
  } catch {
    user = null;
  }
  if (!canSeeTicketingAnweisung(user)) {
    return res.json({ success: true, text: '', updatedAt: '', unread: false });
  }
  const isWriter = canWriteTicketingAnweisung(user);
  const data = normalizeAnweisungState(readJsonStore(ANWEISUNG_FILE, ANWEISUNG_DEFAULT()));
  return res.json({
    success: true,
    text: String(data.text ?? ''),
    updatedAt: String(data.updatedAt ?? ''),
    unread: anweisungUnreadForUser(data, userId, isWriter)
  });
}

export async function saveInboxAnweisung(req, res) {
  if (!(await requireTicketingAccess(req, res))) return;
  const userId = req.user?.userId ?? req.user?.id;
  let user = null;
  try {
    user = await User.findByPk(normalizeUserId(userId) ?? userId);
  } catch {
    user = null;
  }
  if (!canWriteTicketingAnweisung(user)) {
    return res.status(403).json({ success: false, message: 'Kein Zugriff auf Anweisung.' });
  }
  const text = String(req.body?.text ?? '');
  const notify = Boolean(req.body?.notify);
  const now = new Date().toISOString();
  let published = false;
  let updatedAt = '';
  updateJsonStore(ANWEISUNG_FILE, ANWEISUNG_DEFAULT(), (state) => {
    const next = normalizeAnweisungState(state);
    next.text = text;
    if (notify && text.trim() && text !== next.publishedText) {
      next.publishedText = text;
      next.updatedAt = now;
      published = true;
    }
    updatedAt = next.updatedAt;
    Object.assign(state, next);
  });
  if (published) {
    const io = req.app?.get?.('io');
    io?.emit?.('ticketing:anweisung', { text, updatedAt: now });
  }
  return res.json({ success: true, text, updatedAt, unread: false });
}

export async function markInboxAnweisungRead(req, res) {
  if (!(await requireTicketingAccess(req, res))) return;
  const userId = String(req.user?.userId ?? req.user?.id ?? '');
  if (!userId) {
    return res.status(401).json({ success: false, message: 'Nicht angemeldet.' });
  }
  const now = new Date().toISOString();
  updateJsonStore(ANWEISUNG_FILE, ANWEISUNG_DEFAULT(), (state) => {
    const next = normalizeAnweisungState(state);
    next.seenBy[userId] = now;
    Object.assign(state, next);
  });
  return res.json({ success: true, unread: false });
}

const TRANSLATE_MAX_CHARS = 4000;
const TRANSLATE_WINDOW_MS = 60_000;
const TRANSLATE_MAX_PER_WINDOW = 30;
const translateHits = new Map();

const TRANSLATE_KEEP = 'Keep unchanged: AZ Handy Berlin, O2, Sonnenallee, Karl-Marx-Straße, phone numbers, URLs, ticket IDs, shop names, product model names.';
const TRANSLATE_TARGETS = {
  ar: 'Arabic',
  de: 'German',
  en: 'English',
  uk: 'Ukrainian',
  ur: 'Urdu',
  hi: 'Hindi'
};

const TRANSLATE_SYSTEM = [
  'You are a translation engine for AZ Handy Berlin, a mobile-phone shop chat.',
  'Detect the source language of the user message.',
  'Supported labels: ar (Arabic), de (German), en (English), uk (Ukrainian), ur (Urdu), hi (Hindi), other.',
  'If source is Arabic, translate into natural German.',
  'If source is German, English, Ukrainian, Urdu, Hindi, or anything else, translate into natural Arabic.',
  'Return ONLY JSON: {"sourceLang":"ar|de|en|uk|ur|hi|other","translation":"..."}',
  'No quotes around the whole translation, no explanations, no extra lines.',
  TRANSLATE_KEEP
].join(' ');

function normalizeTranslateTarget(raw) {
  const v = String(raw || '').trim().toLowerCase();
  return TRANSLATE_TARGETS[v] ? v : '';
}

function translateSystemPrompt(targetLang) {
  if (!targetLang) return TRANSLATE_SYSTEM;
  const name = TRANSLATE_TARGETS[targetLang];
  return [
    'You are a translation engine for AZ Handy Berlin, a mobile-phone shop chat.',
    `Translate the user message into natural ${name}.`,
    'Detect the source language.',
    'Supported labels: ar (Arabic), de (German), en (English), uk (Ukrainian), ur (Urdu), hi (Hindi), other.',
    `Return ONLY JSON: {"sourceLang":"ar|de|en|uk|ur|hi|other","translation":"..."}`,
    'No quotes around the whole translation, no explanations, no extra lines.',
    TRANSLATE_KEEP
  ].join(' ');
}

function allowTranslate(userId) {
  const now = Date.now();
  const key = String(userId || 'anon');
  const cur = translateHits.get(key);
  if (!cur || now >= cur.reset) {
    translateHits.set(key, { count: 1, reset: now + TRANSLATE_WINDOW_MS });
    return true;
  }
  if (cur.count >= TRANSLATE_MAX_PER_WINDOW) return false;
  cur.count += 1;
  return true;
}

function parseGeminiJson(raw) {
  const text = String(raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

function geminiApiKey() {
  return String(process.env.GEMINI_API_KEY || '').trim().replace(/^["']|["']$/g, '');
}

function geminiModel() {
  return String(process.env.GEMINI_MODEL || '').trim();
}

const GEMINI_FALLBACK_MODELS = [
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.6-flash',
  'gemini-flash-latest',
  'gemini-3.1-flash-lite'
];

function geminiPublicMessage(status, detail = '') {
  const d = String(detail || '').toLowerCase();
  if (status === 401 || status === 403 || d.includes('api key') || d.includes('api_key')) {
    return 'Gemini-Key ungültig oder ohne Berechtigung.';
  }
  if (status === 429) return 'Zu viele Übersetzungen. Bitte kurz warten.';
  if (d.includes('billing') || d.includes('quota')) {
    return 'Gemini braucht Billing in Google AI Studio.';
  }
  if (d.includes('not found') || d.includes('not supported') || status === 404) {
    return 'Kein verfügbares Gemini-Modell. GEMINI_MODEL in der Server-.env setzen.';
  }
  const short = String(detail || '').trim().slice(0, 120);
  return short ? `Übersetzung fehlgeschlagen: ${short}` : 'Übersetzung fehlgeschlagen.';
}

function fetchWithTimeout(url, opts, ms = 12000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ms);
  return fetch(url, { ...opts, signal: ac.signal }).finally(() => clearTimeout(timer));
}

function rankGeminiModel(name) {
  const s = String(name || '').toLowerCase();
  if (s.includes('3.8-flash') && !s.includes('lite')) return 0;
  if (s.includes('3.5-flash-lite')) return 1;
  if (s.includes('3.6-flash')) return 2;
  if (s === 'gemini-flash-latest') return 3;
  if (s.includes('3.1-flash-lite')) return 4;
  if (s.includes('flash-lite')) return 5;
  if (s.includes('flash') && !s.includes('2.0') && !s.includes('1.5') && !s.includes('2.5')) return 6;
  return 8;
}

async function listGeminiChatModels(key) {
  const res = await fetchWithTimeout(
    `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`,
    {},
    8000
  );
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error('gemini_list');
    err.status = res.status;
    err.detail = String(payload?.error?.message || '');
    throw err;
  }
  return (payload.models || [])
    .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map((m) => String(m.name || '').replace(/^models\//, ''))
    .filter((name) => /flash|lite/i.test(name) && !/image|tts|live|audio|veo|nano|embed|2\.0|1\.5/i.test(name))
    .sort((a, b) => rankGeminiModel(a) - rankGeminiModel(b));
}

async function generateWithModel(key, modelName, text, systemText) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(key)}`;
  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemText || TRANSLATE_SYSTEM }] },
      contents: [{ role: 'user', parts: [{ text }] }],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 2048
      }
    })
  }, 12000);
  const payload = await res.json().catch(() => ({}));
  return { res, payload };
}

function sourceFromOriginal(original) {
  return /[\u0600-\u06FF]/.test(String(original || '')) ? 'ar' : 'other';
}

async function callGeminiTranslate(text, targetLang = '') {
  const key = geminiApiKey();
  const systemText = translateSystemPrompt(targetLang);
  let listed = [];
  try {
    listed = await listGeminiChatModels(key);
  } catch (err) {
    if (err?.status === 401 || err?.status === 403) {
      const fail = new Error('gemini_http');
      fail.status = 403;
      fail.publicMessage = geminiPublicMessage(err.status, err.detail);
      throw fail;
    }
    console.warn(`[translate] Gemini list models ${err?.status || ''} ${err?.detail || err?.message || 'network'}`);
  }
  const models = [...new Set([
    geminiModel(),
    ...(listed.length ? listed.slice(0, 2) : GEMINI_FALLBACK_MODELS)
  ].filter(Boolean))].slice(0, 2);

  let lastStatus = 502;
  let lastDetail = '';
  for (const modelName of models) {
    let res;
    let payload;
    try {
      ({ res, payload } = await generateWithModel(key, modelName, text, systemText));
    } catch (err) {
      lastDetail = err?.name === 'AbortError' ? 'timeout' : (err?.message || 'network');
      console.warn(`[translate] Gemini ${modelName} network: ${lastDetail}`);
      continue;
    }
    lastStatus = res.status;
    lastDetail = String(payload?.error?.message || '').slice(0, 180);
    if (!res.ok) {
      console.warn(`[translate] Gemini ${modelName} ${res.status} ${lastDetail}`);
      if (lastStatus === 401 || lastStatus === 429) break;
      continue;
    }
    const raw = payload?.candidates?.[0]?.content?.parts?.map((p) => p?.text).filter(Boolean).join('\n') || '';
    const parsed = parseGeminiJson(raw);
    const translation = String(parsed?.translation || raw || '').trim();
    if (!translation) {
      console.warn(`[translate] Gemini ${modelName} empty translation`);
      continue;
    }
    const sourceLang = String(parsed?.sourceLang || sourceFromOriginal(text)).trim().toLowerCase();
    const known = new Set(['ar', 'de', 'en', 'uk', 'ur', 'hi', 'other']);
    const source = known.has(sourceLang) ? sourceLang : sourceFromOriginal(text);
    return {
      sourceLang: source,
      targetLang: targetLang || (source === 'ar' ? 'de' : 'ar'),
      translation
    };
  }
  const err = new Error('gemini_http');
  err.status = lastStatus === 429 ? 429 : (lastStatus === 401 || lastStatus === 403 ? 403 : 502);
  err.publicMessage = geminiPublicMessage(lastStatus, lastDetail);
  throw err;
}

export async function translateInboxMessage(req, res) {
  if (!(await requireTicketingAccess(req, res))) return;
  const userId = req.user?.userId ?? req.user?.id;
  if (!allowTranslate(userId)) {
    return res.status(429).json({ success: false, message: 'Zu viele Übersetzungen. Bitte kurz warten.' });
  }
  if (!geminiApiKey()) {
    return res.status(503).json({ success: false, message: 'Übersetzung ist nicht eingerichtet.' });
  }
  const text = String(req.body?.text ?? '').trim();
  const targetLang = normalizeTranslateTarget(req.body?.targetLang);
  if (!text) {
    return res.status(400).json({ success: false, message: 'Kein Text zum Übersetzen.' });
  }
  if (text.length > TRANSLATE_MAX_CHARS) {
    return res.status(400).json({
      success: false,
      message: `Text ist zu lang (max. ${TRANSLATE_MAX_CHARS} Zeichen).`
    });
  }
  try {
    const result = await callGeminiTranslate(text, targetLang);
    return res.json({
      success: true,
      translation: result.translation,
      sourceLang: result.sourceLang,
      targetLang: result.targetLang
    });
  } catch (err) {
    const status = err?.status === 429 ? 429 : (err?.status === 403 ? 403 : 502);
    return res.status(status).json({
      success: false,
      message: err?.publicMessage || (status === 429
        ? 'Zu viele Übersetzungen. Bitte kurz warten.'
        : 'Übersetzung fehlgeschlagen.')
    });
  }
}
