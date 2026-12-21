import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../hooks/useAuth';
import {
  canAccessTicketingSystem,
  canEditTicketingFragen,
  canManageAutoAbfrage,
  canManageTicketingSystem,
  canSeeTicketingAnweisung,
  isAnweisungTeamleiterAllow,
  isAliAlmaniAdmin,
  canViewTicketingOffen,
  canWriteTicketingAnweisung,
  isAdmin
} from '../../utils/roles';
import {
  TICKETING_LEAD_PATH,
  TICKETING_MNP_PATH,
  TICKETING_VORVERTRAG_PATH,
  ticketingSectionFromPath
} from '../../constants/routes';
import {
  listVorvertraegeApi,
  createVorvertragApi,
  updateVorvertragApi,
  uploadVorvertragPhotoApi,
  updateVorvertragTicketStatusApi,
  deleteVorvertragApi,
  getInboxAnweisungApi
} from '../../services/vorvertrag.service';
import { createInboxTicketApi, deleteWhatsAppTicketApi, getWhatsAppTicketApi, listWhatsAppTicketsApi, patchWhatsAppTicketApi } from '../../services/whatsapp.service';
import { getSocket } from '../../services/socket';
import VorvertragForm, {
  emptyVorvertragForm,
  formFromEntry,
  buildVorvertragPayload
} from './VorvertragForm';
import MnpForm, {
  emptyMnpForm,
  formFromMnpEntry,
  buildMnpPayload
} from './MnpForm';
import VorvertragEntryCard from './VorvertragEntryCard';
import LeadNachrichtHistory from './LeadNachrichtHistory';
import { useVorvertragImeiCatalog } from './useVorvertragImeiCatalog';
import { emptyMnpDetails } from './mnpConstants';
import { isMnpOnlyEntry } from './vorvertragEntryType';
import { FILIALE_OPTIONS, userFilialeFromEinsatzOrt } from '../../constants/einsatzorte';
import {
  isArchivedTicketStatus,
  isVorvertragArchived,
  normalizeVorvertragTicketStatus,
  VORVERTRAG_TICKET_STATUS_OPTIONS
} from './vorvertragTicketStatus';
import { entryMatchesCustomerNameSearch } from './vorvertragCustomerUtils';
import { TICKET_PRIORITY_OPTIONS, normalizeTicketPriority } from './ticketPriority';
import { TICKET_LANGUAGE_OPTIONS, normalizeTicketLanguage } from './ticketLanguage';
import CallcenterNachrichten from './CallcenterNachrichten';
import AutoAbfrage from './AutoAbfrage';
import { useTicketQuestionConfig } from './useTicketQuestionConfig';
import {
  collectShopMitarbeiterNames,
  countUnreadLeadTickets,
  countGelesenLeadTickets,
  countKundenrueckmeldungLeadTickets,
  BERLIN_RUECKRUF_SHOP,
  BERLIN_RUECKRUF_TAB,
  KEIN_VERKAUF_LABEL,
  KUNDENRUECKMELDUNG_TAB,
  isBerlinRueckrufTicket,
  isLeadArchived,
  isLeadEntry,
  isLeadInNeu,
  isManualLeadTicket,
  leadToNeuEntry,
  ticketOpenedAt,
  loadInboxRevision,
  saveInboxRevision,
  isLiveWhatsAppTicket,
  ticketHasCustomerNachricht,
  createManualLeadTicket,
  missingManualTicketCreateFields,
  loadLeadTickets,
  mergeWhatsAppTickets,
  migrateLeadTicketStatus,
  offenFollowupFieldKeys,
  kontaktversuchCountFor,
  saveLeadTickets,
  sanitizeMitarbeiterName,
  withShopMitarbeiter,
  ensureTicketShop1,
  assignMitarbeiter,
  assignShopMitarbeiter,
  appendLeadEditLog,
  collectLeadFieldChanges,
  leadFieldChange,
  liveTicketFormPatch,
  berlinCalendarDate,
  berlinClockTime,
  markTicketReserviert,
  ensureTicketReservieren,
  displayTicketReservieren,
  normalizeReservieren,
  RESERVIEREN_RESERVIERT,
  RESERVIEREN_FREI,
  displayTicketId,
  bringTicketToFront,
  compareOffenEntries,
  shopOptionsForTicketing,
  questionDropdownOptions,
  LEAD_ANGEBOT_OPTIONS,
  LEAD_O2_OPTIONS
} from './callcenterLeadData';
import './System.scss';

const TOAST_MS = 4500;

function TicketingPhoneTabs({
  active,
  onSelect,
  ungelesenCount = 0,
  gelesenCount = 0,
  kundenrueckmeldungCount = 0,
  offenCount = 0,
  archivCount = 0,
  berlinCount = 0,
  canSeeOffen = false,
  canSeeArchiv = false
}) {
  const tabClass = (id) => `system-phone-tab${active === id ? ' system-phone-tab--active' : ''}`;
  return (
    <div className="system-phone-tabs" role="tablist" aria-label="Ungelesen, Gelesen, Kundenrückmeldung, Geöffnete Tickets oder Archiv">
      <button
        type="button"
        role="tab"
        aria-selected={active === 'ungelesen'}
        className={tabClass('ungelesen')}
        onClick={() => onSelect('ungelesen')}
      >
        Ungelesen
        {ungelesenCount > 0 ? <span className="system-phone-tab-count">{ungelesenCount}</span> : null}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={active === 'gelesen'}
        className={tabClass('gelesen')}
        onClick={() => onSelect('gelesen')}
      >
        Gelesen
        {gelesenCount > 0 ? <span className="system-phone-tab-count">{gelesenCount}</span> : null}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={active === KUNDENRUECKMELDUNG_TAB}
        className={tabClass(KUNDENRUECKMELDUNG_TAB)}
        onClick={() => onSelect(KUNDENRUECKMELDUNG_TAB)}
        title="Gelesene Nachrichten älter als 24 Stunden"
      >
        {KEIN_VERKAUF_LABEL}
        {kundenrueckmeldungCount > 0 ? <span className="system-phone-tab-count">{kundenrueckmeldungCount}</span> : null}
      </button>
      {canSeeOffen ? (
        <>
        <button
          type="button"
          role="tab"
          aria-selected={active === 'offen'}
          className={tabClass('offen')}
          onClick={() => onSelect('offen')}
        >
          Geöffnete Tickets
          {offenCount > 0 ? <span className="system-phone-tab-count">{offenCount}</span> : null}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={active === BERLIN_RUECKRUF_TAB}
          className={tabClass(BERLIN_RUECKRUF_TAB)}
          onClick={() => onSelect(BERLIN_RUECKRUF_TAB)}
        >
          {BERLIN_RUECKRUF_SHOP}
          {berlinCount > 0 ? <span className="system-phone-tab-count">{berlinCount}</span> : null}
        </button>
        </>
      ) : null}
      {canSeeArchiv ? (
        <button
          type="button"
          role="tab"
          aria-selected={active === 'archiv'}
          className={tabClass('archiv')}
          onClick={() => onSelect('archiv')}
        >
          Archiv
          {archivCount > 0 ? <span className="system-phone-tab-count">{archivCount}</span> : null}
        </button>
      ) : null}
    </div>
  );
}

