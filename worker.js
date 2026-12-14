/* ============================================================
   İmza Karşılaştırma Worker'ı
   - Ortak matris: 80x80
   - Skor: Jaccard (intersection / union) — blur'lu soft değerler
   - Arama: 41 ölçek × 61 açı × 25×25 kaydırma = 1.563.125 poz / imza
   - Blur SADECE bir kez (ölçek matrisine) uygulanır → hızlı
   ============================================================ */
const SIZE = 80;
const PAD = 12;              // -12..+12
const SCALE_MIN = 80, SCALE_MAX = 120;
const ANGLE_MIN = -30, ANGLE_MAX = 30;

/* 3x3 Gaussian (1-2-1) blur — Float32 üzerinde */
function gaussianBlur(src) {
  const out = new Float32Array(SIZE * SIZE);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      let s = 0, w = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= SIZE) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= SIZE) continue;
          const k = (dx === 0 ? 2 : 1) * (dy === 0 ? 2 : 1);
          s += src[yy * SIZE + xx] * k;
          w += k;
        }
      }
      out[y * SIZE + x] = s / w;
    }
  }
  return out;
}

/* Uint8 maskeyi Float32'ye çevir + blur */
function prepMask(mask) {
  const f = new Float32Array(SIZE * SIZE);
  for (let i = 0; i < mask.length; i++) f[i] = mask[i] ? 1 : 0;
  return gaussianBlur(f);
}

/* Bounding box */
function bbox(mask) {
  let minX = SIZE, minY = SIZE, maxX = -1, maxY = -1;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      if (mask[y * SIZE + x]) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  return { minX, minY, maxX, maxY };
}

/* Maskeyi kendi bbox'ından 80x80'e yeniden örnekle */
function normalizeMask(mask) {
  const bb = bbox(mask);
  if (!bb) return null;
  const bw = bb.maxX - bb.minX + 1;
  const bh = bb.maxY - bb.minY + 1;
  const out = new Uint8Array(SIZE * SIZE);
  for (let y = 0; y < SIZE; y++) {
    const sy = bb.minY + Math.min(bh - 1, Math.floor(y * bh / SIZE));
    for (let x = 0; x < SIZE; x++) {
      const sx = bb.minX + Math.min(bw - 1, Math.floor(x * bw / SIZE));
      if (mask[sy * SIZE + sx]) out[y * SIZE + x] = 1;
    }
  }
  return out;
}

/* En iyi hizalamayı bul */
function searchSignature(refF, refSum, sigMaskRaw, progressCb, sigIdx, totalSigs) {
  const sigMask = normalizeMask(sigMaskRaw);
  if (!sigMask) return { score: 0, scale: 100, angle: 0, dx: 0, dy: 0 };

  // Base = normalize edilmiş imza; blur bir kez
  const baseF = prepMask(sigMask);
  let baseSum = 0;
  for (let i = 0; i < baseF.length; i++) baseSum += baseF[i];

  let best = { score: 0, scale: 100, angle: 0, dx: 0, dy: 0 };

  const cx = SIZE / 2, cy = SIZE / 2;
  const totalPoses = (SCALE_MAX - SCALE_MIN + 1) * (ANGLE_MAX - ANGLE_MIN + 1);
  let poseIdx = 0;

  for (let s = SCALE_MIN; s <= SCALE_MAX; s++) {
    const sf = s / 100;

    /* 1) Ölçekle (baseF üzerinde) */
    const scaledF = new Float32Array(SIZE * SIZE);
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        const sx = (x - cx) / sf + cx;
        const sy = (y - cy) / sf + cy;
        const ix = Math.round(sx), iy = Math.round(sy);
        if (ix >= 0 && ix < SIZE && iy >= 0 && iy < SIZE)
          scaledF[y * SIZE + x] = baseF[iy * SIZE + ix];
      }
    }

    for (let a = ANGLE_MIN; a <= ANGLE_MAX; a++) {
      const rad = a * Math.PI / 180;
      const cosA = Math.cos(rad), sinA = Math.sin(rad);

      /* 2) Döndür (scaledF üzerinde) */
      const rotF = new Float32Array(SIZE * SIZE);
      let rotSum = 0;
      for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++) {
          const dx = x - cx, dy = y - cy;
          const rx = dx * cosA - dy * sinA + cx;
          const ry = dx * sinA + dy * cosA + cy;
          const ix = Math.round(rx), iy = Math.round(ry);
          if (ix >= 0 && ix < SIZE && iy >= 0 && iy < SIZE) {
            const v = scaledF[iy * SIZE + ix];
            rotF[y * SIZE + x] = v;
            rotSum += v;
          }
        }
      }

      /* 3) Kaydırma araması */
      for (let dy = -PAD; dy <= PAD; dy++) {
        for (let dx = -PAD; dx <= PAD; dx++) {
          let inter = 0;
          for (let y = 0; y < SIZE; y++) {
            const yy = y + dy;
            if (yy < 0 || yy >= SIZE) continue;
            const refRow = yy * SIZE;
            const sigRow = y * SIZE;
            for (let x = 0; x < SIZE; x++) {
              const xx = x + dx;
              if (xx < 0 || xx >= SIZE) continue;
              const rv = refF[refRow + xx];
              const sv = rotF[sigRow + x];
              if (rv < sv) inter += rv; else inter += sv;
            }
          }
          const uni = refSum + rotSum - inter;
          const score = uni > 0 ? inter / uni : 0;
          if (score > best.score) {
            best = { score, scale: s, angle: a, dx, dy };
          }
        }
      }

      poseIdx++;
      if (progressCb && (poseIdx % 60 === 0 || poseIdx === totalPoses)) {
        progressCb(sigIdx, totalSigs, s, a, poseIdx, totalPoses);
      }
    }
  }

  return best;
}

self.onmessage = (e) => {
  const { type, refMask, sigMasks } = e.data;
  if (type !== 'analyze') return;

  const normRef = normalizeMask(refMask);
  if (!normRef) {
    self.postMessage({ type: 'error', message: 'Referans imza boş.' });
    return;
  }
  const refF = prepMask(normRef);
  let refSum = 0;
  for (let i = 0; i < refF.length; i++) refSum += refF[i];

  const results = [];
  for (let i = 0; i < sigMasks.length; i++) {
    const r = searchSignature(refF, refSum, sigMasks[i], (sigIdx, tot, sc, ang, pose, total) => {
      self.postMessage({ type: 'progress', sigIdx, total: tot, scale: sc, angle: ang, pose, totalPoses: total });
    }, i, sigMasks.length);
    results.push(r);
  }
  self.postMessage({ type: 'done', results });
};