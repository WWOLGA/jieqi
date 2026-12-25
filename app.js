// SOTA-Jieqi 2.0 Offline Webapp Controller
(() => {
  'use strict';

  const START_FEN = 'xxxxkxxxx/9/1x5x1/x1x1x1x1x/9/9/X1X1X1X1X/1X5X1/9/XXXXKXXXX w R2A2C2P5N2B2r2a2c2p5n2b2 0 1';
  const SLOTS = ['R', 'N', 'B', 'A', 'C', 'P']; // exact urn order in engine: ROOK, HORSE, ELEPHANT, ADVISOR, CANNON, SOLDIER
  const SLOT_COUNTS = [2, 2, 2, 2, 2, 5];

  const PIECE_LABEL = {
    K: '帥', R: '俥', N: '傌', B: '相', A: '仕', C: '炮', P: '兵', X: '暗',
    k: '將', r: '車', n: '馬', b: '象', a: '士', c: '砲', p: '卒', x: '暗'
  };
  const ROLE_NAME = { R: 'Rook', N: 'Horse', B: 'Elephant', A: 'Advisor', C: 'Cannon', P: 'Soldier' };

  // Movement role of each starting dark square (matches sota/src/tables.cpp)
  const DARK_ROLE_MAP = {
    a0: 'R', b0: 'N', c0: 'B', d0: 'A', f0: 'A', g0: 'B', h0: 'N', i0: 'R',
    b2: 'C', h2: 'C', a3: 'P', c3: 'P', e3: 'P', g3: 'P', i3: 'P',
    a9: 'r', b9: 'n', c9: 'b', d9: 'a', f9: 'a', g9: 'b', h9: 'n', i9: 'r',
    b7: 'c', h7: 'c', a6: 'p', c6: 'p', e6: 'p', g6: 'p', i6: 'p'
  };

  // --- Sound Engine (Web Audio API, 100% offline synthesized wooden clacks) ---
  let audioCtx = null;
  let soundOn = true;
  function playSound(kind) {
    if (!soundOn) return;
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const now = audioCtx.currentTime;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      if (kind === 'capture') {
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(210, now);
        osc.frequency.exponentialRampToValueAtTime(68, now + 0.09);
        gain.gain.setValueAtTime(0.32, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
      } else if (kind === 'check') {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(520, now);
        osc.frequency.exponentialRampToValueAtTime(340, now + 0.14);
        gain.gain.setValueAtTime(0.22, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
      } else if (kind === 'flip') {
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(360, now);
        osc.frequency.exponentialRampToValueAtTime(140, now + 0.07);
        gain.gain.setValueAtTime(0.24, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
      } else {
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(260, now);
        osc.frequency.exponentialRampToValueAtTime(95, now + 0.055);
        gain.gain.setValueAtTime(0.2, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.065);
      }
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now);
      osc.stop(now + 0.18);
    } catch (_) {}
  }

  // --- Worker RPC Layer ---
  let worker = null;
  let reqId = 0;
  let pending = new Map();
  let engineReady = false;
  let isSearching = false;
  let searchSeq = 0;
  let netInfo = null;

  function spawnWorker(hashMb = 32) {
    if (worker) {
      worker.terminate();
      for (const [, p] of pending) p.reject(new Error('cancelled'));
      pending.clear();
    }
    engineReady = false;
    isSearching = false;
    worker = new Worker('./engine-worker.js');
    return new Promise((resolve, reject) => {
      worker.onmessage = (e) => {
        const msg = e.data || {};
        if (msg.type === 'progress') {
          el.progressBar.style.width = msg.pct + '%';
          el.progressText.textContent = msg.label;
        } else if (msg.type === 'ready') {
          engineReady = true;
          netInfo = msg.netInfo;
          el.loadingOverlay.classList.add('hidden');
          const kb = (netInfo.fileBytes / 1048576).toFixed(1);
          el.netInfoText.textContent =
            `Active net: sota-final.nnue (${kb} MiB compressed → ${(netInfo.rawBytes / 1048576).toFixed(1)} MiB raw, ` +
            `W=${netInfo.width}, Wt=${netInfo.threatWidth}, decoded in ${netInfo.decodeMs} ms, md5 ${netInfo.md5.slice(0, 12)}…)`;
          setStatus('Ready', false);
          resolve(netInfo);
        } else if (msg.type === 'info') {
          handleEngineInfo(msg.line);
        } else if (msg.type === 'result') {
          const p = pending.get(msg.id);
          if (p) {
            pending.delete(msg.id);
            if (msg.error) p.reject(new Error(msg.error));
            else p.resolve(msg.data);
          }
        } else if (msg.type === 'error') {
          el.progressText.textContent = 'Error: ' + msg.message;
          reject(new Error(msg.message));
        }
      };
      worker.onerror = (err) => {
        el.progressText.textContent = 'Worker error: ' + err.message;
        reject(err);
      };
      worker.postMessage({ type: 'init', hashMb });
    });
  }

  function rpc(type, payload = {}) {
    return new Promise((resolve, reject) => {
      if (!worker || !engineReady) return reject(new Error('Engine not ready'));
      const id = ++reqId;
      pending.set(id, { resolve, reject });
      worker.postMessage({ type, id, ...payload });
    });
  }

  // --- Game State ---
  const state = {
    mode: 'play',          // 'play' | 'analyze'
    playerSide: 'w',       // 'w' | 'b' | 'none'
    capRule: 'hidden',     // 'hidden' | 'revealed'
    chaseRule: 1,          // 0 | 1 | 2
    flipped: false,
    showRoleHints: true,
    baseFen: START_FEN,
    moves: [],             // UCI Jieqi tokens passed to engine
    history: [],           // { token, from, to, mover, captured, reveal, capReveal, fenAfter }
    deal: {},              // secret map sq -> piece char (Play vs AI only)
    posInfo: null,         // latest jq_position_info
    board: new Array(90).fill(null),
    selectedSq: null,
    legalMap: new Map(),   // fromStr -> [toStr, ...]
    lastMove: null,        // { from, to }
    hintArrow: null,       // { from, to }
    evalRedCp: 0,
    evalMate: null,
    gameOver: false,
    gameOverText: '',
    capturedByRed: [],     // Black pieces captured by Red
    capturedByBlack: []    // Red pieces captured by Black
  };

  // --- DOM Refs ---
  const $ = (id) => document.getElementById(id);
  const el = {
    loadingOverlay: $('loadingOverlay'),
    progressBar: $('progressBar'),
    progressText: $('progressText'),
    tabPlay: $('tabPlay'),
    tabAnalyze: $('tabAnalyze'),
    btnSound: $('btnSound'),
    btnSettings: $('btnSettings'),
    boardSvg: $('boardSvg'),
    bannerToast: $('bannerToast'),
    evalBarRed: $('evalBarRed'),
    evalLabelTop: $('evalLabelTop'),
    evalLabelBot: $('evalLabelBot'),
    topDot: $('topDot'),
    botDot: $('botDot'),
    topName: $('topName'),
    botName: $('botName'),
    topTurnPill: $('topTurnPill'),
    botTurnPill: $('botTurnPill'),
    topCaptured: $('topCaptured'),
    botCaptured: $('botCaptured'),
    btnNewGame: $('btnNewGame'),
    btnUndo: $('btnUndo'),
    btnFlip: $('btnFlip'),
    btnHint: $('btnHint'),
    btnStop: $('btnStop'),
    statusPill: $('statusPill'),
    sideRow: $('sideRow'),
    capRuleRow: $('capRuleRow'),
    selPlayerSide: $('selPlayerSide'),
    selStrength: $('selStrength'),
    selCapRule: $('selCapRule'),
    selChaseRule: $('selChaseRule'),
    chkRoleHints: $('chkRoleHints'),
    engineSpeed: $('engineSpeed'),
    evalBig: $('evalBig'),
    evalDepth: $('evalDepth'),
    evalNodes: $('evalNodes'),
    pvLine: $('pvLine'),
    noCapCounter: $('noCapCounter'),
    redDarkBadge: $('redDarkBadge'),
    blackDarkBadge: $('blackDarkBadge'),
    redUrnGrid: $('redUrnGrid'),
    blackUrnGrid: $('blackUrnGrid'),
    moveList: $('moveList'),
    plyBadge: $('plyBadge'),
    revealModal: $('revealModal'),
    revealTitle: $('revealTitle'),
    revealSub: $('revealSub'),
    revealButtons: $('revealButtons'),
    capRevealSection: $('capRevealSection'),
    capRevealButtons: $('capRevealButtons'),
    btnRevealCancel: $('btnRevealCancel'),
    settingsModal: $('settingsModal'),
    btnCloseSettings: $('btnCloseSettings'),
    fenInput: $('fenInput'),
    btnCopyFen: $('btnCopyFen'),
    btnLoadFen: $('btnLoadFen'),
    selHash: $('selHash'),
    btnClearHash: $('btnClearHash'),
    btnBench8: $('btnBench8'),
    btnBench10: $('btnBench10'),
    benchOut: $('benchOut'),
    netInfoText: $('netInfoText')
  };

  // --- Helpers ---
  function sqToStr(s) {
    return String.fromCharCode(97 + (s % 9)) + String(Math.floor(s / 9));
  }
  function strToSq(str) {
    return (str.charCodeAt(1) - 48) * 9 + (str.charCodeAt(0) - 97);
  }
  function parseBoardFromFen(fen) {
    const arr = new Array(90).fill(null);
    const rows = fen.split(' ')[0].split('/');
    for (let i = 0; i < 10; i++) {
      const rank = 9 - i;
      let file = 0;
      for (const ch of rows[i]) {
        if (ch >= '1' && ch <= '9') {
          file += Number(ch);
        } else {
          arr[rank * 9 + file] = ch;
          file++;
        }
      }
    }
    return arr;
  }
  function pieceColor(ch) {
    if (!ch) return null;
    return ch === ch.toUpperCase() ? 'w' : 'b';
  }
  function isDark(ch) {
    return ch === 'X' || ch === 'x';
  }

  function shuffleSecure(arr) {
    const a = arr.slice();
    const rand = new Uint32Array(a.length);
    crypto.getRandomValues(rand);
    for (let i = a.length - 1; i > 0; i--) {
      const j = rand[i] % (i + 1);
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function createSecretDeal() {
    const redPool = [];
    const blackPool = [];
    for (let i = 0; i < SLOTS.length; i++) {
      for (let k = 0; k < SLOT_COUNTS[i]; k++) {
        redPool.push(SLOTS[i]);
        blackPool.push(SLOTS[i].toLowerCase());
      }
    }
    const redShuf = shuffleSecure(redPool);
    const blackShuf = shuffleSecure(blackPool);
    const deal = {};
    let ri = 0, bi = 0;
    for (const [sqStr, role] of Object.entries(DARK_ROLE_MAP)) {
      if (role === role.toUpperCase()) deal[sqStr] = redShuf[ri++];
      else deal[sqStr] = blackShuf[bi++];
    }
    return deal;
  }

  function setStatus(text, thinking) {
    el.statusPill.textContent = text;
    el.statusPill.className = 'status-pill ' + (thinking ? 'thinking' : 'ready');
    el.btnStop.classList.toggle('hidden', !thinking);
    el.btnHint.disabled = thinking || state.gameOver;
  }

  function showToast(text, durationMs = 2600) {
    el.bannerToast.textContent = text;
    el.bannerToast.classList.remove('hidden');
    clearTimeout(showToast._t);
    if (durationMs > 0) {
      showToast._t = setTimeout(() => el.bannerToast.classList.add('hidden'), durationMs);
    }
  }

  function getStrengthParams() {
    const v = el.selStrength.value;
    if (v.startsWith('mt:')) return { movetime: Number(v.slice(3)), depth: 0 };
    if (v.startsWith('d:')) return { movetime: 0, depth: Number(v.slice(2)) };
    return { movetime: 1200, depth: 0 };
  }

  // --- Evaluation Formatting & Bar ---
  function updateEvalDisplay(cpFromStm, stm, isMate, matePlies, depth, nodes, nps, pvArr) {
    // Convert to Red's perspective for the eval bar
    const sign = stm === 'w' ? 1 : -1;
    let redCp = cpFromStm * sign;
    let displayStr;
    if (isMate) {
      const mSign = matePlies * sign;
      displayStr = (mSign > 0 ? '+M' : '-M') + Math.abs(matePlies);
      redCp = mSign > 0 ? 10000 : -10000;
      state.evalMate = mSign;
    } else {
      state.evalMate = null;
      const pawns = (redCp / 100).toFixed(2);
      displayStr = (redCp > 0 ? '+' : '') + pawns;
    }
    state.evalRedCp = redCp;

    // Smooth logistic win-probability mapping for bar height/width
    const winProb = 1 / (1 + Math.exp(-redCp / 340));
    const redPct = Math.max(4, Math.min(96, Math.round(winProb * 100)));
    const isMobile = window.matchMedia('(max-width: 920px)').matches;
    if (isMobile) {
      el.evalBarRed.style.width = redPct + '%';
      el.evalBarRed.style.height = '100%';
    } else {
      el.evalBarRed.style.height = redPct + '%';
      el.evalBarRed.style.width = '100%';
    }

    const shortStr = isMate
      ? (state.evalMate > 0 ? 'M' : '-M') + Math.abs(matePlies)
      : (redCp >= 0 ? '+' : '') + (redCp / 100).toFixed(1);
    if (redCp >= 0) {
      el.evalLabelBot.textContent = shortStr;
      el.evalLabelTop.textContent = '';
    } else {
      el.evalLabelTop.textContent = shortStr;
      el.evalLabelBot.textContent = '';
    }

    el.evalBig.textContent = displayStr;
    if (depth) el.evalDepth.textContent = 'Depth ' + depth;
    if (nodes != null) el.evalNodes.textContent = 'Nodes ' + Number(nodes).toLocaleString();
    if (nps != null) el.engineSpeed.textContent = Math.round(nps / 1000) + 'k nps';
    if (pvArr && pvArr.length) el.pvLine.textContent = pvArr.slice(0, 10).join(' ');
  }

  function handleEngineInfo(line) {
    // Parse UCI info line: info depth 12 seldepth 18 score cp 45 nodes 12345 nps 320000 pv h2e2 ...
    const dMatch = line.match(/\bdepth\s+(\d+)/);
    const cpMatch = line.match(/\bscore\s+cp\s+(-?\d+)/);
    const mateMatch = line.match(/\bscore\s+mate\s+(-?\d+)/);
    const nodesMatch = line.match(/\bnodes\s+(\d+)/);
    const npsMatch = line.match(/\bnps\s+(\d+)/);
    const pvMatch = line.match(/\bpv\s+(.+)$/);
    if (!dMatch || (!cpMatch && !mateMatch)) return;
    const stm = state.posInfo ? state.posInfo.stm : 'w';
    const isMate = Boolean(mateMatch);
    const scoreVal = isMate ? Number(mateMatch[1]) : Number(cpMatch[1]);
    updateEvalDisplay(
      scoreVal,
      stm,
      isMate,
      isMate ? scoreVal : 0,
      Number(dMatch[1]),
      nodesMatch ? Number(nodesMatch[1]) : null,
      npsMatch ? Number(npsMatch[1]) : null,
      pvMatch ? pvMatch[1].trim().split(/\s+/) : null
    );
  }

  // --- SVG Board Rendering ---
  const PAD_X = 50;
  const PAD_Y = 50;
  const CELL = 100;

  function sqToXY(s) {
    const f = s % 9;
    const r = Math.floor(s / 9);
    const col = state.flipped ? 8 - f : f;
    const row = state.flipped ? r : 9 - r;
    return { x: PAD_X + col * CELL, y: PAD_Y + row * CELL };
  }

  function svgEl(tag, attrs = {}, parent = null) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    if (parent) parent.appendChild(node);
    return node;
  }

  function drawStarMark(parent, col, row) {
    const cx = PAD_X + col * CELL;
    const cy = PAD_Y + row * CELL;
    const g = 10, len = 18;
    const sides = [];
    if (col > 0) sides.push([-1, -1], [-1, 1]);
    if (col < 8) sides.push([1, -1], [1, 1]);
    for (const [dx, dy] of sides) {
      const sx = cx + dx * g;
      const sy = cy + dy * g;
      svgEl('path', {
        d: `M ${sx + dx * len} ${sy} L ${sx} ${sy} L ${sx} ${sy + dy * len}`,
        fill: 'none',
        stroke: '#5b391c',
        'stroke-width': 2.2
      }, parent);
    }
  }

  function renderBoard() {
    const svg = el.boardSvg;
    svg.innerHTML = '';

    // Defs (wood grain gradient, piece disc gradients, arrow marker)
    const defs = svgEl('defs', {}, svg);
    const bgGrad = svgEl('linearGradient', { id: 'woodBg', x1: '0%', y1: '0%', x2: '100%', y2: '100%' }, defs);
    svgEl('stop', { offset: '0%', 'stop-color': '#e2be86' }, bgGrad);
    svgEl('stop', { offset: '55%', 'stop-color': '#d2a566' }, bgGrad);
    svgEl('stop', { offset: '100%', 'stop-color': '#be8d4f' }, bgGrad);

    const ivoryGrad = svgEl('radialGradient', { id: 'ivoryDisc', cx: '35%', cy: '30%', r: '70%' }, defs);
    svgEl('stop', { offset: '0%', 'stop-color': '#fff9eb' }, ivoryGrad);
    svgEl('stop', { offset: '70%', 'stop-color': '#ebd1a7' }, ivoryGrad);
    svgEl('stop', { offset: '100%', 'stop-color': '#c19660' }, ivoryGrad);

    const darkRedGrad = svgEl('radialGradient', { id: 'darkRedDisc', cx: '34%', cy: '28%', r: '72%' }, defs);
    svgEl('stop', { offset: '0%', 'stop-color': '#7e2a24' }, darkRedGrad);
    svgEl('stop', { offset: '65%', 'stop-color': '#4e1612' }, darkRedGrad);
    svgEl('stop', { offset: '100%', 'stop-color': '#2b0b09' }, darkRedGrad);

    const darkBlackGrad = svgEl('radialGradient', { id: 'darkBlackDisc', cx: '34%', cy: '28%', r: '72%' }, defs);
    svgEl('stop', { offset: '0%', 'stop-color': '#3e4c5c' }, darkBlackGrad);
    svgEl('stop', { offset: '65%', 'stop-color': '#222a34' }, darkBlackGrad);
    svgEl('stop', { offset: '100%', 'stop-color': '#11161c' }, darkBlackGrad);

    const marker = svgEl('marker', {
      id: 'hintArrowHead', markerWidth: 6, markerHeight: 6, refX: 4.2, refY: 3, orient: 'auto'
    }, defs);
    svgEl('path', { d: 'M0,0.6 L5.2,3 L0,5.4 Z', fill: 'rgba(65, 196, 120, 0.88)' }, marker);

    // Background & outer frame
    svgEl('rect', { x: 0, y: 0, width: 900, height: 1000, fill: 'url(#woodBg)' }, svg);
    svgEl('rect', {
      x: 36, y: 36, width: 828, height: 928, fill: 'none', stroke: '#4d2e14', 'stroke-width': 4
    }, svg);

    // Grid lines
    const grid = svgEl('g', { stroke: '#553418', 'stroke-width': 2.2 }, svg);
    for (let r = 0; r < 10; r++) {
      const y = PAD_Y + r * CELL;
      svgEl('line', { x1: PAD_X, y1: y, x2: PAD_X + 8 * CELL, y2: y }, grid);
    }
    for (let c = 0; c < 9; c++) {
      const x = PAD_X + c * CELL;
      if (c === 0 || c === 8) {
        svgEl('line', { x1: x, y1: PAD_Y, x2: x, y2: PAD_Y + 9 * CELL }, grid);
      } else {
        svgEl('line', { x1: x, y1: PAD_Y, x2: x, y2: PAD_Y + 4 * CELL }, grid);
        svgEl('line', { x1: x, y1: PAD_Y + 5 * CELL, x2: x, y2: PAD_Y + 9 * CELL }, grid);
      }
    }
    // Palaces X
    svgEl('line', { x1: PAD_X + 3 * CELL, y1: PAD_Y, x2: PAD_X + 5 * CELL, y2: PAD_Y + 2 * CELL }, grid);
    svgEl('line', { x1: PAD_X + 5 * CELL, y1: PAD_Y, x2: PAD_X + 3 * CELL, y2: PAD_Y + 2 * CELL }, grid);
    svgEl('line', { x1: PAD_X + 3 * CELL, y1: PAD_Y + 7 * CELL, x2: PAD_X + 5 * CELL, y2: PAD_Y + 9 * CELL }, grid);
    svgEl('line', { x1: PAD_X + 5 * CELL, y1: PAD_Y + 7 * CELL, x2: PAD_X + 3 * CELL, y2: PAD_Y + 9 * CELL }, grid);

    // Star markers
    const stars = [
      [1, 2], [7, 2], [0, 3], [2, 3], [4, 3], [6, 3], [8, 3],
      [1, 7], [7, 7], [0, 6], [2, 6], [4, 6], [6, 6], [8, 6]
    ];
    for (const [c, r] of stars) drawStarMark(svg, c, r);

    // River labels
    const riverG = svgEl('g', {
      fill: '#5c391b',
      'font-family': 'Kaiti SC, STKaiti, KaiTi, Songti SC, Noto Serif CJK SC, serif',
      'font-size': 44,
      'font-weight': 700,
      opacity: 0.72,
      'text-anchor': 'middle'
    }, svg);
    const leftText = state.flipped ? '漢   界' : '楚   河';
    const rightText = state.flipped ? '楚   河' : '漢   界';
    const t1 = svgEl('text', { x: PAD_X + 2 * CELL, y: PAD_Y + 4.66 * CELL }, riverG);
    t1.textContent = leftText;
    const t2 = svgEl('text', { x: PAD_X + 6 * CELL, y: PAD_Y + 4.66 * CELL }, riverG);
    t2.textContent = rightText;

    // Coordinates (subtle)
    const coordG = svgEl('g', {
      fill: '#603d1f', 'font-family': 'ui-monospace, monospace', 'font-size': 16, opacity: 0.65
    }, svg);
    for (let col = 0; col < 9; col++) {
      const f = state.flipped ? 8 - col : col;
      const t = svgEl('text', { x: PAD_X + col * CELL, y: 988, 'text-anchor': 'middle' }, coordG);
      t.textContent = String.fromCharCode(97 + f);
    }
    for (let row = 0; row < 10; row++) {
      const r = state.flipped ? row : 9 - row;
      const t = svgEl('text', { x: 16, y: PAD_Y + row * CELL + 5, 'text-anchor': 'middle' }, coordG);
      t.textContent = String(r);
    }

    // Last Move highlights
    if (state.lastMove) {
      for (const sqStr of [state.lastMove.from, state.lastMove.to]) {
        const { x, y } = sqToXY(strToSq(sqStr));
        svgEl('rect', {
          x: x - 44, y: y - 44, width: 88, height: 88, rx: 14,
          fill: 'rgba(240, 192, 65, 0.28)',
          stroke: 'rgba(218, 152, 32, 0.8)',
          'stroke-width': 3
        }, svg);
      }
    }

    // Check halo on king
    if (state.posInfo && state.posInfo.inCheck) {
      const kingChar = state.posInfo.stm === 'w' ? 'K' : 'k';
      const kIdx = state.board.indexOf(kingChar);
      if (kIdx >= 0) {
        const { x, y } = sqToXY(kIdx);
        svgEl('circle', {
          cx: x, cy: y, r: 47,
          fill: 'rgba(220, 38, 38, 0.28)',
          stroke: '#ef4444',
          'stroke-width': 5
        }, svg);
      }
    }

    // Selected square ring
    if (state.selectedSq !== null) {
      const { x, y } = sqToXY(state.selectedSq);
      svgEl('circle', {
        cx: x, cy: y, r: 46,
        fill: 'rgba(76, 175, 115, 0.16)',
        stroke: '#2bb673',
        'stroke-width': 5
      }, svg);
    }

    // Pieces layer
    const piecesG = svgEl('g', {}, svg);
    for (let s = 0; s < 90; s++) {
      const ch = state.board[s];
      if (!ch) continue;
      const { x, y } = sqToXY(s);
      const isRed = pieceColor(ch) === 'w';
      const dark = isDark(ch);
      const pg = svgEl('g', { style: 'cursor:pointer' }, piecesG);

      // Soft drop shadow
      svgEl('circle', { cx: x + 2, cy: y + 4, r: 41, fill: 'rgba(24, 12, 5, 0.36)' }, pg);

      if (dark) {
        svgEl('circle', {
          cx: x, cy: y, r: 40,
          fill: isRed ? 'url(#darkRedDisc)' : 'url(#darkBlackDisc)',
          stroke: isRed ? '#c8685c' : '#73889e',
          'stroke-width': 3
        }, pg);
        svgEl('circle', {
          cx: x, cy: y, r: 32,
          fill: 'none',
          stroke: isRed ? 'rgba(255, 200, 170, 0.38)' : 'rgba(190, 215, 240, 0.35)',
          'stroke-width': 1.8,
          'stroke-dasharray': '5 4'
        }, pg);
        const label = svgEl('text', {
          x, y: y + 13,
          'text-anchor': 'middle',
          'font-family': 'Kaiti SC, STKaiti, KaiTi, Songti SC, Noto Serif CJK SC, serif',
          'font-size': 36,
          'font-weight': 700,
          fill: isRed ? '#f5cbb7' : '#c8d7e8',
          'pointer-events': 'none'
        }, pg);
        label.textContent = '暗';

        if (state.showRoleHints) {
          const sqStr = sqToStr(s);
          const roleChar = DARK_ROLE_MAP[sqStr];
          if (roleChar) {
            svgEl('circle', {
              cx: x + 25, cy: y - 24, r: 12,
              fill: '#1b1410',
              stroke: isRed ? '#d47e6e' : '#859cb5',
              'stroke-width': 1.5
            }, pg);
            const rt = svgEl('text', {
              x: x + 25, y: y - 19,
              'text-anchor': 'middle',
              'font-family': 'Kaiti SC, STKaiti, KaiTi, Songti SC, Noto Serif CJK SC, serif',
              'font-size': 15,
              'font-weight': 700,
              fill: isRed ? '#f5b8a8' : '#c8daee',
              'pointer-events': 'none'
            }, pg);
            rt.textContent = PIECE_LABEL[roleChar];
          }
        }
      } else {
        const ink = isRed ? '#b81d18' : '#18222c';
        svgEl('circle', {
          cx: x, cy: y, r: 40,
          fill: 'url(#ivoryDisc)',
          stroke: '#754c24',
          'stroke-width': 2.5
        }, pg);
        svgEl('circle', {
          cx: x, cy: y, r: 33,
          fill: 'none',
          stroke: ink,
          'stroke-width': 2.2,
          opacity: 0.85
        }, pg);
        const txt = svgEl('text', {
          x, y: y + 15,
          'text-anchor': 'middle',
          'font-family': 'Kaiti SC, STKaiti, KaiTi, Songti SC, Noto Serif CJK SC, serif',
          'font-size': 44,
          'font-weight': 700,
          fill: ink,
          'pointer-events': 'none'
        }, pg);
        txt.textContent = PIECE_LABEL[ch] || ch;
      }
    }

    // Legal destination markers for selected piece
    if (state.selectedSq !== null) {
      const dests = state.legalMap.get(sqToStr(state.selectedSq)) || [];
      for (const toStr of dests) {
        const toSq = strToSq(toStr);
        const { x, y } = sqToXY(toSq);
        if (state.board[toSq]) {
          svgEl('circle', {
            cx: x, cy: y, r: 42,
            fill: 'none',
            stroke: '#2bd47d',
            'stroke-width': 5.5,
            'stroke-dasharray': '10 6',
            'pointer-events': 'none'
          }, svg);
        } else {
          svgEl('circle', {
            cx: x, cy: y, r: 14,
            fill: 'rgba(43, 212, 125, 0.78)',
            stroke: '#10492b',
            'stroke-width': 2,
            'pointer-events': 'none'
          }, svg);
        }
      }
    }

    // Hint Arrow
    if (state.hintArrow) {
      const a = sqToXY(strToSq(state.hintArrow.from));
      const b = sqToXY(strToSq(state.hintArrow.to));
      const dx = b.x - a.x, dy = b.y - a.y;
      const dist = Math.hypot(dx, dy) || 1;
      const sx = a.x + (dx / dist) * 20;
      const sy = a.y + (dy / dist) * 20;
      const ex = b.x - (dx / dist) * 24;
      const ey = b.y - (dy / dist) * 24;
      svgEl('line', {
        x1: sx, y1: sy, x2: ex, y2: ey,
        stroke: 'rgba(65, 196, 120, 0.82)',
        'stroke-width': 13,
        'stroke-linecap': 'round',
        'marker-end': 'url(#hintArrowHead)',
        'pointer-events': 'none'
      }, svg);
    }

    // Invisible click targets for all 90 intersections
    const hitG = svgEl('g', {}, svg);
    for (let s = 0; s < 90; s++) {
      const { x, y } = sqToXY(s);
      const hit = svgEl('rect', {
        x: x - 48, y: y - 48, width: 96, height: 96,
        fill: 'transparent', style: 'cursor:pointer'
      }, hitG);
      hit.addEventListener('click', () => onSquareClick(s));
    }
  }

  // --- Side Panel / HUD Rendering ---
  function renderHUD() {
    const info = state.posInfo;
    if (!info) return;

    // Player strips (top vs bottom depending on flip)
    const topColor = state.flipped ? 'w' : 'b';
    const botColor = state.flipped ? 'b' : 'w';
    const labelFor = (c) => {
      const base = c === 'w' ? 'Red' : 'Black';
      if (state.mode === 'analyze') return base + ' (Analysis)';
      if (state.playerSide === 'none') return base + ' (SOTA-Jieqi)';
      return c === state.playerSide ? base + ' (You)' : base + ' (SOTA-Jieqi)';
    };
    el.topDot.className = 'side-dot ' + (topColor === 'w' ? 'red' : 'black');
    el.botDot.className = 'side-dot ' + (botColor === 'w' ? 'red' : 'black');
    el.topName.textContent = labelFor(topColor);
    el.botName.textContent = labelFor(botColor);

    const topActive = !state.gameOver && info.stm === topColor;
    const botActive = !state.gameOver && info.stm === botColor;
    el.topTurnPill.classList.toggle('hidden', !topActive);
    el.botTurnPill.classList.toggle('hidden', !botActive);
    const activeText = (c) => {
      if (state.mode === 'play' && state.playerSide !== c) return 'Thinking...';
      return info.inCheck ? 'In Check!' : 'To move';
    };
    if (topActive) el.topTurnPill.textContent = activeText(topColor);
    if (botActive) el.botTurnPill.textContent = activeText(botColor);

    const renderCap = (container, list) => {
      container.innerHTML = '';
      for (const ch of list) {
        const span = document.createElement('span');
        const dark = isDark(ch);
        span.className = 'cap-chip ' + (dark ? 'dark' : pieceColor(ch) === 'w' ? 'red' : 'black');
        span.textContent = PIECE_LABEL[ch] || ch;
        container.appendChild(span);
      }
    };
    renderCap(el.topCaptured, topColor === 'w' ? state.capturedByRed : state.capturedByBlack);
    renderCap(el.botCaptured, botColor === 'w' ? state.capturedByRed : state.capturedByBlack);

    // Urn grids
    el.noCapCounter.textContent = `80-ply: ${info.noCapture}/80`;
    el.redDarkBadge.textContent = `(${info.darkCount[0]} on board)`;
    el.blackDarkBadge.textContent = `(${info.darkCount[1]} on board)`;

    const renderUrn = (grid, counts, isRed) => {
      grid.innerHTML = '';
      for (let i = 0; i < 6; i++) {
        const ch = isRed ? SLOTS[i] : SLOTS[i].toLowerCase();
        const c = counts[i];
        const cell = document.createElement('div');
        cell.className = 'urn-cell' + (c === 0 ? ' zero' : '');
        cell.innerHTML = `<div class="urn-char ${isRed ? 'red-text' : 'black-text'}">${PIECE_LABEL[ch]}</div>` +
                         `<div class="urn-cnt">×${c}</div>`;
        grid.appendChild(cell);
      }
    };
    renderUrn(el.redUrnGrid, info.urn.w, true);
    renderUrn(el.blackUrnGrid, info.urn.b, false);

    // Move history
    el.plyBadge.textContent = `${state.history.length} plies`;
    el.moveList.innerHTML = '';
    for (let i = 0; i < state.history.length; i += 2) {
      const row = document.createElement('div');
      row.className = 'move-row';
      const num = Math.floor(i / 2) + 1;
      const m1 = state.history[i];
      const m2 = state.history[i + 1];
      const fmt = (h) => {
        if (!h) return '';
        let s = h.from + '→' + h.to;
        if (h.reveal) s += '(' + PIECE_LABEL[h.reveal] + ')';
        if (h.captured) s += '×' + (h.capReveal ? PIECE_LABEL[h.capReveal] : PIECE_LABEL[h.captured]);
        return s;
      };
      row.innerHTML =
        `<span class="move-num">${num}.</span>` +
        `<span class="move-tok ${m1.reveal ? 'reveal' : ''}">${fmt(m1)}</span>` +
        `<span class="move-tok ${m2 && m2.reveal ? 'reveal' : ''}">${fmt(m2)}</span>`;
      el.moveList.appendChild(row);
    }
    el.moveList.scrollTop = el.moveList.scrollHeight;

    el.fenInput.value = info.fen;
    el.btnUndo.disabled = state.history.length === 0;
  }

  // --- Position Sync & Game Loop ---
  async function syncPosition() {
    const info = await rpc('positionInfo', {
      fen: state.baseFen,
      moves: state.moves.join(' ')
    });
    if (!info.ok) throw new Error(info.error || 'Invalid position');
    state.posInfo = info;
    state.board = parseBoardFromFen(info.fen);
    state.legalMap.clear();
    for (const mv of info.moves) {
      const from = mv.slice(0, 2);
      const to = mv.slice(2, 4);
      if (!state.legalMap.has(from)) state.legalMap.set(from, []);
      state.legalMap.get(from).push(to);
    }

    state.gameOver = Boolean(info.status);
    state.gameOverText = '';
    if (info.status) {
      const stmName = info.stm === 'w' ? 'Red' : 'Black';
      const oppName = info.stm === 'w' ? 'Black' : 'Red';
      if (info.status === 'checkmate') state.gameOverText = `Checkmate! ${oppName} wins`;
      else if (info.status === 'stalemate') state.gameOverText = `No legal moves! ${oppName} wins`;
      else if (info.status === 'rep_win') state.gameOverText = `Perpetual rule! ${stmName} wins`;
      else if (info.status === 'rep_loss') state.gameOverText = `Perpetual rule! ${oppName} wins`;
      else if (info.status === 'draw_80') state.gameOverText = 'Draw (80-ply no capture)';
      else state.gameOverText = 'Draw by repetition';
      showToast(state.gameOverText, 0);
    } else {
      el.bannerToast.classList.add('hidden');
    }

    renderBoard();
    renderHUD();
    setStatus(state.gameOver ? 'Game Over' : 'Ready', false);
  }

  function isHumanTurn() {
    if (!state.posInfo || state.gameOver) return false;
    if (state.mode === 'analyze') return true;
    return state.posInfo.stm === state.playerSide;
  }

  async function applyMove(fromStr, toStr, revealChar = '', capRevealChar = '') {
    const fromSq = strToSq(fromStr);
    const toSq = strToSq(toStr);
    const mover = state.board[fromSq];
    const captured = state.board[toSq];
    const token = fromStr + toStr + revealChar + capRevealChar;

    state.moves.push(token);
    state.history.push({
      token,
      from: fromStr,
      to: toStr,
      mover,
      captured,
      reveal: revealChar,
      capReveal: capRevealChar
    });
    if (captured) {
      const displayCap = capRevealChar || captured;
      if (pieceColor(mover) === 'w') state.capturedByRed.push(displayCap);
      else state.capturedByBlack.push(displayCap);
    }
    state.lastMove = { from: fromStr, to: toStr };
    state.selectedSq = null;
    state.hintArrow = null;

    await syncPosition();

    if (state.posInfo.inCheck) playSound('check');
    else if (captured) playSound('capture');
    else if (revealChar) playSound('flip');
    else playSound('move');

    maybeTriggerAI();
  }

  function onSquareClick(sq) {
    if (!engineReady || isSearching || state.gameOver || !isHumanTurn()) return;
    const ch = state.board[sq];
    const stm = state.posInfo.stm;
    const sqStr = sqToStr(sq);

    if (state.selectedSq !== null) {
      const fromStr = sqToStr(state.selectedSq);
      const dests = state.legalMap.get(fromStr) || [];
      if (dests.includes(sqStr)) {
        handlePlayerMoveAttempt(fromStr, sqStr);
        return;
      }
      if (sq === state.selectedSq) {
        state.selectedSq = null;
        renderBoard();
        return;
      }
    }

    if (ch && pieceColor(ch) === stm && state.legalMap.has(sqStr)) {
      state.selectedSq = sq;
      renderBoard();
    } else {
      state.selectedSq = null;
      renderBoard();
    }
  }

  function handlePlayerMoveAttempt(fromStr, toStr) {
    const fromSq = strToSq(fromStr);
    const toSq = strToSq(toStr);
    const mover = state.board[fromSq];
    const victim = state.board[toSq];
    const moverDark = isDark(mover);
    const victimDark = victim && isDark(victim);

    if (state.mode === 'play') {
      const rev = moverDark ? (state.deal[fromStr] || '') : '';
      const capRev = (victimDark && state.capRule === 'revealed') ? (state.deal[toStr] || '') : '';
      applyMove(fromStr, toStr, rev, capRev);
      return;
    }

    // Analysis / Real-Board mode: ask user for dark mover reveal (and optional dark capture identity)
    if (moverDark) {
      openRevealModal(fromStr, toStr, state.posInfo.stm, victimDark);
    } else if (victimDark) {
      openCaptureOnlyModal(fromStr, toStr, state.posInfo.stm);
    } else {
      applyMove(fromStr, toStr, '', '');
    }
  }

  function openRevealModal(fromStr, toStr, stm, victimDark) {
    const opp = stm === 'w' ? 'b' : 'w';
    const urn = state.posInfo.urn[stm];
    const total = urn.reduce((a, b) => a + b, 0) || 1;
    let selectedCap = '';

    el.revealTitle.textContent = `Reveal ${stm === 'w' ? 'Red' : 'Black'} Piece (${fromStr} → ${toStr})`;
    el.revealSub.textContent = 'Choose the piece identity revealed from the remaining urn:';
    el.revealButtons.innerHTML = '';

    if (victimDark) {
      el.capRevealSection.classList.remove('hidden');
      const oppUrn = state.posInfo.urn[opp];
      el.capRevealButtons.innerHTML = '';
      const makeOpt = (label, val) => {
        const b = document.createElement('button');
        b.className = 'cap-opt' + (val === '' ? ' selected' : '');
        b.textContent = label;
        b.onclick = () => {
          selectedCap = val;
          for (const sib of el.capRevealButtons.children) sib.classList.remove('selected');
          b.classList.add('selected');
        };
        el.capRevealButtons.appendChild(b);
      };
      makeOpt('Unknown (暗)', '');
      for (let i = 0; i < 6; i++) {
        if (oppUrn[i] <= 0) continue;
        const ch = opp === 'w' ? SLOTS[i] : SLOTS[i].toLowerCase();
        makeOpt(`${PIECE_LABEL[ch]} (${oppUrn[i]})`, ch);
      }
    } else {
      el.capRevealSection.classList.add('hidden');
    }

    for (let i = 0; i < 6; i++) {
      if (urn[i] <= 0) continue;
      const ch = stm === 'w' ? SLOTS[i] : SLOTS[i].toLowerCase();
      const pct = Math.round((urn[i] / total) * 100);
      const btn = document.createElement('button');
      btn.className = 'reveal-choice';
      btn.innerHTML =
        `<span class="r-char ${stm === 'w' ? 'red-text' : 'black-text'}">${PIECE_LABEL[ch]}</span>` +
        `<span class="r-meta">${ROLE_NAME[SLOTS[i]]}</span>` +
        `<span class="r-meta">×${urn[i]} • ${pct}%</span>`;
      btn.onclick = () => {
        el.revealModal.classList.add('hidden');
        applyMove(fromStr, toStr, ch, selectedCap);
      };
      el.revealButtons.appendChild(btn);
    }

    el.revealModal.classList.remove('hidden');
  }

  function openCaptureOnlyModal(fromStr, toStr, stm) {
    const opp = stm === 'w' ? 'b' : 'w';
    const oppUrn = state.posInfo.urn[opp];
    el.revealTitle.textContent = `Captured Face-Down Piece (${fromStr} × ${toStr})`;
    el.revealSub.textContent = 'Did you observe the captured piece identity?';
    el.capRevealSection.classList.add('hidden');
    el.revealButtons.innerHTML = '';

    const unk = document.createElement('button');
    unk.className = 'reveal-choice';
    unk.innerHTML = `<span class="r-char">暗</span><span class="r-meta">Unknown</span><span class="r-meta">Keep in urn</span>`;
    unk.onclick = () => {
      el.revealModal.classList.add('hidden');
      applyMove(fromStr, toStr, '', '');
    };
    el.revealButtons.appendChild(unk);

    for (let i = 0; i < 6; i++) {
      if (oppUrn[i] <= 0) continue;
      const ch = opp === 'w' ? SLOTS[i] : SLOTS[i].toLowerCase();
      const btn = document.createElement('button');
      btn.className = 'reveal-choice';
      btn.innerHTML =
        `<span class="r-char ${opp === 'w' ? 'red-text' : 'black-text'}">${PIECE_LABEL[ch]}</span>` +
        `<span class="r-meta">${ROLE_NAME[SLOTS[i]]}</span>` +
        `<span class="r-meta">×${oppUrn[i]}</span>`;
      btn.onclick = () => {
        el.revealModal.classList.add('hidden');
        applyMove(fromStr, toStr, '', ch);
      };
      el.revealButtons.appendChild(btn);
    }
    el.revealModal.classList.remove('hidden');
  }

  // --- AI Search & Hint ---
  async function runSearch(forHint = false) {
    if (!engineReady || isSearching || state.gameOver) return;
    isSearching = true;
    const mySeq = ++searchSeq;
    setStatus(forHint ? 'Analyzing...' : 'Thinking...', true);
    renderHUD();

    try {
      const { movetime, depth } = getStrengthParams();
      const res = await rpc('search', {
        fen: state.baseFen,
        moves: state.moves.join(' '),
        movetime,
        depth
      });
      if (mySeq !== searchSeq) return;
      isSearching = false;
      setStatus('Ready', false);

      if (!res.ok || !res.best || res.best === '0000') {
        renderHUD();
        return;
      }

      const stm = state.posInfo.stm;
      const isMate = Math.abs(res.score) >= 31000;
      const matePlies = isMate ? Math.ceil((32000 - Math.abs(res.score)) / 2) * Math.sign(res.score) : 0;
      updateEvalDisplay(res.score, stm, isMate, matePlies, res.depth, res.nodes, res.nps, res.pv);

      const fromStr = res.best.slice(0, 2);
      const toStr = res.best.slice(2, 4);

      if (forHint) {
        state.hintArrow = { from: fromStr, to: toStr };
        renderBoard();
        renderHUD();
      } else {
        const fromSq = strToSq(fromStr);
        const toSq = strToSq(toStr);
        const moverDark = isDark(state.board[fromSq]);
        const victimDark = state.board[toSq] && isDark(state.board[toSq]);
        const rev = moverDark ? (state.deal[fromStr] || '') : '';
        const capRev = (victimDark && state.capRule === 'revealed') ? (state.deal[toStr] || '') : '';
        await applyMove(fromStr, toStr, rev, capRev);
      }
    } catch (err) {
      if (mySeq === searchSeq) {
        isSearching = false;
        setStatus('Ready', false);
        renderHUD();
      }
    }
  }

  function maybeTriggerAI() {
    if (state.mode !== 'play' || state.gameOver || !state.posInfo) return;
    if (state.playerSide === 'none' || state.posInfo.stm !== state.playerSide) {
      setTimeout(() => runSearch(false), 120);
    }
  }

  async function stopSearchAndRespawn() {
    if (!isSearching) return;
    searchSeq++;
    isSearching = false;
    setStatus('Restarting...', true);
    await spawnWorker(Number(el.selHash.value) || 32);
    await rpc('setOptions', { chaseRule: state.chaseRule });
    setStatus('Ready', false);
    renderHUD();
  }

  // --- New Game / Undo / Mode Switch ---
  async function startNewGame(customFen = START_FEN) {
    if (isSearching) await stopSearchAndRespawn();
    state.baseFen = customFen;
    state.moves = [];
    state.history = [];
    state.capturedByRed = [];
    state.capturedByBlack = [];
    state.selectedSq = null;
    state.lastMove = null;
    state.hintArrow = null;
    state.deal = createSecretDeal();
    el.pvLine.textContent = 'Principal variation will appear here.';
    el.evalBig.textContent = '0.00';
    el.evalDepth.textContent = 'Depth —';
    el.evalNodes.textContent = 'Nodes —';
    el.engineSpeed.textContent = '—';
    updateEvalDisplay(0, 'w', false, 0, null, null, null, null);

    await rpc('clear');
    await syncPosition();
    maybeTriggerAI();
  }

  async function undoMove() {
    if (isSearching) await stopSearchAndRespawn();
    if (state.history.length === 0) return;

    const popOne = () => {
      const h = state.history.pop();
      state.moves.pop();
      if (h && h.captured) {
        if (pieceColor(h.mover) === 'w') state.capturedByRed.pop();
        else state.capturedByBlack.pop();
      }
    };

    popOne();
    if (state.mode === 'play' && state.playerSide !== 'none' && state.history.length > 0) {
      // Pop back to player's turn if we just undid the AI's reply
      const info = await rpc('positionInfo', { fen: state.baseFen, moves: state.moves.join(' ') });
      if (info.ok && info.stm !== state.playerSide && state.history.length > 0) {
        popOne();
      }
    }

    const prev = state.history[state.history.length - 1];
    state.lastMove = prev ? { from: prev.from, to: prev.to } : null;
    state.selectedSq = null;
    state.hintArrow = null;
    await syncPosition();
  }

  function setMode(mode) {
    state.mode = mode;
    el.tabPlay.classList.toggle('active', mode === 'play');
    el.tabAnalyze.classList.toggle('active', mode === 'analyze');
    el.sideRow.classList.toggle('hidden', mode !== 'play');
    el.capRuleRow.classList.toggle('hidden', mode !== 'play');
    el.btnHint.textContent = mode === 'analyze' ? 'Analyze' : 'Hint';
    renderHUD();
  }

  // --- Event Listeners ---
  el.tabPlay.onclick = async () => {
    if (state.mode === 'play') return;
    setMode('play');
    await startNewGame(START_FEN);
  };
  el.tabAnalyze.onclick = () => {
    if (state.mode === 'analyze') return;
    setMode('analyze');
  };

  el.btnNewGame.onclick = () => startNewGame(START_FEN);
  el.btnUndo.onclick = () => undoMove();
  el.btnFlip.onclick = () => {
    state.flipped = !state.flipped;
    renderBoard();
    renderHUD();
  };
  el.btnHint.onclick = () => runSearch(true);
  el.btnStop.onclick = () => stopSearchAndRespawn();

  el.btnSound.onclick = () => {
    soundOn = !soundOn;
    el.btnSound.textContent = soundOn ? '🔊' : '🔇';
  };
  el.btnSettings.onclick = () => el.settingsModal.classList.remove('hidden');
  el.btnCloseSettings.onclick = () => el.settingsModal.classList.add('hidden');
  el.settingsModal.onclick = (e) => {
    if (e.target === el.settingsModal) el.settingsModal.classList.add('hidden');
  };
  el.btnRevealCancel.onclick = () => el.revealModal.classList.add('hidden');

  el.selPlayerSide.onchange = async () => {
    state.playerSide = el.selPlayerSide.value;
    state.flipped = state.playerSide === 'b';
    await startNewGame(START_FEN);
  };
  el.selCapRule.onchange = () => {
    state.capRule = el.selCapRule.value;
  };
  el.selChaseRule.onchange = async () => {
    state.chaseRule = Number(el.selChaseRule.value);
    if (engineReady && !isSearching) {
      await rpc('setOptions', { chaseRule: state.chaseRule });
      await syncPosition();
    }
  };
  el.chkRoleHints.onchange = () => {
    state.showRoleHints = el.chkRoleHints.checked;
    renderBoard();
  };

  el.btnCopyFen.onclick = async () => {
    try {
      await navigator.clipboard.writeText(el.fenInput.value);
      el.btnCopyFen.textContent = 'Copied!';
      setTimeout(() => (el.btnCopyFen.textContent = 'Copy'), 1200);
    } catch (_) {}
  };
  el.btnLoadFen.onclick = async () => {
    const fen = el.fenInput.value.trim();
    if (!fen) return;
    try {
      const check = await rpc('positionInfo', { fen, moves: '' });
      if (!check.ok) {
        alert('Invalid Jieqi FEN: ' + (check.error || 'parse error'));
        return;
      }
      setMode('analyze');
      el.settingsModal.classList.add('hidden');
      await startNewGame(fen);
    } catch (err) {
      alert('FEN error: ' + err.message);
    }
  };
  el.selHash.onchange = async () => {
    if (engineReady && !isSearching) {
      await rpc('setOptions', { hashMb: Number(el.selHash.value) });
    }
  };
  el.btnClearHash.onclick = async () => {
    if (engineReady && !isSearching) {
      await rpc('clear');
      el.btnClearHash.textContent = 'Cleared';
      setTimeout(() => (el.btnClearHash.textContent = 'Clear Hash'), 1000);
    }
  };

  async function runBrowserBench(depth) {
    if (!engineReady || isSearching) return;
    isSearching = true;
    setStatus('Benchmarking...', true);
    el.benchOut.textContent = `Running 6-position bench at depth ${depth}...`;
    try {
      const res = await rpc('bench', { depth });
      const lines = [
        `Depth ${res.depth} Benchmark Complete (WASM SIMD128)`,
        `Total Nodes : ${res.nodes.toLocaleString()}${depth === 10 ? (res.nodes === 667309 ? '  [EXACT MATCH to native x86-64!]' : '  [mismatch]') : ''}`,
        `Elapsed     : ${res.timeMs} ms`,
        `Speed       : ${res.nps.toLocaleString()} nodes/sec (${(res.nps / 1000).toFixed(1)} kNPS)`,
        '---',
        ...res.positions.map((p, i) => `#${i + 1}: best=${p.best}  score=${p.score}  nodes=${p.nodes.toLocaleString()}`)
      ];
      el.benchOut.textContent = lines.join('\n');
    } catch (err) {
      el.benchOut.textContent = 'Bench error: ' + err.message;
    } finally {
      isSearching = false;
      setStatus('Ready', false);
    }
  }
  el.btnBench8.onclick = () => runBrowserBench(8);
  el.btnBench10.onclick = () => runBrowserBench(10);

  window.addEventListener('resize', () => {
    if (state.posInfo) {
      updateEvalDisplay(
        state.evalRedCp * (state.posInfo.stm === 'w' ? 1 : -1),
        state.posInfo.stm,
        state.evalMate !== null,
        state.evalMate ? Math.abs(state.evalMate) : 0,
        null, null, null, null
      );
    }
  });

  // --- Register Offline Service Worker ---
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  // --- Boot ---
  (async () => {
    try {
      await spawnWorker(32);
      await startNewGame(START_FEN);
    } catch (err) {
      console.error(err);
    }
  })();
})();
