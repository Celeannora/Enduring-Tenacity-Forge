package etf.bridge;

import java.lang.reflect.Field;
import java.util.List;
import java.util.Map;

import forge.ai.AiAbilityDecision;
import forge.ai.AiPlayDecision;
import forge.ai.SpellAbilityAi;
import forge.ai.SpellApiToAi;
import forge.ai.ability.ControlGainAi;
import forge.ai.ability.PermanentNoncreatureAi;
import forge.ai.ability.PumpAi;
import forge.game.ability.ApiType;
import forge.game.card.Card;
import forge.game.player.Player;
import forge.game.spellability.AbilitySub;
import forge.game.spellability.SpellAbility;
import forge.game.trigger.Trigger;
import forge.game.zone.ZoneType;

/**
 * Teaches Forge's AI to pilot "give a permanent away" decks.
 *
 * Stock Forge only runs its give-away logic for cast spells and activated
 * abilities, so a triggered give-away is always declined; it gives a gift away
 * the moment it can, even one that still has good turns left for its owner; and
 * it will cast a permanent that eventually loses the game with no way to pass it on.
 *
 * Everything here keys off script markers (AILogic$ Donate..., SVar:DonateMe)
 * and ability structure, never a card name. The markers come from Forge's own
 * scripts or from `npm run engine:forge-ai-hints`.
 */
final class DonationAi {
    private DonationAi() {}

    /** A gift that makes its controller lose the game has this DonateMe priority or higher. */
    private static final int LOSES_GAME_PRIORITY = 5;

    /** Swap in the donation-aware AI classes. Safe to call more than once. */
    static void install() {
        try {
            Field f = SpellApiToAi.class.getDeclaredField("apiToInstance");
            f.setAccessible(true);
            @SuppressWarnings("unchecked")
            Map<ApiType, SpellAbilityAi> map = (Map<ApiType, SpellAbilityAi>) f.get(SpellApiToAi.Converter);
            map.put(ApiType.Pump, new DonorPumpAi());
            map.put(ApiType.GainControl, new DonorControlGainAi());
            map.put(ApiType.PermanentNoncreature, new GiftPermanentAi());
        } catch (ReflectiveOperationException | RuntimeException e) {
            System.err.println("DonationAi: not installed (" + e + "); Forge's stock give-away AI stays in place.");
        }
    }

    private static boolean isDonorLogic(SpellAbility sa) {
        return sa != null && sa.getParamOrDefault("AILogic", "").startsWith("Donate");
    }

    /** The control-change step of a give-away ability, or null. */
    private static SpellAbility giveStep(SpellAbility root) {
        for (SpellAbility a = root; a != null; a = a.getSubAbility()) {
            if (a.getApi() == ApiType.GainControl && "DonateTargetPerm".equals(a.getParam("AILogic"))) return a;
        }
        return null;
    }

    private static int priority(Card c) {
        if (!c.hasSVar("DonateMe")) return 0;
        try {
            return Math.max(1, Integer.parseInt(c.getSVar("DonateMe").trim()));
        } catch (NumberFormatException e) {
            return 1;
        }
    }

    /**
     * True while a gift still has two or more harmless modes left on a
     * "choose one that hasn't been chosen" trigger. Its owner keeps it for those
     * turns and passes it on with one harmless mode to spare.
     */
    static boolean stillRipening(Card c) {
        for (Trigger t : c.getTriggers()) {
            SpellAbility sa = t.ensureAbility();
            if (sa == null || sa.getApi() != ApiType.Charm || !sa.hasParam("ChoiceRestriction")) continue;
            List<AbilitySub> choices = sa.getAdditionalAbilityList("Choices");
            if (choices == null || choices.isEmpty()) continue;
            List<String> chosen = c.getChosenModes(sa, sa.getParam("ChoiceRestriction"));
            int harmless = 0;
            boolean deadly = false;
            for (AbilitySub ch : choices) {
                if (ch.getApi() == ApiType.LosesGame) deadly = true;
                else if (chosen == null || !chosen.contains(ch.getDescription())) harmless++;
            }
            if (deadly && harmless >= 2) return true;
        }
        return false;
    }

    /**
     * The permanent to give away, or null to keep everything. A marked gift comes
     * first. A free trigger that pays off when something is given may also hand
     * over a spare noncreature token.
     */
    static Card pickGift(Player ai, SpellAbility give) {
        SpellAbility root = give.getRootAbility();
        boolean freeWithPayoff = root != null && root.isTrigger() && give.getSubAbility() != null;
        Card best = null;
        int bestRank = 0;
        for (Card c : ai.getCardsIn(ZoneType.Battlefield)) {
            if (!give.canTarget(c)) continue;
            int rank = 0;
            int p = priority(c);
            if (p > 0) {
                if (!stillRipening(c)) rank = 100 + p;
            } else if (freeWithPayoff && c.isToken() && !c.isCreature() && !c.isLand() && c.getOwner() == ai) {
                rank = 1;
            }
            if (rank > bestRank) {
                best = c;
                bestRank = rank;
            }
        }
        return best;
    }

