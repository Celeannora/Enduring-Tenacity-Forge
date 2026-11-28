import { useEffect, useMemo, useRef, useState } from "react";
import type { GameRecord, GameReview, ReviewEvent, ReviewSide, ReviewTurn } from "../lib/engine";
import type { MatchupOutcome } from "../lib/engine";
import { IconClose } from "./ui/icons";
import { tidyReviewText } from "../lib/engine/reviewText";

/** Events worth showing by default; the rest is engine bookkeeping. */
const KEY_TYPES = new Set(["land", "stack_add", "combat", "damage", "life", "zone_change", "discard", "mulligan", "game_outcome"]);
const isKeyEvent = (e: ReviewEvent) =>
  KEY_TYPES.has(e.type) && !(e.type === "game_outcome" && !/\b(won|lost|draw|conceded)\b/i.test(e.text));

const TYPE_LABEL: Partial<Record<ReviewEvent["type"], { label: string; cls: string }>> = {
  land: { label: "Land", cls: "text-flame-light border-flame/40" },
  stack_add: { label: "Cast", cls: "text-gold border-gold/40" },
  stack_resolve: { label: "Resolves", cls: "text-ink-muted border-line-strong" },
  combat: { label: "Combat", cls: "text-ember-ink border-ember/50" },
  damage: { label: "Damage", cls: "text-danger-ink border-danger/50" },
  life: { label: "Life", cls: "text-danger-ink border-danger/50" },
  zone_change: { label: "Moves", cls: "text-ink-muted border-line-strong" },
  discard: { label: "Discard", cls: "text-ink-muted border-line-strong" },
  mulligan: { label: "Hand", cls: "text-ink-muted border-line-strong" },
  game_outcome: { label: "Result", cls: "text-gold border-gold/50" },
};

/** "Cast" covers Forge's whole stack: split out abilities and triggers so the list reads naturally. */
function labelFor(e: ReviewEvent) {
  if (e.type === "stack_add" && /\bactivated\b/.test(e.text)) return { label: "Ability", cls: "text-ink border-line-strong" };
  if (e.type === "stack_add" && /\btriggered\b/.test(e.text)) return { label: "Trigger", cls: "text-ink border-line-strong" };
  return TYPE_LABEL[e.type];
}

const outcomeText = (g: GameRecord) =>
  g.outcome === "win" ? "Won" : g.outcome === "loss" ? "Lost" : g.outcome === "draw" ? "Draw" : "Timed out";
const outcomeCls = (g: GameRecord) =>
  g.outcome === "win" ? "text-flame-light" : g.outcome === "loss" ? "text-ember-ink" : "text-ink-muted";

interface Round { n: number; you?: ReviewTurn; opponent?: ReviewTurn }

function toRounds(turns: ReviewTurn[]): Round[] {
  const rounds = new Map<number, Round>();
  for (const t of turns) {
    const n = Math.ceil(t.turn / 2);
    const r = rounds.get(n) ?? { n };
    r[t.active] = t;
    rounds.set(n, r);
  }
  return [...rounds.values()].sort((a, b) => a.n - b.n);
}

/** Life totals for both players at the start of each turn, plus the final board. */
function lifeSeries(review: GameReview) {
  const pts: { you: number; opp: number }[] = [];
  for (const t of review.turns) if (t.start?.you && t.start?.opponent) pts.push({ you: t.start.you.life, opp: t.start.opponent.life });
  if (review.end?.you && review.end?.opponent) pts.push({ you: review.end.you.life, opp: review.end.opponent.life });
  return pts;
}

