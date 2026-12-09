const CACHE_NAME = "nursing-v202612081452";

const PATIENT_PHOTO_CACHE = "nursing-patient-photos-v1";

// Documenti (codice deontologico, raccomandazioni): resta anche quando la cache dell'app si rinnova.
const DOCUMENTS_CACHE = "nursing-documenti-v1";

const CORE_FILES = [
    "./",
    "./index.html",
    "./style.css?v=202612081452",
    "./app.js?v=202612081452",
    "./js/terapia-paziente.js?v=202612081452",
    "./app/pazienti.js?v=202612081452",
    "./app/schede.js?v=202612081452",
    "./app/classi-farmaci.js?v=202612081452",
    "./app/interazioni-ui.js?v=202612081452",
    "./app/calcolatori.js?v=202612081452",
    "./app/condivisione.js?v=202612081452",
    "./app/note.js?v=202612081452",
    "./app/note-testo.js?v=202612081452",
    "./app/editor.js?v=202612081452",
    "./js/interazioni.js?v=202612081452",
    "./js/patient-photos.js?v=202612081452",
    "./js/audio-notes.js?v=202612081452",
    "./js/documenti-personali.js?v=202612081452",
    "./js/qrcode.js?v=202612081452",
    "./js/direct-share.js?v=202612081452",
    "./manifest.json",
    "./icon-192.png",
    "./icon-512.png",
    "./data/categories.json",
    "./data/ecg.json",
    "./data/farmaci.json",
    "./data/laboratorio.json",
    "./data/emergenze.json",
    "./data/documentazione.json",
    "./data/documenti.json",
    "./data/version.json",
    "./src/data/aifa-principi-attivi.json",
    "./src/data/atc-classi.json",
    "./data/db_drug_interactions.csv.zip",
    "./data/alias-farmaci.json",
    "./data/interazioni-curate.json",
    "./data/interazioni-meta.json"
];

self.addEventListener("install", event => {
    event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(CORE_FILES)));
    self.skipWaiting();
});

self.addEventListener("activate", event => {
    event.waitUntil(
        caches.keys()
            .then(cacheNames => Promise.all(
                cacheNames
                .filter(name => name !== CACHE_NAME && name !== PATIENT_PHOTO_CACHE && name !== DOCUMENTS_CACHE)
                .map(name => caches.delete(name))
            ))
            .then(() => self.clients.claim())
    );
});

self.addEventListener("fetch", event => {
    if (event.request.method !== "GET") return;

    const protocol = new URL(event.request.url).protocol;
    if (protocol !== "http:" && protocol !== "https:") return;

    event.respondWith(
        fetch(event.request)
            .then(networkResponse => {
                if (networkResponse && networkResponse.status === 200 && networkResponse.type !== "opaque") {
                    const responseCopy = networkResponse.clone();
                    caches.open(CACHE_NAME)
                        .then(cache => cache.put(event.request, responseCopy))
                        .catch(error => console.warn("Impossibile aggiornare la cache:", error));
                }
                return networkResponse;
            })
            .catch(() => caches.match(event.request).then(cachedResponse => {
                if (cachedResponse) return cachedResponse;
                if (event.request.mode === "navigate") return caches.match("./index.html");
                return new Response("Risorsa non disponibile offline.", {
                    status: 503,
                    headers: {"Content-Type": "text/plain; charset=utf-8"}
                });
            }))
    );
});
