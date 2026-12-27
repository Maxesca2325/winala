// No front framework in this repo: plain node (type stripping reads the .ts).
// Run: node --test src/lib/combo-core.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_TEAMS,
  TEAM_SIZES,
  clampTeams,
  comboErrorText,
  comboPrice,
  countOwned,
  dayName,
  findOwned,
  firstAvailable,
  isMissingRpc,
  parseAvailability,
  parseCombo,
  parseCombos,
} from "./combo-core.ts";

const leg = (n, extra = {}) => ({
  match_id: `paryaj-${n}`,
  event_id: 97371727 + n,
  selection_id: 13109048116 + n,
  key: "dc:1x",
  label: "Équipe ou nul",
  match_label: `Équipe ${n} – Adversaire ${n}`,
  kickoff_utc: "2026-12-18T20:00:00Z",
  odds: 1.35,
  probability: 0.72,
  edge: -0.028,
  odds_read_at: "2026-12-17T23:00:00Z",
  ...extra,
});

const combo = (extra = {}) => ({
  id: "c1",
  combo_day: "2026-12-18",
  day_offset: 1,
  teams: 2,
  legs: [leg(1), leg(2)],
  total_odds: 1.823,
  combined_probability: 0.5184,
  expected_edge: -0.0548,
  credits_spent: 3,
  charged: 3,
  balance: 7,
  already_owned: false,
  first_kickoff: "2026-12-18T20:00:00Z",
  last_kickoff: "2026-12-18T22:00:00Z",
  started: false,
  created_at: "2026-12-17T23:30:00Z",
  ...extra,
});

test("combo acheté : limite 10 conservée (Maxime, 2026-12-27), prix = équipes + 1", () => {
  assert.equal(MAX_TEAMS, 10);
  assert.equal(Math.max(...TEAM_SIZES), 10);
  assert.deepEqual(TEAM_SIZES.map(comboPrice), [3, 4, 5, 6, 7, 8, 9, 10, 11]);
});

test("availability : triée, débris jetés, jour invendable forcé à 0", () => {
  const days = parseAvailability({
    days: [
      { day_offset: 2, day: "2026-12-19", eligible_matches: 1, max_teams: 0 },
      { day_offset: 0, day: "2026-12-17", eligible_matches: 14, max_teams: 10 },
      { day_offset: 1, day: "2026-12-18", eligible_matches: 4, max_teams: 1 },
      { day_offset: 99, day: "2026-12-20", eligible_matches: 9, max_teams: 9 },
      { day_offset: 3, day: "pas-une-date", eligible_matches: 9, max_teams: 9 },
      null,
    ],
  });
  assert.deepEqual(days.map((d) => [d.day_offset, d.max_teams]), [[0, 10], [1, 0], [2, 0]]);
  assert.equal(parseAvailability(null), null);
  assert.equal(parseAvailability({}), null);
  assert.equal(firstAvailable(days).day_offset, 0);
  assert.equal(firstAvailable(days.slice(1)), null);
});

test("taille bornée par le jour choisi", () => {
  assert.equal(clampTeams(10, 4), 4);
  assert.equal(clampTeams(2, 10), 2);
  assert.equal(clampTeams(1, 10), 2);
  assert.equal(clampTeams(8, 0), 2);
});

test("combo valide, forme my_combos sans charged/balance acceptée", () => {
  const bought = parseCombo(combo());
  assert.deepEqual([bought.charged, bought.balance, bought.already_owned, bought.legs[0].key], [3, 7, false, "dc:1x"]);
  const row = combo();
  for (const k of ["charged", "balance", "already_owned", "day_offset"]) delete row[k];
  const mine = parseCombo(row);
  assert.deepEqual([mine.charged, mine.balance, mine.day_offset, mine.already_owned], [null, null, null, false]);
  assert.equal(parseCombo(combo({ already_owned: true, charged: 0 })).already_owned, true);
});

test("combo mal formé : jamais affiché à moitié", () => {
  assert.equal(parseCombo(combo({ teams: 3 })), null); // 2 legs pour 3 équipes
  assert.equal(parseCombo(combo({ legs: [leg(1), leg(2, { odds: 1 })] })), null);
  assert.equal(parseCombo(combo({ legs: [leg(1), leg(2, { selection_id: "42x" })] })), null);
  assert.equal(parseCombo(combo({ legs: [leg(1), leg(2, { selection_id: 2 ** 60 })] })), null); // jamais arrondi en silence
  assert.equal(parseCombo(combo({ combined_probability: 0 })), null);
  assert.equal(parseCombo(combo({ teams: 11 })), null);
  assert.equal(parseCombo("x"), null);
  assert.deepEqual(parseCombos([combo(), null, combo({ id: "c2" })]).map((c) => c.id), ["c1", "c2"]);
  assert.deepEqual(parseCombos(null), []);
});

test("déjà débloqué : même jour, même taille seulement", () => {
  const mine = parseCombos([combo()]);
  assert.equal(findOwned(mine, "2026-12-18", 2).id, "c1");
  assert.equal(findOwned(mine, "2026-12-18", 3), null);
  assert.equal(findOwned(mine, "2026-12-19", 2), null);
});

