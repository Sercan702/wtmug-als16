/* =========================================================
   İMZA DOĞRULAMA - ANA UYGULAMA
   ========================================================= */
const SIZE = 80;

const state = {
  sigCount: 5,
  threshold: 85,
  refMask: null,
  refThumbCanvas: null,
  signatures: [],       // { mask: Uint8Array(SIZE*SIZE), thumbCanvas }
  currentSig: 0,
};

/* ---------- EKRAN GEÇİŞLERİ ---------- */
function showScreen(n) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.getElementById('screen' + n).classList.add('active');
  document.getElementById('stepBadge').textContent = n + ' / 4';
  document.getElementById('progressFill').style.width = (n / 4 * 100) + '%';
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* =========================================================
   AŞAMA 1
   ========================================================= */
document.querySelectorAll('#sigCountGroup .seg-btn').forEach(b => {
  b.onclick = () => {
    document.querySelectorAll('#sigCountGroup .seg-btn').forEach(x => x.classList.remove('active'));
    b.classList.add('active');
    state.sigCount = parseInt(b.dataset.val);
  };
});
document.getElementById('thresholdRange').oninput = (e) => {
  state.threshold = parseInt(e.target.value);
  document.getElementById('thresholdVal').textContent = '%' + state.threshold;
};
document.getElementById('btnStart2').onclick = () => {
  showScreen(2);
  requestAnimationFrame(() => initStage2());
};

/* =========================================================
   AŞAMA 2 — Evrak imzası
   ========================================================= */
let canvas2, ctx2, video2, stream2;
let imgCanvas600 = null;          // 600x600 orijinal (cover)
let view = { x: 0, y: 0, scale: 1 }; // pan/zoom
let bwThreshold = 128;
let bwBitmap = null;              // ImageData (600x600 BW, orijinal)
let workBitmap = null;            // ImageData (silgi sonrası)
let undoStack2 = [];              // en fazla 20 ImageData
let tool2 = 'pan';
let eraserSize2 = 20;

/* Canvas'ı CSS boyutunda ayarla (retina için pixelRatio) */
function resizeEditCanvas2() {
  if (!canvas2) return;
  const wrap = document.getElementById('circleWrap2');
  const size = wrap.clientWidth;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas2.width = size * dpr;
  canvas2.height = size * dpr;
  canvas2.style.width = size + 'px';
  canvas2.style.height = size + 'px';
  ctx2 = canvas2.getContext('2d');
  ctx2.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawEdit2();
}

function initStage2() {
  canvas2 = document.getElementById('editCanvas2');
  video2 = document.getElementById('video2');
  resizeEditCanvas2();
  drawEdit2();
  window.addEventListener('resize', resizeEditCanvas2);
}

/* Görüntü yükle */
document.getElementById('btnGallery2').onclick = () => document.getElementById('fileInput2').click();
document.getElementById('fileInput2').onchange = (e) => {
  const f = e.target.files[0];
  if (!f) return;
  const url = URL.createObjectURL(f);
  loadImage2(url);
};

/* Kamera aç */
document.getElementById('btnCamera2').onclick = async () => {
  try {
    stream2 = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 1280 } },
      audio: false
    });
    video2.srcObject = stream2;
    video2.style.display = 'block';
    canvas2.style.display = 'none';
    document.getElementById('btnShot2').style.display = 'inline-block';
  } catch (err) {
    alert('Kamera açılamadı. HTTPS ve izin gereklidir.\n\n' + err.message);
  }
};

/* Kamera çek */
document.getElementById('btnShot2').onclick = () => {
  const vw = video2.videoWidth, vh = video2.videoHeight;
  if (!vw) return;
  const s = Math.min(vw, vh);
  const tmp = document.createElement('canvas');
  tmp.width = tmp.height = 600;
  const tctx = tmp.getContext('2d');
  tctx.drawImage(video2, (vw - s) / 2, (vh - s) / 2, s, s, 0, 0, 600, 600);
  stopCamera2();
  loadImage2(tmp.toDataURL('image/png'));
};

