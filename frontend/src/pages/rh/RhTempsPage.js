import React, { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  FaChevronDown,
  FaFilePdf,
  FaHourglassHalf,
  FaRunning,
  FaSearch,
  FaUserClock,
  FaUsers,
} from 'react-icons/fa';
import {
  WEEKDAY_LONG,
  WEEKDAY_SHORT,
  fmtBalance,
  fmtDayLong,
  fmtDayShort,
  fmtDuration,
  fmtTime,
  personName,
  weekRangeLabel,
} from '../../utils/timesheetFormat';
import { exportEmployeeTimesheetPdf, exportTeamTimesheetPdf } from '../../utils/exportTimesheetPdf';
import './rh-temps.css';

const API_URL = process.env.REACT_APP_API_URL || 'http://localhost:5000/api';

function authHeaders() {
  const token = localStorage.getItem('token');
  return token ? { headers: { Authorization: `Bearer ${token}` } } : {};
}

function todayKey() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Porto-Novo' }).format(new Date());
}

function shiftKey(key, days) {
  const [y, m, d] = key.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

const PERIODS = [
  { id: 'all', label: 'Depuis le début' },
  { id: '4w', label: '4 dernières semaines' },
  { id: 'month', label: 'Ce mois-ci' },
  { id: 'custom', label: 'Personnalisée' },
];

function periodRange(period, custom) {
  const today = todayKey();
  if (period === '4w') return { dateFrom: shiftKey(today, -27), dateTo: today };
  if (period === 'month') return { dateFrom: `${today.slice(0, 8)}01`, dateTo: today };
  if (period === 'custom') return { dateFrom: custom.from || '', dateTo: custom.to || '' };
  return { dateFrom: '', dateTo: '' };
}

function tone(balance) {
  if (balance <= -30) return 'bad';
  if (balance < 0) return 'warn';
  return 'good';
}

function Kpi({ icon, label, value, hint, tone: t }) {
  return (
    <div className={`rht-kpi${t ? ` rht-kpi--${t}` : ''}`}>
      <span className="rht-kpi-ico" aria-hidden>
        {icon}
      </span>
      <span className="rht-kpi-label">{label}</span>
      <strong className="rht-kpi-value">{value}</strong>
      {hint ? <span className="rht-kpi-hint">{hint}</span> : null}
    </div>
  );
}

/** Bande de 7 jours : barre = temps travaillé / 8 h, encoche rouge = retard. */
function WeekStrip({ week, expected }) {
  const byWeekday = new Map(week.days.map((d) => [d.weekday, d]));
  return (
    <div className="rht-strip" role="list">
      {[1, 2, 3, 4, 5, 6, 7].map((wd) => {
        const d = byWeekday.get(wd);
        const pct = d?.complete ? Math.min(100, (d.workedMinutes / expected) * 100) : 0;
        const latePct = d ? Math.min(40, (d.lateMinutes / expected) * 100) : 0;
        const state = !d ? 'off' : !d.complete ? 'open' : tone(d.balanceMinutes);
        const title = !d
          ? `${WEEKDAY_LONG[wd]} : pas de pointage`
          : !d.complete
            ? `${WEEKDAY_LONG[wd]} : sortie non pointée`
            : `${WEEKDAY_LONG[wd]} : ${fmtDuration(d.workedMinutes)} travaillées · retard ${fmtDuration(d.lateMinutes)} · départ anticipé ${fmtDuration(d.earlyLeaveMinutes)}`;
        return (
          <div key={wd} className={`rht-strip-day is-${state}`} title={title} role="listitem">
            <div className="rht-strip-bar">
              {latePct > 0 ? <span className="rht-strip-late" style={{ height: `${latePct}%` }} /> : null}
              <span className="rht-strip-fill" style={{ height: `${pct}%` }} />
            </div>
            <span className="rht-strip-lbl">{WEEKDAY_SHORT[wd].slice(0, 1)}</span>
          </div>
        );
      })}
    </div>
  );
}

function WeekCard({ week, expected, defaultOpen }) {
  const [open, setOpen] = useState(defaultOpen);
  const t = week.totals;
  return (
    <article className={`rht-week${open ? ' is-open' : ''}`}>
      <button type="button" className="rht-week-head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <div className="rht-week-id">
          <span className="rht-week-num">S{week.isoWeek}</span>
          <span className="rht-week-range">{weekRangeLabel(week)}</span>
        </div>
        <WeekStrip week={week} expected={expected} />
        <dl className="rht-week-stats">
          <div>
            <dt>Travaillé</dt>
            <dd>{fmtDuration(t.workedMinutes)}</dd>
          </div>
          <div>
            <dt>Retards</dt>
            <dd className={t.lateMinutes ? 'is-bad' : ''}>{fmtDuration(t.lateMinutes)}</dd>
          </div>
          <div>
            <dt>Départs anticipés</dt>
            <dd className={t.earlyLeaveMinutes ? 'is-bad' : ''}>{fmtDuration(t.earlyLeaveMinutes)}</dd>
          </div>
          <div>
            <dt>Solde</dt>
            <dd className={`rht-balance is-${tone(t.balanceMinutes)}`}>{fmtBalance(t.balanceMinutes)}</dd>
          </div>
        </dl>
        <FaChevronDown className="rht-week-chev" aria-hidden />
      </button>
      {open ? (
        <div className="rht-week-body">
          <table className="rht-days">
            <thead>
              <tr>
                <th>Jour</th>
                <th>Plage</th>
                <th>Arrivée</th>
                <th>Retard</th>
                <th>Sortie</th>
                <th>Départ anticipé</th>
                <th>Travaillé</th>
                <th>Solde</th>
              </tr>
            </thead>
            <tbody>
              {week.days.map((d) => (
                <tr key={d.dateKey} className={!d.complete ? 'is-open' : ''}>
                  <td className="rht-days-date">{fmtDayLong(d.dateKey)}</td>
                  <td>
                    {d.referenceStart ? (
                      <span className="rht-shift">
                        {d.referenceShiftLabel} {d.referenceStart}–{d.referenceEnd}
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>{fmtTime(d.arrivalAt)}</td>
                  <td>
                    {d.lateMinutes ? <span className="rht-pill rht-pill--bad">+{fmtDuration(d.lateMinutes)}</span> : <span className="rht-pill rht-pill--ok">à l’heure</span>}
                  </td>
                  <td>{d.complete ? fmtTime(d.exitAt) : <span className="rht-pill rht-pill--warn">non pointée</span>}</td>
                  <td>
                    {d.earlyLeaveMinutes ? (
                      <span className="rht-pill rht-pill--bad">-{fmtDuration(d.earlyLeaveMinutes)}</span>
                    ) : d.complete ? (
                      '—'
                    ) : (
                      ''
                    )}
                  </td>
                  <td className="rht-num">{d.complete ? fmtDuration(d.workedMinutes) : '—'}</td>
                  <td className={`rht-num rht-balance is-${tone(d.balanceMinutes)}`}>
                    {d.complete ? fmtBalance(d.balanceMinutes) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {t.incompleteSessions ? (
            <p className="rht-note">
              {t.incompleteSessions} pointage(s) sans sortie : non comptés dans les heures travaillées.
            </p>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

function ChartTip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload;
  return (
    <div className="rht-tip">
      <strong>{label}</strong>
      <span>Retards : {fmtDuration(row.late)}</span>
      <span>Départs anticipés : {fmtDuration(row.early)}</span>
      <span>Travaillé : {fmtDuration(row.worked)} / {fmtDuration(row.expected)}</span>
    </div>
  );
}

export default function RhTempsPage() {
  const [sites, setSites] = useState([]);
  const [siteId, setSiteId] = useState('');
  const [period, setPeriod] = useState('all');
  const [custom, setCustom] = useState({ from: '', to: todayKey() });
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState(null);
  const [exporting, setExporting] = useState('');

  useEffect(() => {
    axios
      .get(`${API_URL}/staff-presence/sites`, authHeaders())
      .then((res) => setSites(res.data?.sites || []))
      .catch(() => setSites([]));
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = { ...periodRange(period, custom) };
      if (siteId) params.site = siteId;
      const res = await axios.get(`${API_URL}/staff-presence/timesheet`, { ...authHeaders(), params });
      setData(res.data);
    } catch (e) {
      setError(e?.response?.data?.message || 'Impossible de charger les temps de travail.');
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [period, custom, siteId]);

  useEffect(() => {
    load();
  }, [load]);

  const employees = useMemo(() => data?.employees || [], [data]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return employees;
    return employees.filter((e) => personName(e).toLowerCase().includes(q));
  }, [employees, query]);

  const selected = useMemo(
    () => employees.find((e) => (e.employeeId || personName(e)) === selectedId) || filtered[0] || null,
    [employees, filtered, selectedId]
  );

  const expected = data?.expectedDailyMinutes || 480;
  const maxLost = Math.max(1, ...employees.map((e) => e.totals.lostMinutes));
  const siteLabelOf = (id) => sites.find((s) => s.id === id)?.label || id;

  const chartData = useMemo(
    () =>
      (selected?.weeks || [])
        .slice()
        .reverse()
        .map((w) => ({
          name: `S${w.isoWeek}`,
          late: w.totals.lateMinutes,
          early: w.totals.earlyLeaveMinutes,
          worked: w.totals.workedMinutes,
          expected: w.totals.expectedMinutes,
        })),
    [selected]
  );

  const periodText = data
    ? data.dateFrom || data.dateTo
      ? `du ${fmtDayShort(data.dateFrom || data.firstDate)} au ${fmtDayShort(data.dateTo || data.lastDate)}`
      : data.firstDate
        ? `depuis le premier scan (${fmtDayShort(data.firstDate)})`
        : 'aucun scan pour l’instant'
    : '';

  const runExport = async (kind) => {
    if (!data) return;
    setExporting(kind);
    try {
      const meta = {
        siteLabel: data.siteLabel,
        dateFrom: data.dateFrom || data.firstDate,
        dateTo: data.dateTo || data.lastDate,
        expectedDailyMinutes: expected,
        siteLabelOf,
      };
      if (kind === 'employee' && selected) await exportEmployeeTimesheetPdf(selected, meta);
      if (kind === 'team') await exportTeamTimesheetPdf(data, meta);
    } finally {
      setExporting('');
    }
  };

  const tt = data?.totals;

  return (
    <div className="rh-presence-wrap rht">
      <header className="rh-page-head rht-head">
        <div>
          <p className="rht-eyebrow">Pointage · QR + selfie</p>
          <h1>Temps de travail</h1>
          <p>
            Heures réellement travaillées par semaine, retards à l’arrivée et départs anticipés,
            comparés aux 8 h de la plage prévue au planning.
          </p>
        </div>
        <div className="rht-head-actions">
          <button type="button" className="rht-btn rht-btn--ghost" onClick={() => runExport('team')} disabled={!employees.length || !!exporting}>
            <FaUsers aria-hidden /> {exporting === 'team' ? 'Export…' : 'Rapport équipe'}
          </button>
          <button type="button" className="rht-btn rht-btn--primary" onClick={() => runExport('employee')} disabled={!selected || !!exporting}>
            <FaFilePdf aria-hidden /> {exporting === 'employee' ? 'Export…' : 'Fiche PDF'}
          </button>
        </div>
      </header>

      <section className="rht-toolbar" aria-label="Filtres">
        <div className="rht-seg" role="tablist" aria-label="Période">
          {PERIODS.map((p) => (
            <button
              key={p.id}
              type="button"
              role="tab"
              aria-selected={period === p.id}
              className={`rht-seg-btn${period === p.id ? ' is-active' : ''}`}
              onClick={() => setPeriod(p.id)}
            >
              {p.label}
            </button>
          ))}
        </div>
        {period === 'custom' ? (
          <div className="rht-dates">
            <label>
              Du
              <input type="date" value={custom.from} max={custom.to || undefined} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} />
            </label>
            <label>
              au
              <input type="date" value={custom.to} min={custom.from || undefined} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} />
            </label>
          </div>
        ) : null}
        <label className="rht-select">
          <span className="sr-only">Site</span>
          <select value={siteId} onChange={(e) => setSiteId(e.target.value)}>
            <option value="">Tous les sites</option>
            {sites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
      </section>

      {error ? <div className="rht-error">{error}</div> : null}

      {loading && !data ? (
        <div className="rht-skeleton" aria-busy="true">
          <span />
          <span />
          <span />
          <span />
        </div>
      ) : null}

      {data ? (
        <>
          <p className="rht-period">
            {data.siteLabel} · {periodText}
          </p>
          <section className="rht-kpis" aria-label="Synthèse équipe">
            <Kpi icon={<FaUsers />} label="Employés pointés" value={employees.length} hint={`${tt.daysWorked} journées complètes`} />
            <Kpi icon={<FaHourglassHalf />} label="Moyenne par jour" value={fmtDuration(tt.avgDailyMinutes)} hint={`pour ${fmtDuration(expected)} attendues`} tone={tone(tt.avgDailyMinutes - expected)} />
            <Kpi icon={<FaUserClock />} label="Retards cumulés" value={fmtDuration(tt.lateMinutes)} hint={`${tt.lateCount} arrivée(s) en retard`} tone={tt.lateMinutes ? 'bad' : 'good'} />
            <Kpi icon={<FaRunning />} label="Départs anticipés" value={fmtDuration(tt.earlyLeaveMinutes)} hint={`${tt.earlyLeaveCount} départ(s) avant l’heure`} tone={tt.earlyLeaveMinutes ? 'bad' : 'good'} />
          </section>

          {!employees.length ? (
            <div className="rht-empty">
              <FaUserClock aria-hidden />
              <strong>Aucun pointage sur cette période</strong>
              <span>Les temps apparaîtront dès les premiers scans d’arrivée et de sortie.</span>
            </div>
          ) : (
            <div className={`rht-layout${loading ? ' is-loading' : ''}`}>
              <aside className="rht-people" aria-label="Employés">
                <div className="rht-search">
                  <FaSearch aria-hidden />
                  <input type="search" placeholder="Rechercher un employé" value={query} onChange={(e) => setQuery(e.target.value)} />
                </div>
                <p className="rht-people-cap">Classés par temps perdu (retards + départs anticipés)</p>
                <ul>
                  {filtered.map((e) => {
                    const id = e.employeeId || personName(e);
                    const isSel = selected && (selected.employeeId || personName(selected)) === id;
                    const lostPct = (e.totals.lostMinutes / maxLost) * 100;
                    const latePct = e.totals.lostMinutes ? (e.totals.lateMinutes / e.totals.lostMinutes) * lostPct : 0;
                    return (
                      <li key={id}>
                        <button type="button" className={`rht-person${isSel ? ' is-active' : ''}`} onClick={() => setSelectedId(id)}>
                          <span className="rht-avatar" aria-hidden>
                            {personName(e).slice(0, 1).toUpperCase()}
                          </span>
                          <span className="rht-person-main">
                            <strong>{personName(e)}</strong>
                            <span>
                              {siteLabelOf(e.siteId)} · {fmtDuration(e.totals.avgDailyMinutes)}/jour
                            </span>
                            <span className="rht-lostbar" aria-hidden>
                              <span className="rht-lostbar-late" style={{ width: `${latePct}%` }} />
                              <span className="rht-lostbar-early" style={{ width: `${lostPct - latePct}%` }} />
                            </span>
                          </span>
                          <span className={`rht-person-lost${e.totals.lostMinutes ? ' is-bad' : ''}`}>
                            {e.totals.lostMinutes ? `-${fmtDuration(e.totals.lostMinutes)}` : 'OK'}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                  {!filtered.length ? <li className="rht-people-none">Aucun résultat</li> : null}
                </ul>
                <p className="rht-legend">
                  <i className="is-late" /> Retards <i className="is-early" /> Départs anticipés
                </p>
              </aside>

              {selected ? (
                <section className="rht-detail" aria-label={`Détail ${personName(selected)}`}>
                  <div className="rht-hero">
                    <div className="rht-hero-id">
                      <span className="rht-avatar rht-avatar--lg" aria-hidden>
                        {personName(selected).slice(0, 1).toUpperCase()}
                      </span>
                      <div>
                        <h2>{personName(selected)}</h2>
                        <p>
                          {siteLabelOf(selected.siteId)} · {selected.totals.daysWorked} jour(s) travaillé(s) · {selected.weeks.length} semaine(s)
                        </p>
                      </div>
                    </div>
                    <div className="rht-gauge" style={{ '--pct': Math.min(100, (selected.totals.avgDailyMinutes / expected) * 100) }}>
                      <div className="rht-gauge-ring">
                        <strong>{fmtDuration(selected.totals.avgDailyMinutes)}</strong>
                        <span>par jour</span>
                      </div>
                      <span className="rht-gauge-cap">sur {fmtDuration(expected)} attendues</span>
                    </div>
                  </div>

                  <div className="rht-mini">
                    <div className="rht-mini-item">
                      <span>Retards cumulés</span>
                      <strong className={selected.totals.lateMinutes ? 'is-bad' : ''}>{fmtDuration(selected.totals.lateMinutes)}</strong>
                      <em>{selected.totals.lateCount} fois · moy. {fmtDuration(selected.totals.avgLateMinutes)}/jour de présence</em>
                    </div>
                    <div className="rht-mini-item">
                      <span>Départs anticipés</span>
                      <strong className={selected.totals.earlyLeaveMinutes ? 'is-bad' : ''}>{fmtDuration(selected.totals.earlyLeaveMinutes)}</strong>
                      <em>{selected.totals.earlyLeaveCount} fois</em>
                    </div>
                    <div className="rht-mini-item">
                      <span>Heures travaillées</span>
                      <strong>{fmtDuration(selected.totals.workedMinutes)}</strong>
                      <em>sur {fmtDuration(selected.totals.expectedMinutes)} attendues</em>
                    </div>
                    <div className="rht-mini-item">
                      <span>Solde</span>
                      <strong className={`rht-balance is-${tone(selected.totals.balanceMinutes)}`}>{fmtBalance(selected.totals.balanceMinutes)}</strong>
                      <em>heures sup. comprises</em>
                    </div>
                  </div>

                  {chartData.length > 1 ? (
                    <div className="rht-chart">
                      <h3>Temps perdu par semaine</h3>
                      <ResponsiveContainer width="100%" height={190}>
                        <BarChart data={chartData} margin={{ top: 8, right: 4, left: -18, bottom: 0 }}>
                          <CartesianGrid vertical={false} stroke="rgba(28,20,16,0.07)" />
                          <XAxis dataKey="name" tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: 'rgba(28,20,16,0.55)' }} />
                          <YAxis tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: 'rgba(28,20,16,0.55)' }} unit="m" allowDecimals={false} />
                          <Tooltip content={<ChartTip />} cursor={{ fill: 'rgba(199,109,46,0.07)' }} />
                          <Bar dataKey="late" stackId="lost" fill="#b4432a" radius={[0, 0, 0, 0]} maxBarSize={34} />
                          <Bar dataKey="early" stackId="lost" fill="#e0a16a" radius={[6, 6, 0, 0]} maxBarSize={34} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  ) : null}

                  <div className="rht-weeks">
                    <h3>Semaine par semaine</h3>
                    {selected.weeks.map((w, i) => (
                      <WeekCard key={`${selected.employeeId}-${w.weekStart}`} week={w} expected={expected} defaultOpen={i === 0} />
                    ))}
                  </div>

                  <p className="rht-method">
                    Plage de référence : celle du planning pour ce jour (matin 08:00–16:00, soir 16:00–00:00), sinon la plage la plus
                    proche de l’heure d’arrivée. Retard = arrivée après le début de plage ; départ anticipé = sortie avant la fin.
                    Les heures viennent de l’horloge du serveur au moment du scan.
                  </p>
                </section>
              ) : null}
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}
