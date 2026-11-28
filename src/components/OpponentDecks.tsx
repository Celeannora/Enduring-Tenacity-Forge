import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { GauntletArchetype } from "../lib/engine";
import type { CardRecord } from "../lib/types";
import { GROUP_ORDER, groupOf, lookupCards, type CardGroup } from "../lib/cardLookup";
import { decklistText, isCustomOpponent, opponentFromSavedDeck, opponentFromText, useCustomOpponents } from "../lib/customOpponents";
import { useDeckStore } from "../store/deckStore";
import { appLog } from "../lib/appLog";
import { IconCheck, IconClose } from "./ui/icons";

function Modal({ titleId, onClose, children, wide }: { titleId: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus(); }, []);
  return (
    <div className="fixed inset-0 z-50 flex items-stretch justify-center bg-abyss/70 sm:items-center sm:p-6" onClick={onClose}>
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={titleId}
        className={`flex max-h-full w-full ${wide ? "max-w-3xl" : "max-w-xl"} flex-col overflow-hidden border-line-strong bg-surface-1 shadow-2xl sm:max-h-[88vh] sm:rounded-2xl sm:border`}
        onClick={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}>
        {children}
      </div>
    </div>
  );
}

function ModalHeader({ id, title, sub, onClose, closeLabel }: { id: string; title: string; sub?: ReactNode; onClose: () => void; closeLabel: string }) {
  return (
    <header className="flex items-start justify-between gap-3 border-b hairline p-4">
      <div className="min-w-0">
        <h2 id={id} className="text-base font-semibold text-ink">{title}</h2>
        {sub && <p className="mt-0.5 text-xs text-ink-muted">{sub}</p>}
      </div>
      <button type="button" data-autofocus className="btn-ghost h-8 w-8 shrink-0 px-0" onClick={onClose} aria-label={closeLabel}><IconClose size={16} /></button>
    </header>
  );
}

const GROUP_LABEL: Record<CardGroup, string> = {
  Creature: "Creatures", Planeswalker: "Planeswalkers", Battle: "Battles", Instant: "Instants", Sorcery: "Sorceries",
  Artifact: "Artifacts", Enchantment: "Enchantments", Land: "Lands", Other: "Other",
};
const pct = (n: number) => `${(n * 100).toFixed(1)}%`;