    private static Player pickOpponent(Player ai, SpellAbility sa) {
        Player best = null;
        for (Player opp : ai.getOpponents()) {
            if (!sa.canTarget(opp)) continue;
            if (best == null || opp.getLandsInPlay().size() < best.getLandsInPlay().size()) best = opp;
        }
        return best;
    }

    /** True when the card can hand a permanent to an opponent. */
    static boolean isDonor(Card c) {
        for (SpellAbility sa : c.getAllSpellAbilities()) {
            for (SpellAbility a = sa; a != null; a = a.getSubAbility()) {
                if (isDonorLogic(a)) return true;
            }
        }
        for (Trigger t : c.getTriggers()) {
            for (SpellAbility a = t.ensureAbility(); a != null; a = a.getSubAbility()) {
                if (isDonorLogic(a)) return true;
            }
        }
        return false;
    }

    static boolean hasDonor(Player ai) {
        for (ZoneType zone : new ZoneType[] { ZoneType.Hand, ZoneType.Battlefield }) {
            for (Card c : ai.getCardsIn(zone)) {
                if (isDonor(c)) return true;
            }
        }
        return false;
    }

    private static boolean donorInPlay(Player ai) {
        for (Card c : ai.getCardsIn(ZoneType.Battlefield)) {
            if (isDonor(c)) return true;
        }
        return false;
    }

    private static boolean controlsLosingGift(Player ai) {
        for (Card c : ai.getCardsIn(ZoneType.Battlefield)) {
            if (losesGame(c)) return true;
        }
        return false;
    }

    private static boolean hasGift(Player ai) {
        for (ZoneType zone : new ZoneType[] { ZoneType.Hand, ZoneType.Battlefield }) {
            for (Card c : ai.getCardsIn(zone)) {
                if (priority(c) > 0) return true;
            }
        }
        return false;
    }

    /** True for a permanent that loses the game for whoever keeps it. */
    static boolean losesGame(Card c) {
        return priority(c) >= LOSES_GAME_PRIORITY;
    }

    /**
     * The card a search should find to complete a give-away: the missing donor
     * when a gift is waiting, the best gift when a donor is waiting. Null when the
     * deck has no such plan or both halves are already there.
     */
    static Card tutorPick(Player ai, Iterable<Card> options) {
        boolean donor = hasDonor(ai);
        boolean gift = hasGift(ai);
        if (donor == gift) return null;
        Card best = null;
        for (Card c : options) {
            if (gift) {
                if (isDonor(c) && (best == null || c.getCMC() < best.getCMC())) best = c;
            } else if (priority(c) > 0 && (best == null || priority(c) > priority(best))) {
                best = c;
            }
        }
        return best;
    }

    /** Lets a triggered give-away pick its opponent, which stock Forge only does for spells. */
    static final class DonorPumpAi extends PumpAi {
        @Override
        protected AiAbilityDecision doTriggerNoCost(Player ai, SpellAbility sa, boolean mandatory) {
            SpellAbility give = isDonorLogic(sa) ? giveStep(sa) : null;
            if (give == null) return super.doTriggerNoCost(ai, sa, mandatory);
            Player opp = pickOpponent(ai, sa);
            if (opp == null || pickGift(ai, give) == null) {
                return new AiAbilityDecision(0, AiPlayDecision.TargetingFailed);
            }
            sa.resetTargets();
            sa.getTargets().add(opp);
            return new AiAbilityDecision(100, AiPlayDecision.WillPlay);
        }
    }

    /** Chooses what to give away, holding a gift that is still worth keeping. */
    static final class DonorControlGainAi extends ControlGainAi {
        @Override
        public AiAbilityDecision chkDrawback(Player ai, SpellAbility sa) {
            if (!"DonateTargetPerm".equals(sa.getParam("AILogic")) || !sa.usesTargeting()) {
                return super.chkDrawback(ai, sa);
            }
            Card gift = pickGift(ai, sa);
            if (gift == null) return new AiAbilityDecision(0, AiPlayDecision.TargetingFailed);
            sa.resetTargets();
            sa.getTargets().add(gift);
            return new AiAbilityDecision(100, AiPlayDecision.WillPlay);
        }
    }

    /**
     * Holds a permanent that will lose its controller the game until there is a way
     * to pass it on, and holds a second one until a donor is actually in play.
     */
    static final class GiftPermanentAi extends PermanentNoncreatureAi {
        @Override
        protected AiAbilityDecision checkApiLogic(Player ai, SpellAbility sa) {
            Card host = sa.getHostCard();
            if (host != null && losesGame(host)) {
                if (!hasDonor(ai)) return new AiAbilityDecision(0, AiPlayDecision.MissingNeededCards);
                // One such permanent is already ticking and nothing in play can pass it on:
                // the mana goes to a donor first, not to a second clock.
                if (!donorInPlay(ai) && controlsLosingGift(ai)) {
                    return new AiAbilityDecision(0, AiPlayDecision.MissingNeededCards);
                }
            }
            return super.checkApiLogic(ai, sa);
        }
    }
}
