// The page's side of the analysis: a pool of workers, each with its own Stockfish and
// Maia, that tasks are spread over. Everything runs on the user's device.

export const MODEL_CACHE = 'smartchess-models-v2';
const LEGACY_CACHE = 'smartchess-models-v1';
const CHUNK_BYTES = 2 * 1024 * 1024; // 2 MB Range chunks so shaky mobile networks resume instead of restarting
const MAX_RETRIES = 5;
const STALL_MS = 25_000;
const ORT_WASM_UNCOMPRESSED = 14_240_000; // fallback progress scale when served with Content-Encoding: gzip

const abortError = () => Object.assign(new Error('Analysis cancelled'), { name: 'AbortError' });
const sleep = ms => new Promise(r => setTimeout(r, ms));

const isWasm = b => b.byteLength >= 4 && b[0] === 0x00 && b[1] === 0x61 && b[2] === 0x73 && b[3] === 0x6d;
const isOnnx = b => b.byteLength >= 16 && b[0] !== 0x3c; // reject empty or HTML error pages

// In-memory partial downloads survive a Retry click on the same page so Range resumes where it stopped.
const partials = new Map();
let cleanedLegacy = false;

export function clearPartials() {
  partials.clear();
}

/** How many workers to run: phones and low-RAM devices stay on 1 to avoid mobile/WebView OOMs. */
export function defaultWorkers(nav = typeof navigator !== 'undefined' ? navigator : {}) {
  const cores = nav.hardwareConcurrency || 4;
  const ua = nav.userAgent || '';
  const ios = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && (nav.maxTouchPoints || 0) > 1);
  const phone = /Android|Mobile|Mobi/i.test(ua);
  const lowMem = typeof nav.deviceMemory === 'number' && nav.deviceMemory <= 4;
  if (ios || phone || lowMem) return 1;
  return Math.max(1, Math.min(4, cores - 1));
}

async function openCache() {
  if (typeof caches === 'undefined') return null;
  try {
    if (!cleanedLegacy) {
      cleanedLegacy = true;
      caches.delete(LEGACY_CACHE).catch(() => {});
    }
    return await caches.open(MODEL_CACHE);
  } catch {
    return null;
  }
}

async function readCached(url, { minBytes, validate }) {
  const cache = await openCache();
  if (!cache) return null;
  try {
    const hit = await cache.match(url);
    if (!hit) return null;
    const bytes = new Uint8Array(await hit.arrayBuffer());
    const expected = Number(hit.headers.get('x-sc-size') || hit.headers.get('content-length')) || 0;
    if (bytes.byteLength < minBytes || (expected && bytes.byteLength !== expected) || (validate && !validate(bytes))) {
      await cache.delete(url).catch(() => {});
      return null;
    }
    return bytes;
  } catch {
    return null;
  }
}

async function writeCached(url, bytes, contentType) {
  const cache = await openCache();
  if (!cache) return;
  try {
    await cache.put(url, new Response(bytes, {
      headers: { 'content-type': contentType, 'x-sc-size': String(bytes.byteLength) },
    }));
  } catch { /* quota or private mode: fine */ }
}

async function evictCached(url) {
  const cache = await openCache();
  if (!cache) return;
  try { await cache.delete(url); } catch { /* ignore */ }
}

async function fetchWithStall(url, { headers, stallMs, onResponse }) {
  const ac = new AbortController();
  let timer = null;
  const bump = () => {
    clearTimeout(timer);
    if (stallMs > 0) timer = setTimeout(() => ac.abort(new Error('Download stalled')), stallMs);
  };
  bump();
  try {
    const response = await fetch(url, { headers, signal: ac.signal });
    return await onResponse(response, bump);
  } finally {
    clearTimeout(timer);
  }
}

