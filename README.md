# Compila Schede — web app per smartphone

Versione definitiva per telefono dell'app "Compila Schede", complementare a
GestiManutenzione Pro (desktop). Cartella separata dal prototipo PC (`web/`).

## Cosa fa

- **Importa l'anagrafica** (ZIP esportato dal desktop, pagina Sync): impianti,
  operatori, ditte, voci di controllo e template.
- **Compila schede di manutenzione** (ordinarie/straordinarie, interne/esterne)
  con foto, voci di controllo automatiche e data proposta dalla scadenza.
- **Manutenzioni ordinarie scadute**: elenco per tipologia (gruppi espandibili)
  con apertura diretta della scheda precompilata.
- **Esporta pacchetti `.mzip`** da reimportare sul desktop (pagina Sync) —
  sul telefono usa il menu di condivisione nativo (mail, Drive, WhatsApp…).

## Differenze rispetto al prototipo `web/`

- **I dati restano salvati sul telefono** (IndexedDB): anagrafica e bozze,
  foto comprese, sopravvivono alla chiusura del browser.
- **Funziona offline** (service worker): dopo la prima apertura non serve rete.
- **Installabile** come app (PWA): dal browser "Aggiungi a schermata Home".
- Interfaccia ottimizzata per touch (pulsanti grandi, niente zoom sui campi).

## Come usarla sul telefono

Serve un normale server web statico che serva questa cartella. Opzioni:

1. **Hosting HTTPS** (consigliato per offline + installazione): una qualsiasi
   pagina statica (GitHub Pages, server aziendale…). Offline e "Aggiungi a
   schermata Home" richiedono HTTPS.
2. **Rete locale** (prova veloce): sul PC
   `python -m http.server 8533 --directory webapp`
   e dal telefono aprire `http://IP-DEL-PC:8533`. L'app funziona, ma senza
   HTTPS il browser non abilita la cache offline né l'installazione.

Nessuna build necessaria: sono solo file statici (HTML/CSS/JS), l'unica
dipendenza (JSZip) è inclusa in `vendor/`.

## Aggiornamenti

A ogni modifica di `app.js`/`db.js` aumentare il parametro `?v=N` in
`index.html`, la stessa versione in `ASSETS` dentro `sw.js`, e
`CACHE_VERSION` in `sw.js` (invalida la cache offline dei telefoni).
