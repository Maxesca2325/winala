// Settlement that does not depend on GitHub Actions crons (hours late or
// absent on 2026-12-19, finished matches left SCHEDULED all evening).
// Called every ~30 minutes by a Muse cron, and by the app history page
// itself when it sees past matches still unsettled -- so a visitor never
// stares at a frozen record even if every cron on earth is asleep.
//
// No shared secret, on purpose, and none needed: this handler reads NO
// caller parameter (query, body and headers are ignored), only a real
// final score from ESPN (completed only) or football-data can write, and
// the database settles each pick/ticket exactly once. The worst a caller
// can do is trigger the honest settlement a few minutes early. Abuse is
// bounded by a ~5 min per-instance throttle, an in-flight dedupe, and an
// immediate exit when nothing is pending. The answer is counts only:
// no pick, no team, nothing sealed.
import { cors, env } from "../lib/tranzak.js";
import { readPending, runSettlement } from "../lib/settle.js";

export const config = { maxDuration: 60 };

const THROTTLE_MS = 5 * 60 * 1000;
let lastRunAt = 0;
let lastSummary = null;
let inFlight = null;

export default async function handler(req, res) {
  cors(req, res, "GET, POST, OPTIONS");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (!["GET", "POST"].includes(req.method))
    return res.status(405).json({ error: "GET ou POST seulement" });
  if (!env().serviceRole)
    return res.status(503).json({ code: "SETTLE_NOT_ENABLED", error: "Règlement en cours d'activation." });

  const now = Date.now();
  if (lastSummary && now - lastRunAt < THROTTLE_MS)
    return res.status(200).json({ ...lastSummary, throttled: true });
  try {
    inFlight ||= (async () => {
      const pending = await readPending(now);
      if (!pending.matches.length && !pending.tickets.length)
        return { pending_matches: 0, open_tickets: 0, settled: 0, picks_settled: 0,
                 postponed: 0, waiting: 0, tickets_settled: 0, errors: 0, idle: true };
      const summary = await runSettlement({ nowMs: now, pending });
      // Throttle only a pass that had work: an idle check stays cheap and
      // the first real backlog after it is never delayed by it.
      lastRunAt = now;
      lastSummary = summary;
      return summary;
    })();
    const summary = await inFlight;
    return res.status(200).json(summary);
  } catch (e) {
    return res.status(502).json({ error: "Règlement impossible pour le moment.",
                                  detail: String(e?.message || e).slice(0, 200) });
  } finally {
    inFlight = null;
  }
}
