import { validateDeck, type DeckEntry, type ValidationResult, type ValidationViolation } from '../legality';
import type { FocusEntry, GenerateOptions } from './types';
import { getFormatRules } from '../formats';

/** The existing generator land safeguard is hard; archetype and curve targets are soft. */
export const ABSOLUTE_MINIMUM_LANDS = 10;

export function generationMainboardSize(options: GenerateOptions): number {
  const rules = getFormatRules(options.format);
  const requested = options.maxMainboardSize ?? options.mainboardSize ?? rules.defaultMainboardSize;
  if (!Number.isFinite(requested)) return rules.defaultMainboardSize;
  return Math.max(rules.minMainboardSize, Math.min(rules.maxMainboardSize, Math.round(requested)));
}

export function focusMode(entry: FocusEntry): NonNullable<FocusEntry['quantityMode']> {
  return entry.quantityLocked ? 'exact' : entry.quantityMode ?? 'exact';
}

export function focusFloor(entry: FocusEntry): number {
  return focusMode(entry) === 'auto' ? 1 : entry.quantity;
}

/** Reject malformed quantities before any copy-expanding simulation or scoring loop.
 * Legal but unsatisfied requirements are reported against the actual finished deck. */
export function generationInputViolations(options: GenerateOptions): ValidationViolation[] {
  const violations: ValidationViolation[] = [];
  const size = generationMainboardSize(options);
  for (const entry of [...(options.seedEntries ?? []), ...(options.focusEntries ?? [])]) {
    if (!Number.isSafeInteger(entry.quantity) || entry.quantity <= 0 || entry.quantity > size) {
      violations.push({ rule: 'INVALID_QUANTITY', message: `${entry.card.name}: requested quantity must be an integer from 1 to ${size}.`, cardNames: [entry.card.name] });
    }
  }
  const seen = new Set<string>();
  for (const entry of options.focusEntries ?? []) {
    if (entry.board !== 'main' || !['auto', 'minimum', 'exact'].includes(focusMode(entry)) || seen.has(entry.card.oracleId)) {
      violations.push({ rule: 'INVALID_FOCUS', message: `${entry.card.name}: specify one mainboard focus with auto, minimum or exact quantity.`, cardNames: [entry.card.name] });
    }
    seen.add(entry.card.oracleId);
  }
  return violations;
}

/** Final acceptance report; unlike pool filtering, this also sees seeds and lands. */
export function validateGenerationResult(entries: DeckEntry[], options: GenerateOptions): ValidationResult {
  const result = validateDeck(entries, options.format);
  const violations = [...result.violations, ...generationInputViolations(options)];
  const target = generationMainboardSize(options);
  if (result.mainCount !== target) violations.push({ rule: 'TARGET_SIZE', message: `Generated mainboard has ${result.mainCount} cards; requested ${target}.` });
  const lands = entries.filter(e => e.board === 'main' && e.card.typeLine.includes('Land')).reduce((sum, e) => sum + e.quantity, 0);
  if (lands < ABSOLUTE_MINIMUM_LANDS && result.mainCount >= target) {
    violations.push({ rule: 'LAND_FLOOR', message: `Only ${lands} lands fit; generation requires at least ${ABSOLUTE_MINIMUM_LANDS}. Reduce required nonland copies.` });
  }
  const actualCount = (request: DeckEntry) => entries
    .filter(e => e.board === request.board && e.card.oracleId === request.card.oracleId)
    .reduce((sum, e) => sum + e.quantity, 0);
  for (const focus of options.focusEntries ?? []) {
    const actual = actualCount(focus);
    const floor = focusFloor(focus);
    const exact = focusMode(focus) === 'exact';
    if (exact ? actual !== floor : actual < floor) {
      violations.push({ rule: 'FOCUS_QUANTITY', message: `${focus.card.name} requires ${exact ? 'exactly' : 'at least'} ${floor} on the mainboard; received ${actual}.`, cardNames: [focus.card.name] });
    }
  }
  let swaps = Math.max(0, Math.floor(options.seedFuzzSwaps ?? 0));
  for (const seed of options.seedEntries ?? []) {
    if (!seed.quantityLocked && (seed.board !== 'main' || options.seedPolicy === 'inspiration')) continue;
    const actual = actualCount(seed);
    if (seed.quantityLocked) {
      if (actual !== seed.quantity) violations.push({ rule: 'LOCKED_QUANTITY', message: `${seed.card.name} must retain its locked quantity ${seed.quantity}; received ${actual}.`, cardNames: [seed.card.name] });
      continue;
    }
    const land = seed.card.typeLine.includes('Land');
    const exact = !land && options.seedPolicy !== 'strong-preference';
    const deficit = Math.max(0, seed.quantity - actual);
    if ((exact && actual > seed.quantity) || deficit > (land ? 0 : swaps)) {
      violations.push({ rule: 'SEED_QUANTITY', message: `${seed.card.name}: requested ${exact ? 'exactly' : 'at least'} ${seed.quantity}, received ${actual} outside the allowed seed swaps.`, cardNames: [seed.card.name] });
    }
    if (!land) swaps = Math.max(0, swaps - deficit);
  }
  {
    const allowed = new Set<string>(options.colors);
    if (options.allowSeedColorExpansion) {
      for (const entry of options.seedEntries ?? []) {
        try {
          const identity: unknown = JSON.parse(entry.card.colorIdentityJson);
          if (Array.isArray(identity)) for (const color of identity) if (typeof color === 'string' && 'WUBRG'.includes(color) && color.length === 1) allowed.add(color);
        } catch { /* The final card pass reports invalid identities. */ }
      }
    }
    const offColor: string[] = [];
    const invalidIdentity: string[] = [];
    for (const entry of entries) {
      try {
        const identity: unknown = JSON.parse(entry.card.colorIdentityJson);
        if (!Array.isArray(identity) || identity.some(c => typeof c !== 'string' || c.length !== 1 || !'WUBRG'.includes(c))) throw new Error('Invalid identity');
        if (identity.some(c => !allowed.has(c as string))) offColor.push(entry.card.name);
      } catch { invalidIdentity.push(entry.card.name); }
    }
    if (offColor.length) violations.push({ rule: 'COLOR_IDENTITY', message: `Cards outside selected colors: ${[...new Set(offColor)].join(', ')}`, cardNames: [...new Set(offColor)] });
    if (invalidIdentity.length) violations.push({ rule: 'INVALID_COLOR_IDENTITY', message: `Cannot validate color identity: ${[...new Set(invalidIdentity)].join(', ')}`, cardNames: [...new Set(invalidIdentity)] });
  }
  if (options.maxCardPriceUsd != null) {
    const overPrice = entries.filter(e => e.card.priceUsd != null && e.card.priceUsd > options.maxCardPriceUsd!).map(e => e.card.name);
    if (overPrice.length) violations.push({ rule: 'MAX_CARD_PRICE', message: `Cards exceed the per-card price limit: ${[...new Set(overPrice)].join(', ')}`, cardNames: [...new Set(overPrice)] });
  }
  return { ...result, violations, legal: violations.length === 0 };
}
