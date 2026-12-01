// Controllo mensile dei documenti professionali (node scripts/controlla_documenti.mjs).
//
//  - Codice deontologico (FNOPI): cerca nella pagina FNOPI il PDF del testo vigente e ne confronta
//    indirizzo e impronta (SHA-256) con l'ultimo controllo.
//  - Raccomandazioni del Ministero della Salute: legge l'elenco delle raccomandazioni nella pagina
//    ministeriale e segnala quelle nuove o sparite.
//
// Non sostituisce nulla da solo: i testi normativi vanno riletti da una persona. Se qualcosa cambia
// (o se una fonte non si riesce a leggere) lo scrive in un riepilogo, che il workflow apre come Issue.
// Lo stato resta in data/documenti.json. Solo moduli standard di Node (fetch incluso).
//
// Opzioni: --serve  scrive "needed=true|false" (per le esecuzioni di recupero del 2 e 3 del mese).
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const radice = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PERCORSO = path.join(radice, "data/documenti.json");
const HEADERS = { "User-Agent": "Mozilla/5.0 (compatible; Nursing-Shot-Updater/1.0)" };
const MIN_RACCOMANDAZIONI = 5;      // un elenco sensato ne contiene molte di piu'
const MIN_BYTE_PDF = 50_000;        // un codice deontologico completo pesa ben oltre 50 KB

// ---------- funzioni pure (provate in scripts/test_documenti.mjs) ----------

/** Pagine di controllo anti-bot al posto del contenuto vero (il sito risponde 200 ma senza dati). */
export function eSchermataDiControllo(html) {
    return /Please Enable (JavaScript|Cookies)|Site verification|Just a moment|Attention Required|captcha/i.test(html);
}

function testoDi(html) {
    return html.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
}

function collegamenti(html, base) {
    const trovati = [];
    const re = /<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(html)) !== null) {
        try {
            trovati.push({ url: new URL(m[1].replace(/&amp;/g, "&"), base).href, testo: testoDi(m[2]) });
        } catch { /* indirizzo non valido: si ignora */ }
    }
    return trovati;
}

