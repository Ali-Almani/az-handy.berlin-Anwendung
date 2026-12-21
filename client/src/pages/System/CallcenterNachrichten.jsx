import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  SOCIAL_CHANNELS,
  NACHRICHTEN_FILIALE_GROUPS,
  BERLIN_RUECKRUF_SHOP,
  KEIN_VERKAUF_LABEL,
  KUNDENRUECKMELDUNG_TAB,
  isAgedStaffReplyTicket,
  isKeinVerkaufTicket,
  inboxReadTabForTicket,
  QUESTION_CHAT_LOCALES,
  formFromLead,
  appendLeadEditLog,
  leadFieldChange,
  lastMessageAt,
  berlinCalendarDate,
  loadInboxNotiz,
  customQuestions,
  loadQuestionConfig,
  localizedTemplateQuestions,
  saveQuestionConfig,
  visibleQuestionOrder,
  migrateLeadTicketStatus,
  normalizeSocialChannel,
  isNachrichtenArchiveChoice,
  NACHRICHTEN_KEIN_VERKAUF,
  filledMarketingNotiz,
  QUESTION_FIELD_TYPES,
  questionDropdownOptions,
  LEAD_O2_OPTIONS,
  LEAD_ANGEBOT_OPTIONS,
  filterAngebotMentions,
  mentionAt,
  questionChatLocale,
  saveInboxNotiz,
  shopAssignsTicket,
  shopOptionLabel,
  shopOptionsForNachrichten,
  normalizeNachrichtShop,
  filialeGroupChannelId,
  filialeGroupByChannel,
  filialeGroupForShop,
  filialeGroupForTicket,
  ticketMatchesNachrichtenChannel,
  sanitizeMitarbeiterName,
  isManualLeadTicket,
  MANUAL_TICKET_CHANNEL,
  MANUAL_TICKET_NAME,
  collectMitarbeiterNames,
  withMitarbeiter,
  rememberMitarbeiter,
  withTicketFilialeChange,
  withFirstMessageAutoReply,
  spracheFromQuestionLocale,
  templateFieldMatchingDraft,
  isLeadArchived,
  isLeadInNeu,
  isLiveWhatsAppTicket,
  mergeWhatsAppTickets,
  withPendingOutgoingMessages,
  displayTicketId,
  isCustomTicketField,
  ticketFormCustomLabel,
  NEW_QUESTION_PLACEHOLDER
} from './callcenterLeadData';
import { syncProduktQuestion, ticketProduktNames } from './produktFrageSync';
import LeadFragenForm, { AngebotLinksEditor } from './LeadFragenForm';
import {
  getInboxAnweisungApi,
  markInboxAnweisungReadApi,
  saveInboxAnweisungApi,
  translateInboxTextApi
} from '../../services/vorvertrag.service';
import {
  deleteWhatsAppMessageApi,
  deleteWhatsAppTicketApi,
  getWhatsAppTicketApi,
  getWhatsAppTicketMessagesApi,
  patchWhatsAppTicketApi,
  sendWhatsAppMediaFileApi,
  sendWhatsAppMessageApi
} from '../../services/whatsapp.service';
import { getSocket } from '../../services/socket';
import './System.scss';
import './CallcenterNachrichten.scss';

function formatListTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay =
    d.getDate() === now.getDate() &&
    d.getMonth() === now.getMonth() &&
    d.getFullYear() === now.getFullYear();
  if (sameDay) {
    return d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  }
  return d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' });
}

const MAX_MESSAGE_IMAGES = 6;
const MAX_WHATSAPP_FILE_BYTES = 100 * 1024 * 1024;

function revokePendingFile(file) {
  const src = String(file?.src || '');
  if (src.startsWith('blob:')) {
    try {
      URL.revokeObjectURL(src);
    } catch {
      /* ignore */
    }
  }
}

function clearPendingFiles(setter) {
  setter((prev) => {
    (prev || []).forEach(revokePendingFile);
    return [];
  });
}

function publicMediaSrc(src) {
  const s = String(src || '').trim();
  if (!s) return '';
  const prefix = '/uploads/whatsapp/';
  if (s.startsWith(prefix)) return `/api/whatsapp/files/${s.slice(prefix.length)}`;
  return s;
}

function thumbMediaSrc(src) {
  const full = publicMediaSrc(src);
  if (!full.startsWith('/api/whatsapp/files/')) return full;
  return `${full}${full.includes('?') ? '&' : '?'}thumb=1`;
}

function messageImages(message) {
  if (Array.isArray(message?.images)) {
    return message.images
      .map((img) => (img ? { ...img, src: publicMediaSrc(img.src) } : img))
      .filter((img) => img && img.src);
  }
  if (message?.image) return [{ id: `${message.id}-img`, src: publicMediaSrc(message.image) }];
  return [];
}

function voiceSrc(item) {
  if (!item) return '';
  if (typeof item === 'string') return publicMediaSrc(item);
  return publicMediaSrc(item.src || item.url || '');
}

function messageVoices(message) {
  if (Array.isArray(message?.voices)) {
    return message.voices
      .map((voice, index) => ({
        id: voice?.id || `${message.id}-voice-${index}`,
        src: voiceSrc(voice),
        duration: voice?.duration
      }))
      .filter((voice) => voice.src);
  }
  const direct = voiceSrc(message?.voice) || voiceSrc(message?.audioUrl) || voiceSrc(message?.audio);
  if (direct) {
    return [{ id: `${message.id}-voice`, src: direct, duration: message.duration || message?.voice?.duration }];
  }
  if (Array.isArray(message?.attachments)) {
    return message.attachments
      .filter((item) => {
        const kind = String(item?.type || item?.mimeType || '');
        return (kind === 'audio' || kind === 'voice' || kind.startsWith('audio/')) && voiceSrc(item);
      })
      .map((item, index) => ({
        id: item.id || `${message.id}-voice-${index}`,
        src: voiceSrc(item),
        duration: item.duration
      }));
  }
  return [];
}

function formatVoiceDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function writeWavString(view, offset, string) {
  for (let i = 0; i < string.length; i += 1) view.setUint8(offset + i, string.charCodeAt(i));
}

