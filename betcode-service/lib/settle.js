// Reliable settlement, the same rules as the Python model, without GitHub
// Actions (2026-12-19: its crons ran hours late or not at all -- last run
// 14:57 EST, the 15:47/16:47/17:47 ones absent, 11 finished matches still
// SCHEDULED that evening). This is settle-only: no Paryaj read, no analysis,
// no ticket, no betcode, no probability, no money of ours.
//
// Ported rule for rule from:
//   model/winala_model/app_analyses.py  settlement_plan / pick_result /
//                                       settle_open_matches / open_picks
//   model/winala_model/daily_tickets.py find_score / leg_result /
//                                       ticket_result / settle_ticket
//   model/winala_model/espn_results.py  parse_events (completed only)
//   model/winala_model/team_matching.py norm / resolve_team (exact, never
//                                       fuzzy; tables GENERATED from the
//                                       Python, see settle-tables.js)
//   model/winala_model/data.py          football-data CSV, UK local times
//
// Three deliberate differences, all for speed, none for leniency:
// * Candidates from kickoff + 100 min (Python: 2 h). The guard is not the
//   clock alone -- a match with stoppage time often ends after 100 min,
//   and this endpoint can be called the minute a match becomes eligible.
//   Inside the 100 min to 2 h window, ONLY a score the source itself
//   marks finished (ESPN `completed`) can write; an archive row, which
//   carries no final marker, is accepted only once the kickoff is at
//   least 2 h old (the Python clock). See findScore.
// * Sources are fetched only for the leagues actually pending, ESPN only
//   for the pending kickoff days (+/-1 day, last 10 days; older backlog is
//   archive territory), everything in parallel -- a Vercel function has
//   seconds, not the Python run's minutes.
// * Known teams = current + previous football-data season (Python: since
//   2023) PLUS the verified alias targets of that league, so a promoted
//   team whose first result football-data has not published yet still
//   resolves exactly instead of waiting days. Aliases stay exact 1:1.
//
// Safety without a shared secret: the caller supplies NOTHING (no parameter
// is read), only a real final score from ESPN/football-data can write, the
// database settles each pick/ticket once (settle_prediction /
// settle_paryaj_ticket, service_role), the match PATCH is guarded on
// SCHEDULED, and a match with no result 7 days after kickoff is POSTPONED,
// which runs the database refund trigger -- exactly as the Python. Calling
// this endpoint early, late, twice or maliciously can only do what the
// next honest settlement would do anyway.
import { ALIASES, DIVISIONS, ESPN_ALIASES, ESPN_LEAGUES, LEGACY_ALIASES } from "./settle-tables.js";
import { SUPABASE_URL, env } from "./tranzak.js";

export const CANDIDATE_AFTER_MS = 100 * 60 * 1000;
/** Without a source final marker (archive row), the Python 2 h clock. */
export const UNMARKED_AFTER_MS = 2 * 3600 * 1000;
export const VOID_AFTER_DAYS = 7;
export const RESULT_TOLERANCE_DAYS = 3;
const DAY = 24 * 3600 * 1000;
const UA = { "User-Agent": "winala-model/1.0" };

// --- team_matching.py, exact only -----------------------------------------
const LEGAL = /\b(fc|cf|afc|sc|ac|as|ss|us|rc|cd|ud|sk|fk|club|calcio)\b/g;
export function norm(s) {
  const flat = String(s || "").normalize("NFKD").replace(/\p{M}/gu, "");
  return flat.toLowerCase().replace(LEGAL, " ").replace(/[^a-z0-9 ]/g, " ")
    .split(/\s+/).filter(Boolean).join(" ");
}

/** [canonical, method] or [null, reason]. Exact only, never fuzzy. */
export function resolveTeam(league, name, known) {
  const target = ALIASES[league]?.[name] || LEGACY_ALIASES[league]?.[name];
  if (target)
    return known.has(target) ? [target, "alias"]
      : [null, `alias target ${JSON.stringify(target)} not in ${league} history`];
  const n = norm(name);
  const hits = [...known].filter((t) => n && norm(t) === n);
  if (hits.length === 1) return [hits[0], "normalised-exact"];
  return [null, hits.length ? `ambiguous normalised name ${JSON.stringify(name)}`
    : `unknown team ${JSON.stringify(name)} in ${league}`];
}

