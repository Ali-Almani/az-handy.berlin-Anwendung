// Verfügbare Rollen im System
export const ROLES = {
  ADMINISTRATOR: 'Administrator',
  BUERO_MITARBEITER: 'Büro Mitarbeiter',
  MARKETING: 'Marketing',
  SOCIAL_MEDIA: 'Mitarbeiter social media',
  TEAMLEITER_SOCIAL_MEDIA: 'Teamleiter social media',
  CALLCENTER: 'Callcenter',
  SHOPS: 'Shops',
  BUCHHALTUNG: 'Buchhaltung',
  EINKAUF: 'Einkauf',
  PARTNER: 'Partner',
  TEAMLEITER_SHOP: 'Teamleiter shop',
  MITARBEITER_SHOP: 'Mitarbeiter shop'
};

export function parseRolesField(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      return value.split(',').map((part) => part.trim()).filter(Boolean);
    }
  }
  return [];
}

/** Alle Rollen eines Benutzers (aktuelle Rolle plus zusätzliche). Bestehende Rolle bleibt erhalten. */
export function userRoles(user) {
  const primary = String(user?.role || '').replace(/\u00a0/g, ' ').trim();
  const extra = parseRolesField(user?.roles);
  const out = [];
  const add = (raw) => {
    const value = String(raw || '').replace(/\u00a0/g, ' ').trim();
    if (value && !out.includes(value)) out.push(value);
  };
  add(primary);
  extra.forEach(add);
  return out;
}

