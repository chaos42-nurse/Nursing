/* =========================================================
   Ricerca degli elementi e visualizzazione delle schede (farmaci, laboratorio, protocolli)
   (script classico caricato prima di app.js: le funzioni sono globali)
========================================================= */
/* =========================================================
   DATABASE LOCALE — INTERAZIONI FARMACI
   Struttura tecnica offline predisposta per dati autorizzati.
========================================================= */

const DRUG_DB_NAME = "nursing-drug-database";

const DRUG_DB_VERSION = 1;

const DRUG_DB_STORE = "metadata";

function openDrugDatabase() {
    return new Promise((resolve, reject) => {
        if (!("indexedDB" in window)) {
            reject(new Error("IndexedDB non disponibile."));
            return;
        }

        const request = indexedDB.open(DRUG_DB_NAME, DRUG_DB_VERSION);

        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains(DRUG_DB_STORE)) {
                db.createObjectStore(DRUG_DB_STORE, { keyPath: "key" });
            }
        };

        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("Impossibile aprire il database locale."));
    });
}

async function getDrugDatabaseMetadata() {
    const db = await openDrugDatabase();

    return new Promise((resolve, reject) => {
        const transaction = db.transaction(DRUG_DB_STORE, "readonly");
        const store = transaction.objectStore(DRUG_DB_STORE);
        const request = store.get("dataset");

        request.onsuccess = () => {
            db.close();
            resolve(request.result || null);
        };

        request.onerror = () => {
            db.close();
            reject(request.error);
        };
    });
}

async function initializeDrugDatabaseMetadata() {
    const existing = await getDrugDatabaseMetadata().catch(() => null);

    if (existing) {
        return existing;
    }

    const metadata = {
        key: "dataset",
        source: "Da configurare — dataset autorizzato",
        version: "0",
        updatedAt: null,
        recordCount: 0,
        status: "empty"
    };

    const db = await openDrugDatabase();

    return new Promise((resolve, reject) => {
        const transaction = db.transaction(DRUG_DB_STORE, "readwrite");
        transaction.objectStore(DRUG_DB_STORE).put(metadata);

        transaction.oncomplete = () => {
            db.close();
            resolve(metadata);
        };

        transaction.onerror = () => {
            db.close();
            reject(transaction.error);
        };
    });
}

async function renderDrugInteractionDatabase() {
    const metadata = await initializeDrugDatabaseMetadata();

    content.innerHTML = `
        <section class="detail-page composable-page">
            ${detailHeader("Interazioni tra farmaci", window.__currentData)}

            <div class="detail-content">
                <article class="info-block info-block-note">
                    <strong>Database locale</strong>
                    <p>
                        Questa sezione utilizza un archivio locale IndexedDB.
                        I dati possono essere mantenuti sul dispositivo e
                        consultati offline.
                    </p>
                </article>

                <article class="info-block">
                    <h3>Stato archivio</h3>
                    <p><strong>Fonte:</strong> ${escapeHtml(metadata.source)}</p>
                    <p><strong>Versione:</strong> ${escapeHtml(metadata.version)}</p>
                    <p><strong>Record:</strong> ${escapeHtml(String(metadata.recordCount))}</p>
                    <p><strong>Ultimo aggiornamento:</strong> ${metadata.updatedAt ? escapeHtml(metadata.updatedAt) : "Non ancora disponibile"}</p>
                </article>

                <article class="info-block info-block-warning">
                    <span class="info-block-icon">ℹ️</span>
                    <div>
                        <strong>Archivio non ancora popolato</strong>
                        <p>
                            La struttura offline è pronta, ma non contiene
                            ancora dati di interazione. Prima di importarli
                            occorre utilizzare un dataset con autorizzazione
                            alla redistribuzione nell'app.
                        </p>
                    </div>
                </article>

                <button id="refreshDrugDatabaseStatus" class="settings-action" type="button">
                    ↻ Aggiorna stato archivio
                </button>
                <button id="verifyDrugInteractionsButton" class="settings-action" type="button">
                    🔄 Verifica Interazioni
                </button>
                <p id="drugDatabaseMessage" class="personal-note-message"></p>
            </div>
        </section>
    `;

    document.getElementById("verifyDrugInteractionsButton")?.addEventListener("click", () => {
        const interactionItem = {
            id: "interazioni-farmaci",
            title: "Interazioni tra farmaci",
            type: "interaction-db"
        };
        renderDrugInteractionDatabase();
    });

    document.getElementById("refreshDrugDatabaseStatus")?.addEventListener("click", async () => {
        const message = document.getElementById("drugDatabaseMessage");
        try {
            const current = await getDrugDatabaseMetadata();
            if (message) {
                message.textContent =
                    "Archivio locale disponibile. Nessun dataset remoto configurato.";
            }
            console.log("Nursing Shot — database farmaci:", current);
        } catch (error) {
            if (message) {
                message.textContent = "Impossibile leggere il database locale.";
            }
            console.error(error);
        }
    });
}

