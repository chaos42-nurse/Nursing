// Prove del controllo mensile dei documenti (node scripts/test_documenti.mjs).
// Con --freschezza controlla invece che il controllo non sia stato saltato (usato dalla verifica del lunedi').
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import {
    eSchermataDiControllo, trovaPdfCodice, trovaRaccomandazioni, trovaPdfRaccomandazione, puliziaTesto, differenze,
    controllaCodice, controllaRaccomandazioni, eseguiControlli,
} from "./controlla_documenti.mjs";

const radice = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const leggi = (p) => readFileSync(path.join(radice, p), "utf-8");
const dati = JSON.parse(leggi("data/documenti.json"));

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

// ---------- materiale di prova ----------

const BASE = "https://www.fnopi.it/norme-e-codici/deontologia/";
const PAGINA_FNOPI = `
  <a href="/wp-content/uploads/2025/03/FNOPI_CodiceDeontol2025_web-2.pdf">Codice deontologico 2025</a>
  <a href="/wp-content/uploads/2025/06/FNOPI-Codice-Deontologico-2025-INGLESE.pdf">Codice deontologico 2025 inglese</a>
  <a href="/wp-content/uploads/2025/06/FNOPI-Codice-Deontologico-2025-TEDESCO.pdf">Codice deontologico 2025 tedesco</a>
  <a href="/archivio_news/pagine/181/codice%20deontologico%20ICN%202012.pdf">Codice ICN 2012</a>
  <a href="/wp-content/uploads/2020/04/MANIFESTO-DEONTOLOGICO-DEGLI-INFERMIERI-PER-LEMERGENZA-AL-TEMPO-DI-COVID-19.pdf">Manifesto COVID</a>`;
const PDF_URL = "https://www.fnopi.it/wp-content/uploads/2025/03/FNOPI_CodiceDeontol2025_web-2.pdf";

const pdfFinto = (contenuto, ripeti = 60000) => Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.from(contenuto.repeat(ripeti))]);
const finto = (pagine, file = {}) => ({
    async testo(url) { if (!(url in pagine)) throw new Error("HTTP 404"); return pagine[url]; },
    async byte(url) { if (!(url in file)) throw new Error("HTTP 404"); return file[url]; },
});
const unisci = (...f) => ({ pagine: Object.assign({}, ...f.map((x) => x.pagine)), file: Object.assign({}, ...f.map((x) => x.file)) });
const comeFetcher = ({ pagine, file }) => finto(pagine, file);

/** Archivio in memoria: tiene i file salvati e ricorda cosa e' stato scritto. */
const nuovoArchivio = (testoPdf = () => "Paragrafo di prova numero uno. ".repeat(30)) => {
    const file = new Map(), salvataggi = [];
    return {
        file, salvataggi,
        esiste: (p) => file.has(p),
        salva(p, b) { file.set(p, b); salvataggi.push(p); },
        salvaTesto(p, t) { file.set(p, t); salvataggi.push(p); },
        testoDaPdf: (p) => testoPdf(p),
    };
};

const BASE_MIN = "https://www.salute.gov.it/new/it/tema/governo-clinico-e-sicurezza-delle-cure/raccomandazioni-del-ministero/";
const urlRacc = (n) => `https://www.salute.gov.it/new/it/pubblicazione/raccomandazione-n-${n}-titolo-${n}/`;
const pdfRacc = (n) => `https://www.salute.gov.it/imgs/C_17_pubblicazioni_${n}_allegato.pdf`;
const paginaMin = (numeri) => numeri.map((n) => `<a href="/new/it/pubblicazione/raccomandazione-n-${n}-titolo-${n}/">Raccomandazione n. ${n} - Titolo ${n}</a>`).join("\n")
    + `<a href="/new/it/pubblicazione/raccomandazione-n-${numeri[0]}-titolo-${numeri[0]}/">doppione</a>`;
