import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { OPEN_GENERATE_EVENT } from "./lib/uiIntent";
import { BulkImporter } from "./components/BulkImporter";
import { SynergyPreAnalysisPanel } from "./components/SynergyPreAnalysisPanel";
import { CardSearchPanel } from "./components/CardSearchPanel";
import { DeckPanel } from "./components/DeckPanel";
import { GeneratorPanel } from "./components/GeneratorPanel";
import { DeckHealthPanel } from "./components/DeckHealthPanel";
import { TestView } from "./components/TestView";
import { MyDecksView } from "./components/MyDecksView";
import { ExportDialog } from "./components/ExportDialog";
import { FirstRun } from "./components/FirstRun";
import { HomeView } from "./components/HomeView";
import { CardDetailDrawer } from "./components/CardDetailDrawer";
import { Header } from "./components/Header";
import { ActivityLog } from "./components/ActivityLog";
import { DatabaseStatusBar } from "./components/DatabaseStatusBar";
import { Tabs, TabPanel } from "./components/ui/Tabs";
import { IconDeck, IconFlask, IconHome, IconSearch, IconSparkle } from "./components/ui/icons";
import { useDBStatus } from "./hooks/useDBStatus";
import { useKeyboardShortcuts } from "./hooks/useKeyboardShortcuts";
import { usePWAInstall } from "./hooks/usePWAInstall";
import { useDeckStore } from "./store/deckStore";
import { decodeShareableLink } from "./lib/deckExporter";
import type { CardRecord } from "./lib/types";
import type { DeckImportResult } from "./lib/deckParser";

/** Top-level screens. Home is the landing page; Build -> Test is the primary flow. */
export type AppView = "home" | "build" | "test" | "decks" | "library";

/** Build has two columns: the deck and one tool panel (Add cards / Generate / Deck health). */
type ToolTab = "cards" | "generate" | "health";
type MobilePanel = "deck" | ToolTab;
const MOBILE_PANELS: MobilePanel[] = ["deck", "cards", "generate", "health"];
const TOOL_TABS: { id: ToolTab; label: string }[] = [
  { id: "cards", label: "Add cards" },
  { id: "generate", label: "Generate" },
  { id: "health", label: "Deck health" },
];

// ── Keyboard cheatsheet modal ──────────────────────────────────────────────────

const SHORTCUTS = [
  { key: "?",       desc: "Show / hide this cheatsheet" },
  { key: "S",       desc: "Focus card search" },
  { key: "N",       desc: "New deck" },
  { key: "Ctrl+S",  desc: "Save current deck" },
  { key: "H",       desc: "Home" },
  { key: "L",       desc: "Activity log" },
  { key: "B",       desc: "Step 1: Build" },
  { key: "T",       desc: "Step 2: Test" },
  { key: "M",       desc: "My decks" },
  { key: "[ / ]",   desc: "Prev / next panel on small screens" },
  { key: "Esc",     desc: "Close overlays" },
] as const;

function ShortcutModal({ onClose }: { onClose: () => void }) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-abyss/60 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard shortcuts"
    >
      <div
        className="w-80 rounded-xl border border-line-strong bg-surface-1 p-5 shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-ink">Keyboard Shortcuts</h2>
          <button onClick={onClose} className="text-ink-subtle hover:text-ink" aria-label="Close">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-4 w-4" aria-hidden="true">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>
        <ul className="space-y-2">
          {SHORTCUTS.map(s => (
            <li key={s.key} className="flex items-center justify-between gap-4">
              <kbd className="rounded bg-surface-2 px-2 py-0.5 font-mono text-xs text-ink border border-line-strong">
                {s.key}
              </kbd>
              <span className="text-xs text-ink-muted text-right">{s.desc}</span>
            </li>
          ))}
        </ul>
        <p className="mt-4 text-xs text-ink-subtle">Double-click a deck name to rename it inline.</p>
      </div>
    </div>
  );
}

// ── PWA install banner ────────────────────────────────────────────────────────