test("migration pas encore appliquée : reconnue, pas un crash", () => {
  assert.equal(isMissingRpc({ code: "PGRST202", message: "Could not find the function public.combo_availability(p_days) in the schema cache" }), true);
  assert.equal(isMissingRpc({ code: "42883", message: "function public.buy_combo(integer, integer) does not exist" }), true);
  assert.equal(isMissingRpc({ code: "P0001", message: "COMBO_NOT_ENOUGH" }), false);
  assert.equal(isMissingRpc(null), false);
  assert.match(comboErrorText({ code: "PGRST202" }), /pas encore activés.*Aucun crédit/);
});

test("refus en français clair, chiffres du serveur, aucun débit dit", () => {
  assert.match(
    comboErrorText({ message: "COMBO_NOT_ENOUGH", details: "eligible=3 requested=5 day=2026-12-18" }),
    /que 3 matchs éligibles.*Aucun crédit n'a été débité/,
  );
  assert.match(
    comboErrorText({ message: "INSUFFICIENT_CREDITS", details: "balance=2 cost=6" }),
    /coûte 6 crédits et il t'en reste 2/,
  );
  assert.match(comboErrorText({ message: "NOT_AUTHENTICATED" }), /Connecte-toi/);
  assert.match(comboErrorText({ message: "COMBO_INVALID_TEAMS" }), /2 et 10/);
  assert.match(comboErrorText({ message: "COMBO_INVALID_DAY" }), /plus proposé/);
  assert.match(comboErrorText({ message: "fetch failed" }), /Mes combos.*pas débité deux fois/);
});

test("libellés de jour sans décalage de fuseau", () => {
  assert.equal(dayName(0, "2026-12-17"), "Aujourd'hui");
  assert.equal(dayName(1, "2026-12-18"), "Demain");
  assert.match(dayName(2, "2026-12-19"), /19 décembre/);
  assert.match(dayName(null, "2026-12-18"), /18 décembre/);
});

// ── Production, 2026-12-17 : combo de 5 débité (6 crédits), invisible ──
// La vraie forme du fil, lue dans supabase/migrations/20261218000000_combos.sql :
// buy_combo / my_combos renvoient du JSONB construit en SQL, donc id bigint,
// event_id / selection_id bigint et tous les numeric (total_odds, odds,
// probability, edge…) voyagent en NOMBRES JSON, date et timestamptz en chaînes.
// Le premier parseur exigeait un id chaîne : achat null, Mes combos vide,
// alors que la base avait débité et créé la ligne dans la même transaction.
const realLeg = (n) => ({
  match_id: `paryaj-${n}`, event_id: 97371727 + n, selection_id: 13109048116 + n,
  key: "dc:1x", label: "Équipe ou nul", match_label: `Équipe ${n} – Adversaire ${n}`,
  kickoff_utc: "2026-12-18T20:00:00Z", odds: 1.35, probability: 0.72, edge: -0.028,
  odds_read_at: "2026-12-17T23:00:00Z",
});
const realBuy = {
  id: 1, combo_day: "2026-12-18", day_offset: 1, teams: 5,
  legs: [1, 2, 3, 4, 5].map(realLeg), total_odds: 4.484, combined_probability: 0.1935,
  expected_edge: -0.1323, credits_spent: 6, charged: 6, balance: 93, already_owned: false,
  first_kickoff: "2026-12-18T20:00:00Z", last_kickoff: "2026-12-18T22:00:00Z",
  started: false, created_at: "2026-12-18T00:40:12.123456+00:00",
};

test("réponse réelle buy_combo : le combo payé se lit, solde compris", () => {
  const c = parseCombo(realBuy);
  assert.deepEqual([c.id, c.teams, c.legs.length, c.charged, c.balance, c.total_odds], ["1", 5, 5, 6, 93, 4.484]);
  assert.equal(c.legs[0].selection_id, 13109048117);
});

test("réponse réelle my_combos : le combo déjà acheté réapparaît, sans rachat", () => {
  const row = { ...realBuy };
  for (const k of ["day_offset", "charged", "balance", "already_owned"]) delete row[k];
  const mine = parseCombos([row]);
  assert.equal(mine.length, 1);
  // Même jour, même taille : l'écran le reconnaît comme déjà à lui (unique en
  // base + already_owned), donc aucun second débit n'est même proposé.
  assert.equal(findOwned(mine, "2026-12-18", 5).id, "1");
  assert.equal(parseCombo({ ...realBuy, charged: 0, already_owned: true }).charged, 0);
});

test("variante chaînes (bigint/numeric en texte) : lue aussi, bornes gardées", () => {
  const asStrings = JSON.parse(JSON.stringify(realBuy, (_, v) => (typeof v === "number" ? String(v) : v)));
  const c = parseCombo(asStrings);
  assert.deepEqual([c.id, c.teams, c.balance, c.legs[0].odds, c.legs[0].selection_id], ["1", 5, 93, 1.35, 13109048117]);
  assert.equal(parseCombo({ ...realBuy, total_odds: "0.5" }), null);
  assert.equal(parseCombo({ ...realBuy, id: null }), null);
  assert.equal(parseCombo({ ...realBuy, id: -3 }), null);
});

test("plusieurs combos même jour/taille : comptés, refus différent sans débit", () => {
  const cs = parseCombos([realBuy, { ...realBuy, id: 2 }, { ...realBuy, id: 3, teams: 5, combo_day: "2026-12-19" }]);
  assert.equal(countOwned(cs, "2026-12-18", 5), 2);
  const t = comboErrorText({ message: "COMBO_NO_DIFFERENT", details: "remaining=3 requested=10" });
  assert.match(t, /ne reste que 3 matchs/);
  assert.match(t, /Aucun crédit n'a été débité/);
});