function stopCamera2() {
  if (stream2) { stream2.getTracks().forEach(t => t.stop()); stream2 = null; }
  video2.style.display = 'none';
  canvas2.style.display = 'block';
  document.getElementById('btnShot2').style.display = 'none';
}

/* Görüntüyü 600x600 canvas'a cover ile yerleştir */
function loadImage2(url) {
  const img = new Image();
  img.onload = () => {
    const c = document.createElement('canvas');
    c.width = c.height = 600;
    const cx = c.getContext('2d');
    const s = Math.max(600 / img.width, 600 / img.height);
    const w = img.width * s, h = img.height * s;
    cx.drawImage(img, (600 - w) / 2, (600 - h) / 2, w, h);
    imgCanvas600 = c;

    view = { x: 0, y: 0, scale: 1 };
    buildBW();
    document.getElementById('editTools2').style.display = 'block';
    drawEdit2();
  };
  img.src = url;
}

/* Siyah-beyaz üret (bwBitmap) */
function buildBW() {
  if (!imgCanvas600) return;
  const srcCtx = imgCanvas600.getContext('2d');
  const src = srcCtx.getImageData(0, 0, 600, 600);
  const px = src.data;
  bwBitmap = new ImageData(600, 600);
  for (let i = 0; i < px.length; i += 4) {
    const g = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
    const v = g < bwThreshold ? 0 : 255;
    bwBitmap.data[i] = v;
    bwBitmap.data[i + 1] = v;
    bwBitmap.data[i + 2] = v;
    bwBitmap.data[i + 3] = 255;
  }
  workBitmap = new ImageData(new Uint8ClampedArray(bwBitmap.data), 600, 600);
  undoStack2 = [];
}

/* Eşik değişince yeniden üret ama silgi geçmişini KORU */
function applyThreshold() {
  if (!imgCanvas600) return;
  // Orijinal gri üzerinden BW üret
  const srcCtx = imgCanvas600.getContext('2d');
  const src = srcCtx.getImageData(0, 0, 600, 600);
  const px = src.data;
  const newBW = new ImageData(600, 600);
  for (let i = 0; i < px.length; i += 4) {
    const g = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
    const v = g < bwThreshold ? 0 : 255;
    newBW.data[i] = v;
    newBW.data[i + 1] = v;
    newBW.data[i + 2] = v;
    newBW.data[i + 3] = 255;
  }
  bwBitmap = newBW;
  // Silgi geçmişini koru: mevcut workBitmap'in silinmiş piksellerini korumak için
  // en son workBitmap'i temel al, sadece eşikle üretilen yeni siyahları uygula
  // Basit yaklaşım: workBitmap = newBW (kullanıcı eşiği değiştirince silgi sıfırlanır)
  // Ama geçmiş en az 20 adım korunmalı → sadece yeni BW'yi push et
  pushUndo2();
  workBitmap = newBW;
  drawEdit2();
}

/* Çizim */
function drawEdit2() {
  if (!ctx2) return;
  const wrap = document.getElementById('circleWrap2');
  const size = wrap.clientWidth;
  ctx2.save();
  ctx2.setTransform(1, 0, 0, 1, 0, 0);
  ctx2.clearRect(0, 0, canvas2.width, canvas2.height);
  ctx2.restore();

  if (!workBitmap) {
    // Boş placeholder
    ctx2.fillStyle = '#0f172a';
    ctx2.fillRect(0, 0, size, size);
    ctx2.fillStyle = '#64748b';
    ctx2.font = '14px sans-serif';
    ctx2.textAlign = 'center';
    ctx2.fillText('Görüntü yükleyin', size / 2, size / 2);
    return;
  }

  // 600x600 workBitmap'i geçici canvas'a al
  const tmp = document.createElement('canvas');
  tmp.width = tmp.height = 600;
  tmp.getContext('2d').putImageData(workBitmap, 0, 0);

  // Pan/zoom uygula
  ctx2.save();
  ctx2.beginPath();
  ctx2.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
  ctx2.clip();
  ctx2.translate(size / 2 + view.x, size / 2 + view.y);
  ctx2.scale(view.scale, view.scale);
  ctx2.drawImage(tmp, -size / 2, -size / 2, size, size);
  ctx2.restore();
}

