/* ============================================================================
   Compila Schede — web app definitiva per smartphone
   Stesse funzioni del prototipo web e dell'app Android "Compila Schede":
   import anagrafica (ZIP dal desktop), compilazione scheda (con foto),
   manutenzioni ordinarie scadute, export pacchetto .mzip.
   In più: persistenza locale (IndexedDB, vedi db.js), funzionamento offline
   (service worker) e installazione come PWA nella home del telefono.
   ============================================================================ */

// ---------------------------------------------------------------------------
// Stato applicazione (caricato da IndexedDB all'avvio, vedi init in fondo)
// ---------------------------------------------------------------------------
const state = {
  anagrafica: null,   // {impianti, operatori, ditte, fornitori, voci, templates, importedAt}
  drafts: [],         // vedi newDraft()
  editingId: null,
  screen: "home",
  scaduteOpen: {},    // stato espansione gruppi tipologia nella pagina Manutenzioni scadute
  persistOk: false,   // true se IndexedDB è disponibile (vedi init in fondo)
};

function uid() {
  return "S" + Date.now().toString(36) + Math.floor(1000 + Math.random() * 9000);
}

function isoNow() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function newDraft() {
  return {
    id: uid(),
    nome_imp: "",
    data_iso: isoNow(),
    operatore: "",
    esito: "POSITIVO",
    titolo_manut: "",
    tipo_intervento: "ORDINARIA",
    tipo_manut: "INTERNA",
    commento_generale: "",
    controlli: [],      // [{ voce, ok, nonok, commento, foto: [{name, blob}] }]
    dataAuto: true,     // true finché la data non è stata impostata a mano dall'utente
  };
}

// "gg/mm/aaaa" (formato desktop) -> "aaaa-mm-gg" (formato input[type=date]), o "" se non valida/vuota.
function scadenzaToIsoDate(scadenzaDDMMYYYY) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec((scadenzaDDMMYYYY || "").trim());
  return m ? `${m[3]}-${m[2]}-${m[1]}` : "";
}

// Parte "aaaa-mm-gg" di data_iso ("aaaa-mm-ggTHH:MM:SS"), per l'input[type=date].
function isoDateOnly(iso) {
  return (iso || "").slice(0, 10);
}

// Applica in automatico, alle manutenzioni ordinarie (interna o esterna), la
// data di scadenza sincronizzata dal desktop — senza toccare una data che
// l'utente ha già impostato a mano (vedi dataAuto, impostato a false dal
// campo data nell'editor).
function applyDataAuto(d, a) {
  if (d.tipo_intervento !== "ORDINARIA" || !d.dataAuto) return;
  const impianto = a && a.impianti.find((i) => i.nome === d.nome_imp);
  if (!impianto) return;
  const scadenza = d.tipo_manut === "INTERNA" ? impianto.scadenza_ord_int : impianto.scadenza_ord_est;
  const iso = scadenzaToIsoDate(scadenza);
  if (iso) d.data_iso = `${iso}T00:00:00`;
}

function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast._h);
  toast._h = setTimeout(() => t.classList.remove("show"), 2200);
}

// ---------------------------------------------------------------------------
// Persistenza: ogni modifica a una bozza viene salvata su IndexedDB con un
// piccolo debounce (le digitazioni non scrivono a ogni tasto).
// ---------------------------------------------------------------------------
const _saveTimers = {};
function touchDraft(d) {
  clearTimeout(_saveTimers[d.id]);
  _saveTimers[d.id] = setTimeout(() => {
    draftPut(d).catch((e) => console.error("Salvataggio bozza fallito:", e));
  }, 250);
}

function persistAnagrafica() {
  kvSet("anagrafica", state.anagrafica)
    .catch((e) => console.error("Salvataggio anagrafica fallito:", e));
}

async function removeDraft(id) {
  clearTimeout(_saveTimers[id]);
  state.drafts = state.drafts.filter((x) => x.id !== id);
  try { await draftDelete(id); } catch (e) { console.error("Eliminazione bozza fallita:", e); }
}

