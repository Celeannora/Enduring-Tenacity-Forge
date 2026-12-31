import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { loadAISettings, saveAISettings, type AISettings } from "../lib/ai/provider";
import { makeProvider } from "../lib/ai/factory";
import { listModelsFor } from "../lib/ai/models";

interface Props {
  /** Called after settings are saved (the drawer uses this to close itself). */
  onSaved?: () => void;
  idPrefix?: string;
}

/**
 * AI provider configuration: provider choice, API keys / base URLs, model
 * picking, and a connection test. Shared by the generator's settings drawer
 * and the Settings view so there is one source of truth for AI settings.
 */
export function AISettingsForm({ onSaved, idPrefix = "ai-settings" }: Props) {
  const controlId = (name: string) => `${idPrefix}-${name}`;
  const [settings, setSettings] = useState<AISettings>(() => loadAISettings());
  const [testStatus, setTestStatus] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);

  const update = <K extends keyof AISettings>(key: K, value: AISettings[K]) =>
    setSettings((s) => ({ ...s, [key]: value }));

  const onSave = () => {
    saveAISettings(settings);
    setSavedFlash(true);
    window.setTimeout(() => setSavedFlash(false), 2000);
    onSaved?.();
  };

  const onTest = async () => {
    setTesting(true);
    setTestStatus(null);
    try {
      const provider = makeProvider(settings);
      if (!provider) {
        setTestStatus("Provider is set to None.");
        return;
      }
      const ready = await provider.isReady();
      setTestStatus(
        ready
          ? `OK — ${provider.label} is reachable.`
          : `Provider not ready — check API key / server URL.`
      );
    } catch (e) {
      setTestStatus(`Error: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="space-y-4 text-sm text-ink">
      <div>
        <label htmlFor={controlId("provider")} className="mb-1 block text-xs font-medium text-ink-muted">Provider</label>
        <select
          id={controlId("provider")}
          value={settings.providerId}
          onChange={(e) => update("providerId", e.target.value as AISettings["providerId"])}
          className="w-full rounded-md border border-line-strong bg-surface-1 px-2 py-1.5"
        >
          <option value="none">None (offline only)</option>
          <option value="ollama">Ollama</option>
          <option value="custom">Custom API (OpenAI-compatible)</option>
        </select>
      </div>

      {settings.providerId === "ollama" && (
        <>
          <div>
            <label htmlFor={controlId("ollama-base-url")} className="mb-1 block text-xs font-medium text-ink-muted">Base URL</label>
            <input
              id={controlId("ollama-base-url")}
              value={settings.ollamaBaseUrl ?? "http://localhost:11434"}
              onChange={(e) => update("ollamaBaseUrl", e.target.value)}
              className="w-full rounded-md border border-line-strong bg-surface-1 px-2 py-1.5 font-mono text-xs"
            />
          </div>
          <ModelPicker
            id={controlId("ollama-model")}
            label="Model"
            value={settings.ollamaModel ?? "llama3.1:8b"}
            onChange={(v) => update("ollamaModel", v)}
            fetcher={() => listModelsFor(settings)}
            deps={[settings.ollamaBaseUrl ?? ""]}
            fallback="llama3.1:8b"
            hint={<>Run <code>ollama serve</code> locally and <code>ollama pull &lt;name&gt;</code> to add models.</>}
          />
        </>
      )}

      {settings.providerId === "custom" && (
        <>
          <div>
            <label htmlFor={controlId("custom-base-url")} className="mb-1 block text-xs font-medium text-ink-muted">Base URL</label>
            <input
              id={controlId("custom-base-url")}
              value={settings.customBaseUrl ?? "http://localhost:8080"}
              onChange={(e) => update("customBaseUrl", e.target.value)}
              placeholder="http://localhost:8080 (llama.cpp) or http://localhost:1234 (LM Studio) — any OpenAI-compatible server"
              className="w-full rounded-md border border-line-strong bg-surface-1 px-2 py-1.5 font-mono text-xs"
            />
            <p className="mt-1 text-sm text-ink-subtle">
              Enter the server root only (e.g. <code>http://localhost:1234</code>). A trailing <code>/v1</code> is stripped automatically.
            </p>
          </div>
          <div>
            <label htmlFor={controlId("custom-api-key")} className="mb-1 block text-xs font-medium text-ink-muted">API Key (optional)</label>
            <input
              id={controlId("custom-api-key")}
              type="password"
              value={settings.customApiKey ?? ""}
              onChange={(e) => update("customApiKey", e.target.value)}
              placeholder="(blank for unauthenticated local servers)"
              className="w-full rounded-md border border-line-strong bg-surface-1 px-2 py-1.5 font-mono text-xs"
            />
          </div>
          <ModelPicker
            id={controlId("custom-model")}
            label="Model"
            value={settings.customModel ?? "local"}
            onChange={(v) => update("customModel", v)}
            fetcher={() => listModelsFor(settings)}
            deps={[settings.customBaseUrl ?? "", settings.customApiKey ?? ""]}
            fallback="local"
          />
          <div>
            <label className="flex items-center gap-2 text-xs font-medium text-ink-muted">
              <input
                type="checkbox"
                checked={settings.customUseJsonSchema ?? false}
                onChange={(e) => update("customUseJsonSchema", e.target.checked)}
                className="h-3.5 w-3.5 rounded border-line-strong bg-surface-1"
              />
              Constrain output to JSON schema
            </label>
            <p className="mt-1 text-sm text-ink-subtle">
              Sends <code>response_format: json_schema</code> for stricter deck JSON. Leave off unless your
              server supports it — some local models hang under grammar-constrained JSON mode.
            </p>
          </div>
        </>
      )}

      <div className="flex flex-wrap items-center gap-2 pt-2">
        <button
          onClick={onTest}
          disabled={testing || settings.providerId === "none"}
          className="rounded-lg border border-line-strong bg-surface-1 px-3 py-1.5 text-xs hover:bg-surface-2 disabled:opacity-50"
        >
          {testing ? "Testing…" : "Test Connection"}
        </button>
        <button
          onClick={onSave}
          className="ml-auto rounded-lg bg-gold text-on-accent px-4 py-1.5 text-xs font-medium hover:bg-gold-light"
        >
          Save
        </button>
        {savedFlash && <span role="status" className="text-xs text-ink-muted">Saved.</span>}
      </div>

      {testStatus && (
        <div className="rounded-md border border-line bg-surface-1/60 p-2 text-xs text-ink">
          {testStatus}
        </div>
      )}
    </div>
  );
}

interface ModelPickerProps {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  fetcher: () => Promise<string[]>;
  deps: unknown[];
  fallback: string;
  hint?: ReactNode;
}

function ModelPicker({ id, label, value, onChange, fetcher, deps, fallback, hint }: ModelPickerProps) {
  const [models, setModels] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [manual, setManual] = useState(false);
  const latest = useRef({ value, manual, onChange, fallback, fetcher });
  const requestId = useRef(0);
  latest.current = { value, manual, onChange, fallback, fetcher };

  const refresh = useCallback(async () => {
    const id = ++requestId.current;
    const load = latest.current.fetcher;
    const valueAtStart = latest.current.value;
    setLoading(true);
    setError(null);
    try {
      const list = await load();
      if (id !== requestId.current) return;
      setModels(list);
      if (list.length === 0) setError("No models found.");
      else {
        const current = latest.current;
        if (!list.includes(current.value) && !current.manual && current.value === valueAtStart) {
          current.onChange(list[0] ?? current.fallback);
        }
      }
    } catch (e) {
      if (id === requestId.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, deps);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const showManual = manual || models.length === 0;

  return (
    <div>
      <div className="mb-1 flex items-center justify-between">
        <label htmlFor={id} className="block text-xs font-medium text-ink-muted">{label}</label>
        <div className="flex items-center gap-2 text-xs">
          <button
            type="button"
            onClick={refresh}
            disabled={loading}
            className="text-flame hover:text-flame-light disabled:opacity-50"
          >
            {loading ? "Loading…" : "↻ Refresh"}
          </button>
          <button
            type="button"
            onClick={() => setManual((m) => !m)}
            className="text-ink-subtle hover:text-ink"
          >
            {showManual ? "Pick from list" : "Custom…"}
          </button>
        </div>
      </div>
      {showManual ? (
        <input
          id={id}
          value={value}
          onChange={(e) => { setManual(true); onChange(e.target.value); }}
          placeholder={fallback}
          className="w-full rounded-md border border-line-strong bg-surface-1 px-2 py-1.5 font-mono text-xs"
        />
      ) : (
        <select
          id={id}
          value={models.includes(value) ? value : ""}
          onChange={(e) => onChange(e.target.value)}
          className="w-full rounded-md border border-line-strong bg-surface-1 px-2 py-1.5 font-mono text-xs"
        >
          {!models.includes(value) && <option value="">— select model —</option>}
          {models.map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
      )}
      {error && <p className="mt-1 text-sm text-ember-ink">{error} — use Custom… to enter manually.</p>}
      {hint && <p className="mt-1 text-sm text-ink-subtle">{hint}</p>}
    </div>
  );
}
