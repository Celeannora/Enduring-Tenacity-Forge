package etf.bridge;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayDeque;
import java.util.Base64;
import java.util.Deque;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import com.google.gson.JsonObject;
import com.sun.net.httpserver.Headers;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import forge.game.Game;
import forge.game.GameEndReason;

/**
 * forge-bridge: Enduring-Tenacity-Forge engine bridge, protocol v1
 * (docs/engine-protocol.md). Run with the Forge folder as working directory:
 *
 *   java -cp forge-gui-desktop-<v>-jar-with-dependencies.jar:forge-bridge.jar etf.bridge.Main
 *        [--port 17280] [--allow-origin http://localhost:5173] [--session-file path] [--parent-pid pid]
 *        [--engines N]   start N engines (this one plus N-1 worker processes); the app can change it
 *        [--worker]      internal: a pool worker started by the main bridge
 */
public final class Main {
    static final String BRIDGE_VERSION = "0.1.0";
    static final int MAX_REQUEST_BYTES = 256 * 1024;
    static final int MAX_QUEUED_JOBS = 64;
    static final int MAX_KEPT_JOBS = 64;
    static final Pattern JOB_PATH = Pattern.compile("^/v1/jobs/([A-Za-z0-9_-]{1,64})$");

    private final ForgeEngine engine = new ForgeEngine();
    private final String token;
    private final Set<String> allowedOrigins;
    private final int port;
    private volatile String state = "loading"; // loading | ready | failed
    private volatile String stateMessage = "Loading Forge card database...";
    private final ExecutorService worker = Executors.newCachedThreadPool(r -> {
        Thread t = new Thread(r, "forge-bridge-jobs");
        t.setDaemon(true);
        return t;
    });
    private final boolean workerMode;
    private final EnginePool pool;
    private final Map<String, Job> jobs = new ConcurrentHashMap<>();
    private final Deque<String> jobOrder = new ArrayDeque<>();
    private final AtomicInteger active = new AtomicInteger();

    Main(int port, Set<String> allowedOrigins, String token, boolean workerMode, int engines) {
        this.port = port;
        this.allowedOrigins = allowedOrigins;
        this.token = token;
        this.workerMode = workerMode;
        this.pool = workerMode ? null : new EnginePool(engine, engines);
    }

    // ── jobs ────────────────────────────────────────────────────────────────

    final class Job implements ForgeEngine.Progress {
        final String id;
        final int total;
        volatile String status = "queued";
        volatile int completed = 0;
        volatile Object result;
        volatile Map<String, Object> error;
        volatile boolean cancel;
        volatile Game current;

        Job(String id, int total) { this.id = id; this.total = total; }

        @Override public boolean cancelled() { return cancel; }
        @Override public void gameFinished(int n) { completed = n; }
        @Override public void currentGame(Game g) { current = g; }
        /** Set while the job runs on a pool worker, so a cancel can be forwarded. */
        volatile Runnable remoteCancel;

        Map<String, Object> view() {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("jobId", id);
            m.put("status", status);
            m.put("progress", Map.of("gamesCompleted", Math.min(completed, total), "gamesTotal", total));
            if ("done".equals(status) && result != null) m.put("result", result);
            if ("failed".equals(status) && error != null) m.put("error", error);
            return m;
        }
    }

    static String randomId(int bytes) {
        byte[] b = new byte[bytes];
        new SecureRandom().nextBytes(b);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(b);
    }

    private synchronized void remember(Job job) {
        jobs.put(job.id, job);
        jobOrder.addLast(job.id);
        while (jobOrder.size() > MAX_KEPT_JOBS) {
            String old = jobOrder.peekFirst();
            Job j = jobs.get(old);
            if (j != null && ("queued".equals(j.status) || "running".equals(j.status))) break;
            jobOrder.removeFirst();
            jobs.remove(old);
        }
    }

    private Job submit(JsonObject req) {
        int games = (int) Json.integer(req, "games", 1, ForgeEngine.MAX_GAMES_PER_JOB);
        if (active.get() >= MAX_QUEUED_JOBS) return null;
        Job job = new Job(randomId(12), games);
        active.incrementAndGet();
        remember(job);
        worker.submit(() -> {
            try {
                if (job.cancel) { job.status = "cancelled"; return; }
                job.status = "running";
                Object r = pool == null ? engine.runMatchup(req, job) : pool.run(req, job);
                if (job.cancel || r == null) {
                    job.status = "cancelled";
                } else {
                    job.result = r;
                    job.completed = job.total;
                    job.status = "done";
                }
            } catch (Json.BadRequest ex) {
                job.error = Map.of("code", "bad_request", "message", ex.getMessage());
                job.status = "failed";
            } catch (Throwable ex) {
                ex.printStackTrace();
                job.error = Map.of("code", "internal", "message", String.valueOf(ex.getMessage() == null ? ex : ex.getMessage()));
                job.status = "failed";
            } finally {
                active.decrementAndGet();
            }
        });
        return job;
    }

