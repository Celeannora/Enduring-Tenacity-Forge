import { useEffect, useRef, useState } from "react";
import type { DeckEntry } from "../lib/legality";
import type { ManaColor } from "../lib/types";
import type { ConstructedFormat } from "../lib/formats";
import { MACRO_LABELS, THEMES } from "../lib/archetypeVocab";
import { CURVE_BUCKETS } from "../lib/generator/compositionTypes";
import { loadAISettings } from "../lib/ai/provider";
import { makeProvider } from "../lib/ai/factory";
import { analyzeInputCards, getInputAnalysisKey } from "../lib/ai/inputAnalysis";
import { validateInputCardBlueprint } from "../lib/ai/inputAnalysisSchema";
import type { InputAnalysisRequest, InputBlueprintSettings, InputCardBlueprint } from "../lib/ai/inputAnalysisTypes";
import { db } from "../lib/db";

interface Props {
  entries: DeckEntry[]; pins?: Record<string, number>; format: ConstructedFormat; mainboardSize: number;
  colors: ManaColor[]; maxCardPriceUsd?: number; totalBudgetUsd?: number;
  onApply: (settings: InputBlueprintSettings) => void; onOpenSettings?: () => void;
}
const GROUPS = ["Strategy", "Colors", "Themes", "Roles", "Composition"] as const;
type Group = typeof GROUPS[number];
const colorCodes: ManaColor[] = ["W", "U", "B", "R", "G"];
const COLOR_NAMES: Record<ManaColor, string> = { W: "White", U: "Blue", B: "Black", R: "Red", G: "Green" };
const ROLE_LABELS: Record<keyof InputCardBlueprint["roleTargets"], string> = {
  threats: "Threats", removal: "Removal", boardWipes: "Board wipes", counterspells: "Counterspells",
  cardDraw: "Card draw", ramp: "Ramp", enablers: "Synergy enablers", payoffs: "Synergy payoffs",
};
async function datasetVersion() {
  try { return (await db.meta?.get("lastImportedAt"))?.value ?? "unknown"; } catch { return "unknown"; }
}
function providerContext() {
  const settings = loadAISettings();
  const model = settings.providerId === "openai" ? settings.openaiModel : settings.providerId === "ollama" ? settings.ollamaModel : settings.providerId === "custom" ? settings.customModel : undefined;
  // Explicit allowlist: credentials must never enter request/cache identities.
  const identity = JSON.stringify([settings.providerId, model, settings.ollamaBaseUrl, settings.customBaseUrl, settings.customUseJsonSchema, settings.maxTokens, settings.requestTimeoutMs]);
  return { settings, model, identity };
}
export function InputCardAnalysisPanel({ entries, pins = {}, format, mainboardSize, colors, maxCardPriceUsd, totalBudgetUsd, onApply, onOpenSettings }: Props) {
  const mainEntries = [...new Map(entries.filter(e => e.board === "main").map(e => [e.card.oracleId, e])).values()];
  const [allowColorExpansion, setAllowColorExpansion] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [liveLog, setLiveLog] = useState<string[]>([]);
  const [streamedResponse, setStreamedResponse] = useState("");
  const [accepted, setAccepted] = useState<{ raw: InputCardBlueprint; request: InputAnalysisRequest; identity: string; providerIdentity: string } | null>(null);
  const [preview, setPreview] = useState<InputCardBlueprint | null>(null);
  const [numbers, setNumbers] = useState<Record<string, string>>({});
  const [groups, setGroups] = useState<Group[]>([...GROUPS]);
  const controller = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const epoch = useRef(0);
  const activeContext = useRef<{ providerIdentity: string; datasetVersion?: string } | null>(null);
  const identity = JSON.stringify({ entries: mainEntries, pins, format, mainboardSize, colors, allowColorExpansion, maxCardPriceUsd, totalBudgetUsd });
  const currentIdentity = useRef(identity); currentIdentity.current = identity;
  const cancel = () => { epoch.current++; activeContext.current = null; controller.current?.abort(); controller.current = null; setBusy(false); setAccepted(null); setPreview(null); setLiveLog([]); setStreamedResponse(""); };
  useEffect(() => { cancel(); }, [identity]);
  useEffect(() => { epoch.current++; }, [preview, numbers, groups]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; epoch.current++; controller.current?.abort(); controller.current = null; }; }, []);
  useEffect(() => {
    if (!accepted && !busy) return;
    let disposed = false;
    const refresh = async () => {
      const context = accepted ? { providerIdentity: accepted.providerIdentity, datasetVersion: accepted.request.datasetVersion } : activeContext.current;
      if (!context) return;
      if (providerContext().identity !== context.providerIdentity) { cancel(); return; }
      const version = await datasetVersion();
      if (!disposed && mounted.current && (providerContext().identity !== context.providerIdentity || context.datasetVersion !== undefined && version !== context.datasetVersion)) cancel();
    };
    const notify = () => { void refresh(); };
    window.addEventListener("focus", notify);
    window.addEventListener("storage", notify);
    const timer = window.setInterval(notify, 1000);
    return () => { disposed = true; window.removeEventListener("focus", notify); window.removeEventListener("storage", notify); window.clearInterval(timer); };
  }, [accepted, busy]);
  const analyze = async () => {
    epoch.current++;
    controller.current?.abort(); const abort = new AbortController(); controller.current = abort;
    const capturedIdentity = identity;
    const ctx = providerContext(); const provider = makeProvider(ctx.settings);
    activeContext.current = { providerIdentity: ctx.identity };
    setError(""); setBusy(true);
    // Keep valid same-context advice while refreshing; failure must not destroy it.
    if (accepted && (accepted.identity !== capturedIdentity || accepted.providerIdentity !== ctx.identity)) { setAccepted(null); setPreview(null); }
    const current = () => controller.current === abort && !abort.signal.aborted && currentIdentity.current === capturedIdentity && providerContext().identity === ctx.identity;
    const reportProgress = (event: { type: "status" | "token"; message?: string; text?: string }) => {
      if (!current()) return;
      if (event.type === "status" && event.message) setLiveLog(log => [...log, event.message!].slice(-30));
      if (event.type === "token" && event.text) setStreamedResponse(response => (response + event.text).slice(-16000));
    };
    setLiveLog(["Starting analysis…"]);
    setStreamedResponse("");
    try {
      if (!provider) { setLiveLog(["No AI provider configured."]); throw new Error("Open AI Settings: no provider configured."); }
      const version = await datasetVersion(); if (!current()) return;
      activeContext.current = { providerIdentity: ctx.identity, datasetVersion: version };
      const inputs = mainEntries.map(e => ({ card: e.card, quantity: pins[e.card.oracleId] ?? e.quantity, quantityLocked: e.quantityLocked === true || Object.hasOwn(pins, e.card.oracleId), required: true }));
      const inferredColors = colorCodes.filter(c => inputs.some(e => { try { return (JSON.parse(e.card.colorIdentityJson ?? "[]") as string[]).includes(c); } catch { return false; } }));
      const request: InputAnalysisRequest = { inputs, format, mainboardSize, colors: colors.length ? [...colors] : inferredColors, allowColorExpansion, maxCardPriceUsd, totalBudgetUsd, datasetVersion: version };
      const modelKey = ctx.model ? JSON.stringify([provider.id, ctx.identity]) : provider.id;
      const result = await analyzeInputCards(request, provider, { signal: abort.signal, modelKey, onProgress: reportProgress });
      if (!current() || await datasetVersion() !== version || !current()) return;
      if (result.requestKey !== getInputAnalysisKey(request, modelKey)) throw new Error("Analysis snapshot mismatch. Analyze inputs again.");
      const raw = validateInputCardBlueprint(result.blueprint, request);
      setAccepted({ raw, request, identity: capturedIdentity, providerIdentity: ctx.identity });
      setPreview(structuredClone(raw)); setNumbers({}); setGroups([...GROUPS]);
    } catch (e) {
      if (current()) {
        const message = e instanceof Error ? e.message : String(e);
        setError(message);
        setLiveLog(log => [...log, `Failed: ${message}`].slice(-30));
      }
    }
    finally { if (controller.current === abort) { controller.current = null; setBusy(false); } }
  };
  const edited = (): InputCardBlueprint => {
    if (!preview || !accepted) throw new Error("Analyze inputs first.");
    const value = structuredClone(preview);
    for (const [key, text] of Object.entries(numbers)) {
      const n = text.trim() === "" ? NaN : Number(text);
      if (!Number.isFinite(n)) throw new Error("Enter finite numeric targets.");
      if (key.startsWith("curve:")) value.curveTargets[key.slice(6) as keyof typeof value.curveTargets] = n;
      else if (key.startsWith("role:")) value.roleTargets[key.slice(5) as keyof typeof value.roleTargets] = n;
      else if (key === "landCountTarget") value.landCountTarget = n;
      else value.averageManaValue = n;
    }
    if (CURVE_BUCKETS.reduce((sum, bin) => sum + value.curveTargets[bin], 0) + value.landCountTarget !== accepted.request.mainboardSize) throw new Error("Curve targets plus lands must equal deck size.");
    return validateInputCardBlueprint(value, accepted.request);
  };
  let invalid = "";
  if (preview) { try { edited(); } catch (e) { invalid = e instanceof Error ? e.message : String(e); } }
  const apply = async () => {
    if (!accepted || !preview) return;
    const capturedEpoch = epoch.current;
    try {
      const ctx = providerContext();
      if (!makeProvider(ctx.settings) || ctx.identity !== accepted.providerIdentity || identity !== accepted.identity || await datasetVersion() !== accepted.request.datasetVersion || currentIdentity.current !== accepted.identity) {
        cancel(); throw new Error("Analysis is stale. Analyze inputs again.");
      }
      if (!mounted.current || epoch.current !== capturedEpoch || providerContext().identity !== accepted.providerIdentity) return;
      const value = edited(); const settings: InputBlueprintSettings = {};
      if (groups.includes("Strategy")) Object.assign(settings, { archetype: value.archetype, secondaryArchetypes: value.secondaryArchetypes, speed: value.speed, spellRatio: value.spellRatio });
      if (groups.includes("Colors")) settings.colors = [...value.colors];
      if (groups.includes("Themes")) settings.themes = [...value.themes];
      if (groups.includes("Roles")) settings.roleTargetOverrides = { ...value.roleTargets };
      if (groups.includes("Composition")) Object.assign(settings, { landCountTarget: value.landCountTarget, curveTargets: { ...value.curveTargets }, targetAverageManaValue: value.averageManaValue });
      onApply(settings); setError("Selected SOFT settings applied. Cards and locks unchanged.");
    } catch (e) { if (mounted.current) setError(e instanceof Error ? e.message : String(e)); }
  };
  const numeric = (label: string, key: string, value: number, compactLabel = label) => <label key={key} className="flex min-w-0 items-center justify-between gap-2 rounded border border-line/60 bg-abyss/40 px-2 py-1 text-xs"><span className="min-w-0 truncate text-ink-muted" title={label}>{compactLabel}</span><input aria-label={label} type="number" min={0} step={key === "averageManaValue" ? "0.1" : "1"} value={numbers[key] ?? String(value)} onChange={e => setNumbers(n => ({ ...n, [key]: e.target.value }))} className="h-8 w-20 shrink-0 rounded border border-line-strong bg-abyss px-2 p-1 text-ink" /></label>;
  const targetValue = (key: string, fallback: number) => numbers[key] === undefined ? String(fallback) : numbers[key].trim() || "—";
  const settingPreview = (group: Group, value: InputCardBlueprint) => {
    switch (group) {
      case "Strategy": return `Archetype: ${[value.archetype, ...value.secondaryArchetypes].join(" + ")} · speed: ${value.speed} · spell mix: ${value.spellRatio}`;
      case "Colors": return `Colors: ${value.colors.map(color => `${COLOR_NAMES[color]} (${color})`).join(", ") || "None"}`;
      case "Themes": return `Themes: ${value.themes.map(theme => THEMES.find(item => item.id === theme)?.label ?? theme).join(" · ") || "None"}`;
      case "Roles": return Object.entries(value.roleTargets).map(([role, count]) => `${ROLE_LABELS[role as keyof InputCardBlueprint["roleTargets"]]} ${targetValue(`role:${role}`, count)}`).join(" · ");
      case "Composition": return `${targetValue("landCountTarget", value.landCountTarget)} lands · avg MV ${targetValue("averageManaValue", value.averageManaValue)} · curve ${CURVE_BUCKETS.map(bin => `${bin}:${targetValue(`curve:${bin}`, value.curveTargets[bin])}`).join(" ")}`;
    }
  };
  return <section data-testid="llm-card-analysis" className="rounded-lg border border-flame-deep bg-surface-1/40 p-3 text-xs">
    <details>
      <summary className="cursor-pointer font-medium text-flame-light">AI Analysis</summary>
      <div className="mt-2 space-y-2">
    <p className="text-ink-muted">AI-assisted · sends current Main-deck card facts to your selected provider. Advice only; it never generates or changes cards.</p>
    {!mainEntries.length ? <p>Add cards to Main first</p> : <details className="rounded border border-line px-2 py-1"><summary className="cursor-pointer text-ink-muted">Main deck cards · {mainEntries.length}</summary><ul aria-label="Current Main deck inputs" className="mt-1 space-y-0.5">
      {mainEntries.map(e => { const locked = e.quantityLocked === true || Object.hasOwn(pins, e.card.oracleId); return <li key={e.card.oracleId}>{e.card.name} ×{pins[e.card.oracleId] ?? e.quantity} · required{locked && " · quantity locked"}</li>; })}
    </ul></details>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <label className="inline-flex items-center gap-1.5 text-ink-muted"><input type="checkbox" checked={allowColorExpansion} onChange={e => setAllowColorExpansion(e.target.checked)} />Allow color expansion</label>
      <button data-testid="analyze-inputs" disabled={busy || !mainEntries.length} onClick={analyze} className="rounded border border-flame-deep px-3 py-1 disabled:opacity-40">Analyze inputs</button>
    </div>
    {busy && <button onClick={() => { cancel(); setError("Analysis cancelled."); setLiveLog(["Analysis cancelled."]); }} className="ml-3">Cancel analysis</button>}
    {liveLog.length > 0 && <details open={busy} className="rounded border border-line p-2">
      <summary className="cursor-pointer font-medium">Analysis live log{busy ? " · running" : ""}</summary>
      <ol role="log" aria-label="Analysis live log" aria-live="polite" className="mt-2 list-inside list-decimal space-y-1 text-ink-muted">{liveLog.map((line, index) => <li key={`${index}-${line}`}>{line}</li>)}</ol>
      {streamedResponse && <details className="mt-2"><summary className="cursor-pointer">Streamed model response (JSON in progress)</summary><pre aria-label="Streamed model response" className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded bg-abyss p-2 font-mono text-xs">{streamedResponse}</pre></details>}
    </details>}
    {error && <div role="status">{error}{error.includes("AI Settings") && <button onClick={onOpenSettings}>Open AI Settings</button>}</div>}
    {accepted && preview && <>
      <div className="space-y-2 rounded border border-line-strong p-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-2">
          <h4>Raw advice (read-only)</h4>
          <span className="text-xs text-ink-subtle">Not sent to generator</span>
        </div>
        <h4 className="font-semibold">{accepted.raw.title}</h4>
        <p className="line-clamp-3" title={accepted.raw.strategy}>{accepted.raw.strategy}</p>
        <p className="text-sm text-ink-subtle">Only settings you approve below are forwarded on explicit deck generation.</p>
        <details className="rounded border border-line p-2">
          <summary className="cursor-pointer">Full analysis · rationale, card notes, interactions, alternatives</summary>
          <div className="mt-2 space-y-2">
            <p>{accepted.raw.strategy}</p><p>{accepted.raw.rationale}</p>
            <h5>Inputs — quantity recommendations are advisory only</h5>{accepted.raw.inputs.map(input => <div key={input.oracleId}>{accepted.request.inputs.find(e => e.card.oracleId === input.oracleId)?.card.name}: {input.role} · suggested {input.recommendedQuantity} copies · {input.rationale}<ul>{input.support.map((s, i) => <li key={i}>{s}</li>)}</ul></div>)}
            <h5>Interactions / conditions</h5>{accepted.raw.interactions.map((v, i) => <div key={i}>{v.explanation}<ul>{v.conditions.map((c, j) => <li key={j}>{c}</li>)}</ul></div>)}
            <h5>Alternatives</h5>{accepted.raw.alternatives.map((v, i) => <p key={i}>{v.title}: {v.tradeoffs}</p>)}
            <h5>Uncertainties</h5><ul>{accepted.raw.uncertainties.map((v, i) => <li key={i}>{v}</li>)}</ul>
            <details><summary>Complete raw advice JSON</summary><pre className="max-h-48 overflow-auto whitespace-pre-wrap">{JSON.stringify(accepted.raw, null, 2)}</pre></details>
          </div>
        </details>
      </div>
      <fieldset className="grid grid-cols-1 gap-x-3 gap-y-2 rounded border border-flame-deep p-3 sm:grid-cols-2"><legend className="px-1 font-medium">Editable preview — SOFT targets</legend>
        <div role="group" aria-label="Blueprint colors" className="col-span-full flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs">
          <span className="text-ink-muted">Blueprint colors</span>
          {colorCodes.map(c => <label key={c} className="inline-flex items-center gap-1"><input aria-label={`Blueprint color ${c}`} type="checkbox" checked={preview.colors.includes(c)} onChange={e => setPreview({ ...preview, colors: e.target.checked ? [...preview.colors, c] : preview.colors.filter(v => v !== c) })} />{c}</label>)}
        </div>
        <label className="block min-w-0 text-xs text-ink-muted">Blueprint archetype<select className="mt-1 block h-8 w-full rounded border border-line-strong bg-abyss p-1 text-ink" aria-label="Blueprint archetype" value={preview.archetype} onChange={e => setPreview({ ...preview, archetype: e.target.value as InputCardBlueprint["archetype"] })}>{MACRO_LABELS.map(v => <option key={v}>{v}</option>)}</select></label>
        <label className="block min-w-0 text-xs text-ink-muted">Blueprint speed<select className="mt-1 block h-8 w-full rounded border border-line-strong bg-abyss p-1 text-ink" aria-label="Blueprint speed" value={preview.speed} onChange={e => setPreview({ ...preview, speed: e.target.value as InputCardBlueprint["speed"] })}>{["fast", "midrange", "slow"].map(v => <option key={v}>{v}</option>)}</select></label>
        <label className="block min-w-0 text-xs text-ink-muted">Blueprint spell ratio<select className="mt-1 block h-8 w-full rounded border border-line-strong bg-abyss p-1 text-ink" aria-label="Blueprint spell ratio" value={preview.spellRatio} onChange={e => setPreview({ ...preview, spellRatio: e.target.value as InputCardBlueprint["spellRatio"] })}>{["creature-heavy", "balanced", "spell-heavy"].map(v => <option key={v}>{v}</option>)}</select></label>
        <details className="col-span-full rounded border border-line p-2"><summary className="cursor-pointer">Blueprint themes</summary>
          <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 sm:grid-cols-3">{THEMES.map(t => <label key={t.id} className="inline-flex items-start gap-1 text-xs text-ink-muted"><input className="mt-0.5 shrink-0" type="checkbox" checked={preview.themes.includes(t.id)} onChange={e => setPreview({ ...preview, themes: e.target.checked ? [...preview.themes, t.id] : preview.themes.filter(v => v !== t.id) })} />{t.label}</label>)}</div>
        </details>
        {numeric("Blueprint land target", "landCountTarget", preview.landCountTarget)}
        {numeric("Blueprint average mana value", "averageManaValue", preview.averageManaValue)}
        <div className="col-span-full">
          <h5 className="mb-1 text-xs font-medium text-ink-muted">Curve targets</h5>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{CURVE_BUCKETS.map(bin => numeric(`Blueprint curve ${bin}`, `curve:${bin}`, preview.curveTargets[bin], bin))}</div>
        </div>
        <details className="col-span-full rounded border border-line p-2"><summary className="cursor-pointer">Card-role targets</summary>
          <p className="mt-1 text-sm text-ink-muted">Suggested card counts by role. These are soft targets: one card can fill multiple roles, so the total may exceed your deck size.</p>
          <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">{Object.entries(preview.roleTargets).map(([role, value]) => numeric(ROLE_LABELS[role as keyof InputCardBlueprint["roleTargets"]], `role:${role}`, value))}</div>
        </details>
      </fieldset>
      <fieldset className="rounded-lg border border-line p-3"><legend className="mx-auto px-2 text-center text-sm font-semibold">Choose settings to apply</legend>
        <p className="mb-3 text-sm leading-relaxed text-ink-muted">Select the groups to copy into build settings. Unchecked groups will be left unchanged.</p>
        <div className="mx-auto flex max-w-2xl flex-col gap-2">
          {GROUPS.map(group => {
            const selected = groups.includes(group);
            return <label key={group} className={`flex min-w-0 cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 ${selected ? "border-flame-deep bg-surface-1/60" : "border-line bg-surface-1/20"}`}>
              <input aria-label={`Apply ${group}`} className="mt-1 h-4 w-4 shrink-0 accent-gold" type="checkbox" checked={selected} onChange={e => setGroups(current => e.target.checked ? [...current, group] : current.filter(value => value !== group))} />
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1"><span className="text-sm font-semibold text-ink">{group}</span><span className={`rounded-full px-2 py-0.5 text-xs ${selected ? "bg-gold/15 text-flame-light" : "bg-abyss text-ink-subtle"}`}>{selected ? "Selected" : "Not selected"}</span></span>
                <span className="mt-1 block break-words text-xs leading-relaxed text-ink-muted">{settingPreview(group, preview)}</span>
              </span>
            </label>;
          })}
        </div>
      </fieldset>
      {invalid && <p role="alert" className="rounded border border-red-500/50 bg-red-950/30 p-2 text-sm">{invalid}</p>}
      <div className="space-y-2 rounded-lg border border-line bg-surface-1/30 p-3">
        <p aria-live="polite" className="text-sm leading-relaxed text-ink-muted">{groups.length} of {GROUPS.length} groups selected. Unchecked groups will stay as they are.</p>
        <button disabled={!!invalid || !groups.length || busy || accepted.identity !== identity} onClick={apply} className="btn-primary min-h-[44px] w-full text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50">Apply selected settings</button>
      </div>
      <p className="text-sm leading-relaxed text-ink-muted">Legality, card quantities and pins always override SOFT composition advice. Generate Deck remains a separate action.</p>
    </>}
      </div>
    </details>
  </section>;
}
