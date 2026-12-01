// Prove del controllo mensile dei documenti (node scripts/test_documenti.mjs).
// Con --freschezza controlla invece che il controllo non sia stato saltato (usato dalla verifica del lunedi').
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
    eSchermataDiControllo, trovaPdfCodice, trovaRaccomandazioni, differenze,
    controllaCodice, controllaRaccomandazioni, eseguiControlli,
} from "./controlla_documenti.mjs";

const radice = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dati = JSON.parse(readFileSync(path.join(radice, "data/documenti.json"), "utf-8"));

if (process.argv.includes("--freschezza")) {
    const MAX_GIORNI = 40; // controllo il 1 del mese + recupero il 2 e 3: oltre 40 giorni = saltato
    let errori = 0;
    for (const doc of dati.documenti) {
        if (!doc.ultimo_controllo) { console.log(`- ${doc.titolo}: ancora nessun controllo registrato (parte con il primo avvio del workflow)`); continue; }
        const giorni = Math.floor((Date.now() - new Date(doc.ultimo_controllo + "T00:00:00Z").getTime()) / 86400000);
        if (Number.isNaN(giorni) || giorni > MAX_GIORNI) { console.error(`✗ ${doc.titolo}: ultimo controllo ${doc.ultimo_controllo} (${giorni} giorni, limite ${MAX_GIORNI})`); errori++; }
        else console.log(`✓ ${doc.titolo}: ultimo controllo ${doc.ultimo_controllo} (${giorni} giorni fa)`);
    }
    process.exit(errori ? 1 : 0);
}

const BASE = "https://www.fnopi.it/norme-e-codici/deontologia/";
const PAGINA_FNOPI = `
  <a href="/wp-content/uploads/2025/03/FNOPI_CodiceDeontol2025_web-2.pdf">Codice deontologico 2025</a>
  <a href="/wp-content/uploads/2025/06/FNOPI-Codice-Deontologico-2025-INGLESE.pdf">Codice deontologico 2025 inglese</a>
  <a href="/wp-content/uploads/2025/06/FNOPI-Codice-Deontologico-2025-TEDESCO.pdf">Codice deontologico 2025 tedesco</a>
  <a href="/archivio_news/pagine/181/codice%20deontologico%20ICN%202012.pdf">Codice ICN 2012</a>
  <a href="/wp-content/uploads/2020/04/MANIFESTO-DEONTOLOGICO-DEGLI-INFERMIERI-PER-LEMERGENZA-AL-TEMPO-DI-COVID-19.pdf">Manifesto COVID</a>`;
const PDF_URL = "https://www.fnopi.it/wp-content/uploads/2025/03/FNOPI_CodiceDeontol2025_web-2.pdf";

const pdfFinto = (contenuto) => Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.from(contenuto.repeat(60000))]);
const finto = (pagine, file = {}) => ({
    async testo(url) { if (!(url in pagine)) throw new Error("HTTP 404"); return pagine[url]; },
    async byte(url) { if (!(url in file)) throw new Error("HTTP 404"); return file[url]; },
});

// --- lettura delle pagine ---
assert.equal(trovaPdfCodice(PAGINA_FNOPI, BASE), PDF_URL, "sceglie il PDF italiano, non traduzioni, ICN o manifesto");
assert.equal(trovaPdfCodice("<a href='/x.html'>niente</a>", BASE), null);
assert.equal(trovaPdfCodice(PAGINA_FNOPI + `<a href="/wp-content/uploads/2027/01/FNOPI_CodiceDeontol2027.pdf">nuovo</a>`, BASE),
    "https://www.fnopi.it/wp-content/uploads/2027/01/FNOPI_CodiceDeontol2027.pdf", "con piu' edizioni vince la piu' recente");