function LifeChart({ review }: { review: GameReview }) {
  const pts = lifeSeries(review);
  if (pts.length < 2) return null;
  const W = 560, H = 120, P = 18;
  // Clamp the drawing range so one huge swing (say, -500 life) does not flatten the rest of the game.
  const FLOOR = -10, CEIL = 60;
  const max = Math.min(CEIL, Math.max(20, ...pts.flatMap(p => [p.you, p.opp])));
  const min = Math.max(FLOOR, Math.min(0, ...pts.flatMap(p => [p.you, p.opp])));
  const x = (i: number) => P + (i * (W - 2 * P)) / (pts.length - 1);
  const y = (v: number) => P + ((max - Math.min(max, Math.max(min, v))) * (H - 2 * P)) / Math.max(1, max - min);
  const line = (k: "you" | "opp") => pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`).join(" ");
  const last = pts[pts.length - 1];
  return (
    <figure className="rounded-xl border hairline bg-surface-2/50 p-3">
      <figcaption className="mb-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-muted">
        <span className="font-medium text-ink">Life totals</span>
        <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 rounded bg-gold" aria-hidden="true" />You (ended at {last.you})</span>
        <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 rounded bg-flame" aria-hidden="true" />Opponent (ended at {last.opp})</span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-28 w-full" role="img" aria-label={`Life totals over ${pts.length - 1} turns. You ended at ${last.you}, the opponent at ${last.opp}.`}>
        <line x1={P} x2={W - P} y1={y(0)} y2={y(0)} className="stroke-line" strokeDasharray="3 3" />
        <text x={2} y={y(0) + 3} className="fill-ink-subtle text-[9px]">0</text>
        <text x={2} y={y(20) + 3} className="fill-ink-subtle text-[9px]">20</text>
        <path d={line("opp")} fill="none" className="stroke-flame" strokeWidth={2} />
        <path d={line("you")} fill="none" className="stroke-gold" strokeWidth={2} />
      </svg>
    </figure>
  );
}

function Stats({ side, label }: { side?: ReviewSide; label: string }) {
  if (!side) return null;
  return (
    <dl className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-ink-muted" aria-label={`${label} at the start of the turn`}>
      <div className="flex gap-1"><dt>Life</dt><dd className="font-semibold tabular-nums text-ink">{side.life}</dd></div>
      <div className="flex gap-1"><dt>Hand</dt><dd className="tabular-nums text-ink">{side.hand}</dd></div>
      <div className="flex gap-1"><dt>Lands</dt><dd className="tabular-nums text-ink">{side.lands}</dd></div>
      <div className="flex gap-1"><dt>Creatures</dt><dd className="tabular-nums text-ink">{side.creatures}</dd></div>
    </dl>
  );
}

function TurnCell({ turn, who, showAll, first, round }: { turn?: ReviewTurn; who: "you" | "opponent"; showAll: boolean; first?: boolean; round: number }) {
  if (!turn) return <div className="hidden rounded-lg border border-dashed border-line p-3 md:block" aria-hidden="true" />;
  const events = showAll ? turn.events : turn.events.filter(isKeyEvent);
  const side = turn.start?.[who];
  return (
    <section className={`min-w-0 rounded-lg border p-3 ${first ? "order-first md:order-none" : ""} ${who === "you" ? "border-gold/25 bg-gold/[0.04]" : "border-flame/25 bg-flame/[0.04]"}`}
      aria-label={`Turn ${turn.turn}, ${who === "you" ? "your turn" : "opponent's turn"}`}>
      <header className="mb-1.5 flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="text-sm font-semibold text-ink">{who === "you" ? "Your turn" : "Opponent's turn"} {round} <span className="font-normal text-ink-subtle">(game turn {turn.turn})</span></h4>
        <Stats side={side} label={who === "you" ? "You" : "Opponent"} />
      </header>
      {events.length === 0
        ? <p className="text-xs text-ink-subtle">Nothing notable happened.</p>
        : (
          <ul className="space-y-1">
            {events.map((e, i) => {
              const t = labelFor(e);
              return (
                <li key={i} className="flex gap-2 text-[13px] leading-snug text-ink">
                  <span className={`mt-0.5 w-[58px] shrink-0 self-start rounded border px-1 text-center text-[10px] font-semibold uppercase tracking-wide ${t?.cls ?? "border-line text-ink-subtle"}`}>{t?.label ?? "Info"}</span>
                  <span className="min-w-0 break-words">{tidyReviewText(e.text)}</span>
                </li>
              );
            })}
          </ul>
        )}
    </section>
  );
}

function GameDetail({ game, showAll }: { game: GameRecord; showAll: boolean }) {
  const review = game.review!;
  const rounds = useMemo(() => toRounds(review.turns), [review]);
  const outcome = review.turns.flatMap(t => t.events).filter(e => e.type === "game_outcome" && /\b(won|lost|draw|conceded)\b/i.test(e.text));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <span className={`text-lg font-semibold ${outcomeCls(game)}`}>{outcomeText(game)}</span>
        <span className="text-ink-muted">{game.turns} turns, you were on the {game.onPlay ? "play" : "draw"}</span>
        {outcome[0] && <span className="text-ink-muted">{tidyReviewText(outcome[0].text)}.</span>}
      </div>
      {review.pregame.length > 0 && (
        <p className="text-xs text-ink-muted">Opening hands: {review.pregame.map(e => tidyReviewText(e.text).replace(/\.+$/, "")).join(". ")}.</p>
      )}
      <LifeChart review={review} />

      <div className="hidden grid-cols-[48px_1fr_1fr] gap-2 px-1 text-xs font-semibold uppercase tracking-wide text-ink-subtle md:grid">
        <span>Round</span><span>You</span><span>Opponent</span>
      </div>
      <ol className="space-y-2">
        {rounds.map(r => (
          <li key={r.n} className="grid gap-2 md:grid-cols-[48px_1fr_1fr]">
            <span className="order-first text-xs font-semibold text-ink-subtle md:order-none md:pt-3 md:text-center">
              <span className="md:hidden">Round </span>{r.n}
            </span>
            <TurnCell turn={r.you} who="you" showAll={showAll} round={r.n} />
            {/* On one column (mobile) whoever went first in the round is listed first. */}
            <TurnCell turn={r.opponent} who="opponent" showAll={showAll} round={r.n} first={!!r.opponent && (!r.you || r.opponent.turn < r.you.turn)} />
          </li>
        ))}
      </ol>
      {review.truncated && <p className="text-xs text-ink-subtle">This game was long, so the engine stopped recording details partway through.</p>}

      {review.end && (
        <section aria-label="Final board" className="grid gap-2 rounded-xl border hairline bg-surface-2/50 p-3 sm:grid-cols-2">
          <h4 className="text-sm font-semibold text-ink sm:col-span-2">Final board</h4>
          {(["you", "opponent"] as const).map(w => review.end?.[w] && (
            <div key={w}>
              <p className="text-xs font-medium text-ink-muted">{w === "you" ? "You" : "Opponent"}</p>
              <Stats side={review.end[w]} label={w === "you" ? "You" : "Opponent"} />
              <p className="text-[11px] text-ink-subtle">{review.end[w]!.graveyard} in graveyard, {review.end[w]!.library} left in library</p>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

/** Turn-by-turn review of the recorded games in one matchup. */
export function MatchReview({ outcome, onClose }: { outcome: MatchupOutcome; onClose: () => void }) {
  const records = outcome.run.gameRecords ?? [];
  const reviewed = records.filter(g => g.review && g.review.turns.length > 0);
  const [sel, setSel] = useState(reviewed[0]?.game ?? null);
  const [showAll, setShowAll] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => { closeRef.current?.focus(); }, []);
  useEffect(() => { bodyRef.current?.scrollTo({ top: 0 }); }, [sel]);
  const game = reviewed.find(g => g.game === sel);

  return (
    <div className="fixed inset-0 z-50 flex items-stretch justify-center bg-abyss/70 sm:p-6" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby="match-review-title"
        className="flex w-full max-w-6xl flex-col overflow-hidden border-line-strong bg-surface-1 shadow-2xl sm:rounded-2xl sm:border"
        onClick={e => e.stopPropagation()} onKeyDown={e => { if (e.key === "Escape") onClose(); }}>
        <header className="flex items-start justify-between gap-3 border-b hairline p-4">
          <div>
            <h2 id="match-review-title" className="text-base font-semibold text-ink">Game review: you vs {outcome.name}</h2>
            <p className="text-xs text-ink-muted">
              {outcome.run.wins} won, {outcome.run.losses} lost. Forge {outcome.run.engineVersion} played both decks; this is what each side did, turn by turn.
            </p>
          </div>
          <button ref={closeRef} type="button" className="btn-ghost h-8 w-8 shrink-0 px-0" onClick={onClose} aria-label="Close game review">
            <IconClose size={16} />
          </button>
        </header>

        {reviewed.length === 0 ? (
          <div className="p-8 text-center text-sm text-ink-muted">
            {records.length === 0
              ? "This engine did not send any game details."
              : "Update the engine (run \"Setup and Play\" again) to see turn-by-turn game reviews."}
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col md:flex-row">
            <nav aria-label="Games" className="shrink-0 border-b hairline md:w-52 md:border-b-0 md:border-r">
              <ul className="flex gap-1 overflow-x-auto p-2 md:flex-col md:overflow-y-auto">
                {reviewed.map(g => (
                  <li key={g.game} className="shrink-0">
                    <button type="button" onClick={() => setSel(g.game)} aria-current={g.game === sel ? "true" : undefined}
                      className={`flex w-full min-h-[44px] items-center justify-between gap-3 rounded-lg px-3 text-left text-sm ${g.game === sel ? "bg-surface-2 text-ink ring-1 ring-gold/40" : "text-ink-muted hover:bg-surface-2/60"}`}>
                      <span>Game {g.game}</span>
                      <span className="flex items-baseline gap-2">
                        <span className={`font-semibold ${outcomeCls(g)}`}>{outcomeText(g)}</span>
                        <span className="text-[11px] text-ink-subtle">T{g.turns}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              {records.length > reviewed.length && (
                <p className="hidden px-3 pb-3 text-[11px] text-ink-subtle md:block">Details are kept for the first {reviewed.length} of {records.length} games.</p>
              )}
            </nav>
            <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto p-4">
              <div className="mb-3 flex justify-end">
                <label className="flex items-center gap-2 text-xs text-ink-muted">
                  <input type="checkbox" checked={showAll} onChange={e => setShowAll(e.target.checked)} className="accent-gold" />
                  Show every engine step
                </label>
              </div>
              {game && <GameDetail game={game} showAll={showAll} />}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