function floatToWavBlob(samples, sampleRate) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  writeWavString(view, 0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeWavString(view, 8, 'WAVE');
  writeWavString(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeWavString(view, 36, 'data');
  view.setUint32(40, samples.length * 2, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

function downsampleMono(audioBuffer, outRate) {
  const ch0 = audioBuffer.getChannelData(0);
  const ch1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : null;
  const ratio = audioBuffer.sampleRate / outRate;
  const outLen = Math.max(1, Math.floor(ch0.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i += 1) {
    const idx = Math.min(ch0.length - 1, Math.floor(i * ratio));
    out[i] = ch1 ? (ch0[idx] + ch1[idx]) / 2 : ch0[idx];
  }
  return out;
}

function readBlobAsDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Datei konnte nicht gelesen werden.'));
    reader.onload = () => resolve(String(reader.result || ''));
    reader.readAsDataURL(blob);
  });
}

async function blobToVoice(blob, duration, sharedCtx) {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ownCtx = !sharedCtx && Ctx ? new Ctx() : null;
  const ctx = sharedCtx || ownCtx;
  if (!ctx || !blob) throw new Error('Sprachnachrichten werden in diesem Browser nicht unterstützt.');
  try {
    if (ctx.state === 'suspended') await ctx.resume();
    const raw = await blob.arrayBuffer();
    const audioBuf = await ctx.decodeAudioData(raw.slice(0));
    const wav = floatToWavBlob(downsampleMono(audioBuf, 16000), 16000);
    const src = await readBlobAsDataUrl(wav);
    return {
      id: `voice-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      src,
      duration
    };
  } finally {
    if (ownCtx) await ownCtx.close().catch(() => {});
  }
}

function whatsappSendError(err) {
  return String(
    err?.response?.data?.message
    || err?.response?.data?.error?.message
    || err?.message
    || ''
  ).trim() || 'WhatsApp-Nachricht konnte nicht gesendet werden.';
}

function VoicePlayer({ voice }) {
  const audioRef = useRef(null);
  const [playing, setPlaying] = useState(false);
  if (!voice?.src) return null;

  const togglePlay = () => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      el.play().catch(() => setPlaying(false));
      return;
    }
    el.pause();
  };

  return (
    <div className="sz-voice">
      <button
        type="button"
        className="sz-voice-play"
        onClick={togglePlay}
        aria-label={playing ? 'Pausieren' : 'Abspielen'}
        title={playing ? 'Pausieren' : 'Abspielen'}
      >
        <svg viewBox="0 0 24 24" aria-hidden>
          {playing ? (
            <path fill="currentColor" d="M6 5h4v14H6V5zm8 0h4v14h-4V5z" />
          ) : (
            <path fill="currentColor" d="M8 5v14l11-7L8 5z" />
          )}
        </svg>
      </button>
      <span className="sz-voice-wave" aria-hidden />
      {voice.duration ? (
        <span className="sz-voice-duration">{formatVoiceDuration(voice.duration)}</span>
      ) : null}
      <audio
        ref={audioRef}
        src={voice.src}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onEnded={() => setPlaying(false)}
        onPause={() => setPlaying(false)}
      />
    </div>
  );
}

function linkifyText(text) {
  const value = String(text || '');
  const parts = value.split(/(https?:\/\/[^\s]+)/gi);
  return parts.map((part, index) => {
    if (/^https?:\/\//i.test(part)) {
      return (
        <a key={`${part}-${index}`} href={part} target="_blank" rel="noopener noreferrer">
          {part}
        </a>
      );
    }
    return part;
  });
}

function messageFiles(message) {
  return (Array.isArray(message?.files) ? message.files : [])
    .map((file) => (file ? { ...file, src: publicMediaSrc(file.src) } : file))
    .filter((file) => file && file.src);
}

function messageVideos(message) {
  return (Array.isArray(message?.videos) ? message.videos : [])
    .map((video) => (video ? { ...video, src: publicMediaSrc(video.src) } : video))
    .filter((video) => video && video.src);
}

function videoSourceType(video) {
  const mime = String(video?.mime || '').split(';')[0].trim().toLowerCase();
  if (mime.startsWith('video/')) return mime;
  const src = String(video?.src || '').toLowerCase();
  if (src.includes('.3gp')) return 'video/3gpp';
  return 'video/mp4';
}

function messagePreview(message) {
  const text = String(message?.text || '').trim();
  if (text) return text;
  if (messageVoices(message).length || message?.hasVoice) return 'Sprachnachricht';
  if (messageVideos(message).length || message?.hasVideos) return 'Video';
  if (messageFiles(message).length || message?.hasFiles) {
    return messageFiles(message)[0]?.name || 'PDF';
  }
  const count = messageImages(message).length;
  if (count > 1) return `${count} Bilder`;
  if (count === 1 || message?.hasImages) return 'Bild';
  return '—';
}

const AGENT_CHAT_NAME = 'AZ Handy Berlin';
const TYPING_STORAGE_KEY = 'az-callcenter-typing';
const TYPING_MS = 2600;

function readTypingMap() {
  try {
    const parsed = JSON.parse(localStorage.getItem(TYPING_STORAGE_KEY) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function setTicketTyping(ticketId, side, active) {
  if (!ticketId) return;
  const map = readTypingMap();
  const cur = { ...(map[ticketId] || {}) };
  if (active) cur[side] = Date.now() + TYPING_MS;
  else delete cur[side];
  if (!cur.agent && !cur.customer) delete map[ticketId];
  else map[ticketId] = cur;
  try {
    localStorage.setItem(TYPING_STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* Quota / privater Modus */
  }
}

function ticketTyping(ticketId, side) {
  const until = Number(readTypingMap()[ticketId]?.[side] || 0);
  return until > Date.now();
}

function TypingDots() {
  return (
    <span className="sz-typing-dots" aria-hidden>
      <span />
      <span />
      <span />
    </span>
  );
}

function readImageFile(file) {
  return new Promise((resolve, reject) => {
    if (!file || !String(file.type || '').startsWith('image/')) {
      reject(new Error('Nur Bilder sind erlaubt.'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Bild konnte nicht gelesen werden.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Bild konnte nicht gelesen werden.'));
      img.onload = () => {
        const max = 1280;
        let width = img.width;
        let height = img.height;
        if (width > max || height > max) {
          const scale = max / Math.max(width, height);
          width = Math.round(width * scale);
          height = Math.round(height * scale);
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        canvas.getContext('2d')?.drawImage(img, 0, 0, width, height);
        resolve({
          id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          src: canvas.toDataURL('image/jpeg', 0.72)
        });
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

function formatChatTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('de-DE', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
}

const RUECK_STADT_OPTIONS = ['Berlin', 'außerhalb Berlin'];
const RUECK_DATUM_OPTIONS = [
  { id: 'heute', label: 'Heute', test: (days) => days === 0 },
  { id: '1-3', label: '1–3 Tage', test: (days) => days >= 1 && days <= 3 },
  { id: '4-7', label: '4–7 Tage', test: (days) => days >= 4 && days <= 7 },
  { id: '8-14', label: '8–14 Tage', test: (days) => days >= 8 && days <= 14 },
  { id: '15+', label: '15+ Tage', test: (days) => days >= 15 }
];

function rueckStadtBucket(stadt) {
  return String(stadt || '').trim().toLowerCase() === 'berlin' ? 'Berlin' : 'außerhalb Berlin';
}

function rueckReferenceAt(ticket) {
  const messages = Array.isArray(ticket?.messages) ? ticket.messages : [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message?.from === 'agent' || message?.from === 'customer') return message.at || '';
  }
  return lastMessageAt(ticket);
}

function berlinDayIndex(date) {
  const [year, month, day] = berlinCalendarDate(date).split('-').map(Number);
  if (!year || !month || !day) return null;
  return Math.floor(Date.UTC(year, month - 1, day) / 86400000);
}

function rueckDatumBucket(ticket, now) {
  const at = Date.parse(rueckReferenceAt(ticket) || '');
  if (!Number.isFinite(at)) return '';
  const days = berlinDayIndex(now) - berlinDayIndex(new Date(at));
  if (!Number.isFinite(days) || days < 0) return '';
  return RUECK_DATUM_OPTIONS.find((option) => option.test(days))?.id || '';
}

function rueckMatchesFilter(ticket, filter, skip, now) {
  if (skip !== 'o2Kunde' && filter.o2Kunde && String(ticket.o2Kunde || '').trim() !== filter.o2Kunde) return false;
  if (skip !== 'stadt' && filter.stadt && rueckStadtBucket(ticket.stadt) !== filter.stadt) return false;
  if (skip !== 'angebot' && filter.angebot && String(ticket.angebot || '').trim() !== filter.angebot) return false;
  if (skip !== 'datum' && filter.datum && rueckDatumBucket(ticket, now) !== filter.datum) return false;
  return true;
}

function withRueckCount(label, count) {
  return `${label} (${count})`;
}

function isPhoneAutoLabel(label) {
  const s = String(label || '').trim().toLowerCase();
  return s.includes('telefonnummer')
    || s.includes('phone number')
    || (/رقم/.test(s) && /هاتف/.test(s));
}

function isBareTelefonnummerLabel(label) {
  const s = String(label || '').trim().toLowerCase().replace(/\?+$/, '');
  return s === 'telefonnummer' || s === 'phone number';
}

function phoneAutoRank(label) {
  const s = String(label || '').trim().toLowerCase();
  if (s === 'telefonnummer' || s === 'phone number') return 0;
  if (s.includes('kunden')) return 1;
  return 2;
}

function isYesNoValue(value) {
  const s = String(value || '').trim().toLowerCase();
  return s === 'ja' || s === 'nein' || s === 'yes' || s === 'no' || s === 'نعم' || s === 'لا';
}

function AutoPhoneField({ id, label, value, onCommit }) {
  const [draft, setDraft] = useState(value || '');
  useEffect(() => {
    setDraft(value || '');
  }, [value]);
  if (isYesNoValue(value)) {
    return (
      <div className="form-group sz-qfield">
        <label htmlFor={id} className="sz-qfield__label">{label}</label>
        <select
          id={id}
          className="form-input"
          value={draft || value}
          aria-label={label}
          onChange={(ev) => {
            setDraft(ev.target.value);
            onCommit(ev.target.value);
          }}
        >
          <option value="Ja">Ja</option>
          <option value="Nein">Nein</option>
        </select>
      </div>
    );
  }
  return (
    <div className="form-group sz-qfield">
      <label htmlFor={id} className="sz-qfield__label">{label}</label>
      <input
        id={id}
        className="form-input"
        type="tel"
        inputMode="tel"
        value={draft}
        aria-label={label}
        onChange={(ev) => setDraft(ev.target.value)}
        onBlur={() => {
          if (draft !== (value || '')) onCommit(draft);
        }}
      />
    </div>
  );
}

function isGelesenInboxTicket(ticket, now) {
  return !isManualLeadTicket(ticket)
    && !isLeadArchived(ticket)
    && !ticket?.unread
    && !isKeinVerkaufTicket(ticket, now)
    && !isAgedStaffReplyTicket(ticket, now);
}

function InboxFacetFilters({ filter, onChange, o2Options, angebotOptions, counts }) {
  const setField = (key) => (ev) => onChange((prev) => ({ ...prev, [key]: ev.target.value }));
  return (
    <div className="sz-rueck-filters">
      <label className="sz-rueck-filter">
        <span className="visually-hidden">O2 Kunde</span>
        <select
          className="form-input sz-rueck-filter__select"
          value={filter.o2Kunde}
          aria-label="O2 Kunde"
          onChange={setField('o2Kunde')}
        >
          <option value="">O2 Kunde</option>
          {o2Options.map((option) => (
            <option key={option} value={option}>
              {withRueckCount(option, counts.o2Kunde.get(option) || 0)}
            </option>
          ))}
        </select>
      </label>
      <label className="sz-rueck-filter">
        <span className="visually-hidden">Stadt</span>
        <select
          className="form-input sz-rueck-filter__select"
          value={filter.stadt}
          aria-label="Stadt"
          onChange={setField('stadt')}
        >
          <option value="">Stadt</option>
          {RUECK_STADT_OPTIONS.map((option) => (
            <option key={option} value={option}>
              {withRueckCount(option, counts.stadt.get(option) || 0)}
            </option>
          ))}
        </select>
      </label>
      <label className="sz-rueck-filter">
        <span className="visually-hidden">Angebote</span>
        <select
          className="form-input sz-rueck-filter__select"
          value={filter.angebot}
          aria-label="Angebote"
          onChange={setField('angebot')}
        >
          <option value="">Angebote</option>
          {angebotOptions.map((option) => (
            <option key={option} value={option}>
              {withRueckCount(option, counts.angebot.get(option) || 0)}
            </option>
          ))}
        </select>
      </label>
      <label className="sz-rueck-filter">
        <span className="visually-hidden">Datum</span>
        <select
          className="form-input sz-rueck-filter__select"
          value={filter.datum}
          aria-label="Datum"
          onChange={setField('datum')}
        >
          <option value="">Datum</option>
          {RUECK_DATUM_OPTIONS.map((option) => (
            <option key={option.id} value={option.id}>
              {withRueckCount(option.label, counts.datum.get(option.id) || 0)}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

function ticketMatchesChannel(ticket, channel, now) {
  return ticketMatchesNachrichtenChannel(ticket, channel, now);
}

function ticketMatchesInboxSearch(ticket, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  const hay = [
    ticket?.id,
    ticket?.ticketNr,
    displayTicketId(ticket),
    ticket?.customerName,
    ticket?.handle,
    ticket?.rufnummer,
    ticket?.waId,
    ticket?.angebot,
    ...(Array.isArray(ticket?.messages) ? ticket.messages : []).map((message) => (
      message.text || (messageVoices(message).length ? 'Sprachnachricht' : '')
    ))
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  if (hay.includes(q)) return true;
  const qDigits = q.replace(/\D/g, '');
  if (qDigits.length >= 4) {
    const nums = [ticket?.rufnummer, ticket?.handle, ticket?.waId, ticket?.id, displayTicketId(ticket)]
      .map((value) => String(value || '').replace(/\D/g, ''))
      .filter(Boolean)
      .join(' ');
    if (nums.includes(qDigits)) return true;
  }
  return false;
}

function ChannelIcon({ channel }) {
  const id = normalizeSocialChannel(channel);
  if (id === MANUAL_TICKET_CHANNEL) {
    return (
      <svg className="sz-channel-icon" viewBox="0 0 24 24" aria-hidden>
        <path
          fill="currentColor"
          d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8l-6-6zm1 7V3.5L19.5 9H15zM8 12h8v1.5H8V12zm0 3h8v1.5H8V15zm0 3h5V19.5H8V18z"
        />
      </svg>
    );
  }
  if (id === 'whatsapp') {
    return (
      <svg className="sz-channel-icon" viewBox="0 0 24 24" aria-hidden>
        <path
          fill="currentColor"
          d="M19.05 4.91A9.82 9.82 0 0012.04 2C6.55 2 2.08 6.46 2.08 11.94c0 1.76.46 3.48 1.34 5L2 22l5.2-1.36a9.9 9.9 0 004.84 1.23h.01c5.49 0 9.96-4.46 9.96-9.94a9.86 9.86 0 00-2.96-7.02zm-7 15.24h-.01a8.23 8.23 0 01-4.19-1.15l-.3-.18-3.08.81.82-3-.2-.31a8.2 8.2 0 01-1.26-4.38c0-4.54 3.7-8.24 8.25-8.24 2.2 0 4.27.86 5.82 2.42a8.18 8.18 0 012.42 5.83c0 4.55-3.7 8.24-8.24 8.24zm4.52-6.16c-.25-.12-1.47-.72-1.7-.81-.23-.08-.4-.12-.56.12-.17.25-.64.8-.79.97-.14.17-.3.19-.55.06-.25-.12-1.05-.39-2-1.23-.74-.66-1.24-1.47-1.38-1.72-.14-.25-.02-.38.11-.51.11-.11.25-.3.37-.44.12-.15.17-.25.25-.41.08-.17.04-.31-.02-.44-.06-.12-.56-1.34-.76-1.84-.2-.48-.4-.42-.56-.42h-.48c-.17 0-.44.06-.67.31-.23.25-.88.86-.88 2.09 0 1.24.9 2.43 1.03 2.6.12.17 1.78 2.72 4.3 3.81.6.26 1.07.41 1.44.53.6.19 1.15.16 1.58.1.48-.07 1.47-.6 1.67-1.18.21-.58.21-1.07.14-1.18-.06-.1-.23-.17-.48-.29z"
        />
      </svg>
    );
  }
  if (id === 'facebook') {
    return (
      <svg className="sz-channel-icon" viewBox="0 0 24 24" aria-hidden>
        <path
          fill="currentColor"
          d="M14 8h3V4.5h-3c-2.5 0-4.5 2-4.5 4.5v2H7v3.5h2.5V21H13v-6.5h2.7l.6-3.5H13V9c0-.6.4-1 1-1z"
        />
      </svg>
    );
  }
  if (id === 'instagram') {
    return (
      <svg className="sz-channel-icon" viewBox="0 0 24 24" aria-hidden>
        <path
          fill="currentColor"
          d="M7 2h10a5 5 0 015 5v10a5 5 0 01-5 5H7a5 5 0 01-5-5V7a5 5 0 015-5zm10 2H7a3 3 0 00-3 3v10a3 3 0 003 3h10a3 3 0 003-3V7a3 3 0 00-3-3zm-5 3.5A4.5 4.5 0 1112 16a4.5 4.5 0 010-9zm0 2A2.5 2.5 0 1014.5 12 2.5 2.5 0 0012 7.5zM17.5 6a1 1 0 11-1 1 1 1 0 011-1z"
        />
      </svg>
    );
  }
  return (
    <svg className="sz-channel-icon" viewBox="0 0 24 24" aria-hidden>
      <path
        fill="currentColor"
        d="M14.5 3.5v11.1a3.4 3.4 0 11-2.9-3.35V8.2c1.9.4 3.5 1.5 4.5 3.1V6.4c1 .5 1.9 1.2 2.6 2.1V3.5h-4.2zM9.2 14.6a3.4 3.4 0 11-3.4-3.4 3.4 3.4 0 013.4 3.4z"
      />
    </svg>
  );
}

function StatusShopSelect({ id, shop, ticketStatus, shops, onChange, ariaLabel, disabled = false }) {
  const status = migrateLeadTicketStatus(ticketStatus);
  const value = isNachrichtenArchiveChoice(status) ? status : normalizeNachrichtShop(shop);
  const options = value && !shops.includes(value) ? [...shops, value] : shops;
  return (
    <select
      id={id}
      className="form-input vorvertrag-ticket-row__status-select"
      value={value}
      onChange={(ev) => onChange?.(ev.target.value)}
      onClick={(ev) => ev.stopPropagation()}
      aria-label={ariaLabel || 'Filiale wählen'}
      disabled={disabled}
      title={disabled ? 'Zuerst Sprache, Rufnummer, O2 Kunde und Produkt wählen.' : undefined}
    >
      <option value="" />
      {options.map((opt) => (
        <option key={opt} value={opt}>
          {isNachrichtenArchiveChoice(opt) ? opt : shopOptionLabel(opt)}
        </option>
      ))}
    </select>
  );
}

const CallcenterNachrichten = ({
  agentName,
  tickets,
  onTicketsChange,
  openTicketId,
  onStatusApplied,
  onOpened,
  canEditFragen = true,
  canSeeAlissarFragen = false,
  canAssignAlissarFragen = false,
  canSeeAnweisung = true,
  canWriteAnweisung = false,
  onAnweisungUnreadChange,
  canOpenOffen = false,
  canOpenArchiv = false,
  offenCount = 0,
  archivCount = 0,
  berlinCount = 0,
  onOpenOffen,
  onOpenBerlin,
  onOpenArchiv,
  onOpenTicket,
  inboxTab = 'ungelesen',
  onInboxTabChange,
  questionConfig: questionConfigProp,
  onQuestionConfigChange
}) => {
  const nachrichtShops = useMemo(() => shopOptionsForNachrichten(), []);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [channel, setChannel] = useState('whatsapp');
  const [readTab, setReadTabState] = useState(() => (
    inboxTab === 'gelesen'
      ? 'gelesen'
      : inboxTab === KUNDENRUECKMELDUNG_TAB
        ? KUNDENRUECKMELDUNG_TAB
        : 'ungelesen'
  ));
  const setReadTab = (tab) => {
    setReadTabState(tab);
    if (tab === KUNDENRUECKMELDUNG_TAB) setChannel('whatsapp');
    if (tab === 'ungelesen' || tab === 'gelesen' || tab === KUNDENRUECKMELDUNG_TAB) {
      onInboxTabChange?.(tab);
    }
  };
  const [rueckFilter, setRueckFilter] = useState({ o2Kunde: '', stadt: '', angebot: '', datum: '' });
  const [gelesenFilter, setGelesenFilter] = useState({ o2Kunde: '', stadt: '', angebot: '', datum: '' });
  const [inboxNotiz, setInboxNotiz] = useState(() => loadInboxNotiz());
  const [inboxAnweisung, setInboxAnweisung] = useState('');
  const [anweisungUnread, setAnweisungUnread] = useState(false);
  const [anweisungBanner, setAnweisungBanner] = useState(false);
  const [search, setSearch] = useState('');
  const [activeId, setActiveId] = useState(null);
  const [draft, setDraft] = useState('');
  const [pendingImages, setPendingImages] = useState([]);
  const [pendingFiles, setPendingFiles] = useState([]);
  const [pendingVoice, setPendingVoice] = useState(null);
  const [recording, setRecording] = useState(false);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [recordSecs, setRecordSecs] = useState(0);
  const [mobileShowChat, setMobileShowChat] = useState(false);
  const [mobileSide, setMobileSide] = useState('');
  const [chatMenuOpen, setChatMenuOpen] = useState(false);
  const [mobileSheet, setMobileSheet] = useState('');
  const [keinVerkaufNeedsNotiz, setKeinVerkaufNeedsNotiz] = useState(false);
  const [filialeHint, setFilialeHint] = useState('');
  const [lightboxSrc, setLightboxSrc] = useState('');
  const [localQuestionConfig, setLocalQuestionConfig] = useState(() => loadQuestionConfig());
  const questionConfig = questionConfigProp ?? localQuestionConfig;
  const setQuestionConfig = onQuestionConfigChange || setLocalQuestionConfig;
  const [templateEditing, setTemplateEditing] = useState(false);
  const [chipEditing, setChipEditing] = useState(false);
  const [fragenOpen, setFragenOpen] = useState(false);
  const [chipType, setChipType] = useState('text');
  const [chipAlissarOnly, setChipAlissarOnly] = useState(false);
  const [cursorAt, setCursorAt] = useState(0);
  const [mentionHi, setMentionHi] = useState(0);
  const [translatingId, setTranslatingId] = useState(null);
  const [translateErrorId, setTranslateErrorId] = useState(null);
  const [translateErrorText, setTranslateErrorText] = useState('');
  const [draftPrev, setDraftPrev] = useState('');
  const [draftSelection, setDraftSelection] = useState(null);
  const [draftTranslateError, setDraftTranslateError] = useState('');
  const [typingTick, setTypingTick] = useState(0);
  const [showOldestScroll, setShowOldestScroll] = useState(false);
  const agentTypingTimer = useRef(null);
  const customerTypingTimer = useRef(null);
  const readTabsRef = useRef(null);
  const ticketListRef = useRef(null);
  const threadRef = useRef(null);
  const composerRef = useRef(null);
  const imageInputRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const recordChunksRef = useRef([]);
  const recordTimerRef = useRef(null);
  const recordSecsRef = useRef(0);
  const ignoreRecordRef = useRef(false);
  const audioCtxRef = useRef(null);
  const draftRef = useRef('');
  const sendTextRef = useRef(() => false);
  const sendBusyRef = useRef(false);
  draftRef.current = draft;
  const resetComposerHeight = () => {
    const el = composerRef.current;
    if (el) el.style.height = '';
  };
  const anweisungSkipSave = useRef(true);
  const anweisungDirty = useRef(false);
  const waPatchTimer = useRef(null);
  const onAnweisungUnreadRef = useRef(onAnweisungUnreadChange);
  onAnweisungUnreadRef.current = onAnweisungUnreadChange;
  const list = tickets || [];

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return list
      .filter((t) => {
        if (isManualLeadTicket(t)) return false;
        if (isLeadArchived(t)) return false;
        if (readTab === 'notiz' || readTab === 'anweisung') return false;
        if (readTab === KUNDENRUECKMELDUNG_TAB) {
          if (!(isKeinVerkaufTicket(t, nowTick) || t.id === activeId)) return false;
          const whatsapp = normalizeSocialChannel(t.channel) === 'whatsapp' || isLiveWhatsAppTicket(t);
          if (!whatsapp && t.id !== activeId) return false;
          if (q && !ticketMatchesInboxSearch(t, q) && t.id !== activeId) return false;
          if (t.id !== activeId && !rueckMatchesFilter(t, rueckFilter, '', new Date(nowTick))) return false;
          return true;
        }
        if (q) {
          if (!ticketMatchesInboxSearch(t, q)) return false;
          if (readTab === 'gelesen' && t.id !== activeId && !rueckMatchesFilter(t, gelesenFilter, '', new Date(nowTick))) return false;
          return true;
        }
        if (!ticketMatchesChannel(t, channel, nowTick)) return false;
        if (readTab === 'ungelesen') return Boolean(t.unread) || t.id === activeId;
        if (readTab === 'gelesen') {
          if (t.id === activeId) return true;
          if (!isGelesenInboxTicket(t, nowTick)) return false;
          return rueckMatchesFilter(t, gelesenFilter, '', new Date(nowTick));
        }
        return !t.unread;
      })
      .sort((a, b) => String(lastMessageAt(b)).localeCompare(String(lastMessageAt(a))));
  }, [list, channel, readTab, search, activeId, nowTick, rueckFilter, gelesenFilter]);

  const active = list.find((t) => t.id === activeId) || null;
  const agentTyping = Boolean(activeId && ticketTyping(activeId, 'agent'));
  const customerTyping = Boolean(activeId && ticketTyping(activeId, 'customer'));
  const answers = useMemo(() => {
    if (!active) return null;
    const base = formFromLead(active);
    customQuestions(questionConfig).forEach((item) => {
      if (!ticketFormCustomLabel(questionConfig, item.id)) return;
      base[item.id] = active[item.id] || active.customAnswers?.[item.id] || '';
    });
    return base;
  }, [active, questionConfig]);
  const marketingNotizRequired = keinVerkaufNeedsNotiz
    || migrateLeadTicketStatus(active?.ticketStatus) === NACHRICHTEN_KEIN_VERKAUF;
  const showNotiz = readTab === 'notiz';
  const showAnweisung = canSeeAnweisung && readTab === 'anweisung';
  const showNotePane = showNotiz || showAnweisung;
  const chatLocale = questionChatLocale(active?.sprache);
  const composerRtl = chatLocale === 'ar' || /[\u0600-\u06FF]/.test(draft);

  useEffect(() => {
    const bar = readTabsRef.current;
    const el = bar?.querySelector('.sz-read-tab--active');
    if (!bar || !el) return;
    const left = el.offsetLeft;
    const right = left + el.offsetWidth;
    if (left < bar.scrollLeft) {
      bar.scrollTo({ left: Math.max(0, left - 12), behavior: 'smooth' });
    } else if (right > bar.scrollLeft + bar.clientWidth) {
      bar.scrollTo({ left: right - bar.clientWidth + 12, behavior: 'smooth' });
    }
  }, [readTab]);

  const inboxListTab = readTab === 'ungelesen' || readTab === 'gelesen' || readTab === KUNDENRUECKMELDUNG_TAB;

  useEffect(() => {
    const list = ticketListRef.current;
    if (!list || !inboxListTab) {
      setShowOldestScroll(false);
      return undefined;
    }
    const sync = () => {
      const last = list.querySelector('.sz-ticket-item:last-child');
      if (!last) {
        setShowOldestScroll(false);
        return;
      }
      const listRect = list.getBoundingClientRect();
      const lastRect = last.getBoundingClientRect();
      const hidden = lastRect.bottom > listRect.bottom + 8 || lastRect.bottom > window.innerHeight + 8;
      setShowOldestScroll(hidden);
    };
    const frame = window.requestAnimationFrame(sync);
    list.addEventListener('scroll', sync, { passive: true });
    window.addEventListener('scroll', sync, { passive: true });
    window.addEventListener('resize', sync);
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(sync) : null;
    observer?.observe(list);
    return () => {
      window.cancelAnimationFrame(frame);
      list.removeEventListener('scroll', sync);
      window.removeEventListener('scroll', sync);
      window.removeEventListener('resize', sync);
      observer?.disconnect();
    };
  }, [inboxListTab, filtered.length, search, channel, readTab]);

  const scrollToOldestTicket = () => {
    const list = ticketListRef.current;
    if (!list) return;
    const last = list.querySelector('.sz-ticket-item:last-child');
    if (list.scrollHeight - list.clientHeight > 8) {
      list.scrollTo({ top: list.scrollHeight, behavior: 'smooth' });
      return;
    }
    last?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  };

  useEffect(() => {
    setDraftPrev('');
    setDraftTranslateError('');
    setKeinVerkaufNeedsNotiz(false);
    setFilialeHint('');
  }, [activeId]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowTick(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const templateQuestions = useMemo(
    () => localizedTemplateQuestions(chatLocale, questionConfig),
    [chatLocale, questionConfig]
  );
  const sendQuestions = useMemo(
    () => templateQuestions.filter((q) => q.audience !== 'alissar' || canSeeAlissarFragen),
    [templateQuestions, canSeeAlissarFragen]
  );
  const mitarbeiterLabel = sanitizeMitarbeiterName(agentName)
    || collectMitarbeiterNames(active)[0]
    || '—';
  const isManualTicket = isManualLeadTicket(active);
  const filialeReady = ['sprache', 'rufnummer', 'o2Kunde', 'angebot'].every((field) =>
    String(active?.[field] || '').trim()
  );

  useEffect(() => {
    saveInboxNotiz(inboxNotiz);
  }, [inboxNotiz]);

  const loadAnweisung = useCallback(async () => {
    if (!canSeeAnweisung || anweisungDirty.current) return;
    try {
      const res = await getInboxAnweisungApi();
      anweisungSkipSave.current = true;
      setInboxAnweisung(String(res?.text ?? ''));
      const unread = Boolean(res?.unread);
      setAnweisungUnread(unread);
      onAnweisungUnreadRef.current?.(unread);
    } catch {
      /* offline / kein Zugriff */
    }
  }, [canSeeAnweisung]);

  const markAnweisungRead = useCallback(async () => {
    if (!canSeeAnweisung || canWriteAnweisung) return;
    setAnweisungUnread(false);
    onAnweisungUnreadRef.current?.(false);
    try {
      await markInboxAnweisungReadApi();
    } catch {
      /* Netz */
    }
  }, [canSeeAnweisung, canWriteAnweisung]);

  const openAnweisungTab = useCallback(() => {
    if (!canSeeAnweisung) return;
    const hadUnread = anweisungUnread;
    setReadTab('anweisung');
    setMobileShowChat(false);
    if (hadUnread) setAnweisungBanner(true);
    markAnweisungRead().finally(() => {
      loadAnweisung();
    });
  }, [canSeeAnweisung, anweisungUnread, loadAnweisung, markAnweisungRead]);

  const openMobileNotiz = () => {
    setChatMenuOpen(false);
    setMobileSheet('notiz');
  };

  const openMobileAnweisung = () => {
    if (!canSeeAnweisung) return;
    setChatMenuOpen(false);
    setMobileSheet('anweisung');
    if (anweisungUnread) setAnweisungBanner(true);
    markAnweisungRead().finally(() => {
      loadAnweisung();
    });
  };

  useEffect(() => {
    if (!canSeeAnweisung) {
      setAnweisungUnread(false);
      onAnweisungUnreadRef.current?.(false);
      setReadTabState((tab) => (tab === 'anweisung' ? 'ungelesen' : tab));
      setMobileSheet((sheet) => (sheet === 'anweisung' ? '' : sheet));
      return;
    }
    loadAnweisung();
  }, [canSeeAnweisung, loadAnweisung]);

  useEffect(() => {
    if (!canSeeAnweisung || canWriteAnweisung) return undefined;
    let timer = 0;
    const schedule = () => {
      window.clearTimeout(timer);
      const socket = getSocket();
      const wait = socket?.connected ? 30000 : 8000;
      timer = window.setTimeout(() => {
        if (!document.hidden) loadAnweisung();
        schedule();
      }, wait);
    };
    const onVisible = () => {
      if (!document.hidden) loadAnweisung();
    };
    schedule();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [canSeeAnweisung, canWriteAnweisung, loadAnweisung]);

  useEffect(() => {
    if (!canSeeAnweisung || canWriteAnweisung) return undefined;
    const socket = getSocket();
    if (!socket) return undefined;
    const onNew = (payload) => {
      const text = String(payload?.text ?? '');
      if (!text.trim()) return;
      anweisungSkipSave.current = true;
      setInboxAnweisung(text);
      setAnweisungUnread(true);
      onAnweisungUnreadRef.current?.(true);
      if (readTab === 'anweisung') {
        setAnweisungBanner(true);
        markAnweisungRead();
      }
    };
    socket.on('ticketing:anweisung', onNew);
    return () => {
      socket.off('ticketing:anweisung', onNew);
    };
  }, [canSeeAnweisung, canWriteAnweisung, readTab, markAnweisungRead]);

  useEffect(() => {
    if (!canWriteAnweisung) return undefined;
    if (anweisungSkipSave.current) {
      anweisungSkipSave.current = false;
      return undefined;
    }
    const persist = window.setTimeout(() => {
      saveInboxAnweisungApi(inboxAnweisung, { notify: false }).catch(() => {});
    }, 500);
    const publish = window.setTimeout(() => {
      saveInboxAnweisungApi(inboxAnweisung, { notify: true })
        .then(() => {
          anweisungDirty.current = false;
        })
        .catch(() => {});
    }, 2000);
    return () => {
      window.clearTimeout(persist);
      window.clearTimeout(publish);
    };
  }, [inboxAnweisung, canWriteAnweisung]);

  useEffect(() => {
    const timer = window.setInterval(() => setTypingTick((n) => n + 1), 400);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(agentTypingTimer.current);
      window.clearTimeout(customerTypingTimer.current);
      window.clearInterval(recordTimerRef.current);
      mediaRecorderRef.current?.stream?.getTracks?.().forEach((track) => track.stop());
      audioCtxRef.current?.close?.().catch(() => {});
      audioCtxRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (onQuestionConfigChange) return;
    saveQuestionConfig(questionConfig);
  }, [questionConfig, onQuestionConfigChange]);

  const angebotSyncKey = useRef(null);
  useEffect(() => {
    if (!canEditFragen) return undefined;
    const names = ticketProduktNames(questionConfig);
    const key = names.join('\n');
    if (angebotSyncKey.current === key) return undefined;
    const first = angebotSyncKey.current === null;
    angebotSyncKey.current = key;
    syncProduktQuestion(names, { onlyIfMissing: first }).catch(() => {});
    return undefined;
  }, [questionConfig, canEditFragen]);

  useEffect(() => {
    if (canEditFragen) return;
    setTemplateEditing(false);
    setChipEditing(false);
  }, [canEditFragen]);

  const stickThreadBottom = useRef(true);
  const olderScrollHeight = useRef(0);
  const [olderBusy, setOlderBusy] = useState(false);
  const olderBusyRef = useRef(false);

  useEffect(() => {
    stickThreadBottom.current = true;
    olderScrollHeight.current = 0;
  }, [active?.id]);

  useEffect(() => {
    const thread = threadRef.current;
    if (!thread) return;
    if (olderScrollHeight.current) {
      thread.scrollTop = thread.scrollHeight - olderScrollHeight.current;
      olderScrollHeight.current = 0;
      return;
    }
    if (stickThreadBottom.current) thread.scrollTop = thread.scrollHeight;
  }, [active?.id, active?.messages?.length, agentTyping, customerTyping]);

  const loadOlderMessages = async () => {
    if (!activeId || olderBusyRef.current || !active?.messagesPartial) return;
    olderBusyRef.current = true;
    const firstId = (active.messages || []).find((message) => message?.id && !message.pending)?.id;
    if (!firstId) return;
    setOlderBusy(true);
    const thread = threadRef.current;
    olderScrollHeight.current = thread ? thread.scrollHeight : 0;
    stickThreadBottom.current = false;
    try {
      const res = await getWhatsAppTicketMessagesApi(activeId, firstId);
      const older = Array.isArray(res?.messages) ? res.messages : [];
      onTicketsChange?.((prev) => prev.map((ticket) => {
        if (ticket.id !== activeId) return ticket;
        const seen = new Set((ticket.messages || []).map((message) => message.id));
        const extra = older.filter((message) => message?.id && !seen.has(message.id));
        return {
          ...ticket,
          messages: [...extra, ...(ticket.messages || [])],
          messagesPartial: Boolean(res?.hasOlder)
        };
      }));
    } catch {
      olderScrollHeight.current = 0;
    } finally {
      olderBusyRef.current = false;
      setOlderBusy(false);
    }
  };

  const emptyChannelCounts = () => {
    const counts = {
      all: 0,
      facebook: 0,
      whatsapp: 0,
      instagram: 0,
      tiktok: 0
    };
    NACHRICHTEN_FILIALE_GROUPS.forEach((group) => {
      counts[filialeGroupChannelId(group)] = 0;
    });
    return counts;
  };

  const addTicketToChannelCounts = (counts, t) => {
    if (ticketMatchesNachrichtenChannel(t, 'all', nowTick)) {
      counts.all += 1;
      const ch = normalizeSocialChannel(t.channel);
      counts[ch] = (counts[ch] || 0) + 1;
    }
    const group = filialeGroupForTicket(t);
    if (!group) return;
    const id = filialeGroupChannelId(group);
    if (!ticketMatchesNachrichtenChannel(t, id, nowTick)) return;
    counts[id] += 1;
  };

  const unreadByChannel = useMemo(() => {
    const unread = emptyChannelCounts();
    list.forEach((t) => {
      if (isManualLeadTicket(t) || isLeadArchived(t) || !t.unread) return;
      addTicketToChannelCounts(unread, t);
    });
    return unread;
  }, [list, nowTick]);

  const gelesenByChannel = useMemo(() => {
    const gelesen = emptyChannelCounts();
    list.forEach((t) => {
      if (isManualLeadTicket(t) || isLeadArchived(t) || t.unread) return;
      if (isKeinVerkaufTicket(t, nowTick) || isAgedStaffReplyTicket(t, nowTick)) return;
      addTicketToChannelCounts(gelesen, t);
    });
    return gelesen;
  }, [list, nowTick]);

  const kundenrueckmeldungByChannel = useMemo(() => {
    const counts = emptyChannelCounts();
    list.forEach((t) => {
      if (!isKeinVerkaufTicket(t, nowTick)) return;
      addTicketToChannelCounts(counts, t);
    });
    return counts;
  }, [list, nowTick]);

  const showingGelesenChips = readTab === 'gelesen' || readTab === KUNDENRUECKMELDUNG_TAB;
  const chipCountByChannel = readTab === KUNDENRUECKMELDUNG_TAB
    ? kundenrueckmeldungByChannel
    : showingGelesenChips
      ? gelesenByChannel
      : unreadByChannel;

  const readTabCounts = useMemo(() => {
    let ungelesen = 0;
    let gelesen = 0;
    let kundenrueckmeldung = 0;
    list.forEach((t) => {
      if (isManualLeadTicket(t) || isLeadArchived(t)) return;
      if (t.unread) ungelesen += 1;
      else if (isKeinVerkaufTicket(t, nowTick)) kundenrueckmeldung += 1;
      else if (!isAgedStaffReplyTicket(t, nowTick)) gelesen += 1;
    });
    return { ungelesen, gelesen, kundenrueckmeldung };
  }, [list, nowTick]);

  const rueckO2Options = useMemo(
    () => questionDropdownOptions('o2Kunde', questionConfig) || [...LEAD_O2_OPTIONS],
    [questionConfig]
  );
  const rueckAngebotOptions = useMemo(
    () => questionDropdownOptions('angebot', questionConfig) || [...LEAD_ANGEBOT_OPTIONS],
    [questionConfig]
  );
  const rueckFilterActive = Boolean(
    rueckFilter.o2Kunde || rueckFilter.stadt || rueckFilter.angebot || rueckFilter.datum
  );
  const gelesenFilterActive = Boolean(
    gelesenFilter.o2Kunde || gelesenFilter.stadt || gelesenFilter.angebot || gelesenFilter.datum
  );
  const rueckFacetCounts = useMemo(() => {
    const now = new Date(nowTick);
    const pool = list.filter((t) => (
      isKeinVerkaufTicket(t, nowTick)
      && (normalizeSocialChannel(t.channel) === 'whatsapp' || isLiveWhatsAppTicket(t))
    ));
    const countOf = (skip, keyOf) => {
      const map = new Map();
      pool.forEach((t) => {
        if (!rueckMatchesFilter(t, rueckFilter, skip, now)) return;
        const key = keyOf(t);
        if (!key) return;
        map.set(key, (map.get(key) || 0) + 1);
      });
      return map;
    };
    return {
      o2Kunde: countOf('o2Kunde', (t) => String(t.o2Kunde || '').trim()),
      stadt: countOf('stadt', (t) => rueckStadtBucket(t.stadt)),
      angebot: countOf('angebot', (t) => String(t.angebot || '').trim()),
      datum: countOf('datum', (t) => rueckDatumBucket(t, now))
    };
  }, [list, nowTick, rueckFilter]);
  const gelesenFacetCounts = useMemo(() => {
    const now = new Date(nowTick);
    const pool = list.filter((t) => isGelesenInboxTicket(t, nowTick) && ticketMatchesChannel(t, channel, nowTick));
    const countOf = (skip, keyOf) => {
      const map = new Map();
      pool.forEach((t) => {
        if (!rueckMatchesFilter(t, gelesenFilter, skip, now)) return;
        const key = keyOf(t);
        if (!key) return;
        map.set(key, (map.get(key) || 0) + 1);
      });
      return map;
    };
    return {
      o2Kunde: countOf('o2Kunde', (t) => String(t.o2Kunde || '').trim()),
      stadt: countOf('stadt', (t) => rueckStadtBucket(t.stadt)),
      angebot: countOf('angebot', (t) => String(t.angebot || '').trim()),
      datum: countOf('datum', (t) => rueckDatumBucket(t, now))
    };
  }, [list, nowTick, gelesenFilter, channel]);
  const rueckWhatsappCount = useMemo(() => list.filter((t) => (
    isKeinVerkaufTicket(t, nowTick)
    && (normalizeSocialChannel(t.channel) === 'whatsapp' || isLiveWhatsAppTicket(t))
  )).length, [list, nowTick]);

  const patchTicket = (id, updater) => {
    onTicketsChange?.((prev) => prev.map((t) => {
      if (t.id !== id) return t;
      const next = withFirstMessageAutoReply(updater(t));
      if (isLiveWhatsAppTicket(next)) {
        window.clearTimeout(waPatchTimer.current);
        const customAnswers = { ...(next.customAnswers && typeof next.customAnswers === 'object' ? next.customAnswers : {}) };
        customQuestions(questionConfig).forEach((item) => {
          customAnswers[item.id] = next[item.id] ?? customAnswers[item.id] ?? '';
        });
        const payload = {
          shop: next.shop,
          unread: next.unread,
          ticketStatus: next.ticketStatus,
          sprache: next.sprache,
          rufnummer: next.rufnummer,
          customerName: next.customerName,
          o2Kunde: next.o2Kunde,
          angebot: next.angebot,
          produktNotiz: next.produktNotiz,
          stadt: next.stadt,
          marketingNotiz: next.marketingNotiz,
          terminDatum: next.terminDatum,
          terminZeit: next.terminZeit,
          mocKn: next.mocKn,
          nachrichtArt: next.nachrichtArt,
          mitarbeiterName: next.mitarbeiterName,
          mitarbeiterNames: next.mitarbeiterNames,
          shopMitarbeiter: next.shopMitarbeiter,
          shopMitarbeiterNames: next.shopMitarbeiterNames,
          shop1: next.shop1 || '',
          shop2: next.shop2 || '',
          priority: next.priority,
          customAnswers,
          autoAnswers: next.autoAnswers
        };
        waPatchTimer.current = window.setTimeout(() => {
          patchWhatsAppTicketApi(id, payload).catch(() => {});
        }, 400);
      }
      return next;
    }));
  };

  const noteAgentTyping = () => {
    if (!activeId) return;
    setTicketTyping(activeId, 'agent', true);
    window.clearTimeout(agentTypingTimer.current);
    agentTypingTimer.current = window.setTimeout(() => {
      setTicketTyping(activeId, 'agent', false);
      setTypingTick((n) => n + 1);
    }, TYPING_MS);
    setTypingTick((n) => n + 1);
  };

  const openTicket = (id) => {
    if (activeId) setTicketTyping(activeId, 'agent', false);
    window.clearTimeout(agentTypingTimer.current);
    window.clearTimeout(customerTypingTimer.current);
    setActiveId(id);
    setDraft('');
    resetComposerHeight();
    setDraftPrev('');
    setDraftTranslateError('');
    setPendingImages([]);
    clearPendingFiles(setPendingFiles);
    setPendingVoice(null);
    setRecording(false);
    setVoiceBusy(false);
    setRecordSecs(0);
    window.clearInterval(recordTimerRef.current);
    ignoreRecordRef.current = true;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    setFragenOpen(false);
    setChipEditing(false);
    setMobileShowChat(true);
    setMobileSide('');
    setChatMenuOpen(false);
    setMobileSheet('');
    patchTicket(id, (t) => rememberMitarbeiter({ ...t, unread: false }, agentName));
  };

  useEffect(() => {
    if (!active || !isLiveWhatsAppTicket(active) || !active.unread) return;
    patchTicket(active.id, (t) => (t.unread ? { ...t, unread: false } : t));
  }, [active?.id, active?.unread, active?.messages?.length]);

  const needsFullThread = Boolean(active?.id && active?.messagesLite);
  useEffect(() => {
    if (!needsFullThread || !activeId) return undefined;
    let on = true;
    getWhatsAppTicketApi(activeId)
      .then((res) => {
        if (!on || !res?.ticket) return;
        onTicketsChange?.((prev) => mergeWhatsAppTickets(prev, [{ ...res.ticket, messagesLite: false }]));
      })
      .catch(() => {});
    return () => {
      on = false;
    };
  }, [activeId, needsFullThread, onTicketsChange]);

  useEffect(() => {
    if (!openTicketId) return;
    const ticket = (tickets || []).find((t) => t.id === openTicketId);
    const group = filialeGroupForShop(ticket?.shop) || filialeGroupForTicket(ticket);
    if (group) {
      setChannel(filialeGroupChannelId(group));
    } else if (ticket) {
      const ch = normalizeSocialChannel(ticket.channel);
      setChannel(ch && ch !== MANUAL_TICKET_CHANNEL ? ch : 'whatsapp');
    }
    if (ticket && (readTab === 'ungelesen' || readTab === 'gelesen' || readTab === KUNDENRUECKMELDUNG_TAB)) {
      setReadTab(inboxReadTabForTicket(ticket, nowTick));
    }
    openTicket(openTicketId);
    onOpened?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openTicketId]);

  const focusMarketingNotiz = () => {
    requestAnimationFrame(() => {
      const el = document.getElementById('sz-ticket-marketing');
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el?.focus();
    });
  };

  const handleStatusOrShop = (id, value, extras = {}) => {
    if (value === NACHRICHTEN_KEIN_VERKAUF) {
      const source = (tickets || []).find((t) => t.id === id);
      const notiz = extras.marketingNotiz != null ? extras.marketingNotiz : source?.marketingNotiz;
      if (!filledMarketingNotiz({ marketingNotiz: notiz })) {
        setKeinVerkaufNeedsNotiz(true);
        setFilialeHint('Bei Kein Verkauf ist die Marketing Notiz Pflicht.');
        focusMarketingNotiz();
        return;
      }
    }
    setKeinVerkaufNeedsNotiz(false);
    setFilialeHint('');
    if (isNachrichtenArchiveChoice(value)) {
      const markArchived = (ticket) => {
        const editor = sanitizeMitarbeiterName(agentName);
        const next = withMitarbeiter({
          ...ticket,
          ticketStatus: value,
          ...(extras.marketingNotiz != null ? { marketingNotiz: extras.marketingNotiz } : {})
        }, editor);
        const change = leadFieldChange(ticket, 'ticketStatus', value);
        if (!change) return next;
        return appendLeadEditLog(next, {
          editorName: editor,
          action: 'status_changed',
          changes: [change]
        });
      };
      patchTicket(id, markArchived);
      if (value !== NACHRICHTEN_KEIN_VERKAUF) onStatusApplied?.(id, 'archiv');
      return;
    }

    const shop = normalizeNachrichtShop(value);
    if (!shop) return;
    const source = (tickets || []).find((t) => t.id === id);
    const ready = ['sprache', 'rufnummer', 'o2Kunde', 'angebot'].every((field) =>
      String(source?.[field] || '').trim()
    );
    if (!ready) return;
    const assignShop = (ticket) => {
      const editor = sanitizeMitarbeiterName(agentName);
      const next = withMitarbeiter({
        ...withTicketFilialeChange(ticket, shop),
        ticketStatus: 'Offen'
      }, editor);
      const changes = [
        leadFieldChange(ticket, 'shop', shop),
        leadFieldChange(ticket, 'ticketStatus', 'Offen')
      ].filter(Boolean);
      if (!changes.length) return next;
      return appendLeadEditLog(next, {
        editorName: editor,
        action: changes.some((c) => c.field === 'Status') ? 'status_changed' : 'updated',
        changes
      });
    };
    patchTicket(id, assignShop);
    if (readTab === KUNDENRUECKMELDUNG_TAB) return;
    const group = filialeGroupForShop(shop);
    if (group) {
      setChannel(filialeGroupChannelId(group));
      if (readTab === 'ungelesen' || readTab === 'gelesen') {
        setReadTab(inboxReadTabForTicket(source, nowTick));
      }
    }
  };

  const addQuestion = (type, locale = chatLocale, audience = 'all') => {
    const id = `cq-${Date.now().toString(36)}`;
    const loc = QUESTION_CHAT_LOCALES.some((item) => item.id === locale) ? locale : (locale || chatLocale || 'de');
    const label = NEW_QUESTION_PLACEHOLDER[loc] || NEW_QUESTION_PLACEHOLDER.de;
    const customItem = {
      id,
      type,
      label: loc === 'de' ? label : '',
      ...(audience === 'alissar' ? { audience: 'alissar' } : {})
    };
    setQuestionConfig((prev) => ({
      ...prev,
      custom: [...customQuestions(prev), customItem],
      labels: { ...prev.labels, [id]: { [loc]: label } },
      texts: { ...prev.texts, [id]: { [loc]: '' } },
      options: type === 'dropdown'
        ? { ...prev.options, [id]: ['Option 1', 'Option 2'] }
        : prev.options,
      order: [...visibleQuestionOrder(prev), id]
    }));
    window.requestAnimationFrame(() => {
      const pane = document.querySelector('.sz-chip-edit-list, .sz-template-edit-list');
      const last = pane?.querySelector('.sz-chip-edit:last-child, .sz-template-item:last-child');
      last?.scrollIntoView({ block: 'nearest' });
      last?.querySelector('input')?.focus();
    });
  };

  const updateQuestion = (field, { label, text, options, links, audience }, locale = chatLocale) => {
    const loc = locale || chatLocale;
    setQuestionConfig((prev) => {
      const labels = {
        ...prev.labels,
        [field]: { ...(prev.labels[field] || {}), [loc]: label }
      };
      let next = { ...prev, labels };
      if (text != null) {
        next = {
          ...next,
          texts: {
            ...prev.texts,
            [field]: { ...(prev.texts[field] || {}), [loc]: text }
          }
        };
      }
      if (Array.isArray(options)) {
        next = { ...next, options: { ...prev.options, [field]: options } };
      }
      if (links && typeof links === 'object') {
        next = { ...next, links: { ...(prev.links || {}), [field]: links } };
      }
      if (customQuestions(prev).some((item) => item.id === field)) {
        next = {
          ...next,
          custom: customQuestions(next).map((item) => {
            if (item.id !== field) return item;
            const row = loc === 'de' ? { ...item, label } : { ...item };
            if (audience === 'alissar') row.audience = 'alissar';
            else if (audience === 'all') delete row.audience;
            return row;
          })
        };
      }
      return next;
    });
  };

  const deleteQuestion = (field, label, locale = chatLocale) => {
    const name = label || 'Diese Frage';
    if (!window.confirm(`${name} wirklich löschen?`)) return;
    const loc = QUESTION_CHAT_LOCALES.some((item) => item.id === locale) ? locale : (chatLocale || 'de');
    setQuestionConfig((prev) => {
      if (isCustomTicketField(field)) {
        const nextLabels = { ...(prev.labels?.[field] || {}) };
        const nextTexts = { ...(prev.texts?.[field] || {}) };
        delete nextLabels[loc];
        delete nextTexts[loc];
        const still = QUESTION_CHAT_LOCALES.some((item) => (
          String(nextLabels[item.id] || '').trim() || String(nextTexts[item.id] || '').trim()
        ));
        return {
          ...prev,
          labels: { ...prev.labels, [field]: nextLabels },
          texts: { ...prev.texts, [field]: nextTexts },
          hidden: still || prev.hidden.includes(field) ? prev.hidden : [...prev.hidden, field]
        };
      }
      const current = Array.isArray(prev.hiddenLocales?.[field]) ? prev.hiddenLocales[field] : [];
      const hiddenLocales = {
        ...(prev.hiddenLocales || {}),
        [field]: current.includes(loc) ? current : [...current, loc]
      };
      return { ...prev, hiddenLocales };
    });
  };

  const patchAnswer = (field, value) => {
    if (!active) return;
    patchTicket(active.id, (t) => {
      const change = leadFieldChange(t, field, value);
      const extra = {};
      if (field === 'rufnummer') {
        const name = String(t.customerName || '').trim();
        if (!name || name === MANUAL_TICKET_NAME) {
          extra.customerName = String(value || '').trim() || MANUAL_TICKET_NAME;
        }
      }
      if (isCustomTicketField(field)) {
        extra.customAnswers = { ...(t.customAnswers || {}), [field]: value };
      }
      const next = withMitarbeiter({ ...t, [field]: value, ...extra }, agentName);
      if (!change) return next;
      return appendLeadEditLog(next, {
        editorName: sanitizeMitarbeiterName(agentName),
        changes: [change]
      });
    });
  };

  const cancelManualTicket = () => {
    if (!active || !isManualLeadTicket(active)) return;
    const hasContent = shopAssignsTicket(active.shop)
      || String(active.rufnummer || '').trim()
      || (String(active.customerName || '').trim() && String(active.customerName).trim() !== MANUAL_TICKET_NAME);
    if (hasContent && !window.confirm('Dieses Ticket abbrechen und aus Offen entfernen?')) return;
    onTicketsChange?.((prev) => (prev || []).filter((t) => t.id !== active.id));
    setActiveId(null);
    setDraft('');
    setPendingImages([]);
    clearPendingFiles(setPendingFiles);
    setPendingVoice(null);
    setVoiceBusy(false);
    setFragenOpen(false);
    setChipEditing(false);
    setTemplateEditing(false);
    setMobileShowChat(false);
    setMobileSide('');
  };

  const handleQuestionLocale = (locale) => {
    if (!active) return;
    patchAnswer('sprache', spracheFromQuestionLocale(locale));
    const field = templateFieldMatchingDraft(draft, questionConfig);
    if (!field) return;
    const next = localizedTemplateQuestions(locale, questionConfig).find((q) => q.field === field);
    if (next?.text) setDraft(next.text);
  };

  const addImageFiles = async (fileList) => {
    const files = Array.from(fileList || []).filter((file) => String(file.type || '').startsWith('image/'));
    if (!files.length) {
      window.alert('Bitte nur Bilder auswählen.');
      return [];
    }
    const room = MAX_MESSAGE_IMAGES - pendingImages.length;
    if (room <= 0) {
      window.alert(`Höchstens ${MAX_MESSAGE_IMAGES} Bilder pro Nachricht.`);
      return [];
    }
    const picked = files.slice(0, room);
    if (files.length > room) {
      window.alert(`Höchstens ${MAX_MESSAGE_IMAGES} Bilder pro Nachricht.`);
    }
    try {
      return await Promise.all(picked.map(readImageFile));
    } catch (err) {
      window.alert(err?.message || 'Bild konnte nicht gelesen werden.');
      return [];
    }
  };

  const handleOwnImages = async (ev) => {
    const files = Array.from(ev.target.files || []);
    ev.target.value = '';
    if (!files.length) return;
    const images = files.filter((file) => String(file.type || '').startsWith('image/'));
    const videos = files.filter((file) => String(file.type || '').startsWith('video/'));
    const pdfs = files.filter((file) => {
      const type = String(file.type || '').toLowerCase();
      const name = String(file.name || '').toLowerCase();
      return type === 'application/pdf' || name.endsWith('.pdf');
    });
    if (images.length) {
      const ready = await addImageFiles(images);
      if (ready.length) setPendingImages((prev) => [...prev, ...ready].slice(0, MAX_MESSAGE_IMAGES));
    }
    const extra = [];
    for (const file of videos) {
      if (file.size > MAX_WHATSAPP_FILE_BYTES) {
        window.alert('Video darf höchstens 100 MB groß sein.');
        continue;
      }
      extra.push({
        id: `vid-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        src: URL.createObjectURL(file),
        rawFile: file,
        name: file.name || 'video.mp4',
        mime: file.type || 'video/mp4',
        kind: 'video'
      });
    }
    for (const file of pdfs) {
      if (file.size > MAX_WHATSAPP_FILE_BYTES) {
        window.alert('PDF darf höchstens 100 MB groß sein.');
        continue;
      }
      extra.push({
        id: `pdf-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        src: URL.createObjectURL(file),
        rawFile: file,
        name: file.name || 'Datei.pdf',
        mime: file.type || 'application/pdf',
        kind: 'pdf'
      });
    }
    if (extra.length) {
      setPendingFiles((prev) => [...prev, ...extra].slice(0, 4));
    }
    if (images.length || extra.length) noteAgentTyping();
  };

  const handleComposerPaste = async (ev) => {
    const files = Array.from(ev.clipboardData?.files || []).filter((file) =>
      String(file.type || '').startsWith('image/')
    );
    if (!files.length) return;
    ev.preventDefault();
    const images = await addImageFiles(files);
    if (!images.length) return;
    setPendingImages((prev) => [...prev, ...images].slice(0, MAX_MESSAGE_IMAGES));
    noteAgentTyping();
  };

  const stopRecording = () => {
    window.clearInterval(recordTimerRef.current);
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== 'inactive') rec.stop();
    setRecording(false);
    setVoiceBusy(true);
  };

  const toggleRecording = async () => {
    if (voiceBusy) return;
    if (recording) {
      stopRecording();
      return;
    }
    if (pendingVoice) {
      sendTextRef.current?.(draftRef.current, { voice: pendingVoice });
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      window.alert('Sprachnachrichten werden in diesem Browser nicht unterstützt.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) {
        if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
          audioCtxRef.current = new Ctx();
        }
        if (audioCtxRef.current.state === 'suspended') {
          await audioCtxRef.current.resume();
        }
      }
      const mime = ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find(
        (type) => MediaRecorder.isTypeSupported(type)
      );
      const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      recordChunksRef.current = [];
      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size) recordChunksRef.current.push(ev.data);
      };
      rec.onstop = async () => {
        stream.getTracks().forEach((track) => track.stop());
        const blob = new Blob(recordChunksRef.current, { type: rec.mimeType || 'audio/webm' });
        recordChunksRef.current = [];
        mediaRecorderRef.current = null;
        if (ignoreRecordRef.current) {
          ignoreRecordRef.current = false;
          setRecording(false);
          setVoiceBusy(false);
          return;
        }
        if (blob.size < 800) {
          setRecording(false);
          setVoiceBusy(false);
          return;
        }
        setVoiceBusy(true);
        try {
          const voice = await blobToVoice(blob, recordSecsRef.current, audioCtxRef.current);
          setPendingVoice(voice);
          noteAgentTyping();
          const sent = sendTextRef.current?.(draftRef.current, { voice });
          if (!sent) setVoiceBusy(false);
        } catch (err) {
          window.alert(err?.message || 'Aufnahme konnte nicht gespeichert werden.');
          setVoiceBusy(false);
        } finally {
          setRecording(false);
        }
      };
      mediaRecorderRef.current = rec;
      ignoreRecordRef.current = false;
      setPendingVoice(null);
      setRecordSecs(0);
      recordSecsRef.current = 0;
      setRecording(true);
      rec.start(250);
      recordTimerRef.current = window.setInterval(() => {
        setRecordSecs((secs) => {
          const next = secs + 1;
          recordSecsRef.current = next;
          return next;
        });
      }, 1000);
      noteAgentTyping();
    } catch {
      window.alert('Mikrofonzugriff wurde abgelehnt oder ist nicht verfügbar.');
    }
  };

  const sendText = (text, extra = {}) => {
    if (!active || sendBusyRef.current) return false;
    const body = String(text || '').trim();
    const images = pendingImages.map(({ id, src }) => ({ id, src }));
    const voice = extra.voice || pendingVoice;
    const voices = voice ? [{ id: voice.id, src: voice.src, duration: voice.duration }] : [];
    const rawFiles = pendingFiles.filter((file) => file.rawFile);
    const files = pendingFiles
      .filter((file) => !file.rawFile)
      .map(({ id, src, name, mime, kind }) => ({ id, src, name, mime, kind }));
    if (!body && !images.length && !voices.length && !files.length && !rawFiles.length) return false;
    sendBusyRef.current = true;
    window.setTimeout(() => {
      sendBusyRef.current = false;
    }, 0);
    const ticketId = active.id;
    const beforeCount = Number(active.messageCount || active.messages?.length || 0);
    const snapshot = {
      draft: body,
      pendingImages: pendingImages.slice(),
      pendingFiles: pendingFiles.slice(),
      pendingVoice: voice || null
    };
    const optimisticId = `local-send-${Date.now()}`;
    const optimistic = {
      id: optimisticId,
      from: 'agent',
      authorName: agentName || 'Zentrale',
      pending: true,
      text: body,
      images,
      voices,
      videos: pendingFiles
        .filter((file) => file.kind === 'video')
        .map(({ id, src, name, mime, kind }) => ({ id, src, name, mime, kind })),
      files: pendingFiles
        .filter((file) => file.kind !== 'video')
        .map(({ id, src, name, mime, kind }) => ({ id, src, name, mime, kind })),
      at: new Date().toISOString()
    };
    draftRef.current = '';
    setDraft('');
    resetComposerHeight();
    setDraftPrev('');
    setDraftTranslateError('');
    setPendingImages([]);
    clearPendingFiles(setPendingFiles);
    setPendingVoice(null);
    setVoiceBusy(false);
    setTicketTyping(ticketId, 'agent', false);
    window.clearTimeout(agentTypingTimer.current);
    const pushOptimistic = (updater) => {
      onTicketsChange?.((prev) => prev.map((t) => (t.id === ticketId ? updater(t) : t)));
    };
    if (isLiveWhatsAppTicket(active)) {
      pushOptimistic((t) => rememberMitarbeiter({
        ...t,
        unread: false,
        messages: [...(t.messages || []), optimistic]
      }, agentName));
      window.requestAnimationFrame(() => composerRef.current?.focus());
      (async () => {
        let ticket = active;
        let captionUsed = false;
        for (const file of rawFiles) {
          const caption = !captionUsed && body && !images.length && !voices.length ? body : '';
          const data = await sendWhatsAppMediaFileApi(ticketId, {
            file: file.rawFile,
            text: caption,
            authorName: agentName,
            kind: file.kind
          });
          if (caption) captionUsed = true;
          if (data?.ticket) ticket = data.ticket;
        }
        const restText = captionUsed ? '' : body;
        if (restText || images.length || voices.length || files.length) {
          const data = await sendWhatsAppMessageApi(ticketId, {
            text: restText,
            images,
            voices,
            files,
            authorName: agentName
          });
          if (data?.ticket) ticket = data.ticket;
        }
        if (ticket) {
          onTicketsChange?.((prev) => mergeWhatsAppTickets(
            prev.map((t) => (
              t.id === ticket.id
                ? { ...t, messages: (t.messages || []).filter((m) => m.id !== optimisticId) }
                : t
            )),
            [{ ...ticket, liveWhatsApp: true, messagesLite: false }]
          ));
        }
      })().catch(async (err) => {
        let recovered = false;
        try {
          const res = await getWhatsAppTicketApi(ticketId);
          const saved = res?.ticket;
          const sentCount = Number(saved?.messageCount || saved?.messages?.length || 0);
          if (saved && sentCount > beforeCount) {
            recovered = true;
            onTicketsChange?.((prev) => mergeWhatsAppTickets(
              prev.map((t) => (
                t.id === ticketId
                  ? { ...t, messages: (t.messages || []).filter((m) => m.id !== optimisticId) }
                  : t
              )),
              [{ ...saved, liveWhatsApp: true, messagesLite: false }]
            ));
          }
        } catch {
          /* Chat bleibt ohne die neue Nachricht */
        }
        if (recovered) return;
        pushOptimistic((t) => ({
          ...t,
          messages: (t.messages || []).filter((m) => m.id !== optimisticId)
        }));
        setDraft((current) => {
          const next = String(current || '').trim() ? current : snapshot.draft;
          draftRef.current = next;
          return next;
        });
        setPendingImages((current) => (current.length ? current : snapshot.pendingImages));
        setPendingFiles((current) => (current.length ? current : snapshot.pendingFiles));
        setPendingVoice((current) => current || snapshot.pendingVoice);
        window.alert(whatsappSendError(err));
      });
      return true;
    }
    patchTicket(ticketId, (t) => rememberMitarbeiter({
      ...t,
      unread: false,
      messages: [...(t.messages || []), { ...optimistic, pending: false, id: `local-${Date.now()}` }]
    }, agentName));
    window.clearTimeout(customerTypingTimer.current);
    customerTypingTimer.current = window.setTimeout(() => {
      setTicketTyping(ticketId, 'customer', true);
      setTypingTick((n) => n + 1);
      customerTypingTimer.current = window.setTimeout(() => {
        setTicketTyping(ticketId, 'customer', false);
        setTypingTick((n) => n + 1);
      }, TYPING_MS);
    }, 900);
    composerRef.current?.focus();
    return true;
  };
  sendTextRef.current = sendText;

  const sendReply = () => sendText(draftRef.current);

  const rememberDraftSelection = (el) => {
    if (!el) {
      setDraftSelection(null);
      return;
    }
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    const text = String(el.value || '').slice(start, end);
    if (end <= start || !text.trim()) return;
    setDraftSelection({ start, end, text });
  };

  const translateDraftSelection = async (targetLang) => {
    const sel = draftSelection;
    const text = String(sel?.text || '').trim();
    if (!text || translatingId) return;
    const lang = targetLang === 'ar' || targetLang === 'en' ? targetLang : 'de';
    setTranslatingId('draft');
    setDraftTranslateError('');
    try {
      const data = await translateInboxTextApi(text, lang);
      const translation = String(data?.translation || '').trim();
      if (!translation) throw new Error('empty');
      const start = sel.start;
      const end = sel.end;
      setDraftPrev(draft);
      setDraft(draft.slice(0, start) + translation + draft.slice(end));
      setDraftSelection(null);
      noteAgentTyping();
    } catch (err) {
      setDraftTranslateError(String(err?.response?.data?.message || '').trim() || 'Übersetzung fehlgeschlagen.');
    } finally {
      setTranslatingId(null);
    }
  };

  const restoreDraftOriginal = () => {
    if (!draftPrev) return;
    setDraft(draftPrev);
    setDraftPrev('');
    setDraftTranslateError('');
    setDraftSelection(null);
    composerRef.current?.focus();
  };

  const deleteMessage = (ticketId, message) => {
    if (!ticketId || !message?.id || message.from !== 'agent') return;
    if (!window.confirm('Diese Nachricht wirklich löschen?')) return;
    const ticket = (tickets || []).find((t) => t.id === ticketId);
    if (isLiveWhatsAppTicket(ticket)) {
      deleteWhatsAppMessageApi(ticketId, message.id)
        .then((data) => {
          const next = data?.ticket;
          if (next) {
            onTicketsChange?.((prev) => mergeWhatsAppTickets(
              prev.filter((t) => t.id !== next.id),
              [next, ...prev.filter((t) => isLiveWhatsAppTicket(t) && t.id !== next.id)]
            ));
          }
        })
        .catch((err) => {
          window.alert(err?.response?.data?.message || 'Nachricht konnte nicht gelöscht werden.');
        });
      return;
    }
    patchTicket(ticketId, (t) => ({
      ...t,
      messages: (t.messages || []).filter((m) => m.id !== message.id)
    }));
  };

  const translateCustomerMessage = async (message) => {
    if (!active?.id || !message?.id || message.from !== 'customer') return;
    const text = String(message.text || '').trim();
    if (!text || translatingId) return;
    if (String(message.translation || '').trim()) return;
    setTranslatingId(message.id);
    setTranslateErrorId(null);
    setTranslateErrorText('');
    try {
      const data = await translateInboxTextApi(text);
      const translation = String(data?.translation || '').trim();
      if (!translation) throw new Error('empty');
      patchTicket(active.id, (t) => ({
        ...t,
        messages: (t.messages || []).map((m) => (
          m.id === message.id
            ? {
                ...m,
                translation,
                translationLang: data.targetLang || '',
                translationSourceLang: data.sourceLang || ''
              }
            : m
        ))
      }));
    } catch (err) {
      setTranslateErrorId(message.id);
      setTranslateErrorText(String(err?.response?.data?.message || '').trim() || 'Übersetzung fehlgeschlagen.');
    } finally {
      setTranslatingId(null);
    }
  };

  const deleteCustomerFromInbox = (ticket) => {
    if (!ticket?.id) return;
    const name = ticket.customerName || ticket.rufnummer || 'Diesen Kunden';
    const alsoListed = shopAssignsTicket(ticket.shop) || isLeadArchived(ticket);
    const extra = alsoListed ? ' Er verschwindet damit auch aus Offen bzw. Archiv.' : '';
    if (!window.confirm(`${name} wirklich komplett aus dem Postfach löschen?${extra}`)) return;
    const removeLocal = () => {
      onTicketsChange?.((prev) => (prev || []).filter((t) => t.id !== ticket.id));
      if (activeId === ticket.id) {
        setActiveId(null);
        setDraft('');
        setPendingImages([]);
        clearPendingFiles(setPendingFiles);
        setPendingVoice(null);
        setMobileShowChat(false);
        setMobileSide('');
      }
    };
    if (isLiveWhatsAppTicket(ticket)) {
      deleteWhatsAppTicketApi(ticket.id)
        .then(removeLocal)
        .catch((err) => {
          window.alert(err?.response?.data?.message || 'Kunde konnte nicht gelöscht werden.');
        });
      return;
    }
    removeLocal();
  };

  const mention = mentionAt(draft, cursorAt);
  const mentionItems = mention ? filterAngebotMentions(questionConfig, mention.query, chatLocale) : [];

  useEffect(() => {
    setMentionHi(0);
  }, [mention?.start, mention?.query]);

  const applyMention = (item) => {
    if (!item || !mention) return;
    const href = item.url || item.label;
    if (item.image) {
      setPendingImages((prev) => {
        if (prev.some((img) => img.src === item.image)) return prev;
        return [...prev, { id: `offer-${Date.now()}`, src: item.image }].slice(0, MAX_MESSAGE_IMAGES);
      });
    }
    const el = composerRef.current;
    const pos = el && Number.isFinite(el.selectionStart) ? el.selectionStart : cursorAt;
    const after = draft.slice(Math.max(pos, mention.start + 1));
    const gap = after.startsWith(' ') || after.startsWith('\n') || !after ? '' : ' ';
    const next = `${draft.slice(0, mention.start)}${href}${gap}${after}`;
    setDraft(next);
    noteAgentTyping();
    window.requestAnimationFrame(() => {
      const node = composerRef.current;
      if (!node) return;
      const caret = mention.start + href.length + (gap ? 1 : 0);
      node.focus();
      node.setSelectionRange(caret, caret);
      setCursorAt(caret);
    });
  };

  const handleComposerKey = (ev) => {
    if (mentionItems.length) {
      if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        setMentionHi((index) => (index + 1) % mentionItems.length);
        return;
      }
      if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        setMentionHi((index) => (index - 1 + mentionItems.length) % mentionItems.length);
        return;
      }
      if (ev.key === 'Enter' || ev.key === 'Tab') {
        ev.preventDefault();
        applyMention(mentionItems[mentionHi] || mentionItems[0]);
        return;
      }
      if (ev.key === 'Escape') {
        ev.preventDefault();
        setCursorAt(-1);
        return;
      }
    }
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      sendReply();
    }
  };

  return (
    <section
      className={`sz${mobileShowChat && active ? ' sz--chat-open' : ''}${mobileSide === 'list' ? ' sz--side-list' : ''}${mobileSide === 'questions' ? ' sz--side-questions' : ''}${isManualTicket ? ' sz--form-only' : ''}${mobileSheet ? ' sz--note-open' : ''}`}
      aria-label="Posteingang"
    >
      <div className={`sz-layout sz-layout--with-questions${isManualTicket ? ' sz-layout--form-only' : ''}`}>
        <div className="sz-mobile-panes" role="tablist" aria-label="Spalten">
          {mobileSide === 'list' ? (
            <button
              type="button"
              role="tab"
              className="sz-mobile-pane sz-mobile-pane--active"
              aria-selected="true"
              onClick={() => setMobileSide('list')}
            >
              Nachrichten
            </button>
          ) : (
            <button
              type="button"
              className="sz-mobile-pane sz-mobile-pane--back"
              aria-label="Zurück"
              onClick={() => {
                if (mobileSheet) {
                  setMobileSheet('');
                  setMobileSide('');
                  return;
                }
                if (mobileSide === 'questions') {
                  setMobileSide('');
                  return;
                }
                setMobileSide('list');
              }}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M19 12H5M5 12l6-6M5 12l6 6"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          )}
          {mobileSide !== 'list' ? (
            <button
              type="button"
              role="tab"
              className={`sz-mobile-pane${(isManualTicket ? mobileSide === '' : mobileSide === 'questions') && !mobileSheet ? ' sz-mobile-pane--active' : ''}`}
              aria-selected={(isManualTicket ? mobileSide === '' : mobileSide === 'questions') && !mobileSheet}
              onClick={() => {
                setMobileSheet('');
                setMobileSide(isManualTicket ? '' : 'questions');
              }}
            >
              Ticket erstellen
            </button>
          ) : null}
          {mobileSide !== 'list' ? (
            <button
              type="button"
              role="tab"
              className={`sz-mobile-pane${mobileSheet === 'notiz' ? ' sz-mobile-pane--active' : ''}`}
              aria-selected={mobileSheet === 'notiz'}
              onClick={openMobileNotiz}
            >
              Notiz
            </button>
          ) : null}
          {mobileSide !== 'list' && canSeeAnweisung ? (
            <button
              type="button"
              role="tab"
              className={`sz-mobile-pane${mobileSheet === 'anweisung' ? ' sz-mobile-pane--active' : ''}${anweisungUnread && !canWriteAnweisung ? ' sz-mobile-pane--alert' : ''}`}
              aria-selected={mobileSheet === 'anweisung'}
              onClick={openMobileAnweisung}
            >
              Anweisung
              {anweisungUnread && !canWriteAnweisung ? <span className="sz-chip-count">Neu</span> : null}
            </button>
          ) : null}
        </div>
        <aside className="sz-list-pane">
          <div className="sz-filters">
            <div ref={readTabsRef} className="sz-read-tabs" role="tablist" aria-label="Ungelesen, Gelesen, Kundenrückmeldung, Notiz oder Anweisung">
              <button
                type="button"
                role="tab"
                aria-selected={readTab === 'ungelesen'}
                className={`sz-read-tab${readTab === 'ungelesen' ? ' sz-read-tab--active' : ''}`}
                onClick={() => setReadTab('ungelesen')}
              >
                Ungelesen
                {readTabCounts.ungelesen > 0 ? (
                  <span className="sz-chip-count">{readTabCounts.ungelesen}</span>
                ) : null}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={readTab === 'gelesen'}
                className={`sz-read-tab${readTab === 'gelesen' ? ' sz-read-tab--active' : ''}`}
                onClick={() => setReadTab('gelesen')}
              >
                Gelesen
                {readTabCounts.gelesen > 0 ? (
                  <span className="sz-read-tab-count">{readTabCounts.gelesen}</span>
                ) : null}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={readTab === KUNDENRUECKMELDUNG_TAB}
                className={`sz-read-tab${readTab === KUNDENRUECKMELDUNG_TAB ? ' sz-read-tab--active' : ''}`}
                onClick={() => setReadTab(KUNDENRUECKMELDUNG_TAB)}
                title="Gelesene Nachrichten älter als 24 Stunden"
              >
                {KEIN_VERKAUF_LABEL}
                {readTabCounts.kundenrueckmeldung > 0 ? (
                  <span className="sz-read-tab-count">{readTabCounts.kundenrueckmeldung}</span>
                ) : null}
              </button>
              {canOpenOffen ? (
                <>
                <button
                  type="button"
                  role="tab"
                  aria-selected={false}
                  className="sz-read-tab sz-read-tab--phone"
                  onClick={() => onOpenOffen?.()}
                >
                  Geöffnete Tickets
                  {offenCount > 0 ? (
                    <span className="sz-read-tab-count">{offenCount}</span>
                  ) : null}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={false}
                  className="sz-read-tab sz-read-tab--phone"
                  onClick={() => onOpenBerlin?.()}
                >
                  {BERLIN_RUECKRUF_SHOP}
                  {berlinCount > 0 ? (
                    <span className="sz-read-tab-count">{berlinCount}</span>
                  ) : null}
                </button>
                </>
              ) : null}
              {canOpenArchiv ? (
                <button
                  type="button"
                  role="tab"
                  aria-selected={false}
                  className="sz-read-tab sz-read-tab--phone"
                  onClick={() => onOpenArchiv?.()}
                >
                  Archiv
                  {archivCount > 0 ? (
                    <span className="sz-read-tab-count">{archivCount}</span>
                  ) : null}
                </button>
              ) : null}
              <button
                type="button"
                role="tab"
                aria-selected={readTab === 'notiz'}
                className={`sz-read-tab sz-read-tab--desktop${readTab === 'notiz' ? ' sz-read-tab--active' : ''}`}
                onClick={() => {
                  setReadTab('notiz');
                  setMobileShowChat(false);
                }}
              >
                Notiz
              </button>
              {canSeeAnweisung ? (
              <button
                type="button"
                role="tab"
                aria-selected={readTab === 'anweisung'}
                className={`sz-read-tab sz-read-tab--desktop${readTab === 'anweisung' ? ' sz-read-tab--active' : ''}${anweisungUnread && !canWriteAnweisung ? ' sz-read-tab--alert' : ''}`}
                onClick={openAnweisungTab}
              >
                Anweisung
                {anweisungUnread && !canWriteAnweisung ? (
                  <span className="sz-chip-count">Neu</span>
                ) : null}
              </button>
              ) : null}
            </div>
            {showNotePane ? null : (
              <>
                {canSeeAnweisung && anweisungUnread && !canWriteAnweisung ? (
                  <button type="button" className="sz-anweisung-alert" onClick={openAnweisungTab}>
                    Neue Anweisung – öffnen
                  </button>
                ) : null}
                <div className="sz-channel-row" role="tablist" aria-label="Kanäle und Filialen">
                  {(readTab === KUNDENRUECKMELDUNG_TAB
                    ? SOCIAL_CHANNELS.filter((c) => c.id === 'whatsapp')
                    : SOCIAL_CHANNELS
                  ).map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      role="tab"
                      aria-label={c.label}
                      title={c.label}
                      aria-selected={channel === c.id}
                      className={`sz-chip sz-chip--icon sz-chip--${c.id}${channel === c.id ? ' sz-chip--active' : ''}`}
                      onClick={() => setChannel(c.id)}
                    >
                      <ChannelIcon channel={c.id} />
                      {(() => {
                        const count = readTab === KUNDENRUECKMELDUNG_TAB && c.id === 'whatsapp'
                          ? rueckWhatsappCount
                          : (chipCountByChannel[c.id] || 0);
                        if (!count) return null;
                        return (
                          <span className={`sz-chip-count${showingGelesenChips ? ' sz-chip-count--read' : ''}`}>
                            {count}
                          </span>
                        );
                      })()}
                    </button>
                  ))}
                  {readTab === KUNDENRUECKMELDUNG_TAB ? (
                    <InboxFacetFilters
                      filter={rueckFilter}
                      onChange={setRueckFilter}
                      o2Options={rueckO2Options}
                      angebotOptions={rueckAngebotOptions}
                      counts={rueckFacetCounts}
                    />
                  ) : (
                  <>
                  <span className="sz-channel-row-sep" aria-hidden="true" />
                  <div className="sz-filiale-chips">
                    {NACHRICHTEN_FILIALE_GROUPS.map((group) => {
                      const id = filialeGroupChannelId(group);
                      const unread = unreadByChannel[id] || 0;
                      const count = chipCountByChannel[id] || 0;
                      const chip = (
                        <button
                          key={id}
                          type="button"
                          role="tab"
                          title={group.shop}
                          aria-label={count > 0 ? `${group.shop}, ${count} ${showingGelesenChips ? 'gelesen' : 'ungelesen'}` : group.shop}
                          aria-selected={channel === id}
                          className={`sz-chip sz-chip--shop${channel === id ? ' sz-chip--active' : ''}`}
                          onClick={() => {
                            setChannel(id);
                            if (readTab === 'notiz' || readTab === 'anweisung') return;
                            if (readTab === 'gelesen' || readTab === KUNDENRUECKMELDUNG_TAB) return;
                            setReadTab(unread > 0 ? 'ungelesen' : 'gelesen');
                          }}
                        >
                          {group.label}
                          {count > 0 ? (
                            <span className={`sz-chip-count${showingGelesenChips ? ' sz-chip-count--read' : ''}`}>
                              {count}
                            </span>
                          ) : null}
                        </button>
                      );
                      return chip;
                    })}
                  </div>
                  <label className="sz-filiale-select-wrap" htmlFor="sz-filiale-select">
                    <span className="visually-hidden">Filiale</span>
                    <select
                      id="sz-filiale-select"
                      className={`form-input sz-filiale-select${filialeGroupByChannel(channel) ? ' sz-filiale-select--active' : ''}`}
                      value={filialeGroupByChannel(channel) ? channel : ''}
                      onChange={(ev) => {
                        const id = ev.target.value;
                        if (!id) {
                          setChannel('whatsapp');
                          return;
                        }
                        setChannel(id);
                        if (readTab === 'notiz' || readTab === 'anweisung') return;
                        if (readTab === 'gelesen' || readTab === KUNDENRUECKMELDUNG_TAB) return;
                        const unread = unreadByChannel[id] || 0;
                        setReadTab(unread > 0 ? 'ungelesen' : 'gelesen');
                      }}
                    >
                      <option value="">Filiale</option>
                      {NACHRICHTEN_FILIALE_GROUPS.map((group) => {
                        const id = filialeGroupChannelId(group);
                        const count = chipCountByChannel[id] || 0;
                        const suffix = count > 0 ? ` (${count})` : '';
                        return (
                          <option key={id} value={id}>
                            {group.label}{suffix}
                          </option>
                        );
                      })}
                    </select>
                  </label>
                  {readTab === 'gelesen' ? (
                    <InboxFacetFilters
                      filter={gelesenFilter}
                      onChange={setGelesenFilter}
                      o2Options={rueckO2Options}
                      angebotOptions={rueckAngebotOptions}
                      counts={gelesenFacetCounts}
                    />
                  ) : null}
                  </>
                  )}
                </div>
                <label className="visually-hidden" htmlFor="sz-search">Posteingang suchen</label>
                <input
                  id="sz-search"
                  type="search"
                  className="form-input sz-search"
                  value={search}
                  onChange={(ev) => setSearch(ev.target.value)}
                  placeholder="Name, Nummer oder ID…"
                  autoComplete="off"
                />
              </>
            )}
          </div>
          {showNotePane ? (
            <div className="sz-note-pane">
              {showAnweisung ? (
                <>
                  {anweisungBanner && !canWriteAnweisung ? (
                    <p className="sz-anweisung-banner" role="status">Neue Anweisung</p>
                  ) : null}
                  <label className="visually-hidden" htmlFor="sz-inbox-anweisung">Anweisung</label>
                  <textarea
                    id="sz-inbox-anweisung"
                    className={`form-input sz-note-input${canWriteAnweisung ? '' : ' sz-note-input--readonly'}`}
                    value={inboxAnweisung}
                    readOnly={!canWriteAnweisung}
                    aria-readonly={!canWriteAnweisung}
                    onChange={(ev) => {
                      if (!canWriteAnweisung) return;
                      anweisungDirty.current = true;
                      anweisungSkipSave.current = false;
                      setInboxAnweisung(ev.target.value);
                    }}
                    onBlur={() => {
                      if (!canWriteAnweisung || !anweisungDirty.current) return;
                      saveInboxAnweisungApi(inboxAnweisung, { notify: true })
                        .then(() => {
                          anweisungDirty.current = false;
                        })
                        .catch(() => {});
                    }}
                    placeholder={
                      canWriteAnweisung
                        ? 'Anweisung an das Team schreiben…'
                        : 'Noch keine Anweisung.'
                    }
                    spellCheck="true"
                  />
                </>
              ) : (
                <>
                  <label className="visually-hidden" htmlFor="sz-inbox-notiz">Notiz</label>
                  <textarea
                    id="sz-inbox-notiz"
                    className="form-input sz-note-input"
                    value={inboxNotiz}
                    onChange={(ev) => setInboxNotiz(ev.target.value)}
                    placeholder="Notiz schreiben…"
                    spellCheck="true"
                  />
                </>
              )}
            </div>
          ) : (
          <>
          <ul className="sz-ticket-list" ref={ticketListRef}>
            {filtered.length === 0 ? (
              <li className="sz-empty">
                {search.trim()
                  ? 'Keine Treffer für Name, Nummer oder ID.'
                  : readTab === 'ungelesen'
                    ? 'Keine ungelesenen Nachrichten.'
                    : readTab === KUNDENRUECKMELDUNG_TAB
                      ? (rueckFilterActive
                        ? 'Keine Treffer für diese Filter.'
                        : 'Keine gelesenen Nachrichten älter als 24 Stunden.')
                      : gelesenFilterActive
                        ? 'Keine Treffer für diese Filter.'
                        : 'Keine gelesenen Nachrichten.'}
              </li>
            ) : (
              filtered.map((t) => {
                const last = t.messages?.[t.messages.length - 1];
                const selected = t.id === activeId;
                return (
                  <li key={t.id} className="sz-ticket-item">
                    <button
                      type="button"
                      className={`sz-ticket${selected ? ' sz-ticket--active' : ''}${t.unread ? ' sz-ticket--unread' : ''}`}
                      onClick={() => openTicket(t.id)}
                    >
                      <span className={`sz-ticket-channel sz-ticket-channel--${normalizeSocialChannel(t.channel)}`}>
                        <ChannelIcon channel={t.channel} />
                      </span>
                      <span className="sz-ticket-body">
                        <span className="sz-ticket-top">
                          <span className="sz-ticket-name">{t.customerName || t.rufnummer || 'Ohne Namen'}</span>
                          <time className="sz-ticket-time" dateTime={lastMessageAt(t)}>
                            {formatListTime(lastMessageAt(t))}
                          </time>
                        </span>
                        <span className="sz-ticket-meta">
                          <span className="sz-ticket-id">{displayTicketId(t)}</span>
                        </span>
                        <span className="sz-ticket-preview">
                          {ticketTyping(t.id, 'customer')
                            ? 'schreibt…'
                            : ticketTyping(t.id, 'agent')
                              ? 'Sie schreiben…'
                              : messagePreview(last)}
                        </span>
                      </span>
                      {t.unread ? <span className="sz-unread-dot" aria-label="ungelesen" /> : null}
                    </button>
                  </li>
                );
              })
            )}
          </ul>
          {showOldestScroll ? (
            <button
              type="button"
              className="sz-scroll-oldest"
              onClick={scrollToOldestTicket}
              aria-label="Zur ältesten Nachricht"
              title="Älteste Nachricht"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path fill="currentColor" d="M7.4 8.6L12 13.2l4.6-4.6L18 10l-6 6-6-6z" />
              </svg>
            </button>
          ) : null}
          </>
          )}
        </aside>

        <div className="sz-chat-pane">
          {!active ? (
            <div className="sz-chat-placeholder">
              <p>Posteingang: Nachricht wählen und direkt antworten. Die Fragen zum Ticket stehen rechts.</p>
            </div>
          ) : (
            <>
              <header className="sz-chat-head">
                <button type="button" className="sz-back" onClick={() => setMobileShowChat(false)}>
                  ← Nachrichten
                </button>
                <span className={`sz-ticket-channel sz-ticket-channel--${normalizeSocialChannel(active.channel)}`}>
                  <ChannelIcon channel={active.channel} />
                </span>
                <div className="sz-chat-head-text">
                  <h2 className="sz-chat-title">{active.customerName || active.rufnummer || 'Nachricht'}</h2>
                  <p className="sz-chat-sub">
                    <span className="sz-ticket-id">{displayTicketId(active)}</span>
                  </p>
                </div>
                <div className="sz-chat-more">
                  {chatMenuOpen ? (
                    <button
                      type="button"
                      className="sz-chat-more-backdrop"
                      aria-label="Menü schließen"
                      onClick={() => setChatMenuOpen(false)}
                    />
                  ) : null}
                  <button
                    type="button"
                    className="sz-chat-more-btn"
                    aria-label="Mehr"
                    aria-expanded={chatMenuOpen}
                    aria-haspopup="menu"
                    onClick={() => setChatMenuOpen((open) => !open)}
                  >
                    <svg viewBox="0 0 24 24" aria-hidden>
                      <path fill="currentColor" d="M12 8a2 2 0 110-4 2 2 0 010 4zm0 6a2 2 0 110-4 2 2 0 010 4zm0 6a2 2 0 110-4 2 2 0 010 4z" />
                    </svg>
                  </button>
                  {chatMenuOpen ? (
                    <div className="sz-chat-more-menu" role="menu">
                      <button
                        type="button"
                        role="menuitem"
                        className="sz-chat-more-item sz-chat-more-item--danger"
                        onClick={() => {
                          setChatMenuOpen(false);
                          deleteCustomerFromInbox(active);
                        }}
                      >
                        <span className="sz-chat-more-item-label">
                          <svg viewBox="0 0 24 24" aria-hidden>
                            <path
                              fill="currentColor"
                              d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"
                            />
                          </svg>
                          Löschen
                        </span>
                      </button>
                    </div>
                  ) : null}
                </div>
              </header>
              {mobileSheet ? (
                <div className="sz-chat-sheet">
                  <div className="sz-chat-sheet-bar">
                    <h3 className="sz-chat-sheet-title">{mobileSheet === 'anweisung' ? 'Anweisung' : 'Notiz'}</h3>
                  </div>
                  <div className="sz-note-pane">
                    {mobileSheet === 'anweisung' ? (
                      <>
                        {anweisungBanner && !canWriteAnweisung ? (
                          <p className="sz-anweisung-banner" role="status">Neue Anweisung</p>
                        ) : null}
                        <label className="visually-hidden" htmlFor="sz-chat-anweisung">Anweisung</label>
                        <textarea
                          id="sz-chat-anweisung"
                          className={`form-input sz-note-input${canWriteAnweisung ? '' : ' sz-note-input--readonly'}`}
                          value={inboxAnweisung}
                          readOnly={!canWriteAnweisung}
                          aria-readonly={!canWriteAnweisung}
                          onChange={(ev) => {
                            if (!canWriteAnweisung) return;
                            anweisungDirty.current = true;
                            anweisungSkipSave.current = false;
                            setInboxAnweisung(ev.target.value);
                          }}
                          onBlur={() => {
                            if (!canWriteAnweisung || !anweisungDirty.current) return;
                            saveInboxAnweisungApi(inboxAnweisung, { notify: true })
                              .then(() => {
                                anweisungDirty.current = false;
                              })
                              .catch(() => {});
                          }}
                          placeholder={
                            canWriteAnweisung
                              ? 'Anweisung an das Team schreiben…'
                              : 'Noch keine Anweisung.'
                          }
                          spellCheck="true"
                        />
                      </>
                    ) : (
                      <>
                        <label className="visually-hidden" htmlFor="sz-chat-notiz">Notiz</label>
                        <textarea
                          id="sz-chat-notiz"
                          className="form-input sz-note-input"
                          value={inboxNotiz}
                          onChange={(ev) => setInboxNotiz(ev.target.value)}
                          placeholder="Notiz schreiben…"
                          spellCheck="true"
                        />
                      </>
                    )}
                  </div>
                </div>
              ) : (
              <>
              <div
                className="sz-thread"
                ref={threadRef}
                onScroll={(ev) => {
                  const thread = ev.currentTarget;
                  stickThreadBottom.current = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 80;
                  if (thread.scrollTop < 48) loadOlderMessages();
                }}
              >
                {active.messagesPartial ? (
                  <button type="button" className="sz-thread-older" onClick={loadOlderMessages} disabled={olderBusy}>
                    {olderBusy ? 'Laden…' : 'Ältere Nachrichten'}
                  </button>
                ) : null}
                {(active.messages || []).map((m) => (
                  <div key={m.id} className={`sz-bubble sz-bubble--${m.from}${m.pending ? ' sz-bubble--pending' : ''}`}>
                    {m.auto === 'welcome' ? null : (
                      <p className="sz-bubble-author">
                        {m.from === 'agent' ? AGENT_CHAT_NAME : active.customerName}
                      </p>
                    )}
                    {messageImages(m).length ? (
                      <div className="sz-bubble-images">
                        {messageImages(m).map((img) => (
                          <button
                            key={img.id}
                            type="button"
                            className="sz-bubble-image"
                            onClick={() => setLightboxSrc(img.src)}
                          >
                            <img src={thumbMediaSrc(img.src)} alt="" loading="lazy" decoding="async" />
                          </button>
                        ))}
                      </div>
                    ) : null}
                    {messageVoices(m).length ? (
                      <div className="sz-bubble-voices">
                        {messageVoices(m).map((voice) => (
                          <VoicePlayer key={voice.id} voice={voice} />
                        ))}
                      </div>
                    ) : null}
                    {messageVideos(m).length ? (
                      <div className="sz-bubble-videos">
                        {messageVideos(m).map((video) => (
                          <video
                            key={video.id}
                            className="sz-bubble-video"
                            controls
                            playsInline
                            preload="metadata"
                          >
                            <source src={video.src} type={videoSourceType(video)} />
                          </video>
                        ))}
                      </div>
                    ) : null}
                    {messageFiles(m).length ? (
                      <div className="sz-bubble-files">
                        {messageFiles(m).map((file) => (
                          <a
                            key={file.id}
                            className="sz-bubble-file"
                            href={file.src}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {file.name || 'PDF'}
                          </a>
                        ))}
                      </div>
                    ) : null}
                    {m.text ? (
                      <p
                        className={`sz-bubble-text${m.locale === 'ar' ? ' sz-bubble-text--rtl' : ''}`}
                        dir={m.locale === 'ar' ? 'rtl' : undefined}
                        lang={m.locale === 'ar' ? 'ar' : undefined}
                      >
                        {linkifyText(m.text)}
                      </p>
                    ) : null}
                    {m.from === 'customer' && m.translation ? (
                      <p
                        className={`sz-bubble-translation${m.translationLang === 'ar' ? ' sz-bubble-text--rtl' : ''}`}
                        dir={m.translationLang === 'ar' ? 'rtl' : undefined}
                        lang={m.translationLang || undefined}
                      >
                        {linkifyText(m.translation)}
                      </p>
                    ) : null}
                    {m.from === 'customer' && translateErrorId === m.id && !m.translation ? (
                      <p className="sz-bubble-translate-error" role="alert">{translateErrorText || 'Übersetzung fehlgeschlagen.'}</p>
                    ) : null}
                    {m.from === 'agent' && m.deliveryStatus === 'failed' ? (
                      <p className="sz-bubble-translate-error" role="alert">
                        {m.deliveryError || 'Bei WhatsApp nicht angekommen.'}
                      </p>
                    ) : null}
                    <div className="sz-bubble-meta">
                      {m.from === 'customer' && m.text && !m.translation ? (
                        <button
                          type="button"
                          className="sz-bubble-translate"
                          onClick={() => translateCustomerMessage(m)}
                          disabled={Boolean(translatingId)}
                        >
                          {translatingId === m.id ? 'Übersetzen…' : 'Übersetzen'}
                        </button>
                      ) : null}
                      <time className="sz-bubble-time" dateTime={m.at}>{formatChatTime(m.at)}</time>
                      {m.from === 'agent' && m.auto !== 'welcome' && !m.pending ? (
                        <button
                          type="button"
                          className="sz-bubble-delete"
                          onClick={() => deleteMessage(active.id, m)}
                          aria-label="Eigene Nachricht löschen"
                        >
                          Löschen
                        </button>
                      ) : null}
                    </div>
                  </div>
                ))}
                {customerTyping ? (
                  <div className="sz-bubble sz-bubble--customer sz-bubble--typing">
                    <p className="sz-bubble-author">{active.customerName || 'Kunde'}</p>
                    <p className="sz-typing-line">
                      <TypingDots />
                      <span>schreibt gerade…</span>
                    </p>
                  </div>
                ) : null}
                {agentTyping ? (
                  <div className="sz-bubble sz-bubble--agent sz-bubble--typing">
                    <p className="sz-bubble-author">{AGENT_CHAT_NAME}</p>
                    <p className="sz-typing-line">
                      <TypingDots />
                      <span>Kunde sieht: schreibt gerade</span>
                    </p>
                  </div>
                ) : null}
              </div>

              <div className="sz-composer">
                <div className={`sz-quick-head${fragenOpen ? ' sz-quick-head--open' : ''}`}>
                  <button
                    type="button"
                    className="sz-quick-toggle"
                    aria-expanded={fragenOpen}
                    aria-label={fragenOpen ? 'Fragen schließen' : 'Fragen öffnen'}
                    onClick={() => {
                      setFragenOpen((open) => {
                        if (open) setChipEditing(false);
                        return !open;
                      });
                    }}
                  >
                    <svg className={`sz-quick-chevron${fragenOpen ? ' sz-quick-chevron--open' : ''}`} viewBox="0 0 24 24" aria-hidden>
                      <path fill="currentColor" d="M7.4 8.6L12 13.2l4.6-4.6L18 10l-6 6-6-6z" />
                    </svg>
                    Fragen
                  </button>
                  {fragenOpen ? (
                    <>
                      {canEditFragen ? (
                      <>
                      <button
                        type="button"
                        className={`sz-question-icon sz-phone-hide${chipEditing ? ' sz-question-icon--active' : ''}`}
                        onClick={() => setChipEditing((open) => !open)}
                        aria-pressed={chipEditing}
                        aria-label={chipEditing ? 'Fragen speichern' : 'Fragen bearbeiten'}
                        title={chipEditing ? 'Speichern' : 'Bearbeiten'}
                      >
                        {chipEditing ? (
                          <svg viewBox="0 0 24 24" aria-hidden>
                            <path fill="currentColor" d="M9 16.2L4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z" />
                          </svg>
                        ) : (
                          <svg viewBox="0 0 24 24" aria-hidden>
                            <path fill="currentColor" d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 000-1.41l-2.34-2.34a1 1 0 00-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z" />
                          </svg>
                        )}
                      </button>
                      {chipEditing ? (
                        <button
                          type="button"
                          className="sz-question-icon sz-phone-hide"
                          onClick={() => addQuestion(chipType, chatLocale, canAssignAlissarFragen && chipAlissarOnly ? 'alissar' : 'all')}
                          aria-label="Neue Frage hinzufügen"
                          title="Neue Frage hinzufügen"
                        >
                          <svg viewBox="0 0 24 24" aria-hidden>
                            <path fill="currentColor" d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z" />
                          </svg>
                        </button>
                      ) : null}
                      </>
                      ) : null}
                      <div className="sz-composer-langs" role="group" aria-label="Fragensprache">
                        {QUESTION_CHAT_LOCALES.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            className={`sz-lang-btn${chatLocale === item.id ? ' sz-lang-btn--active' : ''}`}
                            aria-pressed={chatLocale === item.id}
                            onClick={() => handleQuestionLocale(item.id)}
                          >
                            {item.short}
                          </button>
                        ))}
                      </div>
                    </>
                  ) : null}
                </div>
                {fragenOpen && chipEditing && canEditFragen ? (
                  <div className="sz-chip-edit-list">
                    {templateQuestions.map((q) => {
                      const options = questionDropdownOptions(q.field, questionConfig);
                      return (
                        <div key={q.field} className="sz-chip-edit">
                          <div className="sz-chip-edit__bar">
                            <input
                              className="form-input"
                              value={q.label}
                              aria-label="Frage"
                              onChange={(ev) => updateQuestion(q.field, {
                                label: ev.target.value,
                                text: q.text,
                                options: options || undefined
                              })}
                            />
                            <button
                              type="button"
                              className="sz-quick-remove sz-quick-remove--alone"
                              onClick={() => deleteQuestion(q.field, q.label)}
                              aria-label={`${q.label} löschen`}
                              title="Löschen"
                            >
                              ×
                            </button>
                          </div>
                          <label className="sz-template-options-label">
                            Fragentext
                            {q.type === 'textformat' ? (
                              <textarea
                                className="form-input sz-template-format"
                                rows={Math.min(14, Math.max(6, String(q.text || '').split('\n').length))}
                                value={q.text}
                                dir="auto"
                                aria-label="Fragentext"
                                onChange={(ev) => updateQuestion(q.field, {
                                  label: q.label,
                                  text: ev.target.value,
                                  options: options || undefined
                                })}
                              />
                            ) : (
                              <input
                                className="form-input"
                                value={q.text}
                                onChange={(ev) => updateQuestion(q.field, {
                                  label: q.label,
                                  text: ev.target.value,
                                  options: options || undefined
                                })}
                              />
                            )}
                          </label>
                          {q.field === 'angebot' ? (
                            <label className="sz-template-options-label">
                              Angebote und URLs
                              <AngebotLinksEditor
                                options={options || []}
                                links={questionConfig?.links?.angebot || {}}
                                onCommit={(next) => updateQuestion(q.field, {
                                  label: q.label,
                                  text: q.text,
                                  options: next.options.length ? next.options : options,
                                  links: next.links
                                })}
                              />
                            </label>
                          ) : options ? (
                            <label className="sz-template-options-label">
                              Dropdown-Werte
                              <textarea
                                className="form-input sz-template-options"
                                rows={Math.min(5, Math.max(2, options.length))}
                                defaultValue={options.join('\n')}
                                key={options.join('\n')}
                                onBlur={(ev) => {
                                  const next = ev.target.value.split('\n').map((line) => line.trim()).filter(Boolean);
                                  updateQuestion(q.field, {
                                    label: q.label,
                                    text: q.text,
                                    options: next.length ? next : options
                                  });
                                }}
                              />
                            </label>
                          ) : null}
                          {canAssignAlissarFragen && isCustomTicketField(q.field) ? (
                            <label className="sz-chip-audience">
                              <input
                                type="checkbox"
                                checked={q.audience === 'alissar'}
                                onChange={(ev) => updateQuestion(q.field, {
                                  label: q.label,
                                  text: q.text,
                                  options: options || undefined,
                                  audience: ev.target.checked ? 'alissar' : 'all'
                                })}
                              />
                              Nur Alissar Oklar
                            </label>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ) : null}
                {fragenOpen && !chipEditing ? (
                <div className={`sz-quick${chatLocale === 'ar' ? ' sz-quick--rtl' : ''}`}>
                  {sendQuestions.map((q) => (
                    <button
                      key={q.field}
                      type="button"
                      className="sz-quick-btn"
                      onClick={() => {
                        setDraft(q.text);
                        noteAgentTyping();
                        if (q.type !== 'textformat') return;
                        window.requestAnimationFrame(() => {
                          const el = composerRef.current;
                          if (!el) return;
                          el.style.height = 'auto';
                          el.style.height = `${Math.min(Math.max(el.scrollHeight, 72), 320)}px`;
                        });
                      }}
                    >
                      {q.label}
                    </button>
                  ))}
                </div>
                ) : null}
                {fragenOpen && chipEditing && canEditFragen ? (
                  <div className="sz-template-add sz-quick-add sz-template-add--dock">
                    <label className="sz-template-options-label">
                      Neue Frage – Feldtyp
                      <select
                        className="form-input"
                        value={chipType}
                        onChange={(ev) => setChipType(ev.target.value)}
                        aria-label="Feldtyp"
                      >
                        {QUESTION_FIELD_TYPES.map((item) => (
                          <option key={item.id} value={item.id}>{item.label}</option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      className="btn btn--primary btn--small"
                      onClick={() => addQuestion(chipType, chatLocale, canAssignAlissarFragen && chipAlissarOnly ? 'alissar' : 'all')}
                    >
                      Frage hinzufügen
                    </button>
                    {canAssignAlissarFragen ? (
                    <label className="sz-chip-audience">
                      <input
                        type="checkbox"
                        checked={chipAlissarOnly}
                        onChange={(ev) => setChipAlissarOnly(ev.target.checked)}
                      />
                      Nur Alissar Oklar
                    </label>
                    ) : null}
                  </div>
                ) : null}
                {pendingImages.length ? (
                  <div className="sz-pending-images">
                    {pendingImages.map((img) => (
                      <div key={img.id} className="sz-pending-image">
                        <img src={img.src} alt="" />
                        <button
                          type="button"
                          className="sz-pending-remove"
                          onClick={() => setPendingImages((prev) => prev.filter((item) => item.id !== img.id))}
                          aria-label="Bild entfernen"
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}
                {pendingFiles.length ? (
                  <div className="sz-pending-files">
                    {pendingFiles.map((file) => (
                      <div key={file.id} className="sz-pending-file">
                        <span>{file.kind === 'video' ? 'Video' : 'PDF'}: {file.name}</span>
                        <button
                          type="button"
                          className="sz-pending-remove"
                          onClick={() => setPendingFiles((prev) => {
                            revokePendingFile(file);
                            return prev.filter((item) => item.id !== file.id);
                          })}
                          aria-label="Datei entfernen"
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}
                {pendingVoice ? (
                  <div className="sz-pending-voice">
                    <VoicePlayer voice={pendingVoice} />
                    <button
                      type="button"
                      className="sz-pending-remove"
                      onClick={() => setPendingVoice(null)}
                      aria-label="Sprachnachricht entfernen"
                    >
                      ×
                    </button>
                  </div>
                ) : null}
                {recording ? (
                  <p className="sz-recording">Aufnahme… {formatVoiceDuration(recordSecs)} — erneut tippen zum Senden</p>
                ) : null}
                {voiceBusy && !recording ? (
                  <p className="sz-recording">Sprachnachricht wird vorbereitet…</p>
                ) : null}
                <div className={`sz-composer-field${composerRtl ? ' sz-composer-field--rtl' : ''}${draftSelection?.text ? ' sz-composer-field--selection' : ''}${draftTranslateError ? ' sz-composer-field--translate-error' : ''}`}>
                  {draftSelection?.text || draftPrev || draftTranslateError ? (
                  <div className="sz-composer-translate" onMouseDown={(ev) => ev.preventDefault()}>
                    {draftSelection?.text ? (
                      <div className="sz-composer-langs" role="group" aria-label="Markierten Text übersetzen">
                        {QUESTION_CHAT_LOCALES.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            className="sz-lang-btn"
                            onClick={() => translateDraftSelection(item.id)}
                            disabled={recording || voiceBusy || Boolean(translatingId)}
                            aria-label={`Nach ${item.sprache} übersetzen`}
                          >
                            {translatingId === 'draft' ? '…' : item.short}
                          </button>
                        ))}
                      </div>
                    ) : null}
                    {draftPrev ? (
                      <button
                        type="button"
                        className="sz-composer-translate-undo"
                        onClick={restoreDraftOriginal}
                        disabled={Boolean(translatingId)}
                      >
                        Original
                      </button>
                    ) : null}
                    {draftTranslateError ? (
                      <p className="sz-bubble-translate-error" role="alert">{draftTranslateError}</p>
                    ) : null}
                  </div>
                  ) : null}
                  <label className="visually-hidden" htmlFor="sz-reply">Antwort</label>
                  <textarea
                    id="sz-reply"
                    ref={composerRef}
                    className={`form-input sz-composer-input${composerRtl ? ' sz-composer-input--rtl' : ''}`}
                    rows={2}
                    value={draft}
                    onChange={(ev) => {
                      setDraft(ev.target.value);
                      if (!ev.target.value) resetComposerHeight();
                      setCursorAt(ev.target.selectionStart || 0);
                      setDraftSelection(null);
                      if (draftPrev) setDraftPrev('');
                      if (draftTranslateError) setDraftTranslateError('');
                      noteAgentTyping();
                    }}
                    onSelect={(ev) => {
                      setCursorAt(ev.target.selectionStart || 0);
                      rememberDraftSelection(ev.target);
                    }}
                    onClick={(ev) => {
                      setCursorAt(ev.target.selectionStart || 0);
                      const start = ev.target.selectionStart ?? 0;
                      const end = ev.target.selectionEnd ?? 0;
                      if (end <= start) setDraftSelection(null);
                    }}
                    onKeyUp={(ev) => {
                      setCursorAt(ev.target.selectionStart || 0);
                      rememberDraftSelection(ev.target);
                    }}
                    onKeyDown={handleComposerKey}
                    onPaste={handleComposerPaste}
                    placeholder={chatLocale === 'ar' ? 'اكتب الرد' : chatLocale === 'en' ? 'Write a reply' : 'Antwort schreiben'}
                    disabled={voiceBusy}
                    dir={composerRtl ? 'rtl' : 'ltr'}
                    lang={composerRtl ? 'ar' : chatLocale === 'en' ? 'en' : 'de'}
                  />
                  {mentionItems.length ? (
                    <ul className="sz-mention" role="listbox" aria-label="Angebot wählen">
                      {mentionItems.map((item, index) => (
                        <li key={`${item.label}-${item.locale}`}>
                          <button
                            type="button"
                            className={`sz-mention-item${index === mentionHi ? ' sz-mention-item--active' : ''}`}
                            onMouseDown={(ev) => {
                              ev.preventDefault();
                              applyMention(item);
                            }}
                          >
                            <span className="sz-mention-name">{item.label}</span>
                            <span className="sz-mention-locale">{item.locale === 'ar' ? 'AR' : 'DE'}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  <div className="sz-composer-actions">
                    <button
                      type="button"
                      className="sz-attach-btn"
                      onClick={() => imageInputRef.current?.click()}
                      disabled={recording || voiceBusy}
                      aria-label="Bild, Video oder PDF senden"
                      title="Bild, Video oder PDF"
                    >
                      <svg viewBox="0 0 24 24" aria-hidden>
                        <path
                          fill="currentColor"
                          d="M21 19V5a2 2 0 00-2-2H5a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5l3.5-4.5z"
                        />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className={`sz-attach-btn${recording ? ' sz-attach-btn--recording' : ''}`}
                      onClick={toggleRecording}
                      disabled={voiceBusy}
                      aria-label={recording ? 'Aufnahme stoppen und senden' : pendingVoice ? 'Sprachnachricht senden' : 'Sprachnachricht aufnehmen'}
                      title={recording ? 'Aufnahme stoppen und senden' : pendingVoice ? 'Sprachnachricht senden' : 'Sprachnachricht aufnehmen'}
                    >
                      <svg viewBox="0 0 24 24" aria-hidden>
                        <path
                          fill="currentColor"
                          d="M12 14a3 3 0 003-3V6a3 3 0 10-6 0v5a3 3 0 003 3zm5-3a5 5 0 01-10 0H5a7 7 0 0014 0h-2zm-5 8a1 1 0 001-1h2a3 3 0 01-3 3 3 3 0 01-3-3h2a1 1 0 001 1z"
                        />
                      </svg>
                    </button>
                    <input
                      ref={imageInputRef}
                      type="file"
                      accept="image/*,video/mp4,video/quicktime,.pdf,application/pdf"
                      multiple
                      hidden
                      onChange={handleOwnImages}
                    />
                    <button
                      type="button"
                      className="sz-send"
                      onClick={sendReply}
                      disabled={recording || voiceBusy || (!draft.trim() && pendingImages.length === 0 && !pendingVoice && pendingFiles.length === 0)}
                      aria-label="Senden"
                      title="Senden"
                    >
                      <svg viewBox="0 0 24 24" aria-hidden>
                        <path fill="currentColor" d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z" />
                      </svg>
                      <span className="sz-send-label">Senden</span>
                    </button>
                  </div>
                </div>
              </div>
              </>
              )}
            </>
          )}
        </div>

        <aside className="sz-questions" aria-label="Ticket erstellen">
            {isManualTicket ? (
            <div className="sz-questions-create">
                <button
                  type="button"
                  className="btn btn--secondary btn--small sz-questions-create-btn"
                  onClick={cancelManualTicket}
                >
                  Abbrechen
                </button>
            </div>
            ) : null}
            <div className="sz-questions-titlebar">
              <h3 className="sz-questions-title">Ticket erstellen</h3>
              <div className="sz-questions-titlebar-actions">
              {canOpenOffen && active && isLeadInNeu(active) ? (
                <button
                  type="button"
                  className="btn btn--outline btn--small"
                  onClick={() => onOpenTicket?.(active.id)}
                >
                  Zum Ticket
                </button>
              ) : null}
              {canEditFragen && active ? (
              <div className="sz-questions-titlebar-actions sz-phone-hide">
              <button
                type="button"
                className={`sz-question-icon${templateEditing ? ' sz-question-icon--active' : ''}`}
                onClick={() => setTemplateEditing((open) => !open)}
                aria-pressed={templateEditing}
                aria-label={templateEditing ? 'Ticket speichern' : 'Ticket bearbeiten'}
                title={templateEditing ? 'Speichern' : 'Bearbeiten'}
              >
                {templateEditing ? (
                  <svg viewBox="0 0 24 24" aria-hidden>
                    <path fill="currentColor" d="M9 16.2L4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 24 24" aria-hidden>
                    <path fill="currentColor" d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 000-1.41l-2.34-2.34a1 1 0 00-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z" />
                  </svg>
                )}
              </button>
              {templateEditing ? (
                <button
                  type="button"
                  className="sz-question-icon"
                  onClick={() => addQuestion('text')}
                  aria-label="Neue Frage hinzufügen"
                  title="Neue Frage hinzufügen"
                >
                  <svg viewBox="0 0 24 24" aria-hidden>
                    <path fill="currentColor" d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z" />
                  </svg>
                </button>
              ) : null}
              </div>
              ) : null}
              </div>
            </div>
            <div className="sz-questions-body">
            {active && answers && !templateEditing ? (
              <div className="sz-questions-meta">
                <div className="form-group sz-qfield">
                  <label htmlFor="sz-ticket-mitarbeiter" className="sz-qfield__label">Mitarbeiter</label>
                  <input
                    id="sz-ticket-mitarbeiter"
                    className="form-input"
                    value={mitarbeiterLabel === '—' ? '' : mitarbeiterLabel}
                    readOnly
                    aria-readonly="true"
                    aria-label="Mitarbeiter"
                  />
                </div>
                <div className="form-group sz-qfield">
                  <label htmlFor="sz-ticket-filiale" className="sz-qfield__label">Filiale</label>
                  <StatusShopSelect
                    id="sz-ticket-filiale"
                    shop={active.shop}
                    ticketStatus={keinVerkaufNeedsNotiz ? NACHRICHTEN_KEIN_VERKAUF : active.ticketStatus}
                    shops={nachrichtShops}
                    onChange={(value) => handleStatusOrShop(active.id, value)}
                    ariaLabel="Filiale"
                    disabled={!filialeReady}
                  />
                </div>
              </div>
            ) : null}
            {filialeHint ? (
              <p className="vorvertrag-step-required-hint">{filialeHint}</p>
            ) : null}
            {active && answers ? (
            <LeadFragenForm
              embedded
              answers={answers}
              onChange={patchAnswer}
              onFieldBlur={(field, value) => {
                if (field !== 'marketingNotiz' || !keinVerkaufNeedsNotiz || !active) return;
                if (!String(value || '').trim()) return;
                handleStatusOrShop(active.id, NACHRICHTEN_KEIN_VERKAUF, { marketingNotiz: value });
              }}
              questionConfig={questionConfig}
              questionLocale="de"
              idPrefix="sz-ticket"
              requiredFields={marketingNotizRequired ? ['marketingNotiz'] : []}
              templateEditing={canEditFragen && templateEditing}
              onQuestionDelete={(field, label) => deleteQuestion(field, label, 'de')}
              onQuestionAdd={(type) => addQuestion(type, 'de')}
              onQuestionUpdate={(field, patch) => updateQuestion(field, patch, 'de')}
              onQuestionMove={(field, direction) => {
                setQuestionConfig((prev) => {
                  const order = visibleQuestionOrder(prev);
                  const index = order.indexOf(field);
                  const nextIndex = index + direction;
                  if (index < 0 || nextIndex < 0 || nextIndex >= order.length) return prev;
                  const next = [...order];
                  const [item] = next.splice(index, 1);
                  next.splice(nextIndex, 0, item);
                  const hidden = (prev.hidden || []).filter((id) => !next.includes(id));
                  return { ...prev, order: [...next, ...hidden] };
                });
              }}
            />
            ) : null}
            {active && Object.keys(active.autoAnswers || {}).length ? (
              <>
                {Object.entries(active.autoAnswers).some(([, entry]) => isPhoneAutoLabel(entry?.label) && !isBareTelefonnummerLabel(entry?.label) && String(entry?.value || '').trim()) ? (
                  <div className="sz-questions-form">
                    {Object.entries(active.autoAnswers)
                      .sort((a, b) => phoneAutoRank(a[1]?.label) - phoneAutoRank(b[1]?.label))
                      .map(([id, entry]) => {
                      const value = String(entry?.value || '').trim();
                      if (!value || !isPhoneAutoLabel(entry?.label) || isBareTelefonnummerLabel(entry?.label)) return null;
                      return (
                        <AutoPhoneField
                          key={id}
                          id={`sz-auto-${id}`}
                          label={entry?.label || id}
                          value={value}
                          onCommit={(next) => {
                            patchTicket(active.id, (t) => ({
                              ...t,
                              autoAnswers: {
                                ...(t.autoAnswers || {}),
                                [id]: { ...(t.autoAnswers?.[id] || entry), value: next }
                              }
                            }));
                          }}
                        />
                      );
                    })}
                  </div>
                ) : null}
                {Object.entries(active.autoAnswers).some(([, entry]) => !isPhoneAutoLabel(entry?.label) && String(entry?.value || '').trim()) ? (
                  <div className="sz-auto-answers">
                    {Object.entries(active.autoAnswers).map(([id, entry]) => {
                      const value = String(entry?.value || '').trim();
                      if (!value || isPhoneAutoLabel(entry?.label)) return null;
                      return (
                        <p key={id} className="sz-auto-answers__row">
                          <span>{entry?.label || id}</span>
                          {value}
                        </p>
                      );
                    })}
                  </div>
                ) : null}
              </>
            ) : null}
            </div>
          </aside>
      </div>
      {lightboxSrc ? (
        <button
          type="button"
          className="sz-lightbox"
          onClick={() => setLightboxSrc('')}
          aria-label="Bild schließen"
        >
          <img src={lightboxSrc} alt="" />
        </button>
      ) : null}
    </section>
  );
};

export default CallcenterNachrichten;
