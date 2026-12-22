package etf.bridge;

import java.util.ArrayList;
import java.util.List;
import java.util.function.Predicate;

import forge.LobbyPlayer;
import forge.card.CardStateName;
import forge.deck.CardPool;
import forge.ai.AiCostDecision;
import forge.ai.ComputerUtilCard;
import forge.ai.ComputerUtilCost;
import forge.ai.LobbyPlayerAi;
import forge.ai.PlayerControllerAi;
import forge.game.Game;
import forge.game.ability.AbilityUtils;
import forge.game.ability.ApiType;
import forge.game.card.Card;
import forge.game.card.CardCollection;
import forge.game.cost.Cost;
import forge.game.cost.CostPart;
import forge.game.cost.CostPayment;
import forge.game.cost.CostSacrifice;
import forge.game.player.DelayedReveal;
import forge.game.player.Player;
import forge.game.player.PlayerController;
import forge.game.spellability.OptionalCostValue;
import forge.game.spellability.SpellAbility;
import forge.game.spellability.SpellAbilityPredicates;
import forge.game.zone.ZoneType;
import forge.player.GamePlayerUtil;
import forge.util.collect.FCollectionView;

/**
 * Corrections to how Forge's AI pilots any deck, applied through the player
 * controller so they hold for every card.
 *
 * Lands that enter tapped unless life is paid: see {@link LandAi}.
 *
 * Optional sacrifices: stock Forge adds an optional "sacrifice a permanent" cost
 * (bargain and the like) whenever it could be paid, then refuses the whole spell
 * if it does not like any of the sacrifices. The spell stays in hand all game.
 * Here the optional cost is dropped when nothing is worth sacrificing, so the
 * spell is still cast for its normal cost.
 *
 * Searches that pass through exile ("search for a card, exile it, cast it or
 * put it into your hand"): stock Forge treats the exile as removal and takes its
 * worst card. Here the search takes the card that finishes a give-away plan, or
 * else the card the deck runs the most copies of, limited to what the search can
 * cast for free when that is on offer.
 */
final class PilotAi {
    private PilotAi() {}

    /** An AI seat with the corrections above. Same profile and looks as Forge's own. */
    static LobbyPlayer createPlayer(String name, int avatarIndex, String profile) {
        LobbyPlayer stock = GamePlayerUtil.createAiPlayer(name, avatarIndex, profile);
        if (!(stock instanceof LobbyPlayerAi)) return stock;
        Seat seat = new Seat(name);
        seat.setAiProfile(((LobbyPlayerAi) stock).getAiProfile());
        seat.setAvatarIndex(stock.getAvatarIndex());
        seat.setSleeveIndex(stock.getSleeveIndex());
        return seat;
    }

    private static final class Seat extends LobbyPlayerAi {
        Seat(String name) {
            super(name, null);
        }

        private PlayerControllerAi controllerFor(Player ai) {
            Controller c = new Controller(ai.getGame(), ai, this);
            c.getAi().setUseSimulation(null);
            return c;
        }

        @Override
        public PlayerController createMindSlaveController(Player master, Player slave) {
            return controllerFor(slave);
        }

        @Override
        public Player createIngamePlayer(Game game, int id) {
            Player ai = new Player(getName(), game, id);
            ai.setFirstController(controllerFor(ai));
            return ai;
        }
    }

    private static final class Controller extends PlayerControllerAi {
        Controller(Game game, Player p, LobbyPlayer lp) {
            super(game, p, lp);
        }

        @Override
        public List<SpellAbility> chooseSpellAbilityToPlay() {
            List<SpellAbility> picked = super.chooseSpellAbilityToPlay();
            if (picked == null || picked.size() != 1 || picked.get(0) == null || !picked.get(0).isLandAbility()) return picked;
            SpellAbility better = LandAi.betterLandDrop(player, picked.get(0));
            if (better == null) return picked;
            List<SpellAbility> swapped = new ArrayList<>();
            swapped.add(better);
            return swapped;
        }

        @Override
        public boolean payCostToPreventEffect(Cost cost, SpellAbility sa, boolean alreadyPaid, FCollectionView<Player> allPayers) {
            Boolean untapped = alreadyPaid ? null : LandAi.payLifeForUntapped(player, cost, sa);
            if (untapped == null) return super.payCostToPreventEffect(cost, sa, alreadyPaid, allPayers);
            if (!untapped || !ComputerUtilCost.canPayCost(cost, sa, player, true)) return false;
            return new CostPayment(cost, sa).payComputerCosts(new AiCostDecision(player, sa, true));
        }

