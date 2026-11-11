/* On-device text recognition (OCR) for scanned pages, using Tesseract.js.
 * The scan never leaves the device: the engine (~3 MB) and English language
 * data (~3 MB) are downloaded once from the jsDelivr CDN the first time a
 * document is scanned, then kept by the service worker / browser so later
 * scans also work offline. The library is pinned to an exact version and the
 * page-side script is integrity-checked. */
const TESSERACT_URL = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";
const TESSERACT_SRI = "sha384-GJqSu7vueQ9qN0E9yLPb3Wtpd7OrgK8KmYzC8T1IysG1bcvxvIO4qtYR/D3A991F";

let libPromise = null;
let workerPromise = null;
let queue = Promise.resolve();
let onProgress = null; // progress callback of the page being read right now

function loadLibrary() {
  if (!libPromise) {
    libPromise = new Promise((resolve, reject) => {
      if (window.Tesseract) return resolve(window.Tesseract);
      const script = document.createElement("script");
      script.src = TESSERACT_URL;
      script.integrity = TESSERACT_SRI;
      script.crossOrigin = "anonymous";
      script.onload = () => window.Tesseract ? resolve(window.Tesseract) : reject(new Error("OCR library did not load"));
      script.onerror = () => reject(new Error("OCR library could not be downloaded"));
      document.head.appendChild(script);
    }).catch(err => { libPromise = null; throw err; }); // allow a retry once back online
  }
  return libPromise;
}

function getWorker() {
  if (!workerPromise) {
    workerPromise = loadLibrary()
      .then(Tesseract => Tesseract.createWorker("eng", 1, {
        logger: m => { if (m.status === "recognizing text" && onProgress) onProgress(m.progress); },
      }))
      .catch(err => { workerPromise = null; throw err; });
  }
  return workerPromise;
}

/* Reads the text on one page image (data URL or canvas). Pages are read one
 * at a time; resolves to the recognised text, or rejects if OCR is unavailable. */
export function recognizeText(image, progress) {
  const job = queue.then(async () => {
    const worker = await getWorker();
    onProgress = progress || null;
    try {
      const { data } = await worker.recognize(image);
      return data.text || "";
    } finally {
      onProgress = null;
    }
  });
  queue = job.catch(() => {}); // one failed page must not block the next
  return job;
}

/* Frees the OCR engine's memory once scanning is finished. */
export function releaseOcr() {
  const pending = workerPromise;
  workerPromise = null;
  queue = Promise.resolve();
  pending?.then(worker => worker.terminate()).catch(() => {});
}
