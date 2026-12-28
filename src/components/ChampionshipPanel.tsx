import { useEffect, useRef, useState } from "react";
import {
  DEFAULT_CHAMPIONSHIP_SEEDS,
  DEFAULT_HOLDOUT_SEEDS,
  championshipHoldoutGames,
  type ChampionshipOptimizeResult,
  type ChampionshipStanding,
} from "../lib/autoloop/championship";
import { PromotionSummary } from "./PromotionSummary";
import { exportArena } from "../lib/deckExporter";
import type { DeckEntry } from "../lib/legality";

const STORAGE_KEY = "etf-championship-ui-v1";

interface SavedChampionshipPrefs {
  seedCount: number;
  customSeeds: string;
  gamesPerSeed: number;
  maxRounds: number;
  candidatesPerRound: number;
}

const DEFAULT_PREFS: SavedChampionshipPrefs = {
  seedCount: 4,
  customSeeds: "",
  gamesPerSeed: 8,
  maxRounds: 2,
  candidatesPerRound: 4,
};

function loadPrefs(): SavedChampionshipPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Partial<SavedChampionshipPrefs> | null;
    return { ...DEFAULT_PREFS, ...(raw && typeof raw === "object" ? raw : {}) };
  } catch {
    return DEFAULT_PREFS;
  }
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(n)));
const fmtPct = (v: number | null | undefined) => (v == null ? "n/a" : `${(v * 100).toFixed(1)}%`);

export interface ComparisonVariantInput {
  id: string;
  name: string;
  rawText: string;
}

export interface ChampionshipRunConfig {
  seeds: number[];
  gamesPerSeed: number;
  variants: ComparisonVariantInput[];
}

export interface ChampionshipOptimizeConfig {
  seeds: number[];
  gamesPerSeed: number;
  maxRounds: number;
  candidatesPerRound: number;
}

export interface ResolvedVariantExport {
  id: string;
  name: string;
  main: DeckEntry[];
  side: DeckEntry[];
}

function resolveSeeds(seedCount: number, customSeeds: string): number[] {
  const trimmed = customSeeds.trim();
  if (trimmed) {
    const parsed = trimmed.split(",").map((s) => s.trim() ? Number(s.trim()) : NaN);
    if (parsed.length > 12 || new Set(parsed).size !== parsed.length ||
        parsed.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffffffff)) return [];
    return parsed;
  }
  return Array.from(
    { length: clamp(seedCount, 1, 8) },
    (_, i) => DEFAULT_CHAMPIONSHIP_SEEDS[i] ?? 20260000 + i * 9973,
  );
}

function extractArenaName(raw: string, fallback: string): string {
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (/^name\s+/i.test(t)) return t.replace(/^name\s+/i, "").trim() || fallback;
  }
  return fallback;
}