// ---------------------------------------------------------------------------
// Anagrafica: priorità voci di controllo (stessa logica di Models.kt Anagrafica.vociPer)
// ---------------------------------------------------------------------------
function vociPer(anagrafica, nomeImpianto, tipoIntervento, tipoManut) {
  // Straordinarie (Interna o Esterna): nessuna voce predefinita, l'elenco
  // controlli parte sempre vuoto e va compilato a mano.
  if (tipoIntervento !== "ORDINARIA") return [];
  const impianto = anagrafica.impianti.find((i) => i.nome === nomeImpianto) || null;
  if (impianto) {
    const safe = impianto.nome.replace(/\//g, "-").replace(/\\/g, "-");
    const key = tipoManut === "INTERNA" ? "OrdInt" : "OrdEst";
    let t = anagrafica.templates[`_template_${safe}.${key}`];
    if (t && t.length) return t;
    t = anagrafica.templates[`_template_${safe}`];
    if (t && t.length) return t;
    const t2 = anagrafica.voci.tipologie[impianto.tipologia];
    if (t2 && t2.length) return t2;
  }
  return anagrafica.voci.default || [];
}

function defaultTitolo(tipoIntervento, tipoManut) {
  if (tipoIntervento !== "ORDINARIA") return "";
  return tipoManut === "INTERNA"
    ? "Manutenzione ordinaria interna"
    : "Manutenzione ordinaria esterna";
}

// True se il titolo è vuoto o coincide ancora con uno dei due titoli
// auto-generati: in tal caso è sicuro sovrascriverlo quando cambia il tipo
// di intervento/manutenzione, senza perdere un titolo scritto a mano dall'utente.
function isTitoloAutogenerato(titolo) {
  const t = (titolo || "").trim();
  return t === "" || t === "Manutenzione ordinaria interna" || t === "Manutenzione ordinaria esterna";
}

// Applica il titolo automatico in base alla combinazione corrente: per le
// ordinarie scrive il testo dedicato, per le straordinarie lo svuota.
// Non tocca un titolo che l'utente ha scritto a mano.
function applyTitoloAuto(d) {
  if (!isTitoloAutogenerato(d.titolo_manut)) return;
  d.titolo_manut = defaultTitolo(d.tipo_intervento, d.tipo_manut);
}

// Le straordinarie (Interna o Esterna) non hanno mai voci in elenco: la
// lista controlli viene sempre azzerata quando ci si trova in quello stato.
// Le ordinarie (Interna o Esterna), invece, recuperano sempre le voci dal
// file di sincronizzazione (template per impianto/tipo, poi tipologia, poi
// generiche di default) — così il toggle Interna/Esterna ricarica anche il
// template giusto invece di lasciare quello precedente.
function applyControlliAuto(d, a) {
  if (d.tipo_intervento !== "ORDINARIA") {
    d.controlli = [];
  } else {
    loadVociPredefinite(d, a);
  }
}

// ---------------------------------------------------------------------------
// Import anagrafica (ZIP esportato dal desktop — pagina Sync)
// ---------------------------------------------------------------------------
async function importAnagraficaFile(file) {
  const zip = await JSZip.loadAsync(file);
  const result = {
    impianti: [], operatori: [], ditte: [], fornitori: [],
    voci: { default: [], tipologie: {} }, templates: {},
    importedAt: new Date().toLocaleString("it-IT"),
  };
  const readJson = async (entry) => JSON.parse(await entry.async("string"));

  for (const path of Object.keys(zip.files)) {
    const entry = zip.files[path];
    if (entry.dir) continue;
    if (path === "impianti.json") {
      result.impianti = (await readJson(entry)).map((i) => ({
        nome: i.nome || "",
        tipologia: i.tipologia || "",
        costruttore: i.costruttore || "",
        modello: i.modello || "",
        matricola: i.matricola || "",
        stato_impianto: i.stato_impianto || "",
        scaduta_ord_int: !!i.scaduta_ord_int,
        scadenza_ord_int: i.scadenza_ord_int || "",
        scadenza_ord_est: i.scadenza_ord_est || "",
      }));
    }
    else if (path === "operatori.json") result.operatori = await readJson(entry);
    else if (path === "ditte.json") result.ditte = await readJson(entry);
    else if (path === "fornitori.json") result.fornitori = await readJson(entry);
    else if (path === "voci.json") result.voci = await readJson(entry);
    else if (path.startsWith("templates/") && path.endsWith(".json")) {
      const key = path.slice("templates/".length, -".json".length);
      try {
        const tf = await readJson(entry);
        result.templates[key] = tf.voci || [];
      } catch (e) { /* template illeggibile: ignora */ }
    }
  }
  if (!result.impianti.length) {
    throw new Error("Pacchetto non valido: nessun impianto trovato (impianti.json).");
  }
  return result;
}

// ---------------------------------------------------------------------------
// Compressione foto (equivalente di ImageUtils.compressInPlace: maxDim 1200, q 0.7)
// ---------------------------------------------------------------------------
async function compressImage(file, maxDim = 1200, quality = 0.7) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch (e) {
    bitmap = await createImageBitmap(file);
  }
  const ratio = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * ratio);
  const h = Math.round(bitmap.height * ratio);
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(bitmap, 0, 0, w, h);
  return await new Promise((resolve) =>
    canvas.toBlob((b) => resolve(b), "image/jpeg", quality));
}