/** Pagina elenco + pagina e PDF di ogni raccomandazione; "guasti" sono quelle che non si scaricano. */
const ministero = (numeri, versione = "a", guasti = []) => {
    const pagine = { [BASE_MIN]: paginaMin(numeri) }, file = {};
    for (const n of numeri) {
        if (guasti.includes(n)) continue;
        pagine[urlRacc(n)] = `<p>Testo</p><a href="/imgs/C_17_pubblicazioni_${n}_allegato.pdf">Scarica l'allegato</a>`;
        file[pdfRacc(n)] = pdfFinto(`racc ${n} ${versione} `, 1000);
    }
    return { pagine, file };
};
const R = [1, 2, 3, 4, 5, 6, 7];

// ---------- lettura delle pagine ----------

assert.equal(trovaPdfCodice(PAGINA_FNOPI, BASE), PDF_URL, "sceglie il PDF italiano, non traduzioni, ICN o manifesto");
assert.equal(trovaPdfCodice("<a href='/x.html'>niente</a>", BASE), null);
assert.equal(trovaPdfCodice(PAGINA_FNOPI + `<a href="/wp-content/uploads/2027/01/FNOPI_CodiceDeontol2027.pdf">nuovo</a>`, BASE),
    "https://www.fnopi.it/wp-content/uploads/2027/01/FNOPI_CodiceDeontol2027.pdf", "con piu' edizioni vince la piu' recente");

const elenco = trovaRaccomandazioni(paginaMin(R), BASE_MIN);
assert.deepEqual(elenco.map((r) => r.numero), R, "numeri in ordine, senza doppioni");
assert.equal(elenco[0].titolo, "Raccomandazione n. 1 - Titolo 1", "il titolo e' il testo piu' lungo del collegamento");
assert.equal(trovaPdfRaccomandazione(`<a href="/a.pdf">altro</a><a href="/imgs/x_allegato.pdf">file</a>`, BASE_MIN), "https://www.salute.gov.it/imgs/x_allegato.pdf", "preferisce l'allegato");
assert.equal(trovaPdfRaccomandazione("<p>nessun pdf</p>", BASE_MIN), null);
assert.deepEqual(differenze([1, 2, 3], [2, 3, 4]), { nuove: [4], sparite: [1] });
assert.equal(puliziaTesto("a  \r\n\r\n\r\n\r\nb\f"), "a\n\nb\n");

assert.ok(eSchermataDiControllo("<h1>Please Enable JavaScript</h1>"));
assert.ok(eSchermataDiControllo("<title>Site verification</title>"));
assert.ok(!eSchermataDiControllo(PAGINA_FNOPI));

// ---------- Codice deontologico ----------

const docCodice = () => ({ id: "c", titolo: "Codice", fonte: "FNOPI", tipo: "codice", pagina: BASE, pdf_url: PDF_URL, sha256: null, file: null, testo: null });
const fnopi = (contenuto) => finto({ [BASE]: PAGINA_FNOPI }, { [PDF_URL]: pdfFinto(contenuto) });

let arc = nuovoArchivio();
let e = await controllaCodice(docCodice(), fnopi("versione uno"), arc);
assert.equal(e.stato, "primo_controllo");
assert.ok(e.aggiorna.sha256);
assert.equal(e.aggiorna.file, "data/documenti/codice-deontologico.pdf");
assert.equal(e.aggiorna.testo, "data/documenti/codice-deontologico.txt");
assert.ok(arc.file.has("data/documenti/codice-deontologico.pdf") && arc.file.has("data/documenti/codice-deontologico.txt"), "salvati PDF e testo");

const noto = { ...docCodice(), ...e.aggiorna };
const prima = arc.salvataggi.length;
assert.equal((await controllaCodice(noto, fnopi("versione uno"), arc)).stato, "invariato");
assert.equal(arc.salvataggi.length, prima, "se non cambia nulla non si riscrive nulla");

