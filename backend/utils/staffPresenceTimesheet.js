/**
 * Feuille de temps hebdomadaire : heures travaillées, retards à l'arrivée,
 * départs anticipés et solde par rapport aux 8 h attendues par jour.
 *
 * Le pointage est libre (pas de plage imposée) : la plage de référence de chaque
 * session est déduite du planning du site (jour + employé), ou à défaut de la
 * plage dont l'heure de début est la plus proche de l'arrivée.
 */
const { assignedShiftsForEmployee, isPlanningActive } = require('./staffPresencePlanning');
const { TZ } = require('./staffPresenceShifts');

const EXPECTED_DAILY_MINUTES = 480;
/** Écart max (minutes) entre l'arrivée et le début de plage pour qu'on la retienne. */
const MAX_REFERENCE_DRIFT = 360;
/** Seuil à partir duquel un retard / départ anticipé est compté comme un « incident ». */
const INCIDENT_THRESHOLD = 5;

/** Début de plage en minutes depuis minuit (heure du Bénin). */
const SHIFT_STARTS = { night: 0, morning: 480, afternoon: 960 };
const SHIFT_LABELS = { night: 'Nuit', morning: 'Matin', afternoon: 'Soir' };

const minuteFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ,
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function minutesOfDayBenin(date) {
  const parts = minuteFmt.formatToParts(new Date(date));
  const h = Number(parts.find((p) => p.type === 'hour')?.value || 0) % 24;
  const m = Number(parts.find((p) => p.type === 'minute')?.value || 0);
  return h * 60 + m;
}

