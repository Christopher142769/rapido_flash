const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const StaffPresenceSettings = require('../models/StaffPresenceSettings');
const StaffPresenceRecord = require('../models/StaffPresenceRecord');
const StaffEmployee = require('../models/StaffEmployee');
const StaffWeeklySchedule = require('../models/StaffWeeklySchedule');
const Restaurant = require('../models/Restaurant');
const uploadStaffPresence = require('../middleware/uploadStaffPresence');
const { auth, isStaffPresence } = require('../middleware/auth');
const {
  DEFAULT_SITE_ID,
  isValidSiteId,
  siteLabel,
  listSites,
  refreshSitesCache,
  createSite,
  updateSite,
  normalizeSiteId,
} = require('../utils/staffPresenceSites');
const {
  newPresenceCode,
  nextMidnightBeninIso,
  ensureDailyTokens,
  resolveKindFromDaily,
  resolveKindFromPermanent,
} = require('../utils/staffPresenceDailyTokens');
const { publicAppBaseUrl } = require('../utils/publicAppUrl');
const { notifyPresenceRecorded } = require('../services/staffPresenceMailer');
const { readSelfieBuffer, safeZipBaseName, resolveLocalSelfiePath, persistStaffSelfie } = require('../utils/staffPresenceSelfie');
const {
  SHIFTS,
  SHIFT_IDS,
  dateKeyBenin,
  shiftLabel,
} = require('../utils/staffPresenceShifts');
const {
  WEEKDAYS,
  isValidRestDays,
  normalizeSlots,
  getScheduleForSite,
  seedGbegameyPlanning,
  seedZogboPlanning,
  seedSitePlanning,
  serializeSchedule,
} = require('../utils/staffPresencePlanning');

const { buildTimesheet } = require('../utils/staffPresenceTimesheet');

const router = express.Router();

const VALID_KINDS = new Set(['arrival', 'exit']);
let indexesEnsured = false;

function normalizeNamePart(value) {
  return String(value || '')
    .trim()
    .replace(/\s+/g, ' ');
}

function normalizeFullKey(firstName, lastName) {
  return `${normalizeNamePart(firstName)} ${normalizeNamePart(lastName)}`
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .sort()
    .join(' ');
}

function clientIp(req) {
  const xf = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xf || req.ip || req.socket?.remoteAddress || '';
}

function publicPresenceBaseUrl() {
  return publicAppBaseUrl();
}

function publicPresenceUrl(code) {
  return `${publicPresenceBaseUrl()}/presence/${encodeURIComponent(code)}`;
}

function publicActifPageUrl(siteId) {
  return `${publicPresenceBaseUrl()}/presence-actif/${encodeURIComponent(siteId)}`;
}

function publicActifPageUrlFr(siteId) {
  return `${publicPresenceBaseUrl()}/présence-actif/${encodeURIComponent(siteId)}`;
}