const BASE_MIN = "https://www.salute.gov.it/new/it/tema/governo-clinico-e-sicurezza-delle-cure/raccomandazioni-del-ministero/";
const paginaMin = (numeri) => numeri.map((n) => `<a href="/new/it/pubblicazione/raccomandazione-n-${n}-titolo-${n}/">Raccomandazione n. ${n}</a>`).join("\n") + `<a href="/new/it/pubblicazione/raccomandazione-n-${numeri[0]}-titolo-${numeri[0]}/">doppione</a>`;
const R = [1, 2, 3, 4, 5, 6, 7];
assert.deepEqual(trovaRaccomandazioni(paginaMin(R), BASE_MIN).map((r) => r.numero), R, "numeri in ordine, senza doppioni");
assert.deepEqual(differenze([1, 2, 3], [2, 3, 4]), { nuove: [4], sparite: [1] });

assert.ok(eSchermataDiControllo("<h1>Please Enable JavaScript</h1>"));
assert.ok(eSchermataDiControllo("<title>Site verification</title>"));
assert.ok(!eSchermataDiControllo(PAGINA_FNOPI));

// --- Codice deontologico ---
const docCodice = () => ({ id: "c", titolo: "Codice", fonte: "FNOPI", tipo: "codice", pagina: BASE, pdf_url: PDF_URL, sha256: null });
const f1 = finto({ [BASE]: PAGINA_FNOPI }, { [PDF_URL]: pdfFinto("versione uno") });
let e = await controllaCodice(docCodice(), f1);
assert.equal(e.stato, "primo_controllo");
assert.ok(e.aggiorna.sha256);

const noto = { ...docCodice(), ...e.aggiorna };
assert.equal((await controllaCodice(noto, f1)).stato, "invariato");
assert.equal((await controllaCodice(noto, finto({ [BASE]: PAGINA_FNOPI }, { [PDF_URL]: pdfFinto("versione due") }))).stato, "aggiornato", "stesso indirizzo, file diverso");
const pagina2027 = PAGINA_FNOPI + `<a href="/wp-content/uploads/2027/01/FNOPI_CodiceDeontol2027.pdf">nuovo</a>`;
const url2027 = "https://www.fnopi.it/wp-content/uploads/2027/01/FNOPI_CodiceDeontol2027.pdf";
assert.equal((await controllaCodice(noto, finto({ [BASE]: pagina2027 }, { [url2027]: pdfFinto("edizione 2027") }))).stato, "aggiornato", "nuova edizione");
assert.equal((await controllaCodice(noto, finto({ [BASE]: "<h1>Please Enable JavaScript</h1>" }))).stato, "non_verificabile");
assert.equal((await controllaCodice(noto, finto({ [BASE]: "<p>nessun link</p>" }))).stato, "non_verificabile");
assert.equal((await controllaCodice(noto, finto({ [BASE]: PAGINA_FNOPI }, { [PDF_URL]: Buffer.from("<html>errore</html>") }))).stato, "non_verificabile", "un file che non e' un PDF non vale come controllo");

// --- Raccomandazioni ministeriali ---
const docMin = (elenco = []) => ({ id: "m", titolo: "Racc.", fonte: "Ministero", tipo: "raccomandazioni", pagina: BASE_MIN, elenco });
const fm = (numeri) => finto({ [BASE_MIN]: paginaMin(numeri) });
e = await controllaRaccomandazioni(docMin(), fm(R));
assert.equal(e.stato, "primo_controllo");
assert.deepEqual(e.aggiorna.elenco, R);
assert.equal((await controllaRaccomandazioni(docMin(R), fm(R))).stato, "invariato");
e = await controllaRaccomandazioni(docMin(R), fm([...R, 8]));
assert.equal(e.stato, "aggiornato");
assert.match(e.dettaglio, /nuove: n\. 8/);
assert.equal((await controllaRaccomandazioni(docMin(R), finto({ [BASE_MIN]: "<title>Site verification</title><p>Please Enable Cookies</p>" }))).stato, "non_verificabile");
assert.equal((await controllaRaccomandazioni(docMin(R), fm([1, 2]))).stato, "non_verificabile", "elenco troppo corto: la pagina e' cambiata");