/* Pointer: pan + pinch + silgi */
let pointers2 = new Map();
let lastPan = null;
let lastPinchDist = 0;
let isErasing2 = false;

canvas2.addEventListener('pointerdown', (e) => {
  canvas2.setPointerCapture(e.pointerId);
  pointers2.set(e.pointerId, { x: e.clientX, y: e.clientY });

  if (tool2 === 'erase' && pointers2.size === 1) {
    pushUndo2();
    isErasing2 = true;
    eraseAt2(e);
  } else if (tool2 === 'pan') {
    if (pointers2.size === 1) {
      lastPan = { x: e.clientX, y: e.clientY };
    } else if (pointers2.size === 2) {
      lastPinchDist = pinchDist2();
    }
  }
});

canvas2.addEventListener('pointermove', (e) => {
  if (!pointers2.has(e.pointerId)) return;
  pointers2.set(e.pointerId, { x: e.clientX, y: e.clientY });

  if (tool2 === 'erase' && isErasing2) {
    eraseAt2(e);
    return;
  }

  if (tool2 === 'pan') {
    if (pointers2.size === 1 && lastPan) {
      view.x += e.clientX - lastPan.x;
      view.y += e.clientY - lastPan.y;
      lastPan = { x: e.clientX, y: e.clientY };
      drawEdit2();
    } else if (pointers2.size === 2) {
      const d = pinchDist2();
      if (lastPinchDist > 0) {
        const factor = d / lastPinchDist;
        view.scale = Math.max(0.5, Math.min(4, view.scale * factor));
      }
      lastPinchDist = d;
      drawEdit2();
    }
  }
});

function endPointer2(e) {
  pointers2.delete(e.pointerId);
  if (pointers2.size === 0) { lastPan = null; lastPinchDist = 0; isErasing2 = false; }
  if (pointers2.size < 2) lastPinchDist = 0;
}
canvas2.addEventListener('pointerup', endPointer2);
canvas2.addEventListener('pointercancel', endPointer2);
canvas2.addEventListener('pointerleave', endPointer2);

function pinchDist2() {
  const pts = [...pointers2.values()];
  if (pts.length < 2) return 0;
  const dx = pts[0].x - pts[1].x;
  const dy = pts[0].y - pts[1].y;
  return Math.hypot(dx, dy);
}

/* Silgi */
function eraseAt2(e) {
  if (!workBitmap) return;
  const rect = canvas2.getBoundingClientRect();
  const px = (e.clientX - rect.left);
  const py = (e.clientY - rect.top);
  const size = rect.width;
  // Ekran koordinatını workBitmap (600x600) koordinatına çevir
  const cx = size / 2, cy = size / 2;
  const wx = ((px - cx - view.x) / view.scale + size / 2) / size * 600;
  const wy = ((py - cy - view.y) / view.scale + size / 2) / size * 600;
  const r = eraserSize2 / view.scale; // ekran pikselini bitmap'e çevir

  const data = workBitmap.data;
  const r2 = r * r;
  const x0 = Math.max(0, Math.floor(wx - r));
  const x1 = Math.min(599, Math.ceil(wx + r));
  const y0 = Math.max(0, Math.floor(wy - r));
  const y1 = Math.min(599, Math.ceil(wy + r));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x - wx, dy = y - wy;
      if (dx * dx + dy * dy <= r2) {
        const i = (y * 600 + x) * 4;
        data[i] = 255; data[i + 1] = 255; data[i + 2] = 255; data[i + 3] = 255;
      }
    }
  }
  drawEdit2();
}

