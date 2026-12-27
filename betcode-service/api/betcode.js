// Winala 7B: the user's own Paryaj Lakay betcode, generated at click time.
//
// Why a tiny server function at all? Proven 2026-12-17: the Paryaj Lakay
// APIs send CORS "*" but identify the operator from the Origin header and
// answer 403 to https://maxesca2325.github.io. A browser cannot set Origin,
// a server can. No geoblock workaround: if Paryaj refuses this host's IP,
// we return a clean error and say so.
//
// What it does, and only this: require a signed-in Winala user (Supabase
// JWT checked with the publishable key), re-read every match live, refuse
// cleanly (409, exact reasons) if a match started, a selection disappeared
// or odds moved > 3%, then call the site's own SHARE endpoint
// (betting/get-my-code). NO BET IS PLACED, the placement endpoint is never
// called, no Paryaj account. The code is read back and must match exactly.
// A single selection works (proven: Multiple with one leg). Ten legs
// proven 2026-12-17 (step 8): share code 815814, 10 future matches, one
// selection each (1X2/double chance, total odds 30.243), read back with
// exactly the 10 selection ids sent. That proves the SHARE endpoint only:
// placement rules (payout cap, combinability) stay Paryaj Lakay's, untested
// here because no bet is ever placed. Maxime, 2026-12-27: no Winala cap on
// the person's own manual betcode (the 10 limit is the paid combo's only);
// beyond 10, Paryaj Lakay decides and the exact readback below protects.
const EVENTS = "https://hg-event-api-prod.sporty-tech.net/api/";
const BETTING = "https://hg-betting-api-prod.sporty-tech.net/api/";
const SUPABASE_URL = "https://mbufjulnnzggxosvhtvf.supabase.co";
const SUPABASE_PUBLISHABLE = "sb_publishable_NDKEQPiuAw4FgNgbNrvLEQ_PGwRVdom"; // public, browser-safe
const ALLOWED_ORIGINS = ["https://maxesca2325.github.io"];
const MAX_DRIFT = 0.03;

const H = {
  Origin: "https://paryajlakay.com",
  Referer: "https://paryajlakay.com/sports/101",
  Accept: "application/json",
  "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36",
};

async function paryaj(url, options = {}) {
  const r = await fetch(url, { ...options, headers: { ...H, ...(options.headers || {}) } });
  if (!r.ok) {
    const e = new Error(r.status === 403 ? "Paryaj Lakay refuse ce serveur (403)" : `Paryaj Lakay HTTP ${r.status}`);
    e.status = r.status;
    throw e;
  }
  return r.json();
}

function checkLeg(leg, event, now) {
  const label = leg.label || `match ${leg.event_id}`;
  const kickoff = event.expectedStart ? new Date(event.expectedStart) : null;
  if (event.stateDetails !== "NotStarted" || (kickoff && kickoff <= now))
    return { reason: `${label} : le match a déjà commencé ou est fermé.` };
  let item = null;
  for (const market of event.eventBetTypes || []) {
    if (!market.active || !market.bettingAllowed) continue;
    for (const it of market.eventBetTypeItems || [])
      if (it.id === leg.selection_id && it.active && it.bettingAllowed) item = it;
  }
  if (!item) return { reason: `${label} : cette sélection n'est plus proposée par Paryaj Lakay.` };
  const drift = Math.abs(item.odds - leg.odds) / leg.odds;
  if (drift > MAX_DRIFT)
    return { reason: `${label} : la cote a bougé (${String(leg.odds).replace(".", ",")} → ${String(item.odds).replace(".", ",")}). Retire-la et ré-ajoute-la si elle te convient encore.` };
  return { leg: { ...leg, odds: item.odds } };
}

export { checkLeg, MAX_DRIFT };

export default async function handler(req, res) {
  const origin = req.headers.origin || "";
  if (ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method === "GET") {
    // Health probe: one public read, proves Paryaj Lakay accepts this host.
    try {
      await paryaj(`${EVENTS}events/sports?offset=0&length=1&entryPointId=101`);
      return res.status(200).json({ service: "winala-betcode", paryaj_reachable: true, bet_placed: false });
    } catch (e) {
      return res.status(502).json({ service: "winala-betcode", paryaj_reachable: false, error: e.message });
    }
  }
  if (req.method !== "POST") return res.status(405).json({ error: "POST seulement" });

  const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!token) return res.status(401).json({ error: "Connecte-toi pour générer ton betcode." });
  const me = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: SUPABASE_PUBLISHABLE, Authorization: `Bearer ${token}` },
  });
  if (!me.ok) return res.status(401).json({ error: "Session expirée : reconnecte-toi." });

  const legs = Array.isArray(req.body?.legs) ? req.body.legs : [];
  if (legs.length < 1)
    return res.status(400).json({ error: "Ton ticket doit avoir au moins 1 sélection." });
  if (new Set(legs.map((l) => l.event_id)).size !== legs.length)
    return res.status(400).json({ error: "Une seule sélection par match." });
  for (const l of legs)
    if (!Number.isInteger(l.event_id) || !Number.isInteger(l.selection_id) || !(l.odds > 1))
      return res.status(400).json({ error: "Sélection invalide." });

  try {
    const now = new Date();
    const fresh = [], reasons = [];
    for (const leg of legs) {
      const event = await paryaj(`${EVENTS}events/${leg.event_id}?l=fr`);
      const out = checkLeg(leg, event, now);
      if (out.reason) reasons.push(out.reason); else fresh.push(out.leg);
    }
    if (reasons.length) return res.status(409).json({ error: "Ticket refusé, rien n'a été généré.", reasons });

    const total = fresh.reduce((a, l) => a * l.odds, 1);
    const answer = await paryaj(`${BETTING}betting/get-my-code`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        betSystemId: null, totalOdds: Math.round(total * 100) / 100,
        eventBetTypeItemIds: fresh.map((l) => l.selection_id),
        hasBetBuilderBetLines: false, totalStake: 10,
        maxPayout: Math.round(1000 * total) / 100,
        betSystemType: "Multiple", betCategory: "SportsFixedOdds",
        oddsBoostIds: [], manualOddsBoostIds: [], drawGameSelections: [],
        horseRacingSelections: [], stakePerLine: [],
      }),
    });
    const code = String(answer.code || "");
    if (!/^\d+$/.test(code)) return res.status(502).json({ error: "Paryaj Lakay n'a pas renvoyé de code." });
    const back = await paryaj(`${BETTING}betting/${code}`);
    const got = (back.betLines || []).map((l) => l.eventBetTypeItem.id).sort();
    const want = fresh.map((l) => l.selection_id).sort();
    if (JSON.stringify(got) !== JSON.stringify(want))
      return res.status(502).json({ error: "Le code relu ne correspond pas à ton ticket : rien n'est partagé." });

    return res.status(200).json({
      code, link: `https://paryajlakay.com/sports?betcode=${code}`,
      total_odds: Math.round(total * 1000) / 1000,
      legs: fresh.map((l) => ({ selection_id: l.selection_id, odds: l.odds })),
      bet_placed: false,
    });
  } catch (e) {
    return res.status(502).json({ error: `Paryaj Lakay injoignable pour le moment (${e.message}). Ton ticket est conservé, réessaie.` });
  }
}
