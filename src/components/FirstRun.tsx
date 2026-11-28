import { BulkImporter } from "./BulkImporter";
import { BrandMark } from "./ui/brand";

/** Shown instead of an empty card list until the one-time card download has finished. */
export function FirstRun({ onDone }: { onDone: () => void }) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col items-center gap-6 px-4 py-6 text-center sm:py-16">
      <span className="hidden sm:block"><BrandMark size={88} /></span>
      <div className="space-y-3">
        <h1 className="font-display-caps text-3xl text-parchment sm:text-4xl">Enduring Tenacity</h1>
        <p className="text-base text-ink-muted">Build a Standard deck, check it, and test it against the meta, all on this computer.</p>
      </div>
      <ol className="hidden w-full grid-cols-3 gap-2 text-left text-sm sm:grid" aria-label="How it works">
        <li className="panel p-3"><span className="eyebrow">Step 1</span><p className="mt-1 text-ink">Download card data once</p></li>
        <li className="panel p-3"><span className="eyebrow">Step 2</span><p className="mt-1 text-ink">Pick colors and a play style</p></li>
        <li className="panel p-3"><span className="eyebrow">Step 3</span><p className="mt-1 text-ink">Test it against top decks</p></li>
      </ol>
      <div className="w-full text-left">
        <BulkImporter variant="first-run" onImportDone={onDone} />
      </div>
    </div>
  );
}
