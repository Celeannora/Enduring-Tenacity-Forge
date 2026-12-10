export type ManaColor = "W" | "U" | "B" | "R" | "G";

export interface ScryfallCardFace {
  name?: string;
  mana_cost?: string;
  type_line?: string;
  oracle_text?: string;
  colors?: ManaColor[];
  power?: string | null;
  toughness?: string | null;
  loyalty?: string | null;
  image_uris?: {
    small?: string;
    normal?: string;
    large?: string;
    png?: string;
    art_crop?: string;
    border_crop?: string;
  };
}

export interface ScryfallCard {
  id: string;
  oracle_id: string;
  name: string;
  lang: string;
  layout: string;
  card_faces?: ScryfallCardFace[];

  mana_cost?: string;
  cmc: number;
  colors?: ManaColor[];
  color_identity: ManaColor[];
  type_line: string;
  oracle_text?: string;
  keywords?: string[];
  power?: string | null;
  toughness?: string | null;
  loyalty?: string | null;
  produced_mana?: ManaColor[];

  legalities?: {
    standard?: string;
    future?: string;
    [key: string]: string | undefined;
  };
  games?: string[];
  arena_id?: number | null;
  released_at?: string;

  set: string;
  set_name: string;
  set_type?: string;
  collector_number?: string;
  rarity?: string;

  image_uris?: {
    small?: string;
    normal?: string;
    large?: string;
    png?: string;
    art_crop?: string;
    border_crop?: string;
  };

  prices?: {
    usd?: string | null;
    usd_foil?: string | null;
    eur?: string | null;
  };

  edhrec_rank?: number | null;
  game_changer?: boolean;
  flavor_text?: string;
  artist?: string;
}

export interface CardRecord {
  id: string;
  oracleId: string;
  name: string;
  lang: string;
  layout: string;
  cardFacesJson: string | null;

  manaCost: string | null;
  cmc: number;
  colorsJson: string;
  colorIdentityJson: string;
  typeLine: string;
  oracleText: string | null;
  keywordsJson: string;
  power: string | null;
  toughness: string | null;
  loyalty: string | null;
  producedManaJson: string;

  legalityStandard: string | null;
  legalityFuture: string | null;
  bannedInStandard: number;
  /** Full Scryfall legalities object for format-aware filtering. Older DB rows may omit this. */
  legalitiesJson?: string;
  /** Platforms this printing exists on (e.g. ["paper", "arena", "mtgo"]). Older DB rows may omit this. */
  gamesJson?: string;
  /** Numeric MTG Arena ID from Scryfall when verified on Arena (`null` when absent on Arena). */
  arenaId?: number | null;
  /** ISO release date (`YYYY-MM-DD`) used to avoid exporting unreleased future printings to Arena. */
  releasedAt?: string | null;

  setCode: string;
  setName: string;
  setType: string | null;
  collectorNumber: string | null;
  rarity: string | null;

  imageNormal: string | null;
  priceUsd: number | null;
  priceUsdFoil: number | null;
  priceEur: number | null;
  edhrecRank: number | null;
  gameChanger: number;

  flavorText: string | null;
  artist: string | null;

  searchText: string;
  importedAt: string;

  /**
   * Secondary oracle-text tags derived at import/pipeline time.
   * Optional — older DB rows will not have this field.
   * @see deriveSecondaryTags in roles.ts
   */
  secondaryTags?: import("./roles").SecondaryCardTag[];
}

export interface ImportProgress {
  phase: "reading" | "parsing" | "transforming" | "saving" | "done" | "error";
  percent: number;
  processed: number;
  total: number;
  message: string;
}

export interface ImportResult {
  imported: number;
  skipped: number;
  totalSeen: number;
  timestamp: string;
}