e = await controllaCodice(noto, fnopi("versione uno"), nuovoArchivio());
assert.equal(e.stato, "invariato");
assert.match(e.dettaglio, /copia per l'uso offline/, "file assente dal repository: viene salvato di nuovo");
assert.ok(e.aggiorna.file);

e = await controllaCodice(noto, fnopi("versione due"), arc);
assert.equal(e.stato, "aggiornato", "stesso indirizzo, file diverso");
assert.ok(arc.salvataggi.length > prima, "la nuova versione sostituisce la copia");

const pagina2027 = PAGINA_FNOPI + `<a href="/wp-content/uploads/2027/01/FNOPI_CodiceDeontol2027.pdf">nuovo</a>`;
const url2027 = "https://www.fnopi.it/wp-content/uploads/2027/01/FNOPI_CodiceDeontol2027.pdf";
assert.equal((await controllaCodice(noto, finto({ [BASE]: pagina2027 }, { [url2027]: pdfFinto("edizione 2027") }), nuovoArchivio())).stato, "aggiornato", "nuova edizione");

e = await controllaCodice(docCodice(), fnopi("senza testo"), nuovoArchivio(() => null));
assert.equal(e.aggiorna.testo, null, "PDF senza testo ricavabile: resta solo il PDF");
assert.match(e.dettaglio, /resta solo il PDF/);

const fallbackArchivio = nuovoArchivio();
const fallback = await controllaCodice(docCodice(), finto({ [BASE]: "<h1>Please Enable JavaScript</h1>" }, { [PDF_URL]: pdfFinto("versione raggiunta tramite URL noto") }), fallbackArchivio);
assert.equal(fallback.stato, "primo_controllo", "se FNOPI blocca la pagina, usa l'URL PDF ufficiale gia' registrato");
assert.ok(fallback.aggiorna.file && fallbackArchivio.file.has(fallback.aggiorna.file), "il PDF resta disponibile anche se la pagina FNOPI e' anti-bot");
assert.equal((await controllaCodice(noto, finto({ [BASE]: "<p>nessun link</p>" }, { [PDF_URL]: pdfFinto("fallback senza link") }), nuovoArchivio())).stato, "aggiornato", "se il markup cambia, verifica comunque l'ultimo PDF noto");
assert.equal((await controllaCodice(noto, finto({ [BASE]: PAGINA_FNOPI }, { [PDF_URL]: Buffer.from("<html>errore</html>") }), arc)).stato, "non_verificabile", "un file che non e' un PDF non vale come controllo");

// ---------- Raccomandazioni ministeriali ----------

const docMin = (aggiunte = {}) => ({ id: "m", titolo: "Racc.", fonte: "Ministero", tipo: "raccomandazioni", pagina: BASE_MIN, elenco: [], voci: [], ...aggiunte });

arc = nuovoArchivio();
e = await controllaRaccomandazioni(docMin(), comeFetcher(ministero(R)), arc);
assert.equal(e.stato, "primo_controllo");
assert.deepEqual(e.aggiorna.elenco, R);
assert.equal(e.aggiorna.voci.length, 7);
assert.equal(e.aggiorna.voci[0].file, "data/documenti/raccomandazioni/raccomandazione-01.pdf");
assert.equal(e.aggiorna.voci[0].testo, "data/documenti/raccomandazioni/raccomandazione-01.txt");
assert.equal(e.aggiorna.voci[0].titolo, "Raccomandazione n. 1 - Titolo 1");
assert.ok(R.every((n) => arc.file.has(`data/documenti/raccomandazioni/raccomandazione-0${n}.pdf`)), "tutti i PDF salvati");

const notoMin = docMin(e.aggiorna);
const salvati = arc.salvataggi.length;
e = await controllaRaccomandazioni(notoMin, comeFetcher(ministero(R)), arc);
assert.equal(e.stato, "invariato");
assert.equal(arc.salvataggi.length, salvati, "nessuna scrittura se i PDF sono uguali");

e = await controllaRaccomandazioni(notoMin, comeFetcher(ministero(R, "b")), arc);
assert.equal(e.stato, "aggiornato", "stesso elenco ma testi cambiati");
assert.match(e.dettaglio, /testo modificato: n\. 1, 2, 3, 4, 5, 6, 7/);

e = await controllaRaccomandazioni(notoMin, comeFetcher(ministero([...R, 8])), arc);
assert.equal(e.stato, "aggiornato");
assert.match(e.dettaglio, /nuove: n\. 8/);

e = await controllaRaccomandazioni(notoMin, comeFetcher(ministero(R, "a", [3])), arc);
assert.equal(e.stato, "non_verificabile", "una raccomandazione non scaricata = controllo incompleto");
assert.equal(e.parziale, true);
assert.match(e.dettaglio, /Non scaricate: n\. 3/);
assert.equal(e.aggiorna.voci.length, 7, "l'ultima copia buona della raccomandazione mancante resta");

e = await controllaRaccomandazioni(docMin(), comeFetcher(ministero(R, "a", [3])), nuovoArchivio());
assert.equal(e.aggiorna.voci.length, 6, "al primo controllo si tengono quelle scaricate");
assert.equal(e.stato, "non_verificabile");

e = await controllaRaccomandazioni(notoMin, comeFetcher(ministero(R)), nuovoArchivio());
assert.equal(e.stato, "invariato");
assert.ok(e.aggiorna.voci.every((v) => v.file), "file assenti dal repository: scaricati di nuovo");

assert.equal((await controllaRaccomandazioni(notoMin, finto({ [BASE_MIN]: "<title>Site verification</title><p>Please Enable Cookies</p>" }), arc)).stato, "non_verificabile");
assert.equal((await controllaRaccomandazioni(notoMin, comeFetcher(ministero([1, 2])), arc)).stato, "non_verificabile", "elenco troppo corto: la pagina e' cambiata");

// ---------- insieme: la data del controllo avanza solo se la fonte e' stata letta per intero ----------

const completo = unisci({ pagine: { [BASE]: PAGINA_FNOPI }, file: { [PDF_URL]: pdfFinto("x") } }, { pagine: { [BASE_MIN]: "<p>Please Enable JavaScript</p>" }, file: {} });
const insieme = { last_run: null, documenti: [{ ...docCodice(), ultimo_controllo: "2026-01-01" }, { ...docMin(notoMin), ultimo_controllo: "2026-01-01" }] };
const esito = await eseguiControlli(insieme, comeFetcher(completo), "2026-12-01", nuovoArchivio());
assert.equal(esito.dati.documenti[0].ultimo_controllo, "2026-12-01", "fonte letta: data aggiornata");
assert.equal(esito.dati.documenti[1].ultimo_controllo, "2026-01-01", "fonte non letta: la data resta quella vecchia");
assert.equal(esito.dati.last_run, "2026-12-01");
assert.equal(esito.attenzione, true);
assert.match(esito.riepilogo, /DA VERIFICARE A MANO/);

const parziale = await eseguiControlli({ documenti: [docMin(notoMin)] }, comeFetcher(ministero(R, "a", [3])), "2026-12-01", nuovoArchivio());
assert.equal(parziale.dati.documenti[0].ultimo_controllo, undefined, "controllo parziale: la data non avanza");
assert.equal(parziale.attenzione, true);

const errRete = await eseguiControlli({ documenti: [docMin(notoMin)] }, finto({}), "2026-12-01");
assert.equal(errRete.dati.documenti[0].stato, "non_verificabile", "un errore di rete non fa crollare lo script");

// ---------- struttura del file di stato ----------

assert.ok(Array.isArray(dati.documenti) && dati.documenti.length >= 2);
for (const doc of dati.documenti) {
    for (const chiave of ["id", "titolo", "fonte", "tipo", "pagina", "stato"]) assert.ok(doc[chiave], `data/documenti.json: manca "${chiave}" in ${doc.id}`);
    assert.ok(["codice", "raccomandazioni"].includes(doc.tipo), `tipo sconosciuto: ${doc.tipo}`);
    assert.match(doc.pagina, /^https:\/\//);
}

// ---------- categoria "Documentazione" nell'app ----------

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
        if (blocco.type === "documento-stato" || blocco.type === "documento-file") assert.ok(idDocumenti.includes(blocco.docId), `docId sconosciuto in data/documenti.json: ${blocco.docId}`);
    }
    // Ogni voce ha un lettore: quello dei documenti ufficiali oppure la raccolta personale dell'utente.
    assert.ok(voce.blocks.some((b) => b.type === "documento-file" || b.type === "documenti-personali"), `${voce.id}: manca il lettore (documento-file o documenti-personali)`);
}