function hhmm(mins) {
  const m = ((Math.round(mins) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** Date « YYYY-MM-DD » → Date UTC à minuit (arithmétique de calendrier). */
function parseDateKey(key) {
  const [y, m, d] = String(key).split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1));
}

function formatDateKey(date) {
  return date.toISOString().slice(0, 10);
}

/** ISO : 1 = lundi … 7 = dimanche. */
function isoWeekdayOfKey(key) {
  const wd = parseDateKey(key).getUTCDay();
  return wd === 0 ? 7 : wd;
}

function weekStartKey(key) {
  const d = parseDateKey(key);
  d.setUTCDate(d.getUTCDate() - (isoWeekdayOfKey(key) - 1));
  return formatDateKey(d);
}

function addDays(key, n) {
  const d = parseDateKey(key);
  d.setUTCDate(d.getUTCDate() + n);
  return formatDateKey(d);
}

function isoWeekNumber(key) {
  const d = parseDateKey(key);
  d.setUTCDate(d.getUTCDate() + 4 - isoWeekdayOfKey(key));
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return { week: Math.ceil(((d - yearStart) / 86400000 + 1) / 7), year: d.getUTCFullYear() };
}

/** Écart signé arrivée − début de plage, ramené dans ]−720, 720]. */
function signedDrift(arrivalMin, start) {
  let delta = arrivalMin - start;
  while (delta > 720) delta -= 1440;
  while (delta <= -720) delta += 1440;
  return delta;
}

function pickReferenceShift(arrivalMin, candidates) {
  let best = null;
  for (const shift of candidates) {
    if (!(shift in SHIFT_STARTS)) continue;
    const drift = signedDrift(arrivalMin, SHIFT_STARTS[shift]);
    if (!best || Math.abs(drift) < Math.abs(best.drift)) best = { shift, drift };
  }
  return best;
}

function employeeKeyOf(record) {
  return record.employeeId ? String(record.employeeId) : `name:${record.normalizedName}`;
}

function emptyTotals() {
  return {
    daysWorked: 0,
    daysPresent: 0,
    sessions: 0,
    workedMinutes: 0,
    expectedMinutes: 0,
    balanceMinutes: 0,
    lateMinutes: 0,
    lateCount: 0,
    earlyLeaveMinutes: 0,
    earlyLeaveCount: 0,
    lostMinutes: 0,
    overtimeMinutes: 0,
    incompleteSessions: 0,
    avgDailyMinutes: 0,
    avgLateMinutes: 0,
  };
}

function finalizeTotals(t) {
  t.balanceMinutes = t.workedMinutes - t.expectedMinutes;
  t.lostMinutes = t.lateMinutes + t.earlyLeaveMinutes;
  t.avgDailyMinutes = t.daysWorked ? Math.round(t.workedMinutes / t.daysWorked) : 0;
  t.avgLateMinutes = t.daysPresent ? Math.round(t.lateMinutes / t.daysPresent) : 0;
  return t;
}

function addDayToTotals(t, day) {
  t.sessions += day.sessions;
  t.incompleteSessions += day.incompleteSessions;
  /** Le retard compte dès qu'il y a une arrivée, même sans sortie scannée. */
  if (day.arrivalAt) {
    t.daysPresent += 1;
    t.lateMinutes += day.lateMinutes;
    if (day.lateMinutes >= INCIDENT_THRESHOLD) t.lateCount += 1;
  }
  if (!day.complete) return;
  t.daysWorked += 1;
  t.workedMinutes += day.workedMinutes;
  t.expectedMinutes += day.expectedMinutes;
  t.earlyLeaveMinutes += day.earlyLeaveMinutes;
  t.overtimeMinutes += day.overtimeMinutes;
  if (day.earlyLeaveMinutes >= INCIDENT_THRESHOLD) t.earlyLeaveCount += 1;
}

/**
 * @param {Array} records  StaffPresenceRecord (lean), tous sites confondus
 * @param {Object} opts
 * @param {Map<string,Object>} opts.schedulesBySite  siteId → StaffWeeklySchedule (lean)
 * @param {Map<string,Object>} opts.employeesById    employeeId → StaffEmployee (lean)
 */
function buildTimesheet(records, { schedulesBySite = new Map(), employeesById = new Map() } = {}) {
  /** 1. Sessions = arrivée + sortie partageant le même shiftWindowKey. */
  const sessions = new Map();
  for (const r of records) {
    if (!r?.checkedAt || !r.kind) continue;
    const key = `${employeeKeyOf(r)}|${r.siteId}|${r.shiftWindowKey}`;
    let s = sessions.get(key);
    if (!s) {
      s = { employeeKey: employeeKeyOf(r), record: r, arrival: null, exit: null };
      sessions.set(key, s);
    }
    if (r.kind === 'arrival' && (!s.arrival || r.checkedAt < s.arrival.checkedAt)) s.arrival = r;
    if (r.kind === 'exit' && (!s.exit || r.checkedAt > s.exit.checkedAt)) s.exit = r;
  }

  /** 2. Calcul par session, regroupé par employé et par jour (jour de l'arrivée). */
  const people = new Map();
  for (const s of sessions.values()) {
    const base = s.arrival || s.exit;
    const empKey = s.employeeKey;
    if (!people.has(empKey)) {
      const emp = employeesById.get(empKey);
      people.set(empKey, {
        employeeId: base.employeeId ? String(base.employeeId) : null,
        firstName: emp?.firstName || base.firstName,
        lastName: emp?.lastName && emp.lastName !== '·' ? emp.lastName : base.lastName || '',
        siteId: base.siteId,
        active: emp ? emp.active !== false : true,
        days: new Map(),
      });
    }
    const person = people.get(empKey);
    const dateKey = s.arrival?.dateKey || s.exit.dateKey;
    if (!person.days.has(dateKey)) {
      person.days.set(dateKey, {
        dateKey,
        weekday: isoWeekdayOfKey(dateKey),
        siteId: base.siteId,
        sessions: 0,
        incompleteSessions: 0,
        sessionList: [],
      });
    }
    const day = person.days.get(dateKey);
    day.sessions += 1;

    const entry = {
      arrivalAt: s.arrival?.checkedAt || null,
      exitAt: s.exit?.checkedAt || null,
      workedMinutes: null,
      referenceShift: null,
      referenceStart: null,
      referenceEnd: null,
      lateMinutes: 0,
      earlyLeaveMinutes: 0,
      overtimeMinutes: 0,
      complete: !!(s.arrival && s.exit),
    };

    if (s.arrival) {
      const arrivalMin = minutesOfDayBenin(s.arrival.checkedAt);
      let candidates = [];
      if (s.arrival.shift && s.arrival.shift in SHIFT_STARTS) {
        candidates = [s.arrival.shift];
      } else {
        const schedule = schedulesBySite.get(s.arrival.siteId);
        if (schedule && isPlanningActive(schedule) && s.arrival.employeeId) {
          candidates = assignedShiftsForEmployee(schedule, s.arrival.employeeId, day.weekday);
        }
      }
      let ref = candidates.length ? pickReferenceShift(arrivalMin, candidates) : null;
      if (!ref || Math.abs(ref.drift) > MAX_REFERENCE_DRIFT) {
        ref = pickReferenceShift(arrivalMin, Object.keys(SHIFT_STARTS));
      }
      if (ref && Math.abs(ref.drift) <= MAX_REFERENCE_DRIFT) {
        const start = SHIFT_STARTS[ref.shift];
        entry.referenceShift = ref.shift;
        entry.referenceStart = hhmm(start);
        entry.referenceEnd = hhmm(start + EXPECTED_DAILY_MINUTES);
        entry.lateMinutes = Math.max(0, ref.drift);
        if (s.exit) {
          const startTs = new Date(s.arrival.checkedAt).getTime() - ref.drift * 60000;
          const endTs = startTs + EXPECTED_DAILY_MINUTES * 60000;
          const exitTs = new Date(s.exit.checkedAt).getTime();
          entry.earlyLeaveMinutes = Math.max(0, Math.round((endTs - exitTs) / 60000));
          entry.overtimeMinutes = Math.max(0, Math.round((exitTs - endTs) / 60000));
        }
      }
    }

    if (entry.complete) {
      entry.workedMinutes = Math.max(
        0,
        Math.round((new Date(s.exit.checkedAt) - new Date(s.arrival.checkedAt)) / 60000)
      );
    } else {
      day.incompleteSessions += 1;
    }
    day.sessionList.push(entry);
  }

  /** 3. Agrégation jour → semaine → total. */
  const employees = [];
  let firstDate = null;
  let lastDate = null;
  const grand = emptyTotals();

  for (const person of people.values()) {
    const weeks = new Map();
    const totals = emptyTotals();
    const sortedDays = [...person.days.values()].sort((a, b) => a.dateKey.localeCompare(b.dateKey));

    for (const day of sortedDays) {
      day.sessionList.sort((a, b) => new Date(a.arrivalAt || a.exitAt) - new Date(b.arrivalAt || b.exitAt));
      const complete = day.sessionList.filter((x) => x.complete);
      const first = day.sessionList.find((x) => x.arrivalAt) || null;
      const lastComplete = complete[complete.length - 1] || null;
      const out = {
        dateKey: day.dateKey,
        weekday: day.weekday,
        siteId: day.siteId,
        arrivalAt: first?.arrivalAt || null,
        exitAt: lastComplete?.exitAt || null,
        referenceShift: first?.referenceShift || null,
        referenceShiftLabel: first?.referenceShift ? SHIFT_LABELS[first.referenceShift] : null,
        referenceStart: first?.referenceStart || null,
        referenceEnd: lastComplete?.referenceEnd || first?.referenceEnd || null,
        sessions: day.sessions,
        incompleteSessions: day.incompleteSessions,
        complete: complete.length > 0,
        workedMinutes: complete.reduce((n, x) => n + x.workedMinutes, 0),
        expectedMinutes: complete.length ? EXPECTED_DAILY_MINUTES : 0,
        /** Retard = première arrivée ; départ anticipé = dernière sortie. */
        lateMinutes: first?.lateMinutes || 0,
        earlyLeaveMinutes: lastComplete?.earlyLeaveMinutes || 0,
        overtimeMinutes: lastComplete?.overtimeMinutes || 0,
      };
      out.balanceMinutes = out.workedMinutes - out.expectedMinutes;

      const wk = weekStartKey(day.dateKey);
      if (!weeks.has(wk)) {
        const { week, year } = isoWeekNumber(wk);
        weeks.set(wk, { weekStart: wk, weekEnd: addDays(wk, 6), isoWeek: week, isoYear: year, days: [], totals: emptyTotals() });
      }
      const w = weeks.get(wk);
      w.days.push(out);
      addDayToTotals(w.totals, out);
      addDayToTotals(totals, out);
      addDayToTotals(grand, out);
      if (!firstDate || day.dateKey < firstDate) firstDate = day.dateKey;
      if (!lastDate || day.dateKey > lastDate) lastDate = day.dateKey;
    }

    const weekList = [...weeks.values()]
      .sort((a, b) => b.weekStart.localeCompare(a.weekStart))
      .map((w) => ({ ...w, totals: finalizeTotals(w.totals) }));

    employees.push({
      employeeId: person.employeeId,
      firstName: person.firstName,
      lastName: person.lastName === '·' ? '' : person.lastName,
      siteId: person.siteId,
      active: person.active,
      totals: finalizeTotals(totals),
      weeks: weekList,
    });
  }

  employees.sort((a, b) => b.totals.lostMinutes - a.totals.lostMinutes || a.firstName.localeCompare(b.firstName));

  return {
    expectedDailyMinutes: EXPECTED_DAILY_MINUTES,
    incidentThresholdMinutes: INCIDENT_THRESHOLD,
    firstDate,
    lastDate,
    totals: finalizeTotals(grand),
    employees,
  };
}

module.exports = {
  EXPECTED_DAILY_MINUTES,
  buildTimesheet,
  weekStartKey,
  isoWeekNumber,
  minutesOfDayBenin,
};
