import { useMemo, useState } from "react";
import { ForgeSimPanel } from "./ForgeSimPanel";
import { Bo3Panel } from "./Bo3Panel";
import { SideboardPlanPanel } from "./SideboardPlanPanel";
import { MatchTrackerPanel } from "./MatchTrackerPanel";
import { Tabs, TabPanel } from "./ui/Tabs";
import { useMainboardEntries, useSideboardEntries } from "../store/deckStore";

type TestTab = "simulate" | "bo3" | "sideboard" | "matches";
const TABS: { id: TestTab; label: string }[] = [
  { id: "simulate", label: "Simulate vs. the meta" },
  { id: "bo3", label: "Best-of-3 tracker" },
  { id: "sideboard", label: "Sideboard plan" },
  { id: "matches", label: "Match log" },
];

export function TestView({ activeDeckId, onBack, onExport }: { activeDeckId: string; onBack: () => void; onExport: () => void }) {
  const [tab, setTab] = useState<TestTab>("simulate");
  const main = useMainboardEntries();
  const side = useSideboardEntries();
  const mainCards = useMemo(() => main.map((e) => e.card), [main]);
  const sideCards = useMemo(() => side.map((e) => e.card), [side]);
  return (
    <div className="mx-auto w-full max-w-6xl space-y-4 p-4 sm:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <Tabs items={TABS} value={tab} onChange={setTab} label="Test tools" idPrefix="test" className="w-full overflow-x-auto sm:w-auto sm:flex-1" />
        <div className="hidden gap-2 sm:flex">
          <button type="button" className="btn-secondary" onClick={onBack}>Back to Build</button>
          <button type="button" className="btn-secondary" onClick={onExport}>Export deck</button>
        </div>
      </div>
      {/* Panels stay mounted so a running simulation survives tab changes. */}
      <TabPanel idPrefix="test" id="simulate" active={tab === "simulate"}><ForgeSimPanel /></TabPanel>
      <TabPanel idPrefix="test" id="bo3" active={tab === "bo3"}><Bo3Panel deckId={activeDeckId} /></TabPanel>
      <TabPanel idPrefix="test" id="sideboard" active={tab === "sideboard"}><SideboardPlanPanel mainboard={mainCards} sideboard={sideCards} /></TabPanel>
      <TabPanel idPrefix="test" id="matches" active={tab === "matches"}><MatchTrackerPanel /></TabPanel>
    </div>
  );
}