/* Undo */
function pushUndo2() {
  if (!workBitmap) return;
  undoStack2.push(new ImageData(new Uint8ClampedArray(workBitmap.data), 600, 600));
  if (undoStack2.length > 20) undoStack2.shift();
}
document.getElementById('btnUndo2').onclick = () => {
  const prev = undoStack2.pop();
  if (prev) { workBitmap = prev; drawEdit2(); }
};
document.getElementById('btnResetErase2').onclick = () => {
  if (!imgCanvas600) return;
  pushUndo2();
  applyThreshold();
};

/* Araç seçimi */
document.getElementById('toolPan2').onclick = () => {
  tool2 = 'pan';
  document.getElementById('toolPan2').classList.add('active');
  document.getElementById('toolErase2').classList.remove('active');
  document.getElementById('eraserGroup2').style.display = 'none';
};
document.getElementById('toolErase2').onclick = () => {
  tool2 = 'erase';
  document.getElementById('toolErase2').classList.add('active');
  document.getElementById('toolPan2').classList.remove('active');
  document.getElementById('eraserGroup2').style.display = 'block';
};
document.getElementById('eraserRange2').oninput = (e) => {
  eraserSize2 = parseInt(e.target.value);
  document.getElementById('eraserVal2').textContent = eraserSize2;
};
document.getElementById('bwRange2').oninput = (e) => {
  bwThreshold = parseInt(e.target.value);
  document.getElementById('bwVal2').textContent = bwThreshold;
  // Sadece bwBitmap'i yeniden üret; workBitmap üzerinde silinmiş alanları korumak için
  // basit yaklaşım: workBitmap'i bwBitmap'in son hâliyle güncelle
  if (!imgCanvas600) return;
  const srcCtx = imgCanvas600.getContext('2d');
  const src = srcCtx.getImageData(0, 0, 600, 600);
  const px = src.data;
  const newBW = new ImageData(600, 600);
  for (let i = 0; i < px.length; i += 4) {
    const g = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
    const v = g < bwThreshold ? 0 : 255;
    newBW.data[i] = v; newBW.data[i + 1] = v; newBW.data[i + 2] = v; newBW.data[i + 3] = 255;
  }
  bwBitmap = newBW;
  // Eski workBitmap'te silinmiş pikselleri koruyarak birleştir
  mergeBWWithWork();
  drawEdit2();
};

/* Silinmiş alanları koru: workBitmap'te beyaz olan pikselleri yeni BW'de de beyaz yap */
function mergeBWWithWork() {
  if (!workBitmap || !bwBitmap) { workBitmap = new ImageData(new Uint8ClampedArray(bwBitmap.data), 600, 600); return; }
  const wb = workBitmap.data;
  const nb = new Uint8ClampedArray(bwBitmap.data);
  for (let i = 0; i < nb.length; i += 4) {
    if (wb[i] === 255 && wb[i + 1] === 255 && wb[i + 2] === 255) {
      // workBitmap'te beyaz → silinmiş → koru
      nb[i] = 255; nb[i + 1] = 255; nb[i + 2] = 255;
    }
  }
  workBitmap = new ImageData(nb, 600, 600);
}

