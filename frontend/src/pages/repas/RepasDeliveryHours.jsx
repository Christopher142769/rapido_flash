import React, { useEffect, useState } from 'react';
import { Ico } from './RepasRefonteIcons';
import { mealDeliveryFeeForCity } from '../../utils/mealShopSettings';
import { REFONTE_IMG, fmtXof } from './repasRefonteConstants';

/** Plage de livraison : 09h → 00h (minuit), heure du Bénin. */
const OPEN_HOUR = 9;

function beninHour() {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Porto-Novo',
    hour: 'numeric',
    minute: 'numeric',
    hour12: false,
  }).formatToParts(new Date());
  const h = Number(parts.find((p) => p.type === 'hour')?.value) % 24;
  const m = Number(parts.find((p) => p.type === 'minute')?.value) || 0;
  return h + m / 60;
}

/** Bandeau compact (au-dessus de la navbar) : horaires + accès rapide à la commande. */
export function RepasDeliveryStrip({ settings, onOrder }) {
  const [now, setNow] = useState(() => beninHour());
  useEffect(() => {
    const id = setInterval(() => setNow(beninHour()), 60000);
    return () => clearInterval(id);
  }, []);
  const isOpen = now >= OPEN_HOUR;
  return (
    <div className="rf-dstrip" role="region" aria-label="Horaires de livraison">
      <div className="rf-dstrip-inner">
        <span className={`rf-dstrip-status${isOpen ? ' is-open' : ''}`}>
          <i aria-hidden="true" />
          {isOpen ? 'Ouvert' : 'Fermé'}
        </span>
        <span className="rf-dstrip-hours">
          <Ico id="i-truck" />
          <span className="rf-dstrip-long">Livraison de </span>
          <strong>09h à 00h</strong>
        </span>
        <span className="rf-dstrip-fees">
          Cotonou <b>{fmtXof(mealDeliveryFeeForCity(settings, 'Cotonou'))} F</b>
          <em aria-hidden="true">·</em>
          Calavi <b>{fmtXof(mealDeliveryFeeForCity(settings, 'Calavi'))} F</b>
        </span>
        <button type="button" className="rf-dstrip-cta" onClick={onOrder}>
          Commander <Ico id="i-arrow" />
        </button>
      </div>
    </div>
  );
}

export default function RepasDeliveryHours({ settings, onOrder }) {
  const [now, setNow] = useState(() => beninHour());
  useEffect(() => {
    const id = setInterval(() => setNow(beninHour()), 60000);
    return () => clearInterval(id);
  }, []);

  const isOpen = now >= OPEN_HOUR;

  return (
    <section className="dh" id="horaires" aria-labelledby="dh-title">
      <div className="wrap">
        <div className="dh-time">
          <img src={`${REFONTE_IMG}brush-band.png`} alt="" loading="lazy" />
          <p>Livré chaud</p>
          <h2 id="dh-title">
            9 h <span>à</span> minuit
          </h2>
        </div>
        <div className="dh-info">
          <p className={`dh-now${isOpen ? ' is-open' : ''}`} role="status">
            {isOpen ? 'On livre en ce moment.' : 'Fermé pour le moment. On reprend à 9 h.'}
          </p>
          <ul>
            <li>
              <span>Cotonou</span>
              <b className="notranslate">{fmtXof(mealDeliveryFeeForCity(settings, 'Cotonou'))} F</b>
            </li>
            <li>
              <span>Abomey-Calavi</span>
              <b className="notranslate">{fmtXof(mealDeliveryFeeForCity(settings, 'Calavi'))} F</b>
            </li>
          </ul>
          <button type="button" className="btn-yellow" onClick={onOrder}>
            Commander <Ico id="i-arrow" />
          </button>
        </div>
      </div>
    </section>
  );
}
