import { useMemo, useState } from "react";
import { getBaseBo1Snapshot, getGauntletSnapshot, getTierField, type TierField } from "../lib/engine/gauntletField";
import { buildTierField, matchTierList, parseTierList, TIER_LIST_URL, type TierTable } from "../lib/meta/tierList";
import { useCustomOpponents } from "../lib/customOpponents";
import { AddOpponentDialog, Modal, ModalHeader } from "./OpponentDecks";

const pct = (n: number) => `${(n * 100).toFixed(1)}%`;

/** Paste a tier list, see which decks have a list to play, add missing lists, and use the result as the Bo1 field. */
export function TierListDialog({ onClose, onApply }: { onClose: () => void; onApply: (field: TierField) => void }) {
  const custom = useCustomOpponents((s) => s.opponents);
  const [text, setText] = useState("");
  const [table, setTable] = useState<TierTable | null>(() => getTierField()?.table ?? null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);

  const matches = useMemo(() => table
    // The user's own lists win: adding one is a deliberate choice. Newest first.
    ? matchTierList(table, [[...custom].reverse(), getBaseBo1Snapshot().archetypes, getGauntletSnapshot("bo3").archetypes])
    : [], [table, custom]);
  const found = matches.filter((m) => m.deck);
  const covered = found.reduce((n, m) => n + m.share, 0);

  const read = () => {
    setError(null);
    try { setTable(parseTierList(text)); } catch (e) { setError((e as Error).message); }
  };
  const apply = () => {
    if (!table) return;
    setError(null);
    try { onApply({ table, snapshot: buildTierField(getBaseBo1Snapshot(), matches) }); } catch (e) { setError((e as Error).message); }
  };

  if (adding !== null) {
    return <AddOpponentDialog key={adding} initialName={adding} onClose={() => setAdding(null)} onAdded={() => setAdding(null)} />;
  }
  return (
    <Modal titleId="tier-list-title" onClose={onClose} wide>
      <ModalHeader id="tier-list-title" title="Use a tier list" onClose={onClose} closeLabel="Close tier list"
        sub="Test and build against the decks people are playing now. What you paste stays on this computer." />
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 text-sm">
        {!table ? (
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); read(); }}>
            <ol className="list-decimal space-y-1 pl-5 text-ink-muted">
              <li>Open the <a className="underline underline-offset-2 hover:text-ink" href={TIER_LIST_URL} target="_blank" rel="noreferrer">Untapped.gg Standard tier list</a>.</li>
              <li>Select the table and copy it.</li>
              <li>Paste it here.</li>
            </ol>
            <label className="block">
              <span className="mb-1 block text-ink">Tier list text</span>
              <textarea className="field min-h-[200px] font-mono text-xs" value={text} spellCheck={false} onChange={(e) => setText(e.target.value)}
                placeholder={"Mono-White Example\n55.0%\n12,000\nAzorius Example\n52.5%\n8,000"} />
            </label>
            {error && <p className="text-danger-ink" role="alert">{error}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
              <button type="submit" className="btn-primary" disabled={!text.trim()}>Read tier list</button>
            </div>
          </form>
        ) : (
          <>
            <p className="text-ink" role="status">{found.length} of {matches.length} decks have a list to play, covering {pct(covered)} of matches.</p>
            <ul className="divide-y divide-line" aria-label="Tier list decks">
              {matches.map(({ row, share, deck }) => (
                <li key={row.name} className="flex min-h-[44px] flex-wrap items-center gap-x-3 gap-y-1 py-1">
                  <span className="min-w-0 flex-1 text-ink">{row.name}</span>
                  <span className="text-xs tabular-nums text-ink-muted">{pct(share)} played, {pct(row.winRate)} wins</span>
                  {deck ? <span className="text-xs text-flame-light">Ready</span> : (
                    <button type="button" className="btn-secondary" onClick={() => setAdding(row.name)} aria-label={`Add a list for ${row.name}`}>Add list</button>
                  )}
                </li>
              ))}
            </ul>
            {found.length < matches.length && <p className="text-ink-subtle">Decks without a list are skipped. To add one, copy its decklist from any site and paste it.</p>}
            {error && <p className="text-danger-ink" role="alert">{error}</p>}
          </>
        )}
      </div>
      {table && (
        <footer className="flex flex-wrap items-center justify-end gap-2 border-t hairline p-3">
          <button type="button" className="btn-secondary" onClick={() => { setTable(null); setText(""); setError(null); }}>Paste another</button>
          <button type="button" className="btn-primary" disabled={found.length === 0} onClick={apply}>Use these opponents</button>
        </footer>
      )}
    </Modal>
  );
}