// ---------------------------------------------------------------------------
// Export pacchetto .mzip (stesso contratto letto da importa_scheda_zip del desktop)
// ---------------------------------------------------------------------------
async function buildMzip(draft) {
  const zip = new JSZip();
  const portable = {
    nome_imp: draft.nome_imp,
    data_iso: draft.data_iso,
    operatore: draft.operatore,
    esito: draft.esito,
    titolo_manut: draft.titolo_manut,
    tipo_intervento: draft.tipo_intervento,
    tipo_manut: draft.tipo_manut,
    commento_generale: draft.commento_generale,
    firma: "",
    controlli: draft.controlli.map((c) => ({
      voce: c.voce, ok: c.ok, nonok: c.nonok, commento: c.commento,
      foto: c.foto.map((f) => f.name),
    })),
  };
  zip.file("scheda.json", JSON.stringify(portable, null, 2));

  const used = new Set();
  for (const c of draft.controlli) {
    for (const f of c.foto) {
      if (used.has(f.name)) continue;
      used.add(f.name);
      zip.file(`foto/${f.name}`, f.blob);
    }
  }

  return await zip.generateAsync({ type: "blob" });
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// Sul telefono prova prima il menu di condivisione nativo (WhatsApp, mail,
// Drive, cartella Sync…); se non disponibile scarica il file come su PC.
async function exportDraftFile(d) {
  const blob = await buildMzip(d);
  const safe = (d.nome_imp || "scheda").replace(/[\\/]/g, "-");
  const filename = `${safe}_${d.id}.mzip`;
  const file = new File([blob], filename, { type: "application/zip" });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: filename });
      return "shared";
    } catch (e) {
      if (e && e.name === "AbortError") return "cancelled";
      // condivisione fallita: prosegui col download
    }
  }
  downloadBlob(blob, filename);
  return "downloaded";
}

function canExport(d) {
  return !!(d.nome_imp && d.operatore.trim() && d.titolo_manut.trim() && d.controlli.length);
}

// Esporta in sequenza tutti i pacchetti .mzip delle schede complete (un file
// per scheda): un piccolo ritardo tra un download e l'altro evita che il
// browser blocchi i download automatici multipli scattati dallo stesso click.
async function exportAllDrafts() {
  const esportabili = state.drafts.filter(canExport);
  if (!esportabili.length) {
    toast("Nessuna scheda completa da esportare.");
    return;
  }
  for (const d of esportabili) {
    const blob = await buildMzip(d);
    const safe = (d.nome_imp || "scheda").replace(/[\\/]/g, "-");
    downloadBlob(blob, `${safe}_${d.id}.mzip`);
    await new Promise((r) => setTimeout(r, 350));
  }
  const saltate = state.drafts.length - esportabili.length;
  toast(`${esportabili.length} schede esportate` + (saltate ? ` (${saltate} incomplete saltate).` : "."));
}

// ---------------------------------------------------------------------------
// Rendering — helpers
// ---------------------------------------------------------------------------
const app = document.getElementById("app");
function h(html) { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstChild; }
function esc(s) { return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c])); }

function topbar(title, sub, showBack) {
  return `<header class="topbar">
    ${showBack ? `<span class="back" id="btnBack">←</span>` : ""}
    <div><h1>${esc(title)}</h1>${sub ? `<div class="sub">${esc(sub)}</div>` : ""}</div>
  </header>`;
}

function go(screen) { state.screen = screen; render(); window.scrollTo(0, 0); }

function render() {
  if (state.screen === "home") return renderHome();
  if (state.screen === "import") return renderImport();
  if (state.screen === "editor") return renderEditor();
  if (state.screen === "drafts") return renderDrafts();
  if (state.screen === "scadute") return renderScadute();
}

// Un impianto è già "coperto" se esiste una bozza (anche solo salvata, non
// necessariamente esportata) di manutenzione ordinaria interna per quel nome:
// in tal caso va tolto dalla lista delle manutenzioni scadute.
function haBozzaOrdInt(nomeImpianto) {
  return state.drafts.some((d) =>
    d.nome_imp === nomeImpianto &&
    d.tipo_intervento === "ORDINARIA" &&
    d.tipo_manut === "INTERNA");
}

// Numero di impianti ancora da coprire nell'elenco manutenzioni scadute
// (stessa condizione di filtro usata in renderScadute).
function contaScadute(a) {
  if (!a) return 0;
  return a.impianti.filter((i) => i.scaduta_ord_int && !haBozzaOrdInt(i.nome)).length;
}

