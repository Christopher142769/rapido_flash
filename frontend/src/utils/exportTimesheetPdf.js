import { jsPDF } from 'jspdf';
import { fetchImageAsDataUrl } from './exportStaffPresence';
import {
  fmtBalance,
  fmtDateFull,
  fmtDayLong,
  fmtDuration,
  fmtTime,
  personName,
  weekRangeLabel,
} from './timesheetFormat';

const C = {
  brown: [58, 26, 8],
  brownMid: [92, 46, 11],
  amber: [199, 109, 46],
  gold: [224, 161, 106],
  cream: [250, 247, 242],
  creamDark: [242, 234, 224],
  ink: [28, 20, 16],
  muted: [110, 98, 86],
  line: [228, 216, 202],
  white: [255, 255, 255],
  bad: [180, 67, 42],
  badSoft: [248, 228, 222],
  warn: [201, 130, 31],
  good: [47, 125, 74],
  goodSoft: [226, 241, 231],
};

const PAGE_W = 210;
const PAGE_H = 297;
const M = 14;
const CW = PAGE_W - M * 2;

function toneColor(balance) {
  if (balance <= -30) return C.bad;
  if (balance < 0) return C.warn;
  return C.good;
}

/** jsPDF/Helvetica ne connaît pas l’apostrophe typographique ni l’espace fine. */
function t(s) {
  return String(s ?? '')
    .replace(/[’‘]/g, "'")
    .replace(/[  ]/g, ' ');
}

/** Logo réduit à 160 px pour garder un PDF léger (l'original pèse plusieurs Mo). */
async function loadLogo() {
  try {
    const src = await fetchImageAsDataUrl('/images/logo.png');
    if (!src) return null;
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = src;
    });
    const size = 160;
    const scale = Math.min(size / img.width, size / img.height, 1);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

function createDoc() {
  return new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
}

function paintBg(doc) {
  doc.setFillColor(...C.cream);
  doc.rect(0, 0, PAGE_W, PAGE_H, 'F');
}

function header(doc, { title, subtitle, eyebrow, logo }) {
  paintBg(doc);
  doc.setFillColor(...C.brown);
  doc.rect(0, 0, PAGE_W, 46, 'F');
  // Halo doré discret en haut à droite
  doc.setFillColor(...C.brownMid);
  doc.circle(PAGE_W - 8, -6, 42, 'F');
  doc.setFillColor(...C.amber);
  doc.rect(0, 46, PAGE_W, 1.3, 'F');

  let x = M;
  if (logo) {
    doc.setFillColor(...C.white);
    doc.roundedRect(M, 11, 22, 22, 4, 4, 'F');
    try {
      doc.addImage(logo, 'PNG', M + 2, 13, 18, 18);
    } catch {
      /* logo illisible */
    }
    x = M + 28;
  }
  doc.setTextColor(...C.gold);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.text(t(eyebrow).toUpperCase(), x, 15, { charSpace: 0.6 });
  doc.setTextColor(...C.white);
  doc.setFontSize(18);
  doc.text(t(title), x, 25);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(255, 230, 205);
  doc.text(doc.splitTextToSize(t(subtitle), CW - (x - M)), x, 32);
  return 56;
}

function footer(doc, label) {
  const pages = doc.internal.getNumberOfPages();
  for (let i = 1; i <= pages; i += 1) {
    doc.setPage(i);
    doc.setDrawColor(...C.line);
    doc.setLineWidth(0.3);
    doc.line(M, PAGE_H - 12, PAGE_W - M, PAGE_H - 12);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(...C.muted);
    doc.text(t(label), M, PAGE_H - 7);
    doc.text(`Page ${i} / ${pages}`, PAGE_W - M, PAGE_H - 7, { align: 'right' });
  }
}

function newPage(doc) {
  doc.addPage();
  paintBg(doc);
  return 16;
}

function ensure(doc, y, need) {
  if (y + need > PAGE_H - 18) return newPage(doc);
  return y;
}

