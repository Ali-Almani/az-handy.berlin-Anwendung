export const TICKETING_SYSTEM_PATH = '/ticketingSystem';
export const TICKETING_LEAD_PATH = '/ticketingSystem/lead';
export const TICKETING_MNP_PATH = '/ticketingSystem/mnp';
export const TICKETING_VORVERTRAG_PATH = '/ticketingSystem/vorvertrag';

export function ticketingSectionFromPath(pathname) {
  const p = String(pathname || '');
  if (p === TICKETING_MNP_PATH || p.startsWith(`${TICKETING_MNP_PATH}/`)) return 'mnp';
  if (p === TICKETING_VORVERTRAG_PATH || p.startsWith(`${TICKETING_VORVERTRAG_PATH}/`)) return 'vorvertrag';
  return 'lead';
}

export function ticketingPathForSection(section) {
  if (section === 'mnp') return TICKETING_MNP_PATH;
  if (section === 'vorvertrag') return TICKETING_VORVERTRAG_PATH;
  return TICKETING_LEAD_PATH;
}