// Struttura: "Documentazione interna" (PDF dell'utente) e "Documentazione nazionale" (con segnalini, senza sottocartelle).
const sezioni = Object.fromEntries(documentazione.sections.map((s) => [s.title, s.items.map((v) => v.id)]));
assert.deepEqual(Object.keys(sezioni).sort(), ["Documentazione interna", "Documentazione nazionale"], "le sezioni devono essere solo queste due");
assert.deepEqual(sezioni["Documentazione interna"], ["protocolli-linee-guida"]);
assert.deepEqual(sezioni["Documentazione nazionale"], ["codice-deontologico", "raccomandazioni-ministero"]);
for (const voce of voci) {
    if (voce.tags !== undefined) {
        assert.ok(Array.isArray(voce.tags) && voce.tags.every((t) => typeof t === "string" && t.trim()), `${voce.id}: i segnalini devono essere testi non vuoti`);
    }
    assert.ok(!("sections" in voce) && !("items" in voce), `${voce.id}: niente sottocartelle, solo segnalini`);
}
const perId = Object.fromEntries(voci.map((v) => [v.id, v]));
assert.deepEqual(perId["codice-deontologico"].tags, ["Deontologia"]);
assert.deepEqual(perId["raccomandazioni-ministero"].tags, ["Sicurezza delle cure"]);
assert.ok(perId["protocolli-linee-guida"].blocks.some((b) => b.type === "documenti-personali"));
assert.ok(perId["protocolli-linee-guida"].blocks.some((b) => b.type === "warning" && /dati di pazienti/i.test(b.content)), "avviso sui dati dei pazienti");