/* Aşama 2 → 3 */
document.getElementById('btnStart3').onclick = () => {
  if (!workBitmap) { alert('Lütfen bir imza yükleyin.'); return; }

  // Dairesel kırpma + 80x80'e indir
  const tmp = document.createElement('canvas');
  tmp.width = tmp.height = SIZE;
  const tctx = tmp.getContext('2d');
  // 600x600 workBitmap'i 80x80'e indir
  const mid = document.createElement('canvas');
  mid.width = mid.height = 600;
  mid.getContext('2d').putImageData(workBitmap, 0, 0);
  // Dairesel kırp
  const circ = document.createElement('canvas');
  circ.width = circ.height = 600;
  const cctx = circ.getContext('2d');
  cctx.beginPath();
  cctx.arc(300, 300, 300, 0, Math.PI * 2);
  cctx.clip();
  cctx.drawImage(mid, 0, 0);
  tctx.drawImage(circ, 0, 0, SIZE, SIZE);

  const id = tctx.getImageData(0, 0, SIZE, SIZE);
  const mask = new Uint8Array(SIZE * SIZE);
  let ink = 0;
  for (let i = 0; i < SIZE * SIZE; i++) {
    const v = id.data[i * 4];
    if (v < 128) { mask[i] = 1; ink++; }
  }
  if (ink < 20) { alert('İmza alanı boş görünüyor. Lütfen tekrar deneyin.'); return; }

  state.refMask = mask;
  state.refThumbCanvas = tmp;

  // Aşama 3'e geç
  state.signatures = [];
  state.currentSig = 0;
  showScreen(3);
  requestAnimationFrame(() => initSignStage());
};
document.getElementById('btnBack1').onclick = () => showScreen(1);

/* =========================================================
   AŞAMA 3 — İmza atma
   ========================================================= */
let signCanvas, signCtx;
let signDrawing = false;
let signLast = null;

function initSignStage() {
  signCanvas = document.getElementById('signCanvas');
  signCtx = signCanvas.getContext('2d');
  const wrap = signCanvas.parentElement;
  const size = wrap.clientWidth;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  signCanvas.width = size * dpr;
  signCanvas.height = size * dpr;
  signCanvas.style.width = size + 'px';
  signCanvas.style.height = size + 'px';
  signCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  signCtx.clearRect(0, 0, size, size);
  updateSigUI();
}

function updateSigUI() {
  document.getElementById('sigCounter').textContent =
    `İmza ${state.currentSig + 1} / ${state.sigCount}`;
  document.getElementById('sigDone').textContent =
    `✓ ${state.currentSig} tamamlandı`;
  const btn = document.getElementById('btnNextSig');
  btn.textContent = (state.currentSig === state.sigCount - 1) ? 'Analize Geç →' : 'Sonraki İmza →';
}

/* Pointer */
signCanvas.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  signCanvas.setPointerCapture(e.pointerId);
  signDrawing = true;
  signLast = getSignPoint(e);
  signCtx.beginPath();
  signCtx.moveTo(signLast.x, signLast.y);
  signCtx.lineWidth = 6;
  signCtx.lineCap = 'round';
  signCtx.lineJoin = 'round';
  signCtx.strokeStyle = '#0f172a';
  signCtx.lineTo(signLast.x + 0.01, signLast.y + 0.01);
  signCtx.stroke();
});
signCanvas.addEventListener('pointermove', (e) => {
  if (!signDrawing) return;
  e.preventDefault();
  const p = getSignPoint(e);
  signCtx.beginPath();
  signCtx.moveTo(signLast.x, signLast.y);
  signCtx.lineTo(p.x, p.y);
  signCtx.stroke();
  signLast = p;
});
signCanvas.addEventListener('pointerup', () => { signDrawing = false; signLast = null; });
signCanvas.addEventListener('pointercancel', () => { signDrawing = false; signLast = null; });
signCanvas.addEventListener('pointerleave', () => { signDrawing = false; signLast = null; });

function getSignPoint(e) {
  const rect = signCanvas.getBoundingClientRect();
  const cssSize = rect.width;
  const scale = signCanvas.width / (window.devicePixelRatio || 1) / cssSize;
  return {
    x: (e.clientX - rect.left) * scale,
    y: (e.clientY - rect.top) * scale,
  };
}

