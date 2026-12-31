import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { OPEN_GENERATE_EVENT, requestRainbowFishPipeline } from "./lib/uiIntent";
import { SynergyPreAnalysisPanel } from "./components/SynergyPreAnalysisPanel";
import { CardSearchPanel } from "./components/CardSearchPanel";
const DeckPanel = lazy(() => import("./components/DeckPanel").then((m) => ({ default: m.DeckPanel })));
const GeneratorPanel = lazy(() => import("./components/GeneratorPanel").then((m) => ({ default: m.GeneratorPanel })));
import { DeckHealthPanel } from "./components/DeckHealthPanel";
const TestView = lazy(() => import("./components/TestView").then((m) => ({ default: m.TestView })));
const MyDecksView = lazy(() => import("./components/MyDecksView").then((m) => ({ default: m.MyDecksView })));
const SettingsView = lazy(() => import("./components/SettingsView").then((m) => ({ default: m.SettingsView })));
const ActivityLogView = lazy(() => import("./components/ActivityLogView").then((m) => ({ default: m.ActivityLogView })));
const ExportDialog = lazy(() => import("./components/ExportDialog").then((m) => ({ default: m.ExportDialog })));
import { ErrorBoundary } from "./components/ErrorBoundary";
import { DeckNotices, SaveStatusLabel } from "./components/SaveStatus";
import { FirstRun } from "./components/FirstRun";
import { HomeView } from "./components/HomeView";
import { SetupWizardProgress } from "./components/SetupWizardProgress";
const CardDetailDrawer = lazy(() => import("./components/CardDetailDrawer").then((m) => ({ default: m.CardDetailDrawer })));
import { Header } from "./components/Header";
import { DatabaseStatusBar } from "./components/DatabaseStatusBar";
import { Tabs, TabPanel } from "./components/ui/Tabs";
import { IconDeck, IconFlask, IconGear, IconHome, IconLog, IconMore, IconRainbowFish, IconSearch, IconSparkle } from "./components/ui/icons";
import { useDBStatus } from "./hooks/useDBStatus";
import { useKeyboardShortcuts } from "./hooks/useKeyboardShortcuts";
import { usePWAInstall } from "./hooks/usePWAInstall";
import { useDeckStore } from "./store/deckStore";
import { openSavedDeck, startNewDeck } from "./store/deckSafety";
import type { DeckSnapshot } from "./store/saveStatus";
import { useTestStore } from "./store/testStore";
import { decodeShareableLink } from "./lib/deckExporter";
import { getFormatRules } from "./lib/formats";
import { resolveInitialSetupStep, type SetupWizardStep } from "./lib/setupWizard";
import type { CardRecord } from "./lib/types";
import type { DeckImportResult } from "./lib/deckParser";

/** Top-level screens. Home is the landing page; Build -> Test is the primary flow. */
export type AppView = "home" | "build" | "test" | "settings" | "activity";

/** Build has two equal columns: the deck and one tool panel, in workflow order (Add cards → Build deck → Deck health). */
type ToolTab = "cards" | "generate" | "health";
type MobilePanel = "deck" | ToolTab;
const MOBILE_PANELS: MobilePanel[] = ["deck", "cards", "generate", "health"];
const TOOL_TABS: { id: ToolTab; label: string }[] = [
  { id: "cards", label: "Add cards" },
  { id: "generate", label: "Generate" },
  { id: "health", label: "Deck health" },
];

const SETUP_WIZARD_KEY = "etf-initial-setup-v1";

