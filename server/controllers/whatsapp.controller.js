import crypto from 'crypto';
import User from '../models/User.js';
import { normalizeUserId } from '../utils/normalizeUserId.js';
import { userRoles, canManageAutoAbfrage } from '../utils/userRoles.js';
import {
  whatsappAppSecret,
  whatsappVerifyToken,
  whatsappConfigured,
  whatsappPhoneNumberId,
  isTicketingWhatsAppPhone,
  loadWhatsAppTickets,
  loadInboxSyncMeta,
  toInboxListTicket,
  createManualInboxTicket,
  upsertIncomingMessage,
  appendOutgoingMessage,
  patchWhatsAppTicket,
  addTicketDokument,
  removeTicketDokument,
  deleteWhatsAppTicket,
  deleteStoredMessage,
  deleteStoredMessageById,
  deleteCloudMessage,
  applyMessageStatus,
  findWhatsAppTicket,
  findTicketInState,
  sendOutgoingParts,
  sendOutgoingSavedFile,
  sendWelcomeIfNeeded,
  sendStatusAutoMessage,
  handleAutoQuestionReply,
  cancelTextFollowup,
  downloadWhatsAppMedia,
  resolveWhatsAppFile,
  normalizeWaId
} from '../utils/whatsappInbox.js';
import { loadAutoQuestionFlow, saveAutoQuestionFlow } from '../utils/autoQuestionFlow.js';
import { loadTicketQuestionConfig, saveTicketQuestionConfig } from '../utils/ticketQuestionConfig.js';
import {
  filterInboxTickets,
  loadInboxGroups,
  presentInboxGroups,
  saveInboxGroups,
  userCanViewInboxTicket
} from '../utils/whatsappInboxGroups.js';
import fs from 'fs';
import path from 'path';

function emitInboxTicket(io, ticket) {
  if (!io || !ticket) return;
  io.emit('whatsapp:inbox', toInboxListTicket(ticket));
}