        @Override
        public List<OptionalCostValue> chooseOptionalCosts(SpellAbility chosen, List<OptionalCostValue> optionalCostValues) {
            List<OptionalCostValue> picked = super.chooseOptionalCosts(chosen, optionalCostValues);
            if (picked == null || picked.isEmpty()) return picked;
            List<OptionalCostValue> kept = new ArrayList<>();
            for (OptionalCostValue opt : picked) {
                if (sacrificesAnother(opt) && !ComputerUtilCost.checkSacrificeCost(player, opt.getCost(), chosen.getHostCard(), chosen)) continue;
                kept.add(opt);
            }
            return kept;
        }

        @Override
        public Card chooseSingleCardForZoneChange(ZoneType destination, List<ZoneType> origin, SpellAbility sa, CardCollection fetchList,
                DelayedReveal delayedReveal, String selectPrompt, boolean isOptional, Player decider) {
            if (decider != player || fetchList == null || fetchList.isEmpty() || !isSearchThroughExile(destination, origin, sa)) {
                return super.chooseSingleCardForZoneChange(destination, origin, sa, fetchList, delayedReveal, selectPrompt, isOptional, decider);
            }
            if (delayedReveal != null) reveal(delayedReveal);
            boolean donor = DonationAi.hasDonor(player);
            CardCollection pool = new CardCollection();
            for (Card c : fetchList) {
                if (c.isLand() || (!donor && DonationAi.losesGame(c))) continue;
                pool.add(c);
            }
            if (pool.isEmpty()) return super.chooseSingleCardForZoneChange(ZoneType.Hand, origin, sa, fetchList, null, selectPrompt, isOptional, decider);

            SpellAbility play = freeCastStep(sa);
            if (play != null) {
                Predicate<SpellAbility> valid = play.hasParam("ValidSA")
                        ? SpellAbilityPredicates.isValid(play.getParam("ValidSA").split(","), player, play.getHostCard(), play) : null;
                CardCollection castable = new CardCollection();
                for (Card c : pool) {
                    if (!AbilityUtils.getSpellsFromPlayEffect(c, player, CardStateName.Original, false, valid).isEmpty()) castable.add(c);
                }
                if (!castable.isEmpty()) pool = castable;
            }
            Card forPlan = DonationAi.tutorPick(player, pool);
            return forPlan != null ? forPlan : deckCore(pool, sa.getHostCard());
        }

        /**
         * With no plan to finish, find what the deck is built around: the card it
         * runs the most copies of, the costlier one on a tie. Skips the searching
         * card itself and a legend already in play.
         */
        private Card deckCore(CardCollection pool, Card source) {
            CardPool main = player.getRegisteredPlayer() == null || player.getRegisteredPlayer().getDeck() == null
                    ? null : player.getRegisteredPlayer().getDeck().getMain();
            Card best = null;
            int bestCopies = -1;
            for (Card c : pool) {
                if (source != null && c.getName().equals(source.getName())) continue;
                if (c.getType().isLegendary() && player.isCardInPlay(c.getName())) continue;
                int copies = main == null ? 0 : main.countByName(c.getName());
                if (copies > bestCopies || (copies == bestCopies && c.getCMC() > best.getCMC())) {
                    best = c;
                    bestCopies = copies;
                }
            }
            return best != null ? best : ComputerUtilCard.getBestAI(pool);
        }

        private static boolean sacrificesAnother(OptionalCostValue opt) {
            if (opt.getCost() == null) return false;
            for (CostPart part : opt.getCost().getCostParts()) {
                if (part instanceof CostSacrifice && !part.payCostFromSource()) return true;
            }
            return false;
        }

        /** A search of the player's own library whose card is exiled and then cast or put into hand. */
        private boolean isSearchThroughExile(ZoneType destination, List<ZoneType> origin, SpellAbility sa) {
            if (destination != ZoneType.Exile || origin == null || !origin.contains(ZoneType.Library)) return false;
            if (sa == null || sa.getActivatingPlayer() != player || !sa.hasParam("RememberChanged") || sa.usesTargeting()) return false;
            for (SpellAbility a = sa.getSubAbility(); a != null; a = a.getSubAbility()) {
                if (!a.getParamOrDefault("Defined", "").contains("Remembered")) continue;
                if (a.getApi() == ApiType.Play) return true;
                if (a.getApi() == ApiType.ChangeZone && "Exile".equals(a.getParam("Origin")) && "Hand".equals(a.getParam("Destination"))) return true;
            }
            return false;
        }

        /** The step that will cast the found card for free, if its condition holds right now. */
        private static SpellAbility freeCastStep(SpellAbility sa) {
            for (SpellAbility a = sa.getSubAbility(); a != null; a = a.getSubAbility()) {
                if (a.getApi() != ApiType.Play || !a.hasParam("WithoutManaCost")) continue;
                if (!a.getParamOrDefault("Defined", "").contains("Remembered")) continue;
                return a.getConditions() == null || a.getConditions().areMet(a) ? a : null;
            }
            return null;
        }
    }
}
