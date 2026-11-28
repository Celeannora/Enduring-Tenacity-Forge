import { useState } from "react";
import { DeckListPanel } from "./DeckListPanel";
import { DeckImportPanel } from "./DeckImportPanel";
import { DeckComparePanel } from "./DeckComparePanel";
import { Tabs, TabPanel } from "./ui/Tabs";
import type { DeckImportResult } from "../lib/deckParser";

type DecksTab = "saved" | "import" | "compare";
const TABS: { id: DecksTab; label: string }[] = [
  { id: "saved", label: "Saved decks" },
  { id: "import", label: "Import a decklist" },
  { id: "compare", label: "Compare two decks" },
];

export function MyDecksView({ onOpenDeck, onImported }: { onOpenDeck: () => void; onImported: (r: DeckImportResult) => void }) {
  const [tab, setTab] = useState<DecksTab>("saved");
  return (
    <div className="mx-auto flex h-full w-full max-w-6xl flex-col gap-4 p-4 sm:p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 className="font-display-caps text-xl text-parchment">My decks</h2>
        <Tabs items={TABS} value={tab} onChange={setTab} label="My decks" idPrefix="decks" variant="segmented" className="max-w-full overflow-x-auto" />
      </div>
      <TabPanel idPrefix="decks" id="saved" active={tab === "saved"} className="panel min-h-[320px] overflow-hidden">
        <DeckListPanel variant="page" onClose={onOpenDeck} />
      </TabPanel>
      <TabPanel idPrefix="decks" id="import" active={tab === "import"}>
        <DeckImportPanel onImported={onImported} />
      </TabPanel>
      <TabPanel idPrefix="decks" id="compare" active={tab === "compare"} className="panel flex min-h-[480px] flex-1 overflow-hidden">
        <DeckComparePanel />
      </TabPanel>
    </div>
  );
}
