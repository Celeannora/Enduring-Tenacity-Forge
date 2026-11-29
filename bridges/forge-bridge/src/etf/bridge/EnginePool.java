package etf.bridge;

import java.io.File;
import java.lang.management.ManagementFactory;
import java.net.ServerSocket;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

/**
 * Runs matchups on several Forge engines at once. Forge keeps game state in
 * statics (the random generator among them), so games cannot share one JVM;
 * each extra engine is a worker process running this same jar with
 * {@code --worker}. The main bridge is engine 1 and hands jobs to whichever
 * engine is free. A worker that dies or stops making progress is killed,
 * replaced, and its job is retried once on another engine.
 */
final class EnginePool {
    private static final int READY_TIMEOUT_SEC = 180;
    private static final int STALL_GRACE_SEC = 90;

    final class Slot {
        final boolean local;
        final String token = Main.randomId(24);
        volatile int port;
        volatile Process process;
        volatile boolean ready;
        volatile boolean retired;
        Slot(boolean local) { this.local = local; this.ready = local; }
    }

    private final ForgeEngine engine;
    private final List<Slot> slots = new ArrayList<>();
    private final LinkedBlockingQueue<Slot> free = new LinkedBlockingQueue<>();
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
    private volatile int target;

    EnginePool(ForgeEngine engine, int engines) {
        this.engine = engine;
        this.target = Math.max(1, Math.min(hardMax(), engines));
        Slot local = new Slot(true);
        slots.add(local);
    }

    // ── sizing ──────────────────────────────────────────────────────────────

    static int cores() { return Math.max(1, Runtime.getRuntime().availableProcessors()); }

    static long totalMemoryMb() {
        try {
            var os = (com.sun.management.OperatingSystemMXBean) ManagementFactory.getOperatingSystemMXBean();
            return os.getTotalMemorySize() / (1024 * 1024);
        } catch (RuntimeException | LinkageError e) {
            return 8192;
        }
    }

    static int perEngineMb() { return totalMemoryMb() >= 12_288 ? 2048 : 1536; }

    static int hardMax() { return Math.min(16, cores()); }

    /** Every core on small machines, one core left free on larger ones, within memory. */
    static int recommended() {
        int c = cores();
        int byCores = c > 4 ? c - 1 : c;
        long spare = totalMemoryMb() - 4096;
        int byMemory = 1 + (int) Math.max(0, spare / (perEngineMb() + 256));
        return Math.max(1, Math.min(byCores, Math.min(byMemory, hardMax())));
    }

    synchronized int ready() {
        int n = 0;
        for (Slot s : slots) if (s.ready && !s.retired) n++;
        return n;
    }

    synchronized Map<String, Object> view() {
        int starting = 0;
        for (Slot s : slots) if (!s.ready && !s.retired) starting++;
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("engines", target);
        m.put("ready", ready());
        m.put("starting", starting);
        m.put("max", hardMax());
        m.put("recommended", recommended());
        m.put("cores", cores());
        m.put("memoryMb", totalMemoryMb());
        m.put("perEngineMb", perEngineMb());
        return m;
    }

    /** Called once Forge is loaded in the main bridge. */
    void start() {
        free.offer(slots.get(0));
        resize(target);
    }

    synchronized void resize(int engines) {
        target = Math.max(1, Math.min(hardMax(), engines));
        List<Slot> live = new ArrayList<>();
        for (Slot s : slots) if (!s.local && !s.retired) live.add(s);
        int want = target - 1;
        for (int i = live.size(); i < want; i++) {
            Slot s = new Slot(false);
            slots.add(s);
            spawnAsync(s, 0);
        }
        for (int i = live.size() - 1; i >= want; i--) {
            Slot s = live.get(i);
            s.retired = true;
            if (free.remove(s)) destroy(s);
        }
    }

    // ── workers ─────────────────────────────────────────────────────────────

    private static int freePort() throws java.io.IOException {
        try (ServerSocket ss = new ServerSocket(0, 1, java.net.InetAddress.getLoopbackAddress())) { return ss.getLocalPort(); }
    }

    private void spawnAsync(Slot s, int attempt) {
        Thread t = new Thread(() -> spawn(s, attempt), "forge-bridge-pool-start");
        t.setDaemon(true);
        t.start();
    }

    private void spawn(Slot s, int attempt) {
        if (s.retired) return;
        try {
            s.ready = false;
            s.port = freePort();
            String java = ProcessHandle.current().info().command().orElse("java");
            List<String> cmd = new ArrayList<>(List.of(java, "-Xmx" + perEngineMb() + "m", "-Djava.awt.headless=true",
                "-Dfile.encoding=UTF-8", "-cp", System.getProperty("java.class.path"), "etf.bridge.Main",
                "--worker", "--port", String.valueOf(s.port), "--parent-pid", String.valueOf(ProcessHandle.current().pid())));
            File log = new File(System.getProperty("java.io.tmpdir"), "forge-bridge-worker-" + s.port + ".log");
            ProcessBuilder pb = new ProcessBuilder(cmd).directory(new File(System.getProperty("user.dir")))
                .redirectErrorStream(true).redirectOutput(log);
            pb.environment().put("ETF_ENGINE_TOKEN", s.token);
            s.process = pb.start();
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(READY_TIMEOUT_SEC);
            while (System.nanoTime() < deadline && s.process.isAlive() && !s.retired) {
                try {
                    HttpResponse<String> r = http.send(get(s, "/v1/session"), HttpResponse.BodyHandlers.ofString());
                    if (r.statusCode() == 200 && r.body().contains("\"ready\"")) {
                        synchronized (this) { s.ready = true; }
                        if (s.retired) { destroy(s); return; }
                        free.offer(s);
                        System.out.println("[forge-bridge] engine on port " + s.port + " ready (" + ready() + " of " + target + ").");
                        return;
                    }
                } catch (java.io.IOException ignored) {
                    // not listening yet
                }
                Thread.sleep(1000);
            }
            throw new IllegalStateException("worker did not become ready");
        } catch (Exception e) {
            System.err.println("[forge-bridge] engine start failed: " + e.getMessage());
            destroy(s);
            if (attempt < 2 && !s.retired) spawnAsync(s, attempt + 1);
            else synchronized (this) { s.retired = true; }
        }
    }

