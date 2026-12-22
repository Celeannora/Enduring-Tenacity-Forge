package etf.bridge;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import forge.ai.ComputerUtilAbility;
import forge.ai.ComputerUtilMana;
import forge.ai.LandPlanner;
import forge.card.mana.ManaCost;
import forge.card.mana.ManaCostShard;
import forge.game.GameEntityCounterTable;
import forge.game.ability.AbilityKey;
import forge.game.ability.ApiType;
import forge.game.card.Card;
import forge.game.card.CardCollection;
import forge.game.cost.Cost;
import forge.game.cost.CostPart;
import forge.game.cost.CostPayLife;
import forge.game.player.Player;
import forge.game.replacement.ReplacementEffect;
import forge.game.replacement.ReplacementLayer;
import forge.game.replacement.ReplacementType;
import forge.game.spellability.SpellAbility;
import forge.game.zone.ZoneType;

/**
 * Land play for lands that enter tapped unless their controller pays life.
 *
 * Stock Forge asks "can I cast something with this land?" while the land is
 * still on its way to the battlefield, so the answer is always no: the life is
 * almost never paid and every deck built on such lands plays its first turns a
 * step behind. Its land planner also counts those lands as plain tapped lands and
 * so leads with the wrong one.
 *
 * Here the life is paid exactly when the untapped land lets a spell in hand be
 * cast this turn that could not be cast otherwise, and the planner is told the
 * land can enter untapped while that payment is affordable. Nothing keys off a
 * card name: only the replacement effect's shape and mana costs.
 */
final class LandAi {
    private LandAi() {}

    /** Life the player must keep after paying for an untapped land. */
    private static final int LIFE_FLOOR = 3;

    private static final String[] LETTERS = { "W", "U", "B", "R", "G", "C" };

    /** The life this land asks for to enter untapped, or 0 when it has no such choice. */
    private static int lifeToEnterUntapped(SpellAbility tap) {
        if (tap == null || tap.getApi() != ApiType.Tap || !tap.hasParam("ETB") || !tap.hasParam("UnlessCost")) return 0;
        try {
            return lifeIn(new Cost(tap.getParam("UnlessCost"), true), tap);
        } catch (RuntimeException e) {
            return 0;
        }
    }

    private static int lifeIn(Cost cost, SpellAbility sa) {
        if (cost == null) return 0;
        int life = 0;
        for (CostPart part : cost.getCostParts()) {
            if (!(part instanceof CostPayLife)) return 0;
            life += part.getAbilityAmount(sa);
        }
        return life;
    }

    private static boolean canSpare(Player ai, int life) {
        return ai.getLife() - life >= LIFE_FLOOR || ai.cantLoseForZeroOrLessLife();
    }

    /**
     * True when the land would enter tapped. A land that asks for life instead
     * counts as untapped while the life can be spared.
     */
    static boolean entersTapped(Player ai, Card land) {
        Map<AbilityKey, Object> params = AbilityKey.mapFromAffected(land);
        params.put(AbilityKey.Origin, land.getZone() == null ? ZoneType.Hand : land.getZone().getZoneType());
        params.put(AbilityKey.Destination, ZoneType.Battlefield);
        GameEntityCounterTable table = new GameEntityCounterTable();
        params.put(AbilityKey.EffectOnly, true);
        params.put(AbilityKey.CounterTable, table);
        params.put(AbilityKey.CounterMap, table.column(land));
        for (ReplacementEffect re : ai.getGame().getReplacementHandler().getReplacementList(ReplacementType.Moved, params, ReplacementLayer.Other)) {
            SpellAbility tap = re.ensureAbility();
            if (tap == null || tap.getApi() != ApiType.Tap) continue;
            tap.setActivatingPlayer(tap.getHostCard().getController());
            if (!tap.metConditions()) continue;
            int life = lifeToEnterUntapped(tap);
            if (life > 0 && canSpare(ai, life)) continue;
            return true;
        }
        return false;
    }

    /**
     * Forge has chosen a land to play. Returns a better one when planning with the
     * pay-life lands counted as untapped clearly prefers it, otherwise null.
     */
    static SpellAbility betterLandDrop(Player ai, SpellAbility chosen) {
        try {
            CardCollection lands = ComputerUtilAbility.getAvailableLandsToPlay(ai.getGame(), ai);
            if (lands == null) return null;
            CardCollection options = new CardCollection();
            boolean payLife = false;
            for (Card c : lands) {
                if (!c.isLand() || landAbility(ai, c) == null) continue;
                if (c.getType().isLegendary() && ai.isCardInPlay(c.getName())) continue;
                options.add(c);
                payLife |= asksForLife(ai, c);
            }
            if (!payLife || options.size() < 2 || !options.contains(chosen.getHostCard())) return null;
            Card best = LandPlanner.choose(ai, options, land -> entersTapped(ai, land));
            if (best == null || best.getName().equals(chosen.getHostCard().getName())) return null;
            return landAbility(ai, best);
        } catch (RuntimeException | LinkageError e) {
            return null;
        }
    }

