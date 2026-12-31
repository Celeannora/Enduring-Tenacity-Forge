import { useEffect, useRef, useMemo, useState } from "react";
import type { CardRecord, ScryfallCardFace } from "../lib/types";
import { useDeckStore } from "../store/deckStore";
import { assignRoles } from "../lib/roles";
import { getFormatRules, parseLegalities } from "../lib/formats";
import { computeCompositeScore } from "../lib/scoreEngine";
import { ManaText } from "./ui/ManaText";
import { trapFocus } from "./ui/trapFocus";
import { copyStatus } from "./deckViewState";

interface Props {
  card: CardRecord;
  onClose: () => void;
}

/** Faces of a two-sided card; empty when the card has one face or bad data. */
function parseFaces(card: CardRecord): ScryfallCardFace[] {
  if (!card.cardFacesJson) return [];
  try {
    const faces = JSON.parse(card.cardFacesJson) as unknown;
    return Array.isArray(faces) && faces.length > 1 ? (faces as ScryfallCardFace[]) : [];
  } catch {
    return [];
  }
}

export function CardDetailDrawer({ card, onClose }: Props) {
  const { entries, format, addCard, removeCard } = useDeckStore();
  const faces = useMemo(() => parseFaces(card), [card]);
  const [faceIndex, setFaceIndex] = useState(0);
  useEffect(() => setFaceIndex(0), [card]);
  const face = faces[faceIndex];
  const image = face?.image_uris?.normal ?? card.imageNormal;
  const manaCost = face ? face.mana_cost : card.manaCost;
  const oracleText = face ? face.oracle_text : card.oracleText;
  const typeLine = face?.type_line ?? card.typeLine;
  const power = face ? face.power : card.power;
  const toughness = face ? face.toughness : card.toughness;
  const loyalty = face ? face.loyalty : card.loyalty;

  const roles   = useMemo(() => assignRoles(card), [card]);
  // Synergy with the current deck, from V2 composite scoring
  const cs = useMemo(() => computeCompositeScore(card, entries, { archetype: "Unknown" }), [card, entries]);
  const synergy = Math.min(30, Math.round(cs.directionalScore * 0.75)); // map 0-40 to 0-30

  // Focus management: move focus into drawer on open, restore on close
  const closeBtnRef   = useRef<HTMLButtonElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    previousFocus.current = document.activeElement as HTMLElement;
    closeBtnRef.current?.focus();
    return () => {
      previousFocus.current?.focus();
    };
  }, []);

  const mainCopies = entries
    .filter((e) => e.card.oracleId === card.oracleId && e.board === "main")
    .reduce((s, e) => s + e.quantity, 0);
  const sideCopies = entries
    .filter((e) => e.card.oracleId === card.oracleId && e.board === "side")
    .reduce((s, e) => s + e.quantity, 0);

  const { max, atLimit } = copyStatus(entries, card, format);

  const rules = getFormatRules(format);
  const legality = parseLegalities(card)[rules.scryfallLegalityKey];
  const rotationLabel =
    legality === "legal"      ? `Legal in ${rules.label}` :
    legality === "restricted" ? `Restricted in ${rules.label}` :
    legality === "banned"     ? `Banned in ${rules.label}` :
    format === "standard" && card.legalityFuture === "legal" ? "Coming soon to Standard" : `Not legal in ${rules.label}`;

  const rotationColor =
    legality === "legal"  ? "text-flame-light" :
    legality === "banned" ? "text-danger-ink" : "text-ember-ink";

  return (
    <div
      onKeyDown={trapFocus}
      className="fixed inset-0 z-50 flex items-end justify-end"
      role="dialog"
      aria-modal="true"
      aria-labelledby="card-drawer-title"
    >
      {/* Backdrop */}
      <div className="absolute inset-0 bg-abyss/60" onClick={onClose} aria-hidden="true" />

      <aside className="relative z-10 flex h-full w-full max-w-[420px] flex-col overflow-y-auto border-l border-line-strong bg-abyss shadow-2xl">
        <div className="flex shrink-0 items-center justify-between border-b border-line px-4 py-3">
          <h2 id="card-drawer-title" className="truncate font-semibold text-ink">{card.name}</h2>
          <button
            ref={closeBtnRef}
            onClick={onClose}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-ink-muted hover:bg-surface-2 hover:text-ink"
            aria-label="Close card detail"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="flex flex-col gap-5 p-4">
          {image ? (
            <img src={image} alt={face?.name ?? card.name} width={280} height={390}
              loading="lazy" className="rounded-xl self-center shadow-lg" />
          ) : (
            <div
              className="h-[390px] w-[280px] self-center rounded-xl bg-surface-2 flex items-center justify-center text-ink-subtle text-sm"
              role="img"
              aria-label={`No image available for ${card.name}`}
            >
              No image
            </div>
          )}

          {faces.length > 1 && (
            <button type="button" className="btn-secondary self-center" onClick={() => setFaceIndex((i) => (i + 1) % faces.length)}>
              Show {faces[(faceIndex + 1) % faces.length].name ?? "other side"}
            </button>
          )}

          <div className="flex flex-col gap-1.5">
            {face?.name && <h3 className="font-semibold text-ink" aria-live="polite">{face.name}</h3>}
            {manaCost && (
              <div className="flex items-center gap-1 flex-wrap">
                <ManaText text={manaCost} size={20} />
                <span className="ml-1 text-xs text-ink-subtle">MV {card.cmc}</span>
              </div>
            )}
            <div className="text-sm text-ink">{typeLine}</div>
            <div className={`text-xs font-medium ${rotationColor}`}>{rotationLabel}</div>
          </div>

          {oracleText && (
            <div className="rounded-lg bg-surface-1 px-3 py-2 text-sm leading-relaxed text-ink whitespace-pre-line">
              <ManaText text={oracleText} />
            </div>
          )}

          {(power || toughness || loyalty) && (
            <div className="flex gap-3 text-sm">
              {(power || toughness) && (
                <span className="rounded bg-surface-2 px-2 py-1 font-mono text-ink"
                  aria-label={`Power ${power}, Toughness ${toughness}`}>
                  {power}/{toughness}
                </span>
              )}
              {loyalty && (
                <span className="rounded bg-surface-2 px-2 py-1 font-mono text-ink">Loyalty: {loyalty}</span>
              )}
            </div>
          )}

          {roles.length > 0 && (
            <div className="flex flex-wrap gap-1" aria-label="Card roles">
              {roles.map((r) => (
                <span key={r} className="rounded-full bg-surface-2 px-2 py-0.5 text-xs text-ink">{r}</span>
              ))}
            </div>
          )}

          {entries.length > 0 && (
            <div className="rounded-lg bg-surface-1 px-3 py-2">
              <p className="text-sm text-ink">Synergy with your deck: <strong>{synergy}/30</strong></p>
              <p className="mt-0.5 text-sm text-ink-muted">How well this card's effects work with the cards you already have.</p>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3 text-xs text-ink-subtle">
            {card.priceUsd     != null && <span aria-label={`Price ${card.priceUsd.toFixed(2)} USD`}>${card.priceUsd.toFixed(2)} USD</span>}
            {card.priceUsdFoil != null && <span aria-label={`Foil price ${card.priceUsdFoil.toFixed(2)} USD`}>${card.priceUsdFoil.toFixed(2)} foil</span>}
            <span>{card.setName}</span>
            {card.rarity       && <span className="capitalize">{card.rarity}</span>}
            {card.edhrecRank   != null && <span>EDHREC #{card.edhrecRank}</span>}
          </div>

          <div className="flex flex-col gap-2">
            <DeckQtyRow label="Mainboard" copies={mainCopies} atLimit={atLimit}
              onAdd={() => addCard(card, "main")} onRemove={() => removeCard(card.oracleId, "main")} />
            <DeckQtyRow label="Sideboard" copies={sideCopies} atLimit={atLimit}
              onAdd={() => addCard(card, "side")} onRemove={() => removeCard(card.oracleId, "side")} />
            {atLimit && <p className="text-sm text-ink-muted">You have the maximum of {max} across both boards.</p>}
          </div>
        </div>
      </aside>
    </div>
  );
}

function DeckQtyRow({
  label, copies, atLimit, onAdd, onRemove
}: { label: string; copies: number; atLimit: boolean; onAdd: () => void; onRemove: () => void }) {
  return (
    <div className="flex items-center justify-between rounded-lg bg-surface-1 px-3 py-2">
      <span className="text-sm text-ink-muted" id={`qty-label-${label.toLowerCase()}`}>{label}</span>
      <div className="flex items-center gap-3" role="group" aria-labelledby={`qty-label-${label.toLowerCase()}`}>
        <button onClick={onRemove} disabled={copies === 0}
          className="h-9 w-9 rounded bg-surface-2 text-ink hover:bg-surface-3 disabled:opacity-30 text-sm font-bold"
          aria-label={`Remove one copy from ${label}`}>−</button>
        <span className="w-4 text-center font-mono text-sm text-ink" aria-label={`${copies} copies`}>{copies}</span>
        <button onClick={onAdd} disabled={atLimit}
          className="h-9 w-9 rounded bg-gold text-on-accent hover:bg-gold disabled:opacity-30 text-sm font-bold"
          aria-label={`Add one copy to ${label}`}>+</button>
      </div>
    </div>
  );
}
