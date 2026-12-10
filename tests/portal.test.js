// Ausfuehren: node --test tests/portal.test.js
// Zeilen wie aus der View mis_v_open_assignment; Werte synthetisch.
const test = require("node:test");
const assert = require("node:assert/strict");
const D = require("../js/domain.js");
const A = require("../js/aufgebot.js");
const P = require("../js/portal.js");

const settings = D.defaultSettings();
const row = (o) => ({
  job_date: "2030-11-05", auftrag: "Test-Event", funktion: "ServX; Steward | Aufsicht", ort: "Teststrasse 1, 8000 Zürich",
  staffel: "16", portal_status: "O", is_reserve: false, start_hhmm: "18:00", end_hhmm: "23:30",
  portal_seen_at: "2030-11-01T10:00:00+00:00", ...o,
});

test("split: offene/stornierte Zeilen, juengster Portalstand", () => {
  const r = P.split([
    row({}),
    row({ job_date: "2030-11-06", portal_status: "S", portal_seen_at: "2030-11-01T11:00:00+00:00" }),
  ]);
  assert.equal(r.active.length, 1);
  assert.equal(r.cancelled.length, 1);
  assert.equal(r.seenAt, "2030-11-01T11:00:00+00:00");
  assert.deepEqual(r.active[0], {
    date: "2030-11-05", order: "Test-Event", roleLine: "ServX; Steward | Aufsicht", place: "Teststrasse 1, 8000 Zürich",
    reserve: false, start: "18:00", end: "23:30", staffel: "16", arrival: null,
  });
});

test("Uebernahme nutzt dieselben Regeln wie der Text-Import", () => {
  const { active } = P.split([
    row({}),
    row({ job_date: "2030-11-07", is_reserve: true, start_hhmm: null, end_hhmm: null }),
    row({ job_date: "2030-11-08", funktion: "Unbekannt; X" }),
    row({ job_date: "2030-11-09", funktion: "BASIC", start_hhmm: "22:00", end_hhmm: "06:00" }),
  ]);
  const plan = A.plan(active, [], settings, D.overlaps);
  assert.deepEqual(plan.map((p) => p.status), ["new", "reserve", "notype", "new"]);
  assert.match(plan[0].shift.note, /Test-Event/);
  assert.match(plan[0].shift.note, /16\. Staffelung/);
});

test("Idempotent: bereits erfasste Einsaetze gelten als vorhanden", () => {
  const { active } = P.split([row({})]);
  const first = A.plan(active, [], settings, D.overlaps);
  const second = A.plan(active, [first[0].shift], settings, D.overlaps);
  assert.equal(second[0].status, "existing");
});

test("planCancelled: nur stornierte Aufgebote mit erfasster Schicht", () => {
  const { cancelled } = P.split([
    row({ portal_status: "S" }),
    row({ job_date: "2030-11-06", portal_status: "S" }),
  ]);
  const existing = [{ date: "2030-11-05", start: "18:00", end: "23:30", breakMinutes: 0, note: "Test-Event | Steward | Teststrasse 1" }];
  const res = P.planCancelled(cancelled, existing, D.overlaps);
  assert.equal(res.length, 1);
  assert.equal(res[0].status, "cancelled");
  assert.equal(res[0].match, existing[0]);
});

test("planCancelled: storniertes Parallel-Aufgebot markiert fremde Schicht nicht", () => {
  const { cancelled } = P.split([row({ auftrag: "LN - Anderes Event", portal_status: "S" })]);
  const existing = [{ date: "2030-11-05", start: "18:00", end: "23:30", breakMinutes: 0, note: "Test-Event | Steward" }];
  assert.deepEqual(P.planCancelled(cancelled, existing, D.overlaps), []);
});

test("sameOrder: Notiz aus Aufgebot.noteOf", () => {
  const note = A.noteOf({ order: "AGH Muse", roleLine: "ServX; Steward | Aufsicht AGH", place: "Wallisellenstrasse 45", staffel: "17", arrival: null });
  assert.equal(P.sameOrder(note, "AGH Muse"), true);
  assert.equal(P.sameOrder(note, "LN - MUSE Konzert-Event Hasta ZH"), false);
});

test("split: leere oder fehlende Daten", () => {
  assert.deepEqual(P.split(null), { active: [], cancelled: [], seenAt: null });
});

test("planRequests: Loeschanfrage mit passender Schicht (Zeit + Auftrag), sortiert", () => {
  const existing = [
    { id: "s1", date: "2030-11-19", start: "15:45", end: "20:30", breakMinutes: 0, note: "GC - FC Luzern - Letzigrund | BASIC" },
    { id: "s2", date: "2030-11-19", start: "15:45", end: "20:30", breakMinutes: 0, note: "Anderer Auftrag" },
  ];
  const res = P.planRequests([
    { id: 2, reason: "nicht_mehr_gelistet", job_date: "2030-11-20", auftrag: "X", ort: "", start_hhmm: "10:00", end_hhmm: "12:00" },
    { id: 1, reason: "storniert", job_date: "2030-11-19", auftrag: "GC - FC Luzern - Letzigrund", ort: "Badenerstrasse 500", start_hhmm: "15:45", end_hhmm: "20:30" },
    { id: 3, reason: "storniert", job_date: "2030-11-21", auftrag: "Y", start_hhmm: null, end_hhmm: "12:00" },
  ], existing, D.overlaps);
  assert.deepEqual(res.map((r) => [r.id, r.match && r.match.id]), [[1, "s1"], [2, null]]);
  assert.equal(res[0].entry.place, "Badenerstrasse 500");
});

test("planRequests: leere Daten", () => {
  assert.deepEqual(P.planRequests(null, [], D.overlaps), []);
});
