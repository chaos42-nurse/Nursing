// Controllo mensile dei documenti professionali (node scripts/controlla_documenti.mjs).
//
//  - Codice deontologico (FNOPI): cerca nella pagina FNOPI il PDF del testo vigente, ne confronta
//    indirizzo e impronta (SHA-256) con l'ultimo controllo e lo salva in data/documenti/.
//  - Raccomandazioni del Ministero della Salute: legge l'elenco nella pagina ministeriale, scarica il PDF
//    di ogni raccomandazione, segnala quelle nuove, sparite o modificate.
//
// Di ogni PDF si ricava anche il testo (pdftotext), cosi' l'app lo mostra senza connessione.
// Niente viene sostituito "alla cieca": se qualcosa cambia (o una fonte non si riesce a leggere) il
// riepilogo diventa una Issue e una persona rilegge il documento.
// Lo stato resta in data/documenti.json. Solo moduli standard di Node (fetch incluso) + pdftotext.
//
// Opzioni: --serve  scrive "needed=true|false" (per le esecuzioni di recupero del 2 e 3 del mese).
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const radice = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PERCORSO = path.join(radice, "data/documenti.json");
const CARTELLA = "data/documenti";
const HEADERS = { "User-Agent": "Mozilla/5.0 (compatible; Nursing-Shot-Updater/1.0)" };
const MIN_RACCOMANDAZIONI = 5;      // un elenco sensato ne contiene molte di piu'
const MIN_BYTE_CODICE = 50_000;     // un codice deontologico completo pesa ben oltre 50 KB
const MIN_BYTE_RACCOMANDAZIONE = 5_000;
const MIN_CARATTERI_TESTO = 200;    // sotto questa soglia il PDF e' una scansione: il testo non e' utilizzabile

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