function kpiCards(doc, y, cards) {
  const gap = 4;
  const w = (CW - gap * (cards.length - 1)) / cards.length;
  const h = 26;
  cards.forEach((c, i) => {
    const x = M + i * (w + gap);
    doc.setFillColor(...C.white);
    doc.setDrawColor(...C.line);
    doc.setLineWidth(0.3);
    doc.roundedRect(x, y, w, h, 3, 3, 'FD');
    doc.setFillColor(...(c.color || C.amber));
    doc.rect(x + 0.2, y + h - 1.6, w - 0.4, 1.4, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.8);
    doc.setTextColor(...C.muted);
    doc.text(t(c.label).toUpperCase(), x + 4, y + 7, { charSpace: 0.3 });
    doc.setFontSize(14);
    doc.setTextColor(...(c.valueColor || C.ink));
    doc.text(t(c.value), x + 4, y + 15.5);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(...C.muted);
    doc.text(doc.splitTextToSize(t(c.hint || ''), w - 8)[0] || '', x + 4, y + 21);
  });
  return y + h + 8;
}

function sectionTitle(doc, y, text, note) {
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(...C.ink);
  doc.text(t(text), M, y);
  if (note) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(...C.muted);
    doc.text(t(note), PAGE_W - M, y, { align: 'right' });
  }
  return y + 5;
}

/**
 * Tableau générique. cols: [{ label, w, align, get(row) → string, color?(row) → rgb, bold? }]
 */
function table(doc, y, cols, rows, { rowH = 7.4, zebra = true, headFill = C.brown, onNewPage } = {}) {
  const drawHead = (yy) => {
    doc.setFillColor(...headFill);
    doc.roundedRect(M, yy, CW, 7.5, 1.6, 1.6, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7);
    doc.setTextColor(...C.white);
    let x = M;
    cols.forEach((c) => {
      const tx = c.align === 'right' ? x + c.w - 2.5 : c.align === 'center' ? x + c.w / 2 : x + 2.5;
      doc.text(t(c.label).toUpperCase(), tx, yy + 4.9, { align: c.align || 'left', charSpace: 0.2 });
      x += c.w;
    });
    return yy + 7.5;
  };

  y = drawHead(y);
  rows.forEach((row, i) => {
    if (y + rowH > PAGE_H - 18) {
      y = newPage(doc);
      if (onNewPage) y = onNewPage(y);
      y = drawHead(y);
    }
    if (row.__highlight) {
      doc.setFillColor(...row.__highlight);
      doc.rect(M, y, CW, rowH, 'F');
    } else if (zebra && i % 2 === 1) {
      doc.setFillColor(...C.creamDark);
      doc.rect(M, y, CW, rowH, 'F');
    } else {
      doc.setFillColor(...C.white);
      doc.rect(M, y, CW, rowH, 'F');
    }
    let x = M;
    cols.forEach((c) => {
      const val = t(c.get(row));
      doc.setFont('helvetica', c.bold || row.__bold ? 'bold' : 'normal');
      doc.setFontSize(7.8);
      doc.setTextColor(...((c.color && c.color(row)) || C.ink));
      const tx = c.align === 'right' ? x + c.w - 2.5 : c.align === 'center' ? x + c.w / 2 : x + 2.5;
      doc.text(val, tx, y + rowH / 2 + 1.3, { align: c.align || 'left' });
      x += c.w;
    });
    y += rowH;
  });
  doc.setDrawColor(...C.line);
  doc.setLineWidth(0.3);
  doc.line(M, y, PAGE_W - M, y);
  return y + 6;
}

