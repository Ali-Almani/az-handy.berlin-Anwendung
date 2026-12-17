import { compactShopLabel, displayTicketId, phoneDigits, shopOptionLabel } from './callcenterLeadData';
import { emptyMnpDetails, mnpDetailsFromEingabe } from './mnpConstants';
import { normalizeMitOhne } from './vorvertragGeraeteUtils';

export function customerLabel(entry) {
  const name = [entry?.kundeVorname, entry?.kundeNachname].filter(Boolean).join(' ').trim();
  return name || 'Unbekannter Kunde';
}

export function customerKey(entry) {
  const vorname = String(entry?.kundeVorname ?? '').trim().toLowerCase();
  const nachname = String(entry?.kundeNachname ?? '').trim().toLowerCase();
  const epos = String(entry?.eingabeDetails?.eposKundenummer ?? entry?.eposKundenummer ?? '').trim().toLowerCase();
  if (epos) return `epos:${epos}`;
  return `name:${vorname}|${nachname}`;
}

function searchDigitVariants(value) {
  const raw = String(value ?? '').replace(/\D/g, '');
  const variants = new Set();
  const add = (digits) => {
    const next = String(digits || '').replace(/\D/g, '');
    if (next.length >= 4) variants.add(next);
  };
  add(raw);
  add(phoneDigits(value));
  if (raw.startsWith('49') && raw.length > 4) add(`0${raw.slice(2)}`);
  if (raw.startsWith('0')) add(`49${raw.slice(1)}`);
  return [...variants];
}

function archiveSearchHaystack(entry) {
  const id = String(entry?.id ?? '').trim();
  const ticketNr = String(entry?.ticketNr ?? '').trim();
  const shownId = displayTicketId(entry);
  const shops = [entry?.shop, entry?.filiale, entry?.shop1, entry?.shop2]
    .map((value) => String(value || '').trim())
    .filter(Boolean);
  const people = [
    entry?.mitarbeiterName,
    entry?.shopMitarbeiter,
    ...(Array.isArray(entry?.mitarbeiterNames) ? entry.mitarbeiterNames : []),
    ...(Array.isArray(entry?.shopMitarbeiterNames) ? entry.shopMitarbeiterNames : [])
  ];
  const lastMessage = Array.isArray(entry?.messages) ? entry.messages[entry.messages.length - 1] : null;
  return [
    customerLabel(entry),
    entry?.kundeVorname,
    entry?.kundeNachname,
    entry?.customerName,
    entry?.handle,
    entry?.channel,
    entry?.rufnummer,
    entry?.waId,
    entry?.angebot,
    entry?.produktNotiz,
    entry?.stadt,
    entry?.marketingNotiz,
    entry?.preview,
    lastMessage?.text,
    ...shops,
    ...shops.flatMap((shop) => [shopOptionLabel(shop), compactShopLabel(shop)]),
    ...people,
    id,
    ticketNr,
    shownId,
    id.replace(/[^a-z0-9]/gi, ''),
    ticketNr.replace(/[^a-z0-9]/gi, ''),
    String(shownId || '').replace(/[^a-z0-9]/gi, '')
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

export function entryMatchesCustomerNameSearch(entry, query) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return true;
  const terms = q.split(/\s+/).filter(Boolean);
  const haystack = archiveSearchHaystack(entry);
  if (terms.every((term) => haystack.includes(term))) return true;
  const compactQuery = q.replace(/[^a-z0-9äöüß]/gi, '');
  const compactHaystack = haystack.replace(/[^a-z0-9äöüß]/gi, '');
  if (compactQuery.length >= 2 && compactHaystack.includes(compactQuery)) return true;
  const qDigits = q.replace(/\D/g, '');
  if (qDigits.length >= 4) {
    const needles = searchDigitVariants(q);
    const nums = [entry?.rufnummer, entry?.handle, entry?.waId, entry?.id, entry?.ticketNr, displayTicketId(entry)]
      .flatMap((value) => searchDigitVariants(value));
    if (needles.some((needle) => nums.some((hay) => hay.includes(needle)))) return true;
  }
  return false;
}

/** Eindeutige Kunden aus bestehenden Vorverträgen (neueste Daten pro Schlüssel). */
export function buildCustomerCatalog(entries = []) {
  const byKey = new Map();
  for (const entry of entries) {
    const label = customerLabel(entry);
    if (label === 'Unbekannter Kunde') continue;
    const key = customerKey(entry);
    const existing = byKey.get(key);
    const entryTs = Date.parse(entry?.updatedAt || entry?.createdAt || 0) || 0;
    const existingTs = existing ? Date.parse(existing.entry?.updatedAt || existing.entry?.createdAt || 0) || 0 : -1;
    if (!existing || entryTs >= existingTs) {
      byKey.set(key, { key, label, entry });
    }
  }
  return [...byKey.values()].sort((a, b) => a.label.localeCompare(b.label, 'de'));
}

export function filterCustomerCatalogByName(catalog, query) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return [];
  return catalog.filter(({ entry }) => entryMatchesCustomerNameSearch(entry, query));
}