/* =========================================================
   TROVA ELEMENTO
========================================================= */

function findItem(data, itemId) {

    if (!data.sections || !itemId) {
        return null;
    }

    /*
     * Cerca ricorsivamente negli elementi dell'archivio.
     * Questo gestisce anche elementi annidati, come i
     * singoli calcolatori dentro la sezione Calcolatori.
     */

    function searchItems(items) {

        if (!Array.isArray(items)) {
            return null;
        }

        for (const currentItem of items) {

            const currentId =
                typeof currentItem === "string"
                    ? createId(currentItem)
                    : currentItem?.id;

            if (currentId === itemId) {
                return currentItem;
            }

            /*
             * Vecchio id di una classe unita a un'altra
             * (link salvati, note personali).
             */
            if (
                typeof currentItem === "object" &&
                Array.isArray(currentItem.aliasIds) &&
                currentItem.aliasIds.includes(itemId)
            ) {
                return currentItem;
            }

            if (
                typeof currentItem === "object" &&
                Array.isArray(currentItem.items)
            ) {

                const nestedItem =
                    searchItems(currentItem.items);

                if (nestedItem) {
                    return nestedItem;
                }
            }
        }

        return null;
    }

    for (const section of data.sections) {

        const found =
            searchItems(section.items);

        if (found) {
            return found;
        }
    }

    return null;
}

/* =========================================================
   CARICA ELEMENTO
========================================================= */

function loadItem(data) {

    const selectedItem =
        findItem(data, item);


    /*
     * ELEMENTO NON TROVATO
     */

    if (!selectedItem) {

        content.innerHTML = `

            <section>

                <h2>
                    Elemento non trovato
                </h2>

                <a
                    class="back-button"
                    href="?state=${encodeURIComponent(state)}"
                >
                    ← ${data.title}
                </a>

            </section>

        `;

        return;

    }


    /*
     * Link a una classe unita ad un'altra: porta all'id attuale,
     * cosi' le note personali usano sempre la stessa chiave.
     */
    if (
        typeof selectedItem === "object" &&
        selectedItem.id &&
        selectedItem.id !== item &&
        Array.isArray(selectedItem.aliasIds) &&
        selectedItem.aliasIds.includes(item)
    ) {
        const canonicalUrl = new URL(window.location.href);
        canonicalUrl.searchParams.set("item", selectedItem.id);
        window.location.replace(canonicalUrl.toString());
        return;
    }


    window.__currentData = data;
    window.__currentItemTitle =
        typeof selectedItem === "string"
            ? selectedItem
            : selectedItem.title || "Scheda";

    const notesMode =
        new URLSearchParams(window.location.search).get("notes");

    if (notesMode === "1") {
        renderPersonalNotesPage(
            state,
            item,
            data,
            window.__currentItemTitle
        );
        return;
    }


    /*
     * SCHEDA COMPONIBILE
     */
    if (Array.isArray(selectedItem.blocks)) {

        renderComposableItem(selectedItem, data);
        return;
    }



    /*
     * STRINGA SEMPLICE
     */
    if (typeof selectedItem === "string") {

        renderGenericText(
            selectedItem,
            "Contenuto in preparazione.",
            data
        );

        return;
    }


    /*
     * SEZIONE CALCOLATORI
     */
    if (selectedItem.type === "calculator-section") {

        renderCalculatorHub(
            selectedItem,
            data
        );

        return;
    }


    /*
     * CALCOLATORE
     */
    if (selectedItem.type === "calculator") {

        renderCalculator(
            selectedItem.id,
            selectedItem.title,
            data
        );

        return;
    }


    /*
     * DATABASE LOCALE — INTERAZIONI
     */
    if (selectedItem.type === "interaction-db") {
        renderDrugInteractions(selectedItem, data);
        return;
    }

    if (selectedItem.type === "category-section") {
        renderDrugClassCategory(selectedItem, data);
        return;
    }

    if (selectedItem.type === "drug-search") {
        renderDrugSearch();
        return;
    }



    /*
     * FARMACO
     */
    if (selectedItem.type === "drug") {

        renderDrug(
            selectedItem,
            data
        );

        return;
    }


    /*
     * VALORE DI LABORATORIO
     */
    if (selectedItem.type === "lab-value") {

        renderLabValue(
            selectedItem,
            data
        );

        return;
    }


    /*
     * PROTOCOLLO
     */
    if (selectedItem.type === "protocol") {

        renderProtocol(
            selectedItem,
            data
        );

        return;
    }


    /*
     * TESTO GENERICO
     */
    if (selectedItem.type === "text") {

        const text =
            selectedItem.content?.text ||
            "Contenuto in preparazione.";

        renderGenericText(
            selectedItem.title,
            text,
            data
        );

        return;
    }


    /*
     * FALLBACK
     */
    renderGenericText(
        selectedItem.title,
        "Contenuto in preparazione.",
        data
    );

}

