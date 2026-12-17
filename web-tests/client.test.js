import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clearPartials, defaultWorkers, loadAsset, loadWasm } from '../src/smartchess/web/analysis/client.js';

function makeBytes(n, seed = 17) {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = (i * 31 + seed) & 0xff;
  return out;
}

test('defaultWorkers stays on 1 worker on phones, iOS and low-RAM devices, up to 4 on desktop', () => {
  assert.equal(defaultWorkers({ hardwareConcurrency: 8, userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari/537.36', deviceMemory: 8 }), 1);
  assert.equal(defaultWorkers({ hardwareConcurrency: 6, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15' }), 1);
  assert.equal(defaultWorkers({ hardwareConcurrency: 8, userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 5 }), 1);
  assert.equal(defaultWorkers({ hardwareConcurrency: 8, userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', deviceMemory: 4 }), 1);
  assert.equal(defaultWorkers({ hardwareConcurrency: 8, userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', deviceMemory: 8 }), 4);
});

test('loadAsset downloads in Range chunks and retries transient network drops without losing progress', async () => {
  clearPartials();
  const full = makeBytes(1000);
  const ranges = [];
  let chunk2Fails = 2;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_url, opts = {}) => {
    const m = (opts.headers?.Range || '').match(/^bytes=(\d+)-(\d+)$/);
    assert.ok(m, 'expected Range header');
    const start = Number(m[1]), end = Math.min(full.length - 1, Number(m[2]));
    ranges.push([start, end]);
    if (start === 400 && chunk2Fails-- > 0) throw new TypeError('network error');
    return new Response(full.subarray(start, end + 1), {
      status: 206,
      headers: { 'content-range': `bytes ${start}-${end}/${full.length}` },
    });
  };
  const statuses = [];
  try {
    const { bytes } = await loadAsset('https://example.test/m.onnx', (_l, _t, s) => { if (s) statuses.push(s); }, {
      minBytes: 100, chunkBytes: 400, retries: 3, retryDelay: () => 0,
    });
    assert.deepEqual(bytes, full);
    assert.ok(statuses.includes('retrying'));
    // Chunk 0 (0-399) was only fetched once even though chunk 1 (400-799) failed twice.
    assert.equal(ranges.filter(([s]) => s === 0).length, 1);
    assert.equal(ranges.filter(([s]) => s === 400).length, 3);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('loadAsset preserves partial progress across a Retry click after total connection loss', async () => {
  clearPartials();
  const full = makeBytes(1200, 99);
  const seenStarts = [];
  let offline = true;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_url, opts = {}) => {
    const m = (opts.headers?.Range || '').match(/^bytes=(\d+)-(\d+)$/);
    const start = Number(m[1]), end = Math.min(full.length - 1, Number(m[2]));
    seenStarts.push(start);
    if (start >= 400 && offline) throw new TypeError('Load failed');
    return new Response(full.subarray(start, end + 1), {
      status: 206,
      headers: { 'content-range': `bytes ${start}-${end}/${full.length}` },
    });
  };
  try {
    await assert.rejects(
      () => loadAsset('https://example.test/resume.onnx', () => {}, { minBytes: 100, chunkBytes: 400, retries: 1, retryDelay: () => 0 }),
      /saved 33%.*Retry/i,
    );
    offline = false;
    seenStarts.length = 0;
    const { bytes } = await loadAsset('https://example.test/resume.onnx', () => {}, { minBytes: 100, chunkBytes: 400, retries: 1, retryDelay: () => 0 });
    assert.deepEqual(bytes, full);
    // Resumed directly from byte 400 without re-downloading 0..399.
    assert.deepEqual(seenStarts, [400, 800]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('loadAsset falls back to 200 OK, rejects truncated streams, and retries cleanly', async () => {
  clearPartials();
  const full = makeBytes(500, 7);
  let calls = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    calls++;
    if (calls === 1) {
      // Simulate truncated response: headers claim 500 bytes, body only delivers 200.
      return new Response(full.subarray(0, 200), { status: 200, headers: { 'content-length': '500' } });
    }
    return new Response(full, { status: 200, headers: { 'content-length': '500' } });
  };
  try {
    const { bytes } = await loadAsset('https://example.test/whole.onnx', () => {}, { minBytes: 100, chunkBytes: 200, retries: 2, retryDelay: () => 0 });
    assert.deepEqual(bytes, full);
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('loadAsset restarts cleanly if file size changes mid-download (new deploy)', async () => {
  clearPartials();
  const v1 = makeBytes(800, 1);
  const v2 = makeBytes(900, 2);
  let deployed = false;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_url, opts = {}) => {
    const m = (opts.headers?.Range || '').match(/^bytes=(\d+)-(\d+)$/);
    const src = deployed ? v2 : v1;
    const start = Number(m[1]), end = Math.min(src.length - 1, Number(m[2]));
    if (!deployed && start === 0) deployed = true;
    return new Response(src.subarray(start, end + 1), {
      status: 206,
      headers: { 'content-range': `bytes ${start}-${end}/${src.length}` },
    });
  };
  try {
    const { bytes } = await loadAsset('https://example.test/redeploy.onnx', () => {}, { minBytes: 100, chunkBytes: 400, retries: 1, retryDelay: () => 0 });
    assert.deepEqual(bytes, v2);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('loadWasm validates WebAssembly magic header and rejects HTML error responses', async () => {
  clearPartials();
  const validWasm = makeBytes(256, 3);
  validWasm.set([0x00, 0x61, 0x73, 0x6d], 0);
  let calls = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    calls++;
    if (calls === 1) return new Response('<html>502 Bad Gateway</html>', { status: 200 });
    return new Response(validWasm, { status: 200, headers: { 'content-type': 'application/wasm' } });
  };
  try {
    const bytes = await loadWasm('https://example.test/ort.wasm', () => {}, { minBytes: 100, retries: 2, retryDelay: () => 0 });
    assert.deepEqual(bytes, validWasm);
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = realFetch;
  }
});
