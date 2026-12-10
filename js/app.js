/*
 * Schichtbuch — View: Rendering, Event-Wiring, Login und Sync-Steuerung.
 * Fachlogik liegt in domain.js, Persistenz/Sync in repository.js.
 */
(function () {
  "use strict";
  const D = globalThis.Domain;
  const log = {
    info: (...a) => console.info("[schichtbuch]", ...a),
    warn: (...a) => console.warn("[schichtbuch]", ...a),
    error: (...a) => console.error("[schichtbuch]", ...a),
  };
  const $ = (id) => document.getElementById(id);
  /** Event nur binden, wenn das Element existiert (alte index.html aus dem Cache darf den Start nicht abbrechen). */
  const on = (id, ev, fn) => {
    const el = $(id);
    if (el) el.addEventListener(ev, fn);
    else console.warn("[schichtbuch] Element fehlt:", id);
  };
  const LEGACY_KEY = "schichtbuch.v1";
  const LEGACY_DONE = "schichtbuch.v1.migrated";

  /* ---------- Infrastruktur ---------- */
  function safeStorage() {
    try {
      const k = "__sb_probe";
      localStorage.setItem(k, "1");
      localStorage.removeItem(k);
      return localStorage;
    } catch (e) {
      log.warn("localStorage nicht verfügbar, arbeite ohne Offline-Cache", e);
      return null;
    }
  }
  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
    return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
  }
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const storage = safeStorage();
  const repo = globalThis.Repository.createRepository({ storage, logger: console, uuid });
  let client = null;
  let user = null;
  let editingId = null;
  let syncError = null;
  /** Beginn der im Log angezeigten Lohnperiode (ISO); null = aktuelle Periode. */
  let cursorStart = null;

  /* ---------- Formatierung ---------- */
  /* ---------- Anzeige: Brutto/Netto und Verbergen (pro Geraet) ---------- */
  const UI_KEY = "schichtbuch.ui";
  const ui = (() => {
    try {
      const raw = JSON.parse((storage && storage.getItem(UI_KEY)) || "{}");
      return { amount: raw.amount === "net" ? "net" : "gross", masked: raw.masked === true, wish: raw.wish === "all" ? "all" : "open" };
    } catch (e) {
      return { amount: "gross", masked: false, wish: "open" };
    }
  })();
  function saveUi() {
    try { if (storage) storage.setItem(UI_KEY, JSON.stringify(ui)); } catch (e) { log.warn("Anzeige-Einstellung nicht gespeichert", e); }
  }

  /** Waehrungsbetrag; verborgen als "CHF ***". Fuer Saetze und Rohbetraege. */
  const money = (n) => {
    const cur = repo.settings.currency;
    return ui.masked ? cur + " ***" : new Intl.NumberFormat("de-CH", { style: "currency", currency: cur }).format(n);
  };
  /** Verdienst (Brutto = Stunden x Satz) in der gewaehlten Ansicht. */
  const earn = (gross) => money(ui.amount === "net" ? D.netOf(gross, repo.settings.payroll) : gross);
  const amountWord = () => (ui.amount === "net" ? "netto" : "brutto");
  const hours = (n) => new Intl.NumberFormat("de-CH", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n) + " h";
  const monthName = (ym) => new Date(ym + "-01T12:00:00").toLocaleDateString("de-CH", { month: "long", year: "numeric" });
  const dayLabel = (iso) => new Date(iso + "T12:00:00").toLocaleDateString("de-CH", { weekday: "short", day: "2-digit", month: "2-digit" });
  const shortDate = (iso) => new Date(iso + "T12:00:00").toLocaleDateString("de-CH", { day: "2-digit", month: "2-digit", year: "numeric" });
  const startDay = () => repo.settings.periodStartDay;
  /** Aktuell angezeigte Lohnperiode; folgt der Einstellung, auch wenn sie geaendert wurde. */
  function cursorPeriod() {
    return D.periodOf(cursorStart || D.todayISO(), startDay());
  }
  /** Kalendermonat als Monatsname, sonst Datumsbereich. */
  function periodLabel(p) {
    if (startDay() === 1) return monthName(p.start.slice(0, 7));
    const sameYear = p.start.slice(0, 4) === p.end.slice(0, 4);
    return (sameYear ? shortDate(p.start).slice(0, 6) : shortDate(p.start)) + "–" + shortDate(p.end);
  }
  function payLabel(p) {
    const pay = D.payDateOf(p, repo.settings.payDay);
    return pay ? "Auszahlung " + shortDate(pay) : "";
  }

  let toastTimer = null;
  function toast(text) {
    const t = $("toast");
    t.textContent = text;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 4500);
  }

  /* ---------- Screens ---------- */
  function showScreen(name) {
    for (const s of ["setup", "login", "app"]) $("screen-" + s).hidden = s !== name;
    $("tabs").hidden = name !== "app";
  }
  function showView(name) {
    document.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.id === "view-" + name));
    document.querySelectorAll("nav.tabs button").forEach((b) => b.classList.toggle("active", b.dataset.view === name));
    window.scrollTo(0, 0);
  }

  /* ---------- Rendering ---------- */
  function renderSyncState() {
    const el = $("syncState");
    const n = repo.pendingCount;
    el.className = "pill";
    if (!navigator.onLine) { el.textContent = n ? "offline · " + n + " offen" : "offline"; el.classList.add("wait"); }
    else if (syncError) { el.textContent = "Sync-Fehler · tippen"; el.classList.add("err"); }
    else if (n) { el.textContent = n + " offen"; el.classList.add("wait"); }
    else { el.textContent = "synchron"; el.classList.add("ok"); }
  }

  function renderLog() {
    const period = cursorPeriod();
    const now = D.nowStamp();
    const a = D.aggregatePeriod(repo.shifts, period, now);
    $("monthLabel").textContent = periodLabel(period);
    $("payLabel").textContent = payLabel(period);
    $("mHours").textContent = hours(a.hours);
    $("mGross").textContent = earn(a.gross);
    $("mWorked").textContent = earn(a.workedGross);
    $("mPlanned").textContent = earn(a.plannedGross);
    const rows = D.shiftsOfPeriod(repo.shifts, period);
    $("logList").innerHTML = rows.length
      ? rows.map((s) => {
          const h = D.durationHours(s.start, s.end, s.breakMinutes);
          const meta = [s.start + "–" + s.end, s.type, s.breakMinutes ? s.breakMinutes + " Min. Pause" : "", s.note].filter(Boolean).map(esc).join(" · ");
          return '<button type="button" class="row" data-id="' + esc(s.id) + '">' +
            '<span class="bar-s' + (D.isPlanned(s, now) ? " planned" : "") + '"></span>' +
            '<span class="when"><div class="date">' + esc(dayLabel(s.date)) + '</div><div class="meta">' + meta + "</div></span>" +
            '<span class="amt"><div class="gross">' + esc(earn(D.grossOf(s))) + '</div><div class="hrs">' + esc(hours(h)) + "</div></span></button>";
        }).join("")
      : '<div class="empty"><div class="big">Keine Schichten in dieser Lohnperiode</div>Über „Erfassen“ trägst du geleistete und geplante Schichten ein.</div>';
  }

  /* ---------- Wunschliste (Ja-Meldungen aus dem Portal, via schichtbuch-sync) ---------- */
  const W = globalThis.Wishlist;
  let wishRows = null; // null = nicht geladen bzw. View nicht verfuegbar
  const WISH_LABEL = { offen: "Ja · offen", frist: "Frist vorbei", aufgeboten: "aufgeboten", reserve: "Reserve", storniert: "storniert" };

  async function loadWishlist() {
    if (!client || !user || !navigator.onLine) return;
    try {
      wishRows = await W.load(client, D.todayISO());
    } catch (e) {
      // View fehlt oder kein Zugriff (nicht in mis_reader): Hinweis statt Fehler, App laeuft normal weiter.
      wishRows = null;
      log.warn("Wunschliste nicht verfügbar", e);
    }
    renderWishlist();
  }

  function renderWishlist() {
    document.querySelectorAll(".seg button[data-wish]").forEach((b) => b.classList.toggle("on", b.dataset.wish === ui.wish));
    if (wishRows === null) {
      $("wishTotal").textContent = "—";
      $("wishNote").textContent = "";
      $("wishList").innerHTML = '<div class="empty"><div class="big">Wunschliste nicht verfügbar</div>' +
        (navigator.onLine ? "Der Abgleich-Dienst hat noch keine Wunschliste geliefert oder dein Konto ist nicht freigeschaltet." : "Keine Verbindung.") + "</div>";
      return;
    }
    const today = D.todayISO();
    const { jobs, invalid } = W.groupJobs(wishRows, today, repo.shifts, D.overlaps);
    const open = jobs.filter(W.isUndecided);
    const assigned = jobs.filter((j) => j.status === "aufgeboten").length;
    const openHours = open.reduce((a, j) => a + D.durationHours(j.start, j.end, 0), 0);
    const seen = W.seenAt(wishRows);
    $("wishTotal").textContent = open.length === 1 ? "1 Job offen" : open.length + " Jobs offen";
    $("wishNote").textContent = [
      hours(openHours) + " noch nicht entschieden",
      assigned ? assigned + " bereits aufgeboten" : "",
      seen ? "Stand Portal " + new Date(seen).toLocaleString("de-CH", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "",
      invalid ? invalid + " ohne gültige Zeit ausgelassen" : "",
    ].filter(Boolean).join(" · ");
    const shown = ui.wish === "all" ? jobs : open;
    $("wishList").innerHTML = shown.length
      ? shown.map((j) => {
          const staff = j.staffeln.map((x) => esc((x.staffel ? x.staffel + ". " : "") + (x.funktion || "Staffel") + (j.staffeln.length > 1 ? " " + x.start + "–" + x.end : ""))).join("<br>");
          const meta = [
            j.start + "–" + j.end + (j.overnight ? " (+1)" : ""),
            j.answerDue ? "Antwort bis " + shortDate(j.answerDue) : "",
            j.recorded ? "im Schichtbuch erfasst" : "",
          ].filter(Boolean).join(" · ");
          return '<div class="wish st-' + j.status + (j.status === "storniert" ? " past" : "") + '">' +
            '<span class="bar-s"></span>' +
            '<span class="date">' + esc(dayLabel(j.date)) + "</span>" +
            '<span class="badge st-' + j.status + '">' + esc(WISH_LABEL[j.status]) + "</span>" +
            '<span class="o">' + esc(j.order + (j.place ? " · " + j.place : "")) + "</span>" +
            '<span class="m">' + esc(meta) + (staff ? "<br>" + staff : "") + "</span></div>";
        }).join("")
      : '<div class="empty"><div class="big">' + (ui.wish === "all" ? "Keine Ja-Meldungen" : "Nichts offen") + "</div>" +
        (ui.wish === "all" ? "Im Portal ist für kommende Einsätze nichts mit Ja markiert." : "Alle Ja-Meldungen sind bereits entschieden. „Alle“ zeigt sie an.") + "</div>";
  }

  function setWishFilter(v) {
    ui.wish = v === "all" ? "all" : "open";
    saveUi();
    renderWishlist();
  }

  function renderTypeSelect(selected) {
    const types = repo.settings.shiftTypes;
    const known = types.some((t) => t.label === selected);
    const extra = selected && !known ? '<option value="' + esc(selected) + '">' + esc(selected) + "</option>" : "";
    $("fType").innerHTML = types.map((t) => '<option value="' + esc(t.label) + '">' + esc(t.label) + " · " + esc(money(t.rate)) + "/h</option>").join("") +
      extra + '<option value="">Andere (Satz manuell)</option>';
    $("fType").value = selected || "";
  }

  function pctRow(x) {
    x = x || { label: "", pct: "" };
    return '<div class="pctrow"><input class="pLabel" aria-label="Bezeichnung" maxlength="60" placeholder="Bezeichnung" value="' + esc(x.label) + '">' +
      '<input class="pPct" aria-label="Prozent" type="number" inputmode="decimal" min="0" max="99" step="0.01" placeholder="%" value="' + esc(x.pct) + '">' +
      '<button type="button" class="iconbtn pDel" aria-label="Eintrag entfernen">×</button></div>';
  }
  function readPctList(id) {
    return [...document.querySelectorAll("#" + id + " .pctrow")].map((r) => ({
      label: r.querySelector(".pLabel").value.trim(),
      pct: r.querySelector(".pPct").value.trim() === "" ? NaN : Number(r.querySelector(".pPct").value),
    })).filter((x) => x.label || Number.isFinite(x.pct));
  }
  /** Beispiel, was von CHF 100 brutto netto bleibt; aus dem aktuellen Formularstand. */
  function renderNetHint() {
    const payroll = { additions: readPctList("addList").filter((x) => Number.isFinite(x.pct)), deductions: readPctList("dedList").filter((x) => Number.isFinite(x.pct)) };
    const f = D.netFactor(payroll);
    const labels = payroll.deductions.map((x) => x.label.toLowerCase()).join(" ");
    const missing = [["nbu", "Nichtberufsunfall (NBU)"], ["bvg|pensionskasse|pk", "Pensionskasse (BVG)"], ["quellensteuer", "Quellensteuer"]]
      .filter(([re]) => !new RegExp("\\b(" + re + ")\\b").test(labels)).map(([, name]) => name);
    $("netHint").textContent = "Von 100.00 brutto bleiben netto " + (f * 100).toFixed(2) + "." +
      (missing.length ? " Nicht enthalten, falls zutreffend: " + missing.join(", ") + " – bei Bedarf als Abzug ergänzen." : "");
  }

  function renderSettings() {
    const s = repo.settings;
    $("typeList").innerHTML = s.shiftTypes.map((t) =>
      '<div class="typerow"><input class="tLabel" aria-label="Bezeichnung" maxlength="60" value="' + esc(t.label) + '">' +
      '<input class="tRate" aria-label="Stundensatz" type="' + (ui.masked ? "password" : "number") + '" inputmode="decimal" min="0" step="0.05" value="' + esc(t.rate) + '">' +
      '<button type="button" class="iconbtn tDel" aria-label="Schichtart entfernen">×</button></div>').join("");
    $("setBreak").value = String(s.defaultBreak);
    $("setCurrency").value = s.currency;
    $("setPeriodStart").value = String(s.periodStartDay);
    $("setPayDay").value = String(s.payDay);
    $("addList").innerHTML = s.payroll.additions.map(pctRow).join("");
    $("dedList").innerHTML = s.payroll.deductions.map(pctRow).join("");
    renderNetHint();
    $("accountInfo").textContent = "Angemeldet als " + (user ? user.email : "—") + ". " +
      (repo.lastSync ? "Letzter Abgleich: " + new Date(repo.lastSync).toLocaleString("de-CH") + "." : "Noch kein Abgleich.");
  }

  /* ---------- Jahresuebersicht ---------- */
  function renderYears() {
    const ov = D.yearOverview(repo.shifts, repo.settings, D.nowStamp());
    const worked = ov.years.reduce((a, y) => a + y.workedGross, 0);
    const open = ov.years.reduce((a, y) => a + y.plannedGross, 0);
    const hrs = ov.years.reduce((a, y) => a + y.hours, 0);
    $("yTotal").textContent = earn(worked);
    $("yNote").textContent = ov.years.length
      ? hours(hrs) + " in " + ov.years.length + (ov.years.length === 1 ? " Jahr" : " Jahren") + (open ? " · zusätzlich offen " + earn(open) : "") + " · " + amountWord()
      : "Noch keine Schichten erfasst.";
    const payOk = Boolean(repo.settings.payDay);
    document.querySelectorAll(".seg button[data-basis]").forEach((b) => {
      b.classList.toggle("on", b.dataset.basis === ov.basis);
      b.disabled = b.dataset.basis === "pay" && !payOk;
    });
    const thisYear = Number(D.todayISO().slice(0, 4));
    $("yearList").innerHTML = ov.years.length
      ? ov.years.map((y) =>
          '<details class="year"' + (y.year === thisYear ? " open" : "") + "><summary>" +
          '<span class="y">' + y.year + '</span><span class="g">' + esc(earn(y.workedGross)) + "</span>" +
          '<span class="s">' + esc([hours(y.hours), y.count + (y.count === 1 ? " Schicht" : " Schichten"), y.plannedGross ? "offen " + earn(y.plannedGross) : ""].filter(Boolean).join(" · ")) + "</span></summary>" +
          '<div class="pl">' + y.periods.map((p) =>
            '<div class="prow"><span class="a">' + esc(periodLabel(p)) + '</span><span class="b">' + esc(earn(p.workedGross + p.plannedGross)) + "</span>" +
            '<span class="c">' + esc([p.pay ? "Auszahlung " + shortDate(p.pay) : "", hours(p.hours), p.plannedGross ? "davon offen " + earn(p.plannedGross) : ""].filter(Boolean).join(" · ")) + "</span></div>").join("") +
          "</div></details>").join("")
      : '<div class="empty"><div class="big">Keine Daten</div>Sobald Schichten erfasst sind, erscheinen hier die Jahressummen.</div>';
  }

  function setYearBasis(basis) {
    if (basis === repo.settings.yearBasis) return;
    repo.saveSettings({ ...repo.settings, yearBasis: basis });
    renderYears();
    syncNow();
  }

  /* ---------- PDF ---------- */
  function pdfFmt() {
    return {
      money: earn,
      rate: money,
      hours,
      amountLabel: ui.amount === "net" ? "Netto" : "Brutto",
      note: (ui.amount === "net" ? "Nettobeträge (nach den eingestellten Lohnabzügen)" : "Bruttobeträge") + ", berechnet aus den erfassten Zeiten",
      date: shortDate,
      day: (iso) => dayLabel(iso),
      createdAt: new Date().toLocaleString("de-CH", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }),
    };
  }
  /** jsPDF wird verzoegert geladen; ohne Bibliothek (z. B. offline beim ersten Start) klare Meldung. */
  function jsPdfCtor() {
    const ctor = globalThis.jspdf && globalThis.jspdf.jsPDF;
    if (!ctor) throw new Error("PDF-Bibliothek nicht geladen");
    // Erweiterungen haengen an jsPDF.API. Falls das AutoTable-Plugin sich nicht selbst registriert hat, nachholen.
    if (typeof ctor.API.autoTable !== "function" && typeof globalThis.applyPlugin === "function") globalThis.applyPlugin(ctor);
    if (typeof ctor.API.autoTable !== "function") throw new Error("PDF-Tabellen-Plugin nicht geladen");
    return ctor;
  }
  /** PDF anzeigen: Desktop in neuem Tab, Mobilgeraet als Download (oeffnet sich ueber die Download-Meldung). */
  function deliverPdf(doc, filename) {
    const blob = doc.output("blob");
    const url = URL.createObjectURL(blob);
    const coarse = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
    const win = coarse ? null : window.open(url, "_blank");
    if (!win) {
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  function exportPeriodPdf() {
    try {
      const period = cursorPeriod();
      const now = D.nowStamp();
      const doc = globalThis.Reports.periodReport(jsPdfCtor(), {
        label: periodLabel(period),
        payLabel: payLabel(period),
        summary: D.aggregatePeriod(repo.shifts, period, now),
        shifts: D.shiftsOfPeriod(repo.shifts, period),
      }, D, pdfFmt(), now);
      deliverPdf(doc, "schichtbuch_periode_" + period.start + ".pdf");
    } catch (e) {
      log.error("PDF Lohnperiode fehlgeschlagen", e);
      toast("Das PDF konnte nicht erstellt werden. Bitte mit Internetverbindung erneut versuchen.");
    }
  }
  function exportYearPdf() {
    try {
      const ov = D.yearOverview(repo.shifts, repo.settings, D.nowStamp());
      deliverPdf(globalThis.Reports.yearReport(jsPdfCtor(), ov, pdfFmt(), periodLabel), "schichtbuch_jahresuebersicht_" + D.todayISO() + ".pdf");
    } catch (e) {
      log.error("PDF Jahresübersicht fehlgeschlagen", e);
      toast("Das PDF konnte nicht erstellt werden. Bitte mit Internetverbindung erneut versuchen.");
    }
  }

  function applyUi() {
    document.querySelectorAll(".seg button[data-amount]").forEach((b) => b.classList.toggle("on", b.dataset.amount === ui.amount));
    const btn = $("maskBtn");
    btn.setAttribute("aria-pressed", String(ui.masked));
    btn.setAttribute("aria-label", ui.masked ? "Beträge anzeigen" : "Beträge verbergen");
    btn.title = btn.getAttribute("aria-label");
    $("fRate").type = ui.masked ? "password" : "number";
  }
  function setAmountView(v) {
    ui.amount = v === "net" ? "net" : "gross";
    saveUi();
    renderAll();
  }
  function toggleMask() {
    ui.masked = !ui.masked;
    saveUi();
    renderAll();
    if (!editingId && !$("aufgebotApply").hidden) checkAufgebot();
  }

  function renderAll() {
    applyUi();
    renderLog();
    renderWishlist();
    renderYears();
    renderSettings();
    if (!editingId) renderTypeSelect($("fType").value);
    renderSyncState();
  }

  /* ---------- Formular ---------- */
  function showErr(id, msg) {
    $(id).textContent = msg || "";
    $(id).hidden = !msg;
  }
  function resetEntryForm() {
    editingId = null;
    const first = repo.settings.shiftTypes[0];
    $("entryTitle").textContent = "Schicht erfassen";
    $("cancelEdit").hidden = true;
    $("deleteShift").hidden = true;
    showErr("entryErr", "");
    $("fDate").value = D.todayISO();
    renderTypeSelect(first ? first.label : "");
    $("fStart").value = "";
    $("fEnd").value = "";
    $("fBreak").value = String(repo.settings.defaultBreak);
    $("fRate").value = first ? String(first.rate) : "";
    $("fNote").value = "";
    updatePreview();
  }
  function openEdit(id) {
    const s = repo.shifts.find((x) => x.id === id);
    if (!s) return;
    editingId = id;
    $("entryTitle").textContent = "Schicht bearbeiten";
    $("cancelEdit").hidden = false;
    $("deleteShift").hidden = false;
    showErr("entryErr", "");
    $("fDate").value = s.date;
    renderTypeSelect(s.type);
    $("fStart").value = s.start;
    $("fEnd").value = s.end;
    $("fBreak").value = String(s.breakMinutes);
    $("fRate").value = String(s.rate); // gespeicherter Satz, nicht der aktuelle Typ-Satz
    $("fNote").value = s.note;
    updatePreview();
    showView("entry");
  }
  function readForm() {
    const brk = $("fBreak").value.trim();
    const rate = $("fRate").value.trim();
    return {
      date: $("fDate").value,
      start: $("fStart").value,
      end: $("fEnd").value,
      breakMinutes: brk === "" ? 0 : Number(brk),
      rate: rate === "" ? NaN : Number(rate),
      type: $("fType").value,
      note: $("fNote").value.trim(),
    };
  }
  function updatePreview() {
    const f = readForm();
    if (!f.start || !f.end || !Number.isFinite(f.rate)) { $("previewBox").textContent = ""; return; }
    const h = D.durationHours(f.start, f.end, f.breakMinutes || 0);
    const cross = D.toMinutes(f.end) <= D.toMinutes(f.start) ? "  (über Mitternacht)" : "";
    $("previewBox").textContent = hours(h) + " × " + money(f.rate) + " = " + earn(D.grossOf({ ...f, breakMinutes: f.breakMinutes || 0 })) + (ui.amount === "net" ? " netto" : "") + cross;
  }
  function onTypeChange() {
    const t = repo.settings.shiftTypes.find((x) => x.label === $("fType").value);
    if (t) $("fRate").value = String(t.rate);
    updatePreview();
  }
  function saveShift() {
    const f = readForm();
    const v = D.validateInput(f);
    if (!v.ok) { showErr("entryErr", v.msg); return; }
    try {
      const saved = repo.saveShift({ ...f, id: editingId || undefined });
      cursorStart = D.periodOf(saved.date, startDay()).start; // Log auf die Periode der Schicht springen lassen
      resetEntryForm();
      renderAll();
      showView("log");
      syncNow();
    } catch (e) {
      log.error("Speichern fehlgeschlagen", e);
      showErr("entryErr", "Die Schicht konnte nicht gespeichert werden.");
    }
  }
  function deleteShift() {
    if (!editingId || !confirm("Diese Schicht wirklich löschen?")) return;
    repo.deleteShift(editingId);
    resetEntryForm();
    renderAll();
    showView("log");
    syncNow();
  }

  /* ---------- Aufgebot aus dem Portal ---------- */
  const A = globalThis.Aufgebot;
  let aufgebotPlan = [];
  const STATUS_LABEL = { new: "neu", existing: "vorhanden", reserve: "Reserve", notime: "ohne Zeit", notype: "Schichtart?" };
  const STATUS_CLASS = { new: "new", existing: "existing", reserve: "reserve", notime: "warn", notype: "warn" };

  function checkAufgebot() {
    const text = $("aufgebotText").value;
    const entries = A.parse(text, repo.settings.shiftTypes);
    aufgebotPlan = A.plan(entries, repo.shifts, repo.settings, D.overlaps);
    const box = $("aufgebotResult");
    if (!entries.length) {
      box.innerHTML = '<p class="impsum">Keine Einsätze erkannt. Bitte den ganzen Seitentext der „Aufgebote“ kopieren.</p>';
      $("aufgebotApply").hidden = true;
      return;
    }
    const count = (st) => aufgebotPlan.filter((p) => p.status === st).length;
    const nNew = count("new");
    box.innerHTML =
      '<p class="impsum">' + entries.length + " erkannt: " + nNew + " neu, " + count("existing") + " vorhanden, " + count("reserve") + " Reserve" +
      (count("notime") + count("notype") ? ", " + (count("notime") + count("notype")) + " nicht übernehmbar" : "") + ".</p>" +
      aufgebotPlan.map((p) => {
        const e = p.entry;
        const time = e.start ? e.start + "–" + e.end : "";
        const extra = p.status === "existing" && p.match ? "Vorhanden: " + p.match.start + "–" + p.match.end + " · " :
          p.status === "notype" ? "Unbekannte Schichtart „" + e.roleLine + "“ – in den Einstellungen anlegen · " : "";
        const gross = p.status === "new" ? " · " + earn(D.grossOf(p.shift)) : "";
        return '<div class="imp"><span class="t">' + esc(dayLabel(e.date) + " " + time) + esc(gross) + "</span>" +
          '<span class="badge ' + STATUS_CLASS[p.status] + '">' + STATUS_LABEL[p.status] + "</span>" +
          '<span class="o">' + esc(extra + e.order + (e.place ? " · " + e.place : "")) + "</span></div>";
      }).join("");
    $("aufgebotApply").hidden = nNew === 0;
    $("aufgebotApply").textContent = nNew === 1 ? "1 Einsatz übernehmen" : nNew + " Einsätze übernehmen";
  }

  function applyAufgebot() {
    // Erneut gegen den aktuellen Stand pruefen (ein Sync koennte inzwischen Daten geladen haben).
    const fresh = A.plan(aufgebotPlan.map((p) => p.entry), repo.shifts, repo.settings, D.overlaps).filter((p) => p.status === "new");
    let added = 0;
    for (const p of fresh) {
      try {
        repo.saveShift(p.shift);
        added++;
      } catch (e) {
        log.warn("Aufgebot-Eintrag nicht übernommen", p.entry, e);
      }
    }
    aufgebotPlan = [];
    $("aufgebotText").value = "";
    $("aufgebotResult").innerHTML = "";
    $("aufgebotApply").hidden = true;
    $("aufgebotBox").open = false;
    renderAll();
    showView("log");
    toast(added === 1 ? "1 Einsatz übernommen." : added + " Einsätze übernommen.");
    syncNow();
  }

  async function pasteAufgebot() {
    try {
      $("aufgebotText").value = await navigator.clipboard.readText();
      checkAufgebot();
    } catch (e) {
      log.warn("Zwischenablage nicht lesbar", e);
      toast("Zugriff auf die Zwischenablage nicht möglich. Bitte lang ins Feld tippen und „Einfügen“ wählen.");
    }
  }

  /* ---------- Aufgebote vom Portal (automatisch, via schichtbuch-sync) ---------- */
  const P = globalThis.Portal;
  let portalRows = null; // null = noch nicht geladen bzw. nicht verfuegbar
  let requestRows = null; // offene Loeschanfragen; null = View fehlt / nicht freigeschaltet
  const REASON_LABEL = { storniert: "im Portal storniert", nicht_mehr_gelistet: "im Portal nicht mehr aufgeführt" };
  let portalPlan = [];
  const PORTAL_LABEL = { ...STATUS_LABEL, cancelled: "storniert" };
  const PORTAL_CLASS = { ...STATUS_CLASS, cancelled: "warn" };

  async function loadPortal() {
    if (!client || !user || !navigator.onLine) return;
    try {
      portalRows = await P.load(client, D.todayISO());
    } catch (e) {
      // Tabelle fehlt oder kein Zugriff (nicht in mis_reader): Bereich ausblenden, App laeuft normal weiter.
      portalRows = null;
      log.warn("Portal-Aufgebote nicht verfügbar", e);
    }
    try {
      requestRows = portalRows === null ? null : await P.loadRequests(client, D.todayISO());
    } catch (e) {
      requestRows = null; // Migration noch nicht eingespielt: alte Anzeige "storniert (Schicht prüfen)"
      log.warn("Löschanfragen nicht verfügbar", e);
    }
    renderPortal();
  }

  function renderPortal() {
    const box = $("portalBox");
    if (portalRows === null) { box.hidden = true; return; }
    box.hidden = false;
    const { active, cancelled, seenAt } = P.split(portalRows);
    // Mit Loeschanfragen uebernimmt deren Liste die Stornos; ohne bleibt der Hinweis "storniert (Schicht prüfen)".
    portalPlan = A.plan(active, repo.shifts, repo.settings, D.overlaps)
      .concat(requestRows === null ? P.planCancelled(cancelled, repo.shifts, D.overlaps) : []);
    const requests = requestRows === null ? [] : P.planRequests(requestRows, repo.shifts, D.overlaps);
    $("portalRequests").innerHTML = requests.length
      ? '<p class="impsum" style="margin-top:0">Löschanfragen: Termin im Kalender und Schicht im Schichtbuch entfernen?</p>' +
        requests.map((r) => {
          const e = r.entry;
          const what = r.match ? "Schicht " + r.match.start + "–" + r.match.end + " wird gelöscht" : "keine Schicht im Schichtbuch erfasst";
          return '<div class="imp"><span class="t">' + esc(dayLabel(e.date) + " " + e.start + "–" + e.end) + "</span>" +
            '<span class="badge warn">' + esc(r.reason === "storniert" ? "storniert" : "fehlt") + "</span>" +
            '<span class="o">' + esc(e.order + (e.place ? " · " + e.place : "") + " · " + (REASON_LABEL[r.reason] || r.reason) + " · " + what) + "</span>" +
            '<span class="o"><span class="btnrow" style="margin:6px 0 0">' +
            '<button class="btn" type="button" data-req="' + esc(r.id) + '" data-act="keep">Behalten</button>' +
            '<button class="btn primary" type="button" data-req="' + esc(r.id) + '" data-act="delete">Löschen</button></span></span></div>';
        }).join("")
      : "";
    const count = (st) => portalPlan.filter((p) => p.status === st).length;
    const nNew = count("new");
    $("portalInfo").textContent = seenAt
      ? "Stand Portal: " + new Date(seenAt).toLocaleString("de-CH", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })
      : "Noch keine Aufgebote vom Abgleich-Dienst.";
    const relevant = portalPlan.filter((p) => p.status !== "existing");
    $("portalResult").innerHTML =
      '<p class="impsum">' + active.length + " offen: " + nNew + " neu, " + count("existing") + " bereits erfasst, " + count("reserve") + " Reserve" +
      (count("cancelled") ? ", " + count("cancelled") + " storniert (Schicht prüfen)" : "") + ".</p>" +
      relevant.map((p) => {
        const e = p.entry;
        const time = e.start ? e.start + "–" + e.end : "";
        const extra = p.status === "cancelled" ? "Im Portal storniert – erfasste Schicht " + p.match.start + "–" + p.match.end + " prüfen · " :
          p.status === "notype" ? "Unbekannte Schichtart „" + e.roleLine + "“ – in den Einstellungen anlegen · " : "";
        const gross = p.status === "new" ? " · " + money(D.grossOf(p.shift)) : "";
        return '<div class="imp"><span class="t">' + esc(dayLabel(e.date) + " " + time) + esc(gross) + "</span>" +
          '<span class="badge ' + PORTAL_CLASS[p.status] + '">' + PORTAL_LABEL[p.status] + "</span>" +
          '<span class="o">' + esc(extra + e.order + (e.place ? " · " + e.place : "")) + "</span></div>";
      }).join("");
    $("portalApply").hidden = nNew === 0;
    $("portalApply").textContent = nNew === 1 ? "1 Einsatz übernehmen" : nNew + " Einsätze übernehmen";
    const nBadge = nNew + requests.length;
    $("portalBadge").textContent = nBadge ? String(nBadge) : "";
    $("portalBadge").hidden = !nBadge;
  }

  function applyPortal() {
    // Erneut gegen den aktuellen Stand pruefen -> mehrfaches Klicken erzeugt keine Duplikate.
    const { active } = P.split(portalRows || []);
    const fresh = A.plan(active, repo.shifts, repo.settings, D.overlaps).filter((p) => p.status === "new");
    let added = 0;
    for (const p of fresh) {
      try {
        repo.saveShift(p.shift);
        added++;
      } catch (e) {
        log.warn("Portal-Aufgebot nicht übernommen", p.entry, e);
      }
    }
    renderAll();
    renderPortal();
    toast(added === 1 ? "1 Einsatz übernommen." : added + " Einsätze übernommen.");
    syncNow();
  }

  /** Loeschanfrage entscheiden: Loeschen = Schicht entfernen + Kalender-Absage freigeben; Behalten = nichts aendern. */
  async function decideRequest(btn) {
    const id = Number(btn.dataset.req);
    const approve = btn.dataset.act === "delete";
    const req = P.planRequests(requestRows || [], repo.shifts, D.overlaps).find((r) => r.id === id);
    if (!req || !client || !navigator.onLine) { toast("Keine Verbindung. Bitte später erneut versuchen."); return; }
    if (approve && !confirm("Termin " + shortDate(req.entry.date) + " " + req.entry.start + "–" + req.entry.end +
        (req.match ? " und die Schicht im Schichtbuch" : "") + " löschen?")) return;
    document.querySelectorAll("#portalRequests button").forEach((b) => { b.disabled = true; });
    try {
      const status = await P.decide(client, id, approve);
      if (approve && status === "approved" && req.match) repo.deleteShift(req.match.id);
      toast(status === "approved" ? "Gelöscht. Die Kalender-Absage folgt beim nächsten Abgleich."
        : status === "rejected" ? "Behalten. Es kommt keine neue Anfrage für diesen Termin."
        : "Die Anfrage ist bereits erledigt (" + status + ").");
      requestRows = (requestRows || []).filter((r) => r.id !== id);
      renderAll();
      renderPortal();
      syncNow();
    } catch (e) {
      log.error("Löschanfrage nicht entschieden", e);
      toast("Die Entscheidung konnte nicht gespeichert werden.");
      renderPortal();
    }
  }

  /* ---------- Einstellungen, Export, Import ---------- */
  function saveSettings() {
    const types = [...document.querySelectorAll("#typeList .typerow")].map((r) => ({
      label: r.querySelector(".tLabel").value.trim(),
      rate: Number(r.querySelector(".tRate").value),
    }));
    if (types.some((t) => !t.label || !Number.isFinite(t.rate) || t.rate < 0)) { toast("Jede Schichtart braucht eine Bezeichnung und einen Satz ≥ 0."); return; }
    if (new Set(types.map((t) => t.label)).size !== types.length) { toast("Schichtarten müssen unterschiedliche Bezeichnungen haben."); return; }
    if (!types.length) { toast("Mindestens eine Schichtart wird benötigt."); return; }
    const ps = Number($("setPeriodStart").value), pd = Number($("setPayDay").value);
    if (!Number.isInteger(ps) || ps < 1 || ps > 28) { toast("Die Lohnperiode muss an einem Tag zwischen 1 und 28 beginnen."); return; }
    if (!Number.isInteger(pd) || pd < 0 || pd > 28) { toast("Der Auszahltag muss zwischen 1 und 28 liegen (0 = ausblenden)."); return; }
    const additions = readPctList("addList"), deductions = readPctList("dedList");
    if ([...additions, ...deductions].some((x) => !x.label || !Number.isFinite(x.pct) || x.pct < 0 || x.pct >= 100)) {
      toast("Jeder Zuschlag und Abzug braucht eine Bezeichnung und einen Satz zwischen 0 und 99 %.");
      return;
    }
    repo.saveSettings({ ...repo.settings, payroll: { additions, deductions }, shiftTypes: types, defaultBreak: Number($("setBreak").value) || 0, currency: $("setCurrency").value, periodStartDay: ps, payDay: pd });
    cursorStart = null;
    if (!editingId) resetEntryForm();
    renderAll();
    if (portalRows !== null) renderPortal();
    toast("Einstellungen gespeichert.");
    syncNow();
  }
  function download(name, mime, text) {
    const url = URL.createObjectURL(new Blob([text], { type: mime }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function exportCsv() {
    download("schichtbuch_" + D.todayISO() + ".csv", "text/csv;charset=utf-8", "﻿" + D.toCsv(repo.shifts, repo.settings.currency, D.nowStamp()));
  }
  function exportJson() {
    download("schichtbuch_backup_" + D.todayISO() + ".json", "application/json", JSON.stringify(repo.exportBackup(), null, 2));
  }
  async function importJson(file) {
    try {
      const obj = JSON.parse(await file.text());
      if (!obj || !Array.isArray(obj.shifts)) throw new Error("Kein Schichtbuch-Backup");
      const res = repo.importShifts(obj.shifts);
      renderAll();
      toast(res.added + " importiert, " + res.skipped + " bereits vorhanden" + (res.invalid ? ", " + res.invalid + " ungültig" : "") + ".");
      syncNow();
    } catch (e) {
      log.error("Import fehlgeschlagen", e);
      toast("Die Datei ist kein lesbares Schichtbuch-Backup.");
    }
  }
  /**
   * Altbestand der Version ohne Login (gleicher Origin) einmalig uebernehmen.
   * Laeuft erst nach dem ersten Abgleich, damit Duplikate gegen den Serverstand erkannt werden.
   * @returns {boolean} true, wenn etwas uebernommen wurde
   */
  function migrateLegacy() {
    if (!storage || storage.getItem(LEGACY_DONE)) return false;
    let changed = false;
    try {
      const old = JSON.parse(storage.getItem(LEGACY_KEY) || "null");
      if (old && Array.isArray(old.shifts) && old.shifts.length) {
        const res = repo.importShifts(old.shifts);
        const untouched = JSON.stringify(repo.settings) === JSON.stringify(D.defaultSettings());
        if (untouched && old.settings && Array.isArray(old.settings.shiftTypes)) { repo.saveSettings({ ...repo.settings, ...old.settings }); changed = true; }
        log.info("Altbestand übernommen", res);
        if (res.added) { toast(res.added + " Schichten aus der alten Version übernommen."); changed = true; }
      }
      storage.setItem(LEGACY_DONE, new Date().toISOString());
    } catch (e) {
      log.warn("Altbestand konnte nicht gelesen werden", e);
    }
    return changed;
  }

  /* ---------- Sync ---------- */
  async function syncNow() {
    renderSyncState();
    if (!client || !user || !navigator.onLine) return;
    try {
      await repo.sync(client);
      if (migrateLegacy()) await repo.sync(client);
      syncError = null;
      await loadPortal();
      await loadWishlist();
    } catch (e) {
      syncError = e;
      log.error("Synchronisation fehlgeschlagen", e);
    }
    renderLog();
    renderWishlist();
    renderYears();
    renderSettings();
    if (!editingId && !document.querySelector("#view-entry.active")) resetEntryForm();
    renderSyncState();
  }

  /* ---------- Login ---------- */
  function enterApp(u) {
    if (user && user.id === u.id) return;
    user = u;
    repo.load(u.id);
    showScreen("app");
    resetEntryForm();
    renderAll();
    showView("log");
    syncNow();
  }
  /** Anmeldung war erfolgreich; ein Fehler beim Aufbau der Ansicht ist KEIN Login-Fehler. */
  function startApp(u) {
    try {
      enterApp(u);
    } catch (e) {
      log.error("App-Start fehlgeschlagen", e);
      user = null;
      showScreen("login");
      showErr("loginErr", "Angemeldet, aber die App konnte nicht starten (vermutlich halb geladenes Update). Bitte die Seite neu laden.");
    }
  }

  function leaveApp() {
    user = null;
    portalRows = null;
    requestRows = null;
    portalPlan = [];
    wishRows = null;
    showScreen("login");
  }
  async function onLogin(ev) {
    ev.preventDefault();
    showErr("loginErr", "");
    $("loginBtn").disabled = true;
    try {
      const { data, error } = await client.auth.signInWithPassword({ email: $("lEmail").value.trim(), password: $("lPass").value });
      if (error) throw error;
      $("lPass").value = "";
      startApp(data.user);
    } catch (e) {
      log.warn("Login fehlgeschlagen", e);
      showErr("loginErr", navigator.onLine ? "Anmeldung fehlgeschlagen. Bitte E-Mail und Passwort prüfen." : "Keine Verbindung. Für die Anmeldung wird Internet benötigt.");
    } finally {
      $("loginBtn").disabled = false;
    }
  }
  async function onLogout() {
    const n = repo.pendingCount;
    if (n && !confirm(n + " Änderung(en) sind noch nicht synchronisiert und gehen beim Abmelden verloren. Trotzdem abmelden?")) return;
    try {
      await client.auth.signOut();
    } catch (e) {
      log.warn("Abmelden beim Server fehlgeschlagen", e);
    }
    repo.clear();
    leaveApp();
  }

  /* ---------- Init ---------- */
  function wire() {
    document.querySelectorAll("nav.tabs button").forEach((b) => b.addEventListener("click", () => {
      const v = b.dataset.view;
      if (v === "entry" && !editingId) resetEntryForm();
      if (v !== "entry" && editingId) resetEntryForm();
      renderAll();
      showView(v);
    }));
    on("prevMonth", "click", () => { cursorStart = D.shiftPeriodStart(cursorPeriod().start, -1); renderLog(); });
    on("nextMonth", "click", () => { cursorStart = D.shiftPeriodStart(cursorPeriod().start, 1); renderLog(); });
    // Status (geplant -> geleistet) haengt von der Uhrzeit ab: offene Ansicht jede Minute neu zeichnen.
    setInterval(() => {
      if (!user || document.visibilityState !== "visible") return;
      renderLog();
      renderWishlist();
      renderYears();
    }, 60000);
    on("periodPdf", "click", exportPeriodPdf);
    on("yearPdf", "click", exportYearPdf);
    document.querySelectorAll(".seg button[data-basis]").forEach((b) => b.addEventListener("click", () => setYearBasis(b.dataset.basis)));
    document.querySelectorAll(".seg button[data-amount]").forEach((b) => b.addEventListener("click", () => setAmountView(b.dataset.amount)));
    document.querySelectorAll(".seg button[data-wish]").forEach((b) => b.addEventListener("click", () => setWishFilter(b.dataset.wish)));
    on("maskBtn", "click", toggleMask);
    on("addAddition", "click", () => { $("addList").insertAdjacentHTML("beforeend", pctRow()); renderNetHint(); });
    on("addDeduction", "click", () => { $("dedList").insertAdjacentHTML("beforeend", pctRow()); renderNetHint(); });
    for (const id of ["addList", "dedList"]) {
      $(id).addEventListener("click", (e) => { if (e.target.closest(".pDel")) { e.target.closest(".pctrow").remove(); renderNetHint(); } });
      $(id).addEventListener("input", renderNetHint);
    }
    on("logList", "click", (e) => { const r = e.target.closest(".row"); if (r) openEdit(r.dataset.id); });
    on("saveShift", "click", saveShift);
    on("deleteShift", "click", deleteShift);
    on("cancelEdit", "click", () => { resetEntryForm(); showView("log"); });
    on("fType", "change", onTypeChange);
    ["fStart", "fEnd", "fBreak", "fRate"].forEach((id) => $(id).addEventListener("input", updatePreview));
    on("typeList", "click", (e) => { if (e.target.closest(".tDel")) e.target.closest(".typerow").remove(); });
    on("addType", "click", () => {
      $("typeList").insertAdjacentHTML("beforeend", '<div class="typerow"><input class="tLabel" aria-label="Bezeichnung" maxlength="60" placeholder="Bezeichnung">' +
        '<input class="tRate" aria-label="Stundensatz" type="number" inputmode="decimal" min="0" step="0.05" placeholder="Satz">' +
        '<button type="button" class="iconbtn tDel" aria-label="Schichtart entfernen">×</button></div>');
    });
    on("aufgebotCheck", "click", checkAufgebot);
    on("aufgebotApply", "click", applyAufgebot);
    on("aufgebotPaste", "click", pasteAufgebot);
    on("portalApply", "click", applyPortal);
    on("portalRefresh", "click", syncNow);
    on("portalRequests", "click", (e) => { const b = e.target.closest("button[data-req]"); if (b) decideRequest(b); });
    on("saveSettings", "click", saveSettings);
    on("exportCsv", "click", exportCsv);
    on("exportJson", "click", exportJson);
    on("importJson", "click", () => $("importFile").click());
    on("importFile", "change", (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) importJson(f); });
    on("loginForm", "submit", onLogin);
    on("logoutBtn", "click", onLogout);
    on("syncState", "click", syncNow);
    window.addEventListener("online", syncNow);
    window.addEventListener("offline", renderSyncState);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") syncNow(); });
  }

  async function init() {
    const cfg = globalThis.SCHICHTBUCH_CONFIG || {};
    const configured = cfg.supabaseUrl && cfg.supabaseKey && !/DEIN/.test(cfg.supabaseUrl + cfg.supabaseKey);
    if (!configured || !globalThis.supabase) { showScreen("setup"); return; }
    wire();
    try {
      client = globalThis.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey);
      client.auth.onAuthStateChange((event, session) => {
        if (event === "SIGNED_OUT") leaveApp();
        else if (session && session.user) setTimeout(() => startApp(session.user), 0);
      });
      const { data, error } = await client.auth.getSession();
      if (error) throw error;
      if (data.session) startApp(data.session.user);
      else showScreen("login");
    } catch (e) {
      log.error("Initialisierung fehlgeschlagen", e);
      showScreen("login");
      showErr("loginErr", "Die Verbindung zur Datenbank konnte nicht aufgebaut werden.");
    }
  }

  if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
    window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch((e) => log.warn("Service Worker nicht registriert", e)));
  }
  document.addEventListener("DOMContentLoaded", init);
})();
