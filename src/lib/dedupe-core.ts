/**
 * One match, one card, one history row (Maxime, 2026-12-29).
 *
 * Two pipeline generations sealed the same match: the old SportScore
 * flow (`ss-`, canonical spellings: "Benfica") and the Paryaj flow
 * (`paryaj-`, display spellings: "Benfica Lisbonne"). The SportScore
 * sealing is now disabled, and this dedupe hides the legacy duplicate
 * wherever a Paryaj row exists for the same match: same league, same
 * kickoff, and a shared significant name token on BOTH sides (so two
 * different matches at the same hour never merge). Unique legacy rows
 * with no Paryaj twin stay visible: history is never erased. The SQL
 * migration 20261229010000 applies the same rule in the database RPCs
 * so totals recalculate too.
 */
const STOP = new Set([
  "fc", "cf", "sc", "ac", "rc", "cs", "cd", "ud", "sd", "club", "de", "la",
  "le", "the", "and", "st", "afc", "sad", "cp", "sk", "fk", "as", "ss",
  "us", "ca", "calcio", "foot", "wanderers",
]);

/** Translated display name (Paryaj, French) -> canonical token, identical
 * to public.winala_team_tokens in the database (patch 2026-12-29, exhaustive
 * audit: Palerme/Palermo, Valence/Valencia, Sud Tyrol/Südtirol...). */
const CANON: Record<string, string> = {
  francfort: "frankfurt", augsbourg: "augsburg", cologne: "koln",
  mayence: "mainz", hambourg: "hamburg", fribourg: "freiburg",
  brunswick: "braunschweig", magdebourg: "magdeburg", nuremberg: "nurnberg",
  hanovre: "hannover", wolfsbourg: "wolfsburg", rome: "roma",
  bologne: "bologna", come: "como", parme: "parma", naples: "napoli",
  padoue: "padova", tyrol: "sudtirol", sud: "sudtirol", verone: "verona",
  palerme: "palermo", espanyol: "espanol", barcelone: "barcelona",
  seville: "sevilla", corogne: "coruna", valence: "valencia",
  cadix: "cadiz", cordoue: "cordoba", gerone: "girona", grenade: "granada",
  majorque: "mallorca", goztepe: "goztep", levadiakos: "levadeiakos",
  monchengladbach: "gladbach", lisbon: "sporting", athenes: "athens",
  genes: "genoa", turin: "torino", bruges: "brugge", gantoise: "gent",
  nimegue: "nijmegen",
};

export function teamTokens(name: string): Set<string> {
  const flat = (name ?? "")
    .toLowerCase()
    .replace(/œ/g, "oe")
    .replace(/æ/g, "ae")
    .replace(/ß/g, "ss")
    .replace(/ø/g, "o")
    .replace(/ł/g, "l")
    .replace(/đ/g, "d")
    .replace(/ı/g, "i")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "");
  return new Set(
    flat
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3 && !STOP.has(t))
      .map((t) => CANON[t] ?? t),
  );
}

function shares(a: string, b: string): boolean {
  const tb = teamTokens(b);
  for (const t of teamTokens(a)) if (tb.has(t)) return true;
  return false;
}

export interface Dedupable {
  id: string;
  match_id?: string;
  league?: string;
  league_id?: string;
  league_name?: string;
  home_team: string;
  away_team: string;
  kickoff_time: string;
  market?: string;
}

/** Drop every legacy `ss-` row that has a `paryaj-` twin (same league,
 * kickoff and market when present, shared token home AND away). */
const matchId = (r: Dedupable) => r.match_id ?? r.id;
const leagueOf = (r: Dedupable) => r.league ?? r.league_id ?? r.league_name;

export function dedupeLegacy<T extends Dedupable>(rows: T[]): T[] {
  const paryaj = rows.filter((r) => matchId(r).startsWith("paryaj-"));
  if (!paryaj.length) return rows;
  return rows.filter(
    (r) =>
      !matchId(r).startsWith("ss-") ||
      !paryaj.some(
        (p) =>
          leagueOf(p) === leagueOf(r) &&
          p.kickoff_time === r.kickoff_time &&
          (r.market === undefined || p.market === r.market) &&
          shares(r.home_team, p.home_team) &&
          shares(r.away_team, p.away_team),
      ),
  );
}