const sw = leggi("service-worker.js");
for (const file of ["./data/documentazione.json", "./data/documenti.json"]) assert.ok(sw.includes(`"${file}"`), `service-worker.js non mette in cache ${file}`);
assert.match(sw, /name !== DOCUMENTS_CACHE/, "service-worker.js: la cache dei documenti non deve essere cancellata agli aggiornamenti");

// Prova di disegno: schede.js e' uno script classico con funzioni globali.
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ambiente = { window: { location: { search: "", href: "http://x/" } }, document: { getElementById: () => null }, escapeHtml: esc, escapeAttribute: esc, console };
vm.createContext(ambiente);
vm.runInContext(leggi("app/schede.js"), ambiente);
const dalloScript = (nome) => vm.runInContext(nome, ambiente);
const disegna = dalloScript("renderContentBlock");

const html = disegna({ type: "link", title: "Apri <PDF>", content: "FNOPI", url: "https://www.fnopi.it/x.pdf" });
assert.match(html, /href="https:\/\/www\.fnopi\.it\/x\.pdf"/);
assert.match(html, /rel="noopener noreferrer"/);
assert.match(html, /Apri &lt;PDF&gt;/, "il titolo viene protetto");
assert.equal(disegna({ type: "link", title: "x", url: "javascript:alert(1)" }), "", "indirizzi non https scartati");
assert.match(disegna({ type: "documento-stato", docId: "codice-deontologico" }), /data-doc-status="codice-deontologico"/);
assert.match(disegna({ type: "documento-file", docId: "codice-deontologico" }), /data-doc-files="codice-deontologico"/);

