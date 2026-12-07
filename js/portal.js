/*
 * Schichtbuch — Aufgebote, die der Abgleich-Dienst (schichtbuch-sync) aus dem DELTA-Portal
 * nach Supabase schreibt. Liest die View mis_v_open_assignment (nur fuer freigeschaltete Nutzer)
 * und wandelt die Zeilen in dasselbe Format wie der Text-Parser (Aufgebot.parse),
 * damit Uebernahme, Schichtart und Ueberschneidungspruefung identisch bleiben.
 * Reine Funktionen + ein Lade-Aufruf; laeuft im Browser (globalThis.Portal) und unter Node.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.Portal = api;
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";

  const VIEW = "mis_v_open_assignment";

  /** View-Zeile -> AufgebotEntry (siehe aufgebot.js) */
  function toEntry(r) {
    return {
      date: r.job_date,
      order: r.auftrag || "",
      roleLine: r.funktion || "",
      place: r.ort || "",
      reserve: Boolean(r.is_reserve),
      start: r.start_hhmm || null,
      end: r.end_hhmm || null,
      staffel: r.staffel || null,
      arrival: null,
    };
  }

  /**
   * @param {object[]} rows Zeilen aus mis_v_open_assignment
   * @returns {{active: object[], cancelled: object[], seenAt: string|null}}
   */
  function split(rows) {
    const list = Array.isArray(rows) ? rows : [];
    const seen = list.map((r) => r.portal_seen_at).filter(Boolean).sort();
    return {
      active: list.filter((r) => r.portal_status === "O").map(toEntry),
      cancelled: list.filter((r) => r.portal_status === "S").map(toEntry),
      seenAt: seen.length ? seen[seen.length - 1] : null,
    };
  }

  /**
   * Stornierte Aufgebote, zu denen noch eine Schicht im Schichtbuch steht.
   * Zuordnung: gleiche Zeit (Ueberschneidung) UND Auftragsname in der Notiz
   * (Aufgebot.noteOf beginnt mit dem Auftrag) - sonst wuerde ein storniertes Parallel-Aufgebot
   * eine andere, gueltige Schicht zur selben Zeit markieren.
   * Es wird nichts geloescht; die App zeigt nur einen Hinweis.
   * @param {object[]} cancelled AufgebotEntry[]
   * @param {object[]} existing  vorhandene Shifts
   * @param {(s: object, t: object) => boolean} overlaps
   */
  function planCancelled(cancelled, existing, overlaps) {
    return cancelled
      .filter((e) => e.start && e.end)
      .map((e) => ({
        entry: e, status: "cancelled", shift: null,
        match: existing.find((s) => overlaps(s, { date: e.date, start: e.start, end: e.end }) && sameOrder(s.note, e.order)) || null,
      }))
      .filter((p) => p.match);
  }

  const norm = (t) => String(t || "").toLowerCase().replace(/[^a-z0-9äöüéèà]+/g, "");
  /** Notiz einer Schicht gehoert zum Auftrag, wenn sie mit dem Auftragsnamen beginnt. */
  function sameOrder(note, order) {
    const o = norm(order);
    return Boolean(o) && norm(String(note || "").split("|")[0]) === o;
  }

  /** @param {*} client supabase-js Client @param {string} fromDate YYYY-MM-DD */
  async function load(client, fromDate) {
    const { data, error } = await client.from(VIEW).select("*").gte("job_date", fromDate).order("job_date");
    if (error) throw error;
    return data || [];
  }

  return { VIEW, toEntry, split, planCancelled, sameOrder, load };
});
