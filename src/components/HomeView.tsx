import { useEffect, useMemo } from "react";
import { useDeckStore } from "../store/deckStore";
import { startNewDeck } from "../store/deckSafety";
import { CONSTRUCTED_FORMATS, getFormatRules, type ConstructedFormat } from "../lib/formats";
import { ManaPip } from "./ui/brand";
import { getDeckSources } from "../lib/deckSources";
import { IconArrowRight, IconDeck, IconFlask, IconFolder } from "./ui/icons";
import type { ManaColor } from "../lib/types";

const WUBRG: ManaColor[] = ["W", "U", "B", "R", "G"];
const HOME_PROGRESS_SEGMENTS = 20;

interface Props {
  onImport: () => void;
  onContinue: () => void;
  onGenerate: () => void;
  onEdit: () => void;
  onTest: () => void;
  onOpenSaved: (id: string) => void;
  onAllDecks: () => void;
}

function parseColors(value: string): ManaColor[] {
  try {
    const colors = JSON.parse(value) as string[];
    return WUBRG.filter((color) => colors.includes(color));
  } catch {
    return [];
  }
}

function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function HomeView({ onImport, onContinue, onGenerate, onEdit, onTest, onOpenSaved, onAllDecks }: Props) {
  const deckName = useDeckStore(s => s.deckName);
  const entries = useDeckStore(s => s.entries);
  const activeDeckId = useDeckStore(s => s.activeDeckId);
  const validation = useDeckStore(s => s.validation);
  const mainCount = validation.mainCount;
  const sideCount = validation.sideCount;
  const savedDecks = useDeckStore(s => s.savedDecks);
  const loadSavedDecks = useDeckStore(s => s.loadSavedDecks);
  const format = useDeckStore(s => s.format);
  const setFormat = useDeckStore(s => s.setFormat);
  const formatRules = getFormatRules(format);
  const deckSources = getDeckSources(format);
  const readyToTest = mainCount >= formatRules.minMainboardSize && validation.legal;
  const hasDeckCards = mainCount + sideCount > 0;
  const currentSavedDeck = savedDecks.find(deck => deck.id === activeDeckId);

  useEffect(() => { void loadSavedDecks(); }, [loadSavedDecks]);

  const colors = useMemo(() => {
    const set = new Set<ManaColor>();
    for (const entry of entries) {
      if (entry.board !== "main") continue;
      for (const color of parseColors(entry.card.colorIdentityJson)) set.add(color);
    }
    return WUBRG.filter(color => set.has(color));
  }, [entries]);

  const composition = useMemo(() => {
    const totals = { creatures: 0, spells: 0, lands: 0 };
    for (const entry of entries) {
      if (entry.board !== "main") continue;
      const frontType = entry.card.typeLine.split(" // ")[0].toLowerCase();
      if (frontType.includes("land")) totals.lands += entry.quantity;
      else if (frontType.includes("creature")) totals.creatures += entry.quantity;
      else totals.spells += entry.quantity;
    }
    return totals;
  }, [entries]);

  const recent = savedDecks.filter(deck => deck.id !== activeDeckId).slice(0, 3);
  const remaining = Math.max(0, formatRules.minMainboardSize - mainCount);
  const completedProgressSegments = Math.round(
    Math.min(mainCount, formatRules.minMainboardSize) / formatRules.minMainboardSize * HOME_PROGRESS_SEGMENTS,
  );
  const featuredCard = entries.find(entry => entry.board === "main" && entry.card.imageNormal)?.card;
  const sideboardDescription = formatRules.sideboardSize == null
    ? "no sideboard"
    : `sideboard up to ${formatRules.sideboardSize}`;
  const copyDescription = formatRules.singleton
    ? "singleton"
    : `up to ${formatRules.maxCopies} copies per card`;
  const deckSizeDescription = formatRules.minMainboardSize === formatRules.maxMainboardSize
    ? `${formatRules.minMainboardSize}-card deck`
    : `${formatRules.minMainboardSize}-card minimum`;
  const deckHint = readyToTest
    ? "Ready to test against the current metagame."
    : mainCount >= formatRules.minMainboardSize
      ? "Review deck health to see which format rules need attention."
      : mainCount === 0
        ? "Start with a generated list, your own card choices, or an import."
        : `Add ${remaining} more card${remaining === 1 ? "" : "s"} to meet the ${formatRules.label} minimum.`;
  const showDeckHint = mainCount === 0 || mainCount >= formatRules.minMainboardSize;

  const nextAction = readyToTest
    ? { label: "Test this deck", icon: <IconFlask size={16} />, run: onTest }
    : mainCount === 0
      ? { label: "Start building", icon: <IconArrowRight size={16} />, run: onContinue }
      : mainCount >= formatRules.minMainboardSize
        ? { label: "Review deck", icon: <IconArrowRight size={16} />, run: onContinue }
        : { label: `Add ${remaining} card${remaining === 1 ? "" : "s"}`, icon: <IconArrowRight size={16} />, run: onContinue };

  return (
    <div className="home-page">
      <header className="home-welcome">
        <div className="home-intro">
          <h1 id="home-title">Build your next deck.</h1>
          <p className="home-intro-copy">Choose a format, then continue a deck or start a new list your way.</p>
        </div>
        <div className="home-format-column">
          <div className="home-format-field">
            <label className="home-field-label" htmlFor="home-format">Format for your next deck</label>
            <select
              id="home-format"
              data-testid="home-format"
              value={format}
              onChange={(event) => setFormat(event.target.value as ConstructedFormat)}
              className="home-format-select"
            >
              {CONSTRUCTED_FORMATS.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
            </select>
            <p className="home-format-detail">{deckSizeDescription} · {sideboardDescription} · {copyDescription}</p>
          </div>
        </div>
      </header>

      <section className="home-workbench" aria-label="Deck workbench">
          <section className="home-start-options" aria-labelledby="home-start-heading">
            <div className="home-start-head">
              <h2 id="home-start-heading" className="home-path-heading">Choose a starting path</h2>
              <span className="home-start-subtle">No steps to complete first</span>
            </div>
            <article className="home-start-feature">
              <div>
                <h3>Build with a plan</h3>
                <p>Set colors and a play style, then generate a list and tune it.</p>
              </div>
              <button className={`home-start-feature-action${hasDeckCards ? " is-quiet" : ""}`} type="button" onClick={onGenerate}>
                Open deck builder <IconArrowRight size={16} />
              </button>
            </article>
            <div className="home-path-grid">
              <article className="home-path-card">
                <span className="home-path-icon" aria-hidden="true"><IconDeck size={18} /></span>
                <h3>Create from scratch</h3>
                <p>Choose each card yourself.</p>
                <div className="home-path-actions">
                  <button className="home-path-action home-path-action-primary" type="button" onClick={onContinue}>Build manually</button>
                </div>
              </article>

              <article className="home-path-card">
                <span className="home-path-icon" aria-hidden="true"><IconFolder size={18} /></span>
                <h3>Import a decklist</h3>
                <p>Paste a list or choose a file.</p>
                <div className="home-path-actions">
                  <button className="home-path-action home-path-action-primary" type="button" onClick={onImport}>Choose a list</button>
                </div>
              </article>

            </div>
            <div className="home-sources" aria-label="Published deck sources">
              <span>Already have a list?</span>
              {deckSources.map(source => (
                <a key={source.id} href={source.href} target="_blank" rel="noopener noreferrer" aria-label={`${source.label}: ${source.detail}`}>
                  {source.label}
                </a>
              ))}
            </div>
            <p className="home-source-note">External lists may need format or legality checks before you play.</p>
          </section>

        <aside className="home-ledger" aria-labelledby="home-current-deck">
          <div className="home-ledger-head">
            <span className="home-ledger-label">Current deck</span>
            <span className={`home-saved-tag${currentSavedDeck ? " is-saved" : ""}`}>
              <span aria-hidden="true" />{currentSavedDeck ? "Saved locally" : "Not saved yet"}
            </span>
          </div>
          <div className="home-deck-identity">
            <div>
              <h2 className="home-deck-title" id="home-current-deck">{deckName || "Untitled deck"}</h2>
              <p className="home-deck-subtitle">{formatRules.label} · {currentSavedDeck ? `updated ${formatDate(currentSavedDeck.updatedAt)}` : "current working list"}</p>
            </div>
            <div className={`home-card-preview${featuredCard?.imageNormal ? " has-image" : ""}`} aria-hidden="true">
              {featuredCard?.imageNormal && <img src={featuredCard.imageNormal} alt="" loading="lazy" />}
            </div>
          </div>

          <div className="home-count-line">
            <div><strong>{mainCount}</strong><span> of <span>{formatRules.minMainboardSize}</span> cards</span></div>
            <span className="home-remaining"><b>{remaining}</b> to minimum</span>
          </div>
          <div
            className="home-progress"
            role="progressbar"
            aria-label="Mainboard completion"
            aria-valuenow={Math.min(mainCount, formatRules.minMainboardSize)}
            aria-valuemin={0}
            aria-valuemax={formatRules.minMainboardSize}
            aria-valuetext={`${mainCount} mainboard cards; ${remaining} needed to meet the ${formatRules.label} minimum`}
            style={{ gridTemplateColumns: `repeat(${HOME_PROGRESS_SEGMENTS}, minmax(1px, 1fr))` }}
          >{Array.from({ length: HOME_PROGRESS_SEGMENTS }, (_, index) => (
            <i key={index} className={index < completedProgressSegments ? "on" : (index + 1) % 5 === 0 ? "mark" : undefined} />
          ))}</div>
          <p className="home-deck-hint" aria-hidden={!showDeckHint}>
            {showDeckHint ? deckHint : ""}
          </p>

          <div className="home-composition" aria-label="Mainboard composition">
            <div><strong>{composition.creatures}</strong><span>Creatures</span></div>
            <div><strong>{composition.spells}</strong><span>Other spells</span></div>
            <div><strong>{composition.lands}</strong><span>Lands</span></div>
          </div>
          {sideCount > 0 && <p className="home-sideboard-count">Sideboard · {sideCount} card{sideCount === 1 ? "" : "s"}</p>}

          <div className="home-ledger-bottom">
            <div className="home-mana-row" aria-label={colors.length ? `Color identity: ${colors.join(", ")}` : "Color identity not set"}>
              {colors.length ? colors.map(color => <ManaPip key={color} color={color} size={20} />) : <span>No colors yet</span>}
            </div>
            <div className="home-ledger-actions">
              {hasDeckCards && <button className="home-edit" type="button" onClick={onEdit}>Edit deck</button>}
              <button className={`home-continue${hasDeckCards ? "" : " is-quiet"}`} type="button" onClick={nextAction.run}>
                {nextAction.label}{nextAction.icon}
              </button>
            </div>
          </div>
          {hasDeckCards && (
            <div className="home-reset-row">
              <button
                className="home-reset-button"
                type="button"
                title="Saves this deck, then starts an empty one"
                onClick={() => void startNewDeck()}
              >New deck</button>
            </div>
          )}
        </aside>
      </section>

      <section className="home-recent" aria-labelledby="home-recent-title">
        <div className="home-recent-head">
          <h2 id="home-recent-title">Recently saved</h2>
          <button className="home-all-decks" type="button" onClick={onAllDecks}>All saved decks <IconArrowRight size={15} /></button>
        </div>
        {recent.length > 0 ? (
          <ul className="home-recent-list">
            {recent.map(deck => {
              const count = Object.values(deck.mainboard).reduce((sum, quantity) => sum + quantity, 0);
              const savedFormat = getFormatRules(deck.format);
              return (
                <li key={deck.id}>
                  <button className="home-recent-item" type="button" onClick={() => onOpenSaved(deck.id)}>
                    <span className="home-deck-glyph" aria-hidden="true"><IconDeck size={17} /></span>
                    <span className="home-recent-copy">
                      <strong>{deck.name || "Untitled deck"}</strong>
                      <span>{savedFormat.label} · {count} card{count === 1 ? "" : "s"}</span>
                    </span>
                    <span className="home-recent-date">{formatDate(deck.updatedAt)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="home-recent-empty">Saved decks will appear here when you save a list.</p>
        )}
      </section>
    </div>
  );
}