/* =========================================================
   SCHEDE COMPONIBILI
========================================================= */

function renderComposableItem(item, data) {

    const blocks =
        Array.isArray(item.blocks)
            ? item.blocks
            : [];

    content.innerHTML = `
        <section class="detail-page composable-page">

            ${detailHeader(item.title, data)}

            <div class="detail-content composable-content">
                ${blocks.map(renderContentBlock).join("")}
            </div>

        </section>
    `;

    fillDocumentStatus();
}

/* =========================================================
   DOCUMENTAZIONE — stato dei controlli mensili
   (data/documenti.json e' aggiornato dal workflow "Controllo mensile documenti")
========================================================= */

function formatDocumentDate(isoDate) {

    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate || "");

    return match
        ? `${match[3]}/${match[2]}/${match[1]}`
        : "";
}

async function fillDocumentStatus() {

    const boxes =
        content.querySelectorAll("[data-doc-status]");

    const fileBoxes =
        content.querySelectorAll("[data-doc-files]");

    if (!boxes.length && !fileBoxes.length) {
        return;
    }

    let documents = [];

    try {
        const response = await fetch("./data/documenti.json");
        documents = (await response.json()).documenti || [];
    } catch (error) {
        console.warn("Stato dei documenti non disponibile:", error);
    }

    boxes.forEach(box => {

        const doc =
            documents.find(entry => entry.id === box.dataset.docStatus);

        if (!doc) {
            box.innerHTML = "<p>Data dell'ultimo controllo non disponibile.</p>";
            return;
        }

        const checked = formatDocumentDate(doc.ultimo_controllo);
        const changed = formatDocumentDate(doc.ultimo_cambiamento);

        box.innerHTML = `
            <p><strong>Ultimo controllo automatico:</strong> ${checked ? escapeHtml(checked) : "non ancora eseguito"}</p>
            ${changed ? `<p><strong>Ultima modifica rilevata:</strong> ${escapeHtml(changed)}</p>` : ""}
            ${doc.stato === "non_verificabile"
                ? "<p>L'ultimo controllo automatico non e' riuscito: verifica la versione sul sito ufficiale.</p>"
                : ""}
        `;
    });

    fileBoxes.forEach(box => {
        fillDocumentFiles(
            box,
            documents.find(entry => entry.id === box.dataset.docFiles)
        );
    });

    if (fileBoxes.length) {

        const ready =
            await cacheDocumentFiles(documents);

        const hasFiles =
            listDocumentFiles(documents).length > 0;

        fileBoxes.forEach(box => {
            const note = box.querySelector(".doc-offline");
            if (note && hasFiles) {
                note.textContent = ready
                    ? "✓ Salvato nell'app: si legge anche senza connessione."
                    : "Copia offline non ancora completa: apri questa pagina con la connessione attiva.";
            }
        });
    }
}

/* =========================================================
   DOCUMENTAZIONE — lettore interno e copia offline
   I file (PDF e testo) stanno in data/documenti/ e li scarica il workflow mensile.
========================================================= */

