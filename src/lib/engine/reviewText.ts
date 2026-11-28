/** Forge writes "You has ..." because it treats "You" as a player name. */
export function tidyReviewText(text: string): string {
  const life = /^Life: (You|Opponent) (-?\d+) > (-?\d+)$/.exec(text.trim());
  if (life) return `${life[1] === "You" ? "Your" : "Opponent's"} life: ${life[2]} → ${life[3]}`;
  return text
    .replace(/\bYou has\b/g, "You have")
    .replace(/\bYou was\b/g, "You were")
    .replace(/\bYou is\b/g, "You are")
    .replace(/\bover themself\b/g, "over yourself")
    .replace(/\s+-\s+/g, " - ");
}