function ticketSendPayload(ticket) {
  if (!ticket) return ticket;
  const all = Array.isArray(ticket.messages) ? ticket.messages : [];
  const tail = all.slice(-40);
  return {
    ...ticket,
    messages: tail,
    messagesLite: false,
    messagesPartial: tail.length < all.length,
    messageCount: all.length
  };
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

async function canAccessTicketing(userId) {
  if (!userId) return false;
  try {
    const u = await User.findByPk(normalizeUserId(userId) ?? userId);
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

async function requireTicketingManager(req, res) {
  const userId = req.user?.userId ?? req.user?.id;
  if (!userId) {
    res.status(403).json({ success: false, message: 'Kein Zugriff auf das Ticketing-System.' });
    return false;
  }
  try {
    const u = await User.findByPk(normalizeUserId(userId) ?? userId);
    const roles = userRoles(u);
    if (roles.some(isAdminRole) || roles.some(isTeamleiterSocialMediaRole)) return true;
  } catch {
    /* kein Zugriff */
  }
  res.status(403).json({ success: false, message: 'Kein Zugriff auf das Ticketing-System.' });
  return false;
}

async function loadTicketingUser(req) {
  const userId = req.user?.userId ?? req.user?.id;
  if (!userId) return null;
  try {
    return await User.findByPk(normalizeUserId(userId) ?? userId);
  } catch {
    return null;
  }
}

async function requireInboxTicketAccess(req, res, ticket) {
  if (!ticket) {
    res.status(404).json({ success: false, message: 'Chat nicht gefunden.' });
    return false;
  }
  const user = await loadTicketingUser(req);
  if (!user) {
    res.status(403).json({ success: false, message: 'Kein Zugriff auf das Ticketing-System.' });
    return false;
  }
  if (!userCanViewInboxTicket(user, ticket, loadInboxGroups().groups)) {
    res.status(404).json({ success: false, message: 'Chat nicht gefunden.' });
    return false;
  }
  return true;
}

async function listTicketingStaff() {
  try {
    const usersRaw = User.findAll ? await User.findAll() : [];
    const list = Array.isArray(usersRaw) ? usersRaw : (usersRaw.rows || []);
    return list
      .map((entry) => (entry.toJSON ? entry.toJSON() : entry))
      .filter((entry) => {
        const roles = userRoles(entry);
        return roles.some(isAdminRole) || roles.some(isTeamleiterSocialMediaRole) || roles.some(isSocialMediaRole);
      })
      .map((entry) => ({
        id: String(entry.id ?? ''),
        name: String(entry.name || entry.email || '').trim(),
        role: roleText(entry)
      }))
      .filter((entry) => entry.id);
  } catch {
    return [];
  }
}

export function verifyWhatsAppSignature(req) {
  const secret = whatsappAppSecret();
  if (!secret) {
    console.warn('[whatsapp] WHATSAPP_APP_SECRET fehlt – Webhook ohne Signaturprüfung');
    return true;
  }
  const header = String(req.get('x-hub-signature-256') || '');
  const raw = req.rawBody;
  if (!header || !raw || !Buffer.isBuffer(raw)) return false;
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(raw).digest('hex')}`;
  const a = Buffer.from(expected);
  const b = Buffer.from(header);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function verifyWhatsAppWebhook(req, res) {
  const mode = String(req.query['hub.mode'] || '');
  const token = String(req.query['hub.verify_token'] || '');
  const challenge = String(req.query['hub.challenge'] || '');
  const expected = whatsappVerifyToken();
  if (mode === 'subscribe' && expected && token === expected) {
    return res.status(200).type('text/plain').send(challenge);
  }
  return res.sendStatus(403);
}

async function messageFromWhatsApp(item) {
  const id = String(item?.id || `in-${Date.now()}`);
  const ts = Number(item?.timestamp);
  const at = Number.isFinite(ts) ? new Date(ts * 1000).toISOString() : new Date().toISOString();
  const type = String(item?.type || 'text');
  const message = {
    id,
    from: 'customer',
    text: '',
    images: [],
    voices: [],
    videos: [],
    files: [],
    at,
    waType: type
  };
  if (type === 'text') {
    message.text = String(item?.text?.body || '').trim();
  } else if (type === 'image' || type === 'sticker') {
    const media = item?.image || item?.sticker || {};
    message.text = String(media.caption || '').trim();
    const saved = await downloadWhatsAppMedia(media.id, 'image');
    if (saved?.src) message.images = [{ id: saved.id, src: saved.src }];
    else if (!message.text) message.text = '[Bild]';
  } else if (type === 'audio' || type === 'voice') {
    const media = item?.audio || item?.voice || {};
    const saved = await downloadWhatsAppMedia(media.id, 'audio');
    if (saved?.src) message.voices = [{ id: saved.id, src: saved.src }];
    else message.text = '[Sprachnachricht]';
  } else if (type === 'video') {
    const media = item?.video || {};
    message.text = String(media.caption || '').trim();
    const saved = await downloadWhatsAppMedia(media.id, 'video');
    if (saved?.src) message.videos = [{ id: saved.id, src: saved.src, name: 'video.mp4' }];
    else if (!message.text) message.text = '[Video]';
  } else if (type === 'document') {
    const media = item?.document || {};
    message.text = String(media.caption || '').trim();
    const saved = await downloadWhatsAppMedia(media.id, 'document');
    if (saved?.src) {
      message.files = [{
        id: saved.id,
        src: saved.src,
        name: String(media.filename || 'Datei').trim() || 'Datei',
        mime: saved.mime
      }];
    } else if (!message.text) {
      message.text = String(media.filename || '[Datei]').trim();
    }
  } else if (type === 'interactive') {
    const interactive = item?.interactive || {};
    const reply = interactive.button_reply || interactive.list_reply || {};
    message.text = String(reply.title || '').trim();
    message.interactiveId = String(reply.id || '').trim();
  } else if (type === 'location') {
    message.text = '[Standort]';
  } else if (type === 'reaction' || type === 'unsupported') {
    return null;
  } else {
    message.text = `[${type}]`;
  }
  if (
    !message.text
    && !message.interactiveId
    && !(message.images || []).length
    && !(message.voices || []).length
    && !(message.videos || []).length
    && !(message.files || []).length
  ) return null;
  return message;
}

export async function receiveWhatsAppWebhook(req, io) {
  const body = req.body || {};
  if (body.object && body.object !== 'whatsapp_business_account') return;
  const entries = Array.isArray(body.entry) ? body.entry : [];
  for (const entry of entries) {
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const change of changes) {
      const value = change?.value || {};
      if (whatsappPhoneNumberId() && !isTicketingWhatsAppPhone(value.metadata)) continue;
      const contacts = Array.isArray(value.contacts) ? value.contacts : [];
      const messages = Array.isArray(value.messages) ? value.messages : [];
      for (const item of messages) {
        const fromId = normalizeWaId(item.from);
        const contact = contacts.find((c) => normalizeWaId(c.wa_id) === fromId) || contacts[0];
        const waId = normalizeWaId(contact?.wa_id) || fromId;
        if (!waId) continue;
        if (String(item?.type || '') === 'revoke') {
          const originalId = String(item?.revoke?.original_message_id || '').trim();
          if (!originalId) continue;
          const revoked = await deleteStoredMessageById(originalId);
          if (io) revoked.forEach((ticket) => emitInboxTicket(io, ticket));
          continue;
        }
        const name = String(contact?.profile?.name || '').trim();
        const message = await messageFromWhatsApp(item);
        if (!message) continue;
        const state = await upsertIncomingMessage({ waId, name, message });
        let ticket = findTicketInState(state, null, waId);
        if (ticket?.id) cancelTextFollowup(ticket.id);
        const wasWelcomed = Boolean(ticket?.welcomeAutoSent);
        ticket = await sendWelcomeIfNeeded(ticket);
        if (wasWelcomed) {
          ticket = await handleAutoQuestionReply(ticket, message);
        }
        if (ticket && io) emitInboxTicket(io, ticket);
      }
      const statuses = Array.isArray(value.statuses) ? value.statuses : [];
      for (const status of statuses) {
        const statusName = String(status?.status || '').toLowerCase();
        const wamid = String(status?.id || '').trim();
        if (!wamid) continue;
        if (statusName === 'deleted' || statusName === 'revoked') {
          const tickets = await deleteStoredMessageById(wamid);
          if (io) tickets.forEach((ticket) => emitInboxTicket(io, ticket));
          continue;
        }
        if (statusName === 'failed' || statusName === 'sent' || statusName === 'delivered' || statusName === 'read' || statusName === 'played') {
          const tickets = await applyMessageStatus(wamid, statusName, Array.isArray(status?.errors) ? status.errors[0] : null);
          if (io) tickets.forEach((ticket) => emitInboxTicket(io, ticket));
        }
      }
    }
  }
}

function mimeFromExtension(full) {
  const ext = path.extname(full).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.ogg') return 'audio/ogg';
  if (ext === '.mp3') return 'audio/mpeg';
  if (ext === '.webm') return 'audio/webm';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.pdf') return 'application/pdf';
  if (ext === '.mp4' || ext === '.mov') return 'video/mp4';
  if (ext === '.3gp') return 'video/3gpp';
  if (ext === '.m4a') return 'audio/mp4';
  return 'application/octet-stream';
}

/** iOS braucht den echten Typ: alte Videos wurden als .m4a gespeichert (audio/mp4) und spielen dann nicht. */
function sniffWhatsAppFileMime(full) {
  try {
    const fd = fs.openSync(full, 'r');
    const buf = Buffer.alloc(16);
    const n = fs.readSync(fd, buf, 0, 16, 0);
    fs.closeSync(fd);
    if (n >= 12 && buf.toString('ascii', 4, 8) === 'ftyp') {
      const brand = buf.toString('ascii', 8, 12);
      if (brand === 'M4A ' || brand === 'M4B ' || brand === 'M4P ') return 'audio/mp4';
      if (brand.startsWith('3gp')) return 'video/3gpp';
      return 'video/mp4';
    }
  } catch {
    /* Dateiendung */
  }
  return mimeFromExtension(full);
}

async function whatsappThumbPath(full, mime) {
  if (!String(mime || '').startsWith('image/')) return '';
  const thumb = `${full}.thumb.jpg`;
  try {
    const srcStat = fs.statSync(full);
    try {
      const thumbStat = fs.statSync(thumb);
      if (thumbStat.mtimeMs >= srcStat.mtimeMs) return thumb;
    } catch {
      /* Vorschau fehlt noch */
    }
    const sharp = (await import('sharp')).default;
    await sharp(full).rotate().resize({ width: 320, height: 320, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 62 }).toFile(thumb);
    return thumb;
  } catch {
    return '';
  }
}

export async function serveWhatsAppFile(req, res) {
  const full = resolveWhatsAppFile(req.params.name);
  if (!full) return res.sendStatus(404);
  const mime = sniffWhatsAppFileMime(full);
  const thumb = req.query?.thumb === '1' ? await whatsappThumbPath(full, mime) : '';
  const file = thumb || full;
  return res.sendFile(file, {
    acceptRanges: true,
    headers: {
      'Content-Type': thumb ? 'image/jpeg' : mime,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, max-age=86400',
      'Cross-Origin-Resource-Policy': 'cross-origin'
    }
  }, (err) => {
    if (!err || res.headersSent) return;
    res.sendStatus(err.status || err.statusCode || 404);
  });
}

export async function handleWhatsAppWebhookPost(req, res) {
  try {
    if (!verifyWhatsAppSignature(req)) return res.sendStatus(403);
  } catch {
    return res.sendStatus(403);
  }
  res.sendStatus(200);
  try {
    await receiveWhatsAppWebhook(req, req.app.get('io'));
  } catch (err) {
    if (err?.status === 403) return;
    console.warn('[whatsapp] webhook', err?.message || err);
  }
}

export async function createManualTicketHandler(req, res) {
  if (!(await requireTicketingAccess(req, res))) return;
  const authorName = String(req.body?.authorName || req.user?.name || '').trim();
  try {
    const ticket = await createManualInboxTicket({ authorName });
    if (!ticket?.id) {
      return res.status(500).json({ success: false, message: 'Ticket konnte nicht erstellt werden.' });
    }
    emitInboxTicket(req.app.get('io'), ticket);
    return res.json({ success: true, ticket });
  } catch (err) {
    console.warn('[whatsapp] create-ticket', err?.message || err);
    return res.status(500).json({ success: false, message: 'Ticket konnte nicht erstellt werden.' });
  }
}

export async function listWhatsAppTickets(req, res) {
  if (!(await requireTicketingAccess(req, res))) return;
  if (!whatsappConfigured()) {
    return res.json({ success: true, configured: false, tickets: [] });
  }
  const user = await loadTicketingUser(req);
  const visible = filterInboxTickets(loadWhatsAppTickets(), user, loadInboxGroups().groups);
  const meta = loadInboxSyncMeta();
  const since = Math.max(0, parseInt(req.query?.since, 10) || 0);
  const full = !since || since > meta.revision;
  const tickets = (full ? visible : visible.filter((ticket) => (Number(ticket.inboxRevision) || 0) > since))
    .map(toInboxListTicket);
  return res.json({
    success: true,
    configured: true,
    full,
    revision: meta.revision,
    ids: visible.map((ticket) => ticket.id),
    removedIds: full
      ? []
      : meta.deleted.filter((item) => (Number(item?.inboxRevision) || 0) > since).map((item) => item.id),
    tickets
  });
}

export async function getWhatsAppTicketHandler(req, res) {
  if (!(await requireTicketingAccess(req, res))) return;
  if (!whatsappConfigured()) {
    return res.status(503).json({ success: false, message: 'WhatsApp ist nicht eingerichtet.' });
  }
  const ticket = findWhatsAppTicket(req.params.id);
  if (!(await requireInboxTicketAccess(req, res, ticket))) return;
  const all = Array.isArray(ticket.messages) ? ticket.messages : [];
  const limit = Math.min(80, Math.max(10, parseInt(req.query?.limit, 10) || 40));
  const tail = req.query?.messages === 'full' ? all : all.slice(-limit);
  return res.json({
    success: true,
    ticket: {
      ...ticket,
      messages: tail,
      messagesLite: false,
      messagesPartial: tail.length < all.length,
      messageCount: all.length
    }
  });
}

export async function getWhatsAppTicketMessagesHandler(req, res) {
  if (!(await requireTicketingAccess(req, res))) return;
  if (!whatsappConfigured()) {
    return res.status(503).json({ success: false, message: 'WhatsApp ist nicht eingerichtet.' });
  }
  const ticket = findWhatsAppTicket(req.params.id);
  if (!(await requireInboxTicketAccess(req, res, ticket))) return;
  const all = Array.isArray(ticket.messages) ? ticket.messages : [];
  const limit = Math.min(80, Math.max(10, parseInt(req.query?.limit, 10) || 40));
  const before = String(req.query?.before || '').trim();
  const end = before ? all.findIndex((message) => String(message?.id || '') === before) : all.length;
  const stop = end < 0 ? all.length : end;
  const start = Math.max(0, stop - limit);
  return res.json({
    success: true,
    messages: all.slice(start, stop),
    hasOlder: start > 0
  });
}

export async function sendWhatsAppTicketMessage(req, res) {
  if (!(await requireTicketingAccess(req, res))) return;
  if (!whatsappConfigured()) {
    return res.status(503).json({ success: false, message: 'WhatsApp ist nicht eingerichtet.' });
  }
  const ticket = findWhatsAppTicket(req.params.id);
  if (!(await requireInboxTicketAccess(req, res, ticket))) return;
  const text = String(req.body?.text ?? '').trim();
  const images = Array.isArray(req.body?.images) ? req.body.images : [];
  const voices = Array.isArray(req.body?.voices) ? req.body.voices : [];
  const files = Array.isArray(req.body?.files) ? req.body.files : [];
  if (!text && !images.length && !voices.length && !files.length) {
    return res.status(400).json({ success: false, message: 'Kein Text, Bild, Datei oder Sprache.' });
  }
  const authorName = String(req.body?.authorName || req.user?.name || 'Zentrale').trim();
  try {
    const sent = await sendOutgoingParts(ticket.waId, { text, images, voices, files });
    if (!sent.length) {
      return res.status(400).json({ success: false, message: 'Nichts zu senden.' });
    }
    let next = {
      ...ticket,
      messages: [...(Array.isArray(ticket.messages) ? ticket.messages : []), ...sent]
    };
    try {
      for (const part of sent) {
        const message = { ...part, authorName };
        const state = await appendOutgoingMessage(ticket.id, message, { mitarbeiterName: authorName });
        next = findTicketInState(state, ticket.id) || next;
      }
    } catch (saveErr) {
      console.warn('[whatsapp] send-save', saveErr?.message || saveErr);
    }
    try {
      emitInboxTicket(req.app.get('io'), next);
    } catch (emitErr) {
      console.warn('[whatsapp] send-emit', emitErr?.message || emitErr);
    }
    return res.json({ success: true, ticket: ticketSendPayload(next) });
  } catch (err) {
    console.warn('[whatsapp] send', err?.detail || err?.message || err);
    return res.status(err?.status === 400 ? 400 : 502).json({
      success: false,
      message: err?.detail || err?.message || 'WhatsApp-Nachricht konnte nicht gesendet werden.'
    });
  }
}

export async function sendWhatsAppTicketMedia(req, res) {
  if (!(await requireTicketingAccess(req, res))) return;
  if (!whatsappConfigured()) {
    return res.status(503).json({ success: false, message: 'WhatsApp ist nicht eingerichtet.' });
  }
  const ticket = findWhatsAppTicket(req.params.id);
  if (!(await requireInboxTicketAccess(req, res, ticket))) return;
  if (!req.file?.path) {
    return res.status(400).json({ success: false, message: 'Keine Datei empfangen.' });
  }
  const text = String(req.body?.text ?? '').trim();
  const authorName = String(req.body?.authorName || req.user?.name || 'Zentrale').trim();
  const kind = String(req.body?.kind || '').trim();
  try {
    const part = await sendOutgoingSavedFile(ticket.waId, {
      filePath: req.file.path,
      mime: req.file.mimetype,
      name: req.file.originalname || req.file.filename,
      kind,
      text
    });
    const message = { ...part, authorName };
    let next = {
      ...ticket,
      messages: [...(Array.isArray(ticket.messages) ? ticket.messages : []), message]
    };
    try {
      const state = await appendOutgoingMessage(ticket.id, message, { mitarbeiterName: authorName });
      next = findTicketInState(state, ticket.id) || findWhatsAppTicket(ticket.id) || next;
    } catch (saveErr) {
      console.warn('[whatsapp] send-save', saveErr?.message || saveErr);
    }
    try {
      emitInboxTicket(req.app.get('io'), next);
    } catch (emitErr) {
      console.warn('[whatsapp] send-emit', emitErr?.message || emitErr);
    }
    return res.json({ success: true, ticket: ticketSendPayload(next) });
  } catch (err) {
    return res.status(err?.status === 400 ? 400 : 502).json({
      success: false,
      message: err?.detail || 'WhatsApp-Datei konnte nicht gesendet werden.'
    });
  }
}

export async function deleteWhatsAppMessageHandler(req, res) {
  if (!(await requireTicketingAccess(req, res))) return;
  const ticket = findWhatsAppTicket(req.params.id);
  if (!(await requireInboxTicketAccess(req, res, ticket))) return;
  const messageId = String(req.body?.messageId || req.params.messageId || '').trim();
  const message = (ticket.messages || []).find((m) => m.id === messageId);
  if (!message) return res.status(404).json({ success: false, message: 'Nachricht nicht gefunden.' });
  if (message.from !== 'agent') {
    return res.status(400).json({ success: false, message: 'Nur eigene Nachrichten können gelöscht werden.' });
  }
  if (messageId.startsWith('wamid.')) {
    await deleteCloudMessage(messageId);
  }
  const state = await deleteStoredMessage(ticket.id, messageId);
  const next = findTicketInState(state, ticket.id) || { ...ticket, messages: (ticket.messages || []).filter((m) => m.id !== messageId) };
  emitInboxTicket(req.app.get('io'), next);
  return res.json({ success: true, ticket: next });
}

export async function uploadTicketDocumentHandler(req, res) {
  if (!(await requireTicketingAccess(req, res))) return;
  const ticket = findWhatsAppTicket(req.params.id);
  if (!(await requireInboxTicketAccess(req, res, ticket))) return;
  if (!req.file?.filename) {
    return res.status(400).json({ success: false, message: 'Keine Datei empfangen.' });
  }
  const uploadedBy = String(req.body?.uploadedBy || req.user?.name || '').trim();
  const state = await addTicketDokument(ticket.id, {
    filename: req.file.filename,
    mime: req.file.mimetype,
    originalName: req.file.originalname || req.file.filename,
    uploadedBy
  });
  const next = findTicketInState(state, ticket.id) || findWhatsAppTicket(ticket.id);
  if (!next) return res.status(404).json({ success: false, message: 'Chat nicht gefunden.' });
  emitInboxTicket(req.app.get('io'), next);
  return res.json({ success: true, ticket: next });
}

export async function deleteTicketDocumentHandler(req, res) {
  if (!(await requireTicketingManager(req, res))) return;
  const ticket = findWhatsAppTicket(req.params.id);
  if (!(await requireInboxTicketAccess(req, res, ticket))) return;
  const src = String(req.body?.src || req.query?.src || '').trim();
  const id = String(req.body?.id || req.query?.id || '').trim();
  if (!src && !id) {
    return res.status(400).json({ success: false, message: 'Dokument fehlt.' });
  }
  const state = await removeTicketDokument(ticket.id, { src, id });
  const next = findTicketInState(state, ticket.id) || findWhatsAppTicket(ticket.id);
  if (!next) return res.status(404).json({ success: false, message: 'Chat nicht gefunden.' });
  emitInboxTicket(req.app.get('io'), next);
  return res.json({ success: true, ticket: next });
}

export async function patchWhatsAppTicketHandler(req, res) {
  if (!(await requireTicketingAccess(req, res))) return;
  const current = findWhatsAppTicket(req.params.id);
  if (!(await requireInboxTicketAccess(req, res, current))) return;
  const body = { ...(req.body || {}) };
  delete body.inboxGroup;
  const prevStatus = String(current?.ticketStatus || '').trim();
  const state = await patchWhatsAppTicket(req.params.id, body);
  let ticket = (state?.tickets || []).find((t) => t.id === req.params.id);
  if (!ticket) return res.status(404).json({ success: false, message: 'Chat nicht gefunden.' });
  if (body.ticketStatus != null) {
    ticket = await sendStatusAutoMessage(ticket, prevStatus) || ticket;
  }
  emitInboxTicket(req.app.get('io'), ticket);
  return res.json({ success: true, ticket });
}

export async function deleteWhatsAppTicketHandler(req, res) {
  if (!(await requireTicketingAccess(req, res))) return;
  const current = findWhatsAppTicket(req.params.id);
  if (!(await requireInboxTicketAccess(req, res, current))) return;
  await deleteWhatsAppTicket(req.params.id);
  req.app.get('io')?.emit('whatsapp:deleted', { id: req.params.id });
  return res.json({ success: true });
}

export async function getInboxGroupsHandler(req, res) {
  if (!(await requireTicketingAccess(req, res))) return;
  const user = await loadTicketingUser(req);
  const payload = presentInboxGroups(user);
  const roles = user ? userRoles(user) : [];
  const manager = user && (roles.some(isAdminRole) || roles.some(isTeamleiterSocialMediaRole));
  return res.json({
    success: true,
    ...payload,
    staff: manager ? await listTicketingStaff() : []
  });
}

export async function saveInboxGroupsHandler(req, res) {
  if (!(await requireTicketingManager(req, res))) return;
  const { config, error } = saveInboxGroups(req.body || {});
  if (error) return res.status(400).json({ success: false, message: error });
  const user = await loadTicketingUser(req);
  return res.json({
    success: true,
    ...presentInboxGroups(user, config),
    staff: await listTicketingStaff()
  });
}

export async function getAutoQuestionFlowHandler(req, res) {
  if (!(await requireTicketingAccess(req, res))) return;
  return res.json({ success: true, flow: loadAutoQuestionFlow() });
}

export async function saveAutoQuestionFlowHandler(req, res) {
  const user = await loadTicketingUser(req);
  if (!canManageAutoAbfrage(user)) {
    return res.status(403).json({ success: false, message: 'Kein Zugriff auf Automatisierte Abfrage.' });
  }
  const { flow, error } = saveAutoQuestionFlow(req.body?.flow || req.body || {});
  if (error) return res.status(400).json({ success: false, message: error });
  return res.json({ success: true, flow });
}

export async function getTicketQuestionConfigHandler(req, res) {
  if (!(await requireTicketingAccess(req, res))) return;
  const { config, empty } = loadTicketQuestionConfig();
  return res.json({ success: true, config, empty });
}

export async function saveTicketQuestionConfigHandler(req, res) {
  if (!(await requireTicketingManager(req, res))) return;
  const config = saveTicketQuestionConfig(req.body?.config || req.body || {});
  req.app.get('io')?.emit('ticketing:ticket-fields', { config });
  return res.json({ success: true, config });
}
