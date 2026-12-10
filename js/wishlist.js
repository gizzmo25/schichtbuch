/*
 * Schichtbuch — Wunschliste: Angebote, die du im DELTA-Portal mit "Ja" markiert hast.
 * Quelle ist die View mis_v_wish_yes, die der Abgleich-Dienst (schichtbuch-sync) befuellt.
 *
 * Grain der View: ein Angebot (= eine Staffel) mit aktueller Antwort "yes".
 * Angezeigt wird pro Job: gleiche Einsatz-Datum + gleiche Adresse. Die Portal-IDs von
 * Wunschliste (av_<id>, pro Staffel) und Aufgebot (Job-ID) sind nicht verknuepfbar,
 * die Adresse ist das einzige stabile gemeinsame Merkmal (der Auftragsname wechselt).
 *
 * Erwartete Spalten der View (Vertrag):
 *   offer_id text, job_date date, auftrag text, ort text, staffel text, funktion text,
 *   start_hhmm text, end_hhmm text (lokal Europe/Zurich, Ende < Beginn = Folgetag),
 *   answer_due date|null, answered_at timestamptz|null,
 *   assignment_status text|null ('O' offen/aufgeboten, 'S' storniert, 'G' geschlossen),
 *   is_reserve boolean|null, portal_seen_at timestamptz|null
 *
 * Reine Funktionen + ein Lade-Aufruf; laeuft im Browser (globalThis.Wishlist) und unter Node.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.Wishlist = api;
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";

  const VIEW = "mis_v_wish_yes";
  const RE_HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

  /** 'Wallisellenstrasse 45, 8050 Zürich' -> 'wallisellenstrasse45|8050' */
  function normAddress(raw) {
    const s = String(raw || "").toLowerCase().replace(/\s+/g, " ").trim();
    const comma = s.indexOf(",");
    const street = (comma < 0 ? s : s.slice(0, comma)).replace(/[^a-z0-9äöüéèàß]+/g, "");
    const rest = comma < 0 ? "" : s.slice(comma + 1);
    const plz = rest.match(/\b\d{4}\b/);
    return street + "|" + (plz ? plz[0] : rest.replace(/[^a-z0-9äöüéèàß]+/g, ""));
  }

  const jobKey = (date, ort) => date + "|" + normAddress(ort);

  const toMin = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
  /** Zeitfenster in Minuten ab Mitternacht des Einsatzdatums; Ende <= Beginn = Folgetag. */
  function interval(start, end) {
    const a = toMin(start);
    let b = toMin(end);
    if (b <= a) b += 1440;
    return [a, b];
  }
  const fromMin = (m) => String(Math.floor((m % 1440) / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");

  /**
   * Status eines Jobs aus Sicht des Portals.
   * aufgeboten > reserve > storniert > offen (Antwortfrist laeuft) | frist (Antwortfrist vorbei, noch kein Aufgebot).
   * "frist" ist bewusst keine Absage: Aufgebote kommen oft erst Tage nach der Frist.
   */
  function statusOf(slots, today) {
    const assigned = slots.filter((r) => r.assignment_status === "O" || r.assignment_status === "G");
    if (assigned.some((r) => !r.is_reserve)) return "aufgeboten";
    if (assigned.length) return "reserve";
    if (slots.some((r) => r.assignment_status === "S")) return "storniert";
    const due = slots.map((r) => r.answer_due).filter(Boolean).sort()[0];
    if (due && due < today) return "frist";
    return "offen";
  }

  /**
   * Zeilen der View -> Jobs (pro Datum + Adresse), aufsteigend nach Datum und Beginn.
   * Zeilen ohne gueltige Zeiten werden uebersprungen und als invalid gezaehlt.
   * @param {object[]} rows
   * @param {string} today YYYY-MM-DD
   * @param {object[]} shifts vorhandene Schichten (fuer "bereits erfasst")
   * @param {(a: object, b: object) => boolean} overlaps Domain.overlaps
   */
  function groupJobs(rows, today, shifts, overlaps) {
    const list = Array.isArray(rows) ? rows : [];
    const map = new Map();
    let invalid = 0;
    for (const r of list) {
      if (!r || !r.job_date || !RE_HHMM.test(r.start_hhmm || "") || !RE_HHMM.test(r.end_hhmm || "")) { invalid++; continue; }
      const key = jobKey(r.job_date, r.ort);
      const job = map.get(key) || { key, date: r.job_date, order: r.auftrag || "", place: r.ort || "", slots: [], from: Infinity, to: -Infinity };
      const [a, b] = interval(r.start_hhmm, r.end_hhmm);
      job.from = Math.min(job.from, a);
      job.to = Math.max(job.to, b);
      job.slots.push(r);
      map.set(key, job);
    }
    const jobs = [...map.values()].map((j) => {
      const start = fromMin(j.from);
      const end = fromMin(j.to);
      const window = { date: j.date, start, end, breakMinutes: 0 };
      const answered = j.slots.map((r) => r.answered_at).filter(Boolean).sort()[0] || null;
      const due = j.slots.map((r) => r.answer_due).filter(Boolean).sort()[0] || null;
      return {
        key: j.key,
        date: j.date,
        order: j.order,
        place: j.place,
        start,
        end,
        overnight: j.to > 1440,
        staffeln: j.slots.map((r) => ({ staffel: r.staffel || "", funktion: r.funktion || "", start: r.start_hhmm, end: r.end_hhmm }))
          .sort((x, y) => x.start.localeCompare(y.start) || x.staffel.localeCompare(y.staffel)),
        answeredAt: answered,
        answerDue: due,
        status: statusOf(j.slots, today),
        recorded: (shifts || []).some((s) => overlaps(s, window)),
      };
    });
    jobs.sort((x, y) => x.date.localeCompare(y.date) || x.start.localeCompare(y.start));
    return { jobs, invalid };
  }

  /** Noch nicht entschieden: kann jederzeit zum Aufgebot werden. */
  const isUndecided = (job) => job.status === "offen" || job.status === "frist";

  /** Juengster Portalstand ueber alle Zeilen. */
  function seenAt(rows) {
    const seen = (Array.isArray(rows) ? rows : []).map((r) => r && r.portal_seen_at).filter(Boolean).sort();
    return seen.length ? seen[seen.length - 1] : null;
  }

  /** @param {*} client supabase-js Client @param {string} fromDate YYYY-MM-DD */
  async function load(client, fromDate) {
    const { data, error } = await client.from(VIEW).select("*").gte("job_date", fromDate).order("job_date");
    if (error) throw error;
    return data || [];
  }

  return { VIEW, normAddress, jobKey, statusOf, groupJobs, isUndecided, seenAt, load };
});