/** Verified alias targets of a league (see header: known-teams union). */
export const aliasTargets = (league) => new Set([
  ...Object.values(ALIASES[league] || {}),
  ...Object.values(LEGACY_ALIASES[league] || {}),
  ...Object.values(ESPN_ALIASES[league] || {}),
]);

// --- app_analyses.py pick_result / daily_tickets.py leg rules --------------
export function pickResult(market, pick, home, away, hg, ag) {
  if (market === "1X2") {
    const actual = hg > ag ? home : ag > hg ? away : "Nul";
    return pick === actual ? "WIN" : "LOSS";
  }
  if (market === "BTTS") return pick === (hg > 0 && ag > 0 ? "Oui" : "Non") ? "WIN" : "LOSS";
  if (market === "Plus/Moins 2,5") return pick === (hg + ag > 2.5 ? "Over" : "Under") ? "WIN" : "LOSS";
  if (market === "Score exact") return pick === `${hg}-${ag}` ? "WIN" : "LOSS";
  throw new Error(`marché inconnu au règlement : ${market}`);
}

export function legResult(key, hg, ag) {
  const total = hg + ag;
  const won = {
    "1x2:1": hg > ag, "1x2:x": hg === ag, "1x2:2": ag > hg,
    "dc:1x": hg >= ag, "dc:x2": ag >= hg, "dc:12": hg !== ag,
    "btts:yes": hg > 0 && ag > 0, "btts:no": hg === 0 || ag === 0,
    "goals:over_1.5": total > 1.5, "goals:under_1.5": total < 1.5,
    "goals:over_2.5": total > 2.5, "goals:under_2.5": total < 2.5,
    "goals:over_3.5": total > 3.5, "goals:under_3.5": total < 3.5,
  };
  if (!(key in won)) throw new Error(`marché inconnu au règlement : ${key}`);
  return won[key] ? "WIN" : "LOSS";
}

/** null = still open. LOSS is final immediately; VOID beats WIN. */
export function ticketResult(legs) {
  if (legs.includes("LOSS")) return "LOSS";
  if (legs.some((r) => r === null)) return null;
  return legs.includes("VOID") ? "VOID" : "WIN";
}

/** Exact canonical home/away in the same league, within tolerance.
 *  `leg`: {kickoff_ms, league, winala_home, winala_away}; first hit wins,
 *  so callers put ESPN (same evening) before the archive, as the Python. */
export function findScore(leg, results, nowMs = Date.now()) {
  for (const r of results) {
    // No write on a score no source reported as final while the match
    // could still be playing: ESPN rows carry `completed` (parseEspnEvents
    // drops everything else); an unmarked archive row waits for the 2 h
    // clock, judged on the match's own kickoff, not the row's.
    if (!r.completed && nowMs - leg.kickoff_ms < UNMARKED_AFTER_MS) continue;
    if (r.league === leg.league && r.home === leg.winala_home && r.away === leg.winala_away
        && Math.abs(r.kickoff_ms - leg.kickoff_ms) <= RESULT_TOLERANCE_DAYS * DAY)
      return [r.home_goals, r.away_goals];
  }
  return null;
}

/** Settlement payload if the ticket can close now, else null. An unknown
 *  leg market leaves the ticket open (the Python raises and the whole run
 *  dies; here one bad row must not freeze every other settlement). */
export function settleTicket(ticket, results, nowMs) {
  const legs = [];
  for (const leg of ticket.legs || []) {
    const kickoff = Date.parse(leg.kickoff_utc);
    const score = kickoff < nowMs
      ? findScore({ kickoff_ms: kickoff, league: leg.league,
                    winala_home: leg.winala_home, winala_away: leg.winala_away }, results, nowMs)
      : null;
    if (score) {
      let result;
      try { result = legResult(leg.key, score[0], score[1]); } catch { return null; }
      legs.push({ label: leg.label ?? null, key: leg.key,
                  score: `${score[0]}-${score[1]}`, result });
    } else if (nowMs - kickoff > VOID_AFTER_DAYS * DAY) {
      legs.push({ label: leg.label ?? null, key: leg.key, score: null, result: "VOID",
                  reason: `aucun résultat ${VOID_AFTER_DAYS} jours après le coup d'envoi` });
    } else {
      legs.push({ label: leg.label ?? null, key: leg.key, score: null, result: null });
    }
  }
  const result = legs.length ? ticketResult(legs.map((l) => l.result)) : null;
  if (result === null) return null;
  return { result, legs, source: "ESPN + football-data.co.uk (gratuit)",
           settled_by: "winala-betcode/api/settle" };
}

