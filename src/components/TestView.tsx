import { useState } from "react";
import { ForgeSimPanel } from "./ForgeSimPanel";
import { RealMatchesPanel } from "./RealMatchesPanel";
import { SideboardPlanPanel } from "./SideboardPlanPanel";
import { TestRunReset } from "./TestRunReset";
import { Tabs, TabPanel } from "./ui/Tabs";
import { useMainboardEntries, useSideboardEntries } from "../store/deckStore";

type TestTab = "simulate" | "matches";
const TABS: { id: TestTab; label: string }[] = [
  { id: "simulate", label: "Simulate vs. the meta" },
  { id: "matches", label: "Real matches" },
];

export function TestView({ onBack, onExport }: { activeDeckId?: string; onBack: () => void; onExport: () => void }) {
  const [tab, setTab] = useState<TestTab>("simulate");
  const main = useMainboardEntries();
  const side = useSideboardEntries();
  return (
    <div className="mx-auto w-full max-w-6xl space-y-4 p-4 sm:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <Tabs items={TABS} value={tab} onChange={setTab} label="Test tools" idPrefix="test" className="w-full overflow-x-auto sm:w-auto sm:flex-1" />
        {tab === "simulate" && <TestRunReset />}
        <div className="flex gap-2">
          <button type="button" className="btn-secondary" onClick={onBack}>Back to deck</button>
          <button type="button" className="btn-secondary" onClick={onExport}>Export deck</button>
        </div>
      </div>
      {/* Panels stay mounted so a running simulation survives tab changes. */}
      <TabPanel idPrefix="test" id="simulate" active={tab === "simulate"}><ForgeSimPanel /></TabPanel>
      <TabPanel idPrefix="test" id="matches" active={tab === "matches"}>
        <div className="grid gap-4 lg:grid-cols-2">
          <RealMatchesPanel />
          <SideboardPlanPanel mainboard={main} sideboard={side} />
        </div>
      </TabPanel>
    </div>
  );
}
