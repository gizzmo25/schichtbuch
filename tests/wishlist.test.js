// Ausfuehren: node --test tests/wishlist.test.js
// Zeilen wie aus der View mis_v_wish_yes; Werte synthetisch.
const test = require("node:test");
const assert = require("node:assert/strict");
const D = require("../js/domain.js");
const W = require("../js/wishlist.js");

const TODAY = "2030-11-01";
const row = (o) => ({
  offer_id: "57156976", job_date: "2030-11-05", auftrag: "AGH Test-Show", ort: "Wallisellenstrasse 45, 8050 Zürich",
  staffel: "04", funktion: "BASIC", start_hhmm: "17:30", end_hhmm: "23:30", answer_due: "2030-11-03",
  answered_at: "2030-10-20T08:00:00+00:00", assignment_status: null, is_reserve: null, portal_seen_at: "2030-11-01T10:00:00+00:00", ...o,
});

test("normAddress: Strasse + PLZ, robust gegen Leerzeichen und Gross/Klein", () => {
  assert.equal(W.normAddress("Wallisellenstrasse 45, 8050 Zürich"), "wallisellenstrasse45|8050");
  assert.equal(W.normAddress("  wallisellenstrasse  45 ,8050  ZÜRICH "), "wallisellenstrasse45|8050");
  assert.equal(W.normAddress("Badenerstrasse 500, \n8048 Zürich"), "badenerstrasse500|8048");
});

test("groupJobs: zwei Ja-Staffeln am selben Ort und Tag = ein Job mit vereinigtem Zeitfenster", () => {
  const { jobs, invalid } = W.groupJobs([
    row({}),
    row({ offer_id: "57157746", staffel: "18", funktion: "Steward Eventservice", start_hhmm: "17:00", end_hhmm: "23:00" }),
  ], TODAY, [], D.overlaps);
  assert.equal(invalid, 0);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].start, "17:00");
  assert.equal(jobs[0].end, "23:30");
  assert.deepEqual(jobs[0].staffeln.map((x) => x.staffel), ["18", "04"]);
  assert.equal(jobs[0].status, "offen");
});

test("groupJobs: Auftragsname wechselt, Adresse gleich -> trotzdem ein Job", () => {
  const { jobs } = W.groupJobs([
    row({ auftrag: "SLA - Games SWE - SUI", ort: "Vulkanstrasse 130, 8048 Zürich" }),
    row({ auftrag: "SLA - Games FIN - SWE - SUI - CZE", ort: "Vulkanstrasse 130, 8048 Zürich", staffel: "18" }),
  ], TODAY, [], D.overlaps);
  assert.equal(jobs.length, 1);
});

test("groupJobs: Nachteinsatz ueber Mitternacht", () => {
  const { jobs } = W.groupJobs([
    row({ start_hhmm: "20:30", end_hhmm: "07:00" }),
    row({ staffel: "40", start_hhmm: "20:30", end_hhmm: "07:30" }),
  ], TODAY, [], D.overlaps);
  assert.equal(jobs[0].start, "20:30");
  assert.equal(jobs[0].end, "07:30");
  assert.equal(jobs[0].overnight, true);
});

test("groupJobs: verschiedene Orte am selben Tag bleiben getrennt, sortiert nach Beginn", () => {
  const { jobs } = W.groupJobs([
    row({ ort: "Bellerivestrasse 160, 8008 Zürich", start_hhmm: "17:00", end_hhmm: "02:00" }),
    row({ ort: "Limmatstrasse 268, 8005 Zürich", start_hhmm: "17:15", end_hhmm: "21:00" }),
    row({ job_date: "2030-11-04", start_hhmm: "09:00", end_hhmm: "12:00" }),
  ], TODAY, [], D.overlaps);
  assert.deepEqual(jobs.map((j) => j.date + " " + j.start), ["2030-11-04 09:00", "2030-11-05 17:00", "2030-11-05 17:15"]);
});

test("statusOf: aufgeboten > reserve > storniert > offen/frist", () => {
  const s = (rows, today = TODAY) => W.statusOf(rows.map(row), today);
  assert.equal(s([{ assignment_status: "O", is_reserve: false }, { staffel: "18" }]), "aufgeboten");
  assert.equal(s([{ assignment_status: "O", is_reserve: true }]), "reserve");
  assert.equal(s([{ assignment_status: "S" }]), "storniert");
  assert.equal(s([{}]), "offen");
  assert.equal(s([{}], "2030-11-04"), "frist"); // Antwortfrist 03.11. vorbei, noch kein Aufgebot
  assert.equal(s([{ answer_due: null }], "2030-11-04"), "offen");
});

test("groupJobs: 'im Schichtbuch erfasst' bei zeitlicher Ueberschneidung", () => {
  const shifts = [{ date: "2030-11-05", start: "18:00", end: "23:00", breakMinutes: 0 }];
  const { jobs } = W.groupJobs([row({})], TODAY, shifts, D.overlaps);
  assert.equal(jobs[0].recorded, true);
  const other = W.groupJobs([row({ job_date: "2030-11-06" })], TODAY, shifts, D.overlaps);
  assert.equal(other.jobs[0].recorded, false);
});

test("groupJobs: ungueltige Zeilen werden gezaehlt, nicht angezeigt", () => {
  const { jobs, invalid } = W.groupJobs([row({ start_hhmm: null }), row({ end_hhmm: "25:00" }), null, row({})], TODAY, [], D.overlaps);
  assert.equal(invalid, 3);
  assert.equal(jobs.length, 1);
});

test("isUndecided: offen und Frist abgelaufen zaehlen als noch nicht entschieden", () => {
  assert.equal(W.isUndecided({ status: "offen" }), true);
  assert.equal(W.isUndecided({ status: "frist" }), true);
  assert.equal(W.isUndecided({ status: "aufgeboten" }), false);
});

test("seenAt und leere Daten", () => {
  assert.equal(W.seenAt([row({}), row({ portal_seen_at: "2030-11-01T11:00:00+00:00" })]), "2030-11-01T11:00:00+00:00");
  assert.equal(W.seenAt(null), null);
  assert.deepEqual(W.groupJobs(null, TODAY, [], D.overlaps), { jobs: [], invalid: 0 });
});
