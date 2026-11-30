/* Match OpenCLIP ViT-B-32 laion2b preprocess closely enough for retrieval.
   Resize the shorter edge with a Catmull-Rom bicubic kernel, then center-crop
   to 224 and normalize with the LAION / OpenAI mean and std. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ClipPreprocess = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const MEAN = [0.48145466, 0.4578275, 0.40821073];
  const STD = [0.26862954, 0.26130258, 0.27577711];
  const SIZE = 224;

  function cubic(x) {
    x = Math.abs(x);
    if (x < 1) return (1.5 * x - 2.5) * x * x + 1;
    if (x < 2) return ((-0.5 * x + 2.5) * x - 4) * x + 2;
    return 0;
  }

  function roundHalfEven(x) {
    const f = Math.floor(x);
    const frac = x - f;
    if (Math.abs(frac - 0.5) > 1e-10) return Math.round(x);
    return (f % 2 === 0) ? f : f + 1;
  }

  function targetSize(width, height) {
    const scale = SIZE / Math.min(width, height);
    return [roundHalfEven(width * scale), roundHalfEven(height * scale)];
  }

  function sample(src, width, height, x, y, c) {
    if (x < 0) x = 0;
    if (y < 0) y = 0;
    if (x >= width) x = width - 1;
    if (y >= height) y = height - 1;
    return src[(y * width + x) * 4 + c];
  }

  function axisWeights(inSize, outSize) {
    const scale = inSize / outSize;
    const filterscale = Math.max(1, scale);
    const support = 2 * filterscale;
    const weights = new Array(outSize);
    const bounds = new Array(outSize);
    for (let xx = 0; xx < outSize; xx++) {
      const center = (xx + 0.5) * scale;
      let xmin = Math.floor(center - support + 0.5);
      let xmax = Math.floor(center + support + 0.5);
      if (xmin < 0) xmin = 0;
      if (xmax > inSize) xmax = inSize;
      const row = [];
      let total = 0;
      for (let x = xmin; x < xmax; x++) {
        const w = cubic((x + 0.5 - center) / filterscale);
        row.push(w);
        total += w;
      }
      const inv = total ? 1 / total : 0;
      for (let i = 0; i < row.length; i++) row[i] *= inv;
      bounds[xx] = [xmin, xmax];
      weights[xx] = row;
    }
    return { bounds: bounds, weights: weights };
  }

  function resize(src, width, height, nw, nh) {
    const horiz = axisWeights(width, nw);
    const vert = axisWeights(height, nh);
    const tmp = new Float32Array(height * nw * 3);
    const dst = new Float32Array(nw * nh * 3);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < nw; x++) {
        const xmin = horiz.bounds[x][0];
        const w = horiz.weights[x];
        for (let c = 0; c < 3; c++) {
          let acc = 0;
          for (let i = 0; i < w.length; i++) acc += w[i] * sample(src, width, height, xmin + i, y, c);
          tmp[(y * nw + x) * 3 + c] = acc;
        }
      }
    }
    for (let y = 0; y < nh; y++) {
      const ymin = vert.bounds[y][0];
      const w = vert.weights[y];
      for (let x = 0; x < nw; x++) {
        for (let c = 0; c < 3; c++) {
          let acc = 0;
          for (let i = 0; i < w.length; i++) {
            const yy = ymin + i;
            const clamped = yy < 0 ? 0 : (yy >= height ? height - 1 : yy);
            acc += w[i] * tmp[(clamped * nw + x) * 3 + c];
          }
          dst[(y * nw + x) * 3 + c] = acc;
        }
      }
    }
    return { data: dst, width: nw, height: nh };
  }

  function preprocessRGBA(src, width, height) {
    const [nw, nh] = targetSize(width, height);
    const resized = (nw === width && nh === height)
      ? { data: rgbFromRGBA(src, width, height), width: width, height: height }
      : resize(src, width, height, nw, nh);
    const left = Math.floor((resized.width - SIZE) / 2);
    const top = Math.floor((resized.height - SIZE) / 2);
    const out = new Float32Array(1 * 3 * SIZE * SIZE);
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        const base = ((y + top) * resized.width + (x + left)) * 3;
        for (let c = 0; c < 3; c++) {
          const v = resized.data[base + c] / 255;
          out[c * SIZE * SIZE + y * SIZE + x] = (v - MEAN[c]) / STD[c];
        }
      }
    }
    return out;
  }

  function rgbFromRGBA(src, width, height) {
    const dst = new Float32Array(width * height * 3);
    for (let i = 0; i < width * height; i++) {
      dst[i * 3] = src[i * 4];
      dst[i * 3 + 1] = src[i * 4 + 1];
      dst[i * 3 + 2] = src[i * 4 + 2];
    }
    return dst;
  }

  const LINE_ART_MAX_EDGE = 768;

  // Conservative contour image for a second CLIP view.
  // Uniform area downsample only — no rotation and no random crop.
  // Transparent pixels are treated as white paper. A dark stroke is kept
  // both by its contrast against a light blur and by a Sobel edge, then
  // thickened by one pixel so the contour survives the 224 crop.
  function luminancePlane(src, width, height) {
    const y = new Float32Array(width * height);
    for (let i = 0; i < width * height; i++) {
      const o = i * 4;
      if (src[o + 3] < 16) {
        y[i] = 255;
        continue;
      }
      y[i] = 0.299 * src[o] + 0.587 * src[o + 1] + 0.114 * src[o + 2];
    }
    return y;
  }

  function downsampleRGBA(src, width, height, maxEdge) {
    const longEdge = Math.max(width, height);
    if (longEdge <= maxEdge) return { data: src, width: width, height: height };
    const scale = maxEdge / longEdge;
    const nw = Math.max(1, Math.round(width * scale));
    const nh = Math.max(1, Math.round(height * scale));
    const dst = new Uint8ClampedArray(nw * nh * 4);
    for (let y = 0; y < nh; y++) {
      const y0 = Math.floor(y * height / nh);
      let y1 = Math.floor((y + 1) * height / nh);
      if (y1 <= y0) y1 = y0 + 1;
      if (y1 > height) y1 = height;
      for (let x = 0; x < nw; x++) {
        const x0 = Math.floor(x * width / nw);
        let x1 = Math.floor((x + 1) * width / nw);
        if (x1 <= x0) x1 = x0 + 1;
        if (x1 > width) x1 = width;
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        let c = 0;
        for (let yy = y0; yy < y1; yy++) {
          for (let xx = x0; xx < x1; xx++) {
            const i = (yy * width + xx) * 4;
            r += src[i];
            g += src[i + 1];
            b += src[i + 2];
            a += src[i + 3];
            c += 1;
          }
        }
        const o = (y * nw + x) * 4;
        const inv = c ? 1 / c : 0;
        dst[o] = r * inv;
        dst[o + 1] = g * inv;
        dst[o + 2] = b * inv;
        dst[o + 3] = a * inv;
      }
    }
    return { data: dst, width: nw, height: nh };
  }

  function boxBlur(src, width, height) {
    const dst = new Float32Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let acc = 0;
        let c = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= height) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= width) continue;
            acc += src[yy * width + xx];
            c += 1;
          }
        }
        dst[y * width + x] = acc / c;
      }
    }
    return dst;
  }

  function contourMag(gray, blur, width, height) {
    const mag = new Uint8Array(width * height);
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const i = y * width + x;
        const tl = blur[i - width - 1];
        const tc = blur[i - width];
        const tr = blur[i - width + 1];
        const ml = blur[i - 1];
        const mr = blur[i + 1];
        const bl = blur[i + width - 1];
        const bc = blur[i + width];
        const br = blur[i + width + 1];
        const gx = -tl + tr - 2 * ml + 2 * mr - bl + br;
        const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
        let m = Math.hypot(gx, gy) / 4;
        const ink = blur[i] - gray[i];
        if (ink > m) m = ink;
        mag[i] = m > 255 ? 255 : m;
      }
    }
    return mag;
  }

  function lineArtRGBA(src, width, height) {
    width = width | 0;
    height = height | 0;
    if (width < 1 || height < 1 || !src) {
      const blank = new Uint8ClampedArray(4);
      blank[0] = blank[1] = blank[2] = blank[3] = 255;
      return { data: blank, width: 1, height: 1 };
    }
    const fitted = downsampleRGBA(src, width, height, LINE_ART_MAX_EDGE);
    const gray = luminancePlane(fitted.data, fitted.width, fitted.height);
    const blur = boxBlur(gray, fitted.width, fitted.height);
    const mag = contourMag(gray, blur, fitted.width, fitted.height);
    const hist = new Uint32Array(256);
    for (let i = 0; i < mag.length; i++) hist[mag[i]]++;
    const need = mag.length * 0.9;
    let seen = 0;
    let cut = 255;
    for (let v = 0; v < 256; v++) {
      seen += hist[v];
      if (seen >= need) {
        cut = v;
        break;
      }
    }
    if (cut < 28) cut = 28;
    const edge = new Uint8Array(mag.length);
    for (let i = 0; i < mag.length; i++) if (mag[i] >= cut) edge[i] = 1;
    const w = fitted.width;
    const h = fitted.height;
    const out = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let on = 0;
        for (let dy = -1; dy <= 1 && !on; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            if (edge[yy * w + xx]) {
              on = 1;
              break;
            }
          }
        }
        const v = on ? 0 : 255;
        const o = (y * w + x) * 4;
        out[o] = v;
        out[o + 1] = v;
        out[o + 2] = v;
        out[o + 3] = 255;
      }
    }
    return { data: out, width: w, height: h };
  }

  return {
    MEAN: MEAN,
    STD: STD,
    SIZE: SIZE,
    preprocessRGBA: preprocessRGBA,
    targetSize: targetSize,
    lineArtRGBA: lineArtRGBA,
  };
});