/** Barres hebdo : retards (rouge) + départs anticipés (ambre) empilés. */
function weeklyBars(doc, y, weeks) {
  const list = weeks.slice().reverse().slice(-16);
  if (list.length < 2) return y;
  const h = 44;
  doc.setFillColor(...C.white);
  doc.setDrawColor(...C.line);
  doc.roundedRect(M, y, CW, h + 16, 3, 3, 'FD');
  const max = Math.max(10, ...list.map((w) => w.totals.lateMinutes + w.totals.earlyLeaveMinutes));
  const innerX = M + 8;
  const innerW = CW - 16;
  const baseY = y + 6 + h;
  const slot = innerW / list.length;
  const bw = Math.min(10, slot * 0.55);
  doc.setDrawColor(...C.line);
  [0.5, 1].forEach((f) => {
    const gy = baseY - h * f;
    doc.setLineDashPattern([0.8, 0.8], 0);
    doc.line(innerX, gy, innerX + innerW, gy);
    doc.setLineDashPattern([], 0);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6);
    doc.setTextColor(...C.muted);
    doc.text(fmtDuration(Math.round(max * f)), innerX - 1, gy - 0.8);
  });
  list.forEach((w, i) => {
    const cx = innerX + slot * i + slot / 2;
    const lh = (w.totals.lateMinutes / max) * h;
    const eh = (w.totals.earlyLeaveMinutes / max) * h;
    if (lh > 0) {
      doc.setFillColor(...C.bad);
      doc.rect(cx - bw / 2, baseY - lh, bw, lh, 'F');
    }
    if (eh > 0) {
      doc.setFillColor(...C.gold);
      doc.rect(cx - bw / 2, baseY - lh - eh, bw, eh, 'F');
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    doc.setTextColor(...C.muted);
    doc.text(`S${w.isoWeek}`, cx, baseY + 4.5, { align: 'center' });
  });
  // Légende
  const ly = y + h + 13;
  doc.setFillColor(...C.bad);
  doc.rect(innerX, ly - 2.3, 3, 3, 'F');
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(...C.ink);
  doc.text('Retards', innerX + 4.5, ly);
  doc.setFillColor(...C.gold);
  doc.rect(innerX + 22, ly - 2.3, 3, 3, 'F');
  doc.text('Départs anticipés', innerX + 26.5, ly);
  return y + h + 22;
}

function periodLabel(meta) {
  if (!meta.dateFrom && !meta.dateTo) return 'Aucune donnée';
  return `Du ${fmtDateFull(meta.dateFrom)} au ${fmtDateFull(meta.dateTo)}`;
}

function stamp() {
  return new Date().toLocaleString('fr-FR', { timeZone: 'Africa/Porto-Novo', dateStyle: 'long', timeStyle: 'short' });
}

function slug(s) {
  return String(s || 'employe')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();
}

const METHOD_NOTE =
  "Méthode : chaque journée est comparée aux 8 h de la plage prévue au planning (matin 08:00-16:00, soir 16:00-00:00), " +
  "ou à défaut à la plage la plus proche de l'heure d'arrivée. Retard = arrivée après le début de plage ; départ anticipé = " +
  'sortie avant la fin de plage. Heures issues de l\'horloge du serveur au moment du scan QR + selfie. Les pointages sans sortie ne sont pas comptés.';

function methodBlock(doc, y) {
  y = ensure(doc, y, 20);
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(7);
  doc.setTextColor(...C.muted);
  const lines = doc.splitTextToSize(t(METHOD_NOTE), CW);
  doc.text(lines, M, y);
  return y + lines.length * 3.2 + 4;
}

