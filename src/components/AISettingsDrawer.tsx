import { AISettingsForm } from "./AISettingsForm";
import { useDialog } from "./ui/useDialog";

interface Props {
  onClose: () => void;
}

/** Overlay version of the AI provider settings, opened from the generator. */
export function AISettingsDrawer({ onClose }: Props) {
  const ref = useDialog(onClose);
  return (
    <div
      ref={ref}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex items-end justify-end bg-abyss/50 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="AI provider settings"
    >
      <div
        className="h-full w-full max-w-md overflow-y-auto border-l border-line bg-abyss p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-6 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-ink">AI Provider Settings</h2>
          <button
            onClick={onClose}
            className="text-ink-subtle hover:text-ink"
            aria-label="Close"
          >
            ✕
          </button>
        </div>
        <AISettingsForm idPrefix="generator-ai-settings" onSaved={onClose} />
      </div>
    </div>
  );
}
