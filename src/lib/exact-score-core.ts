/**
 * Exact score only for the big matches (Maxime, 2026-12-20, replacing the
 * 18 % threshold of 2026-12-19: it fired in about 1 match in 37, so the
 * user saw almost nothing). Liga, Premier League, Serie A or Ligue 1, AND
 * one of these 14 teams on the pitch (Monaco explicitly removed, Marseille
 * kept): the paid analysis then shows the 3 most probable scores with their
 * true percentages, however low. Everywhere else, no exact score at all.
 *
 * Same rule, same canonical football-data spellings as the model
 * (model/winala_model/markets.py BIG_MATCH_TEAMS, names verified in
 * team_matching ALIASES / LEGACY_ALIASES). The model already records no
 * score outside a big match; this front gate also cleans analyses recorded
 * before the rule (5 scores, or a score kept only for passing 18 %) the
 * moment the page deploys, without waiting for the next pipeline run. An
 * analysis with no resolved canonical names (old, demo) shows no score.
 * The sealed tracker history is never touched here.
 */
export const BIG_MATCH_TEAMS: Record<string, readonly string[]> = {
  liga: ["Barcelona", "Real Madrid", "Ath Madrid"],
  pl: ["Man City", "Arsenal", "Liverpool", "Chelsea", "Man United"],
  seriea: ["Inter", "Milan", "Juventus", "Napoli"],
  l1: ["Paris SG", "Marseille"],
};

export function isBigMatch(
  league: string | null | undefined,
  home: string | null | undefined,
  away: string | null | undefined,
): boolean {
  const teams = league ? BIG_MATCH_TEAMS[league] : undefined;
  return Boolean(teams && ((home && teams.includes(home)) || (away && teams.includes(away))));
}

export interface ExactScore {
  score: string;
  probability: number;
}

/** The 3 scores to show, or null when this match gets no exact score. */
export function exactScoresFor(prediction: {
  markets: { top_scores?: ExactScore[] };
  paryaj?: { league: string; winala_home?: string | null; winala_away?: string | null };
}): ExactScore[] | null {
  const p = prediction.paryaj;
  if (!p || !isBigMatch(p.league, p.winala_home, p.winala_away)) return null;
  const scores = (prediction.markets.top_scores ?? []).filter(
    (t) => t && typeof t.score === "string" && t.probability > 0 && t.probability <= 1,
  );
  return scores.length > 0 ? scores.slice(0, 3) : null;
}