const paragrafi = dalloScript("splitDocumentParagraphs");
assert.deepEqual([...paragrafi("Prima riga\ncontinua qui\n\nSecondo paragrafo\n\n\n\nTerzo")], ["Prima riga continua qui", "Secondo paragrafo", "Terzo"], "gli a capo singoli del PDF si uniscono");
assert.deepEqual([...paragrafi("")], []);
const evidenzia = dalloScript("highlightDocumentText");
assert.equal(evidenzia("Dovere di cura", "cura"), "Dovere di <mark>cura</mark>");
assert.equal(evidenzia("a <b>x</b> a", "a"), "<mark>a</mark> &lt;b&gt;x&lt;/b&gt; <mark>a</mark>", "il testo e' protetto anche con l'evidenziazione");
const elencoFile = dalloScript("listDocumentFiles")([
    { file: "data/documenti/c.pdf", testo: "data/documenti/c.txt", sha256: "aa" },
    { voci: [{ file: "data/documenti/raccomandazioni/r1.pdf", testo: null, sha256: "bb" }] },
    { file: null, testo: null },
]);
assert.deepEqual(JSON.parse(JSON.stringify(elencoFile)), [
    { path: "data/documenti/c.pdf", sha: "aa" }, { path: "data/documenti/c.txt", sha: "aa" },
    { path: "data/documenti/raccomandazioni/r1.pdf", sha: "bb" },
], "elenco dei file da tenere offline");

assert.match(disegna({ type: "documenti-personali" }), /data-personal-docs/);

// ---------- raccolta personale di PDF (js/documenti-personali.js) ----------

const ambientePd = { window: {}, console };
ambientePd.window = ambientePd; // come nel browser: window e' l'oggetto globale
vm.createContext(ambientePd);
vm.runInContext(leggi("js/documenti-personali.js"), ambientePd);
const T = ambientePd.PersonalDocuments._test;

assert.equal(T.titleFromFileName("Protocollo_CVC  2025.PDF"), "Protocollo CVC 2025");
assert.equal(T.titleFromFileName("senza-estensione"), "senza-estensione");
assert.equal(T.cleanTitle("  troppi   spazi \n qui "), "troppi spazi qui");
assert.equal(T.cleanTitle("x".repeat(300)).length, 120, "titolo limitato a 120 caratteri");
assert.ok(T.isPdfName({ name: "a.PDF", type: "" }) && T.isPdfName({ name: "scan", type: "application/pdf" }));
assert.ok(!T.isPdfName({ name: "foto.jpg", type: "image/jpeg" }) && !T.isPdfName(null));
assert.ok(T.hasPdfHeader(Buffer.from("%PDF-1.7\n...")), "intestazione PDF riconosciuta");
assert.ok(T.hasPdfHeader(Buffer.from("\u0000\u0000junk%PDF-1.4")), "l'intestazione puo' non essere al primo byte");
assert.ok(!T.hasPdfHeader(Buffer.from("<html>pagina d'errore</html>")), "un file rinominato .pdf viene scartato");
assert.equal(T.formatBytes(2048), "2 KB");
assert.equal(T.formatBytes(5 * 1024 * 1024), "5.0 MB");
assert.equal(T.kindLabel("linea-guida"), "Linea guida");

const docs = [
    { id: "1", title: "Gestione CVC", name: "cvc.pdf", kind: "protocollo" },
    { id: "2", title: "Prevenzione cadute", name: "LG_cadute.pdf", kind: "linea-guida" },
    { id: "3", title: "Àlgoritmo sepsi", name: "sepsi.pdf", kind: "protocollo" },
];
const idDi = (lista) => lista.map((d) => d.id).join(",");
assert.equal(T.filterDocuments(docs, "", "tutti").length, 3, "senza filtri: tutti");
assert.equal(idDi(T.filterDocuments(docs, "", "tutti")), "3,1,2", "ordinati per titolo, ignorando gli accenti");
assert.equal(idDi(T.filterDocuments(docs, "algoritmo", "tutti")), "3", "la ricerca ignora maiuscole e accenti");
assert.equal(idDi(T.filterDocuments(docs, "lg_cad", "tutti")), "2", "cerca anche nel nome del file");
assert.equal(idDi(T.filterDocuments(docs, "", "protocollo")), "3,1", "filtro per tipo");
assert.equal(T.filterDocuments(docs, "zzz", "tutti").length, 0);

console.log("✓ Controllo documenti: tutte le prove superate");