const DOCUMENTS_CACHE = "nursing-documenti-v1";

/* Paragrafi di un testo ricavato da PDF: gli a capo singoli sono solo righe dell'impaginazione. */
function splitDocumentParagraphs(text) {

    return String(text || "")
        .split(/\n{2,}/)
        .map(paragraph => paragraph.replace(/\s*\n\s*/g, " ").trim())
        .filter(Boolean);
}

/* Evidenzia le occorrenze della ricerca, proteggendo il testo. */
function highlightDocumentText(text, needle) {

    if (!needle) {
        return escapeHtml(text);
    }

    const lower = text.toLowerCase();
    let html = "";
    let position = 0;
    let found;

    while ((found = lower.indexOf(needle, position)) !== -1) {
        html += escapeHtml(text.slice(position, found))
            + "<mark>" + escapeHtml(text.slice(found, found + needle.length)) + "</mark>";
        position = found + needle.length;
    }

    return html + escapeHtml(text.slice(position));
}

/* File da tenere offline: [{ path, sha }], dai dati di data/documenti.json. */
function listDocumentFiles(documents) {

    const files = [];

    const add = (path, sha) => {
        if (path) {
            files.push({ path, sha: sha || "" });
        }
    };

    (documents || []).forEach(doc => {
        add(doc.file, doc.sha256);
        add(doc.testo, doc.sha256);
        (doc.voci || []).forEach(voce => {
            add(voce.file, voce.sha256);
            add(voce.testo, voce.sha256);
        });
    });

    return files;
}

/*
 * Salva i file in una cache che resta anche quando l'app si aggiorna.
 * Un file si riscarica solo se l'impronta (sha256) e' cambiata.
 * Restituisce true se alla fine sono tutti presenti.
 */
async function cacheDocumentFiles(documents) {

    const files = listDocumentFiles(documents);

    if (!files.length) {
        return true;
    }

    if (!("caches" in window)) {
        return false;
    }

    let saved = {};

    try {
        saved = JSON.parse(localStorage.getItem("documentiOffline") || "{}");
    } catch (error) {
        saved = {};
    }

    try {

        const cache = await caches.open(DOCUMENTS_CACHE);

        for (const { path, sha } of files) {

            const url = "./" + path;
            const present = await cache.match(url);

            if (present && saved[path] === sha) {
                continue;
            }

            await cache.add(url);
            saved[path] = sha;
        }

        try {
            localStorage.setItem("documentiOffline", JSON.stringify(saved));
        } catch (error) { /* memoria piena o bloccata: la cache funziona lo stesso */ }

        return true;

    } catch (error) {

        console.warn("Copia offline dei documenti non completata:", error);

        return false;
    }
}

async function loadDocumentText(path, textBox, search, countBox) {

    let paragraphs = [];

    try {
        const response = await fetch("./" + path);
        if (!response.ok) {
            throw new Error("HTTP " + response.status);
        }
        paragraphs = splitDocumentParagraphs(await response.text());
    } catch (error) {
        textBox.innerHTML = "<p>Testo non disponibile al momento.</p>";
        return;
    }

    const render = () => {

        const needle = search.value.trim().toLowerCase();

        const shown = needle
            ? paragraphs.filter(paragraph => paragraph.toLowerCase().includes(needle))
            : paragraphs;

        textBox.innerHTML = shown.length
            ? shown.map(paragraph => `<p>${highlightDocumentText(paragraph, needle)}</p>`).join("")
            : "<p>Nessun risultato.</p>";

        countBox.textContent = needle
            ? `${shown.length} paragrafi trovati`
            : "";
    };

    search.addEventListener("input", render);
    render();
}

