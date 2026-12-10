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
  const REQUEST_VIEW = "mis_v_open_request";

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

  /**
   * Offene Loeschanfragen (Aufgebot storniert oder nicht mehr gelistet) mit passender Schicht im Schichtbuch.
   * Zuordnung wie bei planCancelled: zeitliche Ueberschneidung UND Auftragsname am Anfang der Notiz.
   * @param {object[]} rows Zeilen aus mis_v_open_request
   * @param {object[]} existing vorhandene Shifts
   * @param {(s: object, t: object) => boolean} overlaps
   */
  function planRequests(rows, existing, overlaps) {
    return (Array.isArray(rows) ? rows : [])
      .filter((r) => r && r.job_date && r.start_hhmm && r.end_hhmm)
      .map((r) => {
        const win = { date: r.job_date, start: r.start_hhmm, end: r.end_hhmm };
        return {
          id: r.id,
          reason: r.reason,
          entry: { date: r.job_date, order: r.auftrag || "", place: r.ort || "", start: r.start_hhmm, end: r.end_hhmm },
          match: existing.find((s) => overlaps(s, win) && sameOrder(s.note, r.auftrag)) || null,
        };
      })
      .sort((a, b) => (a.entry.date + a.entry.start).localeCompare(b.entry.date + b.entry.start));
  }

  /** @param {*} client @param {string} fromDate */
  async function loadRequests(client, fromDate) {
    const { data, error } = await client.from(REQUEST_VIEW).select("*").gte("job_date", fromDate).order("job_date");
    if (error) throw error;
    return data || [];
  }

  /** Anfrage bestaetigen (true) oder ablehnen (false). Liefert den Status aus der Datenbank. */
  async function decide(client, id, approve) {
    const { data, error } = await client.rpc("mis_request_decide", { p_id: id, p_approve: approve });
    if (error) throw error;
    return data;
  }

  /** @param {*} client supabase-js Client @param {string} fromDate YYYY-MM-DD */
  async function load(client, fromDate) {
    const { data, error } = await client.from(VIEW).select("*").gte("job_date", fromDate).order("job_date");
    if (error) throw error;
    return data || [];
  }

  return { VIEW, REQUEST_VIEW, toEntry, split, planCancelled, planRequests, sameOrder, load, loadRequests, decide };
});
