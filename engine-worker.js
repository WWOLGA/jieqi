// Web Worker hosting the SOTA-Jieqi 2.0 WebAssembly SIMD128 engine.
// Runs all NNUE decompression, rules queries, and alpha-beta search off the main thread.

importScripts('./sota_jieqi.js');

let M = null;
let ready = false;

globalThis.onEngineInfo = function (line) {
  postMessage({ type: 'info', line });
};

async function initEngine(hashMb) {
  try {
    postMessage({ type: 'progress', pct: 5, label: 'Initializing WebAssembly engine...' });
    M = await CreateSotaJieqi();
    M._jq_init(hashMb || 32);

    postMessage({ type: 'progress', pct: 15, label: 'Loading SOTA-Jieqi 2.0 neural network (11.3 MB)...' });
    const resp = await fetch('./sota-final.nnue');
    if (!resp.ok) throw new Error('Failed to fetch sota-final.nnue: HTTP ' + resp.status);

    let bytes;
    const total = Number(resp.headers.get('content-length') || 11866610);
    if (resp.body && resp.body.getReader) {
      const reader = resp.body.getReader();
      const chunks = [];
      let received = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.byteLength;
        const pct = Math.min(82, 15 + Math.round((received / Math.max(total, 1)) * 67));
        postMessage({
          type: 'progress',
          pct,
          label: `Loading neural network (${(received / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MB)...`
        });
      }
      bytes = new Uint8Array(received);
      let off = 0;
      for (const c of chunks) {
        bytes.set(c, off);
        off += c.byteLength;
      }
    } else {
      bytes = new Uint8Array(await resp.arrayBuffer());
    }

    postMessage({ type: 'progress', pct: 86, label: 'Decompressing NNUE weights in WASM...' });
    const ptr = M._malloc(bytes.byteLength);
    if (!ptr) throw new Error('WASM out of memory allocating net buffer');
    M.HEAPU8.set(bytes, ptr);
    const loadJson = M.UTF8ToString(M._jq_load_net(ptr, bytes.byteLength));
    M._free(ptr);
    const loadRes = JSON.parse(loadJson);
    if (!loadRes.ok) throw new Error(loadRes.error || 'NNUE load failed');

    ready = true;
    postMessage({ type: 'progress', pct: 100, label: 'Ready' });
    postMessage({ type: 'ready', netInfo: loadRes });
  } catch (err) {
    postMessage({ type: 'error', message: String(err && err.message ? err.message : err) });
  }
}

onmessage = function (e) {
  const msg = e.data || {};
  if (msg.type === 'init') {
    initEngine(msg.hashMb || 32);
    return;
  }
  if (!ready || !M) {
    postMessage({ type: 'result', id: msg.id, error: 'Engine not ready' });
    return;
  }
  try {
    if (msg.type === 'positionInfo') {
      const raw = M.ccall('jq_position_info', 'string', ['string', 'string'], [msg.fen || '', msg.moves || '']);
      postMessage({ type: 'result', id: msg.id, data: JSON.parse(raw) });
    } else if (msg.type === 'search') {
      const raw = M.ccall(
        'jq_search',
        'string',
        ['string', 'string', 'number', 'number', 'number', 'number', 'number', 'number', 'number'],
        [
          msg.fen || '',
          msg.moves || '',
          msg.movetime || 0,
          msg.depth || 0,
          msg.nodes || 0,
          msg.wtime || 0,
          msg.btime || 0,
          msg.winc || 0,
          msg.binc || 0
        ]
      );
      postMessage({ type: 'result', id: msg.id, data: JSON.parse(raw) });
    } else if (msg.type === 'staticEval') {
      const cp = M.ccall('jq_static_eval', 'number', ['string', 'string'], [msg.fen || '', msg.moves || '']);
      postMessage({ type: 'result', id: msg.id, data: { cp } });
    } else if (msg.type === 'bench') {
      const raw = M.ccall('jq_bench', 'string', ['number'], [msg.depth || 8]);
      postMessage({ type: 'result', id: msg.id, data: JSON.parse(raw) });
    } else if (msg.type === 'setOptions') {
      if (typeof msg.hashMb === 'number') M._jq_set_hash(msg.hashMb);
      if (typeof msg.chaseRule === 'number') M._jq_set_chase_rule(msg.chaseRule);
      postMessage({ type: 'result', id: msg.id, data: { ok: true } });
    } else if (msg.type === 'clear') {
      M._jq_clear();
      postMessage({ type: 'result', id: msg.id, data: { ok: true } });
    }
  } catch (err) {
    postMessage({ type: 'result', id: msg.id, error: String(err && err.message ? err.message : err) });
  }
};