    private static boolean asksForLife(Player ai, Card land) {
        for (ReplacementEffect re : land.getReplacementEffects()) {
            if (lifeToEnterUntapped(re.ensureAbility()) > 0) return true;
        }
        return false;
    }

    private static SpellAbility landAbility(Player ai, Card land) {
        for (SpellAbility sa : land.getAllPossibleAbilities(ai, true)) {
            if (sa.isLandAbility()) return sa;
        }
        return null;
    }

    /**
     * Decides a "pay life or this land enters tapped" choice. Returns null when the
     * question is not that one, so the caller falls back to Forge.
     */
    static Boolean payLifeForUntapped(Player ai, Cost cost, SpellAbility sa) {
        if (sa == null || sa.getApi() != ApiType.Tap || !sa.hasParam("ETB")) return null;
        Card land = sa.getHostCard();
        if (land == null || !land.isLand() || land.getController() != ai) return null;
        int life;
        try {
            life = lifeIn(cost, sa);
        } catch (RuntimeException e) {
            return null;
        }
        if (life <= 0) return null;
        if (!canSpare(ai, life) || !ai.canPayLife(life, true, sa)) return false;
        try {
            return unlocksSpell(ai, land);
        } catch (RuntimeException e) {
            return null;
        }
    }

    /** True when some spell in hand can be cast this turn with the land untapped and not without it. */
    private static boolean unlocksSpell(Player ai, Card land) {
        List<Integer> without = new ArrayList<>();
        for (Card c : ai.getCardsIn(ZoneType.Battlefield)) {
            if (c == land || c.isTapped() || c.isPhasedOut() || (c.isCreature() && c.isSick())) continue;
            int mask = colours(ai, c);
            if (mask != 0) without.add(mask);
        }
        int landMask = colours(ai, land);
        if (landMask == 0) return false;
        List<Integer> with = new ArrayList<>(without);
        with.add(landMask);

        boolean opponentHasPermanent = false;
        for (Player opp : ai.getOpponents()) {
            for (Card c : opp.getCardsIn(ZoneType.Battlefield)) {
                if (!c.isLand()) opponentHasPermanent = true;
            }
        }
        Set<String> seen = new HashSet<>();
        for (Card c : ai.getCardsIn(ZoneType.Hand)) {
            if (c.isLand() || !seen.add(c.getName())) continue;
            if (c.getType().isLegendary() && c.isPermanent() && ai.isCardInPlay(c.getName())) continue;
            // An instant is only worth life when there is something for it to answer.
            if (c.isInstant() && !opponentHasPermanent) continue;
            ManaCost cost = c.getManaCost();
            if (cost == null || cost.isNoCost()) continue;
            List<Integer> pips = new ArrayList<>();
            int generic = Math.max(0, cost.getGenericCost());
            for (ManaCostShard shard : cost) {
                if (shard.isPhyrexian() || shard.isGeneric()) continue;
                if (shard.isOr2Generic()) {
                    generic += 2;
                    continue;
                }
                int mask = shard.getShard() & 0x3F;
                if (mask == 0) continue;
                pips.add(mask);
            }
            if (pips.size() + generic == 0) continue;
            if (canPay(pips, generic, with) && !canPay(pips, generic, without)) return true;
        }
        return false;
    }

    /** Colours the permanent can tap for at no extra cost, as a WUBRGC bit mask. */
    private static int colours(Player ai, Card c) {
        int mask = 0;
        for (SpellAbility ma : ComputerUtilMana.getAIPlayableMana(c)) {
            Cost cost = ma.getPayCosts();
            if (cost == null || cost.hasManaCost() || !cost.isReusuableResource()) continue;
            ma.setActivatingPlayer(ai);
            for (int i = 0; i < LETTERS.length; i++) {
                if (ma.canProduce(LETTERS[i])) mask |= 1 << i;
            }
        }
        return mask;
    }

    private static boolean canPay(List<Integer> pips, int generic, List<Integer> sources) {
        if (pips.size() + generic > sources.size()) return false;
        List<Integer> ordered = new ArrayList<>(pips);
        ordered.sort((a, b) -> Integer.compare(Integer.bitCount(a), Integer.bitCount(b)));
        return match(ordered, 0, sources, new boolean[sources.size()]);
    }

    private static boolean match(List<Integer> pips, int i, List<Integer> sources, boolean[] used) {
        if (i == pips.size()) return true;
        for (int s = 0; s < sources.size(); s++) {
            if (used[s] || (sources.get(s) & pips.get(i)) == 0) continue;
            used[s] = true;
            boolean ok = match(pips, i + 1, sources, used);
            used[s] = false;
            if (ok) return true;
        }
        return false;
    }
}
