import React, { useEffect, useRef } from 'react';
import { Ico } from './RepasRefonteIcons';
import { REFONTE_IMG, fmtXof } from './repasRefonteConstants';

/** Plats en promo, en fenêtre par-dessus la page. Fermeture : croix, Échap ou clic à côté. */
export default function RepasPromoPopup({ open, items, discount, note, onClose, onOrder, onSeeMenu }) {
  const ref = useRef(null);

  useEffect(() => {
    const dlg = ref.current;
    if (!open || !dlg) return undefined;
    if (!dlg.open) dlg.showModal();
    dlg.focus();
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
      if (dlg.open) dlg.close();
    };
  }, [open]);

  if (!open || !items.length) return null;
  const n = items.length;

  return (
    <dialog
      ref={ref}
      className="promo-pop"
      tabIndex={-1}
      aria-labelledby="promo-pop-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      <div className="promo-pop-box">
        <button type="button" className="promo-pop-x" aria-label="Fermer" onClick={onClose}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M5 5l14 14M19 5L5 19" />
          </svg>
        </button>
        <div className="promo-pop-side">
          <img className="promo-pop-brush" src={`${REFONTE_IMG}brush-ring.png`} alt="" />
          <img className="promo-pop-dish" src={items[0].cutImg} alt="" />
          <div className="promo-pop-title">
            <p>En ce moment</p>
            <h2 id="promo-pop-title">
              {n} plat{n > 1 ? 's' : ''} <span>en promo</span>
            </h2>
          </div>
          {discount ? <strong className="promo-pop-off">−{discount} %</strong> : null}
        </div>
        <div className="promo-pop-main">
          {note ? <p className="promo-pop-note">{note}</p> : null}
          <ul>
            {items.map((p) => (
              <li key={p.id}>
                <img src={p.cardImg} alt="" />
                <div>
                  <b>{p.name}</b>
                  <span>
                    {fmtXof(p.unit)} F {p.compareAt ? <s>{fmtXof(p.compareAt)} F</s> : null}
                  </span>
                </div>
                <button type="button" aria-label={`Commander ${p.name}`} onClick={(e) => onOrder(p, e)}>
                  Commander
                </button>
              </li>
            ))}
          </ul>
          <button type="button" className="promo-pop-all" onClick={onSeeMenu}>
            Voir tous les produits <Ico id="i-arrow" />
          </button>
        </div>
      </div>
    </dialog>
  );
}
