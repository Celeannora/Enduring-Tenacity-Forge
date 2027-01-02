import type React from "react";
import { OPEN_GENERATE_EVENT, consumeKeepDeckRequest } from "../lib/uiIntent";
import { useEffect, useMemo, useRef, useState } from "react";
import { db } from "../lib/db";
import { useDeckStore, useMainboardEntries } from "../store/deckStore";
import { generateDecksInWorker } from "../lib/generator/client";
import { validateGenerationResult } from "../lib/generator/validation";
import { generateDeckAI, generateDeckAISequential, refineDeckAI, buildAIPrompts, salvageDeckJSON, DEFAULT_AI_TEMPERATURE, DEFAULT_DIGEST_LIMIT, type AIChatTranscript } from "../lib/ai/aiGenerator";
import { loadAISettings } from "../lib/ai/provider";
import { makeProvider } from "../lib/ai/factory";
import { COMMON_TRIBES, buildSynergyProfile, cardGrantsTribalBenefit, inferPrimaryAxes, normalizeTribe } from "../lib/generator/synergyModel";
import { assignRoles, isThreat } from "../lib/roles";
import type { Archetype } from "../lib/archetype";
import { detectArchetype } from "../lib/archetype";
import { THEMES, THEME_ID_TO_LABEL, type ThemeId } from "../lib/archetypeVocab";
import type { CardRecord, ManaColor } from "../lib/types";
import type {
  FocusEntry,
  GenerateOptions,
  GenerateResult,
  GenerationEngine,
  KeywordFocus,
  SeedPolicy,
  SpeedProfile,
  SpellRatio,
  TribalSupportMode,
} from "../lib/generator/types";
import { AISettingsDrawer } from "./AISettingsDrawer";
import { InputCardAnalysisPanel } from "./InputCardAnalysisPanel";
import type { InputBlueprintSettings } from "../lib/ai/inputAnalysisTypes";
import { MythicViabilityPanel } from "./MythicViabilityPanel";
import { ScenarioCoveragePanel } from "./ScenarioCoveragePanel";
import { CONSTRUCTED_FORMATS, getFormatRules, type ConstructedFormat, type PlayEnvironment } from "../lib/formats";
import { generateDeckName } from "../lib/deckExporter";
import { rememberSeeds } from "../lib/feedback/evidenceLedger";
import { getLiveWinRateData } from "../lib/meta/liveWinRate";
import { buildCardBreakdowns, topSynergyPairs } from "../lib/analysis/reasoningView";
import { buildComboSynergyContext } from "../lib/combos/comboContext";
import { ManaPip } from "./ui/brand";
import { COLOR_NAMES } from "../lib/colorNames";
import { IconAlert, IconChevron } from "./ui/icons";
import { appLog } from "../lib/appLog";

/** One plain-English line per play style, shown in the guided form. */
const ARCHETYPE_BLURBS: Record<Exclude<Archetype, "Unknown">, string> = {
  Aggro: "Attack early with cheap creatures and win before they stabilize.",
  Midrange: "Trade early, then take over with stronger cards.",
  Control: "Answer every threat, then win the long game.",
  Tempo: "Cheap threats backed by disruption to stay a step ahead.",
  Combo: "Assemble a few cards that win together.",
  Ramp: "Make extra mana early, then cast huge threats.",
  Prison: "Lock the opponent out with cards that stop them playing.",
};

type DeckMode = "seeds" | "focus" | "keep" | "off";
const DECK_MODES: { id: DeckMode; label: string; blurb: string }[] = [
  { id: "seeds", label: "Build around them", blurb: "Keep these spells and build a full deck around them. Lands are rebuilt." },
  { id: "focus", label: "Tune build-around copies", blurb: "Require every card, including lands. Choose how to treat the counts. Pins stay exact." },
  { id: "keep", label: "Just finish this deck", blurb: "Keep every card and count; only fill the gaps and fix the lands." },
  { id: "off", label: "Start over", blurb: "Ignore the current cards and build a new deck." },
];

function StepHeading({ n, id, children, aside }: { n: number; id: string; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <h3 id={id} className="flex items-center gap-2 text-sm font-semibold text-parchment">
        <span className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-gold/60 text-[11px] font-bold text-gold" aria-hidden="true">{n}</span>
        {children}
      </h3>
      {aside && <span className="truncate text-xs text-ink-subtle">{aside}</span>}
    </div>
  );
}

/** How you play: drives the meta profile and whether a sideboard is built. */
const ENVIRONMENTS: { id: PlayEnvironment; label: string; title: string; blurb: string }[] = [
  { id: "bo1", label: "Bo1", title: "Best-of-one ladder", blurb: "Best-of-one ladder: cheap, flexible answers and a tight curve." },
  { id: "bo3", label: "Bo3", title: "Best-of-three", blurb: "Best-of-three: narrower answers can wait in the sideboard." },
  { id: "casual", label: "Casual", title: "Casual or kitchen table", blurb: "Casual play: no ladder meta assumptions." },
];

/** Strategy packages suggested first for each play style; the rest sit behind "Show all". */
const STYLE_FOCUS: Record<Exclude<Archetype, "Unknown">, string[]> = {
  Aggro: ["Stompy", "Go-Wide Tokens", "+1/+1 Counters", "Prowess", "Flying", "Voltron/Auras", "Evasion Tempo"],
  Tempo: ["Flying", "Flash/Draw-Go", "Evasion Tempo", "Prowess", "Spellslinger", "Hand Disruption"],
  Midrange: ["+1/+1 Counters", "ETB/Blink", "Graveyard", "Sacrifice", "Hand Disruption", "Artifacts", "Tribal Support"],
  Control: ["Draw-Go Control", "Flash/Draw-Go", "Spellslinger", "Lifegain", "Big Mana", "Mill"],
  Combo: ["Aristocrats", "Sacrifice", "Reanimator", "Spellslinger", "ETB/Blink", "Self-Discard/Looting"],
  Ramp: ["Ramp", "Big Mana", "Trample", "Lifegain", "Graveyard"],
  Prison: ["Enchantress", "Artifacts", "Hand Disruption", "Discard", "Mill"],
};

const ARCHETYPES: Exclude<Archetype, "Unknown">[] = [
  "Aggro", "Midrange", "Control", "Tempo", "Combo", "Ramp", "Prison",
];

const DISCOVERY_LIMITS = { maxCandidates: 15, maxMs: 60_000 };

interface OfflineFallbackInput {
  options: GenerateOptions;
  allCards: CardRecord[];
}

const COLORS: { code: ManaColor; bg: string }[] = [
  { code: "W", bg: "bg-mana-w text-on-accent" },
  { code: "U", bg: "bg-mana-u text-on-accent" },
  { code: "B", bg: "bg-mana-b text-on-accent" },
  { code: "R", bg: "bg-mana-r text-on-accent" },
  { code: "G", bg: "bg-mana-g text-on-accent" },
];

const ARCHITECTURE_GROUPS: { title: string; items: { focus: KeywordFocus; description: string }[] }[] = [
  {
    title: "Creature / Combat",
    items: [
      { focus: "Stompy", description: "Prioritizes efficient bodies, pump effects, and combat pressure." },
      { focus: "Voltron/Auras", description: "Builds around one or two enhanced threats with Auras/equipment-style payoffs." },
      { focus: "Flying", description: "Prefers evasive threats that can pressure through board stalls." },
      { focus: "Trample", description: "Boosts large attackers and damage-through-blockers plans." },
      { focus: "+1/+1 Counters", description: "Looks for counter sources, scaling creatures, and counter payoffs." },
    ],
  },
  {
    title: "Go-wide / Sacrifice",
    items: [
      { focus: "Go-Wide Tokens", description: "Creates many bodies and rewards team-wide buffs or token payoffs." },
      { focus: "Aristocrats", description: "Uses sacrifice/death triggers to drain, draw, or grind value." },
      { focus: "Sacrifice", description: "Adds outlets and expendable permanents for sacrifice engines." },
      { focus: "Tribal Support", description: "Rewards a chosen creature type; unlocks Recommended or Exclusive tribal mode." },
    ],
  },
  {
    title: "Graveyard",
    items: [
      { focus: "Graveyard", description: "Values self-mill, recursion, and cards that use the graveyard as a resource." },
      { focus: "Reanimator", description: "Prioritizes ways to return threats from the graveyard." },
      { focus: "Mill", description: "Boosts cards that mill or pay off cards entering graveyards from libraries." },
    ],
  },
  {
    title: "Spells / Control",
    items: [
      { focus: "Spellslinger", description: "Rewards instants/sorceries and cards that trigger from casting spells." },
      { focus: "Prowess", description: "Prefers noncreature spell density with prowess-style attackers." },
      { focus: "Draw-Go Control", description: "Leans toward instant-speed answers, card draw, and reactive play." },
      { focus: "Flash/Draw-Go", description: "Prioritizes flash threats, instant-speed interaction, and passing with mana up." },
    ],
  },
  {
    title: "Disruption / Alternate Plans",
    items: [
      { focus: "Hand Disruption", description: "Prioritizes discard, information advantage, and proactive disruption against combo/control." },
      { focus: "Discard", description: "Adds discard sources and cards that reward players discarding." },
      { focus: "Self-Discard/Looting", description: "Uses loot/rummage and discard outlets to fuel graveyard or reanimation plans." },
      { focus: "Evasion Tempo", description: "Combines evasive threats with cheap interaction to protect a lead." },
    ],
  },
  {
    title: "Value Engines",
    items: [
      { focus: "ETB/Blink", description: "Prioritizes enter-the-battlefield value and repeatable blink/flicker synergies." },
      { focus: "Enchantress", description: "Boosts enchantments and cards rewarded by casting/controlling them." },
      { focus: "Artifacts", description: "Looks for artifact, Treasure, Clue, Food, and artifact-matters packages." },
      { focus: "Artifacts/Tokens", description: "Builds around artifact tokens like Treasure, Clue, Food, Map, and artifact payoffs." },
      { focus: "Lifegain", description: "Combines life sources with cards that reward life gained." },
      { focus: "Ramp", description: "Improves mana acceleration and top-end support." },
      { focus: "Big Mana", description: "Leans into ramp, card advantage, and powerful top-end threats." },
    ],
  },
];

// Unique themes not covered by any ARCHITECTURE_GROUPS keyword focus —
// these get their own compact chip row below the keyword grid.
const LINKED_THEME_IDS = new Set<ThemeId>([
  "lifegain", "mill", "tokens", "sacrifice", "reanimator", "graveyard",
  "spellslinger", "typal", "enchantress", "artifacts", "counters", "blink", "discard",
]);
const UNIQUE_THEMES = THEMES.filter((t) => !LINKED_THEME_IDS.has(t.id));