// --- insieme: la data del controllo avanza solo se la fonte e' stata letta ---
const insieme = {
    last_run: null,
    documenti: [
        { ...docCodice(), ultimo_controllo: "2026-01-01" },
        { ...docMin(R), ultimo_controllo: "2026-01-01" },
    ],
};
const esito = await eseguiControlli(insieme, finto({ [BASE]: PAGINA_FNOPI, [BASE_MIN]: "<p>Please Enable JavaScript</p>" }, { [PDF_URL]: pdfFinto("x") }), "2026-12-01");
assert.equal(esito.dati.documenti[0].ultimo_controllo, "2026-12-01", "fonte letta: data aggiornata");
assert.equal(esito.dati.documenti[1].ultimo_controllo, "2026-01-01", "fonte non letta: la data resta quella vecchia");
assert.equal(esito.dati.last_run, "2026-12-01");
assert.equal(esito.attenzione, true);
assert.match(esito.riepilogo, /DA VERIFICARE A MANO/);
const errRete = await eseguiControlli({ documenti: [docMin(R)] }, finto({}), "2026-12-01");
assert.equal(errRete.dati.documenti[0].stato, "non_verificabile", "un errore di rete non fa crollare lo script");

// --- struttura del file di stato ---
assert.ok(Array.isArray(dati.documenti) && dati.documenti.length >= 2);
for (const doc of dati.documenti) {
    for (const chiave of ["id", "titolo", "fonte", "tipo", "pagina", "stato"]) assert.ok(doc[chiave], `data/documenti.json: manca "${chiave}" in ${doc.id}`);
    assert.ok(["codice", "raccomandazioni"].includes(doc.tipo), `tipo sconosciuto: ${doc.tipo}`);
    assert.match(doc.pagina, /^https:\/\//);
}

// --- categoria "Documentazione" nell'app ---
const leggi = (p) => readFileSync(path.join(radice, p), "utf-8");
const categorie = JSON.parse(leggi("data/categories.json"));
assert.ok(categorie.some((c) => c.id === "documentazione" && c.title === "Documentazione"), "categories.json: manca la categoria Documentazione");

const documentazione = JSON.parse(leggi("data/documentazione.json"));
assert.equal(documentazione.id, "documentazione");
const voci = documentazione.sections.flatMap((s) => s.items);
const idVoci = voci.map((v) => v.id);
assert.equal(new Set(idVoci).size, idVoci.length, "id duplicati in documentazione.json");
const idDocumenti = dati.documenti.map((d) => d.id);
for (const voce of voci) {
    assert.ok(voce.title && Array.isArray(voce.blocks), `voce senza titolo o blocchi: ${voce.id}`);
    for (const blocco of voce.blocks) {
        if (blocco.type === "link") assert.match(blocco.url, /^https:\/\//, `link non https in ${voce.id}`);
        if (blocco.type === "documento-stato") assert.ok(idDocumenti.includes(blocco.docId), `docId sconosciuto in data/documenti.json: ${blocco.docId}`);
    }
}
const sw = leggi("service-worker.js");
for (const file of ["./data/documentazione.json", "./data/documenti.json"]) assert.ok(sw.includes(`"${file}"`), `service-worker.js non mette in cache ${file}`);

// Prova di disegno: i nuovi blocchi producono il codice atteso (schede.js e' uno script classico con funzioni globali).
import vm from "node:vm";
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ambiente = { window: { location: { search: "", href: "http://x/" } }, document: { getElementById: () => null }, escapeHtml: esc, escapeAttribute: esc, console };
vm.createContext(ambiente);
vm.runInContext(leggi("app/schede.js"), ambiente);
const disegna = (b) => vm.runInContext("renderContentBlock", ambiente)(b);
const html = disegna({ type: "link", title: "Apri <PDF>", content: "FNOPI", url: "https://www.fnopi.it/x.pdf" });
assert.match(html, /href="https:\/\/www\.fnopi\.it\/x\.pdf"/);
assert.match(html, /rel="noopener noreferrer"/);
assert.match(html, /Apri &lt;PDF&gt;/, "il titolo viene protetto");
assert.equal(disegna({ type: "link", title: "x", url: "javascript:alert(1)" }), "", "indirizzi non https scartati");
assert.match(disegna({ type: "documento-stato", docId: "codice-deontologico" }), /data-doc-status="codice-deontologico"/);

console.log("✓ Controllo documenti: tutte le prove superate");
