import { ActivityLogPanel } from "./ActivityLogPanel";

/** Standalone destination for the app's activity log. */
export function ActivityLogView() {
  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 p-4 sm:p-8">
      <div>
        <h1 className="text-xl font-semibold text-ink">Activity log</h1>
        <p className="mt-1 text-sm text-ink-muted">
          What the app has been doing. Copy it into a bug report if something goes wrong.
        </p>
      </div>
      <section aria-label="Activity log" className="rounded-xl border border-line bg-surface-1 p-4 sm:p-6">
        <ActivityLogPanel />
      </section>
    </div>
  );
}