document.getElementById('btnClearSig').onclick = () => {
  const rect = signCanvas.getBoundingClientRect();
  const cssSize = rect.width;
  signCtx.clearRect(0, 0, cssSize, cssSize);
};

document.getElementById('btnNextSig').onclick = () => {
  // Boş mu?
  const rect = signCanvas.getBoundingClientRect();
  const cssSize = rect.width;
  const id = signCtx.getImageData(0, 0, cssSize * (window.devicePixelRatio || 1), cssSize * (window.devicePixelRatio || 1));
  let ink = 0;
  for (let i = 3; i < id.data.length; i += 4) if (id.data[i] > 10) ink++;
  if (ink < 100) { alert('Lütfen imza atın.'); return; }

  // 80x80 mask üret
  const tmp = document.createElement('canvas');
  tmp.width = tmp.height = SIZE;
  const tctx = tmp.getContext('2d');
  // Beyaz zemin + siyah imza
  tctx.fillStyle = '#fff';
  tctx.fillRect(0, 0, SIZE, SIZE);
  // signCanvas'ın görünür alanını beyaz üstüne çiz
  const vis = document.createElement('canvas');
  vis.width = vis.height = cssSize;
  const vctx = vis.getContext('2d');
  vctx.fillStyle = '#fff';
  vctx.fillRect(0, 0, cssSize, cssSize);
  vctx.drawImage(signCanvas, 0, 0, signCanvas.width, signCanvas.height, 0, 0, cssSize, cssSize);
  tctx.drawImage(vis, 0, 0, SIZE, SIZE);

  const id80 = tctx.getImageData(0, 0, SIZE, SIZE);
  const mask = new Uint8Array(SIZE * SIZE);
  for (let i = 0; i < SIZE * SIZE; i++) {
    mask[i] = id80.data[i * 4] < 128 ? 1 : 0;
  }

  // Küçük önizleme (beyaz üstüne siyah)
  const thumb = document.createElement('canvas');
  thumb.width = thumb.height = SIZE;
  thumb.getContext('2d').drawImage(vis, 0, 0, SIZE, SIZE);

  state.signatures.push({ mask, thumb });

  // Temizle
  signCtx.clearRect(0, 0, cssSize, cssSize);

  if (state.currentSig === state.sigCount - 1) {
    showScreen(4);
    runAnalysis();
  } else {
    state.currentSig++;
    updateSigUI();
  }
};

/* =========================================================
   AŞAMA 4 — Analiz
   ========================================================= */
let worker = null;
function runAnalysis() {
  document.getElementById('analyzingBox').style.display = 'flex';
  document.getElementById('resultBox').style.display = 'none';
  document.getElementById('progFill').style.width = '0%';
  document.getElementById('progText').textContent = 'Analiz başlıyor…';
  document.getElementById('progDetail').textContent = '';

  if (!worker) {
    worker = new Worker('worker.js');
    worker.onmessage = (e) => {
      const d = e.data;
      if (d.type === 'progress') {
        const basePerSig = 100 / d.total;
        const within = (d.pose / d.totalPoses) * basePerSig;
        const pct = d.sigIdx * basePerSig + within;
        document.getElementById('progFill').style.width = pct.toFixed(1) + '%';
        document.getElementById('progText').textContent =
          `İmza ${d.sigIdx + 1} / ${d.total} işleniyor…`;
        document.getElementById('progDetail').textContent =
          `Ölçek: %${d.scale} • Açı: ${d.angle}° • Poz: ${d.pose} / ${d.totalPoses}`;
      } else if (d.type === 'done') {
        renderResults(d.results);
      } else if (d.type === 'error') {
        alert('Analiz hatası: ' + d.message);
      }
    };
  }

  worker.postMessage({
    type: 'analyze',
    refMask: state.refMask,
    sigMasks: state.signatures.map(s => s.mask),
  });
}