// ---------------------------------------------------------------------------
// Schermata Home
// ---------------------------------------------------------------------------
function renderHome() {
  const a = state.anagrafica;
  app.innerHTML = topbar("Compila Schede", "Manutenzioni ASG") + `<main>
    ${state.persistOk ? "" : `<div class="banner">⚠ Su questo dispositivo il salvataggio permanente non è
      disponibile: anagrafica e bozze restano solo finché la pagina è aperta.
      Esporta le schede (.mzip) prima di chiudere.</div>`}
    <div class="card">
      ${a ? `
        <h2>Anagrafica pronta</h2>
        <p style="margin:0 0 4px"><b>${a.impianti.length}</b> impianti · <b>${a.operatori.length}</b> operatori · <b>${a.ditte.length}</b> ditte</p>
        <p style="margin:0;font-size:12px;color:var(--text-dim)">Importata il ${esc(a.importedAt)}</p>
      ` : `
        <h2>Nessuna anagrafica importata</h2>
        <p style="margin:0;font-size:13px;color:var(--text-dim)">
          Importa il pacchetto ZIP esportato dal desktop (GestiManutenzione Pro → Sync)
          per ottenere impianti, operatori, ditte e voci di controllo.
        </p>
      `}
    </div>
    <button class="btn block" id="btnImport">📥&nbsp; Importa anagrafica (ZIP dal desktop)</button>
    <button class="btn block green" id="btnNew" ${!a || !a.impianti.length ? "disabled" : ""}>➕&nbsp; Nuova scheda di manutenzione</button>
    <button class="btn block amber" id="btnScadute" ${!a || !a.impianti.length ? "disabled" : ""}>⏰&nbsp; Manutenzioni ordinarie scadute <span class="count-badge">${contaScadute(a)}</span></button>
    <button class="btn block outline" id="btnDrafts">🗂️&nbsp; Schede compilate <span class="count-badge">${state.drafts.length}</span></button>
    <div class="footer-note">Compila Schede — dati salvati sul dispositivo, funziona offline</div>
  </main>`;

  document.getElementById("btnImport").onclick = () => go("import");
  document.getElementById("btnNew").onclick = () => {
    const d = newDraft();
    d.titolo_manut = defaultTitolo(d.tipo_intervento, d.tipo_manut);
    state.drafts.push(d);
    state.editingId = d.id;
    touchDraft(d);
    go("editor");
  };
  document.getElementById("btnScadute").onclick = () => go("scadute");
  document.getElementById("btnDrafts").onclick = () => go("drafts");
}

// ---------------------------------------------------------------------------
// Schermata Import anagrafica
// ---------------------------------------------------------------------------
function renderImport() {
  const a = state.anagrafica;
  app.innerHTML = topbar("Importa anagrafica", "", true) + `<main>
    <div class="card">
      <h2>Come ottenere il pacchetto</h2>
      <p style="margin:0;font-size:13px">
        Sul PC apri GestiManutenzione Pro → menu laterale <b>Sync</b> →
        «Esporta anagrafica (ZIP)». Porta il file sul telefono
        (cavo USB, mail, cloud…) e selezionalo qui.
      </p>
    </div>
    <div class="card">
      <label>File ZIP anagrafica</label>
      <input type="file" id="fileZip" accept=".zip,application/zip">
      <div class="hint" id="importMsg"></div>
    </div>
    ${a ? `<div class="card">
      <h2>Anagrafica attuale</h2>
      <p style="margin:2px 0">Impianti: <b>${a.impianti.length}</b></p>
      <p style="margin:2px 0">Operatori: <b>${a.operatori.length}</b></p>
      <p style="margin:2px 0">Ditte esterne: <b>${a.ditte.length}</b></p>
      <p style="margin:2px 0">Fornitori: <b>${a.fornitori.length}</b></p>
      <p style="margin:2px 0">Template impianti: <b>${Object.keys(a.templates).length}</b></p>
      <p style="margin:2px 0">Importata il: ${esc(a.importedAt)}</p>
    </div>` : ""}
  </main>`;

  document.getElementById("btnBack").onclick = () => go("home");
  document.getElementById("fileZip").onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const msg = document.getElementById("importMsg");
    msg.textContent = "Importazione in corso…";
    try {
      state.anagrafica = await importAnagraficaFile(file);
      persistAnagrafica();
      toast(`Anagrafica importata: ${state.anagrafica.impianti.length} impianti.`);
      renderImport();
    } catch (err) {
      msg.textContent = "Errore: " + err.message;
      msg.style.color = "var(--red)";
    }
  };
}

