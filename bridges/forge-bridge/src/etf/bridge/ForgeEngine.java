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
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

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
import forge.game.GameOutcome;
import forge.game.GameRules;
import forge.game.GameType;
import forge.game.Match;
import forge.game.player.Player;
import forge.game.player.RegisteredPlayer;
import forge.gui.GuiBase;
import forge.item.PaperCard;
import forge.model.FModel;
import forge.player.GamePlayerUtil;
import forge.util.BuildInfo;
import forge.util.MyRandom;
import forge.view.TimeLimitedCodeBlock;

/** Owns the warm Forge instance. All game work runs on the single job thread. */
final class ForgeEngine {
    static final int MAX_GAMES_PER_JOB = 1000;
    static final int MAX_SECTION_ENTRIES = 250;

    private volatile String version = "unknown";
    private volatile List<String> aiProfiles = List.of();

    /** Load Forge's card database. Takes ~10-20 s; call once from a background thread. */
    void initialize() {
        System.setProperty("java.awt.headless", "true");
        GuiBase.setInterface(new forge.GuiDesktop());
        FModel.initialize(null, null);
        String v = BuildInfo.getVersionString();
        version = v == null || v.isBlank() ? "unknown" : (v.length() > 64 ? v.substring(0, 64) : v);
        aiProfiles = List.copyOf(AiProfileUtil.getProfilesDisplayList());
    }

    String version() { return version; }

    Map<String, Object> capabilities(String bridgeVersion) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("protocol", 1);
        m.put("engine", "forge");
        m.put("engineVersion", version);
        m.put("engineCommit", "");
        m.put("bridgeVersion", bridgeVersion);
        m.put("aiProfiles", aiProfiles.size() > 32 ? aiProfiles.subList(0, 32) : aiProfiles);
        m.put("formats", List.of("Constructed"));
        m.put("features", Map.of("deckCheck", true, "matchups", true, "lineVerify", false));
        m.put("limits", Map.of("maxGamesPerJob", MAX_GAMES_PER_JOB, "maxConcurrentJobs", 1));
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
        if (!hasProfile(profile) || !hasProfile(oppProfile)) {
            throw new Json.BadRequest("unknown AI profile; available: " + String.join(", ", aiProfiles));
        }

        Set<String> unsupported = new LinkedHashSet<>();
        Set<String> poor = new LinkedHashSet<>();
        BuiltDeck mine = buildDeck(Json.obj(req, "deck"), "Deck", unsupported, poor);
        BuiltDeck theirs = buildDeck(Json.obj(req, "opponent"), "Opponent", unsupported, poor);

        MyRandom.setRandom(new Random(seed));
        GameRules rules = new GameRules(GameType.Constructed);
        rules.setAppliedVariants(EnumSet.of(GameType.Constructed));
        rules.setSimTimeout(timeout);

        RegisteredPlayer p1 = new RegisteredPlayer(mine.deck);
        p1.setPlayer(GamePlayerUtil.createAiPlayer("Ai(1)-" + mine.deck.getName(), 0, profile));
        RegisteredPlayer p2 = new RegisteredPlayer(theirs.deck);
        p2.setPlayer(GamePlayerUtil.createAiPlayer("Ai(2)-" + theirs.deck.getName(), 1, oppProfile));
        Match match = new Match(rules, List.of(p1, p2), "Enduring-Tenacity-Forge");

        int wins = 0, losses = 0, draws = 0, timeouts = 0;
        List<Map<String, Object>> records = new ArrayList<>();
        long started = System.nanoTime();

        for (int i = 0; i < games; i++) {
            if (progress.cancelled()) return null;
            final Game g = match.createGame();
            g.setNoGUIUser();
            progress.currentGame(g);
            boolean timedOut = false;
            boolean crashed = false;
            try {
                TimeLimitedCodeBlock.runWithTimeout(() -> match.startGame(g), timeout, TimeUnit.SECONDS);
            } catch (TimeoutException ex) {
                timedOut = true;
            } catch (Exception | StackOverflowError ex) {
                crashed = true;
                System.err.println("[forge-bridge] game " + (i + 1) + " raised " + ex);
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
                onPlay = starter != null && starter.getRegisteredPlayer() == p1;
            } catch (RuntimeException ignored) {
                // starting player is informational only
            }
            Map<String, Object> rec = new LinkedHashMap<>();
            rec.put("game", i + 1);
            rec.put("outcome", result);
            rec.put("turns", turns);
            rec.put("onPlay", onPlay);
            records.add(rec);
            progress.gameFinished(i + 1);
        }

        Map<String, Object> r = new LinkedHashMap<>();
        r.put("engine", "forge");
        r.put("engineVersion", version);
        r.put("aiProfile", profile);
        r.put("seed", seed);
        r.put("games", games);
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
}