router.get('/media/:key', async (req, res) => {
  try {
    const key = String(req.params.key || '').replace(/[^a-f0-9]/gi, '');
    if (key.length < 16) return res.status(404).end();
    const rec = await StaffPresenceRecord.findOne({ selfieKey: key }).select('+selfieData selfieMime');
    if (!rec?.selfieData?.length) return res.status(404).end();
    res.set('Content-Type', rec.selfieMime || 'image/jpeg');
    res.set('Cache-Control', 'private, max-age=86400');
    res.send(rec.selfieData);
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

async function ensureRecordIndexes() {
  if (indexesEnsured) return;
  indexesEnsured = true;
  try {
    await StaffPresenceRecord.updateMany(
      { $or: [{ kind: { $exists: false } }, { kind: null }, { kind: '' }] },
      { $set: { kind: 'arrival' } }
    );
    await StaffPresenceRecord.updateMany(
      { $or: [{ siteId: { $exists: false } }, { siteId: null }, { siteId: '' }] },
      { $set: { siteId: DEFAULT_SITE_ID } }
    );
    await StaffPresenceSettings.updateMany({ key: 'default' }, { $set: { key: DEFAULT_SITE_ID } });

    const col = StaffPresenceRecord.collection;
    const indexes = await col.indexes();
    for (const idx of indexes) {
      const key = idx.key || {};
      const keys = Object.keys(key);
      if (
        idx.unique &&
        keys.length === 2 &&
        key.dateKey === 1 &&
        key.normalizedName === 1 &&
        !('kind' in key)
      ) {
        await col.dropIndex(idx.name).catch(() => {});
      }
    }
    await StaffPresenceRecord.syncIndexes();
  } catch (e) {
    console.warn('[staff-presence] ensureRecordIndexes:', e.message);
  }
}

async function getOrCreateSiteSettings(siteId) {
  await refreshSitesCache();
  const key = isValidSiteId(siteId) ? normalizeSiteId(siteId) : DEFAULT_SITE_ID;
  let doc = await StaffPresenceSettings.findOne({ key });
  if (!doc) {
    doc = await StaffPresenceSettings.create({
      key,
      arrivalCode: newPresenceCode(),
      exitCode: newPresenceCode(),
    });
  }
  let dirty = false;
  if (!doc.arrivalCode) {
    doc.arrivalCode = doc.code || newPresenceCode();
    dirty = true;
  }
  if (!doc.exitCode) {
    doc.exitCode = newPresenceCode();
    dirty = true;
  }
  if (dirty) await doc.save();
  await ensureDailyTokens(doc);
  return doc;
}

async function ensureAllSiteSettings() {
  const sites = await listSites({ activeOnly: true });
  const docs = {};
  for (const site of sites) {
    docs[site.id] = await getOrCreateSiteSettings(site.id);
  }
  return docs;
}

function resolveKindFromCode(doc, code) {
  return resolveKindFromPermanent(doc, code) || resolveKindFromDaily(doc, code);
}

async function findSettingsByCode(code) {
  const raw = String(code || '').trim();
  if (!raw) return null;
  let doc = await StaffPresenceSettings.findOne({
    $or: [
      { arrivalCode: raw },
      { exitCode: raw },
      { code: raw },
      { arrivalDailyCode: raw },
      { exitDailyCode: raw },
    ],
  });
  if (!doc) return null;
  // Si token journalier trouvé mais date périmée → invalide
  const dailyKind = resolveKindFromDaily(doc, raw);
  if (doc.arrivalDailyCode === raw || doc.exitDailyCode === raw) {
    if (!dailyKind) return null;
  }
  return doc;
}

function mimeFromExt(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  return 'image/png';
}

function logoPathToDataUrl(logoPath) {
  if (!logoPath) return null;
  const raw = String(logoPath).trim();
  if (raw.startsWith('data:image/')) return raw;
  if (/^https?:\/\//i.test(raw)) return null;
  const rel = raw.replace(/^\/+/, '');
  const abs = path.resolve(__dirname, '..', rel);
  const uploadsRoot = path.resolve(__dirname, '..', 'uploads');
  if (abs !== uploadsRoot && !abs.startsWith(`${uploadsRoot}${path.sep}`)) return null;
  if (!fs.existsSync(abs)) return null;
  try {
    const buf = fs.readFileSync(abs);
    return `data:${mimeFromExt(abs)};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

async function getKingFishBranding() {
  const doc = await Restaurant.findOne({
    nom: { $regex: /king\s*fish/i },
    isPlatformSupport: { $ne: true },
  })
    .select('nom logo')
    .lean();
  const companyLogo = doc?.logo || null;
  return {
    companyName: doc?.nom || 'KING FISH',
    companyLogo,
    companyLogoDataUrl: logoPathToDataUrl(companyLogo),
  };
}

async function serializeSettings(doc) {
  const branding = await getKingFishBranding();
  const siteId = doc.key || DEFAULT_SITE_ID;
  await ensureDailyTokens(doc);
  const dateKey = doc.dailyTokenDateKey || dateKeyBenin();
  return {
    siteId,
    siteLabel: siteLabel(siteId),
    arrivalCode: doc.arrivalCode,
    exitCode: doc.exitCode,
    arrivalUrl: publicPresenceUrl(doc.arrivalCode),
    exitUrl: publicPresenceUrl(doc.exitCode),
    code: doc.arrivalCode,
    url: publicPresenceUrl(doc.arrivalCode),
    dailyTokenDateKey: dateKey,
    arrivalDailyCode: doc.arrivalDailyCode,
    exitDailyCode: doc.exitDailyCode,
    arrivalDailyUrl: publicPresenceUrl(doc.arrivalDailyCode),
    exitDailyUrl: publicPresenceUrl(doc.exitDailyCode),
    actifPageUrl: publicActifPageUrl(siteId),
    actifPageUrlFr: publicActifPageUrlFr(siteId),
    arrivalActifPageUrl: publicActifPageUrl(siteId),
    exitActifPageUrl: publicActifPageUrl(siteId),
    arrivalActifPageUrlFr: publicActifPageUrlFr(siteId),
    exitActifPageUrlFr: publicActifPageUrlFr(siteId),
    dailyExpiresAt: nextMidnightBeninIso(),
    companyName: branding.companyName,
    companyLogo: branding.companyLogo,
    companyLogoDataUrl: branding.companyLogoDataUrl,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function kindLabel(kind) {
  return kind === 'exit' ? 'sortie' : 'arrivée';
}

/**
 * Pointage libre : aucune plage horaire. Une arrivée ouvre une session, la sortie suivante la ferme.
 * Une arrivée restée sans sortie au-delà de ce délai est considérée comme oubliée : elle ne bloque
 * plus une nouvelle arrivée et ne peut plus être fermée par une sortie.
 */
const OPEN_SESSION_MAX_MS = 20 * 60 * 60 * 1000;

function formatTimeBenin(d) {
  try {
    return new Date(d).toLocaleTimeString('fr-FR', {
      timeZone: 'Africa/Porto-Novo',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

/** Dernière arrivée de l'employé sur ce site encore sans sortie (et pas trop ancienne). */
async function findOpenArrival({ siteId, employeeId, now }) {
  const lastArrival = await StaffPresenceRecord.findOne({ siteId, employeeId, kind: 'arrival' })
    .sort({ checkedAt: -1, _id: -1 })
    .lean();
  if (!lastArrival?.checkedAt) return null;
  if (now.getTime() - new Date(lastArrival.checkedAt).getTime() > OPEN_SESSION_MAX_MS) return null;
  const exit = await StaffPresenceRecord.findOne({
    siteId,
    employeeId,
    kind: 'exit',
    shiftWindowKey: lastArrival.shiftWindowKey,
  })
    .select('_id')
    .lean();
  return exit ? null : lastArrival;
}

function newSessionKey(dateKey) {
  return `${dateKey}-libre-${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
}

function successMessage(kind) {
  return kind === 'exit' ? 'Sortie enregistrée' : 'Arrivée enregistrée';
}

function shiftsPayload() {
  return SHIFT_IDS.map((id) => ({ id, label: SHIFTS[id].label, scheduledMinutes: SHIFTS[id].scheduledMinutes }));
}

function parseCheckBody(req) {
  const body = req.body || {};
  return {
    employeeId: String(body.employeeId || '').trim(),
  };
}

function buildPhotosFilter(req) {
  const filter = { selfieUrl: { $exists: true, $ne: '' } };
  const dateFrom = String(req.query.dateFrom || '').trim();
  const dateTo = String(req.query.dateTo || '').trim();
  const kind = String(req.query.kind || '').trim().toLowerCase();
  const siteId = String(req.query.site || req.query.siteId || '').trim().toLowerCase();

  if (VALID_KINDS.has(kind)) filter.kind = kind;
  if (siteId && isValidSiteId(siteId)) filter.siteId = siteId;

  if (dateFrom && dateTo) {
    filter.dateKey = { $gte: dateFrom, $lte: dateTo };
  } else if (dateFrom) {
    filter.dateKey = dateFrom;
  } else if (dateTo) {
    filter.dateKey = { $lte: dateTo };
  } else if (req.query.date) {
    filter.dateKey = String(req.query.date).trim();
  }

  return filter;
}

/** Admin : tous les sites ou un site (?site=zogbo). */
router.get('/settings', auth, isStaffPresence, async (req, res) => {
  try {
    await ensureRecordIndexes();
    await refreshSitesCache({ force: true });
    const siteQuery = String(req.query.site || '').trim().toLowerCase();
    if (siteQuery && isValidSiteId(siteQuery)) {
      const doc = await getOrCreateSiteSettings(siteQuery);
      return res.json(await serializeSettings(doc));
    }
    const all = await ensureAllSiteSettings();
    const branding = await getKingFishBranding();
    const activeSites = await listSites({ activeOnly: true });
    const sites = await Promise.all(activeSites.map((s) => serializeSettings(all[s.id])));
    res.json({
      sites,
      companyName: branding.companyName,
      companyLogo: branding.companyLogo,
      companyLogoDataUrl: branding.companyLogoDataUrl,
    });
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

router.post('/settings/regenerate', auth, isStaffPresence, async (req, res) => {
  try {
    const kind = String(req.body?.kind || 'both').trim().toLowerCase();
    const siteId = String(req.body?.site || req.body?.siteId || DEFAULT_SITE_ID).trim().toLowerCase();
    const doc = await getOrCreateSiteSettings(siteId);
    if (kind === 'arrival' || kind === 'both') doc.arrivalCode = newPresenceCode();
    if (kind === 'exit' || kind === 'both') doc.exitCode = newPresenceCode();
    await doc.save();
    res.json(await serializeSettings(doc));
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

/** Admin : employés par site. */
router.get('/employees', auth, isStaffPresence, async (req, res) => {
  try {
    const filter = {};
    const siteId = String(req.query.site || req.query.siteId || '').trim().toLowerCase();
    if (siteId && isValidSiteId(siteId)) filter.siteId = siteId;
    if (req.query.active === 'true') filter.active = true;
    if (req.query.active === 'false') filter.active = false;
    const employees = await StaffEmployee.find(filter)
      .sort({ siteId: 1, lastName: 1, firstName: 1 })
      .lean();
    res.json(employees);
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

router.post('/employees', auth, isStaffPresence, async (req, res) => {
  try {
    const firstName = normalizeNamePart(req.body?.firstName);
    const siteId = String(req.body?.siteId || req.body?.site || DEFAULT_SITE_ID).trim().toLowerCase();
    if (!isValidSiteId(siteId)) return res.status(400).json({ message: 'Site invalide' });
    if (!firstName || firstName.length < 2) {
      return res.status(400).json({ message: 'Prénom requis (2 caractères min.)' });
    }
    const lastNameRaw = normalizeNamePart(req.body?.lastName);
    const lastName = lastNameRaw && lastNameRaw !== '·' ? lastNameRaw : '·';
    const restDays = Array.isArray(req.body?.restDays) ? req.body.restDays.map(Number) : [];
    if (restDays.length && !isValidRestDays(restDays)) {
      return res.status(400).json({ message: 'Jours de repos invalides' });
    }
    const contractDaysPerWeek = Math.min(
      7,
      Math.max(1, Number(req.body?.contractDaysPerWeek) || 5)
    );
    const employee = await StaffEmployee.create({
      firstName,
      lastName,
      normalizedName: normalizeFullKey(firstName, lastName),
      siteId,
      active: req.body?.active !== false,
      restDays,
      contractDaysPerWeek,
      notes: String(req.body?.notes || '').trim().slice(0, 500),
    });
    res.status(201).json(employee);
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

router.put('/employees/:id', auth, isStaffPresence, async (req, res) => {
  try {
    const employee = await StaffEmployee.findById(req.params.id);
    if (!employee) return res.status(404).json({ message: 'Employé introuvable' });
    if (req.body?.firstName != null) {
      employee.firstName = normalizeNamePart(req.body.firstName);
    }
    if (req.body?.lastName != null) {
      employee.lastName = normalizeNamePart(req.body.lastName);
    }
    if (req.body?.siteId != null || req.body?.site != null) {
      const siteId = String(req.body.siteId || req.body.site).trim().toLowerCase();
      if (!isValidSiteId(siteId)) return res.status(400).json({ message: 'Site invalide' });
      employee.siteId = siteId;
    }
    if (req.body?.active != null) employee.active = !!req.body.active;
    if (req.body?.restDays != null) {
      const restDays = Array.isArray(req.body.restDays) ? req.body.restDays.map(Number) : [];
      if (restDays.length && !isValidRestDays(restDays)) {
        return res.status(400).json({ message: 'Jours de repos invalides' });
      }
      employee.restDays = restDays;
    }
    if (req.body?.contractDaysPerWeek != null) {
      employee.contractDaysPerWeek = Math.min(
        7,
        Math.max(1, Number(req.body.contractDaysPerWeek) || 5)
      );
    }
    if (req.body?.notes != null) employee.notes = String(req.body.notes).trim().slice(0, 500);
    employee.normalizedName = normalizeFullKey(employee.firstName, employee.lastName);
    await employee.save();
    res.json(employee);
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

router.delete('/employees/:id', auth, isStaffPresence, async (req, res) => {
  try {
    const employee = await StaffEmployee.findById(req.params.id);
    if (!employee) return res.status(404).json({ message: 'Employé introuvable' });
    employee.active = false;
    await employee.save();
    res.json({ ok: true, employee });
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

/** Admin : planning hebdomadaire par site. */
router.get('/schedule', auth, isStaffPresence, async (req, res) => {
  try {
    const siteId = String(req.query.site || req.query.siteId || DEFAULT_SITE_ID).trim().toLowerCase();
    if (!isValidSiteId(siteId)) return res.status(400).json({ message: 'Site invalide' });
    const schedule = await getScheduleForSite(siteId);
    const employees = await StaffEmployee.find({ siteId }).sort({ firstName: 1, lastName: 1 }).lean();
    res.json({ schedule, employees, weekdays: WEEKDAYS });
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

router.put('/schedule', auth, isStaffPresence, async (req, res) => {
  try {
    const siteId = String(req.body?.siteId || req.body?.site || DEFAULT_SITE_ID).trim().toLowerCase();
    if (!isValidSiteId(siteId)) return res.status(400).json({ message: 'Site invalide' });

    const rules = req.body?.rules || {};
    const slots = normalizeSlots(req.body?.slots || []);

    let doc = await StaffWeeklySchedule.findOne({ siteId });
    if (!doc) {
      doc = new StaffWeeklySchedule({ siteId });
    }

    doc.rules = {
      open247: rules.open247 !== false,
      mondayNightClosed: !!rules.mondayNightClosed,
      binomeMin: Math.min(6, Math.max(1, Number(rules.binomeMin) || 2)),
      maxRestDaysPerWeek: Math.min(6, Math.max(0, Number(rules.maxRestDaysPerWeek) ?? 1)),
      planningEnabled: rules.planningEnabled !== false,
      notes: String(rules.notes || '').trim().slice(0, 1000),
    };
    doc.slots = slots.map((s) => ({
      weekday: s.weekday,
      shift: s.shift,
      closed: !!s.closed,
      employeeIds: s.employeeIds,
    }));
    await doc.save();

    const employees = await StaffEmployee.find({ siteId }).sort({ firstName: 1 }).lean();
    res.json({ schedule: serializeSchedule(doc.toObject(), employees), employees });
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

router.post('/schedule/seed-gbegamey', auth, isStaffPresence, async (req, res) => {
  try {
    const force = String(req.query.force || req.body?.force || '').trim() === 'true';
    const result = await seedGbegameyPlanning({ force });
    res.json(result);
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

router.post('/schedule/seed-zogbo', auth, isStaffPresence, async (req, res) => {
  try {
    const force = String(req.query.force || req.body?.force || '').trim() === 'true';
    const result = await seedZogboPlanning({ force });
    res.json(result);
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

router.post('/schedule/seed', auth, isStaffPresence, async (req, res) => {
  try {
    const force = String(req.query.force || req.body?.force || '').trim() === 'true';
    const siteId = String(req.body?.siteId || req.query.site || req.query.siteId || '')
      .trim()
      .toLowerCase();
    if (!siteId) return res.status(400).json({ message: 'siteId requis' });
    const result = await seedSitePlanning(siteId, { force });
    res.json(result);
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

/** Admin : présences + synthèse heures sup. */
router.get('/records', auth, isStaffPresence, async (req, res) => {
  try {
    await ensureRecordIndexes();
    const filter = {};
    const dateFrom = String(req.query.dateFrom || '').trim();
    const dateTo = String(req.query.dateTo || '').trim();
    const kind = String(req.query.kind || '').trim().toLowerCase();
    const siteId = String(req.query.site || req.query.siteId || '').trim().toLowerCase();
    const overtimeOnly = String(req.query.overtimeOnly || '').trim() === 'true';

    if (VALID_KINDS.has(kind)) filter.kind = kind;
    if (siteId && isValidSiteId(siteId)) filter.siteId = siteId;
    if (overtimeOnly) filter.overtimeMinutes = { $gt: 0 };

    if (dateFrom && dateTo) {
      filter.dateKey = { $gte: dateFrom, $lte: dateTo };
    } else if (dateFrom) {
      filter.dateKey = dateFrom;
    } else if (dateTo) {
      filter.dateKey = { $lte: dateTo };
    } else if (req.query.date) {
      filter.dateKey = String(req.query.date).trim();
    }

    const records = await StaffPresenceRecord.find(filter)
      .sort({ checkedAt: -1, _id: -1 })
      .lean();

    if (String(req.query.summary || '') === 'true') {
      const pairs = await StaffPresenceRecord.find({
        ...(filter.siteId ? { siteId: filter.siteId } : {}),
        ...(filter.dateKey ? { dateKey: filter.dateKey } : {}),
        kind: 'exit',
        overtimeMinutes: { $gt: 0 },
      })
        .sort({ overtimeMinutes: -1 })
        .lean();
      return res.json({ records, overtimeSummary: pairs });
    }

    res.json(records);
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

/**
 * Admin : feuille de temps hebdomadaire (heures, retards, départs anticipés)
 * depuis le premier scan, ou sur la période demandée.
 */
router.get('/timesheet', auth, isStaffPresence, async (req, res) => {
  try {
    const filter = {};
    const siteId = String(req.query.site || req.query.siteId || '').trim().toLowerCase();
    if (siteId && isValidSiteId(siteId)) filter.siteId = siteId;
    const employeeId = String(req.query.employeeId || '').trim();
    if (employeeId && /^[a-f0-9]{24}$/i.test(employeeId)) filter.employeeId = employeeId;
    const dateFrom = String(req.query.dateFrom || '').trim();
    const dateTo = String(req.query.dateTo || '').trim();
    const dateRe = /^\d{4}-\d{2}-\d{2}$/;
    if (dateRe.test(dateFrom) || dateRe.test(dateTo)) {
      filter.dateKey = {};
      if (dateRe.test(dateFrom)) filter.dateKey.$gte = dateFrom;
      if (dateRe.test(dateTo)) filter.dateKey.$lte = dateTo;
    }

    const records = await StaffPresenceRecord.find(filter)
      .select('firstName lastName normalizedName employeeId siteId shift shiftWindowKey kind dateKey checkedAt')
      .sort({ checkedAt: 1, _id: 1 })
      .lean();

    const siteIds = [...new Set(records.map((r) => r.siteId))];
    const [schedules, employees] = await Promise.all([
      StaffWeeklySchedule.find({ siteId: { $in: siteIds } }).lean(),
      StaffEmployee.find({ siteId: { $in: siteIds } }).lean(),
    ]);

    const sheet = buildTimesheet(records, {
      schedulesBySite: new Map(schedules.map((s) => [s.siteId, s])),
      employeesById: new Map(employees.map((e) => [String(e._id), e])),
    });
    res.json({
      ...sheet,
      siteId: filter.siteId || null,
      siteLabel: filter.siteId ? siteLabel(filter.siteId) : 'Tous les sites',
      dateFrom: dateRe.test(dateFrom) ? dateFrom : null,
      dateTo: dateRe.test(dateTo) ? dateTo : null,
      generatedAt: new Date(),
    });
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

/** Admin : supprimer un enregistrement (test ou erreur). */
router.delete('/records/:id', auth, isStaffPresence, async (req, res) => {
  try {
    const record = await StaffPresenceRecord.findById(req.params.id);
    if (!record) return res.status(404).json({ message: 'Enregistrement introuvable' });

    const localSelfie = resolveLocalSelfiePath(record.selfieUrl);
    if (localSelfie && fs.existsSync(localSelfie)) {
      try {
        fs.unlinkSync(localSelfie);
      } catch {
        /* ignore */
      }
    }

    await record.deleteOne();
    res.json({ ok: true, deletedId: record._id });
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

/** Public : valider QR + contexte site / plages / employés actifs. */
router.get('/public/:code', async (req, res) => {
  try {
    const code = String(req.params.code || '').trim();
    if (!code) return res.status(400).json({ message: 'Code manquant' });
    const settings = await findSettingsByCode(code);
    if (!settings) return res.status(404).json({ message: 'QR code invalide' });
    const kind = resolveKindFromCode(settings, code);
    if (!kind) return res.status(404).json({ message: 'QR code invalide' });

    const siteId = settings.key || DEFAULT_SITE_ID;
    const employees = await StaffEmployee.find({ siteId, active: true })
      .sort({ lastName: 1, firstName: 1 })
      .select('_id firstName lastName siteId')
      .lean();

    res.json({
      ok: true,
      code,
      kind,
      kindLabel: kindLabel(kind),
      siteId,
      siteLabel: siteLabel(siteId),
      todayKey: dateKeyBenin(),
      selfieRequired: true,
      employees,
    });
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

/** Public : selfie (obligatoire) + employé → arrivée ou sortie, à toute heure. */
router.post('/public/:code/check', uploadStaffPresence.single('selfie'), async (req, res) => {
  try {
    await ensureRecordIndexes();
    const code = String(req.params.code || '').trim();
    if (!code) return res.status(400).json({ message: 'Code manquant' });
    if (!req.file?.buffer?.length) {
      return res.status(400).json({ message: 'Selfie obligatoire : prenez une photo pour pointer.' });
    }

    const settings = await findSettingsByCode(code);
    if (!settings) return res.status(404).json({ message: 'QR code invalide' });
    const kind = resolveKindFromCode(settings, code);
    if (!kind) return res.status(404).json({ message: 'QR code invalide' });

    const siteId = settings.key || DEFAULT_SITE_ID;
    const { employeeId } = parseCheckBody(req);
    if (!employeeId) return res.status(400).json({ message: 'Employé requis' });

    const employee = await StaffEmployee.findOne({ _id: employeeId, siteId, active: true })
      .lean()
      .catch(() => null);
    if (!employee) {
      return res.status(400).json({ message: 'Employé introuvable pour ce site' });
    }

    const now = new Date();
    const dateKey = dateKeyBenin(now);
    const openArrival = await findOpenArrival({ siteId, employeeId: employee._id, now });

    if (kind === 'arrival' && openArrival) {
      return res.status(409).json({
        ok: false,
        code: 'ARRIVAL_ALREADY_OPEN',
        message: `Arrivée déjà enregistrée à ${formatTimeBenin(openArrival.checkedAt)}. Scannez le QR de sortie avant une nouvelle arrivée.`,
        checkedAt: openArrival.checkedAt,
      });
    }
    if (kind === 'exit' && !openArrival) {
      return res.status(409).json({
        ok: false,
        code: 'NO_OPEN_ARRIVAL',
        message: 'Aucune arrivée en cours pour vous. Scannez d’abord le QR d’arrivée.',
      });
    }

    const storedSelfie = await persistStaffSelfie(req.file);

    const windowKey = kind === 'exit' ? openArrival.shiftWindowKey : newSessionKey(dateKey);
    const workedMinutes =
      kind === 'exit'
        ? Math.max(0, Math.round((now.getTime() - new Date(openArrival.checkedAt).getTime()) / 60000))
        : null;

    const record = await StaffPresenceRecord.create({
      firstName: employee.firstName,
      lastName:
        !employee.lastName || employee.lastName === '·' ? '' : String(employee.lastName).trim(),
      normalizedName: employee.normalizedName,
      employeeId: employee._id,
      siteId,
      shiftWindowKey: windowKey,
      kind,
      dateKey,
      checkedAt: now,
      selfieUrl: storedSelfie.url,
      selfieKey: storedSelfie.key || '',
      selfieMime: storedSelfie.mime || '',
      ...(storedSelfie.data ? { selfieData: storedSelfie.data } : {}),
      workedMinutes,
      overtimeMinutes: null,
      code,
      checkedIp: clientIp(req),
      userAgent: String(req.headers['user-agent'] || '').slice(0, 500),
    });

    res.status(201).json({
      ok: true,
      alreadyPresent: false,
      kind,
      kindLabel: kindLabel(kind),
      siteId,
      siteLabel: siteLabel(siteId),
      firstName: record.firstName,
      lastName: record.lastName,
      checkedAt: record.checkedAt,
      arrivalAt: kind === 'exit' ? openArrival.checkedAt : record.checkedAt,
      workedMinutes,
      dateKey: record.dateKey,
      message: successMessage(kind),
    });

    notifyPresenceRecorded({
      record: record.toObject ? record.toObject() : record,
      arrivalRecord: kind === 'exit' ? openArrival : null,
    }).catch((err) => {
      console.error('Alerte email présence:', err?.message || err);
    });
  } catch (e) {
    if (e?.code === 11000) {
      return res.status(409).json({ message: 'Pointage déjà enregistré, réessayez dans un instant.' });
    }
    res.status(500).json({ message: e.message });
  }
});

router.get('/meta/sites', auth, isStaffPresence, async (_req, res) => {
  try {
    const sites = await listSites({ activeOnly: true });
    res.json({
      sites: sites.map((s) => ({ id: s.id, label: s.label })),
      shifts: shiftsPayload(),
    });
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

/** Admin : liste / création de sites. */
router.get('/sites', auth, isStaffPresence, async (req, res) => {
  try {
    const activeOnly = String(req.query.all || '') !== 'true';
    const sites = await listSites({ activeOnly });
    res.json({ sites });
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

router.post('/sites', auth, isStaffPresence, async (req, res) => {
  try {
    const site = await createSite({
      id: req.body?.id,
      label: req.body?.label || req.body?.name,
      notes: req.body?.notes,
      sortOrder: req.body?.sortOrder,
    });
    await getOrCreateSiteSettings(site.id);
    res.status(201).json({ site });
  } catch (e) {
    res.status(e.status || 500).json({ message: e.message });
  }
});

router.patch('/sites/:siteId', auth, isStaffPresence, async (req, res) => {
  try {
    const site = await updateSite(req.params.siteId, {
      label: req.body?.label,
      notes: req.body?.notes,
      active: req.body?.active,
      sortOrder: req.body?.sortOrder,
      lat: req.body?.lat,
      lng: req.body?.lng,
      radiusM: req.body?.radiusM,
    });
    res.json({ site });
  } catch (e) {
    res.status(e.status || 500).json({ message: e.message });
  }
});

/**
 * Public : les 2 QR actifs du jour (arrivée + sortie) pour un site.
 * Page /présence-actif/:siteId.
 */
router.get('/public-active/:siteId', async (req, res) => {
  try {
    await refreshSitesCache();
    const siteId = normalizeSiteId(req.params.siteId);
    if (!isValidSiteId(siteId)) {
      return res.status(404).json({ message: 'Site introuvable' });
    }

    const doc = await getOrCreateSiteSettings(siteId);
    if (!doc.arrivalDailyCode || !doc.exitDailyCode) {
      return res.status(500).json({ message: 'Tokens journaliers indisponibles' });
    }

    const pageUrl = publicActifPageUrl(siteId);
    res.json({
      ok: true,
      siteId,
      siteLabel: siteLabel(siteId),
      dateKey: doc.dailyTokenDateKey || dateKeyBenin(),
      expiresAt: nextMidnightBeninIso(),
      serverNow: new Date().toISOString(),
      pageUrl,
      pageUrlFr: publicActifPageUrlFr(siteId),
      arrival: {
        kind: 'arrival',
        kindLabel: kindLabel('arrival'),
        code: doc.arrivalDailyCode,
        publicUrl: publicPresenceUrl(doc.arrivalDailyCode),
      },
      exit: {
        kind: 'exit',
        kindLabel: kindLabel('exit'),
        code: doc.exitDailyCode,
        publicUrl: publicPresenceUrl(doc.exitDailyCode),
      },
    });
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

/**
 * @deprecated Prefer GET /public-active/:siteId (les 2 QR sur une page).
 * Conservé pour compatibilité.
 */
router.get('/public-active/:siteId/:kind', async (req, res) => {
  try {
    await refreshSitesCache();
    const siteId = normalizeSiteId(req.params.siteId);
    if (!isValidSiteId(siteId)) {
      return res.status(404).json({ message: 'Site introuvable' });
    }
    const kindRaw = String(req.params.kind || '')
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    let kind = null;
    if (kindRaw === 'arrival' || kindRaw === 'arrivee' || kindRaw === 'entree') kind = 'arrival';
    if (kindRaw === 'exit' || kindRaw === 'sortie') kind = 'exit';
    if (!kind) return res.status(400).json({ message: 'Type invalide (arrivée ou sortie)' });

    const doc = await getOrCreateSiteSettings(siteId);
    const code = kind === 'exit' ? doc.exitDailyCode : doc.arrivalDailyCode;
    if (!code) return res.status(500).json({ message: 'Token journalier indisponible' });

    res.json({
      ok: true,
      siteId,
      siteLabel: siteLabel(siteId),
      kind,
      kindLabel: kindLabel(kind),
      dateKey: doc.dailyTokenDateKey || dateKeyBenin(),
      code,
      publicUrl: publicPresenceUrl(code),
      pageUrl: publicActifPageUrl(siteId),
      expiresAt: nextMidnightBeninIso(),
      serverNow: new Date().toISOString(),
    });
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

/** Admin : galerie photos (selfies arrivée / sortie). */
router.get('/photos', auth, isStaffPresence, async (req, res) => {
  try {
    await ensureRecordIndexes();
    const filter = buildPhotosFilter(req);
    const records = await StaffPresenceRecord.find(filter)
      .sort({ checkedAt: -1, _id: -1 })
      .select(
        'firstName lastName siteId shift kind dateKey checkedAt selfieUrl overtimeMinutes workedMinutes employeeId'
      )
      .lean();
    res.json({ photos: records, total: records.length });
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

/** Admin : export ZIP de toutes les photos filtrées + index JSON. */
router.get('/photos/export-zip', auth, isStaffPresence, async (req, res) => {
  let archiver;
  try {
    archiver = require('archiver');
  } catch {
    return res.status(503).json({ message: 'Export ZIP indisponible (dépendance archiver manquante)' });
  }

  try {
    await ensureRecordIndexes();
    const filter = buildPhotosFilter(req);
    const records = await StaffPresenceRecord.find(filter)
      .sort({ checkedAt: 1, _id: 1 })
      .select('firstName lastName siteId shift kind dateKey checkedAt selfieUrl')
      .lean();

    const dateFrom = String(req.query.dateFrom || '').trim() || 'all';
    const dateTo = String(req.query.dateTo || '').trim() || 'all';
    const filename = `presence-photos_${dateFrom}_${dateTo}.zip`;

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

    const archive = archiver('zip', { zlib: { level: 6 } });
    archive.on('error', (err) => {
      console.error('ZIP présence:', err);
      if (!res.headersSent) res.status(500).json({ message: err.message });
    });
    archive.pipe(res);

    const manifest = [];
    const usedNames = new Set();

    for (const record of records) {
      const buf = await readSelfieBuffer(record.selfieUrl);
      if (!buf?.length) continue;

      let name = safeZipBaseName(record);
      while (usedNames.has(name)) {
        name = name.replace(/\.jpg$/, `_${manifest.length}.jpg`);
      }
      usedNames.add(name);
      archive.append(buf, { name: `photos/${name}` });

      manifest.push({
        file: `photos/${name}`,
        firstName: record.firstName,
        lastName: record.lastName,
        siteId: record.siteId,
        siteLabel: siteLabel(record.siteId),
        shift: record.shift,
        shiftLabel: record.shift ? shiftLabel(record.shift) : '',
        kind: record.kind,
        kindLabel: kindLabel(record.kind),
        dateKey: record.dateKey,
        checkedAt: record.checkedAt,
        selfieUrl: record.selfieUrl,
      });
    }

    archive.append(JSON.stringify({ exportedAt: new Date().toISOString(), total: manifest.length, items: manifest }, null, 2), {
      name: 'index.json',
    });

    await archive.finalize();
  } catch (e) {
    if (!res.headersSent) res.status(500).json({ message: e.message });
  }
});

module.exports = router;