async function readBody(response, bump, { target = null, targetOffset = 0, onBytes = null } = {}) {
  if (!response.body?.getReader) {
    const buf = new Uint8Array(await response.arrayBuffer());
    bump();
    if (target) target.set(buf, targetOffset);
    onBytes?.(buf.byteLength);
    return target ? buf.byteLength : buf;
  }
  const reader = response.body.getReader();
  const chunks = target ? null : [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    bump();
    if (done) break;
    if (target) {
      if (targetOffset + loaded + value.byteLength > target.byteLength) {
        throw new Error('Download size exceeded expected length');
      }
      target.set(value, targetOffset + loaded);
    } else {
      chunks.push(value);
    }
    loaded += value.byteLength;
    onBytes?.(loaded);
  }
  if (target) return loaded;
  const bytes = new Uint8Array(loaded);
  let pos = 0;
  for (const c of chunks) {
    bytes.set(c, pos);
    pos += c.byteLength;
  }
  return bytes;
}

const parseRangeTotal = header => {
  const m = (header || '').match(/^bytes\s+(\d+)-(\d+)\/(\d+)$/i);
  return m ? { start: Number(m[1]), end: Number(m[2]), total: Number(m[3]) } : null;
};

/**
 * Download a binary asset with Cache Storage, Range-based chunk resume, stall detection,
 * automatic retries and size/magic validation.
 */