/** Pure plan, app_analyses.settlement_plan: finished (exact score),
 *  postponed (>7 days, no result), still waiting. Every SCHEDULED match,
 *  whatever its prefix. A name that does not resolve exactly gets no
 *  score, never a guess. A pick on an unknown market keeps its match
 *  waiting instead of orphaning the pick under a FINISHED match. */
export function settlementPlan(matches, tracker, results, known, nowMs) {
  const finished = [], postponed = [], waiting = [];
  const picks = new Map();
  for (const r of tracker)
    if (r.result == null && r.predicted_pick)
      picks.set(r.match_id, [...(picks.get(r.match_id) || []), r]);
  for (const m of matches) {
    if (m.status !== "SCHEDULED") continue;
    const kickoff = Date.parse(m.kickoff_time);
    if (!(kickoff <= nowMs - CANDIDATE_AFTER_MS)) continue;
    const lg = m.league_id;
    const teams = known[lg] || new Set();
    const [home] = resolveTeam(lg, m.home_team, teams);
    const [away] = resolveTeam(lg, m.away_team, teams);
    const score = home && away
      ? findScore({ kickoff_ms: kickoff, league: lg, winala_home: home, winala_away: away }, results, nowMs)
      : null;
    if (score) {
      let settled;
      try {
        settled = (picks.get(m.id) || []).map((r) => ({
          market: r.market,
          result: pickResult(r.market, r.predicted_pick, m.home_team, m.away_team, score[0], score[1]),
        }));
      } catch { waiting.push(m.id); continue; }
      finished.push({ match: m, score, picks: settled });
    } else if (nowMs - kickoff > VOID_AFTER_DAYS * DAY) {
      postponed.push(m); // DB trigger refunds unlocks and voids picks
    } else {
      waiting.push(m.id);
    }
  }
  return { finished, postponed, waiting };
}

// --- ESPN, completed only (espn_results.py) --------------------------------
export function parseEspnEvents(league, events, known) {
  const out = [];
  for (const e of events || []) {
    if (!e?.status?.type?.completed) continue; // live/scheduled: never
    const comps = e.competitions?.[0]?.competitors || [];
    const sides = Object.fromEntries(comps.map((c) => [c.homeAway, c]));
    if (!sides.home || !sides.away) continue;
    const names = {}, goals = {};
    let ok = true;
    for (const side of ["home", "away"]) {
      const raw = sides[side].team?.displayName || "";
      const target = ESPN_ALIASES[league]?.[raw];
      names[side] = target && known.has(target) ? target : resolveTeam(league, raw, known)[0];
      goals[side] = /^\d+$/.test(String(sides[side].score ?? "").trim())
        ? Number(sides[side].score) : NaN; // "" is not 0
      if (!names[side] || !Number.isInteger(goals[side]) || goals[side] < 0) ok = false;
    }
    const kickoff = Date.parse(e.date);
    if (!ok || names.home === names.away || !Number.isFinite(kickoff)) continue;
    out.push({ league, home: names.home, away: names.away, kickoff_ms: kickoff,
               home_goals: goals.home, away_goals: goals.away, completed: true });
  }
  return out;
}

/** UTC days (YYYYMMDD) to ask ESPN for: each pending kickoff day +/-1,
 *  last 10 days only -- older than that, the archive has it or nobody does. */
export function espnDays(kickoffMsList, nowMs) {
  const days = new Set();
  for (const ms of kickoffMsList) {
    if (!Number.isFinite(ms) || ms > nowMs || nowMs - ms > 10 * DAY) continue;
    for (const shift of [-DAY, 0, DAY])
      days.add(new Date(ms + shift).toISOString().slice(0, 10).replaceAll("-", ""));
  }
  return [...days].sort();
}

// --- football-data archive (data.py: UK local times) ------------------------
export const currentSeasonStart = (nowMs) => {
  const d = new Date(nowMs);
  return d.getUTCMonth() >= 6 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
};
const seasonCode = (y) => `${String(y % 100).padStart(2, "0")}${String((y + 1) % 100).padStart(2, "0")}`;

/** Europe/London wall time -> UTC ms, no dependency (Intl offset). */
export function londonToUtcMs(y, mo, d, h, mi) {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London", hourCycle: "h23", year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).formatToParts(guess).map((p) => [p.type, p.value]));
  const seen = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute);
  return guess - (seen - guess);
}