// ---------------------------------------------------------------------------
// Schermata Elenco bozze
// ---------------------------------------------------------------------------
function renderDrafts() {
  app.innerHTML = topbar("Schede compilate", "", true) + `<main id="draftsMain"></main>`;
  document.getElementById("btnBack").onclick = () => go("home");
  const main = document.getElementById("draftsMain");

  if (!state.drafts.length) {
    main.appendChild(h(`<div class="empty">Nessuna scheda compilata.</div>`));
    return;
  }

  const esportabili = state.drafts.filter(canExport).length;
  const btnTutte = h(`<button class="btn block green" id="btnEsportaTutte" ${esportabili ? "" : "disabled"}>
    📤 Esporta tutte (${esportabili})
  </button>`);
  btnTutte.onclick = () => exportAllDrafts();
  main.appendChild(btnTutte);

  const sorted = [...state.drafts].sort((a, b) => (b.data_iso || "").localeCompare(a.data_iso || ""));
  for (const d of sorted) {
    const tipoLbl = `${d.tipo_intervento === "ORDINARIA" ? "Ordinaria" : "Straordinaria"} ${d.tipo_manut === "INTERNA" ? "Interna" : "Esterna"}`;
    const esitoPill = d.esito === "POSITIVO" ? `<span class="pill ok">POSITIVO</span>` : `<span class="pill neg">NEGATIVO</span>`;
    const el = h(`<div class="draft-item">
      <div class="t1">${esc(d.nome_imp || "(impianto non scelto)")}</div>
      <div class="t2">${esc(tipoLbl)} · ${esitoPill} · ${esc((d.operatore || "—"))} · ${d.controlli.length} controlli</div>
      <div class="actions">
        <button class="btn small" data-act="open">✏️ Apri</button>
        <button class="btn small green" data-act="export">📤 Esporta</button>
        <button class="btn small red" data-act="delete">🗑️</button>
      </div>
    </div>`);
    el.querySelector('[data-act="open"]').onclick = () => { state.editingId = d.id; go("editor"); };
    el.querySelector('[data-act="export"]').onclick = async () => {
      if (!canExport(d)) { toast("Completa impianto, operatore, titolo e controlli prima di esportare."); return; }
      const res = await exportDraftFile(d);
      if (res === "downloaded") toast("Pacchetto .mzip scaricato.");
    };
    el.querySelector('[data-act="delete"]').onclick = async () => {
      if (!confirm(`Eliminare la scheda «${d.nome_imp || "senza nome"}»?`)) return;
      await removeDraft(d.id);
      renderDrafts();
    };
    main.appendChild(el);
  }
}

// ---------------------------------------------------------------------------
// Schermata Manutenzioni ordinarie scadute (equivalente del tab "Ordinarie
// Interne" della pagina Lista Controllo del desktop): impianti con
// manutenzione ordinaria interna scaduta, raggruppati per tipologia
// (gruppi espandibili). Un impianto per cui esiste già una bozza ordinaria
// interna viene tolto dall'elenco (vedi haBozzaOrdInt).
// ---------------------------------------------------------------------------
function renderScadute() {
  const a = state.anagrafica;
  app.innerHTML = topbar("Manutenzioni ordinarie scadute", "", true) + `<main id="scaduteMain"></main>`;
  document.getElementById("btnBack").onclick = () => go("home");
  const main = document.getElementById("scaduteMain");

  const scadute = (a ? a.impianti : []).filter(
    (i) => i.scaduta_ord_int && !haBozzaOrdInt(i.nome));

  if (!scadute.length) {
    main.appendChild(h(`<div class="empty">✅ Nessun impianto con manutenzione ordinaria interna scaduta.</div>`));
    return;
  }

  const gruppi = {};
  for (const i of scadute) {
    const tip = i.tipologia.trim() || "— Senza tipologia —";
    (gruppi[tip] = gruppi[tip] || []).push(i);
  }

  main.appendChild(h(`<div class="card" style="background:transparent;border:none;padding:0;margin-bottom:10px">
    <b style="color:var(--red)">⚠ ${scadute.length} impianti con manutenzione ordinaria interna scaduta</b>
  </div>`));

  for (const tip of Object.keys(gruppi).sort((x, y) => x.toLowerCase().localeCompare(y.toLowerCase()))) {
    const isOpen = !!state.scaduteOpen[tip];
    const header = h(`<div class="card" style="padding:12px 14px;margin-bottom:6px;cursor:pointer;display:flex;align-items:center;gap:8px">
      <span>${isOpen ? "▾" : "▸"}</span>
      <b style="flex:1">🏷 ${esc(tip)}</b>
      <span class="count-badge">${gruppi[tip].length}</span>
    </div>`);
    header.onclick = () => { state.scaduteOpen[tip] = !isOpen; renderScadute(); };
    main.appendChild(header);

    if (!isOpen) continue;

    for (const i of gruppi[tip].sort((x, y) => x.nome.toLowerCase().localeCompare(y.nome.toLowerCase()))) {
      const det = [i.tipologia, i.costruttore && `Costr. ${i.costruttore}`, i.modello && `Mod. ${i.modello}`, i.matricola && `Matr. ${i.matricola}`]
        .filter(Boolean).join("  ·  ");
      const el = h(`<div class="draft-item">
        <div class="t1">${esc(i.nome)}</div>
        <div class="t2">${esc(det)}${i.scadenza_ord_int ? `  ·  Scaduta dal ${esc(i.scadenza_ord_int)}` : ""}</div>
        <div class="actions">
          <button class="btn small amber" data-act="apri">🔧 Apri Ord. Interne</button>
        </div>
      </div>`);
      el.querySelector('[data-act="apri"]').onclick = () => {
        const d = newDraft();
        d.nome_imp = i.nome;
        d.tipo_intervento = "ORDINARIA";
        d.tipo_manut = "INTERNA";
        applyTitoloAuto(d);
        loadVociPredefinite(d, a);
        applyDataAuto(d, a);
        state.drafts.push(d);
        state.editingId = d.id;
        touchDraft(d);
        go("editor");
      };
      main.appendChild(el);
    }
  }
}