function TicketingSectionMenu({
  listTab,
  setListTab,
  leadUnread,
  anweisungUnread,
  canManageAuto
}) {
  const [open, setOpen] = useState(false);
  const choose = (tab) => {
    setOpen(false);
    setListTab(tab);
  };
  const itemClass = (tab) => `system-section-menu-item${listTab === tab ? ' system-section-menu-item--active' : ''}`;

  return (
    <div className="system-section-menu">
      {open ? (
        <button
          type="button"
          className="system-section-menu-backdrop"
          aria-label="Menü schließen"
          onClick={() => setOpen(false)}
        />
      ) : null}
      <button
        type="button"
        className="system-section-menu-btn"
        aria-label="Bereiche"
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((value) => !value)}
      >
        <svg viewBox="0 0 24 24" aria-hidden>
          <path fill="currentColor" d="M12 8a2 2 0 110-4 2 2 0 010 4zm0 6a2 2 0 110-4 2 2 0 010 4zm0 6a2 2 0 110-4 2 2 0 010 4z" />
        </svg>
        {anweisungUnread ? <span className="system-section-menu-dot" /> : null}
      </button>
      {open ? (
        <div className="system-section-menu-panel" role="menu">
          <button type="button" role="menuitem" className={itemClass('nachrichten')} onClick={() => choose('nachrichten')}>
            Nachrichten{leadUnread > 0 ? ` (${leadUnread})` : ''}
            {anweisungUnread ? <span className="system-tab-count">Anweisung</span> : null}
          </button>
          {canManageAuto ? (
            <button type="button" role="menuitem" className={itemClass('auto')} onClick={() => choose('auto')}>
              Automatisierte Abfrage
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

const EMPTY_OFFEN_FILTER = {
  datum: '',
  filiale: '',
  o2Kunde: '',
  stadt: '',
  typ: '',
  priority: '',
  reservieren: '',
  sprache: '',
  status: '',
  bearbeiter: ''
};

function entryFilialeValue(entry) {
  return String(entry?.filiale || entry?.shop || '').trim();
}

const STADT_FILTER_OPTIONS = ['Berlin', 'Außerhalb Berlin'];

function ticketStadtBucket(entry) {
  const stadt = String(entry?.stadt || '').trim();
  if (!stadt) return '';
  return stadt.toLowerCase() === 'berlin' ? 'Berlin' : 'Außerhalb Berlin';
}

function compareOffenByDatumNewest(a, b) {
  const ad = String(a?.datum || '').trim().slice(0, 10);
  const bd = String(b?.datum || '').trim().slice(0, 10);
  if (!ad && bd) return 1;
  if (ad && !bd) return -1;
  if (ad !== bd) return bd.localeCompare(ad);
  const at = Date.parse(a?.geoeffnetAt || a?.createdAt || '') || 0;
  const bt = Date.parse(b?.geoeffnetAt || b?.createdAt || '') || 0;
  return bt - at;
}

function withOpenedTicketStamp(entry) {
  if (entry?.source !== 'lead') return entry;
  const openedAt = String(entry?.geoeffnetAt || ticketOpenedAt(entry) || '').trim();
  const parsed = Date.parse(openedAt);
  const valid = Boolean(openedAt) && Number.isFinite(parsed);
  return {
    ...entry,
    openedStamp: true,
    geoeffnetAt: valid ? openedAt : '',
    datum: valid ? berlinCalendarDate(new Date(parsed)) : ''
  };
}

function entryTicketStatus(entry) {
  return isLeadEntry(entry)
    ? migrateLeadTicketStatus(entry?.ticketStatus)
    : normalizeVorvertragTicketStatus(entry?.ticketStatus);
}

function countByKeys(list, getKeys) {
  const map = new Map();
  for (const entry of list) {
    const raw = getKeys(entry);
    const keys = [...new Set((Array.isArray(raw) ? raw : [raw]).map((value) => String(value || '').trim()).filter(Boolean))];
    const unique = keys.length ? keys : [''];
    unique.forEach((key) => map.set(key, (map.get(key) || 0) + 1));
  }
  return map;
}

function withTicketCount(label, count) {
  return `${label} (${count})`;
}

function facetTickets(list, filter, skipKey) {
  return list.filter((entry) => matchesOffenFilter(entry, { ...filter, [skipKey]: '' }));
}

function uniqueFilterValues(values) {
  return [...new Set(values.map((value) => String(value || '').trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'de'));
}

function matchesOffenFilter(entry, filter) {
  if (filter.datum && String(entry?.datum || '').slice(0, 10) !== filter.datum) return false;
  if (filter.filiale && entryFilialeValue(entry) !== filter.filiale) return false;
  if (filter.o2Kunde && String(entry?.o2Kunde || '').trim() !== filter.o2Kunde) return false;
  if (filter.stadt && ticketStadtBucket(entry) !== filter.stadt) return false;
  if (filter.typ && String(entry?.angebot || '').trim() !== filter.typ) return false;
  if (filter.priority && normalizeTicketPriority(entry?.priority) !== filter.priority) return false;
  if (filter.reservieren && displayTicketReservieren(entry) !== filter.reservieren) return false;
  if (filter.sprache && normalizeTicketLanguage(entry?.sprache) !== filter.sprache) return false;
  if (filter.status && entryTicketStatus(entry) !== filter.status) return false;
  if (filter.bearbeiter && !collectShopMitarbeiterNames(entry).includes(filter.bearbeiter)) return false;
  return true;
}

function ticketFilterActive(filter, search) {
  return Object.values(filter || {}).some(Boolean) || String(search || '').trim().length > 0;
}

function ticketFacetCounts(list, filter) {
  const make = (key, getKeys) => {
    const subset = facetTickets(list, filter, key);
    return { all: subset.length, by: countByKeys(subset, getKeys) };
  };
  return {
    filiale: make('filiale', entryFilialeValue),
    o2Kunde: make('o2Kunde', (entry) => String(entry?.o2Kunde || '').trim()),
    stadt: make('stadt', ticketStadtBucket),
    typ: make('typ', (entry) => String(entry?.angebot || '').trim()),
    priority: make('priority', (entry) => normalizeTicketPriority(entry?.priority)),
    reservieren: make('reservieren', displayTicketReservieren),
    sprache: make('sprache', (entry) => normalizeTicketLanguage(entry?.sprache)),
    status: make('status', entryTicketStatus),
    bearbeiter: make('bearbeiter', collectShopMitarbeiterNames)
  };
}

function ticketFilialeFilterOptions(list, filialeOptions) {
  const set = new Set([...shopOptionsForTicketing(), ...filialeOptions]);
  list.forEach((entry) => {
    const value = entryFilialeValue(entry);
    if (value) set.add(value);
  });
  return [...set].filter((opt) => String(opt).trim().toLowerCase() !== 'zentrale');
}

function ticketBearbeiterFilterOptions(list) {
  return [...countByKeys(list, collectShopMitarbeiterNames).entries()]
    .filter(([value, count]) => value && count)
    .sort((a, b) => a[0].localeCompare(b[0], 'de'))
    .map(([value]) => value);
}

const ARCHIV_STATUS_OPTIONS = VORVERTRAG_TICKET_STATUS_OPTIONS.filter(isArchivedTicketStatus);

function TicketListBar({
  idPrefix,
  filtersAriaLabel,
  filter,
  onFilterChange,
  search,
  onSearchChange,
  onReset,
  visibleCount,
  totalCount,
  createAction = null,
  filialeOptions,
  o2Options,
  stadtOptions,
  typOptions,
  statusOptions,
  bearbeiterOptions,
  facetCounts,
  showReservieren = false
}) {
  const setField = (key) => (ev) => onFilterChange((prev) => ({ ...prev, [key]: ev.target.value }));
  const active = ticketFilterActive(filter, search);
  const fid = (name) => `${idPrefix}-${name}`;
  const renderSelect = (name, label, value, options, counts, className = '') => (
    <label htmlFor={fid(name)} className={[className, value ? 'is-set' : ''].filter(Boolean).join(' ') || undefined}>
      {label}
      <select
        id={fid(name)}
        className="form-input"
        value={value}
        onChange={setField(name)}
      >
        <option value="">Alle</option>
        {options.map((opt) => (
          <option key={opt} value={opt}>{withTicketCount(opt, counts.by.get(opt) || 0)}</option>
        ))}
      </select>
    </label>
  );

  return (
    <div className="system-offen-bar">
      <div className="system-offen-toolbar">
        {createAction}
        <p className="system-offen-result-count" aria-live="polite">
          {visibleCount === 1 ? '1 Ticket' : `${visibleCount} Tickets`}
          {active ? ` von ${totalCount}` : ''}
        </p>
        {active ? (
          <button type="button" className="system-offen-reset" onClick={onReset}>
            Filter zurücksetzen
          </button>
        ) : null}
        <label className="system-offen-search">
          <span className="visually-hidden">Name, Nummer oder ID</span>
          <input
            id={fid('suche')}
            type="text"
            className="form-input"
            value={search}
            onChange={(ev) => onSearchChange(ev.target.value)}
            placeholder="Name, Nummer oder ID…"
            autoComplete="off"
          />
        </label>
      </div>
      <div className={`system-offen-filters${showReservieren ? ' system-offen-filters--reservieren' : ''}`} aria-label={filtersAriaLabel}>
        <label htmlFor={fid('datum')} className={filter.datum ? 'is-set' : undefined}>
          Datum
          <input
            id={fid('datum')}
            className="form-input"
            type="date"
            value={filter.datum}
            onChange={setField('datum')}
          />
        </label>
        {renderSelect('filiale', 'Filiale', filter.filiale, filialeOptions, facetCounts.filiale)}
        {renderSelect('o2Kunde', 'O2 Kunde', filter.o2Kunde, o2Options, facetCounts.o2Kunde)}
        {renderSelect('stadt', 'Stadt', filter.stadt, stadtOptions, facetCounts.stadt)}
        {renderSelect('typ', 'Angebot', filter.typ, typOptions, facetCounts.typ)}
        {renderSelect('priority', 'Priorität', filter.priority, TICKET_PRIORITY_OPTIONS, facetCounts.priority, 'system-offen-filter--priority')}
        {showReservieren
          ? renderSelect(
            'reservieren',
            'Reservieren',
            filter.reservieren,
            [RESERVIEREN_RESERVIERT, RESERVIEREN_FREI],
            facetCounts.reservieren
          )
          : null}
        {renderSelect('sprache', 'Sprache', filter.sprache, TICKET_LANGUAGE_OPTIONS, facetCounts.sprache)}
        {renderSelect('status', 'Status', filter.status, statusOptions, facetCounts.status)}
        {renderSelect('bearbeiter', 'Bearbeiter', filter.bearbeiter, bearbeiterOptions, facetCounts.bearbeiter)}
      </div>
    </div>
  );
}

const System = () => {
  const { user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const ticketingSection = ticketingSectionFromPath(location.pathname);
  const isLeadSection = ticketingSection === 'lead';
  const isMnpSection = ticketingSection === 'mnp';
  const isVorvertragSection = ticketingSection === 'vorvertrag';
  const [questionConfig, setQuestionConfig] = useTicketQuestionConfig({
    persist: canEditTicketingFragen(user)
  });
  const formRef = useRef(null);
  const cardsSectionRef = useRef(null);
  const preserveFormOnSectionRef = useRef(false);
  const ticketingSectionRef = useRef('');
  const [filialeOptions, setFilialeOptions] = useState(FILIALE_OPTIONS);
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [successToast, setSuccessToast] = useState(null);
  const [highlightedId, setHighlightedId] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [activeId, setActiveId] = useState(null);
  const [form, setForm] = useState(emptyVorvertragForm);
  const [geraetSeed, setGeraetSeed] = useState('');
  const [mode, setMode] = useState('new');
  const [draftPhotos, setDraftPhotos] = useState([]);
  const [formKind, setFormKind] = useState('vorvertrag');
  const [listTab, setListTab] = useState('nachrichten');
  const [inboxTab, setInboxTab] = useState('ungelesen');
  const [archivSearch, setArchivSearch] = useState('');
  const [offenSearch, setOffenSearch] = useState('');
  const [berlinFilter, setBerlinFilter] = useState(EMPTY_OFFEN_FILTER);
  const [berlinSearch, setBerlinSearch] = useState('');
  const [offenFilter, setOffenFilter] = useState(EMPTY_OFFEN_FILTER);
  const [offenSortByDate, setOffenSortByDate] = useState(false);
  const [archivFilter, setArchivFilter] = useState(EMPTY_OFFEN_FILTER);
  const [statusSavingId, setStatusSavingId] = useState('');
  const [leadTickets, setLeadTickets] = useState(() => loadLeadTickets());
  const [openLeadId, setOpenLeadId] = useState('');
  const [leadEditId, setLeadEditId] = useState('');
  const [newTicketDraft, setNewTicketDraft] = useState(null);
  const [ticketDraftIsNew, setTicketDraftIsNew] = useState(false);
  const [creatingOffenTicket, setCreatingOffenTicket] = useState(false);
  const [anweisungUnread, setAnweisungUnread] = useState(false);
  const defaultMitarbeiter = useMemo(() => {
    const name = String(user?.name ?? '').trim();
    return name || String(user?.email ?? '').trim();
  }, [user?.name, user?.email]);

  const navbarFiliale = useMemo(
    () => userFilialeFromEinsatzOrt(user?.einsatz_ort),
    [user?.einsatz_ort]
  );

  const leadUnread = useMemo(
    () => countUnreadLeadTickets(leadTickets),
    [leadTickets]
  );
  const leadGelesenCount = useMemo(
    () => countGelesenLeadTickets(leadTickets),
    [leadTickets]
  );
  const leadKundenrueckmeldungCount = useMemo(
    () => countKundenrueckmeldungLeadTickets(leadTickets),
    [leadTickets]
  );

  const leadOffenEntries = useMemo(
    () => leadTickets.filter(isLeadInNeu).map(leadToNeuEntry).map(withOpenedTicketStamp),
    [leadTickets]
  );
  const leadBerlinEntries = useMemo(
    () => leadTickets.filter(isBerlinRueckrufTicket).map(leadToNeuEntry).map(withOpenedTicketStamp),
    [leadTickets]
  );
  const leadArchivEntries = useMemo(
    () => leadTickets.filter(isLeadArchived).map(leadToNeuEntry),
    [leadTickets]
  );

  const vorvertragOnlyEntries = useMemo(
    () => entries.filter((entry) => !isMnpOnlyEntry(entry)),
    [entries]
  );
  const mnpOnlyEntries = useMemo(
    () => entries.filter((entry) => isMnpOnlyEntry(entry)),
    [entries]
  );

  const offenEntriesAll = useMemo(() => {
    if (isMnpSection) return mnpOnlyEntries.filter((entry) => !isVorvertragArchived(entry));
    if (isVorvertragSection) return vorvertragOnlyEntries.filter((entry) => !isVorvertragArchived(entry));
    return leadOffenEntries;
  }, [isMnpSection, isVorvertragSection, mnpOnlyEntries, vorvertragOnlyEntries, leadOffenEntries]);

  const archivEntriesAll = useMemo(() => {
    if (isMnpSection) return mnpOnlyEntries.filter((entry) => isVorvertragArchived(entry));
    if (isVorvertragSection) return vorvertragOnlyEntries.filter((entry) => isVorvertragArchived(entry));
    return leadArchivEntries;
  }, [isMnpSection, isVorvertragSection, mnpOnlyEntries, vorvertragOnlyEntries, leadArchivEntries]);

  const filteredEntries = useMemo(() => {
    if (listTab === 'offen') {
      return offenEntriesAll
        .filter((entry) => matchesOffenFilter(entry, offenFilter))
        .filter((entry) => entryMatchesCustomerNameSearch(entry, offenSearch))
        .slice()
        .sort((a, b) => (
          offenSortByDate
            ? compareOffenByDatumNewest(a, b)
            : compareOffenEntries(a, b, leadEditId)
        ));
    }
    if (listTab === 'archiv') {
      return archivEntriesAll
        .filter((entry) => matchesOffenFilter(entry, archivFilter))
        .filter((entry) => entryMatchesCustomerNameSearch(entry, archivSearch));
    }
    if (listTab === BERLIN_RUECKRUF_TAB) {
      return leadBerlinEntries
        .filter((entry) => matchesOffenFilter(entry, berlinFilter))
        .filter((entry) => entryMatchesCustomerNameSearch(entry, berlinSearch))
        .slice()
        .sort((a, b) => compareOffenEntries(a, b, leadEditId));
    }
    return entries.filter((entry) => !isVorvertragArchived(entry));
  }, [entries, listTab, archivSearch, archivFilter, offenSearch, offenEntriesAll, archivEntriesAll, offenFilter, leadEditId, leadBerlinEntries, berlinFilter, berlinSearch, offenSortByDate]);

  const offenFilialeOptions = useMemo(
    () => ticketFilialeFilterOptions(offenEntriesAll, filialeOptions),
    [filialeOptions, offenEntriesAll]
  );
  const archivFilialeOptions = useMemo(
    () => ticketFilialeFilterOptions(archivEntriesAll, filialeOptions),
    [filialeOptions, archivEntriesAll]
  );

  const offenStatusOptions = useMemo(() => [...VORVERTRAG_TICKET_STATUS_OPTIONS], []);

  const offenBearbeiterOptions = useMemo(
    () => ticketBearbeiterFilterOptions(offenEntriesAll),
    [offenEntriesAll]
  );
  const archivBearbeiterOptions = useMemo(
    () => ticketBearbeiterFilterOptions(archivEntriesAll),
    [archivEntriesAll]
  );

  const offenFacetCounts = useMemo(
    () => ticketFacetCounts(offenEntriesAll, offenFilter),
    [offenEntriesAll, offenFilter]
  );
  const archivFacetCounts = useMemo(
    () => ticketFacetCounts(archivEntriesAll, archivFilter),
    [archivEntriesAll, archivFilter]
  );

  const offenTypOptions = useMemo(
    () => questionDropdownOptions('angebot', questionConfig) || [...LEAD_ANGEBOT_OPTIONS],
    [questionConfig]
  );

  const offenO2Options = useMemo(() => {
    const fromConfig = questionDropdownOptions('o2Kunde', questionConfig) || [...LEAD_O2_OPTIONS];
    const fromTickets = offenEntriesAll.map((entry) => entry?.o2Kunde);
    return uniqueFilterValues([...fromConfig, ...fromTickets]);
  }, [questionConfig, offenEntriesAll]);
  const archivO2Options = useMemo(() => {
    const fromConfig = questionDropdownOptions('o2Kunde', questionConfig) || [...LEAD_O2_OPTIONS];
    const fromTickets = archivEntriesAll.map((entry) => entry?.o2Kunde);
    return uniqueFilterValues([...fromConfig, ...fromTickets]);
  }, [questionConfig, archivEntriesAll]);

  const offenStadtOptions = STADT_FILTER_OPTIONS;
  const archivStadtOptions = STADT_FILTER_OPTIONS;

  const berlinFilialeOptions = useMemo(
    () => ticketFilialeFilterOptions(leadBerlinEntries, filialeOptions),
    [filialeOptions, leadBerlinEntries]
  );
  const berlinBearbeiterOptions = useMemo(
    () => ticketBearbeiterFilterOptions(leadBerlinEntries),
    [leadBerlinEntries]
  );
  const berlinFacetCounts = useMemo(
    () => ticketFacetCounts(leadBerlinEntries, berlinFilter),
    [leadBerlinEntries, berlinFilter]
  );
  const berlinO2Options = useMemo(() => {
    const fromConfig = questionDropdownOptions('o2Kunde', questionConfig) || [...LEAD_O2_OPTIONS];
    const fromTickets = leadBerlinEntries.map((entry) => entry?.o2Kunde);
    return uniqueFilterValues([...fromConfig, ...fromTickets]);
  }, [questionConfig, leadBerlinEntries]);
  const berlinStadtOptions = STADT_FILTER_OPTIONS;

  const offenCount = offenEntriesAll.length;
  const offenVisibleCount = listTab === 'offen' ? filteredEntries.length : offenCount;
  const archivCount = archivEntriesAll.length;
  const archivVisibleCount = listTab === 'archiv' ? filteredEntries.length : archivCount;
  const berlinCount = leadBerlinEntries.length;
  const berlinVisibleCount = listTab === BERLIN_RUECKRUF_TAB ? filteredEntries.length : berlinCount;

  const archivedEntries = useMemo(
    () => (isMnpSection ? mnpOnlyEntries : vorvertragOnlyEntries).filter((entry) => isVorvertragArchived(entry)),
    [isMnpSection, mnpOnlyEntries, vorvertragOnlyEntries]
  );

  const editingLead = useMemo(
    () => newTicketDraft || leadTickets.find((t) => t.id === leadEditId) || null,
    [leadTickets, leadEditId, newTicketDraft]
  );

  const activeEditLog = useMemo(() => {
    if (mode !== 'edit' || !activeId) return [];
    return entries.find((entry) => entry.id === activeId)?.editLog || [];
  }, [mode, activeId, entries]);

  const {
    imeis,
    loading: geraeteLoading,
    error: geraeteError
  } = useVorvertragImeiCatalog(Boolean(user && canManageTicketingSystem(user)));

  useEffect(() => {
    saveLeadTickets(leadTickets);
  }, [leadTickets]);

  const inboxRevisionRef = useRef(loadLeadTickets().length ? loadInboxRevision() : 0);
  const openLeadIdRef = useRef('');
  const leadEditIdRef = useRef('');
  openLeadIdRef.current = openLeadId;
  leadEditIdRef.current = leadEditId;

  useEffect(() => {
    let on = true;
    let timer = 0;
    const refreshOpenTicket = (id) => {
      if (!id) return;
      getWhatsAppTicketApi(id)
        .then((res) => {
          if (!on || !res?.ticket) return;
          setLeadTickets((prev) => mergeWhatsAppTickets(prev, [{ ...res.ticket, messagesLite: false }]));
        })
        .catch(() => {});
    };
    const applyList = (res) => {
      if (!on || !res?.configured) return;
      const full = res.full !== false;
      setLeadTickets((prev) => {
        if (full) return mergeWhatsAppTickets(prev, res.tickets || [], { fullList: true });
        const merged = mergeWhatsAppTickets(prev, res.tickets || []);
        const ids = Array.isArray(res.ids) ? new Set(res.ids.map((id) => String(id))) : null;
        const removed = new Set((res.removedIds || []).map((id) => String(id)));
        return merged.filter((ticket) => {
          if (removed.has(String(ticket.id))) return false;
          if (!ids) return true;
          const fromInbox = isLiveWhatsAppTicket(ticket)
            || Boolean(ticket.messagesLite)
            || ticket.channel === 'whatsapp'
            || ticket.channel === 'ticket';
          return !fromInbox || ids.has(String(ticket.id));
        });
      });
      const revision = Number(res.revision) || 0;
      if (revision) {
        inboxRevisionRef.current = revision;
        saveInboxRevision(revision);
      }
      const openIds = [openLeadIdRef.current, leadEditIdRef.current].filter(Boolean);
      const changed = new Set((res.tickets || []).map((ticket) => String(ticket?.id || '')));
      openIds.forEach((id) => {
        if (changed.has(String(id))) refreshOpenTicket(id);
      });
    };
    const load = async () => {
      if (document.hidden) return;
      try {
        const res = await listWhatsAppTicketsApi(inboxRevisionRef.current);
        applyList(res);
      } catch {
        /* Demo-Postfach bleibt */
      }
    };
    const schedule = () => {
      window.clearTimeout(timer);
      const socket = getSocket();
      const wait = socket?.connected ? 30000 : 8000;
      timer = window.setTimeout(async () => {
        await load();
        if (on) schedule();
      }, wait);
    };
    const onVisible = () => {
      if (!document.hidden) load();
    };
    load().then(schedule);
    document.addEventListener('visibilitychange', onVisible);
    const socket = getSocket();
    const onInbox = (ticket) => {
      if (!ticket?.id) return;
      setLeadTickets((prev) => {
        const cloud = [
          ticket,
          ...prev.filter((t) => isLiveWhatsAppTicket(t) && t.id !== ticket.id && t.waId !== ticket.waId)
        ];
        return mergeWhatsAppTickets(prev, cloud);
      });
      if (ticket.id === openLeadIdRef.current || ticket.id === leadEditIdRef.current) {
        refreshOpenTicket(ticket.id);
      }
    };
    const onDeleted = (payload) => {
      const id = payload?.id;
      if (!id) return;
      setLeadTickets((prev) => prev.filter((t) => t.id !== id));
    };
    const onSocketReady = () => {
      load();
      schedule();
    };
    socket?.on?.('connect', onSocketReady);
    socket?.on?.('disconnect', schedule);
    socket?.on?.('whatsapp:inbox', onInbox);
    socket?.on?.('whatsapp:deleted', onDeleted);
    return () => {
      on = false;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      socket?.off?.('connect', onSocketReady);
      socket?.off?.('disconnect', schedule);
      socket?.off?.('whatsapp:inbox', onInbox);
      socket?.off?.('whatsapp:deleted', onDeleted);
    };
  }, []);

  const editingNeedsThread = Boolean(
    editingLead?.id && editingLead?.messagesLite
  );
  useEffect(() => {
    if (!editingNeedsThread || !leadEditId) return undefined;
    let on = true;
    getWhatsAppTicketApi(leadEditId)
      .then((res) => {
        if (!on || !res?.ticket) return;
        setLeadTickets((prev) => mergeWhatsAppTickets(prev, [{ ...res.ticket, messagesLite: false }]));
      })
      .catch(() => {});
    return () => {
      on = false;
    };
  }, [leadEditId, editingNeedsThread]);

  useEffect(() => {
    if (!successToast) return undefined;
    const t = setTimeout(() => setSuccessToast(null), TOAST_MS);
    return () => clearTimeout(t);
  }, [successToast]);

  useEffect(() => {
    if (!highlightedId) return undefined;
    const t = setTimeout(() => setHighlightedId(null), 3500);
    return () => clearTimeout(t);
  }, [highlightedId]);

  useEffect(() => {
    if (!user || !canSeeTicketingAnweisung(user) || canWriteTicketingAnweisung(user)) {
      setAnweisungUnread(false);
      return undefined;
    }
    let on = true;
    const check = async () => {
      try {
        const res = await getInboxAnweisungApi();
        if (on) setAnweisungUnread(Boolean(res?.unread));
      } catch {
        /* offline */
      }
    };
    check();
    let timer = 0;
    const schedule = () => {
      window.clearTimeout(timer);
      const socket = getSocket();
      const wait = socket?.connected ? 30000 : 8000;
      timer = window.setTimeout(() => {
        if (!document.hidden) check();
        if (on) schedule();
      }, wait);
    };
    schedule();
    const onVisible = () => {
      if (!document.hidden) check();
    };
    document.addEventListener('visibilitychange', onVisible);
    const socket = getSocket();
    const onNew = () => {
      if (on) setAnweisungUnread(true);
    };
    socket?.on?.('ticketing:anweisung', onNew);
    return () => {
      on = false;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      socket?.off?.('ticketing:anweisung', onNew);
    };
  }, [user]);

  const loadList = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    setError('');
    try {
      const res = await listVorvertraegeApi();
      setEntries(res?.entries ?? []);
      if (Array.isArray(res?.filialeOptions) && res.filialeOptions.length > 0) {
        setFilialeOptions(res.filialeOptions);
      }
      return res?.entries ?? [];
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'Laden fehlgeschlagen.');
      return [];
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!user) return;
    if (canManageTicketingSystem(user)) {
      loadList();
      return;
    }
    setLoading(false);
  }, [user, loadList]);

  useEffect(() => {
    if (!user) return;
    const allowed =
      listTab === 'nachrichten' ||
      (listTab === 'offen' && canViewTicketingOffen(user)) ||
      (listTab === BERLIN_RUECKRUF_TAB && canViewTicketingOffen(user)) ||
      (listTab === 'auto' && canManageAutoAbfrage(user)) ||
      ((listTab === 'erstellen' || listTab === 'archiv') && canManageTicketingSystem(user));
    if (!allowed) setListTab('nachrichten');
  }, [user, listTab]);

  useEffect(() => {
    if (!user) return;
    if ((isMnpSection || isVorvertragSection) && !canManageTicketingSystem(user)) {
      navigate(TICKETING_LEAD_PATH, { replace: true });
      return;
    }
    const sectionChanged = ticketingSectionRef.current !== ticketingSection;
    ticketingSectionRef.current = ticketingSection;
    if (!sectionChanged) return;

    if (isMnpSection) {
      setFormKind('mnp');
      setLeadEditId('');
      setNewTicketDraft(null);
      setTicketDraftIsNew(false);
      setListTab('erstellen');
      if (preserveFormOnSectionRef.current) {
        preserveFormOnSectionRef.current = false;
        return;
      }
      setMode('new');
      setActiveId(null);
      setShowForm(false);
      return;
    }
    if (isVorvertragSection) {
      setFormKind('vorvertrag');
      setLeadEditId('');
      setNewTicketDraft(null);
      setTicketDraftIsNew(false);
      setListTab('erstellen');
      if (preserveFormOnSectionRef.current) {
        preserveFormOnSectionRef.current = false;
        return;
      }
      setMode('new');
      setActiveId(null);
      setShowForm(false);
      return;
    }
    setListTab((prev) => (prev === 'erstellen' ? 'nachrichten' : prev));
    setShowForm(false);
    setActiveId(null);
  }, [user, ticketingSection, isLeadSection, isMnpSection, isVorvertragSection, navigate]);

  useEffect(() => {
    if (!showForm || mode !== 'new' || formKind !== 'vorvertrag' || !navbarFiliale) return;
    setForm((prev) => (prev.filiale === navbarFiliale ? prev : { ...prev, filiale: navbarFiliale }));
  }, [showForm, mode, formKind, navbarFiliale]);

  useEffect(() => {
    if (!showForm || mode !== 'new' || formKind !== 'mnp' || !navbarFiliale) return;
    setForm((prev) => (prev.filiale === navbarFiliale ? prev : { ...prev, filiale: navbarFiliale }));
  }, [showForm, mode, formKind, navbarFiliale]);

  const scrollToCard = (id) => {
    if (!id) return;
    requestAnimationFrame(() => {
      const el = document.querySelector(`[data-entry-id="${CSS.escape(id)}"]`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  };

  const startNew = () => {
    setActiveId(null);
    setFormKind('vorvertrag');
    setForm({
      ...emptyVorvertragForm(),
      filiale: navbarFiliale,
      mnpDetails: {
        ...emptyMnpDetails(),
        mitarbeiter: defaultMitarbeiter,
        neuesVertragsdatum: new Date().toISOString().slice(0, 10)
      }
    });
    setGeraetSeed('');
    setMode('new');
    setShowForm(true);
    setError('');
    setSuccessToast(null);
    clearDraftPhotos();
    requestAnimationFrame(() => formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  const startNewMnp = () => {
    setActiveId(null);
    setFormKind('mnp');
    setForm({
      ...emptyMnpForm(),
      filiale: navbarFiliale,
      mnpDetails: {
        ...emptyMnpDetails(),
        mitarbeiter: defaultMitarbeiter,
        neuesVertragsdatum: new Date().toISOString().slice(0, 10)
      }
    });
    setGeraetSeed('');
    setMode('new');
    setShowForm(true);
    setError('');
    setSuccessToast(null);
    clearDraftPhotos();
    requestAnimationFrame(() => formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  const goToStatusTab = (targetTab = 'offen') => {
    if (isMnpSection || isVorvertragSection) {
      setShowForm(false);
      setActiveId(null);
      setMode('new');
      setListTab(targetTab === 'archiv' ? 'archiv' : 'offen');
      return;
    }
    if (targetTab === 'archiv' && canManageTicketingSystem(user)) {
      setListTab('archiv');
      return;
    }
    if (canViewTicketingOffen(user)) {
      setListTab('offen');
      return;
    }
    setListTab('nachrichten');
  };

  useEffect(() => {
    if (!(isMnpSection || isVorvertragSection)) return;
    if (listTab !== 'erstellen') return;
    if (showForm) return;
    if (isMnpSection) startNewMnp();
    else startNew();
  }, [isMnpSection, isVorvertragSection, listTab, showForm]);

  const closeTicketEditor = () => {
    setLeadEditId('');
    setNewTicketDraft(null);
    setTicketDraftIsNew(false);
  };

  const openNachrichtForTicket = (ticket) => {
    if (!ticketHasCustomerNachricht(ticket)) return;
    closeTicketEditor();
    setOpenLeadId(ticket.id);
    setInboxTab(ticket.unread ? 'ungelesen' : 'gelesen');
    setListTab('nachrichten');
    if (!isLeadSection) navigate(TICKETING_LEAD_PATH);
  };

  const openTicketFromNachricht = (id) => {
    const ticket = leadTickets.find((t) => t.id === id);
    if (!ticket) return;
    setOpenLeadId('');
    if (isLeadArchived(ticket) && canManageTicketingSystem(user)) {
      setListTab('archiv');
    } else if (canViewTicketingOffen(user)) {
      setListTab('offen');
    } else {
      return;
    }
    startEdit(isLeadEntry(ticket) ? ticket : leadToNeuEntry(ticket));
  };

  const startEdit = (entry) => {
    if (!isLeadEntry(entry) && !canManageTicketingSystem(user)) return;
    if (isLeadEntry(entry)) {
      const openedAt = new Date().toISOString();
      setNewTicketDraft(null);
      setTicketDraftIsNew(false);
      setLeadEditId(entry.id);
      setHighlightedId(entry.id);
      setShowForm(false);
      setLeadTickets((prev) => {
        const ordered = bringTicketToFront(prev, entry.id, openedAt);
        return ordered.map((t) => {
          if (t.id !== entry.id) return t;
          const next = {
            ...t,
            lastOpenedAt: openedAt,
            geoeffnetAt: String(t.geoeffnetAt || '').trim() || openedAt
          };
          if (isLiveWhatsAppTicket(next)) {
            patchWhatsAppTicketApi(next.id, {
              lastOpenedAt: openedAt,
              geoeffnetAt: next.geoeffnetAt
            }).catch(() => {});
          }
          return next;
        });
      });
      requestAnimationFrame(() => formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
      return;
    }
    const mnpOnly = isMnpOnlyEntry(entry);
    clearDraftPhotos();
    setFormKind(mnpOnly ? 'mnp' : 'vorvertrag');
    setActiveId(entry.id);
    const nextForm = mnpOnly ? formFromMnpEntry(entry) : formFromEntry(entry);
    setForm(nextForm);
    setGeraetSeed(mnpOnly ? '' : nextForm.ausgabeGeraet);
    setMode('edit');
    setShowForm(true);
    setListTab('erstellen');
    setError('');
    setSuccessToast(null);
    const targetPath = mnpOnly ? TICKETING_MNP_PATH : TICKETING_VORVERTRAG_PATH;
    if (location.pathname !== targetPath) {
      preserveFormOnSectionRef.current = true;
      navigate(targetPath);
    }
    requestAnimationFrame(() => formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  const cancelForm = () => {
    clearDraftPhotos();
    setShowForm(false);
    setActiveId(null);
    closeTicketEditor();
    setForm(emptyVorvertragForm());
    setGeraetSeed('');
    setMode('new');
    if (isMnpSection) {
      setFormKind('mnp');
      setListTab('offen');
      return;
    }
    if (isVorvertragSection) {
      setFormKind('vorvertrag');
      setListTab('offen');
      return;
    }
    setFormKind('vorvertrag');
  };

  const startNewOffenTicket = () => {
    if (creatingOffenTicket) return;
    setError('');
    const local = {
      ...createManualLeadTicket({
        tickets: leadTickets,
        agentName: defaultMitarbeiter
      }),
      id: `draft-${Date.now()}`,
      ticketNr: ''
    };
    setNewTicketDraft(local);
    setTicketDraftIsNew(true);
    setLeadEditId(local.id);
    setHighlightedId('');
    setShowForm(false);
    requestAnimationFrame(() => formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  const commitTicketEditor = async (working) => {
    if (!working) {
      closeTicketEditor();
      return;
    }
    const editor = sanitizeMitarbeiterName(defaultMitarbeiter)
      || sanitizeMitarbeiterName(user?.name)
      || (isAdmin(user) ? String(user?.name || 'Administrator').trim() : '')
      || 'Unbekannt';
    if (ticketDraftIsNew) {
      const missing = missingManualTicketCreateFields(working);
      if (missing.length) {
        setError(`Bitte ausfüllen: ${missing.join(', ')}`);
        return;
      }
      setCreatingOffenTicket(true);
      try {
        const data = await createInboxTicketApi({ authorName: editor });
        const created = data?.ticket;
        if (!created?.id) throw new Error('empty');
        const merged = ensureTicketShop1({
          ...created,
          ...working,
          id: created.id,
          ticketNr: created.ticketNr || created.id,
          createdAt: created.createdAt || working.createdAt,
          source: created.source || working.source,
          channel: created.channel || working.channel,
          liveWhatsApp: false,
          waId: ''
        });
        persistLiveTicket(merged);
        setLeadTickets((prev) => {
          const exists = prev.some((t) => t.id === merged.id);
          const next = exists
            ? prev.map((t) => (t.id === merged.id ? { ...t, ...merged } : t))
            : [merged, ...prev];
          return bringTicketToFront(next, merged.id, merged.lastOpenedAt || merged.geoeffnetAt);
        });
        setHighlightedId(merged.id);
      } catch {
        const local = createManualLeadTicket({
          tickets: leadTickets,
          agentName: editor
        });
        const merged = ensureTicketShop1({
          ...local,
          ...working,
          id: local.id,
          ticketNr: local.ticketNr || local.id
        });
        persistLiveTicket(merged);
        setLeadTickets((prev) => [merged, ...prev]);
        setHighlightedId(merged.id);
      } finally {
        setCreatingOffenTicket(false);
        closeTicketEditor();
      }
      return;
    }
    const original = leadTickets.find((t) => t.id === working.id) || working;
    const changes = collectLeadFieldChanges(original, working);
    let saved = { ...original, ...working };
    const statusChanged = migrateLeadTicketStatus(original.ticketStatus)
      !== migrateLeadTicketStatus(working.ticketStatus);
    if (statusChanged) {
      saved = {
        ...saved,
        ticketStatus: migrateLeadTicketStatus(working.ticketStatus),
        statusGeaendertDatum: berlinCalendarDate(),
        statusGeaendertZeit: berlinClockTime()
      };
    }
    if (changes.length) {
      const marketingChanged = sanitizeMitarbeiterName(original.mitarbeiterName)
        !== sanitizeMitarbeiterName(working.mitarbeiterName);
      const shopChanged = sanitizeMitarbeiterName(original.shopMitarbeiter)
        !== sanitizeMitarbeiterName(working.shopMitarbeiter);
      if (!shopChanged && !marketingChanged) saved = withShopMitarbeiter(saved, editor);
      const becameReserviert = normalizeReservieren(original.reservieren) !== RESERVIEREN_RESERVIERT;
      saved = markTicketReserviert(saved);
      const logChanges = becameReserviert
        ? [...changes, leadFieldChange(original, 'reservieren', RESERVIEREN_RESERVIERT)].filter(Boolean)
        : changes;
      saved = appendLeadEditLog(saved, { editorName: editor, changes: logChanges });
    }
    saved = ensureTicketShop1(saved);
    setLeadTickets((prev) => prev.map((t) => (t.id === saved.id ? saved : t)));
    const savedOk = await persistLiveTicket(saved);
    if (!savedOk) {
      setError('Änderung konnte nicht gespeichert werden. Bitte erneut versuchen.');
      return;
    }
    if (statusChanged && isLeadArchived(saved) && !isBerlinRueckrufTicket(saved)) goToStatusTab('archiv');
    closeTicketEditor();
  };

  const clearDraftPhotos = () => {
    setDraftPhotos((prev) => {
      prev.forEach((photo) => {
        if (String(photo?.src || '').startsWith('blob:')) URL.revokeObjectURL(photo.src);
      });
      return [];
    });
  };

  const handleFotosChange = (entryId, fotos) => {
    setEntries((prev) => (prev || []).map((item) => (
      String(item.id) === String(entryId) ? { ...item, fotos: Array.isArray(fotos) ? fotos : [] } : item
    )));
  };

  const handleStaffNameChange = async (entry, field, value) => {
    if (!isAdmin(user) || !isLeadEntry(entry) || !entry?.id) return;
    const nextName = sanitizeMitarbeiterName(value);
    const editor = sanitizeMitarbeiterName(defaultMitarbeiter)
      || sanitizeMitarbeiterName(user?.name)
      || String(user?.name || 'Administrator').trim()
      || 'Unbekannt';
    const current = leadTickets.find((t) => t.id === entry.id) || entry;
    let next = field === 'shopMitarbeiter'
      ? assignShopMitarbeiter(current, nextName)
      : assignMitarbeiter(current, nextName);
    const change = leadFieldChange(current, field, next[field]);
    if (!change) return;
    next = appendLeadEditLog(next, { editorName: editor, changes: [change] });
    setLeadTickets((prev) => prev.map((t) => (t.id === entry.id ? next : t)));
    const ok = await persistLiveTicket(next);
    if (!ok) setError('Änderung konnte nicht gespeichert werden. Bitte erneut versuchen.');
  };

  const persistLiveTicket = async (ticket) => {
    if (!isLiveWhatsAppTicket(ticket) && !isManualLeadTicket(ticket)) return true;
    const payload = {
      ticketStatus: ticket.ticketStatus || '',
      ...liveTicketFormPatch(ticket)
    };
    payload.kontaktversuchCount = kontaktversuchCountFor(ticket);
    payload.editLog = Array.isArray(ticket.editLog) ? ticket.editLog : [];
    payload.mitarbeiterName = ticket.mitarbeiterName || '';
    payload.mitarbeiterNames = Array.isArray(ticket.mitarbeiterNames) ? ticket.mitarbeiterNames : [];
    payload.shopMitarbeiter = ticket.shopMitarbeiter || '';
    payload.shopMitarbeiterNames = Array.isArray(ticket.shopMitarbeiterNames) ? ticket.shopMitarbeiterNames : [];
    payload.shop1 = ticket.shop1 || '';
    payload.shop2 = ticket.shop2 || '';
    payload.reservieren = displayTicketReservieren(ticket);
    for (const key of offenFollowupFieldKeys(ticket)) {
      payload[key] = ticket[key] || '';
    }
    try {
      await patchWhatsAppTicketApi(ticket.id, payload);
      return true;
    } catch {
      return false;
    }
  };

  const handleFormChange = (field, value) => {
    setForm((prev) => {
      if (field === 'ausgabeGeraet') {
        return { ...prev, ausgabeGeraet: value, ausgabeFarbe: '' };
      }
      return { ...prev, [field]: value };
    });
  };

  const handleFormPatch = (patch) => {
    setForm((prev) => ({ ...prev, ...patch }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    setSuccessToast(null);
    try {
      const filialeForSave = mode === 'edit' ? form.filiale : (navbarFiliale || form.filiale);
      if (mode !== 'edit' && !filialeForSave?.trim()) {
        setError('Bitte zuerst eine Filiale in der Navbar wählen.');
        setSaving(false);
        return;
      }
      const payload = formKind === 'mnp'
        ? buildMnpPayload({ ...form, filiale: filialeForSave })
        : buildVorvertragPayload({ ...form, filiale: filialeForSave });
      let savedId = activeId;

      if (mode === 'edit' && activeId) {
        const res = await updateVorvertragApi(activeId, payload);
        savedId = res?.entry?.id || activeId;
        setSuccessToast({
          type: 'success',
          message: formKind === 'mnp'
            ? 'MNP wurde aktualisiert. Der Eintrag in der Liste ist bearbeitbar.'
            : 'Kundenauftrag wurde aktualisiert. Der Eintrag in der Liste ist bearbeitbar.'
        });
      } else {
        const res = await createVorvertragApi(payload);
        savedId = res?.entry?.id || null;
        let photoNote = '';
        if (savedId && draftPhotos.length) {
          try {
            let fotos = [];
            for (const photo of draftPhotos) {
              if (!photo?.file) continue;
              const uploaded = await uploadVorvertragPhotoApi(savedId, photo.file);
              fotos = uploaded?.fotos || fotos;
            }
            if (fotos.length) handleFotosChange(savedId, fotos);
          } catch (photoErr) {
            photoNote = photoErr?.response?.data?.message || photoErr?.message || 'Fotos konnten nicht gespeichert werden.';
          }
        }
        const savedText = formKind === 'mnp'
          ? 'MNP eingereicht. Der Eintrag steht in der Ticketing-Liste.'
          : 'Kundenauftrag eingereicht. Der Eintrag steht in der Ticketing-Liste.';
        setSuccessToast({
          type: 'success',
          message: photoNote ? `${savedText} ${photoNote}` : savedText
        });
      }

      await loadList({ silent: true });
      cancelForm();
      setListTab('offen');

      if (savedId) {
        setHighlightedId(savedId);
        scrollToCard(savedId);
      } else {
        cardsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'Speichern fehlgeschlagen.');
    } finally {
      setSaving(false);
    }
  };

  const handleStatusChange = async (entry, ticketStatus) => {
    const id = entry?.id;
    if (!id) return;

    if (isLeadEntry(entry)) {
      const nextLead = migrateLeadTicketStatus(ticketStatus);
      if (migrateLeadTicketStatus(entry?.ticketStatus) === nextLead) return;
      setLeadTickets((prev) =>
        prev.map((t) =>
          t.id === id
            ? (() => {
                const nextName = sanitizeMitarbeiterName(defaultMitarbeiter);
                const stamp = {
                  statusGeaendertDatum: berlinCalendarDate(),
                  statusGeaendertZeit: berlinClockTime()
                };
                let next = withShopMitarbeiter({
                  ...t,
                  ticketStatus: nextLead,
                  ...stamp
                }, nextName);
                if (nextLead !== 'Offen') next = markTicketReserviert(next);
                else next = ensureTicketReservieren(next);
                const change = leadFieldChange(t, 'ticketStatus', nextLead);
                const resChange = nextLead !== 'Offen'
                  ? leadFieldChange(t, 'reservieren', RESERVIEREN_RESERVIERT)
                  : null;
                const logChanges = [change, resChange].filter(Boolean);
                const saved = logChanges.length
                  ? appendLeadEditLog(next, {
                      editorName: nextName,
                      action: 'status_changed',
                      changes: logChanges
                    })
                  : next;
                persistLiveTicket(saved);
                return saved;
              })()
            : t
        )
      );
      if (!isBerlinRueckrufTicket(entry)) {
        goToStatusTab(isArchivedTicketStatus(nextLead) ? 'archiv' : 'offen');
      }
      setHighlightedId(id);
      return;
    }

    const nextStatus = normalizeVorvertragTicketStatus(ticketStatus);
    if (normalizeVorvertragTicketStatus(entry?.ticketStatus) === nextStatus) return;

    const stamp = {
      statusGeaendertDatum: berlinCalendarDate(),
      statusGeaendertZeit: berlinClockTime()
    };
    setStatusSavingId(id);
    setError('');
    setEntries((prev) => prev.map((item) => (
      item.id === id ? { ...item, ticketStatus: nextStatus, ...stamp } : item
    )));
    try {
      await updateVorvertragTicketStatusApi(id, nextStatus, stamp);
      await loadList({ silent: true });
      goToStatusTab(isArchivedTicketStatus(nextStatus) ? 'archiv' : 'offen');
    } catch (err) {
      await loadList({ silent: true });
      setError(err.response?.data?.message || err.message || 'Status konnte nicht gespeichert werden.');
    } finally {
      setStatusSavingId('');
    }
  };

  const handleKundenbesuchDatumChange = async (entry, value) => {
    const id = entry?.id;
    if (!id) return;
    const datum = String(value || '').trim().slice(0, 10);

    if (isLeadEntry(entry)) {
      setLeadTickets((prev) =>
        prev.map((t) => {
          if (t.id !== id) return t;
          if (String(t.kundenbesuchDatum || '') === datum) return t;
          const next = { ...t, kundenbesuchDatum: datum };
          const change = leadFieldChange(t, 'kundenbesuchDatum', datum);
          const saved = change
            ? appendLeadEditLog(next, {
                editorName: sanitizeMitarbeiterName(defaultMitarbeiter),
                changes: [change]
              })
            : next;
          persistLiveTicket(saved);
          return saved;
        })
      );
      return;
    }

    if (String(entry?.kundenbesuchDatum || '') === datum) return;
    setStatusSavingId(id);
    setError('');
    setEntries((prev) => prev.map((item) => (
      item.id === id ? { ...item, kundenbesuchDatum: datum } : item
    )));
    try {
      await updateVorvertragTicketStatusApi(id, entry.ticketStatus, { kundenbesuchDatum: datum });
      await loadList({ silent: true });
    } catch (err) {
      await loadList({ silent: true });
      setError(err.response?.data?.message || err.message || 'Datum konnte nicht gespeichert werden.');
    } finally {
      setStatusSavingId('');
    }
  };

  const handleDeleteOffenTicket = async (entry) => {
    const id = entry?.id;
    if (!id || !isAdmin(user)) return;
    const name = isLeadEntry(entry)
      ? (entry?.customerName || entry?.rufnummer || displayTicketId(entry) || 'Dieses Ticket')
      : ([entry?.kundeVorname, entry?.kundeNachname].filter(Boolean).join(' ') || displayTicketId(entry) || 'Dieses Ticket');
    if (!window.confirm(`${name} wirklich aus Geöffnete Tickets löschen?`)) return;
    setError('');
    try {
      if (isLeadEntry(entry)) {
        const local = leadTickets.find((t) => t.id === id) || entry;
        if (isLiveWhatsAppTicket(local) || isManualLeadTicket(local)) {
          try {
            await deleteWhatsAppTicketApi(id);
          } catch (err) {
            if (isLiveWhatsAppTicket(local)) throw err;
          }
        }
        setLeadTickets((prev) => (prev || []).filter((t) => t.id !== id));
        if (leadEditId === id) closeTicketEditor();
        if (highlightedId === id) setHighlightedId(null);
        return;
      }
      await deleteVorvertragApi(id);
      setEntries((prev) => (prev || []).filter((item) => item.id !== id));
      if (activeId === id) cancelForm();
      if (highlightedId === id) setHighlightedId(null);
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'Ticket konnte nicht gelöscht werden.');
    }
  };

  if (!user || !canAccessTicketingSystem(user)) {
    return <Navigate to="/" replace />;
  }

  const canManageVorvertrag = canManageTicketingSystem(user);
  const canSeeOffen = canViewTicketingOffen(user);
  const canDeleteOffenTicket = isAdmin(user);
  const canEditStaffNames = isAdmin(user);
  const canEditFragen = canEditTicketingFragen(user);
  const canManageAuto = canManageAutoAbfrage(user);
  const canSeeAnweisung = canSeeTicketingAnweisung(user);
  const canWriteAnweisung = canWriteTicketingAnweisung(user);
  const canSeeAlissarFragen = isAnweisungTeamleiterAllow(user);
  const canAssignAlissarFragen = isAliAlmaniAdmin(user);
  const sectionMenuProps = {
    listTab,
    setListTab,
    leadUnread,
    anweisungUnread: canSeeAnweisung ? anweisungUnread : false,
    canManageAuto
  };

  const sectionTitle = isMnpSection
    ? 'Ticketing System · MNP'
    : isVorvertragSection
      ? 'Ticketing System · Kundenauftrag'
      : 'Ticketing System · Leads';

  return (
    <div className={`system-page container${listTab === 'nachrichten' ? ' system-page--nachrichten' : ''}`}>
      <div className="card system-page-card">
      <div className="card-header">
        <h1 className="card-title system-page-title">{sectionTitle}</h1>
      </div>
      <div className="card-body">
      <div className="system-tabs" role="tablist" aria-label="Ticketing System Bereiche">
        {isLeadSection ? (
          <>
            <button
              type="button"
              role="tab"
              aria-selected={listTab === 'nachrichten'}
              className={`system-tab${listTab === 'nachrichten' ? ' system-tab--active' : ''}`}
              onClick={() => setListTab('nachrichten')}
            >
              Nachrichten{leadUnread > 0 ? ` (${leadUnread})` : ''}
              {canSeeAnweisung && anweisungUnread ? <span className="system-tab-count">Anweisung</span> : null}
            </button>
            {canSeeOffen ? (
              <>
              <button
                type="button"
                role="tab"
                aria-selected={listTab === 'offen'}
                className={`system-tab${listTab === 'offen' ? ' system-tab--active' : ''}`}
                onClick={() => {
                  setListTab('offen');
                  setArchivSearch('');
                }}
              >
                Geöffnete Tickets ({offenVisibleCount})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={listTab === BERLIN_RUECKRUF_TAB}
                className={`system-tab${listTab === BERLIN_RUECKRUF_TAB ? ' system-tab--active' : ''}`}
                onClick={() => {
                  setListTab(BERLIN_RUECKRUF_TAB);
                  setArchivSearch('');
                }}
              >
                {BERLIN_RUECKRUF_SHOP} ({berlinVisibleCount})
              </button>
              </>
            ) : null}
            {canManageVorvertrag ? (
              <button
                type="button"
                role="tab"
                aria-selected={listTab === 'archiv'}
                className={`system-tab${listTab === 'archiv' ? ' system-tab--active' : ''}`}
                onClick={() => setListTab('archiv')}
              >
                Archiv ({archivVisibleCount})
              </button>
            ) : null}
            {canManageAuto ? (
              <button
                type="button"
                role="tab"
                aria-selected={listTab === 'auto'}
                className={`system-tab${listTab === 'auto' ? ' system-tab--active' : ''}`}
                onClick={() => setListTab('auto')}
              >
                Automatisierte Abfrage
              </button>
            ) : null}
          </>
        ) : null}
        {isVorvertragSection ? (
          <>
            <button
              type="button"
              role="tab"
              aria-selected={listTab === 'erstellen'}
              className={`system-tab${listTab === 'erstellen' ? ' system-tab--active' : ''}`}
              onClick={() => {
                setFormKind('vorvertrag');
                setMode('new');
                setActiveId(null);
                setShowForm(false);
                setListTab('erstellen');
              }}
            >
              Kundenauftrag
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={listTab === 'offen'}
              className={`system-tab${listTab === 'offen' ? ' system-tab--active' : ''}`}
              onClick={() => {
                setListTab('offen');
                setShowForm(false);
                setActiveId(null);
              }}
            >
              Geöffnete Kundenauftrag ({offenVisibleCount})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={listTab === 'archiv'}
              className={`system-tab${listTab === 'archiv' ? ' system-tab--active' : ''}`}
              onClick={() => {
                setListTab('archiv');
                setShowForm(false);
                setActiveId(null);
              }}
            >
              Archiv ({archivVisibleCount})
            </button>
          </>
        ) : null}
        {isMnpSection ? (
          <>
            <button
              type="button"
              role="tab"
              aria-selected={listTab === 'erstellen'}
              className={`system-tab${listTab === 'erstellen' ? ' system-tab--active' : ''}`}
              onClick={() => {
                setFormKind('mnp');
                setMode('new');
                setActiveId(null);
                setShowForm(false);
                setListTab('erstellen');
              }}
            >
              MNP
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={listTab === 'offen'}
              className={`system-tab${listTab === 'offen' ? ' system-tab--active' : ''}`}
              onClick={() => {
                setListTab('offen');
                setShowForm(false);
                setActiveId(null);
              }}
            >
              Geöffnete MNP ({offenVisibleCount})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={listTab === 'archiv'}
              className={`system-tab${listTab === 'archiv' ? ' system-tab--active' : ''}`}
              onClick={() => {
                setListTab('archiv');
                setShowForm(false);
                setActiveId(null);
              }}
            >
              Archiv ({archivVisibleCount})
            </button>
          </>
        ) : null}
      </div>

      {isLeadSection && listTab !== 'nachrichten' && listTab !== 'offen' && listTab !== 'archiv' ? (
        <div className="system-section-bar">
          <TicketingSectionMenu {...sectionMenuProps} />
        </div>
      ) : null}

      {canSeeAnweisung && anweisungUnread && listTab !== 'nachrichten' && !canWriteAnweisung ? (
        <button
          type="button"
          className="system-toast system-toast--anweisung"
          onClick={() => setListTab('nachrichten')}
        >
          <span className="system-toast__icon" aria-hidden>●</span>
          <span className="system-toast__message">Neue Anweisung in Nachrichten</span>
        </button>
      ) : null}

      {listTab === 'erstellen' && isLeadSection && !showForm ? (
        <div className="system-toolbar">
          {formKind !== 'mnp' ? (
            <button type="button" className="btn btn--primary" onClick={startNew} disabled={showForm}>
              Neuer Kundenauftrag
            </button>
          ) : (
            <button type="button" className="btn btn--primary" onClick={startNewMnp} disabled={showForm}>
              Neues MNP
            </button>
          )}
        </div>
      ) : null}

      {listTab !== 'nachrichten' && successToast ? (
        <div className="system-toast system-toast--success" role="status" aria-live="polite">
          <span className="system-toast__icon" aria-hidden>✓</span>
          <span className="system-toast__message">{successToast.message}</span>
          <button
            type="button"
            className="system-toast__close"
            onClick={() => setSuccessToast(null)}
            aria-label="Benachrichtigung schließen"
          >
            ×
          </button>
        </div>
      ) : null}

      {listTab !== 'nachrichten' && error ? (
        <p className="vorvertrag-error" role="alert">{error}</p>
      ) : null}
      {listTab !== 'nachrichten' && geraeteError ? (
        <p className="vorvertrag-error" role="alert">{geraeteError}</p>
      ) : null}

      {listTab === 'nachrichten' ? (
        <CallcenterNachrichten
          agentName={defaultMitarbeiter}
          tickets={leadTickets}
          onTicketsChange={setLeadTickets}
          openTicketId={openLeadId}
          filialeOptions={filialeOptions}
          questionConfig={questionConfig}
          onQuestionConfigChange={setQuestionConfig}
          canEditFragen={canEditFragen}
          canSeeAlissarFragen={canSeeAlissarFragen}
          canAssignAlissarFragen={canAssignAlissarFragen}
          canSeeAnweisung={canSeeAnweisung}
          canWriteAnweisung={canWriteAnweisung}
          onAnweisungUnreadChange={setAnweisungUnread}
          onStatusApplied={(id, targetTab = 'offen') => {
            setOpenLeadId('');
            goToStatusTab(targetTab);
            if (id) setHighlightedId(id);
          }}
          onOpened={() => setOpenLeadId('')}
          canOpenOffen={canSeeOffen}
          canOpenArchiv={canManageVorvertrag}
          offenCount={offenCount}
          archivCount={archivCount}
          berlinCount={berlinCount}
          inboxTab={inboxTab}
          onInboxTabChange={setInboxTab}
          onOpenOffen={() => {
            setListTab('offen');
            setArchivSearch('');
          }}
          onOpenBerlin={() => {
            setListTab(BERLIN_RUECKRUF_TAB);
            setArchivSearch('');
          }}
          onOpenArchiv={() => setListTab('archiv')}
          onOpenTicket={openTicketFromNachricht}
        />
      ) : null}

      {listTab === 'auto' && canManageAuto ? (
        <AutoAbfrage
          questionConfig={questionConfig}
          onQuestionConfigChange={setQuestionConfig}
        />
      ) : null}

      {listTab === 'erstellen' && showForm ? (
        <div ref={formRef}>
          {formKind === 'mnp' ? (
            <MnpForm
              form={form}
              onPatch={handleFormPatch}
              onSubmit={handleSubmit}
              onCancel={cancelForm}
              filialeOptions={filialeOptions}
              navbarFiliale={navbarFiliale}
              saving={saving}
              mode={mode}
              ticketId={mode === 'edit' ? activeId : ''}
              editLog={activeEditLog}
              fotos={entries.find((item) => item.id === activeId)?.fotos || []}
              onFotosChange={handleFotosChange}
              draftPhotos={draftPhotos}
              onDraftPhotosChange={setDraftPhotos}
            />
          ) : (
            <VorvertragForm
              form={form}
              onChange={handleFormChange}
              onPatch={handleFormPatch}
              onSubmit={handleSubmit}
              onCancel={cancelForm}
              filialeOptions={filialeOptions}
              navbarFiliale={navbarFiliale}
              existingEntries={entries}
              archivedEntries={archivedEntries}
              imeis={imeis}
              geraeteLoading={geraeteLoading}
              geraetSeed={geraetSeed}
              saving={saving}
              mode={mode}
              ticketId={mode === 'edit' ? activeId : ''}
              editLog={activeEditLog}
              fotos={entries.find((item) => item.id === activeId)?.fotos || []}
              onFotosChange={handleFotosChange}
              draftPhotos={draftPhotos}
              onDraftPhotosChange={setDraftPhotos}
            />
          )}
        </div>
      ) : null}

      {isLeadSection && (listTab === 'offen' || listTab === 'archiv' || listTab === BERLIN_RUECKRUF_TAB) ? (
        <TicketingPhoneTabs
          active={listTab}
          ungelesenCount={leadUnread}
          gelesenCount={leadGelesenCount}
          kundenrueckmeldungCount={leadKundenrueckmeldungCount}
          offenCount={offenVisibleCount}
          archivCount={archivVisibleCount}
          berlinCount={berlinVisibleCount}
          canSeeOffen={canSeeOffen}
          canSeeArchiv={canManageVorvertrag}
          onSelect={(tab) => {
            if (tab === 'ungelesen' || tab === 'gelesen' || tab === KUNDENRUECKMELDUNG_TAB) {
              setInboxTab(tab);
              setListTab('nachrichten');
              closeTicketEditor();
              return;
            }
            if (tab === 'offen') {
              setListTab('offen');
              setArchivSearch('');
              return;
            }
            if (tab === BERLIN_RUECKRUF_TAB) {
              setListTab(BERLIN_RUECKRUF_TAB);
              setArchivSearch('');
              return;
            }
            setListTab('archiv');
          }}
        />
      ) : null}

      {isLeadSection && (listTab === 'offen' || listTab === 'archiv' || listTab === BERLIN_RUECKRUF_TAB) && editingLead ? (
        <div ref={formRef}>
          <LeadNachrichtHistory
            ticket={editingLead}
            onClose={closeTicketEditor}
            onCommit={commitTicketEditor}
            editLog={editingLead.editLog}
            bearbeiterName={defaultMitarbeiter}
            canDeleteDokumente={canManageTicketingSystem(user)}
            questionConfig={questionConfig}
            saving={creatingOffenTicket}
            canEditStaffNames={canEditStaffNames}
            requireCreateFields={ticketDraftIsNew}
            onOpenNachricht={ticketHasCustomerNachricht(editingLead) ? openNachrichtForTicket : undefined}
          />
        </div>
      ) : null}

      {listTab === 'offen' || listTab === 'archiv' || listTab === BERLIN_RUECKRUF_TAB ? (
      <section className={`vorvertrag-table-section${listTab === 'offen' || listTab === BERLIN_RUECKRUF_TAB ? ' vorvertrag-table-section--offen' : ''}`} ref={cardsSectionRef}>
        {listTab === 'offen' ? (
          <TicketListBar
            idPrefix="offen-filter"
            filtersAriaLabel={
              isMnpSection
                ? 'Geöffnete MNP filtern'
                : isVorvertragSection
                  ? 'Geöffnete Kundenauftrag filtern'
                  : 'Geöffnete Tickets filtern'
            }
            filter={offenFilter}
            onFilterChange={setOffenFilter}
            search={offenSearch}
            onSearchChange={setOffenSearch}
            onReset={() => {
              setOffenFilter(EMPTY_OFFEN_FILTER);
              setOffenSearch('');
            }}
            visibleCount={filteredEntries.length}
            totalCount={offenCount}
            filialeOptions={offenFilialeOptions}
            o2Options={offenO2Options}
            stadtOptions={offenStadtOptions}
            typOptions={offenTypOptions}
            statusOptions={offenStatusOptions}
            bearbeiterOptions={offenBearbeiterOptions}
            facetCounts={offenFacetCounts}
            showReservieren
            createAction={
              isMnpSection || isVorvertragSection ? (
                <button
                  type="button"
                  className="btn btn--primary btn--small"
                  onClick={() => {
                    setMode('new');
                    setActiveId(null);
                    setShowForm(false);
                    setListTab('erstellen');
                  }}
                >
                  {isMnpSection ? 'Neues MNP' : 'Neuer Kundenauftrag'}
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn--primary btn--small"
                  onClick={startNewOffenTicket}
                  disabled={creatingOffenTicket}
                >
                  {creatingOffenTicket ? 'Wird erstellt…' : 'Ticket erstellen'}
                </button>
              )
            }
          />
        ) : null}
        {listTab === BERLIN_RUECKRUF_TAB ? (
          <TicketListBar
            idPrefix="berlin-filter"
            filtersAriaLabel="Berlin-Rückruf filtern"
            filter={berlinFilter}
            onFilterChange={setBerlinFilter}
            search={berlinSearch}
            onSearchChange={setBerlinSearch}
            onReset={() => {
              setBerlinFilter(EMPTY_OFFEN_FILTER);
              setBerlinSearch('');
            }}
            visibleCount={filteredEntries.length}
            totalCount={berlinCount}
            filialeOptions={berlinFilialeOptions}
            o2Options={berlinO2Options}
            stadtOptions={berlinStadtOptions}
            typOptions={offenTypOptions}
            statusOptions={offenStatusOptions}
            bearbeiterOptions={berlinBearbeiterOptions}
            facetCounts={berlinFacetCounts}
            showReservieren
          />
        ) : null}
        {listTab === 'archiv' ? (
          <TicketListBar
            idPrefix="archiv-filter"
            filtersAriaLabel={
              isMnpSection
                ? 'MNP-Archiv filtern'
                : isVorvertragSection
                  ? 'Kundenauftrag-Archiv filtern'
                  : 'Archiv filtern'
            }
            filter={archivFilter}
            onFilterChange={setArchivFilter}
            search={archivSearch}
            onSearchChange={setArchivSearch}
            onReset={() => {
              setArchivFilter(EMPTY_OFFEN_FILTER);
              setArchivSearch('');
            }}
            visibleCount={filteredEntries.length}
            totalCount={archivCount}
            filialeOptions={archivFilialeOptions}
            o2Options={archivO2Options}
            stadtOptions={archivStadtOptions}
            typOptions={offenTypOptions}
            statusOptions={ARCHIV_STATUS_OPTIONS}
            bearbeiterOptions={archivBearbeiterOptions}
            facetCounts={archivFacetCounts}
          />
        ) : null}
        {loading && listTab !== 'archiv' ? (
          <p className="vorvertrag-empty">Laden…</p>
        ) : filteredEntries.length === 0 ? (
          <p className="vorvertrag-empty">
            {listTab === 'archiv' && ticketFilterActive(archivFilter, archivSearch)
              ? 'Keine Treffer im Archiv für diese Filter.'
              : listTab === 'archiv'
                ? 'Keine Einträge im Archiv.'
                : listTab === BERLIN_RUECKRUF_TAB && ticketFilterActive(berlinFilter, berlinSearch)
                  ? 'Keine Treffer für Berlin-Rückruf.'
                  : listTab === BERLIN_RUECKRUF_TAB
                    ? 'Keine Tickets für Berlin-Rückruf.'
                    : ticketFilterActive(offenFilter, offenSearch)
                      ? 'Keine Treffer für diese Filter.'
                      : 'Keine offenen Einträge.'}
          </p>
        ) : (
          <div className="vorvertrag-table-wrapper">
            <table className="vorvertrag-table">
              <thead>
                <tr>
                  <th className="vorvertrag-table__th--id">ID</th>
                  <th className="vorvertrag-table__th--compact">
                    {listTab === 'offen' ? (
                      <button
                        type="button"
                        className={`vorvertrag-table__sort${offenSortByDate ? ' vorvertrag-table__sort--active' : ''}`}
                        aria-pressed={offenSortByDate}
                        title={offenSortByDate ? 'Neueste zuerst' : 'Nach Datum sortieren, neueste zuerst'}
                        onClick={() => setOffenSortByDate((on) => !on)}
                      >
                        Datum
                        {offenSortByDate ? <span aria-hidden="true"> ↓</span> : null}
                      </button>
                    ) : 'Datum'}
                  </th>
                  <th className="vorvertrag-table__th--compact">Zeit</th>
                  <th className="vorvertrag-table__th--angebot">Angebot</th>
                  {listTab !== 'archiv' ? <th className="vorvertrag-table__th--meta">Priorität</th> : null}
                  {listTab !== 'archiv' ? <th className="vorvertrag-table__th--meta">Sprache</th> : null}
                  <th className="vorvertrag-table__th--status">Status</th>
                  <th className="vorvertrag-table__th--staff">Marketing Mitarbeiter</th>
                  <th className="vorvertrag-table__th--staff">Bearbeiter</th>
                  <th className="vorvertrag-table__th--meta">Filiale</th>
                  <th className="vorvertrag-table__th--shop">Shop 2</th>
                  <th className="vorvertrag-table__th--shop">Shop 3</th>
                  <th className="vorvertrag-table__th--meta">Reservieren</th>
                  <th>Aktion</th>
                </tr>
              </thead>
              <tbody>
                {filteredEntries.map((entry) => (
                  <VorvertragEntryCard
                    key={entry.id}
                    entry={entry}
                    onEdit={startEdit}
                    onDelete={handleDeleteOffenTicket}
                    canDelete={canDeleteOffenTicket && listTab === 'offen'}
                    onStatusChange={handleStatusChange}
                    onKundenbesuchDatumChange={handleKundenbesuchDatumChange}
                    statusSaving={statusSavingId === entry.id}
                    highlighted={highlightedId === entry.id || leadEditId === entry.id}
                    fallbackMitarbeiter={defaultMitarbeiter}
                    showPriority={listTab !== 'archiv'}
                    showSprache={listTab !== 'archiv'}
                    canEditStaffNames={canEditStaffNames && (listTab === 'offen' || listTab === BERLIN_RUECKRUF_TAB)}
                    onStaffNameChange={handleStaffNameChange}
                    onFotosChange={handleFotosChange}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      ) : null}
      </div>
      </div>
    </div>
  );
};

export default System;