function splitCsvLine(line) {
  const cells = [];
  let cell = "", quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { cells.push(cell); cell = ""; }
    else cell += c;
  }
  cells.push(cell);
  return cells;
}

/** One football-data season CSV -> final-score rows (data.load_season). */
export function parseArchiveCsv(league, text) {
  const lines = String(text).replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const head = splitCsvLine(lines[0]);
  const col = Object.fromEntries(head.map((h, i) => [h.trim(), i]));
  const out = [];
  for (const line of lines.slice(1)) {
    const c = splitCsvLine(line);
    const home = c[col.HomeTeam]?.trim(), away = c[col.AwayTeam]?.trim();
    const goals = (v) => (/^\d+$/.test((v || "").trim()) ? Number(v.trim()) : NaN);
    const hg = goals(c[col.FTHG]), ag = goals(c[col.FTAG]); // "" is not 0
    const dm = /^(\d{2})\/(\d{2})\/(\d{2,4})$/.exec((c[col.Date] || "").trim());
    if (!home || !away || !dm || !Number.isInteger(hg) || !Number.isInteger(ag)) continue;
    const tm = /^(\d{1,2}):(\d{2})/.exec((c[col.Time] || "").trim());
    const year = dm[3].length === 2 ? 2000 + +dm[3] : +dm[3];
    out.push({ league, home, away, home_goals: hg, away_goals: ag,
               kickoff_ms: londonToUtcMs(year, +dm[2], +dm[1], tm ? +tm[1] : 15, tm ? +tm[2] : 0) });
  }
  return out;
}

// --- fetching, parallel and bounded -----------------------------------------
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

const getText = async (url, ms) => {
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
};

/** Archive rows + known teams for the pending leagues only. One league
 *  down (or a season file not published yet) never kills the rest: its
 *  verified alias targets still let ESPN resolve exactly. */
export async function archiveFor(leagues, nowMs) {
  const cur = currentSeasonStart(nowMs);
  const jobs = leagues.flatMap((lg) => [cur - 1, cur].map((y) => ({ lg, y })));
  const fetched = await mapLimit(jobs, 8, async ({ lg, y }) => {
    try {
      const text = await getText(
        `https://football-data.co.uk/mmz4281/${seasonCode(y)}/${DIVISIONS[lg]}.csv`, 10000);
      return parseArchiveCsv(lg, text);
    } catch { return []; }
  });
  const rows = fetched.flat();
  const known = {};
  for (const lg of leagues) known[lg] = aliasTargets(lg);
  for (const r of rows) { known[r.league].add(r.home); known[r.league].add(r.away); }
  return { rows, known };
}

/** ESPN completed scores for the pending leagues/days. Any failure is a
 *  missing source, not a failed settlement: the archive still settles. */
export async function espnFor(pendingByLeague, known, nowMs) {
  const jobs = [];
  for (const [lg, kickoffs] of Object.entries(pendingByLeague))
    if (ESPN_LEAGUES[lg])
      for (const day of espnDays(kickoffs, nowMs)) jobs.push({ lg, day });
  const fetched = await mapLimit(jobs, 8, async ({ lg, day }) => {
    try {
      const text = await getText(
        `https://site.api.espn.com/apis/site/v2/sports/soccer/${ESPN_LEAGUES[lg]}/scoreboard?dates=${day}`,
        8000);
      return parseEspnEvents(lg, JSON.parse(text).events || [], known[lg] || new Set());
    } catch { return []; }
  });
  return fetched.flat();
}

// --- the run itself ----------------------------------------------------------
const serviceHeaders = () => ({
  apikey: env().serviceRole,
  Authorization: `Bearer ${env().serviceRole}`,
  "Content-Type": "application/json",
});