/* Lettore di un documento: scheda "Testo" (con ricerca) e scheda "PDF" incorporato. */
function buildDocumentViewer(item) {

    const hasText = Boolean(item.testo);
    const hasPdf = Boolean(item.file);

    const viewer = document.createElement("div");
    viewer.className = "doc-viewer";

    viewer.innerHTML = `
        <div class="doc-tabs">
            ${hasText ? `<button type="button" class="doc-tab active" data-doc-tab="testo">Testo</button>` : ""}
            ${hasPdf ? `<button type="button" class="doc-tab${hasText ? "" : " active"}" data-doc-tab="pdf">PDF</button>` : ""}
        </div>

        <div class="doc-panel" data-doc-panel="testo"${hasText ? "" : " hidden"}>
            <input type="search" class="doc-search" placeholder="Cerca nel testo…" aria-label="Cerca nel testo">
            <p class="doc-search-count"></p>
            <div class="doc-text"><p>Caricamento…</p></div>
        </div>

        <div class="doc-panel" data-doc-panel="pdf"${hasText || !hasPdf ? " hidden" : ""}>
            <div class="doc-pdf-frame"></div>
            ${hasPdf ? `
                <a class="settings-action info-block-link"
                   href="${escapeAttribute("./" + item.file)}"
                   target="_blank"
                   rel="noopener">
                    <strong>Apri il PDF a schermo intero</strong>
                    <span>Copia salvata nell'app</span>
                </a>` : ""}
        </div>
    `;

    const pdfFrame = viewer.querySelector(".doc-pdf-frame");

    const showPdf = () => {
        if (hasPdf && !pdfFrame.firstChild) {
            pdfFrame.innerHTML = `<iframe src="${escapeAttribute("./" + item.file)}" title="${escapeAttribute(item.titolo || "Documento")}"></iframe>`;
        }
    };

    viewer.querySelectorAll("[data-doc-tab]").forEach(button => {
        button.addEventListener("click", () => {

            viewer.querySelectorAll("[data-doc-tab]").forEach(other =>
                other.classList.toggle("active", other === button));

            viewer.querySelectorAll("[data-doc-panel]").forEach(panel =>
                panel.hidden = panel.dataset.docPanel !== button.dataset.docTab);

            if (button.dataset.docTab === "pdf") {
                showPdf();
            }
        });
    });

    if (hasText) {
        loadDocumentText(
            item.testo,
            viewer.querySelector(".doc-text"),
            viewer.querySelector(".doc-search"),
            viewer.querySelector(".doc-search-count")
        );
    } else {
        showPdf();
    }

    return viewer;
}

/* Riempie il blocco "documento-file": un documento solo (codice) oppure l'elenco delle raccomandazioni. */
function fillDocumentFiles(box, doc) {

    if (!doc) {
        box.innerHTML = "<p>Documento non disponibile.</p>";
        return;
    }

    const entries = Array.isArray(doc.voci) && doc.voci.length
        ? doc.voci
        : [{ titolo: doc.titolo, file: doc.file, testo: doc.testo }];

    const available = entries.filter(entry => entry.file || entry.testo);

    if (!available.length) {
        const isRecommendations = doc.tipo === "raccomandazioni";
        box.innerHTML = isRecommendations
            ? `<p>I PDF e gli allegati delle raccomandazioni non sono ancora archiviati nell'app. Per ora è disponibile l'indice preliminare qui sopra; consulta la fonte ufficiale per leggere i documenti.</p>`
            : `<p>La copia nell'app non e' ancora disponibile: la scarica il controllo mensile automatico. Nel frattempo si legge sul sito ufficiale.</p>`;
        return;
    }

    box.innerHTML = '<div class="doc-list"></div><p class="doc-offline"></p>';

    const list = box.querySelector(".doc-list");

    if (!(Array.isArray(doc.voci) && doc.voci.length)) {
        list.appendChild(buildDocumentViewer(available[0]));
        return;
    }

    available.forEach(entry => {

        const details = document.createElement("details");
        details.className = "doc-entry";

        const summary = document.createElement("summary");
        summary.textContent = entry.titolo || `Raccomandazione n. ${entry.numero}`;
        details.appendChild(summary);

        details.addEventListener("toggle", () => {
            if (details.open && !details.querySelector(".doc-viewer")) {
                details.appendChild(buildDocumentViewer(entry));
            }
        }, { once: false });

        list.appendChild(details);
    });
}