export async function loadAsset(url, onProgress = () => {}, {
  useRange = true,
  minBytes = 1_000_000,
  expectedBytes = 0,
  contentType = 'application/octet-stream',
  validate = null,
  retries = MAX_RETRIES,
  stallMs = STALL_MS,
  chunkBytes = CHUNK_BYTES,
  retryDelay = attempt => Math.min(5000, (attempt + 1) * 1000),
} = {}) {
  const cached = await readCached(url, { minBytes, validate });
  if (cached) return { bytes: cached, fromCache: true };

  const key = String(url);
  let state = useRange ? partials.get(key) ?? null : null;

  const readWholeResponse = async (response, bump) => {
    if (!response.ok) throw new Error(`Could not download the file (${response.status})`);
    const encoded = !!response.headers.get('content-encoding');
    const cl = Number(response.headers.get('content-length')) || 0;
    const progressTotal = encoded ? (expectedBytes || cl) : cl;
    // Pre-allocate once when exact uncompressed length is known (halves peak mobile RAM).
    const target = !encoded && cl >= minBytes ? new Uint8Array(cl) : null;
    const res = await readBody(response, bump, {
      target,
      onBytes: n => onProgress(progressTotal ? Math.min(n, progressTotal) : n, progressTotal, null),
    });
    const bytes = target ?? res;
    const loaded = target ? res : bytes.byteLength;
    if (!encoded && cl > 0 && loaded !== cl) throw new Error('Download was truncated');
    if (bytes.byteLength < minBytes || (validate && !validate(bytes))) throw new Error('Downloaded file was corrupted');
    return bytes;
  };

  const downloadWhole = async (firstAttempt = 0) => {
    let lastErr = null;
    for (let attempt = firstAttempt; attempt <= retries; attempt++) {
      try {
        return await fetchWithStall(url, { stallMs, onResponse: readWholeResponse });
      } catch (e) {
        lastErr = e;
        if (attempt >= retries) break;
        onProgress(0, expectedBytes, 'retrying');
        await sleep(retryDelay(attempt));
      }
    }
    throw new Error(`Download failed after ${retries + 1} attempts (${lastErr?.message || 'network error'}) — check your connection and tap Retry.`);
  };

  if (!useRange) {
    const bytes = await downloadWhole();
    await writeCached(url, bytes, contentType);
    return { bytes, fromCache: false };
  }

  // Range-resumable download in 2 MB chunks; falls back to downloadWhole() if the server returns 200.
  let restarted = false;
  for (;;) {
    if (!state) {
      let fallbackDone = null;
      let rangeUnsupported = false;
      let lastErr = null;
      for (let attempt = 0; attempt <= retries; attempt++) {
        try {
          const outcome = await fetchWithStall(url, {
            headers: { Range: `bytes=0-${chunkBytes - 1}` },
            stallMs,
            onResponse: async (response, bump) => {
              if (response.status === 200) {
                rangeUnsupported = true;
                return { whole: await readWholeResponse(response, bump) };
              }
              if (response.status !== 206) throw new Error(`Could not download the file (${response.status})`);
              const info = parseRangeTotal(response.headers.get('content-range'));
              if (!info || info.start !== 0 || info.total < minBytes) {
                throw new Error('Unexpected range response');
              }
              const expected = info.end - info.start + 1;
              const bytes = new Uint8Array(info.total);
              const got = await readBody(response, bump, {
                target: bytes,
                targetOffset: 0,
                onBytes: n => onProgress(n, info.total, null),
              });
              if (got !== expected) throw new Error('Chunk was truncated');
              return { state: { bytes, offset: got, total: info.total } };
            },
          });
          if (outcome.whole) {
            fallbackDone = outcome.whole;
            break;
          }
          state = outcome.state;
          partials.set(key, state);
          break;
        } catch (e) {
          lastErr = e;
          if (rangeUnsupported) {
            onProgress(0, expectedBytes, 'retrying');
            await sleep(retryDelay(0));
            fallbackDone = await downloadWhole(1);
            break;
          }
          if (attempt >= retries) break;
          onProgress(0, expectedBytes, 'retrying');
          await sleep(retryDelay(attempt));
        }
      }
      if (fallbackDone) {
        await writeCached(url, fallbackDone, contentType);
        return { bytes: fallbackDone, fromCache: false };
      }
      if (!state) {
        throw new Error(`Download interrupted (${lastErr?.message || 'network error'}) — check your connection and tap Retry.`);
      }
    }

    let needRestart = false;
    while (state.offset < state.total) {
      const start = state.offset;
      const end = Math.min(state.total - 1, start + chunkBytes - 1);
      const expected = end - start + 1;
      let ok = false;
      for (let attempt = 0; attempt <= retries; attempt++) {
        try {
          const res = await fetchWithStall(url, {
            headers: { Range: `bytes=${start}-${end}` },
            stallMs,
            onResponse: async (response, bump) => {
              if (response.status === 416) return 'restart';
              if (response.status !== 206) throw new Error(`Download failed (${response.status})`);
              const info = parseRangeTotal(response.headers.get('content-range'));
              if (!info || info.start !== start) throw new Error('Unexpected range response');
              if (info.total !== state.total) return 'restart';
              const got = await readBody(response, bump, {
                target: state.bytes,
                targetOffset: start,
                onBytes: n => onProgress(start + n, state.total, null),
              });
              if (got !== expected) throw new Error('Chunk was truncated');
              return 'ok';
            },
          });
          if (res === 'restart') {
            needRestart = true;
            break;
          }
          state.offset += expected;
          ok = true;
          break;
        } catch {
          if (attempt >= retries) break;
          onProgress(state.offset, state.total, 'retrying');
          await sleep(retryDelay(attempt));
        }
      }
      if (needRestart) break;
      if (!ok) {
        const pct = Math.round((100 * state.offset) / state.total);
        throw new Error(`Download interrupted by an unstable connection (saved ${pct}% — tap Retry to continue).`);
      }
    }

    if (needRestart && !restarted) {
      restarted = true;
      partials.delete(key);
      state = null;
      continue;
    }
    break;
  }

  partials.delete(key);
  if (state.bytes.byteLength < minBytes || (validate && !validate(state.bytes))) {
    throw new Error('Downloaded file was corrupted — tap Retry to download again.');
  }
  await writeCached(url, state.bytes, contentType);
  return { bytes: state.bytes, fromCache: false };
}