async function db(method, path, body) {
  const r = await fetch(`${SUPABASE_URL}${path}`, {
    method, headers: serviceHeaders(), signal: AbortSignal.timeout(15000),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!r.ok) throw new Error(`Supabase ${method} ${path.split("?")[0]} HTTP ${r.status}`);
  const text = await r.text();
  return text ? JSON.parse(text) : null;
}
const q = (params) => new URLSearchParams(params).toString();

/** Pending work, cheap: past SCHEDULED matches + open paryaj tickets with
 *  a leg already kicked off. Nothing here = the endpoint exits at once. */
export async function readPending(nowMs) {
  const matches = [];
  for (let offset = 0; ; offset += 1000) {
    const page = await db("GET", `/rest/v1/matches?${q({
      select: "id,league_id,home_team,away_team,kickoff_time,status",
      status: "eq.SCHEDULED",
      kickoff_time: `lte.${new Date(nowMs - CANDIDATE_AFTER_MS).toISOString()}`,
      order: "kickoff_time.asc", limit: 1000, offset })}`) || [];
    matches.push(...page);
    if (page.length < 1000) break;
  }
  const tickets = (await db("GET", `/rest/v1/public_paryaj_tickets?${q({
    select: "*", order: "ticket_day.desc", limit: 200 })}`) || [])
    .filter((t) => !t.result && (t.legs || []).some((l) => Date.parse(l.kickoff_utc) < nowMs));
  return { matches, tickets };
}

/** All still-open tracker picks for these matches, service_role, chunked
 *  (the public RPC is capped and would orphan old picks -- Python note). */
async function openPicks(matchIds) {
  const rows = [];
  for (let i = 0; i < matchIds.length; i += 100) {
    const ids = matchIds.slice(i, i + 100).map((id) => `"${id}"`).join(",");
    rows.push(...(await db("GET", `/rest/v1/predictions_results?${q({
      select: "match_id,market,predicted_pick,result", result: "is.null",
      match_id: `in.(${ids})`, limit: 1000 })}`) || []));
  }
  return rows;
}

/**
 * One settlement pass. `write: false` is the dry plan (tests, audits):
 * same reads, same sources, no database write at all.
 * Returns counts only -- never a pick, never a sealed anything.
 */
export async function runSettlement({ nowMs = Date.now(), write = true, pending = null } = {}) {
  const { matches, tickets } = pending || (await readPending(nowMs));
  const summary = { pending_matches: matches.length, open_tickets: tickets.length,
    settled: 0, picks_settled: 0, postponed: 0, waiting: 0, tickets_settled: 0,
    espn_scores: 0, archive_scores: 0, errors: 0 };
  if (!matches.length && !tickets.length) return summary;

  const pendingByLeague = {};
  const note = (lg, ms) => { if (DIVISIONS[lg]) (pendingByLeague[lg] ||= []).push(ms); };
  for (const m of matches) note(m.league_id, Date.parse(m.kickoff_time));
  for (const t of tickets) for (const l of t.legs || []) note(l.league, Date.parse(l.kickoff_utc));
  const leagues = Object.keys(pendingByLeague).sort();

  const { rows: archive, known } = leagues.length
    ? await archiveFor(leagues, nowMs) : { rows: [], known: {} };
  const espn = await espnFor(pendingByLeague, known, nowMs);
  summary.espn_scores = espn.length;
  summary.archive_scores = archive.length;
  const results = [...espn, ...archive]; // fast source first, as the Python

  // Tickets first, then the app history -- the Python order.
  for (const t of tickets) {
    const s = settleTicket(t, results, nowMs);
    if (!s) continue;
    if (!write) { summary.tickets_settled++; continue; }
    try {
      await db("POST", "/rest/v1/rpc/settle_paryaj_ticket",
               { p_id: t.id, p_result: s.result, p_settlement: s });
      summary.tickets_settled++;
    } catch { summary.errors++; }
  }

  const tracker = matches.length && write ? await openPicks(matches.map((m) => m.id)) : [];
  const plan = settlementPlan(matches, tracker, results, known, nowMs);
  summary.waiting = plan.waiting.length;
  if (!write) {
    summary.settled = plan.finished.length;
    summary.postponed = plan.postponed.length;
    return { ...summary, plan };
  }
  await mapLimit(plan.finished, 4, async (f) => {
    try {
      for (const pk of f.picks)
        await db("POST", "/rest/v1/rpc/settle_prediction",
                 { p_match_id: f.match.id, p_market: pk.market, p_result: pk.result });
      await db("PATCH", `/rest/v1/matches?${q({ id: `eq.${f.match.id}`, status: "eq.SCHEDULED" })}`,
               { status: "FINISHED" });
      summary.settled++;
      summary.picks_settled += f.picks.length;
    } catch { summary.errors++; } // stays SCHEDULED: next pass retries, idempotent
  });
  for (const m of plan.postponed) {
    try {
      await db("PATCH", `/rest/v1/matches?${q({ id: `eq.${m.id}`, status: "eq.SCHEDULED" })}`,
               { status: "POSTPONED" }); // refund trigger
      summary.postponed++;
    } catch { summary.errors++; }
  }
  return summary;
}