function InstallBanner({
  isIOS,
  onInstall,
  onDismiss,
}: {
  isIOS: boolean;
  onInstall: () => void;
  onDismiss: () => void;
}) {
  return (
    <div
      className="shrink-0 flex items-center justify-between gap-3 border-b border-line bg-surface-1 px-4 py-2 text-xs"
      role="region"
      aria-label="Install app"
    >
      <div className="flex items-center gap-2 text-ink-muted">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-4 w-4 shrink-0 text-flame" aria-hidden="true">
          {isIOS
            ? <path d="M12 2v13m0 0-3-3m3 3 3-3M5 17v2a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-2" />
            : <><path d="M12 16V4" /><path d="m8 12 4 4 4-4" /><path d="M2 20h20" /></>}
        </svg>
        {isIOS ? (
          <span>
            Install: tap{" "}
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="inline h-3.5 w-3.5 align-text-bottom" aria-hidden="true">
              <path d="M12 2v13m0 0-3-3m3 3 3-3M5 17v2a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-2" />
            </svg>
            {" "}then <strong className="text-ink">Add to Home Screen</strong>
          </span>
        ) : (
          <span>Install app for offline use</span>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {!isIOS && (
          <button
            onClick={onInstall}
            className="btn-secondary min-h-[32px] px-3 text-xs"
          >
            Install
          </button>
        )}
        <button
          onClick={onDismiss}
          className="text-ink-subtle hover:text-ink transition-colors"
          aria-label="Dismiss install prompt"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-3.5 w-3.5" aria-hidden="true">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </div>
    </div>
  );
}

// ── App ───────────────────────────────────────────────────────────────────────

export default function App() {
  const [view, setView]               = useState<AppView>("home");
  const [detailCard, setDetailCard]   = useState<CardRecord | null>(null);
  const [swUpdateReady, setSwUpdateReady] = useState(false);
  const [mobilePanel, setMobilePanel] = useState<MobilePanel>("deck");
  const [rightTab, setRightTab]       = useState<ToolTab>("generate");
  const [decksTab, setDecksTab]       = useState<"saved" | "import" | "compare">("saved");
  const [cheatsheetOpen, setCheatsheetOpen] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [exportOpen, setExportOpen]   = useState(false);
  const [leftTab, setLeftTab]         = useState<"search" | "synergy">("search");

  const { isReady, isChecking, refresh } = useDBStatus();
  const activeDeckId         = useDeckStore(s => s.activeDeckId);
  const loadFromSnapshot     = useDeckStore(s => s.loadFromSnapshot);
  const importEntries        = useDeckStore(s => s.importEntries);
  const newDeck              = useDeckStore(s => s.newDeck);
  const saveCurrentDeck      = useDeckStore(s => s.saveCurrentDeck);
  const mainCount            = useDeckStore(s => s.validation.mainCount);
  const loadSavedDeck        = useDeckStore(s => s.loadSavedDeck);

  const { isInstallable, isIOS, installPrompt, dismiss: dismissInstall } = usePWAInstall();
  // Offer install only on Home, after card data exists, so working screens stay quiet.
  const showInstallBanner = (isInstallable || isIOS) && isReady && view === "home";

  const goMobile = useCallback((p: MobilePanel) => {
    setView("build");
    setMobilePanel(p);
    if (p !== "deck") setRightTab(p);
  }, []);
  const goGenerate = useCallback(() => goMobile("generate"), [goMobile]);
  const goSearch = useCallback(() => {
    goMobile("cards");
    setLeftTab("search");
    window.setTimeout(() => document.getElementById("card-search-input")?.focus(), 0);
  }, [goMobile]);

  // Test feedback can ask for the generator to fill the slots it opened up.
  useEffect(() => {
    window.addEventListener(OPEN_GENERATE_EVENT, goGenerate);
    return () => window.removeEventListener(OPEN_GENERATE_EVENT, goGenerate);
  }, [goGenerate]);

  // On small screens the deck is hidden behind Generate; show it as soon as a full deck lands.
  const prevCount = useRef(mainCount);
  useEffect(() => {
    if (prevCount.current < 60 && mainCount >= 60) setMobilePanel(p => (p === "generate" ? "deck" : p));
    prevCount.current = mainCount;
  }, [mainCount]);

  /** Starting something new from Home never throws away the deck in progress. */
  const freshDeck = useCallback(async () => {
    if (useDeckStore.getState().validation.mainCount > 0) await saveCurrentDeck();
    newDeck();
  }, [newDeck, saveCurrentDeck]);
  const openDecks = useCallback((tab: "saved" | "import" | "compare") => { setDecksTab(tab); setView("decks"); }, []);

  const handlersRef = useRef({
    onToggleCheatsheet: () => setCheatsheetOpen(o => !o),
    onToggleLog: () => setLogOpen(o => !o),
    onViewChange: (v: AppView) => setView(v),
    onNewDeck: () => newDeck(),
    onSaveDeck: () => saveCurrentDeck(),
    onEscape: () => {},
    onPrevPanel: () => setMobilePanel(p => MOBILE_PANELS[(MOBILE_PANELS.indexOf(p) - 1 + MOBILE_PANELS.length) % MOBILE_PANELS.length]),
    onNextPanel: () => setMobilePanel(p => MOBILE_PANELS[(MOBILE_PANELS.indexOf(p) + 1) % MOBILE_PANELS.length]),
    mobilePanelCount: MOBILE_PANELS.length,
  });

  useEffect(() => {
    handlersRef.current.onEscape = () => {
      if (logOpen)        { setLogOpen(false); return; }
      if (cheatsheetOpen) { setCheatsheetOpen(false); return; }
      if (exportOpen)     { setExportOpen(false); return; }
      if (detailCard)     { setDetailCard(null); return; }
    };
  }, [cheatsheetOpen, detailCard, exportOpen, logOpen]);

  const stableHandlers = useCallback(() => handlersRef.current, [])();
  useKeyboardShortcuts(stableHandlers);

  useEffect(() => {
    const decoded = decodeShareableLink(window.location.hash);
    if (decoded) loadFromSnapshot(decoded);
  }, []);

  useEffect(() => {
    const handler = () => setSwUpdateReady(true);
    window.addEventListener("sw-update-ready", handler);
    return () => window.removeEventListener("sw-update-ready", handler);
  }, []);

  // An import starts a new deck; the deck you were working on is saved first.
  const handleDeckImported = async (result: DeckImportResult) => {
    await freshDeck();
    importEntries(result.resolved, true);
    setView("build");
    setMobilePanel("deck");
  };

  // On small screens only one Build column is visible at a time; on lg+ both are.
  const col = (p: MobilePanel | MobilePanel[]) =>
    ([] as MobilePanel[]).concat(p).includes(mobilePanel) ? "flex" : "hidden lg:flex";

  const bottomItems: { id: MobilePanel | "test" | "home"; label: string; icon: ReactNode }[] = [
    { id: "home", label: "Home", icon: <IconHome size={20} /> },
    { id: "deck", label: "Deck", icon: <IconDeck size={20} /> },
    { id: "cards", label: "Cards", icon: <IconSearch size={20} /> },
    { id: "generate", label: "Generate", icon: <IconSparkle size={20} /> },
    { id: "test", label: "Test", icon: <IconFlask size={20} /> },
  ];

  return (
    <div className="flex h-[100dvh] flex-col overflow-hidden text-ink">
      {/* Skip to main content — first focusable element */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-[100] focus:rounded focus:bg-gold focus:px-3 focus:py-1.5 focus:text-xs focus:text-on-accent"
      >
        Skip to main content
      </a>

      <Header
        view={view}
        onViewChange={setView}
        mainCount={mainCount}
        showNav={isReady && !isChecking}
        onHelp={() => setCheatsheetOpen(o => !o)}
        onLog={() => setLogOpen(o => !o)}
        status={<DatabaseStatusBar onRequestImport={() => setView("library")} />}
      />

      {showInstallBanner && (
        <InstallBanner
          isIOS={isIOS}
          onInstall={installPrompt}
          onDismiss={dismissInstall}
        />
      )}

      {swUpdateReady && (
        <div
          className="shrink-0 flex items-center justify-between gap-3 bg-flame-deep/60 border-b border-flame-deep px-4 py-2 text-sm"
          role="alert"
        >
          <span className="text-flame-light">A new version is available.</span>
          <button onClick={() => window.location.reload()} className="btn-primary min-h-[32px] px-3 text-xs">
            Reload
          </button>
        </div>
      )}

      {isChecking ? (
        <main id="main-content" className="flex flex-1 items-center justify-center" aria-busy="true">
          <p role="status" className="text-sm text-ink-muted">Opening your card library…</p>
        </main>
      ) : !isReady ? (
        <main id="main-content" className="flex-1 overflow-y-auto">
          <FirstRun onDone={() => { refresh(); setView("home"); }} />
        </main>
      ) : (
        <>
          <main id="main-content" className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
            {view === "home" && (
              <div className="min-h-0 flex-1 overflow-y-auto">
                <HomeView
                  onGenerate={async () => { await freshDeck(); goMobile("generate"); }}
                  onScratch={async () => { await freshDeck(); goSearch(); }}
                  onImport={() => openDecks("import")}
                  onContinue={() => { setView("build"); setMobilePanel("deck"); setRightTab(mainCount >= 60 ? "health" : "cards"); }}
                  onTest={() => setView("test")}
                  onOpenSaved={async (id) => {
                    if (useDeckStore.getState().validation.mainCount > 0) await saveCurrentDeck();
                    await loadSavedDeck(id);
                    setView("build"); setMobilePanel("deck"); setRightTab("health");
                  }}
                  onAllDecks={() => openDecks("saved")}
                />
              </div>
            )}

            {/* Build: deck | one tool panel. Kept mounted so generator state survives navigation. */}
            <div
              hidden={view !== "build"}
              className="h-full min-h-0 flex-1 lg:grid lg:grid-cols-[minmax(0,1fr)_clamp(400px,34vw,640px)]"
            >
              <section aria-label="Your deck" className={`${col("deck")} h-full min-h-0 flex-col overflow-hidden border-r hairline`}>
                <DeckPanel
                  onCardClick={setDetailCard}
                  onGoGenerate={goGenerate}
                  onGoSearch={goSearch}
                  onGoTest={() => setView("test")}
                  onOpenExport={() => setExportOpen(true)}
                  toolTab={rightTab}
                />
              </section>

              <section aria-label="Build tools" className={`${col(["cards", "generate", "health"])} h-full min-h-0 flex-col overflow-hidden bg-abyss-2/40`}>
                <div className="shrink-0 border-b hairline px-3 pt-2">
                  <Tabs
                    items={TOOL_TABS}
                    value={rightTab}
                    onChange={(t) => { setRightTab(t); setMobilePanel(t); }}
                    label="Build tools"
                    idPrefix="right"
                    className="border-b-0"
                  />
                </div>
                <TabPanel idPrefix="right" id="cards" active={rightTab === "cards"} className="flex min-h-0 flex-1 flex-col">
                  <div className="shrink-0 px-3 pt-3">
                    <Tabs
                      items={[{ id: "search", label: "Search" }, { id: "synergy", label: "Synergy ideas" }]}
                      value={leftTab}
                      onChange={setLeftTab}
                      label="Find cards"
                      idPrefix="left"
                      variant="segmented"
                    />
                  </div>
                  <TabPanel idPrefix="left" id="search" active={leftTab === "search"} className="flex min-h-0 flex-1 flex-col">
                    <CardSearchPanel onCardClick={setDetailCard} />
                  </TabPanel>
                  <TabPanel idPrefix="left" id="synergy" active={leftTab === "synergy"} className="min-h-0 flex-1 overflow-y-auto p-3">
                    <SynergyPreAnalysisPanel onCardClick={setDetailCard} />
                  </TabPanel>
                </TabPanel>
                <TabPanel idPrefix="right" id="generate" active={rightTab === "generate"} className="min-h-0 flex-1 overflow-y-auto p-4">
                  <GeneratorPanel />
                </TabPanel>
                <TabPanel idPrefix="right" id="health" active={rightTab === "health"} className="min-h-0 flex-1 overflow-y-auto p-4">
                  <DeckHealthPanel />
                </TabPanel>
              </section>
            </div>

            <div hidden={view !== "test"} className="min-h-0 flex-1 overflow-y-auto">
              <TestView activeDeckId={activeDeckId} onBack={() => setView("build")} onExport={() => setExportOpen(true)} />
            </div>

            {view === "decks" && (
              <div className="min-h-0 flex-1 overflow-y-auto">
                <MyDecksView tab={decksTab} onTabChange={setDecksTab} onOpenDeck={() => { setView("build"); setMobilePanel("deck"); }} onImported={handleDeckImported} />
              </div>
            )}

            {view === "library" && (
              <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-8">
                <div className="mx-auto w-full max-w-2xl space-y-4">
                  <button type="button" className="btn-ghost" onClick={() => setView("home")}>Back to Home</button>
                  <BulkImporter onImportDone={() => { refresh(); }} />
                </div>
              </div>
            )}
          </main>

          {/* Small screens: bottom tabs for the Build columns plus Test */}
          <nav aria-label="Sections" className="shrink-0 border-t hairline bg-abyss-2/95 pb-[env(safe-area-inset-bottom)] lg:hidden">
            <ul className="grid grid-cols-5">
              {bottomItems.map((it) => {
                const on = it.id === "test" || it.id === "home"
                  ? view === it.id
                  : view === "build" && (mobilePanel === it.id || (it.id === "generate" && mobilePanel === "health"));
                return (
                  <li key={it.id}>
                    <button
                      type="button"
                      onClick={() => (it.id === "test" || it.id === "home" ? setView(it.id) : goMobile(it.id))}
                      aria-current={on ? "page" : undefined}
                      className={`flex min-h-[56px] w-full flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${on ? "text-gold" : "text-ink-subtle hover:text-ink"}`}
                    >
                      {it.icon}
                      {it.label}
                    </button>
                  </li>
                );
              })}
            </ul>
          </nav>
        </>
      )}

      {exportOpen && <ExportDialog onClose={() => setExportOpen(false)} />}

      {detailCard && (
        <CardDetailDrawer card={detailCard} onClose={() => setDetailCard(null)} />
      )}

      {logOpen && <ActivityLog onClose={() => setLogOpen(false)} />}

      {cheatsheetOpen && (
        <ShortcutModal onClose={() => setCheatsheetOpen(false)} />
      )}
    </div>
  );
}