export function GeneratorPanel() {
  const mainEntries = useMainboardEntries();
  const applyGeneratedDeck = useDeckStore((s) => s.applyGeneratedDeck);
  const previousVersion = useDeckStore((s) => s.previousVersion);
  const restorePreviousVersion = useDeckStore((s) => s.restorePreviousVersion);
  const resultAnchorRef = useRef<HTMLDivElement>(null);
  const pins = useDeckStore((s) => s.pins);

  // Form state
  const [engine, setEngine] = useState<GenerationEngine>("offline");
  const [format, setFormat] = useState<ConstructedFormat>("standard");
  const [playEnvironment, setPlayEnvironment] = useState<PlayEnvironment>("bo1");
  const [archetype, setArchetype] = useState<Archetype>("Midrange");
  const [themes, setThemes] = useState<ThemeId[]>([]);
  const [colors, setColors] = useState<ManaColor[]>([]);
  // Explicit opt-in for a colorless deck. Distinguishes "no colors picked yet" from "colorless on purpose".
  const [colorlessOnly, setColorlessOnly] = useState(false);
  const [colorAttempted, setColorAttempted] = useState(false);
  const [discover, setDiscover] = useState(false);
  const [fixedArchetype, setFixedArchetype] = useState(false);
  const [searchPackages, setSearchPackages] = useState(false);
  const [upgradeRemoval, setUpgradeRemoval] = useState(false);
  const discoveryEnabled = engine === "offline" && discover;
  const [speed, setSpeed] = useState<SpeedProfile | "">("");
  const [spellRatio, setSpellRatio] = useState<SpellRatio | "">("");
  const [keywordFocus, setKeywordFocus] = useState<KeywordFocus[]>([]);
  const [tribalTribe, setTribalTribe] = useState("");
  const [tribalMode, setTribalMode] = useState<TribalSupportMode>("recommended");
  const [liveTribes, setLiveTribes] = useState<string[]>([...COMMON_TRIBES]);
  const [tribesFromDB, setTribesFromDB] = useState(false);
  const [maxCardPrice, setMaxCardPrice] = useState("");
  const [totalBudget, setTotalBudget] = useState("");
  const [mainboardSize, setMainboardSize] = useState(60);
  const [variants, setVariants] = useState(1);
  const [iterations, setIterations] = useState(200);
  const [generateSideboard, setGenSide] = useState(false);
  const [currentDeckMode, setCurrentDeckMode] = useState<DeckMode>("seeds");
  const [focusQuantity, setFocusQuantity] = useState<NonNullable<FocusEntry["quantityMode"]>>("auto");
  // "Fill open slots with the generator" from the test feedback keeps every card already in the deck.
  useEffect(() => {
    const take = () => { if (consumeKeepDeckRequest()) setCurrentDeckMode("keep"); };
    take();
    window.addEventListener(OPEN_GENERATE_EVENT, take);
    return () => window.removeEventListener(OPEN_GENERATE_EVENT, take);
  }, []);
  const [seedFuzzSwaps, setSeedFuzzSwaps] = useState<number>(0);
  // Off by default so existing behaviour (seed quantity = exact import quantity) never changes
  // unless the user explicitly opts in. When enabled, seeds become a floor the optimizer can
  // top up toward their recommended copy count instead of a hard-locked exact count.
  const [seedTopUpEnabled, setSeedTopUpEnabled] = useState<boolean>(false);
  // Locked spine: AI's nonland picks (and the quantities the LLM specifies) become
  // a locked deck spine the optimizer may only gap-fill around. Default ON for AI;
  // a toggle lets the user relax it back to "soft preferences" behavior.
  const [lockAIPicks, setLockAIPicks] = useState<boolean>(true);
  const [analysisSummary, setAnalysisSummary] = useState<string | null>(null);
  const [blueprintSettings, setBlueprintSettings] = useState<InputBlueprintSettings>({});
  const applyBlueprintSettings = (settings: InputBlueprintSettings) => {
    if (settings.archetype !== undefined) { setArchetype(settings.archetype); setFixedArchetype(true); }
    if (settings.speed !== undefined) setSpeed(settings.speed);
    if (settings.spellRatio !== undefined) setSpellRatio(settings.spellRatio);
    if (settings.colors !== undefined) setColors(settings.colors);
    if (settings.themes !== undefined) setThemes(settings.themes);
    setBlueprintSettings(previous => ({ ...previous, ...settings }));
  };
  useEffect(() => { setBlueprintSettings({}); }, [format, mainboardSize]);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [offlineFallback, setOfflineFallback] = useState<OfflineFallbackInput | null>(null);
  const [usedOfflineFallback, setUsedOfflineFallback] = useState(false);
  const [results, setResults] = useState<GenerateResult[]>([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [temperature, setTemperature] = useState<number>(DEFAULT_AI_TEMPERATURE);
  const [digestLimit, setDigestLimit] = useState<number>(DEFAULT_DIGEST_LIMIT);
  const [aiIterations, setAiIterations] = useState<number>(1);
  const [aiSequentialMode, setAiSequentialMode] = useState<boolean>(false);
  // Raw text entered by user, e.g. "3, 5, 2" or "4"
  const [aiSequentialScheduleRaw, setAiSequentialScheduleRaw] = useState<string>("4");

  /** Parse the raw schedule string into a validated number[]. Returns [4] on empty/invalid. */
  const parseStepSchedule = (raw: string): number[] => {
    const parts = raw.split(/[,\s]+/).map((s) => parseInt(s, 10)).filter((n) => Number.isFinite(n) && n >= 1 && n <= 20);
    return parts.length > 0 ? parts : [4];
  };
  const aiStepSchedule = parseStepSchedule(aiSequentialScheduleRaw);
  // For the options object: single number if schedule has one entry, else the full array
  const aiSequentialStepSize: number | number[] = aiStepSchedule.length === 1 ? aiStepSchedule[0] : aiStepSchedule;
  const [userContext, setUserContext] = useState<string>("");

  const [streamedText, setStreamedText] = useState<string>("");
  const [currentPass, setCurrentPass] = useState<{ pass: number; total: number } | null>(null);
  const [rawResponse, setRawResponse] = useState<string | null>(null);
  const [aiTranscript, setAiTranscript] = useState<AIChatTranscript | null>(null);
  const [deckDelta, setDeckDelta] = useState<{
    added: { name: string; qty: number }[];
    removed: { name: string; qty: number }[];
  } | null>(null);
  const [chatHistory, setChatHistory] = useState<{ role: "user" | "assistant"; text: string }[]>([]);
  const [chatInput, setChatInput] = useState<string>("");
  const lastOptionsRef = useRef<GenerateOptions | null>(null);
  const resultOptionsRef = useRef(new WeakMap<GenerateResult, GenerateOptions>());
  const [previewPrompts, setPreviewPrompts] = useState<{ system: string; user: string; poolSize: number } | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const startTimeRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => {
    const controller = abortRef.current;
    abortRef.current = null;
    controller?.abort();
  }, []);

  useEffect(() => {
    if (!busy) {
      startTimeRef.current = null;
      return;
    }
    startTimeRef.current = performance.now();
    setElapsedMs(0);
    const id = window.setInterval(() => {
      if (startTimeRef.current != null) setElapsedMs(performance.now() - startTimeRef.current);
    }, 200);
    return () => window.clearInterval(id);
  }, [busy]);

  // Live tribes: when Tribal Support is active, populate the datalist from the DB.
  useEffect(() => {
    if (!keywordFocus.includes("Tribal Support")) return;
    db.cards.toArray().then((cards) => {
      const types = new Set<string>();
      for (const card of cards) {
        if (!card.typeLine.includes("Creature")) continue;
        const parts = card.typeLine.split(/[—-]/);
        if (parts.length < 2) continue;
        for (const t of parts[1].split(/\s+/).map((s) => s.trim()).filter(Boolean)) {
          if (t.length >= 2) types.add(t);
        }
      }
      if (types.size > 0) {
        setLiveTribes([...types].sort());
        setTribesFromDB(true);
      }
    }).catch(() => { /* fallback: keep COMMON_TRIBES */ });
  }, [keywordFocus]);

  const currentDeckSummary = useMemo(() => {
    if (currentDeckMode === "off" || mainEntries.length === 0) return null;
    const nonland = mainEntries.filter((e) => e.board === "main" && !e.card.typeLine.includes("Land"));
    const nonlandTotal = nonland.reduce((s, e) => s + e.quantity, 0);
    const allTotal = mainEntries.reduce((s, e) => s + e.quantity, 0);
    return { nonlandUnique: nonland.length, nonlandTotal, allTotal, allUnique: mainEntries.length };
  }, [currentDeckMode, mainEntries]);

  const toggleColor = (c: ManaColor) => {
    setColorlessOnly(false);
    setColors((p) => (p.includes(c) ? p.filter((x) => x !== c) : [...p, c]));
  };
  const toggleColorless = () => {
    setColorlessOnly((on) => {
      if (!on) setColors([]);
      return !on;
    });
  };
  const hasDeckCards = mainEntries.length > 0;
  const detectedDeckColors = useMemo<ManaColor[]>(() => {
    const nonland = mainEntries.filter((e) => e.board === "main" && !e.card.typeLine.includes("Land"));
    return nonland.length ? detectDeckColors(mainEntries) : [];
  }, [mainEntries]);
  // Colorless-deck guard: with no colors picked, no explicit "Colorless only", and no colored
  // cards in the deck to infer from, the generator would silently build a colorless pile.
  const colorProblem = !discoveryEnabled && colors.length === 0 && !colorlessOnly && detectedDeckColors.length === 0;
  const colorSummary = colorlessOnly
    ? "Colorless"
    : colors.length
    ? colors.map((c) => COLOR_NAMES[c]).join(" + ")
    : discoveryEnabled ? "Search colors" : detectedDeckColors.length ? `From your deck: ${detectedDeckColors.join("")}` : undefined;
  const toggleKeyword = (k: KeywordFocus) => {
    setKeywordFocus((p) => {
      const enabled = p.includes(k);
      if (!enabled && k === "Tribal Support") {
        const detected = detectTribe(mainEntries.filter((e) => e.board === "main" && !e.card.typeLine.includes("Land")));
        if (detected) setTribalTribe(detected);
      }
      return enabled ? p.filter((x) => x !== k) : [...p, k];
    });
  };
  const toggleTheme = (t: ThemeId) =>
    setThemes((p) => (p.includes(t) ? p.filter((x) => x !== t) : [...p, t]));

  const onFormatChange = (nextFormat: ConstructedFormat) => {
    const rules = getFormatRules(nextFormat);
    setFormat(nextFormat);
    setMainboardSize(rules.defaultMainboardSize);
    setGenSide(playEnvironment === "bo3" && rules.sideboardSize != null);
  };
  /** Bo3 builds a sideboard; Bo1 and casual don't. Replaces the old separate checkbox. */
  const onEnvironmentChange = (env: PlayEnvironment) => {
    setPlayEnvironment(env);
    setGenSide(env === "bo3" && getFormatRules(format).sideboardSize != null);
  };
  const [showAllFocus, setShowAllFocus] = useState(false);
  const formatRules = getFormatRules(format);
  const styleFocus = STYLE_FOCUS[archetype as Exclude<Archetype, "Unknown">] ?? [];

  const analyzeCurrentDeck = () => {
    const mainNonlands = mainEntries.filter((e) => e.board === "main" && !e.card.typeLine.includes("Land"));
    if (mainNonlands.length === 0) {
      setAnalysisSummary("Current mainboard has no nonland cards to analyze.");
      return;
    }

    const detectedColors = detectDeckColors(mainEntries);
    const detectedSpeed = detectSpeed(mainNonlands);
    const detectedSpellRatio = detectSpellRatio(mainNonlands);
    const profiles = mainNonlands.flatMap((e) => Array.from({ length: e.quantity }, () => buildSynergyProfile(e.card)));
    const axes = inferPrimaryAxes(profiles);
    const detectedFocus = detectKeywordFocus(mainNonlands, axes);
    const detectedPrimary = detectPrimaryArchetype(mainNonlands);
    const detectedThemes = detectDeckThemes(mainNonlands);
    const detectedTribe = detectTribe(mainNonlands);

    setColors(detectedColors);
    setSpeed(detectedSpeed);
    setSpellRatio(detectedSpellRatio);
    setArchetype(detectedPrimary);
    setThemes(detectedThemes);
    setKeywordFocus(detectedFocus);
    if (detectedTribe) {
      setTribalTribe(detectedTribe);
      setTribalMode("recommended");
    }
    // Auto-switch to seeds mode if deck has cards and mode was off
    if (currentDeckMode === "off" && mainNonlands.length > 0) {
      setCurrentDeckMode("seeds");
    }

    const themeLabels = detectedThemes.map((t) => THEME_ID_TO_LABEL[t]);
    const focusLabel = detectedFocus.length
      ? ` · ${detectedFocus.slice(0, 3).join(" / ")}`
      : "";
    const colorStr = detectedColors.join("") || "colorless";
    const tribeStr = detectedTribe ? `, ${detectedTribe} tribal` : "";
    setAnalysisSummary(
      `Detected ${detectedPrimary}${themeLabels.length ? ` + ${themeLabels.join("/")}` : ""}, ${colorStr}, ${detectedSpeed}, ${detectedSpellRatio}${tribeStr}${focusLabel}. (${mainNonlands.length} unique nonland cards)`
    );
  };

  const detectCurrentDeckSettings = () => {
    const mainNonlands = mainEntries.filter((e) => e.board === "main" && !e.card.typeLine.includes("Land"));
    if (mainNonlands.length === 0) return null;
    const detectedColors = detectDeckColors(mainEntries);
    const detectedSpeed = detectSpeed(mainNonlands);
    const detectedSpellRatio = detectSpellRatio(mainNonlands);
    const profiles = mainNonlands.flatMap((e) => Array.from({ length: e.quantity }, () => buildSynergyProfile(e.card)));
    const axes = inferPrimaryAxes(profiles);
    const detectedFocus = detectKeywordFocus(mainNonlands, axes);
    const detectedPrimary = detectPrimaryArchetype(mainNonlands);
    const detectedThemes = detectDeckThemes(mainNonlands);
    const detectedTribe = detectTribe(mainNonlands);
    return { detectedColors, detectedSpeed, detectedSpellRatio, detectedFocus, detectedPrimary, detectedThemes, detectedTribe };
  };

  const buildAutoDetectedOverrides = () => {
    const detected = detectCurrentDeckSettings();
    if (!detected) return {};
    const formLooksUnconfigured =
      colors.length === 0 ||
      (archetype === "Midrange" && themes.length === 0 && keywordFocus.length === 0 && !speed && !spellRatio);
    if (!formLooksUnconfigured) return {};
    return {
      colors: colors.length === 0 && !colorlessOnly ? detected.detectedColors : colors,
      archetype: archetype === "Midrange" && keywordFocus.length === 0 ? detected.detectedPrimary : archetype,
      themes: themes.length === 0 ? detected.detectedThemes : themes,
      speed: speed || detected.detectedSpeed,
      spellRatio: spellRatio || detected.detectedSpellRatio,
      keywordFocus: keywordFocus.length === 0 ? detected.detectedFocus : keywordFocus,
      tribalTribe: tribalTribe.trim() || detected.detectedTribe || "",
    };
  };

  const buildCurrentDeckEntries = () => {
    const nonlandMain = mainEntries.filter((e) => e.board === "main" && !e.card.typeLine.includes("Land"));
    const base = buildCurrentDeckEntriesForMode(nonlandMain);
    return applyPinnedLocks(base);
  };

  // Pinned cards are always locked seeds at their pinned quantity, regardless of the
  // current-deck mode. They are removed from focus/prefer lists so they are not
  // double-counted, guaranteeing the optimizer never swaps or reduces them.
  const applyPinnedLocks = (base: ReturnType<typeof buildCurrentDeckEntriesForMode>) => {
    const pinnedIds = Object.keys(pins);
    if (pinnedIds.length === 0) return base;
    const pinnedSet = new Set(pinnedIds);
    const pinnedEntries = mainEntries
      .filter((e) => e.board === "main" && pinnedSet.has(e.card.oracleId))
      .map((e) => ({ card: e.card, quantity: pins[e.card.oracleId], board: "main" as const, quantityLocked: true }));

    const dropPinned = (list: typeof base.seedEntries) =>
      list ? list.filter((e) => !pinnedSet.has(e.card.oracleId)) : list;

    const mergedSeeds = [
      ...(base.seedEntries ? base.seedEntries.filter((e) => !pinnedSet.has(e.card.oracleId)) : []),
      ...pinnedEntries,
    ];

    return {
      seedEntries: mergedSeeds.length ? mergedSeeds : undefined,
      focusEntries: dropPinned(base.focusEntries),
      preferEntries: dropPinned(base.preferEntries),
      seedFuzzSwaps: base.seedFuzzSwaps,
    };
  };

  const buildCurrentDeckEntriesForMode = (nonlandMain: typeof mainEntries): {
    seedEntries: typeof mainEntries | undefined;
    focusEntries: FocusEntry[] | undefined;
    preferEntries: typeof mainEntries | undefined;
    seedFuzzSwaps: number | undefined;
  } => {
    switch (currentDeckMode) {
      case "focus":
        return {
          seedEntries: undefined,
          focusEntries: mainEntries.map(e => ({
            ...e, quantityMode: focusQuantity,
            quantity: focusQuantity === "auto" && !e.quantityLocked ? 1 : e.quantity,
          })),
          preferEntries: undefined,
          seedFuzzSwaps: undefined,
        };
      case "seeds":
        return { seedEntries: nonlandMain.length ? nonlandMain : undefined, focusEntries: undefined, preferEntries: undefined, seedFuzzSwaps: seedFuzzSwaps > 0 ? seedFuzzSwaps : undefined };
      case "keep":
        return { seedEntries: mainEntries.length ? mainEntries : undefined, focusEntries: undefined, preferEntries: undefined, seedFuzzSwaps: seedFuzzSwaps > 0 ? seedFuzzSwaps : undefined };
      case "off":
      default:
        return { seedEntries: undefined, focusEntries: undefined, preferEntries: undefined, seedFuzzSwaps: undefined };
    }
  };

  /** Map the current-deck UI mode (+ top-up toggle) to the SeedPolicy contract passed to the generator. */
  const deriveSeedPolicy = (): SeedPolicy | undefined => {
    switch (currentDeckMode) {
      case "seeds": return seedTopUpEnabled ? "strong-preference" : "locked-core";
      case "keep":  return seedTopUpEnabled ? "strong-preference" : "locked-core";
      default:      return undefined; // "off" — no seed policy
    }
  };

  const buildOptionsForPrompt = (): GenerateOptions => {
    const overrides = buildAutoDetectedOverrides();
    const effectiveColors = overrides.colors ?? colors;
    const effectiveArchetype = overrides.archetype ?? archetype;
    const effectiveThemes = overrides.themes ?? themes;
    const effectiveSpeed = overrides.speed ?? speed;
    const effectiveSpellRatio = overrides.spellRatio ?? spellRatio;
    const effectiveKeywordFocus = overrides.keywordFocus ?? keywordFocus;
    const effectiveTribalInput = overrides.tribalTribe ?? tribalTribe.trim();
    const effectiveTribalTribe = effectiveKeywordFocus.includes("Tribal Support")
      ? detectTribe(mainEntries.filter((e) => e.board === "main" && !e.card.typeLine.includes("Land"))) ?? effectiveTribalInput
      : "";
    const currentDeck = buildCurrentDeckEntries();
    return {
      engine,
      format,
      playEnvironment,
      archetype: effectiveArchetype,
      themes: effectiveThemes,
      colors: effectiveColors,
      ...currentDeck,
      seedPolicy: deriveSeedPolicy(),
      speed: effectiveSpeed || undefined,
      spellRatio: effectiveSpellRatio || undefined,
      keywordFocus: effectiveKeywordFocus.length ? effectiveKeywordFocus : undefined,
      tribalSupport: effectiveKeywordFocus.includes("Tribal Support") && effectiveTribalTribe
        ? { tribe: effectiveTribalTribe, mode: tribalMode }
        : undefined,
      maxCardPriceUsd: parsePositiveFloat(maxCardPrice),
      totalBudgetUsd: parsePositiveFloat(totalBudget),
      mainboardSize,
      maxMainboardSize: mainboardSize,
      secondaryArchetypes: blueprintSettings.secondaryArchetypes,
      landCountTarget: blueprintSettings.landCountTarget,
      curveTargets: blueprintSettings.curveTargets,
      targetAverageManaValue: blueprintSettings.targetAverageManaValue,
      roleTargetOverrides: blueprintSettings.roleTargetOverrides,
      variants,
      optimizationIterations: iterations,
      aiIterations,
      aiPicksAsFinal: engine === "ai" && lockAIPicks,
      aiSequentialStepSize: engine === "ai" && aiSequentialMode ? aiSequentialStepSize : undefined,
      userContext: userContext.trim() || undefined,
      generateSideboard: getFormatRules(format).sideboardSize == null ? false : generateSideboard,
    };
  };

  const onPreviewPrompt = async () => {

    try {
      const allCards = await db.cards.toArray();
      if (allCards.length === 0) {
        setError("No cards in database. Import oracle_cards.json first.");
        return;
      }
      const opts = buildOptionsForPrompt();
      const prompts = buildAIPrompts(opts, allCards, digestLimit);
      setPreviewPrompts(prompts);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const onGenerate = async () => {
    if (colorProblem) {
      appLog.warn("generator", "Pick at least one color (or choose colorless on purpose) before generating.");
      setColorAttempted(true);
      return;
    }
    setColorAttempted(false);
    appLog.info("generator", discoveryEnabled
      ? `Searching ${getFormatRules(format).label} strategies (${colorSummary}, ${fixedArchetype ? archetype : "all play styles"}).`
      : `Generating ${/^[AEIOU]/.test(archetype) ? "an" : "a"} ${archetype} ${getFormatRules(format).label} deck (${colorSummary ?? "any colors"}) with the ${engine === "ai" ? "AI" : "offline"} engine.`);
    const startedAt = performance.now();
    abortRef.current?.abort();
    const abortController = new AbortController();
    abortRef.current = abortController;
    const isCurrent = () => !abortController.signal.aborted && abortRef.current === abortController;
    setBusy(true);
    setError(null);
    setOfflineFallback(null);
    setStreamedText("");
    setRawResponse(null);
    setAiTranscript(null);
    setChatHistory([]);
    setChatInput("");
    setDeckDelta(null);
    let fallbackInput: OfflineFallbackInput | null = null;
    try {
      const allCards = await db.cards.toArray();
      if (!isCurrent()) return;
      if (allCards.length === 0) {
        setError("No cards in database. Import oracle_cards.json first.");
        return;
      }

      // In discovery mode a blank color selection means search, not colorless.
      // The worker derives required colors from the actual seed and focus entries.
      const overrides: ReturnType<typeof buildAutoDetectedOverrides> = discoveryEnabled ? {} : buildAutoDetectedOverrides();
      const effectiveColors = overrides.colors ?? colors;
      const effectiveArchetype = overrides.archetype ?? archetype;
      const effectiveThemes = overrides.themes ?? themes;
      const effectiveSpeed = overrides.speed ?? speed;
      const effectiveSpellRatio = overrides.spellRatio ?? spellRatio;
      const effectiveKeywordFocus = overrides.keywordFocus ?? keywordFocus;
      const effectiveTribalInput = overrides.tribalTribe ?? tribalTribe.trim();
      const effectiveTribalTribe = effectiveKeywordFocus.includes("Tribal Support")
        ? detectTribe(mainEntries.filter((e) => e.board === "main" && !e.card.typeLine.includes("Land"))) ?? effectiveTribalInput
        : "";

      const currentDeck = buildCurrentDeckEntries();
      // Track 2: fetch real per-archetype win-rate data (cache-first, ~24h TTL)
      // on the main thread so the pure generator/worker just receives it as data.
      const liveWinRate = await getLiveWinRateData(format, playEnvironment).catch(() => null);
      if (!isCurrent()) return;
      const opts: GenerateOptions = {
        engine,
        format,
        playEnvironment,
        liveWinRate,
        archetype: effectiveArchetype,
        themes: effectiveThemes,
        colors: effectiveColors,
        ...(discoveryEnabled ? {
          discovery: { ...DISCOVERY_LIMITS, fixedArchetype, fixedColors: colorlessOnly || colors.length > 0 },
        } : {}),
        ...(engine === "offline" && format === "standard" && searchPackages ? { fitnessSearch: { iterations: 12, mode: "package" as const } } : {}),
        ...(engine === "offline" && format === "standard" && upgradeRemoval ? { upgradeRemoval: true } : {}),
        ...currentDeck,
        seedPolicy: deriveSeedPolicy(),
        speed: effectiveSpeed || undefined,
        spellRatio: effectiveSpellRatio || undefined,
        keywordFocus: effectiveKeywordFocus.length ? effectiveKeywordFocus : undefined,
        tribalSupport: effectiveKeywordFocus.includes("Tribal Support") && effectiveTribalTribe
          ? { tribe: effectiveTribalTribe, mode: tribalMode }
          : undefined,
        maxCardPriceUsd: parsePositiveFloat(maxCardPrice),
        totalBudgetUsd: parsePositiveFloat(totalBudget),
        mainboardSize,
        maxMainboardSize: mainboardSize,
      secondaryArchetypes: blueprintSettings.secondaryArchetypes,
      landCountTarget: blueprintSettings.landCountTarget,
      curveTargets: blueprintSettings.curveTargets,
      targetAverageManaValue: blueprintSettings.targetAverageManaValue,
      roleTargetOverrides: blueprintSettings.roleTargetOverrides,
        variants: discoveryEnabled ? 3 : variants,
        optimizationIterations: iterations,
        aiIterations,
        aiPicksAsFinal: engine === "ai" && lockAIPicks,
        aiSequentialStepSize: engine === "ai" && aiSequentialMode ? aiSequentialStepSize : undefined,
        userContext: userContext.trim() || undefined,
        generateSideboard: getFormatRules(format).sideboardSize == null ? false : generateSideboard,
      };
      // One optional, batched pre-pass before the synchronous generator starts.
      // The lookup itself is cache-first and failure-safe; it contributes plain
      // data to scoring rather than causing network work inside the optimizer.
      if (format === "standard") {
        const comboContext = await buildComboSynergyContext(opts, allCards, { format }).catch(
          () => ({ verifiedCombos: [], report: null, candidateCount: 0 }),
        );
        if (!isCurrent()) return;
        opts.comboSynergyContext = { chains: [], verifiedCombos: comboContext.verifiedCombos };
      }

      if (engine === "ai") {
        // Capture exactly the options and card snapshot used for the AI attempt.
        // The user may explicitly reuse them for an offline build if AI fails.
        fallbackInput = { options: { ...opts, engine: "offline" }, allCards };
      }

      const capturedOptions = structuredClone(opts);
      let produced: GenerateResult[];

      if (engine === "ai") {
        const settings = loadAISettings();
        const provider = makeProvider(settings);
        if (!provider) {
          throw new Error("AI engine selected but no provider configured. Open AI Settings.");
        }
        const providerReady = await provider.isReady();
        if (abortController.signal.aborted || abortRef.current !== abortController) return;
        if (!providerReady) throw new Error(`AI provider (${provider.label}) not ready. Open AI Settings.`);
        // AI mode produces a single result; ignore variants count.
        // When sequential seed-chain mode is enabled (and seeds are present)
        // we use the incremental builder instead of the one-shot path.
        // Only use sequential mode if seeds have NOT already filled the nonland
        // budget. When seeds meet or exceed the budget the while-loop inside
        // generateDeckAISequential never runs, so no AI call is ever made and
        // the output is indistinguishable from a pure offline run. Fall through
        // to regular generateDeckAI in that case so the AI is always consulted.
        const nonlandBudget = Math.round(mainboardSize * 0.60);
        const useSequential = aiSequentialMode
          && (opts.seedEntries ?? []).length > 0
          && seedNonlandCount < nonlandBudget;
        const aiCallConfig = {
          temperature,
          digestLimit,
          signal: abortController.signal,
          onToken: (chunk: string) => { if (isCurrent()) setStreamedText((s) => s + chunk); },
          onRaw: (r: string) => { if (isCurrent()) setRawResponse(r); },
          onPassStart: (pass: number, total: number) => {
            if (!isCurrent()) return;
            setCurrentPass({ pass, total });
            setStreamedText("");
          },
        };
        const aiResult = useSequential
          ? await generateDeckAISequential(opts, allCards, provider, aiCallConfig)
          : await generateDeckAI(opts, allCards, provider, aiCallConfig);
        if (abortController.signal.aborted || abortRef.current !== abortController) return;
        produced = [aiResult];
      } else {
        produced = (await generateDecksInWorker(opts, allCards, abortController.signal)).variants;
      }

      if (abortController.signal.aborted || abortRef.current !== abortController) return;

      for (const result of produced) {
        // The worker client checks that the chosen row is legal and respects
        // fixed colors/style. Only auto-colors can vary between alternatives.
        const chosen = result.diagnostics.discovery?.candidates.find((c) => c.chosen);
        const validationOptions = chosen && capturedOptions.discovery && !capturedOptions.discovery.fixedColors
          ? { ...capturedOptions, colors: [...chosen.colors] } : capturedOptions;
        resultOptionsRef.current.set(result, validationOptions);
      }
      applyToDeck(produced[0]);
      if (engine === "ai") {
        const aiResult = produced[0] as GenerateResult & { transcript?: AIChatTranscript };
        if (aiResult.transcript) setAiTranscript(aiResult.transcript);
        lastOptionsRef.current = capturedOptions;
      }
      setResults(produced);
      setActiveIdx(0);
      setUsedOfflineFallback(false);
      appLog.success("generator", `Built ${produced.length === 1 ? "a deck" : `${produced.length} deck options`} in ${((performance.now() - startedAt) / 1000).toFixed(1)}s and put the first one in your deck.`);
      const seedsForDelta = opts.focusEntries?.length ? mainEntries : opts.seedEntries ?? [];
      if (seedsForDelta.length > 0) {
        setDeckDelta(computeDeckDelta(seedsForDelta, produced[0].entries));
        const seedIds = seedsForDelta.filter((e) => e.board !== "side" && !e.card.typeLine.includes("Land")).map((e) => e.card.oracleId);
        if (seedIds.length > 0 && seedIds.length <= 20) rememberSeeds(useDeckStore.getState().activeDeckId, seedIds);
      }
      requestAnimationFrame(() => resultAnchorRef.current?.scrollIntoView?.({ behavior: "smooth", block: "center" }));
    } catch (e) {
      const cancelled = isAbortError(e) || abortController.signal.aborted;
      if (abortRef.current === abortController) {
        setError(cancelled ? "Generation cancelled." : e instanceof Error ? e.message : String(e));
        setOfflineFallback(cancelled ? null : fallbackInput);
        if (!cancelled) appLog.error("generator", "Deck generation failed.", e);
      }
    } finally {
      if (abortRef.current === abortController) {
        abortRef.current = null;
        setBusy(false);
      }
    }
  };

  const onUseOfflineFallback = async () => {
    if (!offlineFallback || busy) return;
    abortRef.current?.abort();
    const abortController = new AbortController();
    abortRef.current = abortController;
    setBusy(true);
    setError(null);
    try {
      const { options, allCards } = offlineFallback;
      const fallbackResults = (await generateDecksInWorker({ ...options, engine: "offline" }, allCards, abortController.signal)).variants;
      if (abortController.signal.aborted || abortRef.current !== abortController) return;
      if (fallbackResults.length === 0) throw new Error("Offline fallback did not produce any deck variants.");
      for (const result of fallbackResults) {
        resultOptionsRef.current.set(result, structuredClone(options));
        result.diagnostics.reasoning.unshift(
          "Explicit offline fallback selected after AI generation failed; this deck is not AI-authored."
        );
      }
      applyToDeck(fallbackResults[0]);
      setResults(fallbackResults);
      setActiveIdx(0);
      setAiTranscript(null);
      setChatHistory([]);
      setDeckDelta(null);
      setOfflineFallback(null);
      setUsedOfflineFallback(true);
      appLog.success("generator", "Built the deck with the offline engine instead.");
    } catch (e) {
      if (abortRef.current === abortController) setError(e instanceof Error ? e.message : String(e));
      appLog.error("generator", "Offline fallback failed.", e);
    } finally {
      if (abortRef.current === abortController) {
        abortRef.current = null;
        setBusy(false);
      }
    }
  };

  const onChatSend = async () => {
    const message = chatInput.trim();
    if (!message || !aiTranscript || !lastOptionsRef.current) return;
    abortRef.current?.abort();
    const abortController = new AbortController();
    abortRef.current = abortController;
    const isCurrent = () => !abortController.signal.aborted && abortRef.current === abortController;
    setBusy(true);
    setError(null);
    setOfflineFallback(null);
    setStreamedText("");
    setRawResponse(null);
    setDeckDelta(null);
    const prevEntries = results[activeIdx]?.entries ?? [];
    const refineOptions = structuredClone(lastOptionsRef.current);
    setChatHistory((h) => [...h, { role: "user", text: message }]);
    setChatInput("");
    let fallbackCards: CardRecord[] | null = null;
    try {
      const allCards = await db.cards.toArray();
      if (!isCurrent()) return;
      fallbackCards = allCards;
      const settings = loadAISettings();
      const provider = makeProvider(settings);
      if (!provider) throw new Error("AI provider not configured.");
      const refined = await refineDeckAI(
        refineOptions,
        allCards,
        provider,
        aiTranscript,
        message,
        {
          temperature,
          digestLimit,
          signal: abortController.signal,
          onToken: (chunk) => { if (isCurrent()) setStreamedText((s) => s + chunk); },
          onRaw: (r) => { if (isCurrent()) setRawResponse(r); },
          onPassStart: (pass, total) => {
            if (!isCurrent()) return;
            setCurrentPass({ pass, total });
            setStreamedText("");
          },
        }
      );
      if (abortController.signal.aborted || abortRef.current !== abortController) return;
      resultOptionsRef.current.set(refined, structuredClone(refineOptions));
      applyToDeck(refined);
      setResults([refined]);
      setActiveIdx(0);
      setUsedOfflineFallback(false);
      setAiTranscript(refined.transcript);
      setChatHistory((h) => [...h, { role: "assistant", text: `Updated deck (score ${refined.diagnostics.deckScore.toFixed(1)}).${refined.aiSummary ? " " + refined.aiSummary : ""}` }]);
      if (prevEntries.length > 0) {
        setDeckDelta(computeDeckDelta(prevEntries, refined.entries));
      }
    } catch (e) {
      const cancelled = isAbortError(e) || abortController.signal.aborted;
      if (abortRef.current === abortController) {
        setError(cancelled ? "AI refinement cancelled." : e instanceof Error ? e.message : String(e));
        if (!cancelled) appLog.error("generator", "AI refinement failed.", e);
        setOfflineFallback(
          cancelled || !fallbackCards || !lastOptionsRef.current
            ? null
            : { options: { ...refineOptions, engine: "offline" }, allCards: fallbackCards }
        );
      }
    } finally {
      if (abortRef.current === abortController) {
        abortRef.current = null;
        setBusy(false);
      }
    }
  };

  const onCancel = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setBusy(false);
    setOfflineFallback(null);
    setError("Generation cancelled.");
    appLog.info("generator", "Generation cancelled.");
  };

  const applyToDeck = (result: GenerateResult, keepPrevious = false) => {
    const capturedOptions = resultOptionsRef.current.get(result);
    if (!capturedOptions) throw new Error("Cannot apply a result without its captured generation options.");
    const checked = validateGenerationResult(result.entries, capturedOptions);
    if (!checked.legal) throw new Error([
      ...checked.violations.map((v) => `${v.rule}: ${v.message}`), ...(result.warnings ?? []),
    ].join(" "));
    if (capturedOptions.discovery && capturedOptions.totalBudgetUsd != null) {
      const knownCost = result.entries.reduce((sum, e) => sum + (e.card.priceUsd ?? 0) * e.quantity, 0);
      if (!Number.isFinite(knownCost) || knownCost > capturedOptions.totalBudgetUsd + 1e-6) {
        throw new Error("Known card costs exceed the requested total budget.");
      }
    }
    // Build a rich deck name from the generated result — tribe, theme, archetype, format.
    const tmpDeck = {
      name: "",
      mainboard: result.entries.filter((e) => e.board === "main").map((e) => ({ quantity: e.quantity, card: e.card })),
      sideboard: result.entries.filter((e) => e.board === "side").map((e) => ({ quantity: e.quantity, card: e.card })),
    };
    // Map top synergy axis → display theme for the name (e.g. "spellslinger" → "Spellslinger")
    const AXIS_THEME: Record<string, string> = {
      spellslinger: "Spellslinger", graveyard: "Graveyard", reanimator: "Reanimator",
      tokens: "Tokens", sacrifice: "Aristocrats", lifegain: "Lifegain",
      artifacts: "Artifacts", enchantress: "Enchantress", blink: "Blink",
      counters: "Counters", mill: "Mill", discard: "Discard", ramp: "Ramp",
      burn: "Burn", landfall: "Landfall", domain: "Domain", etb: "ETB",
    };
    const topAxis = result.diagnostics.primaryAxes[0];
    const theme = topAxis ? AXIS_THEME[topAxis] : undefined;
    const resultFormat = capturedOptions.format ?? "standard";
    const formatLabel = getFormatRules(resultFormat).label;
    // Keep a name the user typed; only replace the placeholder or an earlier generated name.
    const currentName = useDeckStore.getState().deckName.trim();
    const autoNamed = !currentName || currentName === "New Deck" || /^\[[A-Za-z0-9]+\] /.test(currentName);
    const deckName = autoNamed ? generateDeckName(tmpDeck, { archetype: result.archetype, theme, format: formatLabel }) : undefined;
    const validation = applyGeneratedDeck(result.entries, resultFormat, deckName, { keepPrevious });
    if (!validation.legal) throw new Error([
      ...validation.violations.map((v) => `${v.rule}: ${v.message}`), ...(result.warnings ?? []),
    ].join(" "));
  };

  const switchVariant = (i: number) => {
    if (i === activeIdx || !results[i]) return;
    try {
      applyToDeck(results[i], true);
      setActiveIdx(i);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const active = results[activeIdx];
  const discovery = active?.diagnostics.discovery;
  const search = active?.diagnostics.fitnessSearch;

  // Seed count for sequential preview
  const seedNonlandCount = useMemo(() => {
    if (currentDeckMode === "off") return 0;
    const nonland = mainEntries.filter((e) => e.board === "main" && !e.card.typeLine.includes("Land"));
    return nonland.reduce((s, e) => s + e.quantity, 0);
  }, [currentDeckMode, mainEntries]);

  const advancedSummary = [
    engine === "ai" ? "AI feed" : "Offline",
    discoveryEnabled ? "strategy search" : variants > 1 && engine === "offline" ? `${variants} variants` : null,
    maxCardPrice || totalBudget ? "budget set" : "no budget",
  ].filter(Boolean).join(" · ");

  const groupSummary = {
    format: [
      ENVIRONMENTS.find((env) => env.id === playEnvironment)?.label ?? playEnvironment,
      `${mainboardSize} cards`,
      generateSideboard ? `+${formatRules.sideboardSize ?? 15} sideboard` : null,
    ].filter(Boolean).join(" · "),
    strategy: [
      speed ? `${speed} speed` : null,
      spellRatio || null,
      keywordFocus.length + themes.length > 0 ? `${keywordFocus.length + themes.length} package${keywordFocus.length + themes.length === 1 ? "" : "s"}` : null,
    ].filter(Boolean).join(" · "),
    budget: maxCardPrice || totalBudget
      ? [maxCardPrice ? `≤ $${maxCardPrice} a card` : null, totalBudget
          ? discoveryEnabled ? `≤ $${totalBudget} in known prices` : `about $${totalBudget} total`
          : null].filter(Boolean).join(" · ")
      : "No limit",
    engine: engine === "ai"
      ? `AI feed · temperature ${temperature.toFixed(2)}`
      : discoveryEnabled ? "Offline · up to 3 ranked lists" : `Offline · ${variants} variant${variants === 1 ? "" : "s"} · ${iterations} refinement steps`,
  };

  return (
    <div className="space-y-5 text-sm text-ink">
      {/* ── Guided form: format → colors → play style → current deck → More options → Generate ── */}
      <section aria-labelledby="gen-step-format" className="space-y-2">
        <StepHeading n={1} id="gen-step-format" aside={groupSummary.format}>Choose a format</StepHeading>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
          <label className="block">
            <span className="sr-only">Format</span>
            <select
              value={format}
              onChange={(e) => onFormatChange(e.target.value as ConstructedFormat)}
              className="field w-full min-h-[40px] text-sm"
              data-testid="gen-format"
            >
              {CONSTRUCTED_FORMATS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
            </select>
          </label>
          <div role="radiogroup" aria-label="How you play" className="grid grid-cols-3 gap-1.5">
            {ENVIRONMENTS.map((env) => {
              const on = playEnvironment === env.id;
              return (
                <button key={env.id} type="button" role="radio" aria-checked={on} title={env.title}
                  onClick={() => onEnvironmentChange(env.id)}
                  className={`choice min-h-[40px] px-3 text-sm ${on ? "choice-on" : ""}`}>
                  {env.label}
                </button>
              );
            })}
          </div>
        </div>
        <p className="text-xs text-ink-muted">
          {ENVIRONMENTS.find((env) => env.id === playEnvironment)?.blurb}{" "}
          {formatRules.sideboardSize == null
            ? `${formatRules.label} has no sideboard.`
            : generateSideboard ? `Builds a ${formatRules.sideboardSize}-card sideboard.` : "No sideboard."}
        </p>
        {formatRules.minMainboardSize !== formatRules.maxMainboardSize && (
          <label className="flex items-center gap-2 text-xs text-ink-muted">
            Deck size
            <input
              type="number" min={formatRules.minMainboardSize} max={formatRules.maxMainboardSize} step={1}
              aria-label="Deck size"
              value={mainboardSize}
              onChange={(e) => setMainboardSize(clampInteger(Number(e.target.value), formatRules.minMainboardSize, formatRules.maxMainboardSize, formatRules.defaultMainboardSize))}
              className="field w-20 py-1 text-sm"
            />
            <span className="text-ink-subtle">({formatRules.label} minimum {formatRules.minMainboardSize})</span>
          </label>
        )}
      </section>

      <section aria-labelledby="gen-step-colors" className="space-y-2">
        <StepHeading n={2} id="gen-step-colors" aside={colorSummary}>Choose your colors</StepHeading>
        {engine === "offline" && (
          <div className="space-y-1 rounded-lg border border-line bg-abyss-2/60 px-3 py-2">
            <label className="flex min-h-9 items-center gap-2 font-medium">
              <input type="checkbox" data-testid="discover-strategies" checked={discover}
                onChange={(e) => setDiscover(e.target.checked)} />
              Discover strategies
            </label>
            <p className="text-xs text-ink-muted">
              Turn on discovery to explore colors, or pick colors to restrict the search. Pins and build-around rules still apply.
            </p>
            {discoveryEnabled && (
              <>
                <label className="flex min-h-9 items-center gap-2 text-xs">
                  <input type="checkbox" checked={fixedArchetype} data-testid="lock-discovery-archetype"
                    onChange={(e) => setFixedArchetype(e.target.checked)} />
                  Only search {archetype}
                </label>
                <p className="text-xs text-ink-muted">
                  {fixedArchetype ? "Keep the play style below." : "Compare across seven play styles."}{" "}
                  Up to {DISCOVERY_LIMITS.maxCandidates} strategies and 3 refinements. The {DISCOVERY_LIMITS.maxMs / 1000}-second limit is checked between builds.
                </p>
              </>
            )}
            {format === "standard" && (
              <label className="flex min-h-9 items-center gap-2 text-xs">
                <input type="checkbox" checked={searchPackages} data-testid="search-packages"
                  onChange={(e) => setSearchPackages(e.target.checked)} />
                Try card packages together (score up to 12 moves per refined list)
              </label>
            )}
            {format === "standard" && (
              <label className="flex min-h-9 items-center gap-2 text-xs">
                <input type="checkbox" checked={upgradeRemoval} data-testid="upgrade-removal"
                  onChange={(e) => setUpgradeRemoval(e.target.checked)} />
                Swap weak removal for cheaper removal (not shown to win more in simulated games)
              </label>
            )}
          </div>
        )}
        <div role="group" aria-labelledby="gen-step-colors" className="grid grid-cols-3 gap-1.5">
          {COLORS.map((c) => {
            const on = colors.includes(c.code);
            return (
              <button
                key={c.code}
                type="button"
                onClick={() => toggleColor(c.code)}
                aria-pressed={on}
                aria-describedby={colorProblem ? "gen-color-message" : undefined}
                className={`choice flex min-h-[40px] items-center gap-2 px-2.5 text-sm ${on ? "choice-on" : ""}`}
              >
                <ManaPip color={c.code} size={20} />
                {COLOR_NAMES[c.code]}
              </button>
            );
          })}
          <button
            type="button"
            onClick={toggleColorless}
            aria-pressed={colorlessOnly}
            title="Build only from colorless cards (artifacts, Eldrazi, colorless lands)"
            className={`choice flex min-h-[40px] items-center gap-2 px-2.5 text-sm ${colorlessOnly ? "choice-on" : ""}`}
          >
            <ManaPip color="C" size={20} />
            Colorless
          </button>
        </div>
        {colorProblem ? (
          <p id="gen-color-message" role={colorAttempted ? "alert" : undefined}
            className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${colorAttempted ? "border-danger/60 bg-danger/10 text-danger-ink" : "border-line bg-abyss-2/60 text-ink-muted"}`}>
            <IconAlert size={14} className="mt-0.5 shrink-0" />
            Pick at least one color. Choose &ldquo;Colorless&rdquo; if you really want a colorless deck.
          </p>
        ) : !discoveryEnabled && colors.length === 0 && !colorlessOnly && detectedDeckColors.length > 0 ? (
          <p className="text-xs text-ink-muted">No colors picked, so the Forge will use your deck&apos;s colors: {detectedDeckColors.map((c) => COLOR_NAMES[c]).join(" + ")}.</p>
        ) : null}
      </section>

      <section aria-labelledby="gen-step-style" className="space-y-2">
        <StepHeading n={3} id="gen-step-style" aside={groupSummary.strategy}>Pick a play style</StepHeading>
        {discoveryEnabled && !fixedArchetype && (
          <p className="text-xs text-ink-muted">Searching across styles. Pick one below to restrict discovery.</p>
        )}
        <div role="radiogroup" aria-labelledby="gen-step-style" className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
          {ARCHETYPES.map((a, i) => {
            const on = archetype === a && (!discoveryEnabled || fixedArchetype);
            return (
              <button
                key={a}
                type="button"
                role="radio"
                aria-checked={on}
                tabIndex={archetype === a ? 0 : -1}
                onClick={() => { setArchetype(a); setFixedArchetype(true); }}
                onKeyDown={(e) => {
                  const d = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
                  if (!d) return;
                  e.preventDefault();
                  const next = ARCHETYPES[(i + d + ARCHETYPES.length) % ARCHETYPES.length];
                  setArchetype(next);
                  setFixedArchetype(true);
                  (e.currentTarget.parentElement?.querySelector(`[data-style="${next}"]`) as HTMLElement | null)?.focus();
                }}
                data-style={a}
                className={`choice min-h-[52px] px-3 py-2 ${on ? "choice-on" : ""}`}
              >
                <span className={`block text-sm font-semibold ${on ? "text-gold" : "text-ink"}`}>{a}</span>
                <span className="mt-0.5 block text-xs leading-snug text-ink-muted">{ARCHETYPE_BLURBS[a]}</span>
              </button>
            );
          })}
        </div>
        <details className="group/refine rounded-lg border border-line bg-surface-1/30" data-testid="refine-style">
          <summary className="flex min-h-[40px] cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm marker:hidden [&::-webkit-details-marker]:hidden">
            <IconChevron size={12} className="shrink-0 text-ink-subtle transition-transform group-open/refine:rotate-90" />
            <span className="whitespace-nowrap font-medium text-ink">Refine this style</span>
            <span className="ml-auto truncate text-xs text-ink-subtle">{groupSummary.strategy || "speed, spell mix, packages"}</span>
          </summary>
          <div className="space-y-3 border-t border-line p-3">
        {/* Tuning row */}
        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-ink-muted">Speed</label>
            <select
              value={speed}
              onChange={(e) => setSpeed(e.target.value as SpeedProfile | "")}
              className="w-full rounded-md border border-line-strong bg-surface-1 px-2 py-1.5 text-xs"
            >
              <option value="">(archetype default)</option>
              <option value="fast">Fast (T1–T3)</option>
              <option value="midrange">Midrange (T3–T5)</option>
              <option value="slow">Slow (T6+)</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-ink-muted">Spell ratio</label>
            <select
              value={spellRatio}
              onChange={(e) => setSpellRatio(e.target.value as SpellRatio | "")}
              className="w-full rounded-md border border-line-strong bg-surface-1 px-2 py-1.5 text-xs"
            >
              <option value="">(balanced)</option>
              <option value="creature-heavy">Creature-heavy</option>
              <option value="balanced">Balanced</option>
              <option value="spell-heavy">Spell-heavy</option>
            </select>
          </div>
        </div>

        {/* Strategy direction — keyword focuses + unique themes */}
        <div>
          <div className="mb-1 text-xs font-medium text-ink-muted">Strategy packages</div>
          <div className="space-y-2 rounded-lg border border-line bg-abyss/30 p-2">
            {/* Per-mechanic keyword focuses */}
            {ARCHITECTURE_GROUPS.map((group) => ({ ...group, items: group.items.filter(({ focus }) => showAllFocus || styleFocus.includes(focus) || keywordFocus.includes(focus)) }))
              .filter((group) => group.items.length > 0).map((group) => (
              <div key={group.title}>
                <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-ink-subtle">{group.title}</div>
                <div className="grid gap-1 sm:grid-cols-2">
                  {group.items.map(({ focus, description }) => {
                    const on = keywordFocus.includes(focus);
                    return (
                      <button
                        key={focus}
                        type="button"
                        aria-pressed={on}
                        onClick={() => toggleKeyword(focus)}
                        className={`rounded-md border p-2 text-left text-xs ${
                          on
                            ? "border-gold bg-gold/20 text-flame-light"
                            : "border-line bg-surface-1 text-ink-muted hover:bg-surface-2"
                        }`}
                      >
                        <span className="block font-medium">{focus}</span>
                        <span className="mt-0.5 block text-[11px] leading-snug text-ink-subtle">{description}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
            {/* Additional themes not covered by keyword focuses above */}
            {UNIQUE_THEMES.length > 0 && (showAllFocus || themes.length > 0) && (
              <div>
                <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-ink-subtle">Additional themes</div>
                <div className="flex flex-wrap gap-1">
                  {UNIQUE_THEMES.filter((t) => showAllFocus || themes.includes(t.id)).map((t) => {
                    const on = themes.includes(t.id);
                    return (
                      <button
                        key={t.id}
                        onClick={() => toggleTheme(t.id)}
                        aria-pressed={on}
                        title={t.description}
                        className={`rounded-full border px-2 py-0.5 text-xs ${
                          on
                            ? "border-rose/40 bg-rose/20 text-rose"
                            : "border-line-strong bg-surface-1 text-ink-muted hover:bg-surface-2"
                        }`}
                      >
                        {t.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
          <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-ink-subtle">
            <span>{showAllFocus ? "All strategy packages." : `Packages that suit ${archetype}, plus any you picked. Picks change which cards score highest.`}{keywordFocus.length + themes.length > 0 && <strong className="ml-1 font-semibold text-ink-muted">{keywordFocus.length + themes.length} picked.</strong>}</span>
            <button type="button" className="shrink-0 text-flame hover:text-flame-light" onClick={() => setShowAllFocus((v) => !v)} data-testid="focus-show-all">
              {showAllFocus ? "Show suggested only" : `Show all ${ARCHITECTURE_GROUPS.reduce((n, g) => n + g.items.length, 0) + UNIQUE_THEMES.length}`}
            </button>
          </div>
          {keywordFocus.includes("Tribal Support") && (
            <div className="mt-2 rounded-lg border border-rose/70 bg-rose/10 p-3">
              <div className="mb-2 text-xs font-medium text-rose">Tribal Support settings</div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-[11px] text-ink-subtle">Chosen tribe</label>
                  <input
                    list="tribe-options"
                    value={tribalTribe}
                    onChange={(e) => setTribalTribe(e.target.value)}
                    className="w-full rounded-md border border-line-strong bg-surface-1 px-2 py-1.5 text-xs"
                    placeholder="Human, Vampire, Zombie…"
                  />
                  <datalist id="tribe-options">
                    {liveTribes.map((tribe) => <option key={tribe} value={tribe} />)}
                  </datalist>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-ink-subtle">Mode</label>
                  <select
                    value={tribalMode}
                    onChange={(e) => setTribalMode(e.target.value as TribalSupportMode)}
                    className="w-full rounded-md border border-line-strong bg-surface-1 px-2 py-1.5 text-xs"
                  >
                    <option value="recommended">Recommended</option>
                    <option value="exclusive">Exclusive</option>
                  </select>
                </div>
              </div>
              <p className="mt-2 text-[11px] leading-snug text-ink-subtle">
                <strong className="text-ink-muted">Recommended</strong> boosts the chosen tribe and tribal payoffs while allowing strong staples. <strong className="text-ink-muted">Exclusive</strong> restricts nonland candidates toward tribe cards/references, but keeps essential interaction and support so the deck remains playable.
              </p>
              {tribesFromDB && (
                <p className="mt-1 text-[10px] text-ink-subtle">Tribe list populated from your card database ({liveTribes.length} types).</p>
              )}
            </div>
          )}
        </div>
          </div>
        </details>
      </section>

      {hasDeckCards && (
        <section aria-labelledby="gen-step-deck" className="space-y-2">
          <StepHeading n={4} id="gen-step-deck" aside={currentDeckSummary ? `${currentDeckSummary.allTotal} cards in your deck` : undefined}>Cards already in your deck</StepHeading>
          <div role="radiogroup" aria-labelledby="gen-step-deck" className="grid grid-cols-1 gap-1.5">
            {DECK_MODES.map((m) => {
              const on = currentDeckMode === m.id;
              return (
                <button key={m.id} type="button" role="radio" aria-checked={on} onClick={() => setCurrentDeckMode(m.id)}
                  className={`choice flex min-h-[44px] items-start gap-3 px-3 py-2 ${on ? "choice-on" : ""}`}>
                  <span className={`mt-1 h-3.5 w-3.5 shrink-0 rounded-full border-2 ${on ? "border-gold bg-gold" : "border-line-strong"}`} aria-hidden="true" />
                  <span>
                    <span className={`block text-sm font-semibold ${on ? "text-gold" : "text-ink"}`}>{m.label}</span>
                    <span className="block text-xs leading-snug text-ink-muted">{m.blurb}</span>
                  </span>
                </button>
              );
            })}
          </div>
          <div className="flex items-center justify-between gap-3 rounded-lg border border-line bg-surface-1/30 px-3 py-2 text-xs">
            <p className="leading-snug text-ink-muted">
              Not sure what to pick above? Read your cards and fill in colors, play style and strategy packages.
              {analysisSummary && <span className="mt-1 block text-ink-subtle">{analysisSummary}</span>}
            </p>
            <button type="button" onClick={analyzeCurrentDeck} className="btn-secondary shrink-0 px-3 py-1.5 text-xs" data-testid="match-my-deck">
              Match my deck
            </button>
          </div>
          {currentDeckMode === "focus" && (
            <label className="block text-sm font-medium text-ink">
              Unpinned card quantities
              <select className="field mt-1 min-h-[40px] w-full text-sm" value={focusQuantity}
                onChange={e => setFocusQuantity(e.target.value as NonNullable<FocusEntry["quantityMode"]>)}>
                <option value="auto">Names only: choose counts, at least one of each</option>
                <option value="minimum">Minimum: keep my counts or add copies</option>
                <option value="exact">Exact: keep my counts unchanged</option>
              </select>
            </label>
          )}
          {(currentDeckMode === "seeds" || currentDeckMode === "keep") && (
            <details className="group/seed rounded-lg border border-line bg-surface-1/30 text-xs" data-testid="seed-controls">
              <summary className="flex min-h-[40px] cursor-pointer list-none items-center gap-2 px-3 py-2 marker:hidden [&::-webkit-details-marker]:hidden">
                <IconChevron size={12} className="shrink-0 text-ink-subtle transition-transform group-open/seed:rotate-90" />
                <span className="text-sm font-medium text-ink">How strictly to keep them</span>
                <span className="ml-auto truncate text-ink-subtle">
                  {seedFuzzSwaps > 0 ? `may replace the ${seedFuzzSwaps} weakest` : "every card locked"}{seedTopUpEnabled ? " · may add copies" : ""}
                </span>
              </summary>
              <div className="space-y-3 border-t border-line p-3">

              {/* ── Fuzz ── */}
              <div>
                <label className="mb-1 block text-[11px] text-ink-muted">
                  Allow replacing up to{" "}
                  <span className="font-medium text-ink">{seedFuzzSwaps}</span>
                  {" "}of your weakest cop{seedFuzzSwaps === 1 ? "y" : "ies"}
                </label>
                <input
                  type="range" min={0} max={20} step={1}
                  value={seedFuzzSwaps}
                  onChange={(e) => setSeedFuzzSwaps(Number(e.target.value))}
                  className="w-full accent-gold"
                />
                <p className="mt-0.5 text-[11px] leading-snug text-ink-subtle">
                  At 0 every card you have stays. Raising it lets the Forge swap your lowest-scoring copies
                  for better picks, while still preferring to keep them.
                </p>
              </div>

              {/* ── Seed quantity: locked vs. top-up floor ── */}
              <div className="rounded-md border border-line bg-surface-1/40 p-2">
                <label className="flex items-start gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={seedTopUpEnabled}
                    onChange={(e) => setSeedTopUpEnabled(e.target.checked)}
                    className="mt-0.5 accent-gold"
                  />
                  <span>
                    Let seeds gain extra copies (strong preference)
                    <span className="mt-0.5 block text-[11px] leading-snug text-ink-subtle">
                      Off (default): each seed is locked to exactly the quantity it was imported with —
                      a 1-of seed stays a 1-of. On: the imported quantity becomes a floor, and the
                      optimizer may add more copies of a seed (up to its recommended count and the
                      format's legal max) when doing so scores better, funded by trading away weaker
                      unlocked cards. Seeds never lose copies either way.
                    </span>
                  </span>
                </label>
              </div>

              {/* ── Sequential seed-chain (AI only) ── */}
              {engine === "ai" && (
                <div className="rounded-md border border-line bg-surface-1/40 p-2">
                  <label className="flex items-start gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={aiSequentialMode}
                      onChange={(e) => setAiSequentialMode(e.target.checked)}
                      className="mt-0.5 accent-gold"
                    />
                    <span>
                      <span className="font-medium text-ink">Sequential seed-chain</span>
                      <span className="mt-0.5 block text-[11px] leading-snug text-ink-subtle">
                        Instead of one-shot generation, the AI builds the deck incrementally — each step
                        it sees the current locked spine plus a re-scored candidate pool, proposes the next
                        batch of cards, and those become seeds for the next step. Continues until the
                        nonland budget is filled, then the offline optimizer adds lands and tunes.
                        <br /><span className="text-ink-subtle">Fuzz above applies after sequential completes — it relaxes the weakest N copies from the final spine before the offline pass.</span>
                      </span>
                    </span>
                  </label>
                  {aiSequentialMode && (
                    <div className="mt-2 space-y-2">
                      <div>
                        <label className="mb-1 block text-[11px] text-ink-subtle">
                          Cards per step — schedule
                        </label>
                        <input
                          type="text"
                          value={aiSequentialScheduleRaw}
                          onChange={(e) => setAiSequentialScheduleRaw(e.target.value)}
                          placeholder="e.g. 3, 5, 2  or just  4"
                          className="w-full rounded-md border border-line-strong bg-surface-1 px-2 py-1.5 text-xs font-mono"
                        />
                        <p className="mt-1 text-[11px] leading-snug text-ink-subtle">
                          Single number = uniform steps. Comma-separated = per-step schedule; last value repeats.
                          Each value 1–20. Keep step size smaller than the remaining budget — large steps
                          give the AI less context at each pass and produce less coherent synergy chains.
                        </p>
                      </div>
                      {/* Live step preview */}
                      <div className="rounded border border-line bg-abyss px-2 py-1.5">
                        <p className="mb-1 text-[10px] font-medium uppercase tracking-wider text-ink-subtle">Step preview</p>
                        {seedNonlandCount > 0 && (
                          <p className="mb-1 text-[10px] text-ink-subtle">
                            {seedNonlandCount} seed cards locked → AI fills {Math.max(0, Math.round(mainboardSize * 0.60) - seedNonlandCount)} remaining nonland slots
                          </p>
                        )}
                        <div className="flex flex-wrap gap-1">
                          {(() => {
                            const nonlandBudget = Math.round(mainboardSize * 0.60);
                            const startCount = Math.min(seedNonlandCount, nonlandBudget);
                            const steps: { step: number; size: number; cumulative: number }[] = [];
                            let cum = startCount;
                            let s = 0;
                            while (cum < nonlandBudget && s < 20) {
                              s++;
                              const size = aiStepSchedule[Math.min(s - 1, aiStepSchedule.length - 1)];
                              const actual = Math.min(size, nonlandBudget - cum);
                              cum += actual;
                              steps.push({ step: s, size: actual, cumulative: cum });
                            }
                            if (steps.length === 0) {
                              return <span className="text-[10px] text-ink-subtle">Seeds already fill the nonland budget — sequential has nothing to add. Reduce seed count or increase deck size.</span>;
                            }
                            return steps.map(({ step, size, cumulative }) => (
                              <span
                                key={step}
                                className="inline-flex items-center gap-0.5 rounded bg-surface-2 px-1.5 py-0.5 text-[10px] text-ink"
                              >
                                <span className="text-ink-subtle">S{step}</span>
                                <span className="font-medium text-flame">+{size}</span>
                                <span className="text-ink-subtle">→{cumulative}</span>
                              </span>
                            ));
                          })()}
                        </div>
                        <p className="mt-1 text-[10px] text-ink-subtle">
                          S = step · +N = cards added · →N = cumulative nonland locked
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              )}
              </div>
            </details>
          )}
        </section>
      )}

      {/* ── Rarely needed: budget and engine tuning ── */}
      <details className="group rounded-xl border border-line bg-abyss-2/50" data-testid="more-options">
        <summary className="flex min-h-[44px] cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm marker:hidden [&::-webkit-details-marker]:hidden">
          <IconChevron size={14} className="shrink-0 text-ink-subtle transition-transform group-open:rotate-90" />
          <span className="font-medium text-ink">More options</span>
          <span className="ml-auto truncate text-xs text-ink-subtle" title={advancedSummary}>{advancedSummary}</span>
        </summary>
        <div className="space-y-2 border-t border-line p-3">
        <OptionGroup id="budget" title="Budget" summary={groupSummary.budget}>
        {/* Budget */}
        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-ink-muted">Max $/card</label>
            <input
              type="number" min={0} step="0.01"
              value={maxCardPrice}
              onChange={(e) => setMaxCardPrice(e.target.value)}
              placeholder="—"
              className="w-full rounded-md border border-line-strong bg-surface-1 px-2 py-1.5 text-xs"
            />
          </div>
          <div>
            <label htmlFor="gen-total-budget" className="mb-1 block text-xs font-medium text-ink-muted">
              {discoveryEnabled ? "Total budget $ (known-price cap)" : "Total budget $ (soft target)"}
            </label>
            <input
              id="gen-total-budget"
              type="number" min={0} step="1"
              value={totalBudget}
              onChange={(e) => setTotalBudget(e.target.value)}
              placeholder="—"
              className="w-full rounded-md border border-line-strong bg-surface-1 px-2 py-1.5 text-xs"
            />
            {discoveryEnabled && (
              <p className="mt-1 text-xs text-ink-muted">Discovery counts main deck and sideboard prices. Unpriced cards are excluded, so the actual cost may be higher.</p>
            )}
          </div>
        </div>
        </OptionGroup>
        <OptionGroup id="engine" title="Engine" summary={groupSummary.engine}>
        {/* Engine + AI settings */}
        <div className="rounded-lg border border-line bg-surface-1/40 p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-medium text-ink-muted">Engine</span>
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              className="text-xs text-flame hover:text-flame-light"
            >
              AI settings…
            </button>
          </div>
          <div role="radiogroup" className="flex gap-2">
            {(["offline", "ai"] as GenerationEngine[]).map((e) => (
              <button
                key={e}
                role="radio"
                aria-checked={engine === e}
                onClick={() => setEngine(e)}
                className={`flex-1 rounded-md border px-3 py-1.5 text-xs font-medium ${
                  engine === e
                    ? "border-gold bg-gold/20 text-flame-light"
                    : "border-line-strong bg-surface-1 text-ink-muted hover:bg-surface-2"
                }`}
              >
                {e === "offline" ? "Offline (research-weighted)" : "AI Feed"}
              </button>
            ))}
          </div>
        </div>

        {engine === "offline" && (
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-ink-muted">Variants</label>
              <select
                disabled={discoveryEnabled}
                value={discoveryEnabled ? 3 : variants}
                onChange={(e) => setVariants(Number(e.target.value))}
                className="w-full rounded-md border border-line-strong bg-surface-1 px-2 py-1.5 text-xs disabled:opacity-50"
              >
                <option value={1}>1</option>
                <option value={2}>2</option>
                <option value={3}>3</option>
              </select>
              <p className="mt-1 text-[11px] leading-snug text-ink-subtle">
                {discoveryEnabled ? "Discovery returns up to three distinct legal lists from one search." :
                  "1 = fastest single result. 2–3 = alternate seeded runs with more diversity, but slower."}
              </p>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-ink-muted">Iterations</label>
              <input
                type="number" min={0} max={2000} step={50}
                value={iterations}
                onChange={(e) => setIterations(Number(e.target.value))}
                className="w-full rounded-md border border-line-strong bg-surface-1 px-2 py-1.5 text-xs disabled:opacity-50"
              />
              <p className="mt-1 text-[11px] leading-snug text-ink-subtle">
                0 = greedy only. 100–300 = quick refinement. 500+ = deeper but slower and can overfit scoring.
              </p>
            </div>
          </div>
        )}
        <details className="group/bp rounded-lg border border-line bg-surface-1/30" data-testid="ai-plan">
          <summary className="flex min-h-[40px] cursor-pointer list-none items-center gap-2 px-3 py-2 text-xs marker:hidden [&::-webkit-details-marker]:hidden">
            <IconChevron size={12} className="shrink-0 text-ink-subtle transition-transform group-open/bp:rotate-90" />
            <span className="font-medium text-ink">AI deck plan</span>
            <span className="ml-auto text-ink-subtle">advice for either engine · needs AI settings</span>
          </summary>
          <div className="space-y-2 border-t border-line p-3">
          <InputCardAnalysisPanel entries={mainEntries} pins={pins} format={format} mainboardSize={mainboardSize} colors={colors}
            maxCardPriceUsd={parsePositiveFloat(maxCardPrice)} totalBudgetUsd={parsePositiveFloat(totalBudget)}
            onApply={applyBlueprintSettings} onOpenSettings={() => setDrawerOpen(true)} />
          {Object.keys(blueprintSettings).length > 0 && <div className="text-xs text-flame-light">
            Blueprint settings are SOFT targets; legality and locks win.
            <button className="ml-2 underline" onClick={() => setBlueprintSettings({})}>Clear blueprint settings</button>
          </div>}
          </div>
        </details>
        {engine === "ai" && (
          <div className="rounded-lg border border-line bg-surface-1/40 p-3 space-y-2">
            <div className="text-xs font-medium text-ink-muted">AI tuning</div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-[11px] text-ink-subtle">Temperature: {temperature.toFixed(2)}</label>
                <input
                  type="range" min={0} max={1} step={0.05}
                  value={temperature}
                  onChange={(e) => setTemperature(Number(e.target.value))}
                  className="w-full accent-gold"
                />
                <p className="mt-1 text-[11px] leading-snug text-ink-subtle">
                  Controls LLM randomness. 0.0–0.2 = nearly deterministic (best for repeatable, stapled lists). 0.3–0.5 = balanced creativity (recommended). 0.7+ = more brewing/variety but more invalid names, off-archetype picks, and JSON errors.
                </p>
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-ink-subtle">Digest size (pool lines)</label>
                <input
                  type="number" min={50} max={500} step={10}
                  value={digestLimit}
                  onChange={(e) => setDigestLimit(clampInteger(Number(e.target.value), 50, 500, DEFAULT_DIGEST_LIMIT))}
                  className="w-full rounded-md border border-line-strong bg-surface-1 px-2 py-1.5 text-xs"
                />
                <p className="mt-1 text-[11px] leading-snug text-ink-subtle">
                  How many top-scored nonland candidates are shown to the LLM. Smaller (80–120) = tighter, faster, more on-archetype but may miss niche tech. Larger (250–400) = broader selection at the cost of bigger prompt and slower response.
                </p>
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-ink-subtle">Auto-refine iterations</label>
                <input
                  type="number" min={1} max={4} step={1}
                  value={aiIterations}
                  onChange={(e) => setAiIterations(clampInteger(Number(e.target.value), 1, 4, 1))}
                  className="w-full rounded-md border border-line-strong bg-surface-1 px-2 py-1.5 text-xs"
                  disabled={aiSequentialMode}
                />
                <p className="mt-1 text-[11px] leading-snug text-ink-subtle">
                  1 = single shot. 2–4 = AI proposes, sees its score + weakest cards, then proposes swaps. Best-scoring pass is kept.
                  {aiSequentialMode && " (disabled in sequential mode)"}
                </p>
              </div>
            </div>
            {/* Sequential seed-chain moved to Seed controls above */}
            <div>
              <label className="mb-1 block text-[11px] text-ink-subtle">User context / instructions</label>
              <textarea
                value={userContext}
                onChange={(e) => setUserContext(e.target.value)}
                rows={4}
                placeholder="Example: Keep the deck close to my current shell, preserve mana rocks, improve removal, avoid expensive staples, tune for creature-heavy meta…"
                className="w-full resize-y rounded-md border border-line-strong bg-surface-1 px-2 py-1.5 text-xs"
              />
              <p className="mt-1 text-[11px] leading-snug text-ink-subtle">
                Sent directly to the LLM with the generated prompt. Use this for playstyle, meta notes, pet cards, cards to preserve, or constraints the controls do not capture.
              </p>
            </div>
            <label className="flex items-start gap-2 rounded-md border border-line bg-surface-1/60 p-2 text-xs">
              <input
                type="checkbox"
                checked={lockAIPicks}
                onChange={(e) => setLockAIPicks(e.target.checked)}
                className="mt-0.5 accent-gold"
              />
              <span>
                <span className="font-medium text-ink">Lock AI picks (spine)</span>
                <span className="mt-0.5 block text-[11px] leading-snug text-ink-subtle">
                  {lockAIPicks
                    ? "On (recommended): the AI's nonland picks and the quantities it requests are locked as the deck spine. The offline optimizer only gap-fills the remaining slots (lands, curve fill, removal) and never removes or reduces an AI pick."
                    : "Off: the AI's picks are treated as strong soft preferences. The offline optimizer is free to swap weaker AI choices for higher-scoring cards."}
                </span>
              </span>
            </label>
            <button
              onClick={onPreviewPrompt}
              className="w-full rounded-md border border-flame-deep bg-gold/10 px-3 py-1.5 text-xs text-flame-light hover:bg-gold/20"
            >
              Preview prompt
            </button>
          </div>
        )}
        </OptionGroup>
        </div>
      </details>

      <div className="space-y-2">
        <button
          type="button"
          onClick={onGenerate}
          disabled={busy}
          aria-describedby={colorProblem ? "gen-color-message" : undefined}
          className="btn-primary glimmer min-h-[44px] w-full text-base font-semibold"
        >
          {busy ? "Generating…" : "Generate Deck"}
        </button>
        {busy && (
          <button
            type="button"
            onClick={onCancel}
            className="btn-danger w-full"
          >
            Cancel generation
          </button>
        )}
      </div>

      {busy && (
        <div className="rounded-lg border border-line bg-abyss/60 p-2">
          <div className="mb-1 flex items-center justify-between text-[11px] font-medium text-ink-muted">
            <span>
              {engine === "ai"
                ? `${currentPass && currentPass.total > 1 ? `Pass ${currentPass.pass}/${currentPass.total} · ` : ""}${streamedText ? "Streaming tokens…" : "Waiting for first token…"}`
                : "Optimizing deck…"}
            </span>
            <span className="font-mono text-ink-subtle">
              {(elapsedMs / 1000).toFixed(1)}s
              {streamedText
                ? ` · ${streamedText.length} chars · ${elapsedMs > 0 ? Math.round((streamedText.length / elapsedMs) * 1000) : 0} c/s`
                : ""}
            </span>
          </div>
          {engine === "ai" && streamedText && (
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] text-ink">
              {streamedText}
            </pre>
          )}
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-danger/50 bg-danger/15 p-3 text-xs text-danger-ink">
          {error}
          {offlineFallback && (
            <div className="mt-3 border-t border-danger/70 pt-3">
              <p className="mb-2 text-danger-ink">
                The AI operation did not produce a deck. You can retry later or explicitly replace the current deck with an offline heuristic build instead.
              </p>
              <button
                onClick={onUseOfflineFallback}
                disabled={busy}
                className="rounded-md border border-ember bg-ember/15 px-3 py-1.5 font-medium text-ember-ink hover:bg-ember/15 disabled:cursor-not-allowed disabled:opacity-60"
              >
                Generate offline instead
              </button>
            </div>
          )}
        </div>
      )}


      <div ref={resultAnchorRef} />
      {previousVersion && results.length > 0 && !busy && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface-1/40 px-3 py-2 text-sm" data-testid="gen-undo">
          <p className="min-w-0 flex-1 text-ink-muted">The generated deck replaced your list of {previousVersion.entries.filter((e) => e.board === "main").reduce((n, e) => n + e.quantity, 0)} cards.</p>
          <button type="button" className="btn-secondary" onClick={() => { restorePreviousVersion(); setResults([]); setDeckDelta(null); }}>Undo: back to the deck before generating</button>
        </div>
      )}
      {deckDelta && (deckDelta.added.length > 0 || deckDelta.removed.length > 0) && (
        <details className="rounded-lg border border-line bg-surface-1/40 p-2 text-xs">
          <summary className="cursor-pointer text-ink-muted hover:text-ink">
            Deck delta:
            {deckDelta.added.length > 0 && <span className="ml-1 text-flame-light">+{deckDelta.added.reduce((s, e) => s + e.qty, 0)} added ({deckDelta.added.length} unique)</span>}
            {deckDelta.removed.length > 0 && <span className="ml-1 text-danger-ink">−{deckDelta.removed.reduce((s, e) => s + e.qty, 0)} removed ({deckDelta.removed.length} unique)</span>}
          </summary>
          <div className="mt-2 space-y-2">
            {deckDelta.added.length > 0 && (
              <div>
                <div className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-flame-light">Added</div>
                <div className="flex flex-wrap gap-1">
                  {deckDelta.added.map((e, i) => (
                    <span key={i} className="rounded bg-flame-deep/30 px-1.5 py-0.5 font-mono text-[11px] text-flame-light">+{e.qty}× {e.name}</span>
                  ))}
                </div>
              </div>
            )}
            {deckDelta.removed.length > 0 && (
              <div>
                <div className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-danger-ink">Removed</div>
                <div className="flex flex-wrap gap-1">
                  {deckDelta.removed.map((e, i) => (
                    <span key={i} className="rounded bg-danger/15 px-1.5 py-0.5 font-mono text-[11px] text-danger-ink">−{e.qty}× {e.name}</span>
                  ))}
                </div>
              </div>
            )}
          </div>
        </details>
      )}

      {discovery && (
        <section aria-label="Ranked strategies" className="space-y-2 rounded-lg border border-line bg-abyss-2/60 p-3 text-xs">
          <h3 className="text-sm font-semibold text-parchment">Ranked strategies</h3>
          <p className="text-ink-muted">
            {discovery.legal} legal out of {discovery.attempted} strategies. {discovery.refinements} refinements.{" "}
            {discovery.timedOut && "Time limit reached. Only completed builds are ranked. "}
            Model scores use {discovery.trials} shared shuffles{discovery.fieldSize ? ` and ${discovery.fieldSize} field profiles` : " without a field comparison"}.
            These are estimates, not win rates. {results.length > 1 && "Choose a list to apply it."}
          </p>
          {results.map((result, i) => {
            const strategy = result.diagnostics.discovery?.candidates.find((c) => c.chosen);
            if (!strategy) return null;
            return (
              <button key={i} type="button" aria-pressed={i === activeIdx} disabled={busy}
                onClick={() => switchVariant(i)}
                className={`choice flex min-h-11 w-full flex-wrap items-center justify-between gap-1 p-2 text-left ${i === activeIdx ? "choice-on" : ""}`}>
                <span>{i + 1}. {strategy.colors.map((c) => COLOR_NAMES[c]).join(" + ") || "Colorless"} {strategy.archetype}</span>
                <span className="tabular-nums">Model {strategy.fitness?.toFixed(3)}{strategy.packageSteps > 0 ? ` · ${strategy.packageSteps} package attempts` : ""}</span>
              </button>
            );
          })}
        </section>
      )}
      {search?.mode === "package" && (
        <p className="text-xs text-ink-muted">
          Package search: {search.packageEvaluated} of {search.packageAttempts} proposed packages scored.
          {" "}The model retained {search.accepted} total moves, including single swaps. This is not a playtest.
        </p>
      )}
      {!discovery && results.length > 1 && (
        <div className="flex gap-1.5">
          {results.map((r, i) => (
            <button
              key={i}
              onClick={() => switchVariant(i)}
              className={`flex-1 rounded-md border px-2 py-1 text-xs ${
                i === activeIdx
                  ? "border-gold bg-gold/20 text-flame-light"
                  : "border-line-strong bg-surface-1 text-ink-muted hover:bg-surface-2"
              }`}
            >
              Variant {i + 1} · {r.diagnostics.deckScore.toFixed(0)}
            </button>
          ))}
        </div>
      )}

      {active && (active.aiSummary || active.aiGamePlan) && (
        <div className="rounded-lg border border-flame-deep/70 bg-flame-deep/20 p-3 text-xs">
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-flame-light">LLM summary</div>
          {active.aiSummary && (
            <p className="text-ink leading-snug">{active.aiSummary}</p>
          )}
          {active.aiGamePlan && (
            <>
              <div className="mt-2 text-[11px] font-semibold uppercase tracking-wide text-flame-light">Game plan</div>
              <p className="text-ink leading-snug">{active.aiGamePlan}</p>
            </>
          )}
        </div>
      )}

      {active && (active.warnings?.length ?? 0) > 0 && (
        <div role="alert" className="rounded-lg border border-ember bg-ember/15 p-3 text-xs text-ember-ink">
          <strong>Generation warnings</strong>
          <ul>{active.warnings!.map((warning, i) => <li key={i}>{warning}</li>)}</ul>
        </div>
      )}

      {active && (active.verifiedCombos?.length ?? 0) > 0 && (
        <div className="rounded-lg border border-rose/60 bg-rose/10 p-3 text-xs text-ink">
          <strong>Combo packages (conditions unverified)</strong>
          <p className="mt-1 text-ink-muted">Card membership is not proof of executability; mana, zones, timing and other prerequisites are not checked.</p>
          {active.verifiedCombos!.map((combo) => (
            <div key={combo.id} className="mt-2 border-t border-rose/40 pt-2">
              <div>{combo.cardOracleIds.map((id, i) => `${combo.requiredQuantities?.[id] ?? 1}× ${combo.cardNames[i] ?? id}`).join(" + ")}</div>
              <div>{combo.explanation}</div>
              {combo.prerequisites && <div className="text-ember-ink">Conditions (unverified): {combo.prerequisites}</div>}
              <div className="text-ink-subtle">Source: {combo.source}</div>
            </div>
          ))}
        </div>
      )}

      {active && usedOfflineFallback && (
        <div className="rounded-lg border border-ember/70 bg-ember/15 p-3 text-xs text-ember-ink">
          <strong>Offline fallback — not AI-authored.</strong> This deck was generated by the offline heuristic after AI generation failed.
          {active.validation && (
            <div className="mt-1">
              Final deck validation: {active.validation.legal ? "passed" : `${active.validation.violations.length} issue(s)`}.
            </div>
          )}
        </div>
      )}

      {active && (
        <div className="rounded-lg border border-line bg-surface-1/50 p-3 text-xs">
          {/* ── Viability: structural + competitive tracks ──────────── */}
          {active.mythicViability && (
            <div className="mb-3">
              <MythicViabilityPanel
                report={active.mythicViability}
                tempoScore={active.tempoScore}
                cardAdvantageScore={active.cardAdvantageScore}
                comboChains={active.comboChains}
              />
            </div>
          )}
          {active.scenarioCoverage && (
            <div className="mb-3">
              <ScenarioCoveragePanel coverage={active.scenarioCoverage} />
            </div>
          )}
          {/* ── Synergy violations ──────────────────────────────────── */}
          {active.synergyViolations && active.synergyViolations.length > 0 && (
            <div className="mb-3 space-y-1">
              {active.synergyViolations.map((v, i) => (
                <div key={i} className={[
                  "flex items-start gap-1.5 rounded px-2 py-1 text-xs",
                  v.severity === "error" ? "bg-danger/15 text-danger-ink" : "bg-ember/15 text-ember-ink",
                ].join(" ")}>
                  <IconAlert size={14} className="mt-0.5 shrink-0" />
                  <span>
                    <strong>{v.description}</strong>
                    {" — "}
                    {v.sourceCount}/{v.requiredSources} sources
                    {v.payoffCards.length > 0 && (
                      <span className="ml-1 text-ink-muted">({v.payoffCards.slice(0, 3).join(", ")})</span>
                    )}
                  </span>
                </div>
              ))}
            </div>
          )}
          <div className="mb-2 grid grid-cols-2 gap-x-4 gap-y-1 text-ink">
            <div>Score: <strong className="text-flame-light">{active.diagnostics.deckScore.toFixed(1)}</strong></div>
            <div>Cards: {active.totalCards}</div>
            <div>Curve dev: {active.diagnostics.curveDeviation.toFixed(2)}</div>
            <div>Mana cov: {(active.diagnostics.manaBaseCoverage * 100).toFixed(0)}%</div>
            <div>Optimizer: {active.diagnostics.optimizerSteps} steps</div>
            <div>Seeded: {active.seededCards.length}</div>
            <div>Focused: {active.focusedCards.length}</div>
            <div>Card subtotal: {active.scoreBreakdown.totals.cardScoreSum.toFixed(1)}</div>
            <div>Penalties: -{(active.scoreBreakdown.totals.curvePenalty + active.scoreBreakdown.totals.manaPenalty).toFixed(1)}</div>
            <div className="col-span-2">
              Axes: {active.diagnostics.primaryAxes.length ? active.diagnostics.primaryAxes.join(", ") : "none"}
            </div>
          </div>
          <details className="mb-2">
            <summary className="cursor-pointer text-ink-muted hover:text-ink">Score breakdown</summary>
            <div className="mt-2 space-y-2">
              <div className="grid grid-cols-2 gap-2 text-[11px] text-ink-muted">
                <div className="rounded border border-line bg-abyss/60 p-2">
                  Card score subtotal: <strong className="text-flame-light">{active.scoreBreakdown.totals.cardScoreSum.toFixed(1)}</strong>
                </div>
                <div className="rounded border border-line bg-abyss/60 p-2">
                  Final score: <strong className="text-flame-light">{active.scoreBreakdown.totals.finalScore.toFixed(1)}</strong>
                </div>
                <div className="rounded border border-line bg-abyss/60 p-2">
                  Curve penalty: <strong className="text-danger-ink">-{active.scoreBreakdown.totals.curvePenalty.toFixed(1)}</strong>
                </div>
                <div className="rounded border border-line bg-abyss/60 p-2">
                  Mana penalty: <strong className="text-danger-ink">-{active.scoreBreakdown.totals.manaPenalty.toFixed(1)}</strong>
                </div>
                <div>Role profile penalty: -{active.scoreBreakdown.totals.profilePenalty.toFixed(1)}</div>
                <div>Redundancy: +{active.scoreBreakdown.totals.redundancyContribution.toFixed(1)}</div>
                <div>Combo package contribution: +{active.scoreBreakdown.totals.comboContribution.toFixed(1)}</div>
                <div>Meta performance: +{(active.scoreBreakdown.totals.metaPerformanceContribution ?? 0).toFixed(1)}</div>
                <div>Scenario consistency: +{(active.scoreBreakdown.totals.scenarioConsistencyContribution ?? 0).toFixed(1)}</div>
              </div>
              <div>
                <div className="mb-1 text-[11px] font-medium text-ink-subtle">Card breakdown — why each card scored what it did</div>
                <div className="space-y-1.5">
                  {buildCardBreakdowns(active.scoreBreakdown.cardScores, 12).map((b) => (
                    <div key={b.oracleId} className="rounded border border-line bg-abyss/60 p-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-ink">{b.quantity}× {b.name}</span>
                        <span className="text-flame-light">+{b.total.toFixed(1)} total · {b.perCopy.toFixed(1)} each</span>
                      </div>
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {b.factors.map((f) => (
                          <span
                            key={f.label}
                            className={[
                              "rounded px-1.5 py-0.5 text-[10px] leading-none",
                              f.sign === "positive"
                                ? "bg-flame-deep/60 text-flame-light"
                                : "bg-danger/15 text-danger-ink",
                            ].join(" ")}
                          >
                            {f.label}: {f.value >= 0 ? "+" : "−"}{Math.abs(f.value).toFixed(1)}
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </details>
          <details className="mb-2">
            <summary className="cursor-pointer text-ink-muted hover:text-ink">Why these cards?</summary>
            <div className="mt-2 space-y-2">
              {active.entries
                .filter((e) => e.board === "main" && !e.card.typeLine.includes("Land"))
                .map((entry) => (
                  <div key={entry.card.oracleId} className="rounded border border-line bg-abyss/60 p-2">
                    <div className="mb-1 font-medium text-ink">
                      {entry.quantity}× {entry.card.name}
                    </div>
                    <ul className="space-y-0.5 text-[11px] text-ink-subtle">
                      {(active.cardReasons[entry.card.oracleId] ?? ["Selected by optimizer scoring."])
                        .slice(0, 4)
                        .map((reason, i) => <li key={i}>• {reason}</li>)}
                    </ul>
                  </div>
                ))}
            </div>
          </details>
          {/* Card synergy — promoted to an always-visible card (was a buried <details>) */}
          <div className="mb-2 rounded-lg border border-flame-deep/50 bg-flame-deep/20 p-2.5">
            <div className="mb-1 flex items-center gap-2">
              <span className="text-sm font-medium text-flame-light">Card Synergy</span>
              {active.deckSynergyGraph && (
                <span className="text-[11px] text-ink-subtle">
                  {Math.round(active.deckSynergyGraph.weightedDensity * 100)}% weighted density
                </span>
              )}
            </div>
            {(() => {
              const pairs = active.deckSynergyGraph ? topSynergyPairs(active.deckSynergyGraph, 15) : [];
              if (pairs.length === 0) {
                return (
                  <p className="text-[11px] leading-snug text-ink-subtle">
                    {active.deckSynergyGraph
                      ? "This deck has no strong card-to-card synergy pairs detected."
                      : "No synergy graph available for this deck — try regenerating."}
                  </p>
                );
              }
              return (
                <div className="space-y-1">
                  <div className="mb-1 text-[11px] leading-snug text-ink-subtle">
                    Strongest card↔card relationships in the deck. Weight: mutual engine 1.0, source→payoff 0.8, shared axis 0.4.
                  </div>
                  {pairs.map((p) => (
                    <div
                      key={`${p.a}|${p.b}|${p.kind}|${p.axis}`}
                      className="flex items-center gap-2 rounded border border-line bg-abyss/60 p-2"
                    >
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: `rgba(45, 212, 191, ${0.25 + p.weight * 0.75})` }}
                        aria-hidden
                      />
                      <span className="flex-1 text-ink">
                        {p.a} <span className="text-ink-subtle">↔</span> {p.b}
                      </span>
                      <span className="shrink-0 text-[10px] text-ink-muted">{p.label}</span>
                    </div>
                  ))}
                </div>
              );
            })()}
          </div>
          <details>
            <summary className="cursor-pointer text-ink-muted hover:text-ink">Reasoning log</summary>
            <ul className="mt-2 space-y-0.5 font-mono text-[11px] text-ink-subtle">
              {active.diagnostics.reasoning.map((line, i) => <li key={i}>{line}</li>)}
            </ul>
          </details>
        </div>
      )}

      {rawResponse && active && (() => {
        const v = validateAIResponse(rawResponse, active);
        return (
          <details open className="rounded-lg border border-line bg-surface-1/40 p-2 text-xs">
            <summary className="cursor-pointer text-ink-muted hover:text-ink">
               AI validation: {v.ok ? <span className="text-flame-light">PASS</span> : <span className="text-ember-ink">{v.issues.length} issue{v.issues.length === 1 ? "" : "s"}</span>}
              {" · "}nonland core {v.requestedMain}{v.targetMain > 0 ? ` / target ${v.targetMain}` : ""} (resolved {v.resolvedMain})
              {v.requestedSide > 0 ? ` · side ${v.resolvedSide}/${v.requestedSide}` : ""}
            </summary>
            <div className="mt-2 space-y-1 text-[11px] text-ink-muted">
              {v.issues.length === 0 && <div className="text-flame-light">All requested cards resolved at the requested quantities.</div>}
              {v.issues.map((iss, i) => <div key={i}>• {iss}</div>)}
              {v.unresolvedNames.length > 0 && (
                <div>
                  <div className="mt-1 font-medium text-ink">Unresolved names ({v.unresolvedNames.length}):</div>
                  <div className="font-mono text-[11px] text-ink-subtle">{v.unresolvedNames.join(", ")}</div>
                </div>
              )}
              {v.cappedNames.length > 0 && (
                <div>
                  <div className="mt-1 font-medium text-ink">Quantity-capped ({v.cappedNames.length}):</div>
                  <div className="font-mono text-[11px] text-ink-subtle">{v.cappedNames.join(", ")}</div>
                </div>
              )}
            </div>
          </details>
        );
      })()}

      {rawResponse && (
        <details className="rounded-lg border border-line bg-surface-1/40 p-2 text-xs">
          <summary className="cursor-pointer text-ink-muted hover:text-ink">Raw AI response ({rawResponse.length} chars)</summary>
          <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] text-ink-muted">
            {rawResponse}
          </pre>
        </details>
      )}

      {engine === "ai" && aiTranscript && active && (
        <div className="rounded-lg border border-flame-deep/70 bg-flame-deep/10 p-3 text-xs space-y-2">
          <div className="flex items-center justify-between">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-flame-light">Chat with AI · refine deck</div>
            <span className="text-[10px] text-ink-subtle">{chatHistory.length} message{chatHistory.length === 1 ? "" : "s"}</span>
          </div>
          <p className="text-[11px] leading-snug text-ink-subtle">
            Comment on the deck (e.g. "swap in more removal", "cut the 5-drops", "add a wincon for control matchups") and the AI will regenerate using the full conversation context. The offline pipeline still rebuilds the mana base around the AI's picks.
          </p>
          {chatHistory.length > 0 && (
            <div className="max-h-64 space-y-1.5 overflow-auto rounded border border-line bg-abyss/60 p-2">
              {chatHistory.map((msg, i) => (
                <div
                  key={i}
                  className={`rounded p-1.5 text-[11px] leading-snug ${
                    msg.role === "user"
                      ? "border border-line-strong bg-surface-1 text-ink"
                      : "border border-flame-deep/60 bg-flame-deep/30 text-flame-light"
                  }`}
                >
                  <div className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide opacity-60">
                    {msg.role === "user" ? "You" : "AI"}
                  </div>
                  {msg.text}
                </div>
              ))}
            </div>
          )}
          <textarea
            value={chatInput}
            onChange={(e) => setChatInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !busy) {
                e.preventDefault();
                onChatSend();
              }
            }}
            placeholder="Feedback for the AI (Ctrl+Enter to send)…"
            rows={3}
            disabled={busy}
            className="w-full resize-y rounded-md border border-line-strong bg-surface-1 px-2 py-1.5 text-xs disabled:opacity-50"
          />
          <button
            onClick={onChatSend}
            disabled={busy || !chatInput.trim()}
            className="w-full rounded-md bg-gold px-3 py-1.5 text-xs font-medium text-on-accent hover:bg-gold-light disabled:cursor-not-allowed disabled:opacity-60"
          >
            {busy ? "Refining…" : "Send & Regenerate"}
          </button>
        </div>
      )}

      {drawerOpen && <AISettingsDrawer onClose={() => setDrawerOpen(false)} />}

      {previewPrompts && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-abyss/70 p-4"
          onClick={() => setPreviewPrompts(null)}
        >
          <div
            className="max-h-[90vh] w-full max-w-3xl overflow-auto rounded-lg border border-line-strong bg-abyss p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <div className="text-sm font-medium text-ink">Prompt preview (pool size: {previewPrompts.poolSize})</div>
              <div className="flex gap-2">
                <button
                  onClick={() => navigator.clipboard?.writeText(`SYSTEM:\n${previewPrompts.system}\n\nUSER:\n${previewPrompts.user}`)}
                  className="rounded-md border border-line-strong px-2 py-1 text-xs text-ink hover:bg-surface-2"
                >
                  Copy
                </button>
                <button
                  onClick={() => setPreviewPrompts(null)}
                  className="rounded-md border border-line-strong px-2 py-1 text-xs text-ink hover:bg-surface-2"
                >
                  Close
                </button>
              </div>
            </div>
            <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-ink-subtle">System</div>
            <pre className="mb-3 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded border border-line bg-surface-1 p-2 font-mono text-[11px] text-ink">
              {previewPrompts.system}
            </pre>
            <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-ink-subtle">User</div>
            <pre className="max-h-[50vh] overflow-auto whitespace-pre-wrap break-words rounded border border-line bg-surface-1 p-2 font-mono text-[11px] text-ink">
              {previewPrompts.user}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}

function computeDeckDelta(
  before: { card: { oracleId: string; name: string; typeLine: string }; quantity: number; board?: string }[],
  after: { card: { oracleId: string; name: string; typeLine: string }; quantity: number; board?: string }[]
): { added: { name: string; qty: number }[]; removed: { name: string; qty: number }[] } {
  const beforeNonland = before.filter((e) => !e.card.typeLine.includes("Land") && e.board !== "side");
  const afterNonland = after.filter((e) => !e.card.typeLine.includes("Land") && e.board !== "side");
  const beforeIds = new Map(beforeNonland.map((e) => [e.card.oracleId, e]));
  const afterIds = new Map(afterNonland.map((e) => [e.card.oracleId, e]));
  const removed = beforeNonland
    .filter((e) => !afterIds.has(e.card.oracleId))
    .map((e) => ({ name: e.card.name, qty: e.quantity }));
  const added = afterNonland
    .filter((e) => !beforeIds.has(e.card.oracleId))
    .map((e) => ({ name: e.card.name, qty: e.quantity }));
  return { added, removed };
}

interface AIValidation {
  ok: boolean;
  targetMain: number;
  requestedMain: number;
  resolvedMain: number;
  requestedSide: number;
  resolvedSide: number;
  unresolvedNames: string[];
  cappedNames: string[];
  issues: string[];
}

function validateAIResponse(raw: string, result: GenerateResult): AIValidation {
  const issues: string[] = [];
  const unresolvedNames: string[] = [];
  const cappedNames: string[] = [];
  let requestedMain = 0;
  let requestedSide = 0;
  let targetMain = 0;
  const requested: { name: string; qty: number; board: "main" | "side" }[] = [];

  const stripped = raw.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "").trim();
  type RawLine = { name?: string; quantity?: number; qty?: number };
  let parsed:
    | {
        main?: RawLine[];
        side?: RawLine[];
        mainboard?: RawLine[];
        sideboard?: RawLine[];
        target_main_count?: number;
      }
    | null = null;
  try {
    parsed = JSON.parse(stripped);
  } catch (err) {
    // Truncated/malformed JSON — salvage what we can and surface as a warning,
    // not a fatal error, so the user can still see resolved counts.
    const salvaged = salvageDeckJSON(stripped);
    if (salvaged.main.length === 0 && salvaged.side.length === 0) {
      return {
        ok: false,
        targetMain: 0,
        requestedMain: 0,
        resolvedMain: result.entries.filter((e) => e.board === "main").reduce((s, e) => s + e.quantity, 0),
        requestedSide: 0,
        resolvedSide: result.entries.filter((e) => e.board === "side").reduce((s, e) => s + e.quantity, 0),
        unresolvedNames: [],
        cappedNames: [],
        issues: [`Failed to parse AI JSON (${err instanceof Error ? err.message : String(err)}) and no entries were salvageable.`],
      };
    }
    parsed = { main: salvaged.main, side: salvaged.side };
    issues.push(`AI JSON was truncated/malformed (${err instanceof Error ? err.message : String(err)}); salvaged ${salvaged.main.length} main / ${salvaged.side.length} side entries via regex.`);
  }
  targetMain = result.entries
    .filter((e) => e.board === "main" && !e.card.typeLine.includes("Land"))
    .reduce((s, e) => s + e.quantity, 0);
  for (const e of parsed?.main ?? parsed?.mainboard ?? []) {
    const qty = Number(e.qty ?? e.quantity) || 0;
    requested.push({ name: String(e.name ?? ""), qty, board: "main" });
    requestedMain += qty;
  }
  for (const e of parsed?.side ?? parsed?.sideboard ?? []) {
    const qty = Number(e.qty ?? e.quantity) || 0;
    requested.push({ name: String(e.name ?? ""), qty, board: "side" });
    requestedSide += qty;
  }

  // Use fuzzy resolution: exact name → prefix → substring (matches resolver.ts) so
  // the validator agrees with what the generator actually built.
  const resolvedByExact = new Map<string, { qty: number; board: "main" | "side" }>();
  const resolvedList: { name: string; lower: string; qty: number; board: "main" | "side" }[] = [];
  for (const entry of result.entries) {
    const lower = entry.card.name.toLowerCase();
    const rec = { qty: entry.quantity, board: entry.board };
    resolvedByExact.set(`${entry.board}::${lower}`, rec);
    resolvedList.push({ name: entry.card.name, lower, qty: entry.quantity, board: entry.board });
  }
  const findResolved = (name: string, board: "main" | "side") => {
    const lower = name.trim()
      .replace(/[\u2018\u2019\u02BC]/g, "'")
      .replace(/[\u2013\u2014]/g, "-")
      .normalize("NFC")
      .toLowerCase();
    if (!lower) return undefined;
    const exact = resolvedByExact.get(`${board}::${lower}`);
    if (exact) return exact;
    const front = lower.split(/\s*\/\/\s*/)[0];
    const pre = resolvedList.find((r) => r.board === board && (r.lower.startsWith(lower) || (front && r.lower.startsWith(front))));
    if (pre) return { qty: pre.qty, board: pre.board };
    const sub = resolvedList.find((r) => r.board === board && r.lower.includes(lower));
    return sub ? { qty: sub.qty, board: sub.board } : undefined;
  };
  let resolvedMain = 0;
  let resolvedSide = 0;
  for (const r of requested) {
    const hit = findResolved(r.name, r.board);
    if (!hit) {
      if (r.name) unresolvedNames.push(`${r.qty}× ${r.name}`);
      continue;
    }
    if (r.board === "main") resolvedMain += Math.min(hit.qty, r.qty);
    else resolvedSide += Math.min(hit.qty, r.qty);
    if (hit.qty < r.qty) cappedNames.push(`${r.name} (${hit.qty}/${r.qty})`);
  }

  const minCore = Math.max(1, Math.floor(result.totalCards * 0.55));
  const maxCore = Math.max(minCore, Math.ceil(result.totalCards * 0.65));
  if (requestedMain > 0 && (requestedMain < minCore || requestedMain > maxCore)) {
    issues.push(`Requested nonland core total ${requestedMain} is outside expected ${minCore}-${maxCore}.`);
  }
  if (unresolvedNames.length > 0) issues.push(`${unresolvedNames.length} card name(s) not found in pool.`);
  if (cappedNames.length > 0) issues.push(`${cappedNames.length} card(s) built at fewer copies than AI requested (see below — may be format cap, CMC trim, or optimizer balance).`);
  const finalMain = result.entries.filter((e) => e.board === "main").reduce((s, e) => s + e.quantity, 0);
  if (finalMain !== result.totalCards) {
    issues.push(`Final mainboard size ${finalMain} ≠ generated total ${result.totalCards}.`);
  }

  return {
    ok: issues.length === 0,
    targetMain,
    requestedMain,
    resolvedMain,
    requestedSide,
    resolvedSide,
    unresolvedNames,
    cappedNames,
    issues,
  };
}

function parsePositiveFloat(s: string): number | undefined {
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function clampInteger(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function isAbortError(e: unknown): boolean {
  return e instanceof Error && (e.name === "AbortError" || e.name === "TimeoutError");
}

function detectDeckColors(entries: ReturnType<typeof useMainboardEntries>): ManaColor[] {
  const ordered: ManaColor[] = ["W", "U", "B", "R", "G"];
  // Two-pass hybrid-aware detection: read the raw manaCost string instead of
  // colorIdentityJson so hybrid symbols like {W/U} don't bleed extra colors
  // into a mono/dual deck that can already satisfy the cost with its own colors.
  const hard = new Set<ManaColor>();
  const hybridPairs: [ManaColor, ManaColor][] = [];

  for (const entry of entries) {
    // Skip lands — dual/utility lands must not widen the detected color identity.
    if (entry.card.typeLine.includes("Land")) continue;
    const cost = entry.card.manaCost ?? "";
    const symbols = cost.match(/\{[^}]+\}/g) ?? [];
    for (const sym of symbols) {
      const inner = sym.slice(1, -1); // strip { }
      if ((ordered as string[]).includes(inner)) {
        // Pure color pip: {W}, {U}, {B}, {R}, {G} → definite requirement
        hard.add(inner as ManaColor);
      } else if (inner.includes("/")) {
        // Hybrid or phyrexian symbol: {W/U}, {G/W}, {W/P}, etc.
        const parts = inner
          .split("/")
          .filter((p): p is ManaColor => (ordered as string[]).includes(p));
        if (parts.length === 2) hybridPairs.push([parts[0], parts[1]]);
        else if (parts.length === 1) hard.add(parts[0]); // phyrexian {W/P}
      }
    }
  }

  // Resolve hybrid pairs: if at least one side is already a hard color the
  // card can be cast in-color → do NOT introduce the other side.
  // If NEITHER side is a hard color (e.g. an all-hybrid Dimir deck of {U/B}
  // cards), include both so the archetype still resolves correctly.
  for (const [a, b] of hybridPairs) {
    if (!hard.has(a) && !hard.has(b)) {
      hard.add(a);
      hard.add(b);
    }
  }

  return ordered.filter((c) => hard.has(c));
}

function detectSpeed(nonlands: ReturnType<typeof useMainboardEntries>): SpeedProfile {
  const total = nonlands.reduce((sum, entry) => sum + entry.quantity, 0);
  if (total === 0) return "midrange";
  let cheap = 0;
  let fourPlus = 0;
  let fivePlus = 0;
  for (const entry of nonlands) {
    if (entry.card.cmc <= 2) cheap += entry.quantity;
    if (entry.card.cmc >= 4) fourPlus += entry.quantity;
    if (entry.card.cmc >= 5) fivePlus += entry.quantity;
  }
  const cheapShare = cheap / total;
  const fourPlusShare = fourPlus / total;
  const fivePlusShare = fivePlus / total;
  if (cheapShare >= 0.4 && fivePlusShare <= 0.15) return "fast";
  if (fivePlusShare >= 0.25 || (fourPlusShare >= 0.2 && cheapShare <= 0.25)) return "slow";
  return "midrange";
}

function detectSpellRatio(nonlands: ReturnType<typeof useMainboardEntries>): SpellRatio {
  const total = nonlands.reduce((sum, entry) => sum + entry.quantity, 0);
  const creatures = nonlands
    .filter((entry) => entry.card.typeLine.includes("Creature"))
    .reduce((sum, entry) => sum + entry.quantity, 0);
  const creatureShare = total > 0 ? creatures / total : 0.5;
  if (creatureShare >= 0.62) return "creature-heavy";
  if (creatureShare <= 0.38) return "spell-heavy";
  return "balanced";
}

function detectPrimaryArchetype(
  nonlands: ReturnType<typeof useMainboardEntries>,
): Archetype {
  const { macro } = detectArchetype(nonlands);
  return macro === "Unknown" ? "Midrange" : macro;
}

/**
 * Detect the dominant multi-label themes for the deck, surfaced as canonical
 * {@link ThemeId}s for the theme multi-select chips. Macro-level classification
 * now lives entirely in {@link detectArchetype}.
 */
function detectDeckThemes(
  nonlands: ReturnType<typeof useMainboardEntries>,
): ThemeId[] {
  const { themes } = detectArchetype(nonlands);
  return themes.slice(0, 4).map((t) => t.id);
}

/** Count how many unique nonland cards match the given regex on their oracle+type+keyword text. */
function countMatchingCards(nonlands: ReturnType<typeof useMainboardEntries>, regex: RegExp): number {
  let count = 0;
  for (const entry of nonlands) {
    const haystack = `${entry.card.oracleText ?? ""} ${entry.card.typeLine} ${entry.card.keywordsJson}`;
    if (regex.test(haystack)) count++;
  }
  return count;
}

function detectKeywordFocus(nonlands: ReturnType<typeof useMainboardEntries>, axes: string[]): KeywordFocus[] {
  const focus = new Set<KeywordFocus>();

  // Axis-based detections: populated by inferPrimaryAxes (threshold already scales for small pools)
  if (axes.includes("tokens")) focus.add("Go-Wide Tokens");
  if (axes.includes("sacrifice")) focus.add("Sacrifice");
  if (axes.includes("graveyard")) focus.add("Graveyard");
  if (axes.includes("selfMill")) focus.add("Graveyard");
  if (axes.includes("mill")) focus.add("Mill");
  if (axes.includes("lifegain")) focus.add("Lifegain");
  if (axes.includes("counters")) focus.add("+1/+1 Counters");
  if (axes.includes("discard")) focus.add("Discard");
  if (axes.includes("discard") && countRoles(nonlands).removal + countRoles(nonlands).counterspells >= 2) focus.add("Hand Disruption");
  if (axes.includes("spellslinger")) focus.add("Spellslinger");
  if (axes.includes("blink") || axes.includes("etb")) focus.add("ETB/Blink");
  if (axes.includes("enchantress")) focus.add("Enchantress");
  if (axes.includes("typal") || detectTribe(nonlands)) focus.add("Tribal Support");
  if (axes.includes("reanimator")) focus.add("Graveyard");
  if (axes.includes("artifacts")) focus.add("Artifacts");
  if (axes.includes("burn")) focus.add("Spellslinger");
  if (axes.includes("landfall") || axes.includes("domain")) focus.add("Ramp");

  // Regex-based detections: thresholds scale with pool size so small seed sets
  // (e.g. 5 cards from the Analyze button) produce meaningful strategy focus output.
  // Full calibration target is ~20 nonlands; for smaller pools the bar is lowered
  // proportionally, with a minimum of 2 matching unique cards.
  const deckSize = nonlands.length;
  const minMatch = (base: number): number =>
    Math.max(2, Math.round(base * Math.min(1.0, deckSize / 20)));

  // Prowess — keyword only, not "noncreature" generic MTG templating
  if (countMatchingCards(nonlands, /\bprowess\b/i) >= minMatch(3)) focus.add("Prowess");

  // Flying
  if (countMatchingCards(nonlands, /\bflying\b/i) >= minMatch(4)) focus.add("Flying");

  // Trample / Stompy
  if (countMatchingCards(nonlands, /\btrample\b/i) >= minMatch(4)) focus.add("Trample");

  // Artifacts — word boundary to avoid flavor text hits
  if (countMatchingCards(nonlands, /\bartifact\b/i) >= minMatch(4)) focus.add("Artifacts");

  // Voltron/Auras
  if (countMatchingCards(nonlands, /aura|equip|enchanted creature|equipped creature/i) >= minMatch(3)) focus.add("Voltron/Auras");

  // Draw-Go Control
  if (countMatchingCards(nonlands, /counter target|flash|instant/i) >= minMatch(3) && countRoles(nonlands).counterspells >= Math.max(1, minMatch(2))) {
    focus.add("Draw-Go Control");
  }

  // Flash/Draw-Go
  if (countMatchingCards(nonlands, /\bflash\b|as though.*flash|instant/i) >= minMatch(3) && countRoles(nonlands).counterspells + countRoles(nonlands).removal >= minMatch(4)) {
    focus.add("Flash/Draw-Go");
  }

  // Self-Discard/Looting
  if (countMatchingCards(nonlands, /you may discard|discard a card|draw.*discard|discard.*draw|loot|rummage/i) >= minMatch(3)) {
    focus.add("Self-Discard/Looting");
  }

  // Artifacts/Tokens
  if (countMatchingCards(nonlands, /treasure token|clue token|food token|map token|artifact token/i) >= minMatch(3)) {
    focus.add("Artifacts/Tokens");
  }

  // Evasion Tempo
  if (countMatchingCards(nonlands, /\bflying\b|\bmenace\b|can't be blocked|unblockable/i) >= minMatch(3)
      && countRoles(nonlands).counterspells + countRoles(nonlands).removal >= Math.max(1, minMatch(3))) {
    focus.add("Evasion Tempo");
  }

  // Ramp and Big Mana: scale role-count thresholds for small pools
  const roles = countRoles(nonlands);
  const rampThreshold = deckSize <= 8 ? 1.5 : deckSize <= 15 ? 3 : 6;
  const bigManaThreshold = deckSize <= 8 ? 2.5 : deckSize <= 15 ? 5 : 8;
  if (roles.ramp >= rampThreshold) focus.add("Ramp");
  if (roles.ramp >= bigManaThreshold) focus.add("Big Mana");

  // ── Direct oracle-text fallbacks ──────────────────────────────────────────
  // These fire independently of inferPrimaryAxes so a strategy focus is
  // detected even when its axis is crowded out of the top-3 by competing
  // signals, or when buildSynergyProfile misses a particular oracle text
  // phrasing. The !focus.has() guards prevent double output.

  // Mill — any card mentioning "mills" as a verb; min 2 unique cards in pool.
  // At deckSize=4, minMatch(2)=2 so 2/4 mill cards reliably fires.
  if (!focus.has("Mill") &&
      countMatchingCards(nonlands, /\bmills?\b/i) >= minMatch(2)) {
    focus.add("Mill");
  }

  // Lifegain — lifelink keyword or explicit gain-life text
  if (!focus.has("Lifegain") &&
      countMatchingCards(nonlands, /\blifelink\b|(?:you |target player )?gains? \d+ life|gain life equal/i) >= minMatch(3)) {
    focus.add("Lifegain");
  }

  // Go-Wide Tokens — any token creation effect
  if (!focus.has("Go-Wide Tokens") &&
      countMatchingCards(nonlands, /creates? .{0,30}token|puts? .{0,20}(?:[a2-9]|\d+) .{0,20}token/i) >= minMatch(3)) {
    focus.add("Go-Wide Tokens");
  }

  // Sacrifice — sacrifice outlets and/or death-trigger payoffs
  if (!focus.has("Sacrifice") &&
      countMatchingCards(nonlands,
        /sacrifice (?:a|an|another|any number of|target) (?:creature|permanent|artifact)|whenever .{0,50}(?:creature|permanent) .{0,30}dies/i
      ) >= minMatch(3)) {
    focus.add("Sacrifice");
  }

  // +1/+1 Counters — any card with explicit +1/+1 counter text
  if (!focus.has("+1/+1 Counters") &&
      countMatchingCards(nonlands, /\+1\/\+1 counter/i) >= minMatch(3)) {
    focus.add("+1/+1 Counters");
  }

  // Spellslinger — instant/sorcery cast triggers and magecraft
  if (!focus.has("Spellslinger") &&
      countMatchingCards(nonlands, /whenever you cast (?:an instant|a sorcery|a spell)|\bmagecraft\b/i) >= minMatch(3)) {
    focus.add("Spellslinger");
  }

  // ETB/Blink — enter-the-battlefield trigger text
  if (!focus.has("ETB/Blink") &&
      countMatchingCards(nonlands, /when(?:ever)? .{0,60}enters(?: the battlefield)?/i) >= minMatch(3)) {
    focus.add("ETB/Blink");
  }

  // Graveyard — flashback, escape, and direct recursion effects
  if (!focus.has("Graveyard") &&
      countMatchingCards(nonlands,
        /\bflashback\b|\bescape\b|return.{0,30}from (?:your |a )?graveyard|cards? in (?:your|a) graveyard/i
      ) >= minMatch(3)) {
    focus.add("Graveyard");
  }

  // Discard — hand disruption targeting opponents
  if (!focus.has("Discard") &&
      countMatchingCards(nonlands,
        /(?:target (?:player|opponent)|each (?:opponent|player)) discards?/i
      ) >= minMatch(2)) {
    focus.add("Discard");
  }

  // Enchantress — constellation and enchantment-matters triggers
  if (!focus.has("Enchantress") &&
      countMatchingCards(nonlands,
        /\bconstellation\b|whenever (?:you cast|an?) enchantment|enchantments? you control/i
      ) >= minMatch(2)) {
    focus.add("Enchantress");
  }

  return prioritizeKeywordFocus([...focus]).slice(0, 6);
}

function detectTribe(nonlands: ReturnType<typeof useMainboardEntries>): string | null {
  const counts = new Map<string, number>();
  for (const entry of nonlands) {
    if (!entry.card.typeLine.includes("Creature")) continue;
    const subtypes = parseCreatureTypes(entry.card.typeLine);
    for (const subtype of subtypes) {
      const normalized = normalizeTribe(subtype);
      if (!normalized) continue;
      counts.set(normalized, (counts.get(normalized) ?? 0) + entry.quantity);
    }
  }
  const totalCreatures = nonlands
    .filter((entry) => entry.card.typeLine.includes("Creature"))
    .reduce((sum, entry) => sum + entry.quantity, 0);
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  // Scale the hard floor for small creature pools so a 5-Vampire seed set still
  // detects as tribal. The 35% share requirement keeps detection honest for larger pools.
  const tribeFloor = totalCreatures <= 6 ? 2 : totalCreatures <= 10 ? 3 : totalCreatures <= 15 ? 4 : 6;
  if (!best || best[1] < tribeFloor || best[1] / Math.max(1, totalCreatures) < 0.35) return null;
  const tribe = best[0][0].toUpperCase() + best[0].slice(1);
  // Sharing a creature type isn't enough on its own — a coincidental pile of
  // Humans with no Human-specific payoffs shouldn't flip on Tribal Support.
  // Require at least one seed card that actually grants a benefit to (or
  // triggers off of) the detected tribe.
  const hasPayoff = nonlands.some((entry) => cardGrantsTribalBenefit(entry.card, tribe));
  if (!hasPayoff) return null;
  return tribe;
}

function parseCreatureTypes(typeLine: string): string[] {
  const [, subtypes = ""] = typeLine.split(/[—-]/, 2);
  return subtypes.split(/\s+/).map((s) => s.trim()).filter(Boolean);
}

function prioritizeKeywordFocus(focuses: KeywordFocus[]): KeywordFocus[] {
  const priority: KeywordFocus[] = [
    "Tribal Support", "Go-Wide Tokens", "Sacrifice", "Aristocrats", "Graveyard", "Reanimator", "Mill",
    "Spellslinger", "Prowess", "Draw-Go Control", "Flash/Draw-Go", "ETB/Blink", "Enchantress",
    "Artifacts/Tokens", "Artifacts", "Lifegain", "+1/+1 Counters", "Counters", "Discard",
    "Hand Disruption", "Self-Discard/Looting", "Ramp", "Big Mana", "Voltron/Auras", "Stompy",
    "Flying", "Trample", "Evasion Tempo", "Tokens",
  ];
  return focuses.sort((a, b) => priority.indexOf(a) - priority.indexOf(b));
}

function countRoles(nonlands: ReturnType<typeof useMainboardEntries>) {
  const counts = { threats: 0, removal: 0, boardWipes: 0, counterspells: 0, cardDraw: 0, ramp: 0, tutor: 0 };
  for (const entry of nonlands) {
    const roles = assignRoles(entry.card);
    const buckets = [
      isThreat(roles) ? "threats" : null,
      roles.includes("Removal") ? "removal" : null,
      roles.includes("BoardWipe") ? "boardWipes" : null,
      roles.includes("Counterspell") ? "counterspells" : null,
      roles.includes("CardDraw") ? "cardDraw" : null,
      roles.includes("Ramp") ? "ramp" : null,
      roles.includes("Tutor") ? "tutor" : null,
    ].filter(Boolean) as (keyof typeof counts)[];
    const weight = entry.quantity / Math.max(1, buckets.length);
    for (const bucket of buckets) counts[bucket] += weight;
  }
  return counts;
}

/** One collapsible group inside "More options"; the summary line says what's set without opening it. */
function OptionGroup({ id, title, summary, children }: { id: string; title: string; summary: string; children: React.ReactNode }) {
  return (
    <details className="group/opt rounded-lg border border-line bg-surface-1/30" data-testid={`options-${id}`}>
      <summary className="flex min-h-[40px] cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm marker:hidden [&::-webkit-details-marker]:hidden">
        <IconChevron size={12} className="shrink-0 text-ink-subtle transition-transform group-open/opt:rotate-90" />
        <span className="font-medium text-ink">{title}</span>
        <span className="ml-auto truncate pl-2 text-xs text-ink-subtle" title={summary}>{summary}</span>
      </summary>
      <div className="space-y-4 border-t border-line p-3">
        {children}
      </div>
    </details>
  );
}
