package etf.bridge;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.Set;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import forge.StaticData;
import forge.ai.AiProfileUtil;
import forge.card.CardDb;
import forge.deck.Deck;
import forge.deck.io.DeckSerializer;
import forge.game.Game;
import forge.game.GameEndReason;
import forge.game.GameLog;
import forge.game.GameLogEntry;
import forge.game.GameLogEntryType;
import forge.game.GameOutcome;
import forge.game.GameRules;
import forge.game.GameType;
import forge.game.Match;
import forge.game.player.Player;
import forge.game.player.RegisteredPlayer;
import forge.game.zone.ZoneType;
import forge.gui.GuiBase;
import forge.game.card.Card;
import forge.item.PaperCard;
import forge.model.FModel;
import forge.player.GamePlayerUtil;
import forge.util.BuildInfo;
import forge.util.MyRandom;

/** Owns the warm Forge instance. All game work runs on the single job thread. */
final class ForgeEngine {
    static final int MAX_GAMES_PER_JOB = 1000;
    static final int MAX_SECTION_ENTRIES = 250;
    /** Match reviews: at most this many reviewed games per job, events per game, chars per event. */
    static final int MAX_REVIEW_GAMES = 200;
    static final int DEFAULT_REVIEW_GAMES = 100;
    static final int MAX_REVIEW_EVENTS = 600;
    static final int MAX_EVENT_CHARS = 240;
    private static final Set<GameLogEntryType> REVIEW_SKIP = EnumSet.of(
        GameLogEntryType.PHASE, GameLogEntryType.MANA, GameLogEntryType.MATCH_RESULTS,
        GameLogEntryType.ANTE, GameLogEntryType.DRAFT, GameLogEntryType.SIDEBOARD);

    private volatile String version = "unknown";
    private volatile List<String> aiProfiles = List.of();

    /** Load Forge's card database. Takes ~10-20 s; call once from a background thread. */
    void initialize() {
        System.setProperty("java.awt.headless", "true");
        GuiBase.setInterface(new forge.GuiDesktop());
        FModel.initialize(null, null);
        DonationAi.install();
        String v = BuildInfo.getVersionString();
        version = v == null || v.isBlank() ? "unknown" : (v.length() > 64 ? v.substring(0, 64) : v);
        aiProfiles = List.copyOf(AiProfileUtil.getProfilesDisplayList());
    }

    String version() { return version; }