/** The ONNX model file, from Cache Storage or resumable Range download. */
export async function loadModel(url, onProgress = () => {}, opts = {}) {
  const { bytes } = await loadAsset(url, onProgress, {
    useRange: true, minBytes: 1_000_000, contentType: 'application/octet-stream', validate: isOnnx, ...opts,
  });
  return bytes;
}

/** The ONNX Runtime WASM binary, pre-fetched once with retry + Cache Storage. */
export async function loadWasm(url, onProgress = () => {}, opts = {}) {
  const { bytes } = await loadAsset(url, onProgress, {
    useRange: false, minBytes: 1_000_000, expectedBytes: ORT_WASM_UNCOMPRESSED,
    contentType: 'application/wasm', validate: isWasm, ...opts,
  });
  return bytes;
}

class Slot {
  constructor(base, onCrash) {
    this.busy = false;
    this.dead = false;
    this.pending = new Map();
    this.onCrash = onCrash;
    this.stockfish = new Worker(new URL('stockfish/stockfish-19-lite-single.js', base));
    this.worker = new Worker(new URL('analysis.worker.js', base), { type: 'module' });
    // The page only relays UCI text between the two workers.
    this.stockfish.onmessage = e => {
      const line = typeof e.data === 'string' ? e.data : e.data?.line;
      if (line) this.worker.postMessage({ type: 'sf', line });
    };
    this.stockfish.onerror = e => this._fail(new Error(e.message || 'Stockfish engine crashed'));
    this.stockfish.onmessageerror = () => this._fail(new Error('Stockfish engine crashed'));
    this.worker.onmessage = e => this._message(e.data);
    this.worker.onerror = e => this._fail(new Error(e.message || 'The analysis worker crashed'));
    this.worker.onmessageerror = () => this._fail(new Error('The analysis worker crashed'));
    this.ready = new Promise((resolve, reject) => { this._ready = { resolve, reject }; });
  }

  _message(m) {
    if (m.type === 'sf') this.stockfish.postMessage(m.line);
    else if (m.type === 'ready') this._ready.resolve();
    else if (m.type === 'failed') this._ready.reject(new Error(m.message));
    else if (m.type === 'result' || m.type === 'error') {
      const job = this.pending.get(m.id);
      this.pending.delete(m.id);
      if (!job) return;
      if (m.type === 'result') job.resolve(m.result);
      else job.reject(new Error(m.message));
    }
  }

  _fail(error) {
    if (this.dead) return;
    this.dead = true;
    this.close();
    this._ready.reject(error);
    for (const job of this.pending.values()) job.reject(error);
    this.pending.clear();
    this.onCrash?.(this, error);
  }

  init(config, transfer = []) {
    this.worker.postMessage({ type: 'init', ...config }, transfer);
    return this.ready;
  }

  run(id, kind, task) {
    if (this.dead) return Promise.reject(new Error('The analysis worker stopped'));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ type: 'task', id, kind, task });
    });
  }

  close() {
    this.worker.terminate();
    this.stockfish.terminate();
  }
}

export class AnalysisPool {
  /**
   * base: URL of the folder with analysis.worker.js, stockfish/, ort/ and models/.
   * Tasks run in the order they were asked, each on the first free worker.
   */
  constructor({ base, model = 'maia3-5m', workers = defaultWorkers(), settings = {}, stockfish = {} }) {
    this.base = base;
    this.model = model;
    this.size = workers;
    this.settings = settings;
    this.stockfishOptions = stockfish;
    this.slots = [];
    this.queue = [];
    this.nextId = 1;
    this.starting = null;
  }