function renderResults(results) {
  document.getElementById('analyzingBox').style.display = 'none';
  document.getElementById('resultBox').style.display = 'block';

  const threshold = state.threshold;
  let best = results[0];
  for (const r of results) if (r.score > best.score) best = r;

  const verdict = document.getElementById('verdict');
  const pass = best.score * 100 >= threshold;
  verdict.className = 'verdict ' + (pass ? 'success' : 'fail');
  verdict.textContent = pass ? '✅ İMZA SAHİBİ DOĞRULANDI' : '❌ İMZA SAHİBİ DOĞRULANMADI';

  document.getElementById('bestScoreBox').innerHTML = `
    <div class="big">${(best.score * 100).toFixed(2)}%</div>
    <div class="small">En Yüksek Örtüşme • Eşik: %${threshold}</div>
  `;

  const list = document.getElementById('resultsList');
  list.innerHTML = '';
  results.forEach((r, i) => {
    const pct = (r.score * 100).toFixed(2);
    const p = r.score * 100 >= threshold;
    const dataUrl = createAlignedPreview(state.refThumbCanvas, state.signatures[i].thumb, r);
    const div = document.createElement('div');
    div.className = 'result-item' + (r === best ? ' top' : '');
    div.innerHTML = `
      <div class="result-thumb"><img src="${dataUrl}" alt=""></div>
      <div class="result-info">
        <div class="result-score ${p ? 'pass' : 'fail'}">${pct}% ${p ? '✓' : ''}</div>
        <div class="result-meta">
          Ölçek: <b>${r.scale}%</b> • Açı: <b>${r.angle}°</b><br>
          Kaydırma: X=<b>${r.dx}</b>, Y=<b>${r.dy}</b>
        </div>
      </div>
    `;
    list.appendChild(div);
  });
}

/* En iyi parametrelerle üst üste bindirilmiş önizleme */
function createAlignedPreview(refCanvas, sigCanvas, p) {
  const S = 160;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const ctx = c.getContext('2d');

  // Beyaz zemin
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, S, S);

  // Referans kırmızı
  const ref = document.createElement('canvas');
  ref.width = ref.height = S;
  const rctx = ref.getContext('2d');
  rctx.drawImage(refCanvas, 0, 0, S, S);
  rctx.globalCompositeOperation = 'source-in';
  rctx.fillStyle = 'rgba(220,38,38,0.85)';
  rctx.fillRect(0, 0, S, S);

  // İmza mavi (ölçek + döndürme + kaydırma)
  const sig = document.createElement('canvas');
  sig.width = sig.height = S;
  const sctx = sig.getContext('2d');
  const cx = S / 2, cy = S / 2;
  sctx.translate(cx + p.dx * (S / SIZE), cy + p.dy * (S / SIZE));
  sctx.rotate(p.angle * Math.PI / 180);
  sctx.scale(p.scale / 100, p.scale / 100);
  sctx.drawImage(sigCanvas, -S / 2, -S / 2, S, S);
  sctx.setTransform(1, 0, 0, 1, 0, 0);
  sctx.globalCompositeOperation = 'source-in';
  sctx.fillStyle = 'rgba(37,99,235,0.85)';
  sctx.fillRect(0, 0, S, S);

  // Üst üste
  ctx.drawImage(ref, 0, 0);
  ctx.globalCompositeOperation = 'multiply';
  ctx.drawImage(sig, 0, 0);
  ctx.globalCompositeOperation = 'source-over';

  // Dairesel kırp
  const out = document.createElement('canvas');
  out.width = out.height = S;
  const octx = out.getContext('2d');
  octx.beginPath();
  octx.arc(S / 2, S / 2, S / 2, 0, Math.PI * 2);
  octx.clip();
  octx.drawImage(c, 0, 0);
  return out.toDataURL('image/png');
}

document.getElementById('btnRestart').onclick = () => location.reload();

/* =========================================================
   PWA Service Worker
   ========================================================= */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(err => console.log('SW:', err));
  });
}