/** PDF del Codice deontologico italiano piu' recente: esclude traduzioni e codice ICN. */
export function trovaPdfCodice(html, base) {
    const candidati = collegamenti(html, base)
        .filter(({ url }) => /\.pdf(\?|#|$)/i.test(url))
        .filter(({ url, testo }) => /codice.?deontol/i.test(decodeURIComponent(url) + " " + testo))
        .filter(({ url }) => !/inglese|tedesco|english|german|icn|manifesto|covid/i.test(decodeURIComponent(url)))
        .map(({ url }) => ({ url, anno: Number((url.match(/(20\d\d)/g) || ["0"]).pop()) }));
    candidati.sort((a, b) => b.anno - a.anno);
    return candidati.length ? candidati[0].url : null;
}

/** Elenco delle raccomandazioni numerate: [{ numero, url }] senza doppioni, in ordine di numero. */
export function trovaRaccomandazioni(html, base) {
    const perNumero = new Map();
    for (const { url } of collegamenti(html, base)) {
        const m = url.match(/\/raccomandazione-n-(\d+)/i);
        if (m && !perNumero.has(Number(m[1]))) perNumero.set(Number(m[1]), url);
    }
    return [...perNumero.entries()].sort((a, b) => a[0] - b[0]).map(([numero, url]) => ({ numero, url }));
}

const adesso = () => new Date().toISOString().slice(0, 10);

/** Confronta due elenchi di numeri e dice cosa e' entrato e cosa e' uscito. */
export function differenze(prima, dopo) {
    const a = new Set(prima), b = new Set(dopo);
    return { nuove: [...b].filter((n) => !a.has(n)), sparite: [...a].filter((n) => !b.has(n)) };
}

// ---------- controlli (il recupero dei dati e' passato dall'esterno: cosi' si provano senza rete) ----------

/** fetcher: { testo(url) -> string, byte(url) -> Buffer }; lancia un errore se la pagina non e' leggibile. */
export async function controllaCodice(doc, fetcher) {
    const html = await fetcher.testo(doc.pagina);
    if (eSchermataDiControllo(html)) return { stato: "non_verificabile", dettaglio: "La pagina FNOPI mostra una schermata di controllo anti-bot invece del contenuto." };

    const pdfUrl = trovaPdfCodice(html, doc.pagina);
    if (!pdfUrl) return { stato: "non_verificabile", dettaglio: "Nella pagina FNOPI non trovo il PDF del codice: il formato della pagina potrebbe essere cambiato." };

    const byte = await fetcher.byte(pdfUrl);
    if (byte.length < MIN_BYTE_PDF || byte.subarray(0, 4).toString("latin1") !== "%PDF") {
        return { stato: "non_verificabile", dettaglio: `Il file scaricato da ${pdfUrl} non sembra un PDF valido (${byte.length} byte).` };
    }
    const sha256 = createHash("sha256").update(byte).digest("hex");

    if (!doc.sha256) return { stato: "primo_controllo", dettaglio: `Registrata la versione di riferimento: ${pdfUrl}`, aggiorna: { pdf_url: pdfUrl, sha256 } };
    if (pdfUrl !== doc.pdf_url || sha256 !== doc.sha256) {
        const motivo = pdfUrl !== doc.pdf_url ? `nuovo indirizzo del PDF (${doc.pdf_url} -> ${pdfUrl})` : "il file PDF all'indirizzo di prima e' diverso";
        return { stato: "aggiornato", dettaglio: `Il Codice deontologico e' cambiato: ${motivo}.`, aggiorna: { pdf_url: pdfUrl, sha256 } };
    }
    return { stato: "invariato", dettaglio: "Nessuna differenza." };
}

export async function controllaRaccomandazioni(doc, fetcher) {
    const html = await fetcher.testo(doc.pagina);
    if (eSchermataDiControllo(html)) {
        return { stato: "non_verificabile", dettaglio: "Il sito del Ministero mostra una schermata di controllo anti-bot (serve un browser): elenco non letto. Verifica a mano." };
    }
    const elenco = trovaRaccomandazioni(html, doc.pagina);
    if (elenco.length < MIN_RACCOMANDAZIONI) {
        return { stato: "non_verificabile", dettaglio: `Trovate solo ${elenco.length} raccomandazioni nella pagina: il formato potrebbe essere cambiato.` };
    }
    const numeri = elenco.map((r) => r.numero);
    if (!doc.elenco || doc.elenco.length === 0) return { stato: "primo_controllo", dettaglio: `Registrate ${numeri.length} raccomandazioni di riferimento.`, aggiorna: { elenco: numeri } };

    const { nuove, sparite } = differenze(doc.elenco, numeri);
    if (nuove.length || sparite.length) {
        const parti = [];
        if (nuove.length) parti.push(`nuove: n. ${nuove.join(", ")}`);
        if (sparite.length) parti.push(`non piu' in elenco: n. ${sparite.join(", ")}`);
        return { stato: "aggiornato", dettaglio: `Elenco delle raccomandazioni cambiato (${parti.join("; ")}). Le modifiche ai testi gia' pubblicati non vengono rilevate.`, aggiorna: { elenco: numeri } };
    }
    return { stato: "invariato", dettaglio: `Nessuna differenza (${numeri.length} raccomandazioni). Le modifiche ai testi gia' pubblicati non vengono rilevate.` };
}

const CONTROLLI = { codice: controllaCodice, raccomandazioni: controllaRaccomandazioni };

/** Esegue tutti i controlli e restituisce { dati, riepilogo, cambiato, attenzione }. */
export async function eseguiControlli(dati, fetcher, oggi = adesso()) {
    const righe = [];
    let cambiato = false, attenzione = false;
    for (const doc of dati.documenti) {
        let esito;
        try {
            esito = await CONTROLLI[doc.tipo](doc, fetcher);
        } catch (errore) {
            esito = { stato: "non_verificabile", dettaglio: `Errore di rete o di lettura: ${errore.message}` };
        }
        Object.assign(doc, esito.aggiorna || {});
        doc.stato = esito.stato;
        doc.dettaglio = esito.dettaglio;
        // La data del controllo avanza solo se la fonte e' stata davvero letta: altrimenti il test di freschezza lo segnala.
        if (esito.stato !== "non_verificabile") doc.ultimo_controllo = oggi;
        if (esito.stato === "aggiornato") { doc.ultimo_cambiamento = oggi; cambiato = true; }
        if (esito.stato === "aggiornato" || esito.stato === "non_verificabile") attenzione = true;
        const segno = { invariato: "OK", primo_controllo: "OK", aggiornato: "DA RIVEDERE", non_verificabile: "DA VERIFICARE A MANO" }[esito.stato];
        righe.push(`- **${doc.titolo}** (${doc.fonte}): ${segno}. ${esito.dettaglio}\n  Fonte: ${doc.pagina}`);
    }
    dati.last_run = oggi;
    return { dati, cambiato, attenzione, riepilogo: righe.join("\n") + "\n" };
}

// ---------- uso da riga di comando ----------

const rete = {
    async risposta(url) {
        let ultimo;
        for (let tentativo = 1; tentativo <= 3; tentativo++) {
            try {
                const r = await fetch(url, { headers: HEADERS, redirect: "follow", signal: AbortSignal.timeout(120_000) });
                if (!r.ok) throw new Error(`HTTP ${r.status}`);
                return r;
            } catch (errore) {
                ultimo = errore;
                console.log(`  tentativo ${tentativo}/3 fallito per ${url}: ${errore.message}`);
                await new Promise((ok) => setTimeout(ok, 5000 * tentativo));
            }
        }
        throw new Error(`impossibile scaricare ${url}: ${ultimo.message}`);
    },
    async testo(url) { return (await this.risposta(url)).text(); },
    async byte(url) { return Buffer.from(await (await this.risposta(url)).arrayBuffer()); },
};

function scriviOutput(nome, valore) {
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${nome}=${valore}\n`);
}

async function principale() {
    const dati = JSON.parse(readFileSync(PERCORSO, "utf-8"));

    if (process.argv.includes("--serve")) {
        // Recupero del 2 e 3 del mese: serve solo se il controllo del mese non e' ancora registrato.
        const soglia = adesso().slice(0, 7) + "-01";
        const serve = !dati.last_run || dati.last_run < soglia;
        console.log(serve ? `Ultimo controllo ${dati.last_run}: precedente al ${soglia}, eseguo il recupero.`
                          : `Ultimo controllo ${dati.last_run}: gia' registrato per questo mese, niente da fare.`);
        scriviOutput("needed", serve);
        return;
    }

    const { dati: nuovi, cambiato, attenzione, riepilogo } = await eseguiControlli(dati, rete);
    writeFileSync(PERCORSO, JSON.stringify(nuovi, null, 2) + "\n", "utf-8");
    const tmp = process.env.RUNNER_TEMP || "/tmp";
    writeFileSync(path.join(tmp, "controllo-documenti.md"), riepilogo, "utf-8");
    console.log(riepilogo);
    scriviOutput("changed", cambiato);
    scriviOutput("attenzione", attenzione);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    principale().catch((errore) => { console.error("ERRORE:", errore); process.exit(1); });
}