function renderContentBlock(block) {

    if (!block || typeof block !== "object") {
        return "";
    }

    const type = block.type || "text";

    if (type === "text") {
        return `
            <article class="info-block info-block-text">
                ${block.title ? `<h3>${escapeHtml(block.title)}</h3>` : ""}
                <p>${escapeHtml(block.content || "")}</p>
            </article>
        `;
    }

    if (type === "value") {
        return `
            <article class="info-block info-block-value">
                ${block.title ? `<span class="info-block-label">${escapeHtml(block.title)}</span>` : ""}
                <strong>${escapeHtml(block.content || "")}</strong>
            </article>
        `;
    }

    if (type === "warning") {
        return `
            <aside class="info-block info-block-warning">
                <span class="info-block-icon">⚠️</span>
                <div>
                    ${block.title ? `<strong>${escapeHtml(block.title)}</strong>` : ""}
                    <p>${escapeHtml(block.content || "")}</p>
                </div>
            </aside>
        `;
    }

    if (type === "note") {
        return `
            <aside class="info-block info-block-note">
                ${block.title ? `<strong>${escapeHtml(block.title)}</strong>` : ""}
                <p>${escapeHtml(block.content || "")}</p>
            </aside>
        `;
    }

    if (type === "list") {

        const items =
            Array.isArray(block.items)
                ? block.items
                : [];

        const listTag =
            block.ordered ? "ol" : "ul";

        return `
            <article class="info-block info-block-list">
                ${block.title ? `<h3>${escapeHtml(block.title)}</h3>` : ""}
                <${listTag}>
                    ${items.map(item => `<li>${escapeHtml(item)}</li>`).join("")}
                </${listTag}>
            </article>
        `;
    }

    if (type === "recommendations") {
        const rows = Array.isArray(block.rows) ? block.rows : [];
        return `
            <article class="info-block info-block-recommendations">
                ${block.title ? `<h3>${escapeHtml(block.title)}</h3>` : ""}
                <div class="recommendations-list">
                    ${rows.map(row => `
                        <details class="recommendation-entry">
                            <summary>
                                <span class="recommendation-number">N. ${escapeHtml(row.numero)}</span>
                                <span class="recommendation-title">${escapeHtml(row.titolo)}</span>
                                <span class="recommendation-date">${escapeHtml(row.data || "")}</span>
                            </summary>
                            <div class="recommendation-meaning">
                                <p>${escapeHtml(row.significato || "")}</p>
                                ${row.aggiornamento ? '<small>Il Ministero segnala che questa raccomandazione è in corso di aggiornamento.</small>' : ""}
                            </div>
                        </details>
                    `).join("")}
                </div>
            </article>
        `;
    }

    if (type === "table") {

        const headers =
            Array.isArray(block.headers)
                ? block.headers
                : [];

        const rows =
            Array.isArray(block.rows)
                ? block.rows
                : [];

        return `
            <article class="info-block info-block-table">
                ${block.title ? `<h3>${escapeHtml(block.title)}</h3>` : ""}
                <div class="info-table-wrapper">
                    <table>
                        ${headers.length ? `
                            <thead>
                                <tr>
                                    ${headers.map(header => `<th>${escapeHtml(header)}</th>`).join("")}
                                </tr>
                            </thead>
                        ` : ""}
                        <tbody>
                            ${rows.map(row => `
                                <tr>
                                    ${(Array.isArray(row) ? row : [row]).map(cell => `<td>${escapeHtml(cell)}</td>`).join("")}
                                </tr>
                            `).join("")}
                        </tbody>
                    </table>
                </div>
            </article>
        `;
    }

    if (type === "divider") {
        return `<hr class="info-block-divider">`;
    }

    /* Collegamento esterno: si apre solo se l'indirizzo e' https. */
    if (type === "link") {

        if (!/^https:\/\//i.test(block.url || "")) {
            return "";
        }

        return `
            <a class="settings-action info-block-link"
               href="${escapeAttribute(block.url)}"
               target="_blank"
               rel="noopener noreferrer">
                <strong>${escapeHtml(block.title || block.url)}</strong>
                ${block.content ? `<span>${escapeHtml(block.content)}</span>` : ""}
            </a>
        `;
    }

    /* Documento letto nell'app (testo + PDF): riempito da fillDocumentFiles(). */
    if (type === "documento-file" && block.docId) {
        return `
            <div class="info-block doc-files" data-doc-files="${escapeAttribute(block.docId)}">
                <p>Caricamento…</p>
            </div>
        `;
    }

    /* Data dell'ultimo controllo: riempita da fillDocumentStatus(). */
    if (type === "documento-stato" && block.docId) {
        return `
            <article class="info-block" data-doc-status="${escapeAttribute(block.docId)}">
                <p>Controllo in corso…</p>
            </article>
        `;
    }

    if (type === "image" && block.src) {
        return `
            <figure class="info-block info-block-image">
                <img src="${escapeAttribute(block.src)}" alt="${escapeAttribute(block.alt || "")}" loading="lazy">
                ${block.caption ? `<figcaption>${escapeHtml(block.caption)}</figcaption>` : ""}
            </figure>
        `;
    }

    if (type === "related") {

        const items =
            Array.isArray(block.items)
                ? block.items
                : [];

        return `
            <article class="info-block info-block-related">
                ${block.title ? `<h3>${escapeHtml(block.title)}</h3>` : ""}
                <div class="related-list">
                    ${items.map(related => {
                        const relatedId =
                            typeof related === "string"
                                ? createId(related)
                                : related?.id;
                        const relatedTitle =
                            typeof related === "string"
                                ? related
                                : related?.title;

                        if (!relatedId || !relatedTitle) {
                            return "";
                        }

                        return `
                            <a class="related-link" href="?state=${encodeURIComponent(data.id || state)}&item=${encodeURIComponent(relatedId)}">
                                <span>${escapeHtml(relatedTitle)}</span>
                                
                            </a>
                        `;
                    }).join("")}
                </div>
            </article>
        `;
    }

    return "";
}