export function filterCustomerCatalog(catalog, query) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return catalog;
  return catalog.filter(({ label, entry }) => {
    const e = entry?.eingabeDetails || {};
    const haystack = [
      label,
      entry?.kundeVorname,
      entry?.kundeNachname,
      e.eposKundenummer,
      e.passNummer,
      e.iban
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}

/** Kundendaten aus Archiv übernehmen – Datum/Filiale bleiben vom neuen Vorvertrag. */
export function customerPatchFromEntry(entry, currentForm = {}) {
  const e = entry?.eingabeDetails || {};
  return {
    kundeVorname: entry?.kundeVorname || '',
    kundeNachname: entry?.kundeNachname || '',
    nationalitaet: e.nationalitaet || '',
    passNummer: e.passNummer || '',
    passAblaufDatum: e.passAblaufDatum || '',
    iban: e.iban || '',
    ibanInhaber: e.ibanInhaber || '',
    eposKundenummer: e.eposKundenummer || '',
    datum: currentForm.datum,
    filiale: currentForm.filiale
  };
}

/** Alle relevanten Felder aus Archiv-Vorvertrag für neuen Wizard (bearbeitbar). */
export function wizardPatchFromArchiveEntry(entry, currentForm = {}) {
  const e = entry?.eingabeDetails || {};
  const mnp = mnpDetailsFromEingabe(e);
  return {
    ...customerPatchFromEntry(entry, currentForm),
    anschlussJaNein: entry?.anschluss?.jaNein || 'nein',
    anschlussWert: entry?.anschluss?.wert || '',
    zuzahlungJaNein: entry?.zuzahlung?.jaNein || 'nein',
    zuzahlungWert: entry?.zuzahlung?.wert || '',
    imeisMonate: e.imeisMonate || '',
    hwVoucher: e.hwVoucher || '',
    kombi: normalizeMitOhne(e.kombi),
    vvl: normalizeMitOhne(e.vvl),
    notiz: e.notiz || '',
    mnpDetails: {
      ...emptyMnpDetails(),
      ...mnp,
      status: 'Offen',
      mnpBestaetigungsdatum: '',
      neuesVertragsdatum: currentForm.datum || mnp.neuesVertragsdatum || ''
    },
    ausgabeGeraet: '',
    ausgabeFarbe: '',
    ausgabeVerfuegbarkeit: ''
  };
}

export function customerPreviewLines(form) {
  return [
    ['Name', [form.kundeVorname, form.kundeNachname].filter(Boolean).join(' ') || '–'],
    ['Nationalität', form.nationalitaet || '–'],
    ['Pass / PA-Nr.', form.passNummer || '–'],
    ['PA Ablauf', form.passAblaufDatum || '–'],
    ['IBAN', form.iban || '–'],
    ['IBAN-Inhaber', form.ibanInhaber || '–'],
    ['ePOS-Kundenummer', form.eposKundenummer || '–']
  ];
}
