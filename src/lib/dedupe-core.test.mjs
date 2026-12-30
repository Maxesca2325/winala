// Run: node --test src/lib/dedupe-core.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { dedupeLegacy } from "./dedupe-core.ts";

const row = (id, home, away, extra = {}) => ({
  id, league: "liga-pt", home_team: home, away_team: away,
  kickoff_time: "2026-12-29T20:45:00+00:00", ...extra,
});

test("Benfica duplicate: ss twin hidden, Paryaj name kept", () => {
  const out = dedupeLegacy([
    row("paryaj-98120945", "Benfica Lisbonne", "Sporting CP"),
    row("ss-4316019", "Benfica", "Sporting"),
  ]);
  assert.deepEqual(out.map((r) => r.id), ["paryaj-98120945"]);
});

test("different matches same hour never merge", () => {
  const out = dedupeLegacy([
    row("paryaj-1", "Malaga CF", "CF Elche", { league: "liga" }),
    row("ss-2", "Racing de Santander", "Athletic Club", { league: "liga" }),
  ]);
  assert.equal(out.length, 2);
});

test("unique legacy row without Paryaj twin stays", () => {
  const out = dedupeLegacy([row("ss-3", "Annecy FC", "Saint-Étienne", { league: "l2" })]);
  assert.equal(out.length, 1);
});

test("exhaustive audit 2026-12-29: the 8 translated-name pairs dedupe", () => {
  const pairs = [
    ["Modena FC", "Palerme FC", "Modena", "Palermo", "serie-b"],
    ["Mantova 1911", "Calcio Padoue", "Mantova", "Padova", "serie-b"],
    ["FC Sud Tyrol", "Carrarese Calcio", "Südtirol", "Carrarese", "serie-b"],
    ["Casa Pia AC", "FC Famalicao", "Casa Pia", "Famalicão", "liga-pt"],
    ["Levante UD", "Valence CF", "Levante UD", "Valencia", "liga"],
    ["Espanyol Barcelone", "FC Barcelone", "Espanyol", "Barcelona", "liga"],
    ["Villarreal CF", "FC Séville", "Villarreal", "Sevilla", "liga"],
    ["Celta Vigo", "La Corogne", "Celta Vigo", "Deportivo La Coruña", "liga"],
  ];
  for (const [ph, pa, sh, sa, league] of pairs) {
    const out = dedupeLegacy([
      row("paryaj-x", ph, pa, { league }),
      row("ss-x", sh, sa, { league }),
    ]);
    assert.deepEqual(out.map((r) => r.id), ["paryaj-x"], `${ph} / ${pa}`);
  }
});

test("generic words alone never merge different matches", () => {
  const out = dedupeLegacy([
    row("paryaj-6", "Clermont Foot", "Pau FC", { league: "l2" }),
    row("ss-7", "Grenoble Foot", "Sochaux", { league: "l2" }),
  ]);
  assert.equal(out.length, 2);
});

test("tracker: market must match too", () => {
  const out = dedupeLegacy([
    row("paryaj-4", "Everton FC", "Manchester City FC", { league: "pl", market: "1X2" }),
    row("ss-5", "Everton", "Manchester City", { league: "pl", market: "BTTS" }),
  ]);
  assert.equal(out.length, 2);
});
