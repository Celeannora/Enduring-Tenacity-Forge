export interface AIChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/**
 * Structured-output schema passed to providers that support constrained JSON
 * generation (OpenAI `json_schema`, Ollama `format`, optionally llama.cpp).
 * When present the provider asks the model to emit JSON matching `schema`,
 * which nearly eliminates parse failures and the regex salvage path.
 */
export interface AIJsonSchema {
  /** Schema name (required by OpenAI's json_schema response_format). */
  name: string;
  /** JSON Schema object describing the expected response shape. */
  schema: Record<string, unknown>;
  /** When true, request strict adherence (OpenAI structured outputs). */
  strict?: boolean;
}

/** Retry/backoff tuning for transient provider failures. */
export interface RetryOptions {
  /** Total attempts including the first (default 3). */
  maxAttempts?: number;
  /** Base backoff delay in ms (default 600). */
  baseDelayMs?: number;
  /** Maximum backoff delay in ms (default 8000). */
  maxDelayMs?: number;
  /** Apply full jitter to backoff delays (default true). */
  jitter?: boolean;
}

export interface AIGenerationRequest {
  messages: AIChatMessage[];
  /** Lower = more deterministic. */
  temperature?: number;
  /** Soft cap on output tokens. */
  maxTokens?: number;
  /** Abort signal from the UI, used for cancel buttons and navigation cleanup. */
  signal?: AbortSignal;
  /** Provider-level timeout guard. Defaults are provider-specific. */
  timeoutMs?: number;
  /** Optional structured-output schema for providers that support it. */
  jsonSchema?: AIJsonSchema;
  /** Optional per-request retry override. */
  retry?: RetryOptions;
}


export interface AIProvider {
  readonly id: string;
  readonly label: string;
  /** True if the provider is ready to use (e.g. API key set, server reachable). */
  isReady(): Promise<boolean>;
  generate(req: AIGenerationRequest): Promise<string>;
  /** Optional streaming variant. If absent, the orchestrator falls back to generate(). */
  generateStream?(req: AIGenerationRequest, onToken: (chunk: string) => void): Promise<string>;
}

export interface AISettings {
  providerId: "openai" | "ollama" | "custom" | "none";
  openaiApiKey?: string;
  openaiModel?: string;       // default "gpt-4o-mini"
  ollamaBaseUrl?: string;     // default "http://localhost:11434"
  ollamaModel?: string;       // default "llama3.1:8b"
  // Generic OpenAI-compatible endpoint (any server exposing /v1/chat/completions).
  customBaseUrl?: string;     // default "http://localhost:8080"
  customModel?: string;       // default "local"
  customApiKey?: string;      // optional bearer for authenticated servers
  /**
   * Opt-in: send the structured-output JSON schema to the custom endpoint via
   * `response_format: { type: "json_schema" }`. Off by default because many local
   * loadouts hang or refuse to emit tokens under grammar-constrained JSON mode;
   * enable only when the backend is known to support it.
   */
  customUseJsonSchema?: boolean;
  // Legacy llama.cpp-specific fields, kept only so settings saved before the
  // provider was generalized to "custom" can be migrated on load.
  llamaCppBaseUrl?: string;
  llamaCppModel?: string;
  llamaCppApiKey?: string;
  llamaCppUseJsonSchema?: boolean;
  /**
   * Optional per-provider output-token cap. When a request does not specify
   * `maxTokens`, providers fall back to this value (and then their own default).
   */
  maxTokens?: number;
  /**
   * Optional per-provider request timeout in ms. When a request does not
   * specify `timeoutMs`, providers use this value (and then the 120s default).
   */
  requestTimeoutMs?: number;
}

const STORAGE_KEY = "mtg.ai.settings";

const DEFAULT_SETTINGS: AISettings = {
  providerId: "none",
  openaiModel: "gpt-4o-mini",
  ollamaBaseUrl: "http://localhost:11434",
  ollamaModel: "llama3.1:8b",
  customBaseUrl: "http://localhost:8080",
  customModel: "local",
  llamaCppBaseUrl: "http://localhost:8080",
  llamaCppModel: "local",
};

export function loadAISettings(): AISettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<AISettings>;
    const settings = { ...DEFAULT_SETTINGS, ...parsed };
    // Local only for now: a previously saved cloud (OpenAI) selection falls
    // back to "none". The provider code is kept dormant so it can be
    // re-enabled later; its stored key/model are left untouched.
    if (settings.providerId === "openai") settings.providerId = "none";
    // Migrate the former llama.cpp-only provider to the generic custom
    // OpenAI-compatible endpoint, carrying over any custom values already set.
    if ((parsed.providerId as string) === "llamacpp") {
      settings.providerId = "custom";
      if (parsed.customBaseUrl === undefined) settings.customBaseUrl = parsed.llamaCppBaseUrl;
      if (parsed.customModel === undefined) settings.customModel = parsed.llamaCppModel;
      if (parsed.customApiKey === undefined) settings.customApiKey = parsed.llamaCppApiKey;
      if (parsed.customUseJsonSchema === undefined) settings.customUseJsonSchema = parsed.llamaCppUseJsonSchema;
    }
    return settings;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveAISettings(settings: AISettings): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
}

export function withTimeoutSignal(signal: AbortSignal | undefined, timeoutMs = 120_000): AbortSignal {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(new DOMException("AI request timed out", "TimeoutError")), timeoutMs);
  const abort = () => controller.abort(signal?.reason ?? new DOMException("AI request aborted", "AbortError"));
  if (signal?.aborted) abort();
  else signal?.addEventListener("abort", abort, { once: true });
  controller.signal.addEventListener("abort", () => window.clearTimeout(timeout), { once: true });
  return controller.signal;
}