    // ── HTTP ────────────────────────────────────────────────────────────────

    private static void send(HttpExchange ex, int status, Object body) throws IOException {
        byte[] bytes = body == null ? new byte[0] : Json.write(body).getBytes(StandardCharsets.UTF_8);
        Headers h = ex.getResponseHeaders();
        if (body != null) h.set("Content-Type", "application/json; charset=utf-8");
        h.set("Cache-Control", "no-store");
        h.set("X-Content-Type-Options", "nosniff");
        ex.sendResponseHeaders(status, bytes.length == 0 ? -1 : bytes.length);
        if (bytes.length > 0) try (OutputStream os = ex.getResponseBody()) { os.write(bytes); }
        ex.close();
    }

    private static String readBody(HttpExchange ex) throws IOException {
        try (InputStream in = ex.getRequestBody()) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
                if (out.size() > MAX_REQUEST_BYTES) return null;
            }
            return out.toString(StandardCharsets.UTF_8);
        }
    }

    private boolean hostAllowed(HttpExchange ex) {
        String host = ex.getRequestHeaders().getFirst("Host");
        if (host == null) return false;
        return host.equals("127.0.0.1:" + port) || host.equals("localhost:" + port) || host.equals("[::1]:" + port);
    }

    private boolean tokenOk(HttpExchange ex) {
        String auth = ex.getRequestHeaders().getFirst("Authorization");
        if (auth == null || !auth.startsWith("Bearer ")) return false;
        return MessageDigest.isEqual(auth.substring(7).getBytes(StandardCharsets.UTF_8), token.getBytes(StandardCharsets.UTF_8));
    }

    private void handle(HttpExchange ex) throws IOException {
        try {
            String method = ex.getRequestMethod();
            String path = ex.getRequestURI().getPath();
            String origin = ex.getRequestHeaders().getFirst("Origin");

            if (!hostAllowed(ex)) { send(ex, 403, Json.error("forbidden_origin", "Unexpected Host header.")); return; }
            if (origin != null) {
                if (!allowedOrigins.contains(origin)) { send(ex, 403, Json.error("forbidden_origin", "Origin not allowed.")); return; }
                Headers h = ex.getResponseHeaders();
                h.set("Access-Control-Allow-Origin", origin);
                h.set("Vary", "Origin");
            }
            if ("OPTIONS".equals(method)) {
                Headers h = ex.getResponseHeaders();
                h.set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
                h.set("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept");
                h.set("Access-Control-Max-Age", "600");
                if ("true".equals(ex.getRequestHeaders().getFirst("Access-Control-Request-Private-Network"))) {
                    h.set("Access-Control-Allow-Private-Network", "true");
                }
                send(ex, 204, null);
                return;
            }

            // Session discovery: lets the app on an allowed origin pick up the per-launch token.
            if ("GET".equals(method) && "/v1/session".equals(path)) {
                Map<String, Object> m = new LinkedHashMap<>();
                m.put("protocol", 1);
                m.put("engine", "forge");
                m.put("state", state);
                m.put("message", stateMessage);
                if (!workerMode) m.put("token", token);
                send(ex, 200, m);
                return;
            }

            if (!tokenOk(ex)) { send(ex, 401, Json.error("unauthorized", "Missing or wrong bearer token.")); return; }
            if (!"ready".equals(state)) {
                ex.getResponseHeaders().set("Retry-After", "2");
                send(ex, "failed".equals(state) ? 500 : 503, Json.error("failed".equals(state) ? "internal" : "busy", stateMessage));
                return;
            }

            if ("GET".equals(method) && "/v1/capabilities".equals(path)) {
                send(ex, 200, engine.capabilities(BRIDGE_VERSION, pool == null ? 1 : pool.ready(), pool != null));
                return;
            }
            if (pool != null && "/v1/pool".equals(path) && ("GET".equals(method) || "POST".equals(method))) {
                if ("POST".equals(method)) {
                    String body = readBody(ex);
                    if (body == null) { send(ex, 413, Json.error("payload_too_large", "Request exceeds 256 KiB.")); return; }
                    JsonObject req = Json.parseObject(body);
                    pool.resize((int) Json.integer(req, "engines", 1, EnginePool.hardMax()));
                }
                send(ex, 200, pool.view());
                return;
            }
            if ("POST".equals(method) && ("/v1/decks/check".equals(path) || "/v1/matchups".equals(path))) {
                String body = readBody(ex);
                if (body == null) { send(ex, 413, Json.error("payload_too_large", "Request exceeds 256 KiB.")); return; }
                JsonObject req = Json.parseObject(body);
                if ("/v1/decks/check".equals(path)) {
                    List<Map<String, Object>> cards = engine.checkDeck(Json.obj(req, "deck"));
                    send(ex, 200, Map.of("cards", cards));
                } else {
                    Job job = submit(req);
                    if (job == null) {
                        ex.getResponseHeaders().set("Retry-After", "5");
                        send(ex, 429, Json.error("busy", "Too many queued matchups; try again shortly."));
                    } else {
                        send(ex, 202, Map.of("jobId", job.id));
                    }
                }
                return;
            }
            Matcher m = JOB_PATH.matcher(path);
            if (m.matches()) {
                Job job = jobs.get(m.group(1));
                if (job == null) { send(ex, 404, Json.error("not_found", "No such job.")); return; }
                if ("GET".equals(method)) { send(ex, 200, job.view()); return; }
                if ("DELETE".equals(method)) {
                    job.cancel = true;
                    Runnable rc = job.remoteCancel;
                    if (rc != null) rc.run();
                    Game g = job.current;
                    if (g != null) {
                        try { g.setGameOver(GameEndReason.Draw); } catch (RuntimeException ignored) { /* best effort */ }
                    }
                    if ("queued".equals(job.status)) job.status = "cancelled";
                    send(ex, 204, null);
                    return;
                }
            }
            send(ex, 404, Json.error("not_found", "Unknown endpoint."));
        } catch (Json.BadRequest bad) {
            send(ex, 400, Json.error("bad_request", bad.getMessage()));
        } catch (Throwable t) {
            t.printStackTrace();
            send(ex, 500, Json.error("internal", "Internal bridge error."));
        }
    }

    void start(Path sessionFile) throws IOException {
        HttpServer server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), port), 32);
        server.createContext("/", this::handle);
        server.setExecutor(Executors.newFixedThreadPool(4, r -> {
            Thread t = new Thread(r, "forge-bridge-http");
            t.setDaemon(true);
            return t;
        }));
        server.start();
        System.out.println("[forge-bridge] listening on http://127.0.0.1:" + port + " (origins " + allowedOrigins + ")");
        if (sessionFile != null) {
            Files.createDirectories(sessionFile.toAbsolutePath().getParent());
            Files.writeString(sessionFile, Json.write(Map.of("baseUrl", "http://127.0.0.1:" + port, "token", token)), StandardCharsets.UTF_8);
        }
        try {
            long t0 = System.nanoTime();
            engine.initialize();
            state = "ready";
            stateMessage = "Forge " + engine.version() + " ready.";
            if (pool != null) pool.start();
            System.out.println("[forge-bridge] " + stateMessage + " Card database loaded in " + (System.nanoTime() - t0) / 1_000_000 + " ms.");
        } catch (Throwable t) {
            t.printStackTrace();
            state = "failed";
            stateMessage = "Forge failed to start: " + t;
        }
    }

    /** Exit when the launching console goes away (for example, its window was closed). */
    private static void watchParent(long pid) {
        java.util.Optional<ProcessHandle> parent = ProcessHandle.of(pid);
        if (parent.isEmpty()) {
            System.err.println("[forge-bridge] parent process " + pid + " is not running; exiting.");
            System.exit(3);
        }
        Thread t = new Thread(() -> {
            parent.get().onExit().join();
            System.out.println("[forge-bridge] launcher exited; shutting down.");
            System.exit(0);
        }, "forge-bridge-parent-watch");
        t.setDaemon(true);
        t.start();
    }

    public static void main(String[] args) throws Exception {
        int port = 17280;
        Set<String> origins = new java.util.LinkedHashSet<>(List.of("http://localhost:5173", "http://127.0.0.1:5173"));
        Path sessionFile = null;
        long parentPid = -1;
        boolean workerMode = false;
        int engines = 1;
        for (int i = 0; i < args.length; i++) {
            switch (args[i]) {
                case "--port" -> port = Integer.parseInt(args[++i]);
                case "--allow-origin" -> origins.add(args[++i]);
                case "--session-file" -> sessionFile = Path.of(args[++i]);
                case "--parent-pid" -> parentPid = Long.parseLong(args[++i]);
                case "--worker" -> workerMode = true;
                case "--engines" -> engines = Integer.parseInt(args[++i]);
                default -> {
                    System.err.println("Unknown argument: " + args[i]);
                    System.exit(2);
                }
            }
        }
        if (parentPid > 0) watchParent(parentPid);
        String token = System.getenv("ETF_ENGINE_TOKEN");
        if (token == null || token.length() < 16) {
            if (workerMode) { System.err.println("Workers need ETF_ENGINE_TOKEN."); System.exit(2); }
            token = randomId(32);
        }
        if (workerMode) origins.clear();
        new Main(port, Set.copyOf(origins), token, workerMode, engines).start(sessionFile);
        Thread.currentThread().join();
    }
}
