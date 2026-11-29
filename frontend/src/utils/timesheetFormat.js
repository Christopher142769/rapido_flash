/** Formats partagés par la page « Temps de travail » et son export PDF. */
export const TZ = 'Africa/Porto-Novo';

export const WEEKDAY_SHORT = ['', 'Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'];
export const WEEKDAY_LONG = ['', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];

/** 460 → « 7 h 40 » ; 15 → « 15 min ». */
export function fmtDuration(mins, { zero = '0 min' } = {}) {
  const m = Math.round(Math.abs(Number(mins) || 0));
  if (!m) return zero;
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (!h) return `${r} min`;
  return r ? `${h} h ${String(r).padStart(2, '0')}` : `${h} h`;
}

/** Solde signé : « -1 h 20 », « +15 min », « à l'heure ». */
export function fmtBalance(mins) {
  const m = Math.round(Number(mins) || 0);
  if (!m) return '0 min';
  return `${m < 0 ? '-' : '+'}${fmtDuration(m)}`;
}

export function fmtTime(d) {
  if (!d) return '—';
  return new Date(d).toLocaleTimeString('fr-FR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
}

function keyToDate(key) {
  const [y, m, d] = String(key).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12));
}

/** « 23 nov. » */
export function fmtDayShort(key) {
  if (!key) return '—';
  return keyToDate(key).toLocaleDateString('fr-FR', { timeZone: 'UTC', day: 'numeric', month: 'short' });
}

/** « lun. 23 nov. 2026 » */
export function fmtDayLong(key) {
  if (!key) return '—';
  return keyToDate(key).toLocaleDateString('fr-FR', {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

export function fmtDateFull(key) {
  if (!key) return '—';
  return keyToDate(key).toLocaleDateString('fr-FR', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });
}

export function weekRangeLabel(week) {
  return `${fmtDayShort(week.weekStart)} – ${fmtDayShort(week.weekEnd)}`;
}

export function personName(p) {
  const first = String(p?.firstName || '').trim();
  const last = String(p?.lastName || '').trim();
  return last && last !== '·' ? `${first} ${last}` : first || '—';
}