  /** Download the runtime + model and start the workers; safe to call again. onProgress(message, fraction). */
  start(onProgress = () => {}) {
    this.starting ??= (async () => {
      const wasmUrl = new URL('ort/ort-wasm-simd-threaded.wasm', this.base);
      const modelUrl = new URL(`models/${this.model}.onnx`, this.base);
      const wasmRes = await loadAsset(wasmUrl, (loaded, total, status) => {
        const f = total ? Math.min(1, loaded / total) : 0;
        const pct = total ? ` (${Math.round(100 * f)}%)` : '';
        onProgress(status === 'retrying' ? `Connection hiccup — retrying engine download…${pct}` : `Downloading the chess engine${pct}`, f * 0.2);
      }, { useRange: false, minBytes: 1_000_000, expectedBytes: ORT_WASM_UNCOMPRESSED, contentType: 'application/wasm', validate: isWasm });
      const modelRes = await loadAsset(modelUrl, (loaded, total, status) => {
        const f = total ? Math.min(1, loaded / total) : 0;
        const pct = total ? ` (${Math.round(100 * f)}%)` : '';
        onProgress(status === 'retrying' ? `Connection hiccup — retrying model download…${pct}` : `Downloading the analysis model${pct}`, 0.2 + f * 0.8);
      }, { useRange: true, minBytes: 1_000_000, contentType: 'application/octet-stream', validate: isOnnx });

      onProgress('Starting the engines', 1);
      const config = { ortBase: new URL('ort/', this.base).href, stockfish: this.stockfishOptions, settings: this.settings };
      const wasm = wasmRes.bytes;
      const model = modelRes.bytes;
      for (let i = 0; i < this.size; i++) {
        const last = i === this.size - 1;
        const slot = new Slot(this.base, (dead, err) => this._onCrash(dead, err));
        this.slots.push(slot);
        // Move buffers directly into the last worker so a 1-worker phone makes zero extra copies.
        const ownBuf = u => (last && u.byteOffset === 0 && u.byteLength === u.buffer.byteLength ? u.buffer : u.slice().buffer);
        const modelBuf = ownBuf(model);
        const wasmBuf = ownBuf(wasm);
        slot.init({ ...config, model: modelBuf, wasmBinary: wasmBuf }, [modelBuf, wasmBuf]).catch(() => {});
      }
      try {
        await Promise.all(this.slots.map(s => s.ready));
      } catch (err) {
        // If startup failed using cached bytes, evict them so Retry downloads clean copies.
        if (modelRes.fromCache) await evictCached(modelUrl);
        if (wasmRes.fromCache) await evictCached(wasmUrl);
        throw err;
      }
      this._pump();
    })().catch(error => {
      this.starting = null;
      this.close();
      throw error;
    });
    return this.starting;
  }

  _onCrash(dead, error) {
    this.slots = this.slots.filter(s => s !== dead);
    if (!this.slots.length) {
      this.starting = null;
      while (this.queue.length) this.queue.shift().reject(error);
    }
  }

  run(kind, task, { tag = null, signal = null } = {}) {
    if (signal?.aborted) return Promise.reject(abortError());
    return new Promise((resolve, reject) => {
      const entry = { kind, task, tag, signal, resolve, reject };
      if (signal) {
        signal.addEventListener('abort', () => {
          const i = this.queue.indexOf(entry);
          if (i >= 0) {
            this.queue.splice(i, 1);
            reject(abortError());
          }
        }, { once: true });
      }
      this.queue.push(entry);
      this._pump();
    });
  }

  /** Drop every queued (not yet started) task belonging to `tag`. */
  cancel(tag) {
    const keep = [];
    for (const job of this.queue) {
      if (job.tag === tag) job.reject(abortError());
      else keep.push(job);
    }
    this.queue = keep;
  }

  _pump() {
    for (const slot of this.slots) {
      if (slot.dead || slot.busy || !this.queue.length) continue;
      const job = this.queue.shift();
      if (job.signal?.aborted) {
        job.reject(abortError());
        continue;
      }
      slot.busy = true;
      slot.run(this.nextId++, job.kind, job.task).then(job.resolve, job.reject).finally(() => {
        slot.busy = false;
        if (!slot.dead) this._pump();
      });
    }
  }

  close() {
    this.slots.forEach(s => { s.dead = true; s.close(); });
    this.slots = [];
    this.starting = null;
  }
}