/* =========================================================
   HEADER DETTAGLIO
========================================================= */

function detailHeader(title, data) {

    return `
        <div class="detail-header-row">
            <h2>${title}</h2>
        </div>

        ${state && item
            ? renderPersonalNotesButton(state, item)
            : ""}
    `;
}

/* =========================================================
   TESTO GENERICO
========================================================= */

function renderGenericText(title, text, data = null) {

    content.innerHTML = `

        <section class="detail-page">

            ${
                data
                    ? detailHeader(title, data)
                    : `<h2>${title}</h2>`
            }

            <div class="detail-content">

                <p>
                    ${text}
                </p>

            </div>

        </section>

    `;

}

/* =========================================================
   FARMACO
========================================================= */

function renderDrug(item, data) {

    const drug =
        item.content || {};


    content.innerHTML = `

        <section class="detail-page">

            ${detailHeader(item.title, data)}

            <div class="detail-content">

                ${renderField(
                    "Classe",
                    drug.class
                )}

                ${renderListField(
                    "Esempi",
                    drug.indications
                )}

                ${renderListField(
                    "Effetti",
                    drug.effects
                )}

                ${renderDrugTable(
                    drug.table
                )}

                ${renderListField(
                    "Controindicazioni",
                    drug.contraindications
                )}

                ${renderListField(
                    "Effetti indesiderati",
                    drug.adverseEffects
                )}

                ${renderListField(
                    "Vie di somministrazione",
                    drug.routes
                )}

                ${renderListField(
                    "Monitoraggio",
                    drug.monitoring
                )}

                ${renderListField(
                    "Avvertenze infermieristiche",
                    drug.nursingNotes
                )}

                ${renderField(
                    "Note",
                    drug.notes
                )}

                <article class="info-block info-block-note drug-disclaimer">
                    <strong>Uso didattico</strong>
                    <p>Informazioni generali sulla classe: per dosi, diluizioni e compatibilità
                    verifica sempre la scheda tecnica (RCP) del singolo farmaco e il protocollo
                    della tua struttura.</p>
                </article>

            </div>

        </section>

    `;

    if (drug.table) {
        linkDrugTableToCurrentClasses(item.id, data.id);
    }

}

/* =========================================================
   TABELLA FARMACI DI UNA CLASSE (es. Antagonisti)
   I nomi dei farmaci puntano alla classe che hanno già nel
   resto dell'app (indice AIFA, eccezioni e codice ATC), mai
   alla classe che contiene la tabella.
========================================================= */

function renderDrugTable(table) {

    const rows =
        Array.isArray(table?.rows)
            ? table.rows
            : [];

    if (!rows.length) {

        return "";

    }

    const headers =
        Array.isArray(table.headers)
            ? table.headers
            : [];

    return `

        <article class="info-block info-block-table">

            ${table.title ? `<h3>${escapeHtml(table.title)}</h3>` : ""}

            <div class="info-table-wrapper">

                <table>

                    ${headers.length ? `
                        <thead>
                            <tr>
                                ${headers.map(header => `<th>${escapeHtml(header)}</th>`).join("")}
                            </tr>
                        </thead>
                    ` : ""}

                    <tbody>

                        ${rows.map(row => `
                            <tr>
                                <td>${escapeHtml(row.compound)}</td>
                                <td>
                                    <span class="drug-table-drug"
                                        data-drug-name="${escapeAttribute(row.drug)}"
                                        data-drug-atc="${escapeAttribute(row.atc || "")}">${escapeHtml(row.drug)}</span>
                                </td>
                                <td>${escapeHtml(row.action)}</td>
                            </tr>
                        `).join("")}

                    </tbody>

                </table>

            </div>

        </article>

    `;

}