    Map<String, Object> capabilities(String bridgeVersion, int maxConcurrentJobs, boolean pool) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("protocol", 1);
        m.put("engine", "forge");
        m.put("engineVersion", version);
        m.put("engineCommit", "");
        m.put("bridgeVersion", bridgeVersion);
        m.put("aiProfiles", aiProfiles.size() > 32 ? aiProfiles.subList(0, 32) : aiProfiles);
        m.put("formats", List.of("Constructed"));
        m.put("features", Map.of("deckCheck", true, "matchups", true, "lineVerify", false, "earlyStop", true, "enginePool", pool));
        m.put("limits", Map.of("maxGamesPerJob", MAX_GAMES_PER_JOB, "maxConcurrentJobs", Math.max(1, maxConcurrentJobs)));
        return m;
    }

    boolean hasProfile(String profile) { return aiProfiles.contains(profile); }

    // ── card resolution ─────────────────────────────────────────────────────

    record Entry(int quantity, String oracleId, String name, String forgeName, String forgeEdition) {}

    record Resolved(Entry entry, PaperCard card) {}

    static List<Entry> entries(JsonObject deck, String section) {
        JsonArray a = Json.arr(deck, section, MAX_SECTION_ENTRIES);
        List<Entry> out = new ArrayList<>();
        for (JsonElement e : a) {
            if (!e.isJsonObject()) throw new Json.BadRequest(section + " entries must be objects");
            JsonObject o = e.getAsJsonObject();
            JsonObject c = Json.obj(o, "card");
            out.add(new Entry(
                (int) Json.integer(o, "quantity", 1, 99),
                Json.str(c, "oracleId", 1, 64),
                Json.str(c, "name", 1, 200),
                Json.str(c, "forgeName", 1, 200),
                Json.str(c, "forgeEdition", 0, 16)));
        }
        return out;
    }

    static PaperCard resolve(Entry e) {
        CardDb db = StaticData.instance().getCommonCards();
        List<String> names = new ArrayList<>();
        names.add(e.forgeName());
        names.add(e.name());
        int split = e.name().indexOf(" // ");
        if (split > 0) names.add(e.name().substring(0, split));
        for (String n : new LinkedHashSet<>(names)) {
            if (!e.forgeEdition().isEmpty()) {
                PaperCard pc = db.getCard(n, e.forgeEdition());
                if (pc != null) return pc;
            }
            PaperCard pc = db.getCard(n);
            if (pc != null) return pc;
        }
        return null;
    }

    static boolean aiPoor(PaperCard pc) {
        try {
            return pc.getRules().getAiHints().getRemAIDecks();
        } catch (RuntimeException ex) {
            return false;
        }
    }

    /** Answer each distinct oracle id exactly once. */
    List<Map<String, Object>> checkDeck(JsonObject deck) {
        Map<String, Map<String, Object>> byOracle = new LinkedHashMap<>();
        for (String section : List.of("main", "side")) {
            for (Entry e : entries(deck, section)) {
                if (byOracle.containsKey(e.oracleId())) continue;
                PaperCard pc = resolve(e);
                Map<String, Object> m = new LinkedHashMap<>();
                m.put("oracleId", e.oracleId());
                m.put("supported", pc != null);
                m.put("aiPlayable", pc == null ? "unknown" : aiPoor(pc) ? "poor" : "yes");
                if (pc == null) m.put("reason", "Forge has no card named \"" + e.forgeName() + "\"");
                else if (aiPoor(pc)) m.put("reason", "Forge marks this card as one its AI plays poorly");
                byOracle.put(e.oracleId(), m);
            }
        }
        return new ArrayList<>(byOracle.values());
    }

    // ── matchups ────────────────────────────────────────────────────────────

    static final class BuiltDeck {
        final Deck deck;
        final Set<String> unsupported = new LinkedHashSet<>();
        final Set<String> aiPoor = new LinkedHashSet<>();
        BuiltDeck(Deck deck) { this.deck = deck; }
    }

    private static String clean(String s) {
        return s.replaceAll("[\\r\\n|\\[\\]]", " ").trim();
    }

    static BuiltDeck buildDeck(JsonObject deck, String fallbackName, Set<String> unsupported, Set<String> poor) throws IOException {
        StringBuilder sb = new StringBuilder();
        String name = clean(Json.optStr(deck, "name", 200, fallbackName));
        sb.append("[metadata]\nName=").append(name.isEmpty() ? fallbackName : name).append("\n");
        int mainCards = 0;
        for (String section : List.of("main", "side")) {
            sb.append(section.equals("main") ? "[Main]\n" : "[Sideboard]\n");
            for (Entry e : entries(deck, section)) {
                PaperCard pc = resolve(e);
                if (pc == null) {
                    unsupported.add(e.oracleId());
                    continue;
                }
                if (aiPoor(pc)) poor.add(e.oracleId());
                sb.append(e.quantity()).append(' ').append(pc.getName()).append('|').append(pc.getEdition()).append('\n');
                if (section.equals("main")) mainCards += e.quantity();
            }
        }
        if (mainCards == 0) throw new Json.BadRequest("deck \"" + name + "\" has no cards Forge knows");
        File tmp = File.createTempFile("etf-deck-", ".dck");
        try {
            Files.writeString(tmp.toPath(), sb.toString(), StandardCharsets.UTF_8);
            Deck d = DeckSerializer.fromFile(tmp);
            if (d == null) throw new Json.BadRequest("Forge could not read deck \"" + name + "\"");
            return new BuiltDeck(d);
        } finally {
            if (!tmp.delete()) tmp.deleteOnExit();
        }
    }

    interface Progress {
        boolean cancelled();
        void gameFinished(int completed);
        void currentGame(Game g);
    }

    /** Runs on the job thread. Returns the protocol `result` object. */
    Map<String, Object> runMatchup(JsonObject req, Progress progress) throws IOException {
        int games = (int) Json.integer(req, "games", 1, MAX_GAMES_PER_JOB);
        long seed = Json.integer(req, "seed", 0, 0xffffffffL);
        String profile = Json.str(req, "aiProfile", 1, 64);
        String oppProfile = Json.optStr(req, "opponentAiProfile", 64, profile);
        int timeout = (int) Json.optInteger(req, "perGameTimeoutSec", 10, 3600, 120);
        int reviewGames = (int) Json.optInteger(req, "reviewGames", 0, MAX_REVIEW_GAMES, DEFAULT_REVIEW_GAMES);
        boolean earlyStop = Json.optBool(req, "earlyStop", false);
        boolean allowUnsupported = Json.optBool(req, "allowUnsupported", false);
        if (!hasProfile(profile) || !hasProfile(oppProfile)) {
            throw new Json.BadRequest("unknown AI profile; available: " + String.join(", ", aiProfiles));
        }

        Set<String> unsupported = new LinkedHashSet<>();
        Set<String> poor = new LinkedHashSet<>();
        BuiltDeck mine = buildDeck(Json.obj(req, "deck"), "Deck", unsupported, poor);
        BuiltDeck theirs = buildDeck(Json.obj(req, "opponent"), "Opponent", unsupported, poor);
        if (!unsupported.isEmpty() && !allowUnsupported) {
            throw new Json.BadRequest("unsupported cards in matchup (" + unsupported.size() + "): " + String.join(", ", unsupported));
        }

        MyRandom.setRandom(new Random(seed));
        GameRules rules = new GameRules(GameType.Constructed);
        rules.setAppliedVariants(EnumSet.of(GameType.Constructed));
        rules.setSimTimeout(timeout);

        RegisteredPlayer p1 = new RegisteredPlayer(mine.deck);
        p1.setPlayer(PilotAi.createPlayer("Ai(1)-" + mine.deck.getName(), 0, profile));
        RegisteredPlayer p2 = new RegisteredPlayer(theirs.deck);
        p2.setPlayer(PilotAi.createPlayer("Ai(2)-" + theirs.deck.getName(), 1, oppProfile));

        int wins = 0, losses = 0, draws = 0, timeouts = 0, played = 0;
        boolean stoppedEarly = false;
        List<Map<String, Object>> records = new ArrayList<>();
        long started = System.nanoTime();

        for (int i = 0; i < games; i++) {
            if (progress.cancelled()) return null;
            // A fresh Match per game: inside one Match Forge lets the previous
            // loser choose play or draw (the AI always plays), which makes
            // every game after the first seat-dependent and pulls win rates
            // toward 50%. A new Match tosses a fair coin each game.
            final Match match = new Match(rules, List.of(p1, p2), "Enduring-Tenacity-Forge");
            final Game g = match.createGame();
            g.setNoGUIUser();
            progress.currentGame(g);
            Recorder rec0 = i < reviewGames ? new Recorder(g, p1) : null;
            boolean timedOut = false;
            boolean crashed = false;
            try {
                GameRun run = runGame(() -> match.startGame(g), g, timeout, progress);
                timedOut = run == GameRun.TIMED_OUT;
                crashed = run == GameRun.CRASHED;
            } finally {
                g.setGameOver(GameEndReason.Draw);
                progress.currentGame(null);
            }
            if (progress.cancelled()) return null;

            GameOutcome outcome = g.getOutcome();
            String result;
            if (timedOut || crashed || outcome == null) {
                result = "timeout";
                timeouts++;
            } else if (outcome.isDraw()) {
                result = "draw";
                draws++;
            } else if (outcome.isWinner(p1)) {
                result = "win";
                wins++;
            } else {
                result = "loss";
                losses++;
            }
            int turns = outcome == null ? 0 : Math.max(0, Math.min(1000, outcome.getLastTurnNumber()));
            boolean onPlay = false;
            try {
                Player starter = g.getStartingPlayer();
                onPlay = starter != null && isSeat(starter, p1);
            } catch (RuntimeException ignored) {
                // starting player is informational only
            }
            Map<String, Object> rec = new LinkedHashMap<>();
            rec.put("game", i + 1);
            rec.put("outcome", result);
            rec.put("turns", turns);
            rec.put("onPlay", onPlay);
            if (rec0 != null) {
                try {
                    rec.put("review", rec0.finish());
                } catch (RuntimeException ex) {
                    System.err.println("[forge-bridge] review for game " + (i + 1) + " failed: " + ex);
                }
            }
            records.add(rec);
            progress.gameFinished(i + 1);
            played = i + 1;
            if (earlyStop && clearlyDecided(wins, losses)) { stoppedEarly = true; break; }
        }

        Map<String, Object> r = new LinkedHashMap<>();
        r.put("engine", "forge");
        r.put("engineVersion", version);
        r.put("aiProfile", profile);
        r.put("seed", seed);
        r.put("games", played);
        if (stoppedEarly) { r.put("stoppedEarly", true); r.put("gamesRequested", games); }
        r.put("wins", wins);
        r.put("losses", losses);
        r.put("draws", draws);
        r.put("timeouts", timeouts);
        r.put("unsupportedCards", new ArrayList<>(unsupported));
        r.put("aiPoorCards", new ArrayList<>(poor));
        r.put("durationMs", (System.nanoTime() - started) / 1_000_000L);
        r.put("gameRecords", records);
        return r;
    }

    static final int EARLY_STOP_MIN_GAMES = 16;
    static final double EARLY_STOP_HIGH = 0.60, EARLY_STOP_LOW = 0.40;

    /**
     * True once the matchup is clearly lopsided: after at least 16 decided
     * games the 95% Wilson interval lies entirely above 60% or below 40%.
     * More games there barely move the overall estimate.
     */
    static boolean clearlyDecided(int wins, int losses) {
        int n = wins + losses;
        if (n < EARLY_STOP_MIN_GAMES) return false;
        double z = 1.96, p = (double) wins / n, z2 = z * z;
        double centre = (p + z2 / (2 * n)) / (1 + z2 / n);
        double half = z * Math.sqrt(p * (1 - p) / n + z2 / (4.0 * n * n)) / (1 + z2 / n);
        return centre - half > EARLY_STOP_HIGH || centre + half < EARLY_STOP_LOW;
    }

    enum GameRun { FINISHED, TIMED_OUT, CRASHED }

    /**
     * Run one game on its own thread and make sure it is really gone when the
     * time limit passes. Forge's TimeLimitedCodeBlock only interrupts, and the
     * AI ignores interrupts, so a looping game kept running in the background,
     * sharing Forge's static state with the next game and freezing the job.
     * Here the game is told it is over, then interrupted, then stopped.
     */
    @SuppressWarnings({"removal", "deprecation"})
    static GameRun runGame(Runnable body, Game g, int timeoutSec, Progress progress) {
        final Throwable[] failure = new Throwable[1];
        Thread t = new Thread(() -> {
            try { body.run(); } catch (Throwable ex) { failure[0] = ex; }
        }, "forge-bridge-game");
        t.setDaemon(true);
        t.start();
        long deadline = System.nanoTime() + timeoutSec * 1_000_000_000L;
        try {
            while (t.isAlive() && System.nanoTime() < deadline && !progress.cancelled()) t.join(250);
            if (!t.isAlive()) {
                if (failure[0] != null) {
                    System.err.println("[forge-bridge] game raised " + failure[0]);
                    return GameRun.CRASHED;
                }
                return GameRun.FINISHED;
            }
            try { g.setGameOver(GameEndReason.Draw); } catch (RuntimeException ignored) { /* best effort */ }
            t.join(3000);
            if (t.isAlive()) { t.interrupt(); t.join(3000); }
            if (t.isAlive()) {
                System.err.println("[forge-bridge] game ignored its time limit; stopping its thread");
                try { t.stop(); } catch (UnsupportedOperationException ignored) { /* Java 20+ */ }
                t.join(3000);
            }
        } catch (InterruptedException ie) {
            Thread.currentThread().interrupt();
        }
        return GameRun.TIMED_OUT;
    }

    // ── match review ───────────────────────────────────────────────────────

    /** Forge copies RegisteredPlayer per game, so match seats by lobby player instead. */
    static boolean isSeat(Player p, RegisteredPlayer seat) {
        if (p.getRegisteredPlayer() == seat) return true;
        forge.LobbyPlayer lp = seat.getPlayer();
        return lp != null && (p.getOriginalLobbyPlayer() == lp || p.getLobbyPlayer() == lp
            || lp.getName().equals(p.getName()));
    }

    /**
     * Records Forge's own game log plus a board snapshot at the start of every
     * turn. Player names in the text are replaced with "You" and "Opponent".
     */
    @SuppressWarnings("deprecation")
    static final class Recorder implements java.util.Observer {
        private final Game game;
        private final RegisteredPlayer me;
        private final GameLog log;
        private int seen;
        /** log index of each TURN entry -> snapshot taken when it was added. */
        private final Map<Integer, Map<String, Object>> snapshots = new LinkedHashMap<>();

        Recorder(Game game, RegisteredPlayer me) {
            this.game = game;
            this.me = me;
            this.log = game.getGameLog();
            this.log.addObserver(this);
        }

        @Override
        public void update(java.util.Observable o, Object arg) {
            try {
                int n = log.size();
                if (n <= seen) return;
                List<GameLogEntry> all = log.getAllEntries();
                for (int k = seen; k < n && k < all.size(); k++) {
                    if (all.get(k).type() == GameLogEntryType.TURN) snapshots.put(k, board());
                }
                seen = n;
            } catch (RuntimeException ignored) {
                // a review must never break a game
            }
        }

        private boolean isMe(Player p) { return isSeat(p, me); }

        private Map<String, Object> side(Player p, boolean mine) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("life", p.getLife());
            m.put("hand", p.getCardsIn(ZoneType.Hand).size());
            m.put("library", p.getCardsIn(ZoneType.Library).size());
            m.put("lands", p.getLandsInPlay().size());
            m.put("creatures", p.getCreaturesInPlay().size());
            m.put("graveyard", p.getCardsIn(ZoneType.Graveyard).size());
            // Names of the tested deck's cards in hand, for "drawn but never cast" feedback.
            // Only our own seat: the app never needs the opponent's hidden hand.
            if (mine) {
                List<String> names = new ArrayList<>();
                for (Card c : p.getCardsIn(ZoneType.Hand)) {
                    if (names.size() >= 30) break;
                    names.add(c.getName());
                }
                m.put("handCards", names);
            }
            return m;
        }

        private Map<String, Object> board() {
            Map<String, Object> m = new LinkedHashMap<>();
            for (Player p : game.getRegisteredPlayers()) { boolean mine = isMe(p); m.put(mine ? "you" : "opponent", side(p, mine)); }
            return m;
        }

        private String text(String raw, List<String[]> names) {
            String t = raw == null ? "" : raw;
            for (String[] nm : names) t = t.replace(nm[0], nm[1]);
            // Forge appends internal card ids, e.g. "Forest (57)"; they mean nothing to a reader.
            t = t.replaceAll(" \\(\\d+\\)", "").replaceAll("\\[(You|Opponent)\\]", "$1");
            t = t.replaceAll("\\s+", " ").trim();
            return t.length() > MAX_EVENT_CHARS ? t.substring(0, MAX_EVENT_CHARS - 1) + "\u2026" : t;
        }

        Map<String, Object> finish() {
            log.deleteObserver(this);
            update(log, null);
            List<String[]> names = new ArrayList<>();
            for (Player p : game.getRegisteredPlayers()) {
                String label = isMe(p) ? "You" : "Opponent";
                names.add(new String[] { p.getName(), label });
                if (p.getLobbyPlayer() != null) names.add(new String[] { p.getLobbyPlayer().getName(), label });
            }
            names.sort((a, b) -> b[0].length() - a[0].length());

            List<GameLogEntry> all = log.getAllEntries();
            List<Map<String, Object>> pregame = new ArrayList<>();
            List<Map<String, Object>> turns = new ArrayList<>();
            Map<String, Object> cur = null;
            List<Map<String, Object>> events = pregame;
            int kept = 0;
            boolean truncated = false;
            for (int k = 0; k < all.size(); k++) {
                GameLogEntry e = all.get(k);
                if (e.type() == GameLogEntryType.TURN) {
                    cur = new LinkedHashMap<>();
                    String msg = text(e.message(), names);
                    cur.put("turn", turns.size() + 1);
                    cur.put("active", msg.contains("(You)") || msg.endsWith("You") ? "you" : "opponent");
                    cur.put("title", msg);
                    Map<String, Object> snap = snapshots.get(k);
                    if (snap != null) cur.put("start", snap);
                    events = new ArrayList<>();
                    cur.put("events", events);
                    turns.add(cur);
                    continue;
                }
                if (REVIEW_SKIP.contains(e.type())) continue;
                if (kept >= MAX_REVIEW_EVENTS) { truncated = true; continue; }
                String t = text(e.message(), names);
                if (t.isEmpty()) continue;
                Map<String, Object> ev = new LinkedHashMap<>();
                ev.put("type", e.type().name().toLowerCase(java.util.Locale.ROOT));
                ev.put("text", t);
                if (e.sourceCard() != null) {
                    try { ev.put("card", e.sourceCard().getName()); } catch (RuntimeException ignored) { /* optional */ }
                }
                events.add(ev);
                kept++;
            }
            Map<String, Object> r = new LinkedHashMap<>();
            r.put("pregame", pregame);
            r.put("turns", turns);
            r.put("end", board());
            r.put("truncated", truncated);
            return r;
        }
    }
}