// ---------------------------------------------------------------------------
// Schermata Editor scheda
// ---------------------------------------------------------------------------
function renderEditor() {
  const a = state.anagrafica;
  const d = state.drafts.find((x) => x.id === state.editingId);
  if (!a || !d) { go("home"); return; }

  const impianto = a.impianti.find((i) => i.nome === d.nome_imp) || null;
  const operatoriList = d.tipo_manut === "INTERNA" ? a.operatori : a.ditte;
  const impDet = impianto
    ? [impianto.tipologia, impianto.costruttore && `Costr. ${impianto.costruttore}`, impianto.matricola && `Matr. ${impianto.matricola}`]
        .filter(Boolean).join(" · ")
    : "";
  const subHeader = impDet ? `${d.nome_imp} — ${impDet}` : (d.nome_imp || "");

  app.innerHTML = topbar("Scheda manutenzione", subHeader, true) + `<main>
    <div class="card">
      <div class="row">
        <label>Impianto</label>
        <div class="combo">
          <input type="text" id="fImpiantoSearch" autocomplete="off"
                 placeholder="Cerca per nome, tipologia, costruttore, modello o matricola…"
                 value="${esc(d.nome_imp)}">
          <div class="combo-dropdown" id="impiantoDropdown" hidden></div>
        </div>
      </div>

      <div class="row">
        <label>Tipo intervento</label>
        <div class="seg" id="segTipoInt">
          <button data-val="ORDINARIA" class="${d.tipo_intervento === "ORDINARIA" ? "active" : ""}">Ordinaria</button>
          <button data-val="STRAORDINARIA" class="${d.tipo_intervento === "STRAORDINARIA" ? "active red-active" : ""}">Straordinaria</button>
        </div>
      </div>

      <div class="row">
        <label>Tipo manutenzione</label>
        <div class="seg" id="segTipoManut">
          <button data-val="INTERNA" class="${d.tipo_manut === "INTERNA" ? "active" : ""}">Interna</button>
          <button data-val="ESTERNA" class="${d.tipo_manut === "ESTERNA" ? "active" : ""}">Esterna</button>
        </div>
      </div>

      <div class="row">
        <label>Data manutenzione${d.tipo_intervento === "ORDINARIA" ? " (auto: data di scadenza)" : ""}</label>
        <input type="date" id="fData" value="${isoDateOnly(d.data_iso)}">
      </div>

      <div class="row">
        <label>${d.tipo_manut === "INTERNA" ? "Operatore" : "Ditta esterna"}</label>
        <input list="dlOperatori" id="fOperatore" value="${esc(d.operatore)}" placeholder="Scegli dall'elenco o digita un nome">
        <datalist id="dlOperatori">${operatoriList.map((o) => `<option value="${esc(o)}">`).join("")}</datalist>
      </div>

      <div class="row">
        <label>Titolo manutenzione (max 55) — <span id="titCount">${55 - d.titolo_manut.length}</span> rimanenti</label>
        <input type="text" id="fTitolo" maxlength="55" value="${esc(d.titolo_manut)}">
      </div>

      <div class="row">
        <label>Esito</label>
        <div class="seg" id="segEsito">
          <button data-val="POSITIVO" class="${d.esito === "POSITIVO" ? "active green-active" : ""}">Positivo</button>
          <button data-val="NEGATIVO" class="${d.esito === "NEGATIVO" ? "active red-active" : ""}">Negativo</button>
        </div>
      </div>

      <div class="row">
        <label>Note generali</label>
        <textarea id="fNote">${esc(d.commento_generale)}</textarea>
      </div>
    </div>

    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
        <h2 style="margin:0">Controlli (${d.controlli.length})</h2>
        <div style="display:flex;gap:6px">
          ${d.tipo_intervento === "ORDINARIA" ? `<button class="btn small outline" id="btnVoci" type="button">Voci predefinite</button>` : ""}
          <button class="btn small" id="btnAddCtrl" type="button">＋</button>
        </div>
      </div>
      <div id="ctrlList"></div>
    </div>

    <button class="btn block outline" id="btnSalvaBozza">💾 Salva bozza</button>
    <button class="btn block green" id="btnEsporta">📤 Esporta .mzip</button>
  </main>`;

  document.getElementById("btnBack").onclick = () => go("home");

  setupImpiantoCombo(d, a);

  document.getElementById("segTipoInt").querySelectorAll("button").forEach((b) => {
    b.onclick = () => {
      d.tipo_intervento = b.dataset.val;
      applyTitoloAuto(d);
      applyControlliAuto(d, a);
      applyDataAuto(d, a);
      touchDraft(d);
      renderEditor();
    };
  });
  document.getElementById("segTipoManut").querySelectorAll("button").forEach((b) => {
    b.onclick = () => {
      d.tipo_manut = b.dataset.val;
      d.operatore = "";
      applyTitoloAuto(d);
      applyControlliAuto(d, a);
      applyDataAuto(d, a);
      touchDraft(d);
      renderEditor();
    };
  });
  document.getElementById("segEsito").querySelectorAll("button").forEach((b) => {
    b.onclick = () => { d.esito = b.dataset.val; touchDraft(d); renderEditor(); };
  });

  document.getElementById("fData").onchange = (e) => {
    d.dataAuto = false;
    if (e.target.value) d.data_iso = `${e.target.value}T00:00:00`;
    touchDraft(d);
  };
  document.getElementById("fOperatore").oninput = (e) => { d.operatore = e.target.value; touchDraft(d); };
  document.getElementById("fTitolo").oninput = (e) => {
    d.titolo_manut = e.target.value.slice(0, 55);
    document.getElementById("titCount").textContent = 55 - d.titolo_manut.length;
    touchDraft(d);
  };
  document.getElementById("fNote").oninput = (e) => { d.commento_generale = e.target.value; touchDraft(d); };

  const btnVoci = document.getElementById("btnVoci");
  if (btnVoci) {
    btnVoci.onclick = () => {
      loadVociPredefinite(d, a);
      touchDraft(d);
      renderEditor();
    };
  }
  document.getElementById("btnAddCtrl").onclick = () => {
    d.controlli.push({ voce: "", ok: true, nonok: false, commento: "", foto: [] });
    touchDraft(d);
    renderEditor();
  };

  document.getElementById("btnSalvaBozza").onclick = () => {
    touchDraft(d);
    toast("Bozza salvata.");
    go("home");
  };
  document.getElementById("btnEsporta").onclick = async () => {
    if (!canExport(d)) {
      toast("Compila impianto, operatore/ditta, titolo e almeno un controllo.");
      return;
    }
    const res = await exportDraftFile(d);
    if (res === "downloaded") toast("Pacchetto .mzip esportato.");
  };

  renderControlli(d);
}

