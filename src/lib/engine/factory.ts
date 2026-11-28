import { SidecarEngine, type SidecarDeps } from "./sidecarClient";
import type { EngineSettings, SimulationEngine } from "./types";

/**
 * Build the configured engine, mirroring src/lib/ai/factory.ts.
 * Returns null for "none" (the default): engine features stay off and the app
 * behaves exactly as a static PWA.
 */
export function makeEngine(settings: EngineSettings, deps?: SidecarDeps): SimulationEngine | null {
  switch (settings.engineId) {
    case "forge":
    case "xmage":
      return new SidecarEngine(settings.engineId, settings, deps);
    case "none":
    default:
      return null;
  }
}