    private void destroy(Slot s) {
        s.ready = false;
        Process p = s.process;
        if (p != null) p.descendants().forEach(ProcessHandle::destroyForcibly);
        if (p != null) p.destroyForcibly();
    }

    private void release(Slot s) {
        if (s.retired) { destroy(s); return; }
        if (s.ready) free.offer(s);
    }

    private HttpRequest.Builder req(Slot s, String path) {
        return HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + s.port + path))
            .timeout(Duration.ofSeconds(20))
            .header("Authorization", "Bearer " + s.token);
    }

    private HttpRequest get(Slot s, String path) { return req(s, path).GET().build(); }

    // ── jobs ────────────────────────────────────────────────────────────────

    static final class WorkerLost extends Exception {
        WorkerLost(String m) { super(m); }
    }

    /** Run one matchup on the next free engine. Returns the result, or null if cancelled. */
    Object run(JsonObject request, Main.Job job) throws Exception {
        for (int attempt = 0; ; attempt++) {
            Slot s = null;
            while (s == null) {
                if (job.cancelled()) return null;
                s = free.poll(250, TimeUnit.MILLISECONDS);
                if (s != null && (s.retired || !s.ready)) { release(s); s = null; }
            }
            if (s.local) {
                try { return engine.runMatchup(request, job); } finally { release(s); }
            }
            try {
                Object r = runRemote(s, request, job);
                release(s);
                return r;
            } catch (WorkerLost lost) {
                System.err.println("[forge-bridge] engine on port " + s.port + " lost: " + lost.getMessage() + "; replacing it.");
                destroy(s);
                spawnAsync(s, 0);
                job.gameFinished(0);
                if (attempt >= 1) throw new IllegalStateException("A Forge engine stopped responding twice on this matchup.");
            }
        }
    }

    private Object runRemote(Slot s, JsonObject request, Main.Job job) throws Exception {
        String jobId;
        try {
            HttpResponse<String> r = http.send(req(s, "/v1/matchups").header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(request.toString())).build(), HttpResponse.BodyHandlers.ofString());
            if (r.statusCode() == 400) throw new Json.BadRequest(message(r.body()));
            if (r.statusCode() != 202) throw new WorkerLost("submit returned " + r.statusCode());
            jobId = JsonParser.parseString(r.body()).getAsJsonObject().get("jobId").getAsString();
        } catch (java.io.IOException e) {
            throw new WorkerLost(e.getMessage());
        }
        String path = "/v1/jobs/" + jobId;
        job.remoteCancel = () -> {
            try { http.sendAsync(req(s, path).DELETE().build(), HttpResponse.BodyHandlers.discarding()); } catch (RuntimeException ignored) { /* best effort */ }
        };
        long perGame = Json.optInteger(request, "perGameTimeoutSec", 10, 3600, 120);
        long stallNanos = TimeUnit.SECONDS.toNanos(perGame + STALL_GRACE_SEC);
        long lastChange = System.nanoTime();
        int lastDone = -1;
        try {
            while (true) {
                Thread.sleep(500);
                if (!s.process.isAlive()) throw new WorkerLost("process exited");
                JsonObject v;
                try {
                    HttpResponse<String> r = http.send(get(s, path), HttpResponse.BodyHandlers.ofString());
                    if (r.statusCode() != 200) throw new WorkerLost("poll returned " + r.statusCode());
                    v = JsonParser.parseString(r.body()).getAsJsonObject();
                } catch (java.io.IOException e) {
                    throw new WorkerLost(e.getMessage());
                }
                String status = v.get("status").getAsString();
                if ("done".equals(status)) return v.get("result");
                if ("cancelled".equals(status)) return null;
                if ("failed".equals(status)) {
                    JsonElement err = v.get("error");
                    String code = err != null && err.isJsonObject() && err.getAsJsonObject().has("code") ? err.getAsJsonObject().get("code").getAsString() : "internal";
                    String msg = err != null && err.isJsonObject() && err.getAsJsonObject().has("message") ? err.getAsJsonObject().get("message").getAsString() : "engine failed";
                    if ("bad_request".equals(code)) throw new Json.BadRequest(msg);
                    throw new IllegalStateException(msg);
                }
                int done = v.getAsJsonObject("progress").get("gamesCompleted").getAsInt();
                if (done != lastDone) { lastDone = done; lastChange = System.nanoTime(); job.gameFinished(done); }
                else if (System.nanoTime() - lastChange > stallNanos) throw new WorkerLost("no progress for " + (perGame + STALL_GRACE_SEC) + " s");
            }
        } finally {
            job.remoteCancel = null;
        }
    }

    private static String message(String body) {
        try {
            JsonObject o = JsonParser.parseString(body).getAsJsonObject();
            return o.getAsJsonObject("error").get("message").getAsString();
        } catch (RuntimeException e) {
            return "bad request";
        }
    }
}