// ---------------------------------------------------------------------------
// Combobox ricercabile per l'impianto (filtra per nome, tipologia,
// costruttore, modello, matricola)
// ---------------------------------------------------------------------------
function impiantoMatches(impianto, query) {
  if (!query) return true;
  const q = query.toLowerCase();
  return [impianto.nome, impianto.tipologia, impianto.costruttore, impianto.modello, impianto.matricola]
    .some((v) => (v || "").toLowerCase().includes(q));
}

function impiantoSubtitle(impianto) {
  return [impianto.tipologia, impianto.costruttore, impianto.modello, impianto.matricola]
    .filter((v) => (v || "").trim())
    .join(" · ");
}

function setupImpiantoCombo(d, a) {
  const input = document.getElementById("fImpiantoSearch");
  const dropdown = document.getElementById("impiantoDropdown");
  let hiIndex = -1;
  let currentList = [];

  const selectImpianto = (impianto) => {
    d.nome_imp = impianto.nome;
    input.value = impianto.nome;
    closeDropdown();
    if (!d.controlli.length) loadVociPredefinite(d, a);
    applyDataAuto(d, a);
    touchDraft(d);
    renderEditor();
  };

  const openDropdown = (query) => {
    currentList = a.impianti.filter((i) => impiantoMatches(i, query));
    hiIndex = -1;
    if (!currentList.length) {
      dropdown.innerHTML = `<div class="combo-empty">Nessun impianto trovato.</div>`;
    } else {
      dropdown.innerHTML = currentList.map((i, idx) => `
        <div class="combo-option" data-idx="${idx}">
          <div class="n">${esc(i.nome)}</div>
          ${impiantoSubtitle(i) ? `<div class="d">${esc(impiantoSubtitle(i))}</div>` : ""}
        </div>`).join("");
      dropdown.querySelectorAll(".combo-option").forEach((el) => {
        el.onmousedown = (e) => { e.preventDefault(); selectImpianto(currentList[+el.dataset.idx]); };
      });
    }
    dropdown.hidden = false;
  };

  const closeDropdown = () => { dropdown.hidden = true; dropdown.innerHTML = ""; hiIndex = -1; };

  const highlight = (idx) => {
    const opts = dropdown.querySelectorAll(".combo-option");
    opts.forEach((el) => el.classList.remove("hi"));
    if (idx >= 0 && opts[idx]) {
      opts[idx].classList.add("hi");
      opts[idx].scrollIntoView({ block: "nearest" });
    }
    hiIndex = idx;
  };

  input.addEventListener("focus", () => openDropdown(input.value.trim() === d.nome_imp ? "" : input.value));
  input.addEventListener("input", () => openDropdown(input.value));
  input.addEventListener("blur", () => {
    setTimeout(() => {
      if (dropdown.hidden) return;
      // Testo libero senza corrispondenza esatta: ripristina l'ultima selezione valida
      if (input.value !== d.nome_imp) input.value = d.nome_imp || "";
      closeDropdown();
    }, 150);
  });
  input.addEventListener("keydown", (e) => {
    if (dropdown.hidden && (e.key === "ArrowDown" || e.key === "ArrowUp")) { openDropdown(input.value); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); highlight(Math.min(hiIndex + 1, currentList.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); highlight(Math.max(hiIndex - 1, 0)); }
    else if (e.key === "Enter") { e.preventDefault(); if (hiIndex >= 0 && currentList[hiIndex]) selectImpianto(currentList[hiIndex]); }
    else if (e.key === "Escape") { input.value = d.nome_imp || ""; closeDropdown(); }
  });
}