export async function exportEmployeeTimesheetPdf(emp, meta) {
  const doc = createDoc();
  const logo = await loadLogo();
  const name = personName(emp);
  const T = emp.totals;
  const expected = meta.expectedDailyMinutes || 480;
  const site = meta.siteLabelOf ? meta.siteLabelOf(emp.siteId) : emp.siteId;

  let y = header(doc, {
    eyebrow: 'Relevé du temps de travail',
    title: name,
    subtitle: `${site} · ${periodLabel(meta)} · ${T.daysWorked} jour(s) travaillé(s) sur ${emp.weeks.length} semaine(s)`,
    logo,
  });

  y = kpiCards(doc, y, [
    {
      label: 'Moyenne par jour',
      value: fmtDuration(T.avgDailyMinutes),
      hint: `pour ${fmtDuration(expected)} attendues`,
      color: toneColor(T.avgDailyMinutes - expected),
    },
    {
      label: 'Retards cumulés',
      value: fmtDuration(T.lateMinutes),
      hint: `${T.lateCount} arrivée(s) en retard`,
      color: T.lateMinutes ? C.bad : C.good,
      valueColor: T.lateMinutes ? C.bad : C.ink,
    },
    {
      label: 'Départs anticipés',
      value: fmtDuration(T.earlyLeaveMinutes),
      hint: `${T.earlyLeaveCount} départ(s) avant l'heure`,
      color: T.earlyLeaveMinutes ? C.bad : C.good,
      valueColor: T.earlyLeaveMinutes ? C.bad : C.ink,
    },
    {
      label: 'Solde',
      value: fmtBalance(T.balanceMinutes),
      hint: `${fmtDuration(T.workedMinutes)} / ${fmtDuration(T.expectedMinutes)}`,
      color: toneColor(T.balanceMinutes),
      valueColor: toneColor(T.balanceMinutes),
    },
  ]);

  // Encadré de synthèse en une phrase
  const lost = T.lateMinutes + T.earlyLeaveMinutes;
  doc.setFillColor(...(lost ? C.badSoft : C.goodSoft));
  doc.roundedRect(M, y - 2, CW, 12, 2.5, 2.5, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(...(lost ? C.bad : C.good));
  doc.text(
    t(
      lost
        ? `Temps non effectué sur la période : ${fmtDuration(lost)} (${fmtDuration(T.lateMinutes)} de retards + ${fmtDuration(T.earlyLeaveMinutes)} de départs anticipés).`
        : 'Aucun retard ni départ anticipé sur la période.'
    ),
    M + 4,
    y + 5.3
  );
  y += 16;

  if (emp.weeks.length > 1) {
    y = sectionTitle(doc, y, 'Temps perdu par semaine');
    y = weeklyBars(doc, y, emp.weeks);
  }

  y = ensure(doc, y, 30);
  y = sectionTitle(doc, y, 'Récapitulatif hebdomadaire', 'semaine ISO, du lundi au dimanche');
  const weekRows = emp.weeks.map((w) => ({ ...w, ...w.totals }));
  weekRows.push({
    __bold: true,
    __highlight: C.creamDark,
    isoWeek: null,
    label: 'Total période',
    ...T,
  });
  y = table(
    doc,
    y,
    [
      { label: 'Semaine', w: 44, get: (r) => (r.isoWeek ? `S${r.isoWeek} · ${weekRangeLabel(r)}` : r.label), bold: true },
      { label: 'Jours', w: 14, align: 'center', get: (r) => String(r.daysWorked) },
      { label: 'Travaillé', w: 22, align: 'right', get: (r) => fmtDuration(r.workedMinutes) },
      { label: 'Attendu', w: 22, align: 'right', get: (r) => fmtDuration(r.expectedMinutes) },
      { label: 'Retards', w: 26, align: 'right', get: (r) => (r.lateMinutes ? `${fmtDuration(r.lateMinutes)} (${r.lateCount})` : '-'), color: (r) => (r.lateMinutes ? C.bad : C.muted) },
      { label: 'Départs ant.', w: 26, align: 'right', get: (r) => (r.earlyLeaveMinutes ? `${fmtDuration(r.earlyLeaveMinutes)} (${r.earlyLeaveCount})` : '-'), color: (r) => (r.earlyLeaveMinutes ? C.bad : C.muted) },
      { label: 'Solde', w: CW - 154, align: 'right', get: (r) => fmtBalance(r.balanceMinutes), color: (r) => toneColor(r.balanceMinutes), bold: true },
    ],
    weekRows
  );

  // Détail jour par jour
  y = ensure(doc, y, 40);
  y = sectionTitle(doc, y, 'Détail jour par jour');
  const dayCols = [
    { label: 'Date', w: 34, get: (d) => fmtDayLong(d.dateKey), bold: true },
    { label: 'Plage prévue', w: 30, get: (d) => (d.referenceStart ? `${d.referenceShiftLabel} ${d.referenceStart}-${d.referenceEnd}` : '-'), color: () => C.muted },
    { label: 'Arrivée', w: 18, align: 'center', get: (d) => fmtTime(d.arrivalAt) },
    { label: 'Retard', w: 20, align: 'right', get: (d) => (d.lateMinutes ? `+${fmtDuration(d.lateMinutes)}` : 'à l\'heure'), color: (d) => (d.lateMinutes ? C.bad : C.good) },
    { label: 'Sortie', w: 18, align: 'center', get: (d) => (d.complete ? fmtTime(d.exitAt) : 'non pointée'), color: (d) => (d.complete ? C.ink : C.warn) },
    { label: 'Départ ant.', w: 22, align: 'right', get: (d) => (d.earlyLeaveMinutes ? `-${fmtDuration(d.earlyLeaveMinutes)}` : '-'), color: (d) => (d.earlyLeaveMinutes ? C.bad : C.muted) },
    { label: 'Travaillé', w: 20, align: 'right', get: (d) => (d.complete ? fmtDuration(d.workedMinutes) : '-'), bold: true },
    { label: 'Solde', w: CW - 162, align: 'right', get: (d) => (d.complete ? fmtBalance(d.balanceMinutes) : '-'), color: (d) => (d.complete ? toneColor(d.balanceMinutes) : C.muted) },
  ];
  for (const w of emp.weeks) {
    y = ensure(doc, y, 26);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(...C.amber);
    doc.text(t(`Semaine ${w.isoWeek} · ${weekRangeLabel(w)}`), M, y);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(...C.muted);
    doc.text(
      t(`${fmtDuration(w.totals.workedMinutes)} travaillées · retards ${fmtDuration(w.totals.lateMinutes)} · départs anticipés ${fmtDuration(w.totals.earlyLeaveMinutes)}`),
      PAGE_W - M,
      y,
      { align: 'right' }
    );
    y += 3;
    y = table(doc, y, dayCols, w.days, { rowH: 6.8, headFill: C.brownMid });
  }

  y = methodBlock(doc, y + 2);

  // Signatures (utile pour un avertissement)
  y = ensure(doc, y, 34);
  const sw = (CW - 10) / 2;
  [
    ['Signature de l\'employé(e)', `${name}`],
    ['Signature responsable RH', 'Nom, date et cachet'],
  ].forEach(([lbl, sub], i) => {
    const x = M + i * (sw + 10);
    doc.setDrawColor(...C.line);
    doc.setFillColor(...C.white);
    doc.roundedRect(x, y, sw, 28, 2.5, 2.5, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(...C.ink);
    doc.text(t(lbl), x + 4, y + 6);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(...C.muted);
    doc.text(t(sub), x + 4, y + 24);
  });

  footer(doc, `King Fish · Ressources humaines · Relevé généré le ${stamp()}`);
  doc.save(`temps-de-travail-${slug(name)}-${new Date().toISOString().slice(0, 10)}.pdf`);
}

export async function exportTeamTimesheetPdf(data, meta) {
  const doc = createDoc();
  const logo = await loadLogo();
  const T = data.totals;
  const expected = meta.expectedDailyMinutes || 480;
  const people = data.employees || [];

  let y = header(doc, {
    eyebrow: 'Rapport équipe · Temps de travail',
    title: meta.siteLabel || 'Tous les sites',
    subtitle: `${periodLabel(meta)} · ${people.length} employé(s) · ${T.daysWorked} journée(s) complète(s)`,
    logo,
  });

  y = kpiCards(doc, y, [
    { label: 'Moyenne par jour', value: fmtDuration(T.avgDailyMinutes), hint: `pour ${fmtDuration(expected)} attendues`, color: toneColor(T.avgDailyMinutes - expected) },
    { label: 'Heures travaillées', value: fmtDuration(T.workedMinutes), hint: `sur ${fmtDuration(T.expectedMinutes)} attendues` },
    { label: 'Retards cumulés', value: fmtDuration(T.lateMinutes), hint: `${T.lateCount} arrivée(s) en retard`, color: C.bad, valueColor: T.lateMinutes ? C.bad : C.ink },
    { label: 'Départs anticipés', value: fmtDuration(T.earlyLeaveMinutes), hint: `${T.earlyLeaveCount} départ(s) avant l'heure`, color: C.bad, valueColor: T.earlyLeaveMinutes ? C.bad : C.ink },
  ]);

  y = sectionTitle(doc, y, 'Classement par temps perdu', 'retards + départs anticipés');
  y = table(
    doc,
    y,
    [
      { label: 'Employé', w: 38, get: (e) => personName(e), bold: true },
      { label: 'Site', w: 24, get: (e) => (meta.siteLabelOf ? meta.siteLabelOf(e.siteId) : e.siteId), color: () => C.muted },
      { label: 'Jours', w: 12, align: 'center', get: (e) => String(e.totals.daysWorked) },
      { label: 'Moy./jour', w: 20, align: 'right', get: (e) => fmtDuration(e.totals.avgDailyMinutes), color: (e) => toneColor(e.totals.avgDailyMinutes - expected) },
      { label: 'Retards', w: 26, align: 'right', get: (e) => (e.totals.lateMinutes ? `${fmtDuration(e.totals.lateMinutes)} (${e.totals.lateCount})` : '-'), color: (e) => (e.totals.lateMinutes ? C.bad : C.muted) },
      { label: 'Départs ant.', w: 26, align: 'right', get: (e) => (e.totals.earlyLeaveMinutes ? `${fmtDuration(e.totals.earlyLeaveMinutes)} (${e.totals.earlyLeaveCount})` : '-'), color: (e) => (e.totals.earlyLeaveMinutes ? C.bad : C.muted) },
      { label: 'Solde', w: CW - 146, align: 'right', get: (e) => fmtBalance(e.totals.balanceMinutes), color: (e) => toneColor(e.totals.balanceMinutes), bold: true },
    ],
    people
  );

  // Une section hebdo compacte par employé
  for (const e of people) {
    y = ensure(doc, y, 30);
    y = sectionTitle(doc, y, personName(e), `moyenne ${fmtDuration(e.totals.avgDailyMinutes)}/jour · temps perdu ${fmtDuration(e.totals.lostMinutes)}`);
    y = table(
      doc,
      y,
      [
        { label: 'Semaine', w: 48, get: (w) => `S${w.isoWeek} · ${weekRangeLabel(w)}`, bold: true },
        { label: 'Jours', w: 14, align: 'center', get: (w) => String(w.totals.daysWorked) },
        { label: 'Travaillé', w: 24, align: 'right', get: (w) => fmtDuration(w.totals.workedMinutes) },
        { label: 'Retards', w: 26, align: 'right', get: (w) => (w.totals.lateMinutes ? fmtDuration(w.totals.lateMinutes) : '-'), color: (w) => (w.totals.lateMinutes ? C.bad : C.muted) },
        { label: 'Départs ant.', w: 28, align: 'right', get: (w) => (w.totals.earlyLeaveMinutes ? fmtDuration(w.totals.earlyLeaveMinutes) : '-'), color: (w) => (w.totals.earlyLeaveMinutes ? C.bad : C.muted) },
        { label: 'Solde', w: CW - 140, align: 'right', get: (w) => fmtBalance(w.totals.balanceMinutes), color: (w) => toneColor(w.totals.balanceMinutes), bold: true },
      ],
      e.weeks,
      { rowH: 6.6, headFill: C.brownMid }
    );
  }

  methodBlock(doc, y + 2);
  footer(doc, `King Fish · Ressources humaines · Rapport généré le ${stamp()}`);
  doc.save(`temps-de-travail-equipe-${slug(meta.siteLabel)}-${new Date().toISOString().slice(0, 10)}.pdf`);
}
