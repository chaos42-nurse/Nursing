/* =========================================================
   I MIEI DOCUMENTI — PDF di protocolli e linee guida, solo sul dispositivo

   Ogni utente aggiunge i propri PDF (protocolli di reparto, linee guida):
   - restano nella memoria del browser (IndexedDB), come le foto dei pazienti;
   - si leggono anche senza connessione;
   - non vengono inviati a nessun server e non finiscono nel repository,
     quindi ognuno vede solo i propri.

   Due archivi separati: "documenti" (titolo, tipo, dimensione...) e "file"
   (il PDF vero). Così l'elenco non carica in memoria tutti i PDF.
========================================================= */

(function (root) {
    "use strict";

    const DB_NAME = "nursing-documenti-personali";
    const DB_VERSION = 1;
    const META = "documenti";
    const FILES = "file";

    const MAX_FILE_BYTES = 100 * 1024 * 1024;       // oltre questa soglia un PDF non si accetta
    const LOW_SPACE_MARGIN = 10 * 1024 * 1024;      // spazio da lasciare libero dopo il salvataggio
    const MAX_TITLE = 120;

    const KINDS = [
        { id: "protocollo", label: "Protocollo", plural: "Protocolli" },
        { id: "linea-guida", label: "Linea guida", plural: "Linee guida" }
    ];

    class DocError extends Error {
        constructor(code, message) {
            super(message);
            this.name = "DocError";
            this.code = code;
        }
    }

    /* ---------- funzioni pure (provate in scripts/test_documenti.mjs) ---------- */

    function esc(value) {
        return String(value ?? "").replace(/[&<>"']/g, ch => ({
            "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
        }[ch]));
    }

    function cleanTitle(value) {
        return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_TITLE);
    }

    function titleFromFileName(name) {
        return cleanTitle(String(name ?? "").replace(/\.pdf$/i, "").replace(/[_]+/g, " "));
    }

    function isPdfName(file) {
        return Boolean(file) && (file.type === "application/pdf" || /\.pdf$/i.test(file.name || ""));
    }

    /* Un PDF vero ha "%PDF-" nei primi 1024 byte: scarta file rinominati o corrotti. */
    function hasPdfHeader(bytes) {
        let head = "";
        const length = Math.min(bytes.length, 1024);
        for (let i = 0; i < length; i++) head += String.fromCharCode(bytes[i]);
        return head.includes("%PDF-");
    }

    function formatBytes(bytes) {
        if (!Number.isFinite(bytes)) return "—";
        if (bytes < 1024) return bytes + " B";
        if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + " KB";
        if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + " MB";
        return (bytes / 1024 / 1024 / 1024).toFixed(2) + " GB";
    }

    function normalize(text) {
        return String(text ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
    }

    function kindLabel(id) {
        return KINDS.find(kind => kind.id === id)?.label || "Documento";
    }

    /* Filtra per testo (titolo e nome del file) e per tipo; ordina per titolo. */
    function filterDocuments(docs, query, kind) {
        const needle = normalize(query).trim();

        return docs
            .filter(doc => !kind || kind === "tutti" || doc.kind === kind)
            .filter(doc => !needle || normalize(doc.title).includes(needle) || normalize(doc.name).includes(needle))
            .slice()
            .sort((a, b) => a.title.localeCompare(b.title, "it", { sensitivity: "base" }));
    }

    function newId() {
        return root.crypto?.randomUUID
            ? root.crypto.randomUUID()
            : Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    }

    /* ---------- IndexedDB ---------- */

    let dbPromise = null;

    function openDb() {
        if (dbPromise) return dbPromise;

        dbPromise = new Promise((resolve, reject) => {
            if (!("indexedDB" in root)) {
                reject(new DocError("unsupported", "Questo browser non permette di salvare i PDF sul dispositivo."));
                return;
            }

            const request = root.indexedDB.open(DB_NAME, DB_VERSION);

            request.onupgradeneeded = () => {
                const db = request.result;
                if (!db.objectStoreNames.contains(META)) db.createObjectStore(META, { keyPath: "id" });
                if (!db.objectStoreNames.contains(FILES)) db.createObjectStore(FILES, { keyPath: "id" });
            };

            request.onsuccess = () => resolve(request.result);

            request.onerror = () => {
                dbPromise = null;
                reject(new DocError("db", "La memoria del dispositivo non è disponibile (forse la navigazione è privata)."));
            };
        });

        return dbPromise;
    }

    /* Esegue `work` su uno o più archivi nella stessa transazione. */
    function inTransaction(names, mode, work) {
        return openDb().then(db => new Promise((resolve, reject) => {
            const tx = db.transaction(names, mode);
            let request;

            try {
                request = work(...names.map(name => tx.objectStore(name)));
            } catch (error) {
                reject(error);
                return;
            }

            tx.oncomplete = () => resolve(request ? request.result : undefined);
            tx.onerror = () => reject(tx.error || new DocError("db", "Operazione non riuscita."));
            tx.onabort = () => reject(tx.error || new DocError("db", "Operazione annullata."));
        }));
    }

    function isQuotaError(error) {
        return Boolean(error) && (
            error.name === "QuotaExceededError" ||
            error.code === 22 ||
            error.code === 1014 ||
            /quota/i.test(String(error.message || ""))
        );
    }

    const listDocuments = () => inTransaction([META], "readonly", meta => meta.getAll());
    const getFile = id => inTransaction([FILES], "readonly", files => files.get(id));

    async function getStorageInfo() {
        const info = { usage: 0, quota: 0, free: Infinity, persisted: false };

        try {
            if (root.navigator?.storage?.estimate) {
                const estimate = await root.navigator.storage.estimate();
                info.usage = estimate.usage || 0;
                info.quota = estimate.quota || 0;
                info.free = info.quota ? Math.max(0, info.quota - info.usage) : Infinity;
            }
            if (root.navigator?.storage?.persisted) info.persisted = await root.navigator.storage.persisted();
        } catch (_) {}

        return info;
    }

    /* Chiede al browser di non cancellare i PDF quando manca spazio. */
    async function requestPersistence() {
        try {
            if (root.navigator?.storage?.persist && !(await root.navigator.storage.persisted())) {
                return await root.navigator.storage.persist();
            }
        } catch (_) {}
        return false;
    }

    async function addDocument({ file, title, kind }) {
        if (!file || !isPdfName(file)) {
            throw new DocError("type", "Scegli un file PDF.");
        }
        if (!file.size) {
            throw new DocError("empty", "Il file è vuoto.");
        }
        if (file.size > MAX_FILE_BYTES) {
            throw new DocError("size", `Il file è troppo grande (${formatBytes(file.size)}): il limite è ${formatBytes(MAX_FILE_BYTES)}.`);
        }

        const head = new Uint8Array(await file.slice(0, 1024).arrayBuffer());
        if (!hasPdfHeader(head)) {
            throw new DocError("type", "Il file non sembra un PDF valido.");
        }

        const info = await getStorageInfo();
        if (info.free !== Infinity && info.free < file.size + LOW_SPACE_MARGIN) {
            throw new DocError("space", `Spazio insufficiente sul dispositivo: servono ${formatBytes(file.size)}, ne restano ${formatBytes(info.free)}. Elimina qualcosa e riprova.`);
        }

        const record = {
            id: newId(),
            title: cleanTitle(title) || titleFromFileName(file.name) || "Documento",
            kind: KINDS.some(item => item.id === kind) ? kind : KINDS[0].id,
            name: String(file.name || "documento.pdf").slice(0, 200),
            size: file.size,
            addedAt: new Date().toISOString()
        };

        try {
            await inTransaction([META, FILES], "readwrite", (meta, files) => {
                meta.put(record);
                // Il tipo si fissa a PDF: alcuni telefoni lasciano il tipo del file vuoto.
                return files.put({ id: record.id, blob: new Blob([file], { type: "application/pdf" }) });
            });
        } catch (error) {
            if (isQuotaError(error)) {
                throw new DocError("space", "Spazio insufficiente sul dispositivo. Elimina qualcosa e riprova.");
            }
            throw error;
        }

        requestPersistence();
        return record;
    }

    async function renameDocument(id, title) {
        const clean = cleanTitle(title);
        if (!clean) throw new DocError("title", "Scrivi un titolo.");

        return inTransaction([META], "readwrite", meta => {
            const read = meta.get(id);
            read.onsuccess = () => {
                if (read.result) meta.put({ ...read.result, title: clean });
            };
            return read;
        }).then(() => clean);
    }

    const removeDocument = id => inTransaction([META, FILES], "readwrite", (meta, files) => {
        meta.delete(id);
        return files.delete(id);
    });

    /* ---------- interfaccia ---------- */

    let mounts = 0;

    function setMessage(node, text, isError) {
        node.textContent = text || "";
        node.classList.toggle("pd-error", Boolean(isError));
    }

    async function refreshUsage(ctx) {
        const total = ctx.docs.reduce((sum, doc) => sum + (doc.size || 0), 0);
        const info = await getStorageInfo();

        const parts = [
            ctx.docs.length === 1 ? "1 documento" : `${ctx.docs.length} documenti`,
            formatBytes(total)
        ];

        if (info.free !== Infinity) parts.push(`spazio libero sul dispositivo: ${formatBytes(info.free)}`);

        ctx.usage.textContent = parts.join(" · ");
        ctx.usage.classList.toggle("pd-error", info.free !== Infinity && info.free < LOW_SPACE_MARGIN);
    }

    function releaseUrl(ctx, id) {
        const url = ctx.urls.get(id);
        if (url) {
            URL.revokeObjectURL(url);
            ctx.urls.delete(id);
        }
    }

    function releaseAllUrls(ctx) {
        [...ctx.urls.keys()].forEach(id => releaseUrl(ctx, id));
    }

    function entryMeta(doc) {
        const date = new Date(doc.addedAt);
        const when = Number.isNaN(date.getTime()) ? "" : ` · aggiunto il ${date.toLocaleDateString("it-IT")}`;
        return `${formatBytes(doc.size)}${when}`;
    }

    async function openEntry(ctx, details, doc) {
        const body = document.createElement("div");
        body.className = "pd-body";
        body.innerHTML = "<p>Caricamento…</p>";
        details.appendChild(body);

        let record = null;

        try {
            record = await getFile(doc.id);
        } catch (_) { /* gestito sotto */ }

        if (!details.open) return; // chiuso nel frattempo

        if (!record || !record.blob) {
            body.innerHTML = "<p>Impossibile leggere il file: potrebbe essere stato cancellato dal browser. Eliminalo e aggiungilo di nuovo.</p>"
                + `<div class="pd-actions"><button type="button" class="pd-btn pd-btn-danger" data-act="delete">Elimina</button></div>`
                + `<div class="pd-inline" hidden></div>`;
            return;
        }

        releaseUrl(ctx, doc.id);
        const url = URL.createObjectURL(record.blob);
        ctx.urls.set(doc.id, url);

        body.innerHTML = `
            <div class="doc-pdf-frame"><iframe src="${esc(url)}" title="${esc(doc.title)}"></iframe></div>
            <a class="settings-action info-block-link" href="${esc(url)}" target="_blank" rel="noopener">
                <strong>Apri a schermo intero</strong>
                <span>${esc(entryMeta(doc))}</span>
            </a>
            <div class="pd-actions">
                <button type="button" class="pd-btn" data-act="rename">Rinomina</button>
                <button type="button" class="pd-btn pd-btn-danger" data-act="delete">Elimina</button>
            </div>
            <div class="pd-inline" hidden></div>
        `;
    }

    function buildEntry(ctx, doc) {
        const details = document.createElement("details");
        details.className = "doc-entry pd-entry";
        details.dataset.id = doc.id;
        if (ctx.openId === doc.id) details.open = true;

        details.innerHTML = `
            <summary>
                <span class="pd-entry-head">
                    <span class="pd-entry-title">${esc(doc.title)}</span>
                    <span class="item-tags"><span class="item-tag">${esc(kindLabel(doc.kind))}</span></span>
                </span>
            </summary>
        `;

        details.addEventListener("toggle", () => {
            if (details.open) {
                ctx.openId = doc.id;
                if (!details.querySelector(".pd-body")) openEntry(ctx, details, doc);
            } else {
                if (ctx.openId === doc.id) ctx.openId = null;
                releaseUrl(ctx, doc.id);
                details.querySelector(".pd-body")?.remove();
            }
        });

        return details;
    }

    function renderList(ctx) {
        const shown = filterDocuments(ctx.docs, ctx.query, ctx.kind);

        releaseAllUrls(ctx);
        ctx.list.innerHTML = "";

        if (!ctx.docs.length) {
            ctx.list.innerHTML = `<p class="pd-empty">Non hai ancora aggiunto nessun PDF.</p>`;
            ctx.count.textContent = "";
            return;
        }

        if (!shown.length) {
            ctx.list.innerHTML = `<p class="pd-empty">Nessun documento trovato.</p>`;
        } else {
            shown.forEach(doc => ctx.list.appendChild(buildEntry(ctx, doc)));
        }

        const filtering = ctx.query.trim() || ctx.kind !== "tutti";
        ctx.count.textContent = filtering ? `${shown.length} su ${ctx.docs.length} documenti` : "";
    }

    function showInline(details, html) {
        const inline = details.querySelector(".pd-inline");
        inline.hidden = !html;
        inline.innerHTML = html || "";
        return inline;
    }

    async function onListClick(ctx, event) {
        const button = event.target.closest("[data-act]");
        if (!button) return;

        const details = button.closest(".pd-entry");
        const id = details.dataset.id;
        const doc = ctx.docs.find(item => item.id === id);
        if (!doc) return;

        const act = button.dataset.act;

        if (act === "rename") {
            const inline = showInline(details, `
                <form class="pd-rename-form">
                    <input type="text" class="doc-search" maxlength="${MAX_TITLE}" value="${esc(doc.title)}" aria-label="Nuovo titolo">
                    <div class="pd-actions">
                        <button type="submit" class="pd-btn">Salva</button>
                        <button type="button" class="pd-btn" data-act="cancel">Annulla</button>
                    </div>
                </form>
            `);
            inline.querySelector("input").focus();
            inline.querySelector("form").addEventListener("submit", async submitEvent => {
                submitEvent.preventDefault();
                try {
                    doc.title = await renameDocument(id, inline.querySelector("input").value);
                    ctx.openId = id;
                    renderList(ctx);
                } catch (error) {
                    setMessage(ctx.message, error.message, true);
                }
            });
        }

        if (act === "delete") {
            showInline(details, `
                <p class="pd-confirm">Eliminare questo PDF dal dispositivo? Non si può annullare.</p>
                <div class="pd-actions">
                    <button type="button" class="pd-btn pd-btn-danger" data-act="confirm-delete">Sì, elimina</button>
                    <button type="button" class="pd-btn" data-act="cancel">Annulla</button>
                </div>
            `);
        }

        if (act === "cancel") showInline(details, "");

        if (act === "confirm-delete") {
            try {
                await removeDocument(id);
                ctx.docs = ctx.docs.filter(item => item.id !== id);
                if (ctx.openId === id) ctx.openId = null;
                renderList(ctx);
                refreshUsage(ctx);
                setMessage(ctx.message, `Eliminato: ${doc.title}.`, false);
            } catch (error) {
                setMessage(ctx.message, "Eliminazione non riuscita. Riprova.", true);
            }
        }
    }

    function mount(box) {
        const group = `pd-kind-${++mounts}`;

        box.innerHTML = `
            <p class="pd-usage" role="status"></p>

            <form class="pd-form" novalidate>
                <h3>Aggiungi un PDF</h3>
                <label class="pd-field">
                    <span>File PDF</span>
                    <input type="file" class="pd-file" accept="application/pdf,.pdf">
                </label>
                <label class="pd-field">
                    <span>Titolo</span>
                    <input type="text" class="doc-search pd-title" maxlength="${MAX_TITLE}" placeholder="Es. Protocollo gestione CVC" autocomplete="off">
                </label>
                <div class="pd-kinds" role="radiogroup" aria-label="Tipo di documento">
                    ${KINDS.map((kind, index) => `
                        <label class="pd-kind">
                            <input type="radio" name="${group}" value="${kind.id}"${index === 0 ? " checked" : ""}>
                            <span>${esc(kind.label)}</span>
                        </label>
                    `).join("")}
                </div>
                <button type="submit" class="settings-action pd-save">Salva sul dispositivo</button>
            </form>

            <p class="pd-message" role="status" aria-live="polite"></p>

            <div class="pd-library">
                <input type="search" class="doc-search pd-search" placeholder="Cerca nei tuoi documenti…" aria-label="Cerca nei tuoi documenti">
                <div class="pd-filters" role="group" aria-label="Filtra per tipo">
                    <button type="button" class="doc-tab active" data-kind="tutti" aria-pressed="true">Tutti</button>
                    ${KINDS.map(kind => `<button type="button" class="doc-tab" data-kind="${kind.id}" aria-pressed="false">${esc(kind.plural)}</button>`).join("")}
                </div>
                <p class="doc-search-count pd-count"></p>
                <div class="pd-list"></div>
            </div>
        `;

        const ctx = {
            docs: [],
            query: "",
            kind: "tutti",
            openId: null,
            urls: new Map(),
            usage: box.querySelector(".pd-usage"),
            message: box.querySelector(".pd-message"),
            list: box.querySelector(".pd-list"),
            count: box.querySelector(".pd-count")
        };

        const form = box.querySelector(".pd-form");
        const fileInput = box.querySelector(".pd-file");
        const titleInput = box.querySelector(".pd-title");
        const saveButton = box.querySelector(".pd-save");

        // Il titolo si compila dal nome del file finché l'utente non lo scrive lui.
        let titleTouched = false;

        titleInput.addEventListener("input", () => {
            titleTouched = titleInput.value.trim() !== "";
        });

        fileInput.addEventListener("change", () => {
            const file = fileInput.files[0];
            if (isPdfName(file) && !titleTouched) titleInput.value = titleFromFileName(file.name);
        });

        form.addEventListener("submit", async event => {
            event.preventDefault();

            const file = fileInput.files[0];
            if (!file) {
                setMessage(ctx.message, "Scegli un file PDF.", true);
                return;
            }

            const kind = form.querySelector(`input[name="${group}"]:checked`)?.value;

            saveButton.disabled = true;
            setMessage(ctx.message, "Salvataggio in corso…", false);

            try {
                const record = await addDocument({ file, title: titleInput.value, kind });
                ctx.docs.push(record);
                form.reset();
                titleTouched = false;
                ctx.openId = null;
                renderList(ctx);
                refreshUsage(ctx);
                setMessage(ctx.message, `Salvato sul dispositivo: ${record.title}.`, false);
            } catch (error) {
                setMessage(ctx.message, error.message || "Salvataggio non riuscito.", true);
            } finally {
                saveButton.disabled = false;
            }
        });

        box.querySelector(".pd-search").addEventListener("input", event => {
            ctx.query = event.target.value;
            renderList(ctx);
        });

        box.querySelectorAll(".pd-filters [data-kind]").forEach(button => {
            button.addEventListener("click", () => {
                ctx.kind = button.dataset.kind;
                box.querySelectorAll(".pd-filters [data-kind]").forEach(other => {
                    const active = other === button;
                    other.classList.toggle("active", active);
                    other.setAttribute("aria-pressed", String(active));
                });
                renderList(ctx);
            });
        });

        ctx.list.addEventListener("click", event => onListClick(ctx, event));

        listDocuments()
            .then(docs => {
                ctx.docs = docs;
                renderList(ctx);
                return refreshUsage(ctx);
            })
            .catch(error => {
                box.innerHTML = `<p class="pd-error">${esc(error.message || "Memoria del dispositivo non disponibile.")}</p>`;
            });
    }

    function fill(scope) {
        const box = (scope || document).querySelector("[data-personal-docs]");
        if (box) mount(box);
    }

    root.PersonalDocuments = {
        fill,
        _test: { cleanTitle, titleFromFileName, isPdfName, hasPdfHeader, formatBytes, normalize, filterDocuments, kindLabel, KINDS }
    };
})(typeof window !== "undefined" ? window : globalThis);