function loadVociPredefinite(d, a) {
  const voci = vociPer(a, d.nome_imp, d.tipo_intervento, d.tipo_manut);
  d.controlli = voci.map((v) => ({ voce: v, ok: true, nonok: false, commento: "", foto: [] }));
}

function renderControlli(d) {
  const list = document.getElementById("ctrlList");
  list.innerHTML = "";
  d.controlli.forEach((c, idx) => {
    const card = h(`<div class="ctrl-card">
      <div class="ctrl-top">
        <span class="idx">#${idx + 1}</span>
        <button class="icon-btn" data-act="del" title="Elimina controllo">🗑️</button>
      </div>
      <div class="row">
        <input type="text" placeholder="Voce di controllo" value="${esc(c.voce)}" data-f="voce">
      </div>
      <div class="seg" style="margin-bottom:8px">
        <button data-f="ok" class="${c.ok ? "active green-active" : ""}">OK</button>
        <button data-f="nonok" class="${c.nonok ? "active red-active" : ""}">NON OK</button>
      </div>
      <div class="row">
        <input type="text" placeholder="Nota" value="${esc(c.commento)}" data-f="commento">
      </div>
      <div class="thumbs" data-role="thumbs"></div>
      <label class="btn small outline" style="cursor:pointer;display:inline-flex">
        📷 Aggiungi foto
        <input type="file" accept="image/*" multiple style="display:none" data-f="foto">
      </label>
    </div>`);

    const thumbs = card.querySelector('[data-role="thumbs"]');
    c.foto.forEach((f, fi) => {
      const url = URL.createObjectURL(f.blob);
      const t = h(`<div class="thumb"><img src="${url}"><span class="x" data-fi="${fi}">✕</span></div>`);
      t.querySelector(".x").onclick = () => { c.foto.splice(fi, 1); touchDraft(d); renderControlli(d); };
      thumbs.appendChild(t);
    });

    card.querySelector('[data-f="voce"]').oninput = (e) => { c.voce = e.target.value; touchDraft(d); };
    card.querySelector('[data-f="commento"]').oninput = (e) => { c.commento = e.target.value; touchDraft(d); };
    card.querySelector('[data-f="ok"]').onclick = () => { c.ok = true; c.nonok = false; touchDraft(d); renderControlli(d); };
    card.querySelector('[data-f="nonok"]').onclick = () => { c.ok = false; c.nonok = true; touchDraft(d); renderControlli(d); };
    card.querySelector('[data-act="del"]').onclick = () => { d.controlli.splice(idx, 1); touchDraft(d); renderControlli(d); document.querySelector(".card h2").textContent = `Controlli (${d.controlli.length})`; };
    card.querySelector('[data-f="foto"]').onchange = async (e) => {
      const files = Array.from(e.target.files || []);
      for (const file of files) {
        const blob = await compressImage(file);
        const name = `IMG_${Date.now()}_${Math.floor(Math.random() * 1000)}.jpg`;
        c.foto.push({ name, blob });
      }
      touchDraft(d);
      renderControlli(d);
    };
    list.appendChild(card);
  });
}

// ---------------------------------------------------------------------------
// Avvio: carica i dati persistiti, registra il service worker (solo in
// contesto sicuro: https o localhost), poi disegna la prima schermata.
// ---------------------------------------------------------------------------
(async function init() {
  try {
    await dbInit();
    state.anagrafica = (await kvGet("anagrafica")) || null;
    state.drafts = (await draftsAll()) || [];
    state.persistOk = true;
  } catch (e) {
    console.error("Persistenza non disponibile:", e);
  }
  render();

  if ("serviceWorker" in navigator && window.isSecureContext) {
    navigator.serviceWorker.register("sw.js").catch(() => { /* offline cache non critica */ });
  }
})();