function rolesEquivalent(a, b) {
  const na = normRole(a);
  const nb = normRole(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  return na.includes('admin') && nb.includes('admin');
}

export function selectedRoleValues(user) {
  return userRoles(user).map((role) => {
    if (String(role).toLowerCase().includes('admin')) return ROLES.ADMINISTRATOR;
    const match = ROLE_OPTIONS.find((opt) => rolesEquivalent(opt.value, role));
    return match ? match.value : role;
  }).filter((role, index, list) => role && list.indexOf(role) === index);
}

export function pickPrimaryRole(existingRole, selected) {
  const current = String(existingRole || '').replace(/\u00a0/g, ' ').trim();
  const list = (Array.isArray(selected) ? selected : []).map((role) => String(role || '').trim()).filter(Boolean);
  if (current && list.some((role) => rolesEquivalent(role, current))) return current;
  return list[0] || current || ROLES.MARKETING;
}

function anyUserRole(user, predicate) {
  return userRoles(user).some((role) => predicate(role, normRole(role)));
}

/** Rollen-Vergleich (analog Server): NBSP, Bindestrich, Unicode */
const normRole = (role) => {
  const s = String(role || '')
    .replace(/\u00a0/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/[-_/]+/g, ' ')
    .replace(/\s+/g, ' ');
  try {
    return s.normalize('NFD').replace(/\p{M}/gu, '');
  } catch {
    return s.replace(/ü/g, 'u').replace(/ö/g, 'o').replace(/ä/g, 'a');
  }
};

import {
  EINSATZ_ORT_OPTIONS,
  EINSATZ_ORT_SORT_ORDER,
  normalizeEinsatzOrt
} from '../constants/einsatzorte';

export { EINSATZ_ORT_OPTIONS };

/** Uniform-Größen / Größenoptionen (Einstellungen, Rolle Mitarbeiter shop) */
export const TSHIRT_GROESSE_OPTIONS = [
  { value: '', label: '– Bitte wählen –' },
  { value: 'S', label: 'S' },
  { value: 'M', label: 'M' },
  { value: 'L', label: 'L' },
  { value: 'XL', label: 'XL' },
  { value: '2XL', label: '2XL' },
  { value: '3XL', label: '3XL' },
  { value: '4XL', label: '4XL' },
  { value: '5XL', label: '5XL' }
];

const EINSATZ_ORT_ORDER = EINSATZ_ORT_SORT_ORDER;

/** Sortierung wie in der Benutzerverwaltung: zuerst nach Einsatzort, dann Name. */
export const sortUsersByEinsatzOrt = (users) => {
  return [...users].sort((a, b) => {
    const aOrt = normalizeEinsatzOrt(a.einsatz_ort);
    const bOrt = normalizeEinsatzOrt(b.einsatz_ort);
    const aIdx = aOrt ? EINSATZ_ORT_ORDER.indexOf(aOrt) : 999;
    const bIdx = bOrt ? EINSATZ_ORT_ORDER.indexOf(bOrt) : 999;
    if (aIdx !== bIdx) return aIdx - bIdx;
    return (a.name || '').localeCompare(b.name || '');
  });
};

// Rollen als Array für Dropdown
export const ROLE_OPTIONS = [
  { value: ROLES.ADMINISTRATOR, label: 'Administrator' },
  { value: ROLES.BUERO_MITARBEITER, label: 'Büro Mitarbeiter' },
  { value: ROLES.TEAMLEITER_SHOP, label: 'Teamleiter shop' },
  { value: ROLES.MITARBEITER_SHOP, label: 'Mitarbeiter shop' },
  { value: ROLES.TEAMLEITER_SOCIAL_MEDIA, label: 'Teamleiter social media' },
  { value: ROLES.SOCIAL_MEDIA, label: 'Mitarbeiter social media' },
  { value: ROLES.MARKETING, label: 'Marketing' },
  { value: ROLES.CALLCENTER, label: 'Callcenter' },
  { value: ROLES.BUCHHALTUNG, label: 'Buchhaltung' },
  { value: ROLES.EINKAUF, label: 'Einkauf' },
  { value: ROLES.PARTNER, label: 'Partner' }
];

// Prüfe ob Benutzer Admin ist (inkl. Tippfehler "Adminstrator" und alle admin-Varianten)
export const isAdmin = (user) => {
  if (!user) return false;
  if (user.email && String(user.email).toLowerCase() === 'admin@az-handy.berlin') return true;
  return anyUserRole(user, (role) => String(role || '').toLowerCase().includes('admin'));
};

// Prüfe ob Benutzer Mitarbeiter shop ist
export const isMitarbeiterShop = (user) => {
  if (!user) return false;
  return anyUserRole(user, (role, k) => role === ROLES.MITARBEITER_SHOP || k === 'mitarbeiter shop');
};

/** IMEI „Sonder IMEI“ / Freigaben: Tab nur für Rolle Mitarbeiter shop */
export const canViewSonderImeiShopTab = (user) => isMitarbeiterShop(user);

/** Büro/Admin: Popup mit ältesten IMEIs zur Freigabe als Sonder IMEI */
export const canManageSonderImeiOfficePopup = (user) => {
  if (!user) return false;
  return isAdmin(user) || isBüroMitarbeiter(user);
};

/** Rolle Marketing (exakt, inkl. NBSP-Normalisierung über trim-Vergleich auf ROLES) */
export const isMarketing = (user) => {
  if (!user) return false;
  return anyUserRole(user, (role) => String(role || '').replace(/\u00a0/g, ' ').trim() === ROLES.MARKETING);
};

export const isSocialMedia = (user) => {
  if (!user) return false;
  return anyUserRole(user, (role, k) => (
    role === ROLES.SOCIAL_MEDIA || k === 'mitarbeiter social media' || k === 'social media'
  ));
};

export const isTeamleiterSocialMedia = (user) => {
  if (!user) return false;
  return anyUserRole(user, (role, k) => (
    role === ROLES.TEAMLEITER_SOCIAL_MEDIA
    || k === 'teamleiter social media'
    || (k.includes('teamleiter') && k.includes('social media'))
  ));
};

/** Ticketing / Nachrichten: Administrator, Mitarbeiter social media, Teamleiter social media */
export const canAccessTicketingSystem = (user) => {
  if (!user) return false;
  return isAdmin(user) || isSocialMedia(user) || isTeamleiterSocialMedia(user);
};

/** Volles Ticketing (Erstellen, Offen, Archiv, Vorlagen): Administrator und Teamleiter social media */
export const canManageTicketingSystem = (user) => {
  if (!user) return false;
  return isAdmin(user) || isTeamleiterSocialMedia(user);
};

/** Offen-Tab: Administrator, Teamleiter social media, Mitarbeiter social media */
export const canViewTicketingOffen = (user) => {
  if (!user) return false;
  return canManageTicketingSystem(user) || isSocialMedia(user);
};

/** Bearbeiten-Icon für Vorlage–Fragen in Nachrichten (nicht für Mitarbeiter social media) */
export const canEditTicketingFragen = canManageTicketingSystem;

function normalizePersonName(value) {
  return String(value || '')
    .replace(/\u00a0/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

const ANWEISUNG_TEAMLEITER_ALLOW_NAME = 'alissar oklar';
const ALI_ALMANI_ADMIN_NAME = 'ali almani';

export const isAnweisungTeamleiterAllow = (user) => {
  const name = normalizePersonName(user?.name);
  if (name === ANWEISUNG_TEAMLEITER_ALLOW_NAME) return true;
  return name.includes('oklar') && (name.includes('alissar') || name.includes('alisar'));
};

export const isAliAlmaniAdmin = (user) => (
  Boolean(user) && isAdmin(user) && normalizePersonName(user?.name) === ALI_ALMANI_ADMIN_NAME
);

/** Automatisierte Abfrage nur für Administrator. */
export const canManageAutoAbfrage = (user) => isAdmin(user);

/** Anweisung sichtbar: Admin und Mitarbeiter SM; Teamleiter SM nur Alissar Oklar. */
export const canSeeTicketingAnweisung = (user) => {
  if (!user) return false;
  if (isAdmin(user)) return true;
  if (isTeamleiterSocialMedia(user)) return isAnweisungTeamleiterAllow(user);
  return isSocialMedia(user);
};

/** Anweisung schreiben: Administrator und Alissar Oklar (Teamleiter social media). */
export const canWriteTicketingAnweisung = (user) => {
  if (!user) return false;
  if (isAdmin(user)) return true;
  return isTeamleiterSocialMedia(user) && isAnweisungTeamleiterAllow(user);
};

// Prüfe ob Benutzer Teamleiter shop ist
export const isTeamleiterShop = (user) => {
  if (!user) return false;
  return anyUserRole(user, (role, k) => (
    role === ROLES.TEAMLEITER_SHOP
    || k === 'teamleiter shop'
    || (k.includes('teamleiter') && k.includes('shop'))
  ));
};

/** IMEI-Limit in der Benutzerverwaltung: nur Mitarbeiter shop und Teamleiter shop */
export const canHaveImeiLimit = (userOrRoles) => {
  const list = Array.isArray(userOrRoles)
    ? userOrRoles.map((role) => String(role || '').replace(/\u00a0/g, ' ').trim())
    : userRoles(userOrRoles);
  return list.some((role) => {
    const k = normRole(role);
    return k === 'mitarbeiter shop' || k === 'teamleiter shop';
  });
};

// Prüfe ob Benutzer Büro Mitarbeiter ist
export const isBüroMitarbeiter = (user) => {
  if (!user) return false;
  return anyUserRole(user, (role, k) => {
    if (role === ROLES.BUERO_MITARBEITER) return true;
    if (k === 'buro mitarbeiter' || k === 'buro') return true;
    return k.includes('buro') && k.includes('mitarbeiter');
  });
};

/** Rolle Partner: in der Oberfläche nur Formular Center (plus Einstellungen). */
export const isPartner = (user) => {
  if (!user) return false;
  const roles = userRoles(user);
  if (!roles.length) return false;
  return roles.every((role) => role === ROLES.PARTNER || normRole(role) === 'partner');
};

/**
 * IMEI-Verlauf Server-Aktionen (PATCH …/history-action): nur Rolle zählt.
 * Nicht {@link isAdmin} mit E-Mail-Fallback — sonst PATCH von „Mitarbeiter“-Konten mit Admin-Mail → 403.
 */
export const canActAsImeiOfficeForHistory = (user) => {
  if (!user) return false;
  if (isAdmin(user) || isBüroMitarbeiter(user) || isTeamleiterShop(user)) return true;
  return false;
};

// Prüfe ob Benutzer IMEI-Seite sehen darf – alle eingeloggten Benutzer (gemeinsame Liste nach Büro-Upload)
export const canAccessImeis = (user) => {
  return !!user;
};

/**
 * IMEI-Link (Navbar) und IMEI-Seite: für alle außer Benutzer mit Einsatzort Zentrale
 * (ohne Rolle Administrator/Büro). Admin und Büro sehen die Liste immer – auch in Zentrale.
 */
export const canAccessImeisList = (user) => {
  if (!user) return false;
  if (isAdmin(user) || isBüroMitarbeiter(user)) return true;
  return String(user.einsatz_ort || '').trim() !== 'Zentrale';
};

/** Voucher-Navbar + Seite: gleiche Regel wie IMEI-Liste */
export const canAccessVoucherList = canAccessImeisList;

/**
 * Voucher eintragen / Anfrage an Büro (Avatar-Menü): alle außer Zentrale, nicht Büro/Admin.
 */
export const canSubmitVoucherManualRequest = (user) => {
  if (!user) return false;
  if (isAdmin(user) || isBüroMitarbeiter(user)) return false;
  return String(user.einsatz_ort || '').trim() !== 'Zentrale';
};

/** Voucher-Verlauf: Aktionen für andere Benutzer (Server prüft erneut) – Büro, Admin, Teamleiter shop */
export const canUpdateVoucherHistoryForOthers = (user) => {
  if (!user) return false;
  return isAdmin(user) || isBüroMitarbeiter(user) || isTeamleiterShop(user);
};

// Prüfe ob Benutzer Export und Alle löschen sehen darf (Admin, Teamleiter, Büro Mitarbeiter)
export const canUseImeiAdvancedActions = (user) => {
  if (!user) return false;
  return isAdmin(user) || isTeamleiterShop(user) || isBüroMitarbeiter(user);
};

// Prüfe ob Benutzer Bestand-Button (IMEI) sehen darf – Administrator und Büro Mitarbeiter
export const canSeeBestand = (user) => {
  if (!user) return false;
  return isAdmin(user) || isBüroMitarbeiter(user);
};

// Prüfe ob Benutzer Dashboard sehen darf (Navbar + Route: nur Administrator und Büro Mitarbeiter)
export const canAccessDashboard = (user) => {
  if (!user) return false;
  return isAdmin(user) || isBüroMitarbeiter(user);
};

// Prüfe ob Benutzer Excel-Upload sehen darf (Büro Mitarbeiter und Administrator)
export const canShowExcelUpload = (user) => {
  if (!user) return false;
  return isBüroMitarbeiter(user) || isAdmin(user);
};

// Prüfe ob Benutzer Dashboard-Notizen (TextEditor) sehen darf (nur Admin)
export const canShowDashboardNotes = (user) => {
  return isAdmin(user);
};

// Einstellungen: Alle eingeloggten Benutzer (Profil/Passwort); Benutzerverwaltung liegt im Dashboard (Admin)
