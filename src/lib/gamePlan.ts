/** One-paragraph game plan text per macro archetype, used by Deck health. */
export const PLANS: Record<string, (opts: { color: string; threats: string[]; avg: string }) => string> = {
  Aggro:     ({ color, threats, avg }) =>
    `This ${color} Aggro deck aims to establish an overwhelming board presence in turns 1–3${
      threats[0] ? `, anchored by ${threats[0]}` : ""
    }. Avg MV ${avg} — end the game before the opponent stabilizes. Win target: turns 3–5.`,
  Midrange:  ({ color, threats, avg }) =>
    `This ${color} Midrange deck plays efficient threats and answers on every turn${
      threats[0] ? `, led by ${threats[0]}` : ""
    }. Avg MV ${avg} — out-value opponents in the mid-game and close around turns 5–6.`,
  Control:   ({ color, threats, avg }) =>
    `This ${color} Control deck counters early threats, draws cards, and closes with high-impact finishers${
      threats[0] ? ` like ${threats[0]}` : ""
    }. Avg MV ${avg} — stabilize by turn 5, win turns 7–10.`,
  Combo:     ({ color, threats, avg }) =>
    `This ${color} Combo deck assembles its win condition${
      threats[0] ? ` around ${threats[0]}` : ""
    } as quickly as possible. Avg MV ${avg} — protect the combo, draw into pieces, execute before the opponent applies lethal pressure.`,
  Tempo:     ({ color, threats, avg }) =>
    `This ${color} Tempo deck deploys cheap threats${
      threats[0] ? ` like ${threats[0]}` : ""
    } backed by cheap interaction to stay permanently ahead. Avg MV ${avg} — win turns 4–6.`,
  Ramp:      ({ color, threats, avg }) =>
    `This ${color} Ramp deck accelerates mana to cast outsized payoffs${
      threats[0] ? ` like ${threats[0]}` : ""
    } ahead of curve. Avg MV ${avg} — overwhelm opponents with threats they cannot match on rate.`,
  Prison:    ({ color, threats, avg }) =>
    `This ${color} Prison deck deploys lock pieces and sweepers to deny the opponent's game plan${
      threats[0] ? `, grinding behind ${threats[0]}` : ""
    }. Avg MV ${avg} — lock the board, then win slowly with a single resilient threat.`,
  Unknown:   ({ color, avg }) =>
    `This ${color || "colorless"} deck has an avg MV of ${avg}. Add more cards to auto-detect your game plan.`,
};