function downloadBlob(filename: string, content: string, mime = "text/plain;charset=utf-8"): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function ChampionshipPanel({
  blockedReason,
  busy,
  otherRunning,
  opponents,
  fieldLabel,
  minutesFor,
  onRunBenchmark,
  onRunOptimize,
  onStop,
  onApplyVariant,
  onRestore,
  canRestore,
}: {
  blockedReason: string | null;
  busy: boolean;
  otherRunning: boolean;
  opponents: number;
  fieldLabel: string;
  minutesFor: (games: number) => number;
  onRunBenchmark: (
    cfg: ChampionshipRunConfig,
    onLog: (line: string) => void,
  ) => Promise<{ standings: ChampionshipStanding[]; exports: Record<string, ResolvedVariantExport> }>;
  onRunOptimize: (
    cfg: ChampionshipOptimizeConfig,
    onLog: (line: string) => void,
  ) => Promise<{ result: ChampionshipOptimizeResult; championExport: ResolvedVariantExport }>;
  onStop: () => void;
  onApplyVariant: (variant: ResolvedVariantExport) => void;
  onRestore: () => void;
  canRestore: boolean;
}) {
  const [prefs, setPrefs] = useState<SavedChampionshipPrefs>(loadPrefs);
  const [variants, setVariants] = useState<ComparisonVariantInput[]>([]);
  const [showCompare, setShowCompare] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [draftText, setDraftText] = useState("");
  const [logs, setLogs] = useState<string[]>([]);
  const [standings, setStandings] = useState<ChampionshipStanding[] | null>(null);
  const [optResult, setOptResult] = useState<ChampionshipOptimizeResult | null>(null);
  const [exportsById, setExportsById] = useState<Record<string, ResolvedVariantExport>>({});
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [testedField, setTestedField] = useState(fieldLabel);
  const logRef = useRef<HTMLOListElement>(null);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      /* ignore */
    }
  }, [prefs]);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [logs.length]);

  const seeds = resolveSeeds(prefs.seedCount, prefs.customSeeds);
  const entrantCount = 1 + variants.length;
  const benchmarkGames = opponents * seeds.length * prefs.gamesPerSeed * entrantCount;
  const benchmarkMin = minutesFor(benchmarkGames);
  const challengeGames = opponents * DEFAULT_HOLDOUT_SEEDS * championshipHoldoutGames(opponents);
  const disabled = busy || otherRunning || blockedReason !== null || !seeds.length;

  const pushLog = (line: string) => setLogs((prev) => [...prev, line].slice(-250));

  const handleAddVariant = () => {
    const raw = draftText.trim();
    if (!raw) return;
    const fallback = `Variant ${variants.length + 1}`;
    const name = draftName.trim() || extractArenaName(raw, fallback);
    setVariants((v) => [...v, { id: `var-${Date.now()}-${v.length + 1}`, name, rawText: raw }]);
    setDraftName("");
    setDraftText("");
  };

  const handleUploadFile = async (file: File | undefined) => {
    if (!file) return;
    const raw = (await file.text()).trim();
    if (!raw) return;
    const fallback = file.name.replace(/\.[^.]+$/, "");
    const name = extractArenaName(raw, fallback);
    setVariants((v) => [...v, { id: `var-${Date.now()}-${v.length + 1}`, name, rawText: raw }]);
  };

  const startBenchmark = async () => {
    setTestedField(fieldLabel);
    setLogs([]);
    setStandings(null);
    setOptResult(null);
    setRunError(null);
    try {
      const { standings: nextStandings, exports } = await onRunBenchmark(
        { seeds, gamesPerSeed: prefs.gamesPerSeed, variants },
        pushLog,
      );
      setStandings(nextStandings);
      setExportsById(exports);
      setExpandedId(nextStandings[0]?.id ?? null);
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        setRunError(err instanceof Error ? err.message : String(err));
      }
    }
  };

  const startOptimize = async () => {
    setTestedField(fieldLabel);
    setLogs([]);
    setStandings(null);
    setOptResult(null);
    setRunError(null);
    try {
      const { result, championExport } = await onRunOptimize(
        {
          seeds,
          gamesPerSeed: prefs.gamesPerSeed,
          maxRounds: prefs.maxRounds,
          candidatesPerRound: prefs.candidatesPerRound,
        },
        pushLog,
      );
      setOptResult(result);
      const combined =
        result.promotions.length > 0
          ? [result.championStanding, result.initialStanding]
          : [result.initialStanding];
      setStandings(combined);
      setExportsById({ [result.championStanding.id]: championExport });
      setExpandedId(combined[0]?.id ?? null);
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        setRunError(err instanceof Error ? err.message : String(err));
      }
    }
  };

  const copyMtga = async (id: string) => {
    const exp = exportsById[id];
    if (!exp) return;
    const text = exportArena({
      name: exp.name,
      mainboard: exp.main.map((e) => ({ quantity: e.quantity, card: e.card })),
      sideboard: exp.side.map((e) => ({ quantity: e.quantity, card: e.card })),
    });
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 2000);
  };

  const downloadMtga = (id: string) => {
    const exp = exportsById[id];
    if (!exp) return;
    const text = exportArena({
      name: exp.name,
      mainboard: exp.main.map((e) => ({ quantity: e.quantity, card: e.card })),
      sideboard: exp.side.map((e) => ({ quantity: e.quantity, card: e.card })),
    });
    const safe = exp.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "deck";
    downloadBlob(`${safe}-mtga.txt`, `${text}\n`);
  };

  const downloadJsonReport = () => {
    const payload = optResult ? { field: testedField, optimization: optResult } : { field: testedField, status: "exploratory", standings };
    downloadBlob("championship-report.json", JSON.stringify(payload, null, 2), "application/json");
  };

  return (
    <section
      aria-labelledby="championship-title"
      className="panel space-y-4 p-4"
      data-testid="championship-panel"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="championship-title" className="font-display text-lg text-ink">
            Multi-Seed Championship &amp; Package Optimizer
          </h2>
          <p className="mt-1 text-sm text-ink-muted">
            Benchmarks and package searches on the {fieldLabel} field are exploratory. Auto-optimize applies a list only after one independent challenge against your original. These are Forge simulations, not ladder results.
          </p>
        </div>
        <button
          type="button"
          className="btn-secondary text-xs"
          disabled={busy}
          onClick={() => setShowCompare((s) => !s)}
        >
          {showCompare ? "Hide variant comparison" : `Compare variants (${variants.length})`}
        </button>
      </div>

      <div className="flex flex-wrap items-end gap-4">
        <label className="space-y-1 text-sm">
          <span className="block text-ink">RNG seeds</span>
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={8}
            className="field w-20"
            disabled={busy}
            value={prefs.seedCount}
            onChange={(e) => setPrefs({ ...prefs, seedCount: clamp(Number(e.target.value) || 1, 1, 8) })}
          />
        </label>
        <label className="space-y-1 text-sm">
          <span className="block text-ink">Games / seed / matchup</span>
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={50}
            className="field w-24"
            disabled={busy}
            value={prefs.gamesPerSeed}
            onChange={(e) => setPrefs({ ...prefs, gamesPerSeed: clamp(Number(e.target.value) || 1, 1, 50) })}
          />
        </label>
        <label className="space-y-1 text-sm">
          <span className="block text-ink">Optimize rounds</span>
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={10}
            className="field w-20"
            disabled={busy}
            value={prefs.maxRounds}
            onChange={(e) => setPrefs({ ...prefs, maxRounds: clamp(Number(e.target.value) || 1, 1, 10) })}
          />
        </label>
        <label className="space-y-1 text-sm">
          <span className="block text-ink">Candidates / round</span>
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={12}
            className="field w-24"
            disabled={busy}
            value={prefs.candidatesPerRound}
            onChange={(e) => setPrefs({ ...prefs, candidatesPerRound: clamp(Number(e.target.value) || 1, 1, 12) })}
          />
        </label>
        <label className="space-y-1 text-sm">
          <span className="block text-ink">Custom seeds (optional)</span>
          <input
            type="text"
            placeholder="20261210, 8844221"
            className="field w-44"
            disabled={busy}
            value={prefs.customSeeds}
            onChange={(e) => setPrefs({ ...prefs, customSeeds: e.target.value })}
          />
        </label>
      </div>

      {showCompare && (
        <div className="space-y-3 rounded-lg border border-line bg-surface-2/60 p-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-medium text-ink">
              Head-to-head deck variants (tested alongside your current editor deck on identical seeds)
            </p>
            <label className="btn-secondary cursor-pointer text-xs">
              Load .txt / .dck file
              <input
                type="file"
                accept=".txt,.dck,.dec"
                className="sr-only"
                disabled={busy}
                onChange={(e) => {
                  void handleUploadFile(e.target.files?.[0]);
                  e.currentTarget.value = "";
                }}
              />
            </label>
          </div>
          {variants.length > 0 && (
            <ul className="space-y-1.5">
              {variants.map((v) => (
                <li
                  key={v.id}
                  className="flex items-center justify-between gap-2 rounded-md border border-line bg-surface-1 px-3 py-1.5 text-xs"
                >
                  <span className="font-medium text-ink">{v.name}</span>
                  <button
                    type="button"
                    className="text-ink-muted hover:text-danger-ink"
                    disabled={busy}
                    onClick={() => setVariants((xs) => xs.filter((x) => x.id !== v.id))}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <input
              type="text"
              placeholder="Variant name (or parsed from About/Name)"
              className="field text-xs sm:col-span-1"
              disabled={busy}
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
            />
            <textarea
              rows={3}
              placeholder="Paste MTG Arena or text decklist..."
              className="field font-mono text-xs sm:col-span-2"
              disabled={busy}
              value={draftText}
              onChange={(e) => setDraftText(e.target.value)}
            />
          </div>
          <button
            type="button"
            className="btn-secondary text-xs"
            disabled={busy || !draftText.trim()}
            onClick={handleAddVariant}
          >
            Add variant to championship
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        {!busy ? (
          <>
            <button
              type="button"
              className="btn-primary min-h-[44px]"
              disabled={disabled}
              onClick={() => void startBenchmark()}
            >
              Benchmark {entrantCount > 1 ? `${entrantCount} decks` : "deck"} ({seeds.length} seed{seeds.length === 1 ? "" : "s"})
            </button>
            <button
              type="button"
              className="btn-secondary min-h-[44px]"
              disabled={disabled}
              onClick={() => void startOptimize()}
            >
              Auto-optimize championship
            </button>
            {canRestore && (
              <button type="button" disabled={otherRunning} className="btn-secondary min-h-[44px]" onClick={onRestore}>
                Restore pre-championship list
              </button>
            )}
          </>
        ) : (
          <button type="button" className="btn-secondary min-h-[44px]" onClick={onStop}>
            Stop championship
          </button>
        )}
        <p className="text-xs text-ink-muted">
          Benchmark plays {benchmarkGames} total games ({opponents} opponent{opponents === 1 ? "" : "s"} × {seeds.length} seed{seeds.length === 1 ? "" : "s"} × {prefs.gamesPerSeed} games{entrantCount > 1 ? ` × ${entrantCount} decks` : ""}), about {benchmarkMin} min.
        </p>
      </div>

      {opponents > 0 && (
        <p className="text-xs text-ink-muted">
          Auto-optimize adds a final challenge if a finalist emerges: {challengeGames} fresh games per list
          across {DEFAULT_HOLDOUT_SEEDS} new seeds each, {2 * challengeGames} extra games total (about {minutesFor(2 * challengeGames)} min).
          Stopping before verification leaves your deck unchanged.
        </p>
      )}
      {!seeds.length && <p className="text-sm text-danger-ink" role="alert">Enter 1 to 12 distinct integer seeds between 0 and 4294967295.</p>}
      {blockedReason && <p className="text-sm text-ink-muted">{blockedReason}</p>}
      {runError && (
        <p className="text-sm text-danger-ink" role="alert">
          {runError}
        </p>
      )}

      {(busy || logs.length > 0) && (
        <ol
          ref={logRef}
          aria-live="polite"
          aria-label="Championship log"
          className="max-h-48 space-y-1 overflow-y-auto rounded-lg bg-surface-2 p-3 font-mono text-xs text-ink-muted"
        >
          {logs.map((line, i) => (
            <li key={i} className={line.includes("promoted") ? "font-semibold text-flame-light" : undefined}>
              {line}
            </li>
          ))}
        </ol>
      )}

      {optResult && !busy && (
        <div className="space-y-2 rounded-lg border border-line bg-surface-2/40 p-3 text-sm" role="status">
          {optResult.holdout
            ? <PromotionSummary decision={optResult.holdout} />
            : <p className="text-ink">Exploratory only. No finalist reached the independent challenge.</p>}
          <p className="text-xs text-ink-muted">
            Screened {optResult.testedCandidates} candidates.{" "}
            {optResult.holdout?.status === "promoted"
              ? `Promoted 1 upgrade as a whole list: ${optResult.promotions.map((p) => p.label).join("; ")}.`
              : "No changes applied."}
          </p>
        </div>
      )}

      {standings && standings.length > 0 && !busy && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-parchment">
              {optResult?.holdout ? "Final challenge" : "Exploratory Championship Standings"} ({testedField})
            </h3>
            <button type="button" className="btn-secondary text-xs" onClick={downloadJsonReport}>
              Download JSON report
            </button>
          </div>
          <div className="overflow-x-auto rounded-lg border border-line">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead className="bg-surface-2 text-xs uppercase tracking-wide text-ink-subtle">
                <tr>
                  <th className="px-3 py-2 font-medium">Rank</th>
                  <th className="px-3 py-2 font-medium">Deck</th>
                  <th className="px-3 py-2 font-medium">Record</th>
                  <th className="px-3 py-2 font-medium">Meta-Weighted</th>
                  <th className="px-3 py-2 font-medium">Raw WR (95% CI)</th>
                  <th className="px-3 py-2 font-medium">Seeds</th>
                  <th className="px-3 py-2 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {standings.map((s, idx) => {
                  const isOpen = expandedId === s.id;
                  const exp = exportsById[s.id];
                  return (
                    <tr key={`${s.id}-${idx}`} className="border-t border-line align-middle">
                      <td className="px-3 py-2 font-semibold text-gold">#{idx + 1}</td>
                      <td className="px-3 py-2">
                        <button
                          type="button"
                          className="text-left font-medium text-ink hover:text-gold"
                          onClick={() => setExpandedId(isOpen ? null : s.id)}
                        >
                          {s.name} {isOpen ? "▾" : "▸"}
                        </button>
                      </td>
                      <td className="px-3 py-2 tabular-nums">
                        {s.wins}-{s.losses}
                      </td>
                      <td className="px-3 py-2 font-semibold tabular-nums text-parchment">
                        {fmtPct(s.weightedWinRate)}
                      </td>
                      <td className="px-3 py-2 tabular-nums text-ink-muted">
                        {fmtPct(s.rawWinRate)}
                        {s.ci95 ? ` (${fmtPct(s.ci95[0])}–${fmtPct(s.ci95[1])})` : ""}
                      </td>
                      <td className="px-3 py-2 text-xs tabular-nums text-ink-subtle">
                        {s.seedRecords.map((sr, i) => `S${i + 1}:${sr.wins}-${sr.losses}`).join(" · ")}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {exp && (
                          <div className="inline-flex flex-wrap justify-end gap-1.5">
                            <button
                              type="button"
                              className="btn-secondary px-2 py-1 text-xs"
                              onClick={() => void copyMtga(s.id)}
                            >
                              {copiedId === s.id ? "Copied MTGA" : "Copy MTGA"}
                            </button>
                            <button
                              type="button"
                              className="btn-secondary px-2 py-1 text-xs"
                              onClick={() => downloadMtga(s.id)}
                            >
                              Export .txt
                            </button>
                            {!optResult && idx === 0 && variants.length > 0 && s.id !== "active-deck" && (
                              <button
                                type="button"
                                className="btn-secondary px-2 py-1 text-xs"
                                disabled={otherRunning}
                                onClick={() => onApplyVariant(exp)}
                              >
                                Load into editor
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {expandedId && standings.some((s) => s.id === expandedId) && (
            <div className="rounded-lg border border-line bg-surface-2/50 p-3">
              {(() => {
                const target = standings.find((s) => s.id === expandedId)!;
                return (
                  <>
                    <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-subtle">
                      Matchup Breakdown — {target.name}
                    </p>
                    <ul className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2 lg:grid-cols-4">
                      {target.matchups.map((m) => (
                        <li
                          key={m.archetypeId}
                          className="flex items-center justify-between rounded border border-line bg-surface-1 px-2.5 py-1.5"
                        >
                          <span className="truncate pr-2 text-ink">
                            {m.name}{" "}
                            <span className="text-ink-subtle">({(m.metaShare * 100).toFixed(1)}%)</span>
                          </span>
                          <span className="shrink-0 font-mono tabular-nums text-parchment">
                            {m.wins}-{m.losses} ({fmtPct(m.winRate)})
                          </span>
                        </li>
                      ))}
                    </ul>
                  </>
                );
              })()}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