/** The full main deck and sideboard the AI opponent plays, grouped by card type. */
export function OpponentDeckDialog({ deck, onClose }: { deck: GauntletArchetype; onClose: () => void }) {
  const [cards, setCards] = useState<Map<string, CardRecord> | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let live = true;
    const names = [...new Set([...deck.main, ...deck.side].map((c) => c.name))];
    lookupCards(names).then((found) => {
      if (!live) return;
      const m = new Map<string, CardRecord>();
      for (const c of found) {
        if (!m.has(c.name)) m.set(c.name, c);
        const front = c.name.split(" // ")[0];
        if (!m.has(front)) m.set(front, c);
      }
      setCards(m);
    }).catch(() => { if (live) setCards(new Map()); });
    return () => { live = false; };
  }, [deck]);

  const groups = useMemo(() => {
    const g = new Map<CardGroup, { name: string; qty: number; cmc: number }[]>();
    for (const c of deck.main) {
      const rec = cards?.get(c.name);
      const k = groupOf(rec?.typeLine);
      (g.get(k) ?? g.set(k, []).get(k)!).push({ name: c.name, qty: c.qty, cmc: rec?.cmc ?? 0 });
    }
    for (const list of g.values()) list.sort((a, b) => a.cmc - b.cmc || a.name.localeCompare(b.name));
    return GROUP_ORDER.filter((k) => g.has(k)).map((k) => ({ k, list: g.get(k)!, n: g.get(k)!.reduce((s, c) => s + c.qty, 0) }));
  }, [deck, cards]);
  const mainN = deck.main.reduce((s, c) => s + c.qty, 0);
  const sideN = deck.side.reduce((s, c) => s + c.qty, 0);
  const copy = async () => {
    try { await navigator.clipboard.writeText(decklistText(deck)); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch { /* clipboard blocked */ }
  };
  const custom = isCustomOpponent(deck);

  return (
    <Modal titleId="opp-deck-title" onClose={onClose} wide>
      <ModalHeader id="opp-deck-title" title={deck.name} onClose={onClose} closeLabel="Close decklist"
        sub={<>{mainN} main-deck cards{sideN ? `, ${sideN} in the sideboard` : ""} · {custom ? "Custom opponent deck" : <>{pct(deck.metaShare)} of the Standard meta{deck.sourceUrl && <> · <a className="underline decoration-line-strong underline-offset-2 hover:text-ink" href={deck.sourceUrl} target="_blank" rel="noreferrer">list on MTGGoldfish</a></>}</>}</>} />
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {!cards ? <p className="text-sm text-ink-muted">Loading the list...</p> : (
          <div className="columns-1 gap-6 sm:columns-2">
            {groups.map(({ k, list, n }) => (
              <section key={k} className="mb-4 break-inside-avoid">
                <h3 className="eyebrow mb-1">{GROUP_LABEL[k]} ({n})</h3>
                <ul className="text-sm">
                  {list.map((c) => (
                    <li key={c.name} className="flex gap-2 py-0.5"><span className="w-6 shrink-0 text-right tabular-nums text-ink-muted">{c.qty}</span><span className="text-ink">{c.name}</span></li>
                  ))}
                </ul>
              </section>
            ))}
            {deck.side.length > 0 && (
              <section className="mb-4 break-inside-avoid">
                <h3 className="eyebrow mb-1">Sideboard ({sideN})</h3>
                <ul className="text-sm">
                  {deck.side.map((c) => (
                    <li key={c.name} className="flex gap-2 py-0.5"><span className="w-6 shrink-0 text-right tabular-nums text-ink-muted">{c.qty}</span><span className="text-ink-muted">{c.name}</span></li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}
        <p className="mt-2 text-xs text-ink-subtle">Forge plays the main deck. The sideboard is listed for reference; games are played without sideboarding.</p>
      </div>
      <footer className="flex flex-wrap items-center justify-end gap-2 border-t hairline p-3">
        <button type="button" className="btn-secondary" onClick={() => void copy()}>{copied ? <><IconCheck size={14} /> Copied</> : "Copy list"}</button>
        <button type="button" className="btn-primary" onClick={onClose}>Done</button>
      </footer>
    </Modal>
  );
}

/** Add an opponent deck from a pasted list or one of the user's saved decks. */
export function AddOpponentDialog({ onClose, onAdded }: { onClose: () => void; onAdded: (a: GauntletArchetype) => void }) {
  const savedDecks = useDeckStore((s) => s.savedDecks);
  const loadSavedDecks = useDeckStore((s) => s.loadSavedDecks);
  const add = useCustomOpponents((s) => s.add);
  const [mode, setMode] = useState<"paste" | "saved">("paste");
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [savedId, setSavedId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { void loadSavedDecks(); }, [loadSavedDecks]);
  useEffect(() => { if (!savedId && savedDecks[0]) setSavedId(savedDecks[0].id); }, [savedDecks, savedId]);

  const submit = async () => {
    setError(null);
    setBusy(true);
    try {
      let a: GauntletArchetype;
      if (mode === "paste") a = await opponentFromText(name, text);
      else {
        const d = savedDecks.find((x) => x.id === savedId);
        if (!d) throw new Error("Choose a saved deck.");
        a = await opponentFromSavedDeck(name.trim() ? { ...d, name } : d);
      }
      add(a);
      appLog.success("test", `Added opponent deck "${a.name}".`, `${a.main.reduce((s, c) => s + c.qty, 0)} cards`);
      onAdded(a);
    } catch (e) {
      setError((e as Error).message);
    } finally { setBusy(false); }
  };

  return (
    <Modal titleId="add-opp-title" onClose={onClose}>
      <ModalHeader id="add-opp-title" title="Add an opponent deck" onClose={onClose} closeLabel="Close"
        sub="Forge's AI will pilot this deck against yours. It is kept on this computer for future tests." />
      <form className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 text-sm" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <div role="radiogroup" aria-label="Where the deck comes from" className="grid grid-cols-2 gap-2">
          {(["paste", "saved"] as const).map((m) => (
            <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => setMode(m)}
              className={`choice min-h-[44px] px-3 ${mode === m ? "choice-on" : ""}`}>
              <span className={`text-sm font-semibold ${mode === m ? "text-gold" : "text-ink"}`}>{m === "paste" ? "Paste a decklist" : "One of my saved decks"}</span>
            </button>
          ))}
        </div>
        <label className="block">
          <span className="mb-1 block text-ink">Opponent name{mode === "saved" && <span className="text-ink-subtle"> (optional)</span>}</span>
          <input className="field" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder={mode === "paste" ? "e.g. Friday night Izzet" : "Uses the saved deck's name"} />
        </label>
        {mode === "paste" ? (
          <label className="block">
            <span className="mb-1 block text-ink">Decklist</span>
            <textarea className="field min-h-[200px] font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)}
              placeholder={"4 Llanowar Elves\n4 Mossborn Hydra\n...\n\nSideboard\n2 Duress"} spellCheck={false} />
            <span className="mt-1 block text-xs text-ink-subtle">Arena and MTGO exports work. Put the sideboard after a &quot;Sideboard&quot; line or a blank line.</span>
          </label>
        ) : savedDecks.length === 0 ? (
          <p className="text-ink-muted">You have no saved decks yet. Save a deck from Build, or paste a list instead.</p>
        ) : (
          <label className="block">
            <span className="mb-1 block text-ink">Saved deck</span>
            <select className="field" value={savedId} onChange={(e) => setSavedId(e.target.value)}>
              {savedDecks.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </label>
        )}
        {error && <p className="text-danger-ink" role="alert">{error}</p>}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={busy || (mode === "paste" ? !text.trim() || !name.trim() : !savedId)}>{busy ? "Checking..." : "Add opponent"}</button>
        </div>
      </form>
    </Modal>
  );
}