async function resolveCurrentDrugClass(name, atc, excludedClassId) {

    const key =
        normalizeDrugSearchText(name);

    const [index, table] = await Promise.all([
        loadDrugActiveIngredientIndex().catch(() => []),
        loadAtcClassTable()
    ]);

    const indexed =
        index.find(entry =>
            normalizeDrugSearchText(entry.principioAttivo) === key &&
            entry.classeId &&
            entry.classeId !== excludedClassId
        );

    if (indexed) {

        return {
            id: indexed.classeId,
            name: indexed.classeNome
        };

    }

    const code =
        String(atc || "").trim().toUpperCase();

    const rule =
        code
            ? table.regole.find(r => code.startsWith(r.atc))
            : null;

    const classId =
        table.eccezioni[key] ||
        (rule && rule.id);

    if (!classId || classId === excludedClassId || !table.classi[classId]) {

        return null;

    }

    return {
        id: classId,
        name: table.classi[classId]
    };

}

async function linkDrugTableToCurrentClasses(currentClassId, stateId) {

    const cells =
        Array.from(document.querySelectorAll(".drug-table-drug"));

    await Promise.all(cells.map(async cell => {

        try {

            const target =
                await resolveCurrentDrugClass(
                    cell.dataset.drugName,
                    cell.dataset.drugAtc,
                    currentClassId
                );

            if (!target || !document.body.contains(cell)) return;

            cell.innerHTML = `
                <a href="?state=${encodeURIComponent(stateId)}&item=${encodeURIComponent(target.id)}">
                    <strong>${escapeHtml(cell.dataset.drugName)}</strong>
                </a>
                <small class="drug-table-class">→ ${escapeHtml(target.name)}</small>
            `;

        } catch (error) {

            /* In caso di errore il nome resta semplice testo. */

        }

    }));

}

/* =========================================================
   LABORATORIO
========================================================= */

function renderLabValue(item, data) {

    const lab =
        item.content || {};


    content.innerHTML = `

        <section class="detail-page">

            ${detailHeader(item.title, data)}

            <div class="detail-content">

                ${renderField(
                    "Descrizione",
                    lab.description
                )}

                ${renderField(
                    "Valori di riferimento",
                    lab.normal
                )}

                ${renderField(
                    "↑ Aumento",
                    lab.high
                )}

                ${renderField(
                    "↓ Riduzione",
                    lab.low
                )}

            </div>

        </section>

    `;

}

/* =========================================================
   PROTOCOLLO
========================================================= */

function renderProtocol(item, data) {

    const protocol =
        item.content || {};


    let stepsHTML = "";


    if (protocol.steps) {

        protocol.steps.forEach(step => {

            stepsHTML += `

                <div class="protocol-step">

                    <h3>
                        ${step.letter || ""}
                        ${step.title || ""}
                    </h3>

                    <p>
                        ${step.text || ""}
                    </p>

                </div>

            `;

        });

    }


    content.innerHTML = `

        <section class="detail-page">

            ${detailHeader(item.title, data)}

            <div class="detail-content">

                ${stepsHTML}

            </div>

        </section>

    `;

}

/* =========================================================
   CAMPO
========================================================= */

function renderField(title, value) {

    if (!value) {

        return "";

    }


    return `

        <div class="info-block">

            <h3>
                ${title}
            </h3>

            <p>
                ${value}
            </p>

        </div>

    `;

}

/* =========================================================
   LISTA
========================================================= */

function renderListField(title, values) {

    if (!values || !values.length) {

        return "";

    }


    return `

        <div class="info-block">

            <h3>
                ${title}
            </h3>

            <ul>

                ${values.map(value => `
                    <li>${value}</li>
                `).join("")}

            </ul>

        </div>

    `;

}