const eUnPdf = (url) => /\.pdf(\?|#|$)/i.test(url);

/** PDF del Codice deontologico italiano piu' recente: esclude traduzioni e codice ICN. */
export function trovaPdfCodice(html, base) {
    const candidati = collegamenti(html, base)
        .filter(({ url }) => eUnPdf(url))
        .filter(({ url, testo }) => /codice.?deontol/i.test(decodeURIComponent(url) + " " + testo))
        .filter(({ url }) => !/inglese|tedesco|english|german|icn|manifesto|covid/i.test(decodeURIComponent(url)))
        .map(({ url }) => ({ url, anno: Number((url.match(/(20\d\d)/g) || ["0"]).pop()) }));
    candidati.sort((a, b) => b.anno - a.anno);
    return candidati.length ? candidati[0].url : null;
}

/** Elenco delle raccomandazioni numerate: [{ numero, url }] senza doppioni, in ordine di numero. */
export function trovaRaccomandazioni(html, base) {
    const perNumero = new Map();
    for (const { url, testo } of collegamenti(html, base)) {
        const m = url.match(/\/raccomandazione-n-(\d+)/i);
        if (!m) continue;
        const numero = Number(m[1]);
        const titolo = testo.slice(0, 200) || null;
        const attuale = perNumero.get(numero);
        if (!attuale) perNumero.set(numero, { url, titolo });
        else if (titolo && (!attuale.titolo || titolo.length > attuale.titolo.length)) attuale.titolo = titolo; // il titolo e' il testo piu' lungo
    }
    return [...perNumero.entries()].sort((a, b) => a[0] - b[0]).map(([numero, { url, titolo }]) => ({ numero, url, titolo }));
}

/** PDF allegato alla pagina di una raccomandazione: preferisce i collegamenti "allegato"/"raccomandazione". */
export function trovaPdfRaccomandazione(html, base) {
    const pdf = collegamenti(html, base).filter(({ url }) => eUnPdf(url));
    const preferito = pdf.find(({ url, testo }) => /allegato|raccomand/i.test(decodeURIComponent(url) + " " + testo));
    return (preferito || pdf[0])?.url ?? null;
}

/** Ripulisce il testo ricavato dal PDF: fine riga uniformi, niente righe vuote ripetute. */
export function puliziaTesto(testo) {
    return testo.replace(/\r\n?/g, "\n").replace(/\f/g, "\n\n").replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

const adesso = () => new Date().toISOString().slice(0, 10);

/** Confronta due elenchi di numeri e dice cosa e' entrato e cosa e' uscito. */
export function differenze(prima, dopo) {
    const a = new Set(prima), b = new Set(dopo);
    return { nuove: [...b].filter((n) => !a.has(n)), sparite: [...a].filter((n) => !b.has(n)) };
}

// ---------- dove si salvano i file (sostituibile nei test) ----------

/** Archivio che non scrive nulla: usato quando non serve salvare. */
export const archivioNullo = { esiste: () => false, salva() {}, salvaTesto() {}, testoDaPdf: () => null };

export const archivioDisco = {
    esiste: (rel) => existsSync(path.join(radice, rel)),
    salva(rel, byte) {
        const dest = path.join(radice, rel);
        mkdirSync(path.dirname(dest), { recursive: true });
        writeFileSync(dest, byte);
    },
    salvaTesto(rel, testo) {
        const dest = path.join(radice, rel);
        mkdirSync(path.dirname(dest), { recursive: true });
        writeFileSync(dest, testo, "utf-8");
    },
    /** Testo del PDF con pdftotext; se non e' installato o il PDF non si legge restituisce null. */
    testoDaPdf(rel) {
        try {
            return execFileSync("pdftotext", ["-enc", "UTF-8", "-nopgbrk", path.join(radice, rel), "-"],
                { encoding: "utf-8", maxBuffer: 64 * 1024 * 1024, timeout: 120_000, stdio: ["ignore", "pipe", "ignore"] });
        } catch {
            return null;
        }
    },
};

/** Salva il PDF e, se possibile, il suo testo. Restituisce i percorsi (relativi alla radice dell'app). */
function conservaFile(archivio, base, byte) {
    const file = `${CARTELLA}/${base}.pdf`;
    archivio.salva(file, byte);
    const testo = archivio.testoDaPdf(file);
    if (!testo || testo.trim().length < MIN_CARATTERI_TESTO) return { file, testo: null };
    const fileTesto = `${CARTELLA}/${base}.txt`;
    archivio.salvaTesto(fileTesto, puliziaTesto(testo));
    return { file, testo: fileTesto };
}

const impronta = (byte) => createHash("sha256").update(byte).digest("hex");
const eUnPdfValido = (byte, minimo) => byte.length >= minimo && byte.subarray(0, 4).toString("latin1") === "%PDF";

// ---------- controlli (il recupero dei dati e' passato dall'esterno: cosi' si provano senza rete) ----------

/** fetcher: { testo(url) -> string, byte(url) -> Buffer }; lancia un errore se la pagina non e' leggibile. */
export async function controllaCodice(doc, fetcher, archivio = archivioNullo) {
    // FNOPI puo' bloccare le richieste automatiche alla pagina con una schermata anti-bot.
    // In quel caso si usa l'ultimo URL ufficiale gia' verificato e registrato nello stato.
    let html = "";
    let paginaBloccata = false;
    try {
        html = await fetcher.testo(doc.pagina);
        paginaBloccata = eSchermataDiControllo(html);
    } catch {
        paginaBloccata = true;
    }

    const pdfUrl = (!paginaBloccata ? trovaPdfCodice(html, doc.pagina) : null) || doc.pdf_url;
    if (!pdfUrl) {
        return { stato: "non_verificabile", dettaglio: "La pagina FNOPI non e' leggibile e non e' disponibile un URL PDF ufficiale gia' registrato." };
    }

    const byte = await fetcher.byte(pdfUrl);
    if (!eUnPdfValido(byte, MIN_BYTE_CODICE)) {
        return { stato: "non_verificabile", dettaglio: `Il file scaricato da ${pdfUrl} non sembra un PDF valido (${byte.length} byte).` };
    }
    const sha256 = impronta(byte);

    const nuovo = !doc.sha256;
    const cambiato = !nuovo && (pdfUrl !== doc.pdf_url || sha256 !== doc.sha256);
    const mancante = !doc.file || !archivio.esiste(doc.file);

    // Il file si (ri)scrive solo se e' nuovo, diverso o non c'e' ancora nel repository.
    const file = (nuovo || cambiato || mancante) ? conservaFile(archivio, "codice-deontologico", byte) : {};
    const nota = file.file && !file.testo ? " Dal PDF non si ricava il testo: nell'app resta solo il PDF." : "";

    const notaFonte = paginaBloccata ? " La pagina FNOPI ha attivato il controllo anti-bot: e' stato verificato il PDF all'ultimo indirizzo ufficiale registrato." : "";
    if (nuovo) return { stato: "primo_controllo", dettaglio: `Registrata la versione di riferimento e salvata la copia per l'uso offline: ${pdfUrl}.${notaFonte}${nota}`, aggiorna: { pdf_url: pdfUrl, sha256, ...file } };
    if (cambiato) {
        const motivo = pdfUrl !== doc.pdf_url ? `nuovo indirizzo del PDF (${doc.pdf_url} -> ${pdfUrl})` : "il file PDF all'indirizzo di prima e' diverso";
        return { stato: "aggiornato", dettaglio: `Il Codice deontologico e' cambiato: ${motivo}. Copia nell'app aggiornata.${notaFonte}${nota}`, aggiorna: { pdf_url: pdfUrl, sha256, ...file } };
    }
    if (mancante) return { stato: "invariato", dettaglio: `Nessuna differenza; salvata la copia per l'uso offline.${notaFonte}${nota}`, aggiorna: { ...file } };
    return { stato: "invariato", dettaglio: paginaBloccata ? "PDF verificato all'ultimo indirizzo ufficiale registrato; pagina FNOPI non leggibile dal controllo automatico." : "Nessuna differenza." };
}

const rellena = (n) => String(n).padStart(2, "0");

export async function controllaRaccomandazioni(doc, fetcher, archivio = archivioNullo) {
    const html = await fetcher.testo(doc.pagina);
    if (eSchermataDiControllo(html)) {
        return { stato: "non_verificabile", dettaglio: "Il sito del Ministero mostra una schermata di controllo anti-bot (serve un browser): elenco non letto. Verifica a mano." };
    }
    const trovate = trovaRaccomandazioni(html, doc.pagina);
    if (trovate.length < MIN_RACCOMANDAZIONI) {
        return { stato: "non_verificabile", dettaglio: `Trovate solo ${trovate.length} raccomandazioni nella pagina: il formato potrebbe essere cambiato.` };
    }

    const numeri = trovate.map((r) => r.numero);
    const prime = new Map((doc.voci || []).map((v) => [v.numero, v]));
    const primo = !doc.elenco || doc.elenco.length === 0;
    const { nuove, sparite } = primo ? { nuove: [], sparite: [] } : differenze(doc.elenco, numeri);

    const voci = [], fallite = [], modificate = [];
    for (const { numero, url, titolo } of trovate) {
        const prima = prime.get(numero);
        try {
            const pagina = await fetcher.testo(url);
            if (eSchermataDiControllo(pagina)) throw new Error("schermata anti-bot");
            const pdfUrl = trovaPdfRaccomandazione(pagina, url);
            if (!pdfUrl) throw new Error("PDF non trovato nella pagina");
            const byte = await fetcher.byte(pdfUrl);
            if (!eUnPdfValido(byte, MIN_BYTE_RACCOMANDAZIONE)) throw new Error("il file scaricato non e' un PDF valido");
            const sha256 = impronta(byte);

            let file = { file: prima?.file ?? null, testo: prima?.testo ?? null };
            const mancante = !prima?.file || !archivio.esiste(prima.file);
            if (!prima || prima.sha256 !== sha256 || mancante) file = conservaFile(archivio, `raccomandazioni/raccomandazione-${rellena(numero)}`, byte);
            if (prima?.sha256 && prima.sha256 !== sha256) modificate.push(numero);
            voci.push({ numero, titolo: titolo || prima?.titolo || null, url, pdf_url: pdfUrl, sha256, ...file });
        } catch (errore) {
            fallite.push(`n. ${numero} (${errore.message})`);
            if (prima) voci.push(prima); // si tiene l'ultima copia buona
        }
    }

    const parti = [];
    if (nuove.length) parti.push(`nuove: n. ${nuove.join(", ")}`);
    if (sparite.length) parti.push(`non piu' in elenco: n. ${sparite.join(", ")}`);
    if (modificate.length) parti.push(`testo modificato: n. ${modificate.join(", ")}`);
    const cambiato = parti.length > 0;
    const senzaTesto = voci.filter((v) => v.file && !v.testo).length;

    let stato = primo ? "primo_controllo" : cambiato ? "aggiornato" : "invariato";
    if (fallite.length && stato !== "aggiornato") stato = "non_verificabile";

    const dettaglio = [
        cambiato ? `Raccomandazioni cambiate (${parti.join("; ")}).` : `Nessuna differenza (${numeri.length} raccomandazioni).`,
        `Copie salvate nell'app: ${voci.filter((v) => v.file).length} su ${numeri.length}.`,
        senzaTesto ? `Per ${senzaTesto} il testo non si ricava dal PDF: resta solo il PDF.` : "",
        fallite.length ? `Non scaricate: ${fallite.join("; ")}.` : "",
    ].filter(Boolean).join(" ");

    return { stato, dettaglio, parziale: fallite.length > 0, aggiorna: { elenco: numeri, voci } };
}

const CONTROLLI = { codice: controllaCodice, raccomandazioni: controllaRaccomandazioni };

/** Esegue tutti i controlli e restituisce { dati, riepilogo, cambiato, attenzione }. */
export async function eseguiControlli(dati, fetcher, oggi = adesso(), archivio = archivioNullo) {
    const righe = [];
    let cambiato = false, attenzione = false;
    for (const doc of dati.documenti) {
        let esito;
        try {
            esito = await CONTROLLI[doc.tipo](doc, fetcher, archivio);
        } catch (errore) {
            esito = { stato: "non_verificabile", dettaglio: `Errore di rete o di lettura: ${errore.message}` };
        }
        Object.assign(doc, esito.aggiorna || {});
        doc.stato = esito.stato;
        doc.dettaglio = esito.dettaglio;
        // La data del controllo avanza solo se la fonte e' stata letta per intero: altrimenti il test di freschezza lo segnala.
        if (esito.stato !== "non_verificabile" && !esito.parziale) doc.ultimo_controllo = oggi;
        if (esito.stato === "aggiornato") { doc.ultimo_cambiamento = oggi; cambiato = true; }
        if (esito.stato === "aggiornato" || esito.stato === "non_verificabile" || esito.parziale) attenzione = true;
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
        // last_run registra anche tentativi falliti: il recupero si ferma solo quando
        // ogni documento ha un controllo riuscito nel mese corrente.
        const completi = (dati.documenti || []).every(doc =>
            doc.ultimo_controllo && doc.ultimo_controllo >= soglia && doc.stato !== "non_verificabile"
        );
        const serve = !completi;
        console.log(serve ? `Controllo mensile incompleto (ultimo tentativo ${dati.last_run}): eseguo il recupero.`
                          : `Tutti i documenti sono gia' stati verificati nel mese corrente; niente da fare.`);
        scriviOutput("needed", serve);
        return;
    }

    const { dati: nuovi, cambiato, attenzione, riepilogo } = await eseguiControlli(dati, rete, adesso(), archivioDisco);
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
