import { defineConfig, type Connect, type Plugin, type ResolvedConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * Lets the local app server stop itself when nobody is using it, so closing the
 * browser (or the launcher window) does not leave node and java running.
 *
 * Enabled only when the launcher sets ETF_AUTO_EXIT=1, so `npm run dev` is unaffected.
 * - Open tabs POST /__etf/alive every 15 s and send /__etf/bye when they close.
 * - After the last tab says goodbye the server waits 20 s (long enough for a reload),
 *   then exits with code 0. The launcher treats that as "the app was closed".
 * - Tabs that vanish without a goodbye (crash, killed browser) expire after 3 minutes.
 *   Background tabs can be throttled to one timer per minute, so this must stay well
 *   above 60 s. A sleeping computer does not count as idle time.
 * - ETF_PARENT_PID: exit as soon as the launcher process is gone (window closed).
 */
function lifecycle(): Plugin {
  const AUTO_EXIT = process.env.ETF_AUTO_EXIT === "1";
  const PARENT = Number(process.env.ETF_PARENT_PID || 0);
  const APP_CONTROL = AUTO_EXIT && PARENT > 0;
  const RESTART_EXIT_CODE = 42;
  const TAB_TTL_MS = 180_000;
  const BYE_GRACE_MS = 20_000;
  const TICK_MS = 5_000;
  /** Shared by the dev server and `vite preview` (the launcher serves the pre-built app). */
  const install = (server: { middlewares: Connect.Server; config: ResolvedConfig; close: () => Promise<void> }) => {
    const tabs = new Map<string, number>();
    let everSeen = false;
    let emptySince: number | null = null;
    let lastTick = Date.now();
    const log = (m: string) => server.config.logger.info(`[etf] ${m}`, { timestamp: true });
    const shutdown = (why: string, exitCode = 0) => {
      log(`${why}; stopping the app server.`);
      void server.close().finally(() => process.exit(exitCode));
      setTimeout(() => process.exit(exitCode), 3000).unref();
    };

    server.middlewares.use((req, res, next) => {
      const url = req.url ?? "";
      if (!url.startsWith("/__etf/")) return next();
      const parsed = new URL(url, "http://x");
      const tab = parsed.searchParams.get("tab") ?? "";
      if (parsed.pathname === "/__etf/restart") {
        const origin = req.headers.origin;
        if (origin && new URL(origin).host !== req.headers.host) {
          res.statusCode = 403;
        } else if (req.method !== "POST") {
          res.statusCode = 405;
          res.setHeader("Allow", "POST");
        } else if (!APP_CONTROL) {
          res.statusCode = 409;
        } else {
          res.statusCode = 202;
          res.setHeader("X-ETF-App-Control", "1");
          res.setHeader("Cache-Control", "no-store");
          res.end();
          setTimeout(() => shutdown("restart requested from the app", RESTART_EXIT_CODE), 100).unref();
          return;
        }
        res.setHeader("X-ETF-App-Control", APP_CONTROL ? "1" : "0");
        res.setHeader("Cache-Control", "no-store");
        res.end();
        return;
      }
      if (parsed.pathname === "/__etf/alive" && /^[A-Za-z0-9_-]{6,64}$/.test(tab)) {
        if (!tabs.has(tab)) log(`app tab opened (${tabs.size + 1} open)`);
        tabs.set(tab, Date.now());
        everSeen = true;
        emptySince = null;
      } else if (parsed.pathname === "/__etf/bye") {
        if (tabs.delete(tab)) log(`app tab closed (${tabs.size} open)`);
        if (tabs.size === 0) emptySince = Date.now();
      }
      res.statusCode = 204;
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-ETF-Auto-Exit", AUTO_EXIT ? "1" : "0");
      res.setHeader("X-ETF-App-Control", APP_CONTROL ? "1" : "0");
      res.end();
    });

    if (PARENT > 0) {
      setInterval(() => {
        try { process.kill(PARENT, 0); } catch { shutdown("the launcher window was closed"); }
      }, 2000).unref();
    }
    if (!AUTO_EXIT) return;

    setInterval(() => {
      const now = Date.now();
      // The machine slept: nobody had a chance to send heartbeats, so restart the clocks.
      if (now - lastTick > TICK_MS * 6) {
        for (const k of tabs.keys()) tabs.set(k, now);
        if (emptySince !== null) emptySince = now;
      }
      lastTick = now;
      for (const [k, seen] of tabs) if (now - seen > TAB_TTL_MS) tabs.delete(k);
      if (!everSeen) return;
      if (tabs.size === 0 && emptySince === null) emptySince = now;
      if (tabs.size === 0 && emptySince !== null && now - emptySince >= BYE_GRACE_MS) {
        shutdown("every app tab is closed");
      }
    }, TICK_MS).unref();
  };
  return {
    name: "etf-lifecycle",
    apply: "serve",
    configureServer(server) {
      install(server);
    },
    configurePreviewServer(server) {
      install(server);
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig({
  base: "./",
  plugins: [react(), lifecycle()],
  worker: {
    format: "es",
    rollupOptions: {
      output: {
        manualChunks(id) {
          const modulePath = id.replaceAll(String.fromCharCode(92), "/");
          if (
            modulePath.includes("/src/lib/generator/") ||
            modulePath.includes("/src/lib/analysis/") ||
            modulePath.includes("/src/lib/simulation/")
          ) return "generator-core";
          if (modulePath.includes("/src/lib/meta/")) return "generator-meta";
          if (modulePath.includes("/src/lib/combos/")) return "generator-combos";
        },
      },
    },
  },
  build: {
    target: "es2022",
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: { "react-vendor": ["react", "react-dom"] },
      },
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  preview: {
    port: 5173,
    strictPort: true,
  },
});