function readSetupWizardStep(): SetupWizardStep {
  try {
    const value = localStorage.getItem(SETUP_WIZARD_KEY);
    return value === "library" || value === "build" || value === "test" || value === "complete" ? value : "pending";
  } catch {
    return "pending";
  }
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
  const [setupStep, setSetupStep]     = useState<SetupWizardStep>(readSetupWizardStep);
  const [detailCard, setDetailCard]   = useState<CardRecord | null>(null);
  const [swUpdateReady, setSwUpdateReady] = useState(false);
  const [mobilePanel, setMobilePanel] = useState<MobilePanel>("deck");
  const [rightTab, setRightTab]       = useState<ToolTab>("cards");
  const [decksTab, setDecksTab]       = useState<"saved" | "import" | "compare">("saved");
  const [deckColumn, setDeckColumn]   = useState<"current" | "saved">("current");
  const [exportOpen, setExportOpen]   = useState(false);
  const [exportSnapshot, setExportSnapshot] = useState<DeckSnapshot | null>(null);
  const closeExport = useCallback(() => { setExportOpen(false); setExportSnapshot(null); }, []);
  const [leftTab, setLeftTab]         = useState<"search" | "synergy">("search");
  const [hasVisitedBuild, setHasVisitedBuild] = useState(false);
  const [hasVisitedTest, setHasVisitedTest] = useState(false);
  const [moreNavOpen, setMoreNavOpen] = useState(false);
  const moreNavRef = useRef<HTMLLIElement | null>(null);
  const moreNavButtonRef = useRef<HTMLButtonElement | null>(null);

  const { isReady, isChecking, lastImportedAt, refresh } = useDBStatus();
  const activeDeckId         = useDeckStore(s => s.activeDeckId);
  const loadFromSnapshot     = useDeckStore(s => s.loadFromSnapshot);
  const importEntries        = useDeckStore(s => s.importEntries);
  const saveCurrentDeck      = useDeckStore(s => s.saveCurrentDeck);
  const mainCount            = useDeckStore(s => s.validation.mainCount);
  const format               = useDeckStore(s => s.format);
  const minMainboardSize     = getFormatRules(format).minMainboardSize;
  const deckIsLegal          = useDeckStore(s => s.validation.legal);
  const tested               = useTestStore(s => s.tested);

  const { isInstallable, isIOS, installPrompt, dismiss: dismissInstall } = usePWAInstall();
  // Offer install only on Home, after card data exists, so working screens stay quiet.
  const showInstallBanner = (isInstallable || isIOS) && isReady && setupStep !== "library" && view === "home";
  const initialStatusResolved = useRef(false);
  const importFinishedThisSession = useRef(false);
  const previousDeckLegal = useRef(deckIsLegal);

  const updateSetupStep = useCallback((step: SetupWizardStep) => {
    setSetupStep(step);
    try {
      if (step === "pending") localStorage.removeItem(SETUP_WIZARD_KEY);
      else localStorage.setItem(SETUP_WIZARD_KEY, step === "test" ? "build" : step);
    } catch { /* onboarding can still proceed if storage is unavailable */ }
  }, []);

  useEffect(() => {
    if (isChecking) return;
    if (!initialStatusResolved.current) {
      initialStatusResolved.current = true;
      const initialStep = resolveInitialSetupStep(isReady, lastImportedAt, setupStep);
      if (initialStep !== setupStep) updateSetupStep(initialStep);
      return;
    }
    if (isReady) importFinishedThisSession.current = false;
    else if (setupStep !== "library" && !importFinishedThisSession.current) updateSetupStep("library");
  }, [isChecking, isReady, lastImportedAt, setupStep, updateSetupStep]);

  useEffect(() => {
    if (setupStep === "build" && deckIsLegal) updateSetupStep("test");
    else if (setupStep === "test" && previousDeckLegal.current && !deckIsLegal) updateSetupStep("build");
    previousDeckLegal.current = deckIsLegal;
  }, [setupStep, deckIsLegal, updateSetupStep]);

  useEffect(() => {
    if (setupStep === "test" && view === "test" && tested) updateSetupStep("complete");
  }, [setupStep, view, tested, updateSetupStep]);

  const handleInitialImportDone = useCallback(() => {
    importFinishedThisSession.current = true;
    updateSetupStep("build");
    setView("home");
    void refresh();
  }, [refresh, updateSetupStep]);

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

  useEffect(() => {
    if (view === "build") setHasVisitedBuild(true);
    if (view === "test") setHasVisitedTest(true);
  }, [view]);

  useEffect(() => {
    if (!moreNavOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!moreNavRef.current?.contains(event.target as Node)) setMoreNavOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setMoreNavOpen(false);
        moreNavButtonRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [moreNavOpen]);

  // Test feedback can ask for the generator to fill the slots it opened up.
  useEffect(() => {
    window.addEventListener(OPEN_GENERATE_EVENT, goGenerate);
    return () => window.removeEventListener(OPEN_GENERATE_EVENT, goGenerate);
  }, [goGenerate]);

  // On small screens the deck is hidden behind Generate; show it as soon as a full deck lands.
  const prevCount = useRef(mainCount);
  useEffect(() => {
    if (prevCount.current < minMainboardSize && mainCount >= minMainboardSize) setMobilePanel(p => (p === "generate" ? "deck" : p));
    prevCount.current = mainCount;
  }, [mainCount, minMainboardSize]);

  /** Saved decks live in the Deck tab (deck column), not a separate view. */
  const openDecks = useCallback((tab: "saved" | "import" | "compare") => {
    setDecksTab(tab); setDeckColumn("saved"); setView("build"); setMobilePanel("deck");
  }, []);

  /** The shortcut cheatsheet remains in Settings; open that destination and jump to it. */
  const goSettingsSection = useCallback((id: string) => {
    setView("settings");
    window.setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  }, []);

  const handlersRef = useRef({
    onToggleCheatsheet: () => goSettingsSection("settings-shortcuts"),
    onToggleLog: () => setView("activity"),
    onViewChange: (v: AppView) => setView(v),
    onOpenSavedDecks: () => openDecks("saved"),
    onNewDeck: () => { void startNewDeck(); },
    onSaveDeck: () => { saveCurrentDeck().catch(() => undefined); }, // failures show in the save notice
    onEscape: () => {},
    onPrevPanel: () => setMobilePanel(p => MOBILE_PANELS[(MOBILE_PANELS.indexOf(p) - 1 + MOBILE_PANELS.length) % MOBILE_PANELS.length]),
    onNextPanel: () => setMobilePanel(p => MOBILE_PANELS[(MOBILE_PANELS.indexOf(p) + 1) % MOBILE_PANELS.length]),
    mobilePanelCount: MOBILE_PANELS.length,
  });

  useEffect(() => {
    handlersRef.current.onEscape = () => {
      if (exportOpen)     { closeExport(); return; }
      if (detailCard)     { setDetailCard(null); return; }
    };
  }, [detailCard, exportOpen, closeExport]);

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
    if (!(await startNewDeck())) return;
    importEntries(result.resolved, true);
    setView("build");
    setMobilePanel("deck");
    setDeckColumn("current");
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
        showNav={!isChecking && isReady && setupStep !== "library"}
        status={<div className="flex items-center gap-3"><SaveStatusLabel /><DatabaseStatusBar onRequestImport={() => setView("settings")} /></div>}
      />
      <DeckNotices onExport={(deck) => { setExportSnapshot(deck); setExportOpen(true); }} />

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
      ) : (!isReady || setupStep === "library") ? (
        <main id="main-content" className="flex-1 overflow-y-auto">
          <FirstRun onDone={handleInitialImportDone} />
        </main>
      ) : (
        <>
          <main id="main-content" className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
            {(setupStep === "build" || setupStep === "test") && (
              <SetupWizardProgress
                step={setupStep}
                isOnTestView={view === "test"}
                onTest={() => setView("test")}
                onFinish={() => updateSetupStep("complete")}
              />
            )}
            {view === "home" && (
              <div className="min-h-0 flex-1 overflow-y-auto">
                <ErrorBoundary area="Home"><HomeView
                  onImport={() => openDecks("import")}
                  onContinue={() => { setView("build"); setDeckColumn("current"); setMobilePanel("deck"); setRightTab(mainCount >= minMainboardSize ? "health" : "cards"); }}
                  onGenerate={goGenerate}
                  onEdit={() => { setView("build"); setDeckColumn("current"); setMobilePanel("deck"); setRightTab("cards"); }}
                  onTest={() => setView("test")}
                  onOpenSaved={async (id) => {
                    await openSavedDeck(id);
                    setView("build"); setDeckColumn("current"); setMobilePanel("deck"); setRightTab("health");
                  }}
                  onAllDecks={() => openDecks("saved")}
                /></ErrorBoundary>
              </div>
            )}

            {/* Build: deck | one tool panel. Kept mounted so generator state survives navigation. */}
            {(view === "build" || hasVisitedBuild) && <div
              hidden={view !== "build"}
              className="h-full min-h-0 flex-1 lg:grid lg:grid-cols-2"
            >
              <section aria-label="Your deck" className={`${col("deck")} h-full min-h-0 flex-col overflow-hidden border-r hairline`}>
                <div className="flex shrink-0 items-center justify-center px-3 pt-2 pb-1">
                  <Tabs
                    items={[
                      { id: "current", label: "Current deck" },
                      { id: "saved", label: "Saved decks" },
                    ]}
                    value={deckColumn}
                    onChange={setDeckColumn}
                    label="Deck column"
                    idPrefix="deckcol"
                    variant="segmented"
                  />
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto">
                  {deckColumn === "current" ? (
                    <ErrorBoundary key="current" area="Your deck"><Suspense fallback={<p role="status" className="p-4 text-sm text-ink-muted">Loading deck…</p>}><DeckPanel
                      onCardClick={setDetailCard}
                      onGoGenerate={goGenerate}
                      onGoSearch={goSearch}
                      onGoTest={() => setView("test")}
                      onOpenExport={() => setExportOpen(true)}
                      toolTab={rightTab}
                    /></Suspense></ErrorBoundary>
                  ) : (
                    <ErrorBoundary key="saved" area="Saved decks"><Suspense fallback={<p role="status" className="p-4 text-sm text-ink-muted">Loading decks…</p>}><MyDecksView
                      tab={decksTab}
                      onTabChange={setDecksTab}
                      onOpenDeck={() => setDeckColumn("current")}
                      onImported={handleDeckImported}
                    /></Suspense></ErrorBoundary>
                  )}
                </div>
              </section>

              <section aria-label="Build tools" className={`${col(["cards", "generate", "health"])} h-full min-h-0 flex-col overflow-hidden bg-abyss-2/40`}>
                <div className="shrink-0 border-b hairline px-3 pt-2">
                  <div className="flex items-center justify-center gap-2">
                    <Tabs
                      items={TOOL_TABS}
                      value={rightTab}
                      onChange={(t) => { setRightTab(t); setMobilePanel(t); }}
                      label="Build tools"
                      idPrefix="right"
                      className="min-w-0 flex-1 justify-center border-b-0"
                    />
                    <button
                      type="button"
                      title="Run the complete AI pipeline: analyze seeds, build, test and auto-improve"
                      aria-label="Rainbow Fish: run the complete AI pipeline"
                      className="mb-0.5 inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-lg border border-gold/30 bg-gold/5 px-2.5 text-xs font-medium text-gold transition-colors hover:border-gold/60 hover:bg-gold/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold"
                      onClick={() => { requestRainbowFishPipeline(); setView("test"); }}
                    >
                      <IconRainbowFish size={18} />
                      <span>Rainbow Fish</span>
                    </button>
                  </div>
                </div>
                <TabPanel idPrefix="right" id="cards" active={rightTab === "cards"} className="flex min-h-0 flex-1 flex-col">
                  <div className="flex shrink-0 justify-center px-3 pt-3">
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
                    <ErrorBoundary area="Card search"><CardSearchPanel onCardClick={setDetailCard} /></ErrorBoundary>
                  </TabPanel>
                  <TabPanel idPrefix="left" id="synergy" active={leftTab === "synergy"} className="min-h-0 flex-1 overflow-y-auto p-3">
                    <ErrorBoundary area="Synergy ideas"><SynergyPreAnalysisPanel onCardClick={setDetailCard} /></ErrorBoundary>
                  </TabPanel>
                </TabPanel>
                <TabPanel idPrefix="right" id="generate" active={rightTab === "generate"} className="min-h-0 flex-1 scroll-pb-28 overflow-y-auto p-4">
                  <ErrorBoundary area="Generate"><Suspense fallback={<p role="status" className="text-sm text-ink-muted">Loading generator…</p>}><GeneratorPanel /></Suspense></ErrorBoundary>
                </TabPanel>
                <TabPanel idPrefix="right" id="health" active={rightTab === "health"} className="min-h-0 flex-1 overflow-y-auto p-4">
                  <ErrorBoundary area="Deck health"><DeckHealthPanel /></ErrorBoundary>
                </TabPanel>
              </section>
            </div>}

            {(view === "test" || hasVisitedTest) && <div hidden={view !== "test"} className="min-h-0 flex-1 overflow-y-auto">
              <ErrorBoundary area="Test"><Suspense fallback={<p role="status" className="p-4 text-sm text-ink-muted">Loading test tools…</p>}><TestView activeDeckId={activeDeckId} onBack={() => setView("build")} onExport={() => setExportOpen(true)} /></Suspense></ErrorBoundary>
            </div>}

            {view === "settings" && (
              <div className="min-h-0 flex-1 overflow-y-auto">
                <ErrorBoundary area="Settings"><Suspense fallback={<p role="status" className="p-4 text-sm text-ink-muted">Loading settings…</p>}><SettingsView onImported={() => { refresh(); }} onOpenLog={() => setView("activity")} /></Suspense></ErrorBoundary>
              </div>
            )}

            {view === "activity" && (
              <div className="min-h-0 flex-1 overflow-y-auto">
                <ErrorBoundary area="Activity log"><Suspense fallback={<p role="status" className="p-4 text-sm text-ink-muted">Loading activity log…</p>}><ActivityLogView /></Suspense></ErrorBoundary>
              </div>
            )}

          </main>

          {/* Small screens: bottom tabs for Home, each Build column, and Test. Large screens use the header. */}
          <nav aria-label="Primary" className="shrink-0 lg:hidden border-t hairline bg-abyss-2/95 pb-[env(safe-area-inset-bottom)]">
            <ul className="grid grid-cols-6">
              {bottomItems.map((it) => {
                const on = it.id === "test" || it.id === "home"
                  ? view === it.id
                  : view === "build" && (mobilePanel === it.id || (it.id === "generate" && mobilePanel === "health"));
                return (
                  <li key={it.id}>
                    <button
                      type="button"
                      onClick={() => {
                        if (it.id === "test" || it.id === "home") setView(it.id);
                        else goMobile(it.id);
                      }}
                      aria-current={on ? "page" : undefined}
                      className={`flex min-h-[56px] w-full flex-col items-center justify-center gap-0.5 text-xs font-medium ${on ? "text-gold" : "text-ink-subtle hover:text-ink"}`}
                    >
                      {it.icon}
                      {it.label}
                    </button>
                  </li>
                );
              })}
              <li ref={moreNavRef} className="relative">
                <button
                  ref={moreNavButtonRef}
                  type="button"
                  onClick={() => setMoreNavOpen(open => !open)}
                  aria-label="More navigation"
                  aria-expanded={moreNavOpen}
                  aria-controls="more-nav-destinations"
                  aria-current={view === "settings" || view === "activity" ? "page" : undefined}
                  className={`flex min-h-[56px] w-full flex-col items-center justify-center gap-0.5 text-xs font-medium ${view === "settings" || view === "activity" ? "text-gold" : "text-ink-subtle hover:text-ink"}`}
                >
                  <IconMore size={20} />
                  More
                </button>
                {moreNavOpen && (
                  <div id="more-nav-destinations" role="group" aria-label="More navigation destinations" className="absolute bottom-full right-1 z-50 mb-2 w-48 rounded-lg border border-line-strong bg-surface-1 p-1 shadow-2xl">
                    <button
                      type="button"
                      onClick={() => { setView("settings"); setMoreNavOpen(false); }}
                      aria-current={view === "settings" ? "page" : undefined}
                      className="flex min-h-11 w-full items-center gap-3 rounded px-3 text-left text-sm text-ink hover:bg-surface-2"
                    >
                      <IconGear size={17} /> Settings
                    </button>
                    <button
                      type="button"
                      onClick={() => { setView("activity"); setMoreNavOpen(false); }}
                      aria-current={view === "activity" ? "page" : undefined}
                      className="flex min-h-11 w-full items-center gap-3 rounded px-3 text-left text-sm text-ink hover:bg-surface-2"
                    >
                      <IconLog size={17} /> Activity log
                    </button>
                  </div>
                )}
              </li>
            </ul>
          </nav>
        </>
      )}

      {exportOpen && <ErrorBoundary area="Export" onClose={closeExport}><Suspense fallback={null}><ExportDialog snapshot={exportSnapshot} onClose={closeExport} /></Suspense></ErrorBoundary>}

      {detailCard && (
        <ErrorBoundary area="Card details" onClose={() => setDetailCard(null)}><Suspense fallback={null}><CardDetailDrawer card={detailCard} onClose={() => setDetailCard(null)} /></Suspense></ErrorBoundary>
      )}

    </div>
  );
}
