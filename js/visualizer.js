/*!
 * LUMEN · 2D ice-crystal stage  (v5)
 * ───────────────────────────────────────────────────────────────────────────
 * A flat, front-facing Canvas 2D stage. No perspective, no WebGL, no 3D model.
 * The depth comes from painting: faceted crystal bars with a glass shell and a
 * hot inner ridge; a lacquered, individually lit keybed; and restrained bloom
 * from the strike rail. The note field is transparent — the deep blue night
 * behind it is the CSS ambient gradient.
 *
 * Rendering model
 * · Notes are clipped at the strike line and consumed from the front. The
 *   gradient inside a bar is static: nothing fades as a whole.
 * · The keybed is painted once into a full-resolution offscreen canvas and
 *   blitted 1:1 every frame. Only active-key light is painted live.
 * · Resolution follows devicePixelRatio up to 3× with a 32 MP pixel budget;
 *   it steps down only when sustained Canvas command cost exceeds 6.8 ms.
 */
(function (global) {
  'use strict';

  const TAU = Math.PI * 2;
  const BLACK_PCS = new Set([1, 3, 6, 8, 10]);
  // Ice family: glacier cyan → azure → periwinkle → indigo → pale lilac.
  const COLOR_STOPS = [
    { at: 0.0, c: [125, 214, 244] },
    { at: 0.28, c: [107, 167, 244] },
    { at: 0.54, c: [123, 137, 246] },
    { at: 0.76, c: [155, 132, 245] },
    { at: 1.0, c: [197, 166, 250] }
  ];
  const ICE_WHITE = [232, 247, 255];
  const MAX_PIXELS = 32_000_000;
  const COST_BUDGET_MS = 6.8;

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const hash = (n) => {
    const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return s - Math.floor(s);
  };
  const rgba = (c, a) => `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${clamp(a, 0, 1).toFixed(3)})`;
  const mix = (a, b, t) => [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t
  ];

  function tintForPitch(midi) {
    const u = clamp((midi - 21) / 87, 0, 1);
    for (let i = 1; i < COLOR_STOPS.length; i++) {
      if (u <= COLOR_STOPS[i].at) {
        const a = COLOR_STOPS[i - 1];
        const b = COLOR_STOPS[i];
        return mix(a.c, b.c, (u - a.at) / (b.at - a.at));
      }
    }
    return COLOR_STOPS[COLOR_STOPS.length - 1].c.slice();
  }

  function colorBucket(midi) {
    return clamp(Math.round(((midi - 21) / 87) * (COLOR_STOPS.length - 1)), 0, COLOR_STOPS.length - 1);
  }

  function roundedRect(ctx, x, y, w, h, radii) {
    const input = Array.isArray(radii) ? radii : [radii, radii, radii, radii];
    const limit = Math.max(0, Math.min(w, h) / 2);
    const tl = clamp(input[0] || 0, 0, limit);
    const tr = clamp(input[1] || 0, 0, limit);
    const br = clamp(input[2] || 0, 0, limit);
    const bl = clamp(input[3] || 0, 0, limit);
    ctx.beginPath();
    ctx.moveTo(x + tl, y);
    ctx.lineTo(x + w - tr, y);
    if (tr) ctx.arcTo(x + w, y, x + w, y + tr, tr);
    ctx.lineTo(x + w, y + h - br);
    if (br) ctx.arcTo(x + w, y + h, x + w - br, y + h, br);
    ctx.lineTo(x + bl, y + h);
    if (bl) ctx.arcTo(x, y + h, x, y + h - bl, bl);
    ctx.lineTo(x, y + tl);
    if (tl) ctx.arcTo(x, y, x + tl, y, tl);
    ctx.closePath();
  }

  // Ice prism silhouette: clipped shoulders + clipped feet.
  function crystalPath(ctx, x, y, w, h, topCut, bottomCut) {
    const ct = clamp(topCut, 0, Math.min(w, h) * 0.3);
    const cb = clamp(bottomCut, 0, Math.min(w, h) * 0.22);
    ctx.beginPath();
    ctx.moveTo(x + ct, y);
    ctx.lineTo(x + w - ct, y);
    ctx.lineTo(x + w, y + ct);
    ctx.lineTo(x + w, y + h - cb);
    ctx.lineTo(x + w - cb, y + h);
    ctx.lineTo(x + cb, y + h);
    ctx.lineTo(x, y + h - cb);
    ctx.lineTo(x, y + ct);
    ctx.closePath();
  }

  function diamondPath(ctx, cx, cy, rx, ry) {
    ctx.beginPath();
    ctx.moveTo(cx, cy - ry);
    ctx.lineTo(cx + rx, cy);
    ctx.lineTo(cx, cy + ry);
    ctx.lineTo(cx - rx, cy);
    ctx.closePath();
  }

  function lowerBound(notes, time) {
    let lo = 0;
    let hi = notes.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (notes[mid].start < time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  class PianoVisualizer {
    constructor(canvas, options = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d', { alpha: true, desynchronized: false });
      this.track = null;
      this.notes = [];
      this.w = 0;
      this.h = 0;
      this.dpr = 1;
      this.nativeDpr = 1;
      this.geom = null;
      this.maxDuration = 0;
      this.speed = 1;
      this.showParticles = options.particles !== false;
      this.showLabels = options.labels !== false;
      this.fieldTop = 0;
      this.prefersReducedMotion = !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);

      this._keyboardCache = null;
      this._quality = 1;
      this._autoQuality = true;
      this._perfSum = 0;
      this._perfCount = 0;
      this._perfAvg = 0;
      this._nowSec = 0;
      this._glowSprites = this._buildGlowSprites();

      this._onResize = () => this.resize();
      if (global.ResizeObserver) {
        this._resizeObserver = new ResizeObserver(this._onResize);
        this._resizeObserver.observe(canvas.parentElement || canvas);
      }
      global.addEventListener('resize', this._onResize, { passive: true });
      this.resize();
      this._watchDevicePixelRatio();
    }

    _watchDevicePixelRatio() {
      if (!global.matchMedia) return;
      if (this._dprQuery && this._dprListener) {
        if (this._dprQuery.removeEventListener) this._dprQuery.removeEventListener('change', this._dprListener);
        else if (this._dprQuery.removeListener) this._dprQuery.removeListener(this._dprListener);
      }
      this._dprQuery = global.matchMedia(`(resolution: ${global.devicePixelRatio || 1}dppx)`);
      this._dprListener = () => {
        this._onResize();
        this._watchDevicePixelRatio();
      };
      if (this._dprQuery.addEventListener) this._dprQuery.addEventListener('change', this._dprListener, { once: true });
      else if (this._dprQuery.addListener) this._dprQuery.addListener(this._dprListener);
    }

    get qualityInfo() {
      return {
        mode: 'canvas2d',
        cssWidth: this.w,
        cssHeight: this.h,
        pixelWidth: this.canvas.width,
        pixelHeight: this.canvas.height,
        scale: this.dpr,
        nativeDpr: this.nativeDpr,
        quality: this._quality,
        renderCostMs: this._perfAvg
      };
    }

    setTrack(track) {
      this.track = track || null;
      this.notes = track ? track.notes : [];
      this.maxDuration = 0;
      for (const note of this.notes) {
        this.maxDuration = Math.max(this.maxDuration, Math.min(note.duration, 12));
      }
      this._buildGeometry();
    }

    setSpeed(value) {
      this.speed = clamp(Number(value) || 1, 0.6, 1.6);
    }

    /** Top of the note field in CSS pixels; set by the layout from the hero. */
    setFieldTop(value) {
      const next = Math.max(0, Number(value) || 0);
      if (Math.abs(next - this.fieldTop) > 0.5) this.fieldTop = next;
    }

    setOptions(options = {}) {
      if (typeof options.particles === 'boolean') this.showParticles = options.particles;
      if (typeof options.labels === 'boolean' && options.labels !== this.showLabels) {
        this.showLabels = options.labels;
        this._keyboardCache = null;
      }
    }

    /** Called once web fonts have loaded so baked octave markers use Manrope. */
    refreshCaches() {
      this._keyboardCache = null;
    }

    _computeScale(w, h) {
      const native = Math.max(1, Number(global.devicePixelRatio) || 1);
      this.nativeDpr = native;
      let scale = Math.min(native, 3) * this._quality;
      const pixels = w * h * scale * scale;
      if (pixels > MAX_PIXELS) scale *= Math.sqrt(MAX_PIXELS / pixels);
      return clamp(scale, 1, 4);
    }

    _applyScale(scale) {
      const bw = Math.max(1, Math.round(this.w * scale));
      const bh = Math.max(1, Math.round(this.h * scale));
      this.dpr = scale;
      if (this.canvas.width !== bw) this.canvas.width = bw;
      if (this.canvas.height !== bh) this.canvas.height = bh;
      this._buildGeometry();
    }

    resize() {
      const parent = this.canvas.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      const w = Math.round(rect.width);
      const h = Math.round(rect.height);
      if (w < 1 || h < 1) return;
      const nextScale = this._computeScale(w, h);
      if (w === this.w && h === this.h && Math.abs(nextScale - this.dpr) < 0.002) return;
      this.w = w;
      this.h = h;
      this._applyScale(nextScale);
    }

    _buildGeometry() {
      if (!this.w || !this.h) return;
      const W = this.w;
      const H = this.h;
      const scale = this.dpr;
      const snap = (v) => Math.round(v * scale) / scale;
      const compact = W < 680;

      let keyboardH = clamp(H * (compact ? 0.26 : 0.272), H < 340 ? 80 : 96, 218);
      keyboardH = Math.min(keyboardH, Math.max(80, H * 0.42));
      const keyboardTop = Math.round(H - keyboardH);
      const slipH = compact ? 7 : 10;
      const feltH = compact ? 4 : 5;
      const railH = slipH + feltH;
      const keyTop = keyboardTop + railH;

      let rawMin = 108;
      let rawMax = 21;
      for (const note of this.notes) {
        if (note.midi < rawMin) rawMin = note.midi;
        if (note.midi > rawMax) rawMax = note.midi;
      }
      if (!this.notes.length) {
        rawMin = 36;
        rawMax = 84;
      }

      let lo;
      let hi;
      if (W >= 1000) {
        // Full, standard 88-key instrument on desktop: A0–C8, 52 + 36.
        lo = 21;
        hi = 108;
      } else {
        const minKeys = W < 520 ? 46 : W < 800 ? 54 : 60;
        lo = Math.max(21, rawMin - 2);
        hi = Math.min(108, rawMax + 2);
        if (hi - lo + 1 < minKeys) {
          const extra = minKeys - (hi - lo + 1);
          lo -= Math.floor(extra * 0.45);
          hi += extra - Math.floor(extra * 0.45);
        }
        if (lo < 21) {
          hi = Math.min(108, hi + (21 - lo));
          lo = 21;
        }
        if (hi > 108) {
          lo = Math.max(21, lo - (hi - 108));
          hi = 108;
        }
        const span = hi - lo + 1;
        const centeredLo = clamp(Math.round(60 - (span - 1) / 2), 21, 108 - span + 1);
        if (centeredLo <= rawMin - 1 && centeredLo + span - 1 >= rawMax + 1) lo = centeredLo;
        hi = lo + span - 1;
        while (lo > 21 && BLACK_PCS.has(lo % 12)) lo--;
        while (hi < 108 && BLACK_PCS.has(hi % 12)) hi++;
      }

      const whitePitches = [];
      for (let midi = lo; midi <= hi; midi++) {
        if (!BLACK_PCS.has(midi % 12)) whitePitches.push(midi);
      }
      const sidePad = W >= 1000 ? Math.min(64, Math.round(W * 0.038)) : (W >= 681 ? Math.round(W * 0.018) : 0);
      const whiteWidth = (W - sidePad * 2) / whitePitches.length;
      const whites = [];
      const blacks = [];
      const keyMap = {};

      whitePitches.forEach((midi, index) => {
        const x = snap(sidePad + index * whiteWidth);
        const x2 = snap(sidePad + (index + 1) * whiteWidth);
        const key = {
          midi,
          isBlack: false,
          x,
          w: x2 - x,
          center: snap(sidePad + (index + 0.5) * whiteWidth),
          whiteIndex: index,
          color: tintForPitch(midi),
          colorIndex: colorBucket(midi)
        };
        whites.push(key);
        keyMap[midi] = key;
      });

      const blackWidth = whiteWidth * 0.62;
      for (let midi = lo; midi <= hi; midi++) {
        if (!BLACK_PCS.has(midi % 12)) continue;
        const left = keyMap[midi - 1];
        const right = keyMap[midi + 1];
        if (!left || !right || left.isBlack || right.isBlack) continue;
        const center = snap(sidePad + (left.whiteIndex + 1) * whiteWidth);
        const x = snap(center - blackWidth / 2);
        const x2 = snap(center + blackWidth / 2);
        const key = {
          midi,
          isBlack: true,
          x,
          w: x2 - x,
          center,
          whiteIndex: -1,
          color: tintForPitch(midi),
          colorIndex: colorBucket(midi)
        };
        blacks.push(key);
        keyMap[midi] = key;
      }

      const cKeys = whites.filter((key) => key.midi % 12 === 0 && key.whiteIndex > 0);
      const seam = clamp(whiteWidth * 0.026, 0.52, 1.1);
      const blackH = Math.max(28, Math.round((H - keyTop) * 0.64));

      this.geom = {
        keyboardTop,
        keyboardH: H - keyboardTop,
        keyTop,
        railH,
        slipH,
        feltH,
        whiteTop: keyTop,
        blackTop: keyTop,
        whiteBottom: H,
        blackH,
        seam,
        sidePad,
        whiteWidth,
        whites,
        blacks,
        keyMap,
        cKeys,
        lo,
        hi,
        compact
      };

      for (const note of this.notes) {
        const key = keyMap[note.midi];
        note._color = key ? key.color : tintForPitch(note.midi);
        note._colorIndex = key ? key.colorIndex : colorBucket(note.midi);
        note._isBlack = key ? key.isBlack : false;
      }
      this._keyboardCache = null;
    }

    _trackRenderCost(costMs) {
      if (!this._autoQuality) return;
      if (!isFinite(costMs) || costMs > 40) {
        this._perfSum = 0;
        this._perfCount = 0;
        return;
      }
      this._perfSum += costMs;
      this._perfCount += 1;
      if (this._perfCount < 100) return;
      const avg = this._perfSum / this._perfCount;
      this._perfAvg = Math.round(avg * 100) / 100;
      this._perfSum = 0;
      this._perfCount = 0;
      const nativeMin = Math.min(1, this.nativeDpr);
      if (avg > COST_BUDGET_MS && this.dpr > nativeMin + 0.02 && this._quality > 0.38) {
        this._quality = Math.max(0.38, this._quality * 0.86);
        const next = this._computeScale(this.w, this.h);
        if (Math.abs(next - this.dpr) > 0.02) this._applyScale(next);
      }
    }

    /* --------------------------------------------------------------------
       Bloom sprites — one soft ice-glow plate per palette stop.
       -------------------------------------------------------------------- */
    _buildGlowSprites() {
      const sprites = [];
      for (const stop of COLOR_STOPS) {
        const cv = document.createElement('canvas');
        cv.width = 96;
        cv.height = 384;
        const x = cv.getContext('2d');
        const g = x.createLinearGradient(0, 0, 0, 384);
        g.addColorStop(0, rgba(stop.c, 0));
        g.addColorStop(0.2, rgba(stop.c, 0.025));
        g.addColorStop(0.58, rgba(stop.c, 0.13));
        g.addColorStop(0.82, rgba(mix(stop.c, ICE_WHITE, 0.28), 0.34));
        g.addColorStop(0.915, rgba(mix(stop.c, ICE_WHITE, 0.4), 0.48));
        g.addColorStop(1, rgba(mix(stop.c, ICE_WHITE, 0.55), 0));
        x.fillStyle = g;
        x.fillRect(0, 0, 96, 384);
        x.globalCompositeOperation = 'destination-in';
        const hg = x.createLinearGradient(0, 0, 96, 0);
        hg.addColorStop(0, 'rgba(0,0,0,0)');
        hg.addColorStop(0.22, 'rgba(0,0,0,0.32)');
        hg.addColorStop(0.5, 'rgba(0,0,0,1)');
        hg.addColorStop(0.78, 'rgba(0,0,0,0.32)');
        hg.addColorStop(1, 'rgba(0,0,0,0)');
        x.fillStyle = hg;
        x.fillRect(0, 0, 96, 384);
        sprites.push(cv);
      }
      return sprites;
    }

    /* --------------------------------------------------------------------
       Keyboard cache — painted once per geometry / DPR / font change.
       -------------------------------------------------------------------- */
    _ensureKeyboardCache() {
      if (this._keyboardCache) return this._keyboardCache;
      const cache = document.createElement('canvas');
      const topDev = Math.round(this.geom.keyboardTop * this.dpr);
      cache.width = this.canvas.width;
      cache.height = Math.max(1, this.canvas.height - topDev);
      const c = cache.getContext('2d', { alpha: false });
      this._paintFlatKeyboardBase(c, topDev);
      this._keyboardCache = cache;
      return cache;
    }

    _paintKeyboardBase(c, topDev) {
      const g = this.geom;
      const W = this.w;
      const H = this.h;
      const top = g.keyboardTop;
      const dpr = this.dpr;

      c.save();
      c.setTransform(dpr, 0, 0, dpr, 0, -topDev);
      c.beginPath();
      c.rect(0, top, W, H - top);
      c.clip();
      c.imageSmoothingEnabled = true;

      // Blue-black lacquer case beneath the keybed.
      c.fillStyle = '#02050b';
      c.fillRect(0, top, W, H - top);

      // ── Ivory ceramic keys: cool sky light at the strike line, warm satin
      //    ivory through the body, slate shadow toward the player. ──────────
      for (const key of g.whites) {
        const kx = key.x + g.seam / 2;
        const kw = key.w - g.seam;
        if (kw <= 1) continue;
        const ky = g.whiteTop;
        const bottom = g.whiteBottom;
        const h = bottom - ky;
        const r = Math.min(4.5, kw * 0.18);

        c.save();
        roundedRect(c, kx, ky, kw, h, [0, 0, r, r]);
        c.clip();

        const grad = c.createLinearGradient(0, ky, 0, bottom);
        grad.addColorStop(0, '#f3f9ff');
        grad.addColorStop(0.07, '#fcf9f3');
        grad.addColorStop(0.26, '#f5eee5');
        grad.addColorStop(0.62, '#ebe2d6');
        grad.addColorStop(0.88, '#d9d1c7');
        grad.addColorStop(1, '#cac3ba');
        c.fillStyle = grad;
        c.fillRect(kx, ky, kw, h);

        // Cold spill from the ice-blue rail on the back third of the key.
        const sky = c.createLinearGradient(0, ky, 0, ky + Math.min(64, h * 0.34));
        sky.addColorStop(0, 'rgba(126,199,255,0.23)');
        sky.addColorStop(0.35, 'rgba(126,199,255,0.075)');
        sky.addColorStop(1, 'rgba(126,199,255,0)');
        c.fillStyle = sky;
        c.fillRect(kx, ky, kw, Math.min(64, h * 0.34));

        // Recessed shadow just below the key slip.
        const underRail = c.createLinearGradient(0, ky, 0, ky + 28);
        underRail.addColorStop(0, 'rgba(2,6,14,0.44)');
        underRail.addColorStop(0.32, 'rgba(2,6,14,0.16)');
        underRail.addColorStop(1, 'rgba(2,6,14,0)');
        c.fillStyle = underRail;
        c.fillRect(kx, ky, kw, 28);

        // Left ceramic catchlight.
        const lw = Math.min(6.5, kw * 0.2);
        const leftGlow = c.createLinearGradient(kx, 0, kx + lw, 0);
        leftGlow.addColorStop(0, 'rgba(250,253,255,0.58)');
        leftGlow.addColorStop(0.32, 'rgba(247,251,255,0.2)');
        leftGlow.addColorStop(1, 'rgba(247,251,255,0)');
        c.fillStyle = leftGlow;
        c.fillRect(kx, ky, lw, h);

        // Right falloff and seam.
        const rw = Math.min(7, kw * 0.22);
        const rightShade = c.createLinearGradient(kx + kw - rw, 0, kx + kw, 0);
        rightShade.addColorStop(0, 'rgba(2,6,14,0)');
        rightShade.addColorStop(1, 'rgba(2,6,14,0.34)');
        c.fillStyle = rightShade;
        c.fillRect(kx + kw - rw, ky, rw, h);

        // A narrow satin sheen running the length of the ivory.
        const sx = kx + kw * 0.56;
        const sw = Math.max(1.1, kw * 0.22);
        const sheen = c.createLinearGradient(sx, 0, sx + sw, 0);
        sheen.addColorStop(0, 'rgba(255,255,255,0)');
        sheen.addColorStop(0.48, 'rgba(255,255,255,0.11)');
        sheen.addColorStop(1, 'rgba(255,255,255,0)');
        c.fillStyle = sheen;
        c.fillRect(sx, ky + 18, sw, h - 18);

        // Return of light on the front lip.
        const lip = c.createLinearGradient(0, bottom - 32, 0, bottom);
        lip.addColorStop(0, 'rgba(229,242,255,0)');
        lip.addColorStop(0.68, 'rgba(229,242,255,0.1)');
        lip.addColorStop(1, 'rgba(255,253,246,0.22)');
        c.fillStyle = lip;
        c.fillRect(kx, bottom - 32, kw, 32);

        c.restore();

        roundedRect(c, kx + 0.35, ky + 0.35, kw - 0.7, h - 0.7, [0, 0, r, r]);
        c.strokeStyle = 'rgba(3,7,14,0.72)';
        c.lineWidth = 0.85;
        c.stroke();
      }

      // A single glassy front reflection across the ivory row.
      c.save();
      c.beginPath();
      c.rect(0, g.whiteTop, W, g.whiteBottom - g.whiteTop);
      c.clip();
      c.globalCompositeOperation = 'screen';
      const sweep = c.createLinearGradient(0, H - 102, 0, H - 22);
      sweep.addColorStop(0, 'rgba(158,214,255,0)');
      sweep.addColorStop(0.44, 'rgba(158,214,255,0.055)');
      sweep.addColorStop(0.66, 'rgba(224,243,255,0.115)');
      sweep.addColorStop(0.82, 'rgba(158,214,255,0.045)');
      sweep.addColorStop(1, 'rgba(158,214,255,0)');
      c.fillStyle = sweep;
      c.fillRect(0, H - 102, W, 80);
      c.restore();

      // ── Black keys: obsidian blue-black, mirrored crown, icy left bevel. ──
      for (const key of g.blacks) {
        const kx = key.x;
        const kw = key.w;
        if (kw <= 1) continue;
        const ky = g.blackTop;
        const kh = g.blackH;
        const r = Math.min(2.4, kw * 0.15);

        // Soft contact shadow onto the ivory.
        c.save();
        c.shadowColor = 'rgba(0,3,12,0.7)';
        c.shadowBlur = 12;
        c.shadowOffsetY = 5.5;
        c.shadowOffsetX = 1.2;
        c.fillStyle = '#030710';
        roundedRect(c, kx, ky, kw, kh, [0, 0, r, r]);
        c.fill();
        c.restore();

        c.save();
        roundedRect(c, kx, ky, kw, kh, [0, 0, r, r]);
        c.clip();

        const grad = c.createLinearGradient(0, ky, 0, ky + kh);
        grad.addColorStop(0, '#5a7088');
        grad.addColorStop(0.045, '#293e56');
        grad.addColorStop(0.15, '#0d1a2a');
        grad.addColorStop(0.42, '#060f1b');
        grad.addColorStop(0.7, '#030912');
        grad.addColorStop(0.9, '#02060c');
        grad.addColorStop(1, '#010307');
        c.fillStyle = grad;
        c.fillRect(kx, ky, kw, kh);

        // Crown film reflection.
        const crown = c.createLinearGradient(0, ky, 0, ky + kh * 0.22);
        crown.addColorStop(0, 'rgba(174,220,255,0.3)');
        crown.addColorStop(0.2, 'rgba(174,220,255,0.1)');
        crown.addColorStop(1, 'rgba(174,220,255,0)');
        c.fillStyle = crown;
        c.fillRect(kx, ky, kw, kh * 0.22);

        // Cool left bevel and right dark bevel.
        const lw = Math.min(4, kw * 0.22);
        const leftEdge = c.createLinearGradient(kx, 0, kx + lw, 0);
        leftEdge.addColorStop(0, 'rgba(183,230,255,0.46)');
        leftEdge.addColorStop(0.3, 'rgba(174,224,255,0.16)');
        leftEdge.addColorStop(1, 'rgba(174,224,255,0)');
        c.fillStyle = leftEdge;
        c.fillRect(kx, ky, lw, kh);

        const rw = Math.min(4.2, kw * 0.24);
        const rightEdge = c.createLinearGradient(kx + kw - rw, 0, kx + kw, 0);
        rightEdge.addColorStop(0, 'rgba(0,0,0,0)');
        rightEdge.addColorStop(1, 'rgba(0,0,0,0.68)');
        c.fillStyle = rightEdge;
        c.fillRect(kx + kw - rw, ky, rw, kh);

        // A soft window-like vertical gloss on the right half.
        const vx = kx + kw * 0.57;
        const vw = Math.max(1.1, kw * 0.16);
        const vg = c.createLinearGradient(0, ky + 4, 0, ky + kh * 0.63);
        vg.addColorStop(0, 'rgba(222,243,255,0.22)');
        vg.addColorStop(0.35, 'rgba(222,243,255,0.09)');
        vg.addColorStop(1, 'rgba(222,243,255,0)');
        c.fillStyle = vg;
        c.fillRect(vx, ky + 4, vw, kh * 0.63);

        // Cold lip above the front edge.
        const rim = c.createLinearGradient(0, ky + kh - 9, 0, ky + kh);
        rim.addColorStop(0, 'rgba(102,159,255,0)');
        rim.addColorStop(1, 'rgba(102,159,255,0.15)');
        c.fillStyle = rim;
        c.fillRect(kx, ky + kh - 9, kw, 9);

        c.restore();

        roundedRect(c, kx + 0.35, ky + 0.35, kw - 0.7, kh - 0.7, [0, 0, r, r]);
        c.strokeStyle = 'rgba(188,220,255,0.14)';
        c.lineWidth = 0.8;
        c.stroke();

        // Two hairline crown reflections — the defining lacquer cue.
        const hlX = kx + Math.min(4, kw * 0.2);
        const hlW = Math.max(0, kw - Math.min(8, kw * 0.4));
        c.fillStyle = 'rgba(226,246,255,0.42)';
        c.fillRect(hlX, ky + 2.4, hlW, 0.9);
        c.fillStyle = 'rgba(226,246,255,0.13)';
        c.fillRect(kx + Math.min(3, kw * 0.16), ky + 4.2, Math.max(0, kw - Math.min(6, kw * 0.32)), 0.7);
      }

      // A single slanted reflection drifts across the lacquer like cold glass.
      c.save();
      c.beginPath();
      c.rect(0, g.keyTop, W, H - g.keyTop);
      c.clip();
      c.globalCompositeOperation = 'screen';
      const diagonal = c.createLinearGradient(W * 0.12, 0, W * 0.42, 0);
      diagonal.addColorStop(0, 'rgba(200,233,255,0)');
      diagonal.addColorStop(0.48, 'rgba(200,233,255,0.045)');
      diagonal.addColorStop(0.58, 'rgba(236,249,255,0.068)');
      diagonal.addColorStop(0.7, 'rgba(200,233,255,0.032)');
      diagonal.addColorStop(1, 'rgba(200,233,255,0)');
      c.fillStyle = diagonal;
      c.beginPath();
      c.moveTo(W * 0.31, g.keyTop);
      c.lineTo(W * 0.51, g.keyTop);
      c.lineTo(W * 0.25, H);
      c.lineTo(W * 0.04, H);
      c.closePath();
      c.fill();
      c.restore();

      // Grounding shade at the front lip.
      const foot = c.createLinearGradient(0, H - 42, 0, H);
      foot.addColorStop(0, 'rgba(0,0,0,0)');
      foot.addColorStop(0.62, 'rgba(0,0,0,0.14)');
      foot.addColorStop(1, 'rgba(1,3,8,0.44)');
      c.fillStyle = foot;
      c.fillRect(0, H - 42, W, 42);

      // Baked octave labels (cache is invalidated when Manrope is ready).
      if (this.showLabels && g.whiteWidth >= 19) {
        c.font = '500 9.5px Manrope, "Segoe UI", sans-serif';
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillStyle = 'rgba(14,25,38,0.48)';
        for (const key of g.whites) {
          if (key.midi % 12 === 0) c.fillText(`C${Math.floor(key.midi / 12) - 1}`, key.center, H - 15.5);
        }
      }

      // ── Lacquered key slip over a deep wine felt strip ────────────────────
      const slipBottom = top + g.slipH;
      const slipGrad = c.createLinearGradient(0, top, 0, slipBottom);
      slipGrad.addColorStop(0, '#273950');
      slipGrad.addColorStop(0.16, '#101e30');
      slipGrad.addColorStop(0.5, '#081320');
      slipGrad.addColorStop(0.84, '#030812');
      slipGrad.addColorStop(1, '#02050b');
      c.fillStyle = slipGrad;
      c.fillRect(0, top, W, g.slipH);

      // Champagne catchlight across the lacquer — a quiet tie to the gold UI.
      const topLight = c.createLinearGradient(0, 0, W, 0);
      topLight.addColorStop(0, 'rgba(224,203,165,0.08)');
      topLight.addColorStop(0.22, 'rgba(234,217,184,0.28)');
      topLight.addColorStop(0.5, 'rgba(246,230,202,0.44)');
      topLight.addColorStop(0.78, 'rgba(234,217,184,0.28)');
      topLight.addColorStop(1, 'rgba(224,203,165,0.08)');
      c.fillStyle = topLight;
      c.fillRect(0, top, W, 1);

      const glossY = slipBottom - g.slipH * 0.43;
      c.fillStyle = 'rgba(150,205,255,0.045)';
      c.fillRect(0, glossY, W, Math.max(0.8, g.slipH * 0.17));
      c.fillStyle = 'rgba(0,0,0,0.3)';
      c.fillRect(0, slipBottom - 1.2, W, 1.2);

      // Deep wine felt with fine deterministic fibres.
      const feltTop = slipBottom;
      const feltGrad = c.createLinearGradient(0, feltTop, 0, feltTop + g.feltH);
      feltGrad.addColorStop(0, '#4e1927');
      feltGrad.addColorStop(0.36, '#36111e');
      feltGrad.addColorStop(1, '#1b0711');
      c.fillStyle = feltGrad;
      c.fillRect(0, feltTop, W, g.feltH);

      c.save();
      c.beginPath();
      c.rect(0, feltTop, W, g.feltH);
      c.clip();
      let fibreSeed = 104729;
      const fibreRandom = () => {
        fibreSeed = (fibreSeed * 1664525 + 1013904223) >>> 0;
        return fibreSeed / 4294967296;
      };
      const fibreCount = Math.max(60, Math.round(W * 0.55));
      for (let i = 0; i < fibreCount; i++) {
        const fx = fibreRandom() * W;
        const fy = feltTop + fibreRandom() * g.feltH;
        const fh = Math.max(0.5, 0.6 + fibreRandom() * 1.2);
        c.fillStyle = fibreRandom() > 0.5
          ? `rgba(255,178,196,${(0.035 + fibreRandom() * 0.06).toFixed(3)})`
          : `rgba(12,0,5,${(0.09 + fibreRandom() * 0.12).toFixed(3)})`;
        c.fillRect(fx, fy, Math.max(0.55, 1 / dpr), fh);
      }
      c.restore();
      c.fillStyle = 'rgba(255,198,213,0.18)';
      c.fillRect(0, feltTop, W, 0.65);

      const feltContact = c.createLinearGradient(0, g.keyTop - 2.4, 0, g.keyTop);
      feltContact.addColorStop(0, 'rgba(0,0,0,0)');
      feltContact.addColorStop(1, 'rgba(0,0,0,0.46)');
      c.fillStyle = feltContact;
      c.fillRect(0, g.keyTop - 2.4, W, 2.4);

      c.restore();
    }

    /* --------------------------------------------------------------------
       Glass keybed — polished crystal-white glass and cobalt obsidian glass.
       Painted once into the offscreen keybed cache. All of the "thickness"
       comes from hard specular edges and layered 2D gradients, not 3D.
       -------------------------------------------------------------------- */
    _paintGlassKeyboardBase(c, topDev) {
      const g = this.geom;
      const W = this.w;
      const H = this.h;
      const top = g.keyboardTop;
      const dpr = this.dpr;

      c.save();
      c.setTransform(dpr, 0, 0, dpr, 0, -topDev);
      c.beginPath();
      c.rect(0, top, W, H - top);
      c.clip();
      c.imageSmoothingEnabled = true;

      c.fillStyle = '#020610';
      c.fillRect(0, top, W, H - top);

      // ── Natural keys: crystal-white glass. Cool from the rail down to a
      //    deep sapphire foot, with razor edges and polished bevels. ─────────
      for (const key of g.whites) {
        const kx = key.x + g.seam / 2;
        const kw = key.w - g.seam;
        if (kw <= 1) continue;
        const ky = g.whiteTop;
        const h = g.whiteBottom - ky;
        const r = Math.min(4.8, kw * 0.18);

        c.save();
        roundedRect(c, kx, ky, kw, h, [0, 0, r, r]);
        c.clip();

        const base = c.createLinearGradient(0, ky, 0, ky + h);
        base.addColorStop(0, '#f9feff');
        base.addColorStop(0.065, '#edf9ff');
        base.addColorStop(0.2, '#d9efff');
        base.addColorStop(0.44, '#bfdcf5');
        base.addColorStop(0.7, '#9abfe3');
        base.addColorStop(0.9, '#7799c0');
        base.addColorStop(1, '#5979a1');
        c.fillStyle = base;
        c.fillRect(kx, ky, kw, h);

        // Cylindrical glass: bright left shoulder, dark right flank.
        const roll = c.createLinearGradient(kx, 0, kx + kw, 0);
        roll.addColorStop(0, 'rgba(255,255,255,0.46)');
        roll.addColorStop(0.055, 'rgba(240,251,255,0.28)');
        roll.addColorStop(0.2, 'rgba(233,249,255,0.03)');
        roll.addColorStop(0.52, 'rgba(2,10,26,0)');
        roll.addColorStop(0.81, 'rgba(3,10,24,0.24)');
        roll.addColorStop(1, 'rgba(1,5,14,0.66)');
        c.fillStyle = roll;
        c.fillRect(kx, ky, kw, h);

        // Light caught inside the glass.
        const inner = c.createLinearGradient(0, ky + 4, 0, ky + h - 8);
        inner.addColorStop(0, 'rgba(248,254,255,0.38)');
        inner.addColorStop(0.22, 'rgba(209,239,255,0.2)');
        inner.addColorStop(0.55, 'rgba(163,214,255,0.075)');
        inner.addColorStop(1, 'rgba(155,205,255,0)');
        c.fillStyle = inner;
        c.fillRect(kx + kw * 0.18, ky + 2, kw * 0.62, h - 4);

        // Deep shade where the glass enters the lacquer rail.
        const railShadow = c.createLinearGradient(0, ky, 0, ky + 16);
        railShadow.addColorStop(0, 'rgba(1,6,16,0.42)');
        railShadow.addColorStop(0.34, 'rgba(1,6,16,0.18)');
        railShadow.addColorStop(1, 'rgba(1,6,16,0)');
        c.fillStyle = railShadow;
        c.fillRect(kx, ky, kw, 16);

        // Top glass rim.
        c.fillStyle = 'rgba(250,255,255,0.84)';
        c.fillRect(kx, ky, kw, 1.1);

        // Hard specular strip (the "polished cut" of the glass).
        const sx = kx + Math.max(1.4, kw * 0.085);
        const sw = Math.max(0.9, kw * 0.048);
        const spec = c.createLinearGradient(0, ky + 2, 0, ky + h - 10);
        spec.addColorStop(0, 'rgba(255,255,255,0.94)');
        spec.addColorStop(0.24, 'rgba(247,253,255,0.58)');
        spec.addColorStop(0.7, 'rgba(230,248,255,0.18)');
        spec.addColorStop(1, 'rgba(230,248,255,0.02)');
        c.fillStyle = spec;
        c.fillRect(sx, ky + 2, sw, h - 12);

        // Thin secondary reflection near the right shoulder.
        c.fillStyle = 'rgba(231,249,255,0.19)';
        c.fillRect(kx + kw * 0.71, ky + 12, Math.max(0.65, kw * 0.025), h * 0.53);

        // Thick glass foot: dark interior facet, bright front bevel.
        const footH = Math.min(32, h * 0.17);
        const foot = c.createLinearGradient(0, ky + h - footH, 0, ky + h);
        foot.addColorStop(0, 'rgba(2,8,20,0)');
        foot.addColorStop(0.5, 'rgba(2,8,20,0.16)');
        foot.addColorStop(0.82, 'rgba(205,238,255,0.18)');
        foot.addColorStop(1, 'rgba(235,251,255,0.55)');
        c.fillStyle = foot;
        c.fillRect(kx, ky + h - footH, kw, footH);
        c.fillStyle = 'rgba(255,255,255,0.72)';
        c.fillRect(kx + 1, ky + h - 1.4, kw - 2, 1.05);

        c.restore();

        // Double bevel: a sharp ice line and a dark ink line inside it.
        roundedRect(c, kx + 0.4, ky + 0.4, kw - 0.8, h - 0.8, [0, 0, r, r]);
        c.strokeStyle = 'rgba(214,242,255,0.58)';
        c.lineWidth = 0.9;
        c.stroke();
        roundedRect(c, kx + 1.35, ky + 1.35, kw - 2.7, h - 2.7, [0, 0, Math.max(0, r - 0.8), Math.max(0, r - 0.8)]);
        c.strokeStyle = 'rgba(2,10,23,0.45)';
        c.lineWidth = 0.7;
        c.stroke();
      }

      // One restrained diagonal reflection across the whole crystal row.
      c.save();
      c.beginPath();
      c.rect(0, g.whiteTop, W, g.whiteBottom - g.whiteTop);
      c.clip();
      c.globalCompositeOperation = 'screen';
      const sweep = c.createLinearGradient(W * 0.06, 0, W * 0.44, 0);
      sweep.addColorStop(0, 'rgba(205,239,255,0)');
      sweep.addColorStop(0.47, 'rgba(205,239,255,0.055)');
      sweep.addColorStop(0.58, 'rgba(245,254,255,0.1)');
      sweep.addColorStop(0.7, 'rgba(205,239,255,0.036)');
      sweep.addColorStop(1, 'rgba(205,239,255,0)');
      c.fillStyle = sweep;
      c.beginPath();
      c.moveTo(W * 0.29, g.keyTop);
      c.lineTo(W * 0.49, g.keyTop);
      c.lineTo(W * 0.22, H);
      c.lineTo(W * 0.02, H);
      c.closePath();
      c.fill();
      c.restore();

      // ── Accidentals: polished cobalt obsidian glass. ──────────────────────
      for (const key of g.blacks) {
        const kx = key.x;
        const kw = key.w;
        if (kw <= 1) continue;
        const ky = g.blackTop;
        const kh = g.blackH;
        const r = Math.min(2.6, kw * 0.15);

        c.save();
        c.shadowColor = 'rgba(0,2,11,0.86)';
        c.shadowBlur = 13;
        c.shadowOffsetY = 6;
        c.shadowOffsetX = 1.2;
        c.fillStyle = '#020710';
        roundedRect(c, kx, ky, kw, kh, [0, 0, r, r]);
        c.fill();
        c.restore();

        c.save();
        roundedRect(c, kx, ky, kw, kh, [0, 0, r, r]);
        c.clip();

        const base = c.createLinearGradient(0, ky, 0, ky + kh);
        base.addColorStop(0, '#7eaed6');
        base.addColorStop(0.028, '#315a83');
        base.addColorStop(0.1, '#102b48');
        base.addColorStop(0.3, '#071a32');
        base.addColorStop(0.6, '#040f20');
        base.addColorStop(0.86, '#010711');
        base.addColorStop(1, '#01040b');
        c.fillStyle = base;
        c.fillRect(kx, ky, kw, kh);

        const roll = c.createLinearGradient(kx, 0, kx + kw, 0);
        roll.addColorStop(0, 'rgba(210,242,255,0.46)');
        roll.addColorStop(0.1, 'rgba(153,216,255,0.17)');
        roll.addColorStop(0.34, 'rgba(8,24,45,0)');
        roll.addColorStop(0.78, 'rgba(0,2,8,0.22)');
        roll.addColorStop(1, 'rgba(0,0,0,0.82)');
        c.fillStyle = roll;
        c.fillRect(kx, ky, kw, kh);

        const crown = c.createLinearGradient(0, ky, 0, ky + kh * 0.2);
        crown.addColorStop(0, 'rgba(219,246,255,0.34)');
        crown.addColorStop(0.25, 'rgba(188,229,255,0.1)');
        crown.addColorStop(1, 'rgba(188,229,255,0)');
        c.fillStyle = crown;
        c.fillRect(kx, ky, kw, kh * 0.2);

        // Razor crown highlight — the key's defining cut line.
        c.fillStyle = 'rgba(244,253,255,0.9)';
        c.fillRect(kx + Math.min(3.4, kw * 0.16), ky + 2.1, Math.max(0, kw - Math.min(6.8, kw * 0.32)), 1.15);
        c.fillStyle = 'rgba(221,247,255,0.30)';
        c.fillRect(kx + Math.min(2.2, kw * 0.1), ky + 4.0, Math.max(0, kw - Math.min(4.4, kw * 0.2)), 0.7);

        // Sharp left bevel.
        c.fillStyle = 'rgba(225,248,255,0.66)';
        c.fillRect(kx + 0.6, ky + 1.8, Math.max(0.8, kw * 0.042), kh - 4.2);
        c.fillStyle = 'rgba(162,218,255,0.2)';
        c.fillRect(kx + Math.max(1.3, kw * 0.08), ky + 3, Math.max(0.55, kw * 0.022), kh * 0.7);

        // An oblique window-reflection cut across the black glass.
        const slash = c.createLinearGradient(0, ky + 4, 0, ky + kh * 0.48);
        slash.addColorStop(0, 'rgba(208,243,255,0.22)');
        slash.addColorStop(0.5, 'rgba(162,220,255,0.07)');
        slash.addColorStop(1, 'rgba(162,220,255,0)');
        c.fillStyle = slash;
        c.beginPath();
        c.moveTo(kx + kw * 0.54, ky + 4);
        c.lineTo(kx + kw * 0.76, ky + 4);
        c.lineTo(kx + kw * 0.41, ky + kh * 0.47);
        c.lineTo(kx + kw * 0.27, ky + kh * 0.47);
        c.closePath();
        c.fill();

        // Lower cold lip and glass base.
        const lip = c.createLinearGradient(0, ky + kh - 14, 0, ky + kh);
        lip.addColorStop(0, 'rgba(90,171,255,0)');
        lip.addColorStop(0.7, 'rgba(103,183,255,0.13)');
        lip.addColorStop(1, 'rgba(185,230,255,0.3)');
        c.fillStyle = lip;
        c.fillRect(kx, ky + kh - 14, kw, 14);
        c.fillStyle = 'rgba(203,239,255,0.45)';
        c.fillRect(kx + 1.2, ky + kh - 1.2, kw - 2.4, 0.8);

        c.restore();

        roundedRect(c, kx + 0.45, ky + 0.45, kw - 0.9, kh - 0.9, [0, 0, r, r]);
        c.strokeStyle = 'rgba(202,238,255,0.38)';
        c.lineWidth = 0.85;
        c.stroke();
      }

      // Grounding at the front lip.
      const foot = c.createLinearGradient(0, H - 42, 0, H);
      foot.addColorStop(0, 'rgba(1,4,12,0)');
      foot.addColorStop(0.6, 'rgba(1,4,12,0.12)');
      foot.addColorStop(1, 'rgba(1,4,12,0.4)');
      c.fillStyle = foot;
      c.fillRect(0, H - 42, W, 42);

      if (this.showLabels && g.whiteWidth >= 19) {
        c.save();
        c.font = '600 9.5px Manrope, "Segoe UI", sans-serif';
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillStyle = 'rgba(228,248,255,0.6)';
        for (const key of g.whites) {
          if (key.midi % 12 === 0) c.fillText(`C${Math.floor(key.midi / 12) - 1}`, key.center, H - 15);
        }
        c.restore();
      }

      // Glass rail: polished black slab, crisp ice edge, wine felt beneath.
      const slipBottom = top + g.slipH;
      const slipGrad = c.createLinearGradient(0, top, 0, slipBottom);
      slipGrad.addColorStop(0, '#456480');
      slipGrad.addColorStop(0.08, '#1a334c');
      slipGrad.addColorStop(0.34, '#0a1a2c');
      slipGrad.addColorStop(0.72, '#030c17');
      slipGrad.addColorStop(1, '#01050c');
      c.fillStyle = slipGrad;
      c.fillRect(0, top, W, g.slipH);

      const topLight = c.createLinearGradient(0, 0, W, 0);
      topLight.addColorStop(0, 'rgba(207,237,255,0.14)');
      topLight.addColorStop(0.2, 'rgba(222,244,255,0.4)');
      topLight.addColorStop(0.5, 'rgba(249,254,255,0.76)');
      topLight.addColorStop(0.8, 'rgba(222,244,255,0.4)');
      topLight.addColorStop(1, 'rgba(207,237,255,0.14)');
      c.fillStyle = topLight;
      c.fillRect(0, top, W, 1.2);
      c.fillStyle = 'rgba(193,231,255,0.09)';
      c.fillRect(0, top + 1.7, W, 0.8);

      const railReflect = c.createLinearGradient(0, top + 2, 0, slipBottom - 1);
      railReflect.addColorStop(0, 'rgba(173,224,255,0)');
      railReflect.addColorStop(0.42, 'rgba(173,224,255,0.07)');
      railReflect.addColorStop(0.52, 'rgba(218,244,255,0.06)');
      railReflect.addColorStop(1, 'rgba(173,224,255,0)');
      c.fillStyle = railReflect;
      c.fillRect(0, top + 2, W, Math.max(1, g.slipH - 3));
      c.fillStyle = 'rgba(0,0,0,0.4)';
      c.fillRect(0, slipBottom - 1.1, W, 1.1);

      const feltTop = slipBottom;
      const feltGrad = c.createLinearGradient(0, feltTop, 0, feltTop + g.feltH);
      feltGrad.addColorStop(0, '#4f1a2b');
      feltGrad.addColorStop(0.4, '#361120');
      feltGrad.addColorStop(1, '#190711');
      c.fillStyle = feltGrad;
      c.fillRect(0, feltTop, W, g.feltH);

      c.save();
      c.beginPath();
      c.rect(0, feltTop, W, g.feltH);
      c.clip();
      let seed = 104729;
      const rand = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
      };
      const fibres = Math.max(60, Math.round(W * 0.5));
      for (let i = 0; i < fibres; i++) {
        const fx = rand() * W;
        const fy = feltTop + rand() * g.feltH;
        const fh = Math.max(0.5, 0.5 + rand() * 1.1);
        c.fillStyle = rand() > 0.5
          ? `rgba(255,187,208,${(0.04 + rand() * 0.06).toFixed(3)})`
          : `rgba(9,0,4,${(0.1 + rand() * 0.1).toFixed(3)})`;
        c.fillRect(fx, fy, Math.max(0.5, 1 / dpr), fh);
      }
      c.restore();
      c.fillStyle = 'rgba(255,206,224,0.18)';
      c.fillRect(0, feltTop, W, 0.65);

      const feltContact = c.createLinearGradient(0, g.keyTop - 2.2, 0, g.keyTop);
      feltContact.addColorStop(0, 'rgba(0,0,0,0)');
      feltContact.addColorStop(1, 'rgba(0,0,0,0.44)');
      c.fillStyle = feltContact;
      c.fillRect(0, g.keyTop - 2.2, W, 2.2);

      c.restore();
    }

    /* --------------------------------------------------------------------
       Per-frame render
       -------------------------------------------------------------------- */
    render(time, nowMs = global.performance.now()) {
      if (!this.track || !this.geom || !this.ctx || !this.w) return;
      const startedAt = global.performance.now();
      const ctx = this.ctx;
      const W = this.w;
      const H = this.h;
      const geom = this.geom;
      const top = geom.keyboardTop;
      const t = clamp(time, 0, this.track.duration);
      const fallTime = 4.65 / clamp(this.speed, 0.6, 1.6);
      const scale = top / fallTime;
      const nowSec = this.prefersReducedMotion ? 0 : nowMs / 1000;
      this._nowSec = nowSec;

      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.imageSmoothingEnabled = true;

      const notes = this.notes;
      const startIndex = lowerBound(notes, t - this.maxDuration - 0.06);
      const horizon = t + fallTime + 0.4;
      const activeNotes = [];
      const upcoming = [];
      const hits = [];
      const activeMap = new Map();

      for (let i = startIndex; i < notes.length; i++) {
        const note = notes[i];
        if (note.start > horizon) break;
        if (note.end <= t) continue;
        const key = geom.keyMap[note.midi];
        if (!key) continue;
        if (note.start <= t) {
          activeNotes.push(note);
          const age = t - note.start;
          if (age < 1.95) hits.push(note);
          const prev = activeMap.get(note.midi);
          if (!prev) {
            activeMap.set(note.midi, { note, vel: note.velocity, color: key.color, key });
          } else {
            prev.vel = Math.max(prev.vel, note.velocity);
            if (note.start >= prev.note.start) prev.note = note;
          }
        } else if (note.start - t <= fallTime + 0.1) {
          upcoming.push(note);
        }
      }

      // ── Falling ice field, clipped at the rail ─────────────────────────
      const fieldTop = clamp(this.fieldTop || 0, 0, Math.max(0, top - 80));
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, fieldTop, W, top - fieldTop);
      ctx.clip();

      this._drawFlatBackdrop(ctx);
      this._drawFlatActive(ctx, activeMap, hits, t);

      for (const note of activeNotes) this._drawFlatNoteBar(ctx, note, t, scale);
      for (const note of upcoming) this._drawFlatNoteBar(ctx, note, t, scale);

      this._drawFlatHitEffects(ctx, hits, t);
      this._drawFlatFieldFade(ctx, fieldTop, top);

      ctx.restore();

      // ── Keybed: flat, pixel-exact base + flat pressed-key colour swaps ──
      this._drawFlatKeyboard(ctx, activeMap);

      this._trackRenderCost(global.performance.now() - startedAt);
    }

    _drawBackdrop(ctx) {
      const W = this.w;
      const top = this.geom.keyboardTop;

      // One broad, elliptical breath of cold blue light above the rail.
      const radius = Math.max(W * 0.46, top * 0.92);
      ctx.save();
      ctx.translate(W * 0.5, top);
      ctx.scale(1, 0.58);
      const halo = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
      halo.addColorStop(0, 'rgba(92,146,255,0.235)');
      halo.addColorStop(0.28, 'rgba(60,106,226,0.135)');
      halo.addColorStop(0.58, 'rgba(28,52,130,0.055)');
      halo.addColorStop(1, 'rgba(4,8,20,0)');
      ctx.fillStyle = halo;
      ctx.fillRect(-W * 1.6, -radius * 2, W * 3.2, radius * 3.2);
      ctx.restore();

      // Cold mist rising from the key slip, with no pattern or texture.
      const spillH = Math.min(180, Math.max(72, top * 0.27));
      const spill = ctx.createLinearGradient(0, top - spillH, 0, top);
      spill.addColorStop(0, 'rgba(111,168,255,0)');
      spill.addColorStop(0.55, 'rgba(104,165,255,0.034)');
      spill.addColorStop(1, 'rgba(153,206,255,0.125)');
      ctx.fillStyle = spill;
      ctx.fillRect(0, top - spillH, W, spillH);

      // Restrained halo immediately over the strike rail.
      const railH = Math.min(34, Math.max(16, top * 0.04));
      const railGlow = ctx.createLinearGradient(0, top - railH, 0, top);
      railGlow.addColorStop(0, 'rgba(164,214,255,0)');
      railGlow.addColorStop(0.62, 'rgba(164,214,255,0.07)');
      railGlow.addColorStop(1, 'rgba(221,243,255,0.25)');
      ctx.fillStyle = railGlow;
      ctx.fillRect(0, top - railH, W, railH);

      // The rail itself: one thin line, brightest at the middle.
      const lineH = Math.max(1.2, 1.5 / this.dpr);
      const line = ctx.createLinearGradient(0, 0, W, 0);
      line.addColorStop(0, 'rgba(190,228,255,0)');
      line.addColorStop(0.14, 'rgba(190,228,255,0.34)');
      line.addColorStop(0.5, 'rgba(238,250,255,0.92)');
      line.addColorStop(0.86, 'rgba(190,228,255,0.34)');
      line.addColorStop(1, 'rgba(190,228,255,0)');
      ctx.fillStyle = line;
      ctx.fillRect(0, top - lineH, W, lineH);
    }

    _drawActiveGlow(ctx, activeMap, hits, t) {
      const geom = this.geom;
      const W = this.w;
      const top = geom.keyboardTop;
      let total = 0;
      let sx = 0;
      let sr = 0;
      let sg = 0;
      let sb = 0;

      for (const entry of activeMap.values()) {
        const age = Math.max(0, t - entry.note.start);
        const pulse = 0.28 + 0.72 * Math.exp(-age / 0.9);
        const weight = entry.vel * pulse;
        sx += entry.key.center * weight;
        sr += entry.color[0] * weight;
        sg += entry.color[1] * weight;
        sb += entry.color[2] * weight;
        total += weight;
      }

      ctx.save();
      ctx.globalCompositeOperation = 'screen';

      // Soft horizontal bloom along the rail, pinned to the weighted chord.
      if (total > 0.01) {
        const cx = sx / total;
        const col = [sr / total, sg / total, sb / total];
        const energy = clamp(total * 0.62 + 0.055, 0, 1);
        const radius = Math.max(250, W * 0.25);
        ctx.save();
        ctx.translate(cx, top);
        ctx.scale(1, 0.25);
        const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
        grad.addColorStop(0, rgba(mix(col, ICE_WHITE, 0.42), 0.24 * energy));
        grad.addColorStop(0.25, rgba(col, 0.16 * energy));
        grad.addColorStop(0.56, rgba(col, 0.055 * energy));
        grad.addColorStop(1, rgba(col, 0));
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(0, 0, radius, 0, TAU);
        ctx.fill();
        ctx.restore();
      }

      // A soft ice-light shaft above every key that is being held.
      for (const entry of activeMap.values()) {
        const age = Math.max(0, t - entry.note.start);
        const pulse = Math.exp(-age / 0.46);
        const strength = entry.vel * (0.105 + 0.31 * pulse);
        const beamW = Math.max(7, entry.key.w * 0.82);
        const beamH = Math.min(top, Math.max(140, top * 0.46));
        const beam = ctx.createLinearGradient(0, top - beamH, 0, top);
        beam.addColorStop(0, rgba(entry.color, 0));
        beam.addColorStop(0.46, rgba(entry.color, strength * 0.24));
        beam.addColorStop(0.78, rgba(entry.color, strength * 0.66));
        beam.addColorStop(1, rgba(mix(entry.color, ICE_WHITE, 0.55), strength));
        ctx.fillStyle = beam;
        ctx.fillRect(entry.key.center - beamW / 2, top - beamH, beamW, beamH);

        // A narrower filament gives the shaft a frosted-glass core.
        const coreW = Math.max(1.8, beamW * 0.24);
        const core = ctx.createLinearGradient(0, top - beamH * 0.7, 0, top);
        core.addColorStop(0, 'rgba(218,242,255,0)');
        core.addColorStop(0.62, 'rgba(218,242,255,0.035)');
        core.addColorStop(1, rgba(mix(entry.color, ICE_WHITE, 0.72), strength * 0.52));
        ctx.fillStyle = core;
        ctx.fillRect(entry.key.center - coreW / 2, top - beamH * 0.7, coreW, beamH * 0.7);
      }

      // Per-hit elliptical halo, ice-white in the centre.
      for (const note of hits) {
        const age = t - note.start;
        if (age < 0 || age > 1.2) continue;
        const key = geom.keyMap[note.midi];
        if (!key) continue;
        const life = age / 1.2;
        const radius = key.w * (1.3 + age * 1.9);
        const alpha = Math.pow(1 - life, 2) * 0.34 * note.velocity;
        const color = mix(key.color, ICE_WHITE, 0.46);
        ctx.save();
        ctx.translate(key.center, top);
        ctx.scale(1, 0.44);
        const g = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
        g.addColorStop(0, rgba(color, alpha));
        g.addColorStop(0.4, rgba(color, alpha * 0.55));
        g.addColorStop(1, rgba(key.color, 0));
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(0, 0, radius, 0, TAU);
        ctx.fill();
        ctx.restore();
      }
      ctx.restore();
    }

    _drawNoteBar(ctx, note, t, scale, nowSec = 0) {
      const geom = this.geom;
      const key = geom.keyMap[note.midi];
      if (!key) return;
      const top = geom.keyboardTop;
      const dpr = this.dpr;

      // Leading edge = note.start; back = note.end. Active notes extend below
      // the field clip and are eaten from the front, never alpha-faded.
      const yEnd = top - (note.start - t) * scale;
      const yStart = top - (note.end - t) * scale;
      if (yEnd <= 0 || yStart >= top) return;
      const h = yEnd - yStart;
      if (h < 0.25) return;

      const col = key.color;
      const isBlack = key.isBlack;
      const rawW = key.w * (isBlack ? 0.97 : 0.84);
      const x0 = Math.round((key.center - rawW / 2) * dpr) / dpr;
      const x1 = Math.round((key.center + rawW / 2) * dpr) / dpr;
      const w = x1 - x0;
      if (w <= 1) return;

      const alpha = clamp(0.925 + note.velocity * 0.065, 0.94, 0.99);
      const topCut = Math.min(7.5, w * 0.28);
      const bottomCut = Math.min(6, w * 0.22);
      const bright = mix(col, ICE_WHITE, 0.48);

      // 1 · Soft bloom plate behind the crystal.
      const sprite = this._glowSprites[note._colorIndex] || this._glowSprites[0];
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = clamp(0.22 + note.velocity * 0.16, 0, 0.5);
      const padX = w * 0.55;
      const padY = Math.min(14, Math.max(5, h * 0.06));
      ctx.drawImage(sprite, x0 - padX, yStart - padY, w + padX * 2, h + padY * 2);
      ctx.restore();

      // 2 · The crystal body. Everything here is clipped by its silhouette.
      ctx.save();
      crystalPath(ctx, x0, yStart, w, h, topCut, bottomCut);
      ctx.clip();

      const grad = ctx.createLinearGradient(0, yStart, 0, yEnd);
      grad.addColorStop(0, rgba(mix(col, [20, 35, 100], 0.36), alpha * 0.9));
      grad.addColorStop(0.16, rgba(mix(col, [50, 95, 195], 0.2), alpha * 0.93));
      grad.addColorStop(0.5, rgba(mix(col, [150, 210, 255], 0.16), alpha * 0.94));
      grad.addColorStop(0.8, rgba(mix(col, [195, 238, 255], 0.5), alpha * 0.97));
      grad.addColorStop(0.94, rgba(bright, alpha * 0.98));
      grad.addColorStop(1, rgba([255, 255, 255], 1));
      ctx.fillStyle = grad;
      ctx.fillRect(x0, yStart, w, h);

      // Left bright facet, right dark facet: the prism reads in 2D.
      const leftFacet = ctx.createLinearGradient(x0, 0, x0 + w * 0.56, 0);
      leftFacet.addColorStop(0, 'rgba(236,252,255,0.58)');
      leftFacet.addColorStop(0.5, 'rgba(195,235,255,0.22)');
      leftFacet.addColorStop(1, 'rgba(155,210,255,0)');
      ctx.fillStyle = leftFacet;
      ctx.beginPath();
      ctx.moveTo(x0, yStart);
      ctx.lineTo(x0 + w * 0.3, yStart);
      ctx.lineTo(x0 + w * 0.56, yEnd);
      ctx.lineTo(x0, yEnd);
      ctx.closePath();
      ctx.fill();

      const rightFacet = ctx.createLinearGradient(x0 + w * 0.55, 0, x1, 0);
      rightFacet.addColorStop(0, 'rgba(7,13,46,0)');
      rightFacet.addColorStop(0.5, 'rgba(7,13,46,0.3)');
      rightFacet.addColorStop(1, 'rgba(2,5,20,0.62)');
      ctx.fillStyle = rightFacet;
      ctx.beginPath();
      ctx.moveTo(x0 + w * 0.66, yStart);
      ctx.lineTo(x1, yStart);
      ctx.lineTo(x1, yEnd);
      ctx.lineTo(x0 + w * 0.5, yEnd);
      ctx.closePath();
      ctx.fill();

      // Fine cut-lines and triangular fracture glints for the ice character.
      if (h > 42) {
        const cutCount = h > 140 ? 3 : h > 80 ? 2 : 1;
        const lineW = Math.max(0.55, 0.8 / dpr);
        for (let j = 0; j < cutCount; j++) {
          const f = 0.12 + (j + 0.4) * 0.25 + hash(note.id * 3.71 + j * 9.2) * 0.055;
          const fy = yStart + h * f;
          if (fy < yStart + 12 || fy > yEnd - 24) continue;
          const lean = (hash(note.id * 2.1 + j) - 0.5) * 0.16;
          ctx.strokeStyle = 'rgba(230,249,255,0.27)';
          ctx.lineWidth = lineW;
          ctx.beginPath();
          ctx.moveTo(x0 + w * (0.05 + lean), fy);
          ctx.lineTo(x0 + w * 0.48, fy + Math.min(16, h * 0.024));
          ctx.stroke();

          ctx.fillStyle = 'rgba(211,242,255,0.07)';
          ctx.beginPath();
          ctx.moveTo(x0 + w * 0.18, fy + 7);
          ctx.lineTo(x0 + w * 0.42, fy + 2);
          ctx.lineTo(x0 + w * 0.3, fy + 20);
          ctx.closePath();
          ctx.fill();
        }
      }

      // Hot central ridge — the beam inside the ice.
      const ridgeW = Math.max(1.15, w * 0.17);
      const ridgeX = x0 + w * 0.5 - ridgeW / 2;
      const ridge = ctx.createLinearGradient(ridgeX, 0, ridgeX + ridgeW, 0);
      ridge.addColorStop(0, 'rgba(255,255,255,0)');
      ridge.addColorStop(0.38, 'rgba(224,246,255,0.25)');
      ridge.addColorStop(0.55, 'rgba(255,255,255,0.68)');
      ridge.addColorStop(0.7, 'rgba(210,240,255,0.2)');
      ridge.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = ridge;
      ctx.fillRect(ridgeX, yStart + 2, ridgeW, Math.max(0, h - 4));

      // Cool glass streak near the left third.
      const sx = x0 + w * 0.2;
      const sw = Math.max(0.9, w * 0.062);
      const sheen = ctx.createLinearGradient(sx - sw * 0.5, 0, sx + sw * 1.8, 0);
      sheen.addColorStop(0, 'rgba(244,252,255,0)');
      sheen.addColorStop(0.48, 'rgba(248,254,255,0.52)');
      sheen.addColorStop(1, 'rgba(244,252,255,0)');
      ctx.fillStyle = sheen;
      ctx.fillRect(sx - sw, yStart + 2, sw * 2.8, Math.max(0, h - 4));

      // Razor edges: white-hot left bevel, ink-dark right bevel.
      ctx.fillStyle = 'rgba(238,252,255,0.66)';
      ctx.fillRect(x0 + 0.7, yStart + topCut * 0.6, 1.15, Math.max(0, h - topCut * 0.6 - bottomCut * 0.8));
      ctx.fillStyle = 'rgba(4,9,35,0.5)';
      ctx.fillRect(x1 - 1.8, yStart + topCut * 0.6, 1.1, Math.max(0, h - topCut * 0.6 - bottomCut * 0.8));

      // Top glass cap (the quiet back end of the bar).
      const capH = Math.min(22, Math.max(5, h * 0.11));
      const cap = ctx.createLinearGradient(0, yStart, 0, yStart + capH);
      cap.addColorStop(0, 'rgba(228,247,255,0.22)');
      cap.addColorStop(0.3, 'rgba(228,247,255,0.07)');
      cap.addColorStop(1, 'rgba(228,247,255,0)');
      ctx.fillStyle = cap;
      ctx.fillRect(x0, yStart, w, capH);
      ctx.fillStyle = 'rgba(224,245,255,0.45)';
      ctx.fillRect(x0 + w * 0.2, yStart + 0.6, w * 0.6, Math.max(0.7, 0.9 / dpr));

      // Gem-cut chevron at the far end — one deliberate crystal facet.
      if (h > 34) {
        const cutH = Math.min(30, h * 0.18);
        ctx.fillStyle = 'rgba(7,14,48,0.28)';
        ctx.beginPath();
        ctx.moveTo(x0 + w * 0.3, yStart);
        ctx.lineTo(x1 - w * 0.3, yStart);
        ctx.lineTo(x0 + w * 0.5, yStart + cutH);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = 'rgba(238,251,255,0.64)';
        ctx.lineWidth = Math.max(0.65, 0.9 / dpr);
        ctx.beginPath();
        ctx.moveTo(x0 + w * 0.3, yStart + 1);
        ctx.lineTo(x0 + w * 0.5, yStart + cutH);
        ctx.lineTo(x1 - w * 0.3, yStart + 1);
        ctx.stroke();
      }

      // Warm‑white leading edge (never an alpha fade).
      const leadH = Math.min(30, Math.max(5, h * 0.2));
      const lead = ctx.createLinearGradient(0, yEnd - leadH, 0, yEnd);
      lead.addColorStop(0, 'rgba(240,252,255,0)');
      lead.addColorStop(0.58, 'rgba(235,249,255,0.28)');
      lead.addColorStop(0.88, 'rgba(250,254,255,0.84)');
      lead.addColorStop(1, 'rgba(255,255,255,1)');
      ctx.fillStyle = lead;
      ctx.fillRect(x0, yEnd - leadH, w, leadH);
      ctx.fillStyle = 'rgba(255,255,255,0.97)';
      ctx.fillRect(x0, yEnd - 1.6, w, 1.6);

      // A travelling glint on longer crystals, deterministic and very quiet.
      if (h > 46 && !this.prefersReducedMotion) {
        const cycle = (nowSec * 0.16 + hash(note.id * 2.73) * 0.9) % 1;
        const gy = yStart + h * (0.12 + cycle * 0.68);
        const gx = x0 + w * 0.61;
        const gs = Math.max(2.1, w * 0.22);
        ctx.fillStyle = 'rgba(245,253,255,0.3)';
        diamondPath(ctx, gx, gy, gs * 0.38, gs * 1.8);
        ctx.fill();
        diamondPath(ctx, gx, gy, gs * 1.15, gs * 0.3);
        ctx.fill();
      }

      ctx.restore();

      // 3 · Glass outline: cool at the back, almost white at the leading edge.
      crystalPath(ctx, x0 + 0.38, yStart + 0.38, w - 0.76, h - 0.76, Math.max(0, topCut - 0.32), Math.max(0, bottomCut - 0.3));
      const outline = ctx.createLinearGradient(0, yStart, 0, yEnd);
      outline.addColorStop(0, 'rgba(165,216,255,0.48)');
      outline.addColorStop(0.55, 'rgba(199,235,255,0.62)');
      outline.addColorStop(1, 'rgba(252,255,255,0.98)');
      ctx.strokeStyle = outline;
      ctx.lineWidth = Math.max(0.84, 1.05 / dpr + 0.34);
      ctx.stroke();
    }

    _drawHitEffects(ctx, hits, t) {
      const geom = this.geom;
      const top = geom.keyboardTop;
      const dpr = this.dpr;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';

      for (const note of hits) {
        const age = t - note.start;
        if (age < 0) continue;
        const key = geom.keyMap[note.midi];
        if (!key) continue;
        const cx = key.center;
        const col = key.color;

        // 1 · A crisp pulse running outward along the ice rail.
        if (age < 1.05) {
          const life = age / 1.05;
          const half = key.w * (0.56 + age * 2.15);
          const alpha = Math.pow(1 - life, 2) * (0.28 + note.velocity * 0.52);
          const g = ctx.createLinearGradient(cx - half, 0, cx + half, 0);
          g.addColorStop(0, rgba(col, 0));
          g.addColorStop(0.34, rgba(mix(col, ICE_WHITE, 0.38), alpha * 0.55));
          g.addColorStop(0.5, rgba(ICE_WHITE, alpha));
          g.addColorStop(0.66, rgba(mix(col, ICE_WHITE, 0.38), alpha * 0.55));
          g.addColorStop(1, rgba(col, 0));
          ctx.strokeStyle = g;
          ctx.lineWidth = Math.max(1, 1.7 / dpr);
          ctx.beginPath();
          ctx.moveTo(cx - half, top - 1.6);
          ctx.lineTo(cx + half, top - 1.6);
          ctx.stroke();
        }

        // 2 · A four-point star glint for the first half second.
        if (age < 0.56) {
          const q = age / 0.56;
          const fade = Math.pow(1 - q, 2.2) * (0.4 + note.velocity * 0.45);
          const s = key.w * (0.9 + q * 0.7);
          ctx.save();
          ctx.translate(cx, top - 1.6);
          ctx.fillStyle = rgba(mix(col, ICE_WHITE, 0.72), fade);
          diamondPath(ctx, 0, 0, s * 1.7, Math.max(0.85, s * 0.075));
          ctx.fill();
          diamondPath(ctx, 0, -s * 0.43, Math.max(0.85, s * 0.08), s * 1.35);
          ctx.fill();
          ctx.restore();
        }

        if (!this.showParticles) continue;

        // 3 · Deterministic ice dust and tiny shards rising from the hit.
        for (let i = 0; i < 6; i++) {
          const seed = (note.id + 1) * 7.13 + i * 31.71;
          const r1 = hash(seed + 0.7);
          const r2 = hash(seed + 4.4);
          const r3 = hash(seed + 9.8);
          const r4 = hash(seed + 2.3);
          const kind = i % 3;
          const life = (kind === 2 ? 1.15 : 0.86) + r1 * (kind === 2 ? 0.62 : 0.68);
          const p = age / life;
          if (p <= 0 || p >= 1) continue;
          const ease = 1 - Math.pow(1 - p, 2.3);
          const drift = (r2 - 0.5) * key.w * (2.5 + p * 3.6);
          const x = cx + drift + Math.sin(p * 5.4 + r3 * 10) * key.w * 0.18;
          const y = top - 4 - (24 + r3 * 102) * ease;
          const fade = Math.pow(1 - p, 1.5) * (0.4 + note.velocity * 0.42);
          const size = (0.65 + r1 * 1.6) * (1 - p * 0.24);

          if (kind === 0) {
            // Soft ice mote.
            ctx.fillStyle = rgba(mix(col, ICE_WHITE, 0.58), fade * 0.85);
            ctx.beginPath();
            ctx.arc(x, y, size, 0, TAU);
            ctx.fill();
          } else if (kind === 1) {
            // Short sparkling shard with a fading tail.
            ctx.strokeStyle = rgba(mix(col, ICE_WHITE, 0.52), fade * 0.72);
            ctx.lineWidth = Math.max(0.65, 1.05 / dpr);
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.lineTo(x - drift * 0.075, y + size * 4.4 + p * 6);
            ctx.stroke();
            ctx.fillStyle = rgba(ICE_WHITE, fade);
            ctx.beginPath();
            ctx.arc(x, y, Math.max(0.65, size * 0.68), 0, TAU);
            ctx.fill();
          } else {
            // Four-point glint.
            ctx.fillStyle = rgba(mix(col, ICE_WHITE, 0.68), fade);
            diamondPath(ctx, x, y, size * 0.36, size * 1.85);
            ctx.fill();
            diamondPath(ctx, x, y, size * 1.15, size * 0.32);
            ctx.fill();
          }
        }
      }
      ctx.restore();
    }

    _drawEdgeFade(ctx, top) {
      const W = this.w;
      const fadeH = Math.min(148, Math.max(66, top * 0.2));
      ctx.save();
      ctx.globalCompositeOperation = 'destination-out';
      const topFade = ctx.createLinearGradient(0, 0, 0, fadeH);
      topFade.addColorStop(0, 'rgba(0,0,0,1)');
      topFade.addColorStop(0.34, 'rgba(0,0,0,0.74)');
      topFade.addColorStop(0.73, 'rgba(0,0,0,0.18)');
      topFade.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = topFade;
      ctx.fillRect(0, 0, W, fadeH);

      const sideW = Math.min(40, W * 0.05);
      const left = ctx.createLinearGradient(0, 0, sideW, 0);
      left.addColorStop(0, 'rgba(0,0,0,0.72)');
      left.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = left;
      ctx.fillRect(0, 0, sideW, top);
      const right = ctx.createLinearGradient(W, 0, W - sideW, 0);
      right.addColorStop(0, 'rgba(0,0,0,0.72)');
      right.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = right;
      ctx.fillRect(W - sideW, 0, sideW, top);
      ctx.restore();
    }

    _drawKeyboard(ctx, activeMap) {
      const g = this.geom;
      const H = this.h;
      const dpr = this.dpr;
      const cache = this._ensureKeyboardCache();

      // Pixel-for-pixel blit of the high-resolution keybed cache.
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(cache, 0, Math.round(g.keyboardTop * dpr));
      ctx.restore();

      if (!activeMap.size) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const entries = Array.from(activeMap.values()).sort((a, b) => Number(a.key.isBlack) - Number(b.key.isBlack));

      for (const entry of entries) {
        const key = entry.key;
        const c = entry.color;

        if (!key.isBlack) {
          const kx = key.x + g.seam / 2;
          const kw = key.w - g.seam;
          const ky = g.whiteTop;
          const h = g.whiteBottom - ky;
          const r = Math.min(4.5, kw * 0.18);

          ctx.save();
          roundedRect(ctx, kx + 0.2, ky + 0.2, kw - 0.4, h - 0.4, [0, 0, r, r]);
          ctx.clip();
          const bloomH = Math.min(h * 0.92, 184);
          const grad = ctx.createLinearGradient(0, ky, 0, ky + bloomH);
          grad.addColorStop(0, rgba(mix([247,252,255], c, 0.78), 0.98));
          grad.addColorStop(0.11, rgba(mix([222,243,255], c, 0.55), 0.9));
          grad.addColorStop(0.25, rgba(mix(c, [178,220,255], 0.3), 0.43));
          grad.addColorStop(0.48, rgba(c, 0.17));
          grad.addColorStop(0.71, rgba(c, 0.04));
          grad.addColorStop(1, rgba(c, 0));
          ctx.fillStyle = grad;
          ctx.fillRect(kx, ky, kw, h);

          const hot = ctx.createLinearGradient(0, ky, 0, ky + 14);
          hot.addColorStop(0, 'rgba(255,254,251,0.64)');
          hot.addColorStop(1, 'rgba(255,254,251,0)');
          ctx.fillStyle = hot;
          ctx.fillRect(kx, ky, kw, 14);

          const side = ctx.createLinearGradient(kx, 0, kx + Math.min(6, kw * 0.2), 0);
          side.addColorStop(0, 'rgba(247,252,255,0.3)');
          side.addColorStop(1, 'rgba(247,252,255,0)');
          ctx.fillStyle = side;
          ctx.fillRect(kx, ky + 14, Math.min(6, kw * 0.2), h - 14);
          ctx.restore();

          roundedRect(ctx, kx + 0.5, ky + 0.5, kw - 1, h - 1, [0, 0, r, r]);
          ctx.strokeStyle = rgba(mix(c, [232,246,255], 0.58), 0.94);
          ctx.lineWidth = 1.05;
          ctx.stroke();
        } else {
          const kx = key.x;
          const kw = key.w;
          const ky = g.blackTop;
          const kh = g.blackH;
          const r = Math.min(2.4, kw * 0.15);

          ctx.save();
          roundedRect(ctx, kx, ky, kw, kh, [0, 0, r, r]);
          ctx.clip();
          const grad = ctx.createLinearGradient(0, ky, 0, ky + kh * 0.78);
          grad.addColorStop(0, rgba(mix([219,241,255], c, 0.68), 0.96));
          grad.addColorStop(0.14, rgba(mix(c, [34, 58, 120], 0.38), 0.92));
          grad.addColorStop(0.42, rgba(c, 0.44));
          grad.addColorStop(0.78, rgba(c, 0.14));
          grad.addColorStop(1, rgba(c, 0));
          ctx.fillStyle = grad;
          ctx.fillRect(kx, ky, kw, kh);

          const hot = ctx.createLinearGradient(0, ky, 0, ky + 10);
          hot.addColorStop(0, 'rgba(240,251,255,0.52)');
          hot.addColorStop(1, 'rgba(240,251,255,0)');
          ctx.fillStyle = hot;
          ctx.fillRect(kx, ky, kw, 10);
          ctx.restore();

          roundedRect(ctx, kx + 0.5, ky + 0.4, kw - 1, kh - 0.8, [0, 0, r, r]);
          ctx.strokeStyle = rgba(mix(c, [236,248,255], 0.54), 0.9);
          ctx.lineWidth = 1;
          ctx.stroke();

          ctx.fillStyle = 'rgba(236,249,255,0.7)';
          ctx.fillRect(kx + Math.min(4, kw * 0.22), ky + 2.3, Math.max(0, kw - Math.min(8, kw * 0.44)), 0.9);
        }

        // A pressed, lit notch in the felt strip at this key's centre.
        const markW = key.isBlack ? Math.max(2.2, key.w * 0.2) : Math.max(2.8, key.w * 0.14);
        const markH = Math.max(1.5, g.feltH * 0.58);
        const markX = Math.round(key.center * dpr) / dpr - markW / 2;
        const markY = g.keyboardTop + g.slipH + (g.feltH - markH) / 2;
        const markGrad = ctx.createLinearGradient(0, markY, 0, markY + markH);
        markGrad.addColorStop(0, 'rgba(255,254,252,0.94)');
        markGrad.addColorStop(1, rgba(mix(c, [239,250,255], 0.5), 0.86));
        ctx.fillStyle = markGrad;
        ctx.fillRect(markX, markY, markW, markH);
      }
    }

    /* ═══════════════════════════════════════════════════════════════════
       Pure 2D, flat graphic painting
       No simulated volume, no blur, no bloom, no soft shadows.
       Hard colour blocks, one-pixel rules and crisp geometric cuts only.
       ═══════════════════════════════════════════════════════════════════ */
    _paintFlatKeyboardBase(c, topDev) {
      const g = this.geom;
      const W = this.w;
      const H = this.h;
      const top = g.keyboardTop;
      const dpr = this.dpr;
      const snap = (v) => Math.round(v * dpr) / dpr;

      c.save();
      c.setTransform(dpr, 0, 0, dpr, 0, -topDev);
      c.beginPath();
      c.rect(0, top, W, H - top);
      c.clip();

      c.fillStyle = '#02050c';
      c.fillRect(0, top, W, H - top);

      const gap = Math.max(1.0, Math.min(1.35, g.whiteWidth * 0.042));

      // ── White glass, drawn as flat colour planes ─────────────────────────
      for (const key of g.whites) {
        const kx = snap(key.x + gap / 2);
        const kx2 = snap(key.x + key.w - gap / 2);
        const kw = kx2 - kx;
        if (kw <= 1) continue;
        const ky = g.whiteTop;
        const h = g.whiteBottom - ky;
        const r = Math.min(3.4, kw * 0.13);
        const capH = 4;
        const footH = 6;

        c.save();
        roundedRect(c, kx, ky, kw, h, [0, 0, r, r]);
        c.clip();
        c.fillStyle = '#e6eff9';
        c.fillRect(kx, ky, kw, h);

        // Two hairline-thin flat light rules (top cap and front foot).
        c.fillStyle = '#f4faff';
        c.fillRect(kx, ky, kw, capH);
        c.fillStyle = '#a9c8e5';
        c.fillRect(kx, ky + capH, kw, 1);
        c.fillStyle = '#c8d9eb';
        c.fillRect(kx, ky + h - footH, kw, footH);
        c.fillStyle = '#eef8ff';
        c.fillRect(kx, ky + h - footH, kw, 0.9);
        c.fillStyle = '#ffffff';
        c.fillRect(kx, ky + h - 1.2, kw, 1.2);

        // Two hairline highlights, kept razor straight.
        const sx = kx + Math.max(1.6, kw * 0.1);
        c.fillStyle = 'rgba(255,255,255,0.72)';
        c.fillRect(sx, ky + capH + 6, Math.max(kw * 0.04, 1.1), Math.max(0, h - capH - footH - 12));
        c.fillStyle = 'rgba(255,255,255,0.25)';
        c.fillRect(sx + Math.max(kw * 0.17, 4), ky + capH + 10, Math.max(kw * 0.022, 0.8), Math.max(0, h * 0.22));

        // A single thin shade rule on the right edge.
        c.fillStyle = 'rgba(11,32,58,0.14)';
        c.fillRect(kx + kw - Math.max(1.2, kw * 0.045), ky + capH + 1, Math.max(1.2, kw * 0.045), h - capH - 1);
        c.restore();

        c.strokeStyle = 'rgba(4,15,29,0.72)';
        c.lineWidth = 0.8;
        roundedRect(c, kx + 0.25, ky + 0.25, kw - 0.5, h - 0.5, [0, 0, r, r]);
        c.stroke();
      }

      // ── Ink-blue glass accidentals, flat cut with a hard drop shadow ─────
      for (const key of g.blacks) {
        const kx = snap(key.x);
        const kx2 = snap(key.x + key.w);
        const kw = kx2 - kx;
        if (kw <= 1) continue;
        const ky = g.blackTop;
        const kh = g.blackH;
        const r = Math.min(2.2, kw * 0.14);

        // Crisp, unblurred offset silhouette (classic two-colour print shadow).
        c.fillStyle = 'rgba(1,4,11,0.58)';
        roundedRect(c, kx + 1.5, ky + 3, kw, kh, [0, 0, r, r]);
        c.fill();

        c.save();
        roundedRect(c, kx, ky, kw, kh, [0, 0, r, r]);
        c.clip();
        c.fillStyle = '#0a1a2e';
        c.fillRect(kx, ky, kw, kh);

        const capH = 4;
        const footH = 5;
        c.fillStyle = '#153757';
        c.fillRect(kx, ky, kw, capH);
        c.fillStyle = '#061223';
        c.fillRect(kx, ky + kh - footH, kw, footH);
        c.fillStyle = '#7ac2f1';
        c.fillRect(kx, ky + kh - 1.2, kw, 1);

        c.fillStyle = '#82cdff';
        c.fillRect(kx, ky + 1, Math.max(1, kw * 0.055), kh - 2);
        c.fillStyle = 'rgba(0,2,7,0.82)';
        c.fillRect(kx + kw - Math.max(1.2, kw * 0.065), ky + 1, Math.max(1.2, kw * 0.065), kh - 2);
        c.fillStyle = '#d9f4ff';
        c.fillRect(kx + kw * 0.22, ky + 1.3, kw * 0.56, 1.4);
        c.fillStyle = 'rgba(157,220,255,0.16)';
        c.fillRect(kx + kw * 0.3, ky + capH + 6, Math.max(1.0, kw * 0.045), Math.max(0, kh * 0.25));
        c.restore();

        c.strokeStyle = 'rgba(110,190,241,0.46)';
        c.lineWidth = 0.85;
        roundedRect(c, kx + 0.35, ky + 0.35, kw - 0.7, kh - 0.7, [0, 0, r, r]);
        c.stroke();
      }

      if (this.showLabels && g.whiteWidth >= 19) {
        c.font = '600 9.5px Manrope, "Segoe UI", sans-serif';
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillStyle = 'rgba(5,24,44,0.62)';
        for (const key of g.whites) {
          if (key.midi % 12 === 0) c.fillText(`C${Math.floor(key.midi / 12) - 1}`, key.center, H - 15);
        }
      }

      // Cerulean rail, ink-blue slip, flat wine felt: three clean bands.
      const slipBottom = top + g.slipH;
      c.fillStyle = '#07172b';
      c.fillRect(0, top, W, g.slipH);
      c.fillStyle = '#e6f7ff';
      c.fillRect(0, top, W, 1.8);
      c.fillStyle = '#6ba8d7';
      c.fillRect(0, top + 1.8, W, 1.0);
      c.fillStyle = '#030811';
      c.fillRect(0, slipBottom - 1.4, W, 1.4);

      c.fillStyle = '#43182b';
      c.fillRect(0, slipBottom, W, g.feltH);
      c.fillStyle = '#a0556b';
      c.fillRect(0, slipBottom, W, 0.8);
      c.fillStyle = '#1d0a13';
      c.fillRect(0, slipBottom + g.feltH - 1, W, 1);

      c.fillStyle = 'rgba(0,3,10,0.42)';
      c.fillRect(0, g.keyTop, W, 2);
      c.restore();
    }

    _drawFlatBackdrop() {
      // Deliberately empty. The backdrop is the CSS night colour; no vignettes,
      // soft beams, radial haze or texture are painted into the note field.
    }

    _drawFlatFieldFade(ctx, fieldTop, top) {
      // The masthead owns the band above the field. Notes fade under that
      // hairline instead of being cut into loose white shards at the clip.
      const h = Math.min(76, Math.max(36, (top - fieldTop) * 0.19));
      ctx.save();
      ctx.globalCompositeOperation = 'destination-out';
      const g = ctx.createLinearGradient(0, fieldTop, 0, fieldTop + h);
      g.addColorStop(0, 'rgba(0,0,0,1)');
      g.addColorStop(0.34, 'rgba(0,0,0,0.76)');
      g.addColorStop(0.72, 'rgba(0,0,0,0.2)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, fieldTop, this.w, h);
      ctx.restore();
    }

    _drawFlatActive(ctx, activeMap, hits, t) {
      const top = this.geom.keyboardTop;
      ctx.save();
      // Flat vertical ticks: a crisp meter above each held key, no blur.
      for (const entry of activeMap.values()) {
        const age = Math.max(0, t - entry.note.start);
        const pulse = Math.exp(-age / 0.45);
        const barW = Math.max(2, entry.key.w * 0.12);
        const room = Math.max(12, top - (this.fieldTop || 0) - 8);
        const h = Math.min(34 + entry.vel * (30 + 90 * pulse), room);
        ctx.fillStyle = rgba(mix(entry.color, ICE_WHITE, 0.35), 0.22 + 0.28 * pulse);
        ctx.fillRect(Math.round((entry.key.center - barW / 2) * this.dpr) / this.dpr, top - h, barW, h);
        ctx.fillStyle = 'rgba(240,252,255,0.8)';
        ctx.fillRect(Math.round((entry.key.center - barW / 2) * this.dpr) / this.dpr, top - h, barW, 1.5);
      }
      ctx.restore();
    }

    _drawFlatNoteBar(ctx, note, t, scale) {
      const geom = this.geom;
      const key = geom.keyMap[note.midi];
      if (!key) return;
      const top = geom.keyboardTop;
      const dpr = this.dpr;

      const yEnd = top - (note.start - t) * scale;
      const yStart = top - (note.end - t) * scale;
      if (yEnd <= 0 || yStart >= top) return;
      const h = yEnd - yStart;
      if (h < 0.25) return;

      const col = key.color;
      const isBlack = key.isBlack;
      // Every falling bar has the same width, whatever colour the key is.
      // Lanes stay centred on their key, but no note is allowed to look
      // "bigger" or "smaller" because it belongs to a white or black key.
      const rawW = geom.whiteWidth * 0.8;
      const x0 = Math.round((key.center - rawW / 2) * dpr) / dpr;
      const x1 = Math.round((key.center + rawW / 2) * dpr) / dpr;
      const w = x1 - x0;
      if (w <= 1) return;
      const topCut = Math.min(8, w * 0.3);
      const bottomCut = Math.min(5, w * 0.2);
      const white = [244, 253, 255];

      ctx.save();
      crystalPath(ctx, x0, yStart, w, h, topCut, bottomCut);
      ctx.clip();

      // Flat two-stop colour body: linear light in the plane, no volume shading.
      const grad = ctx.createLinearGradient(0, yStart, 0, yEnd);
      grad.addColorStop(0, rgba(mix(col, [32, 52, 152], 0.56), 1));
      grad.addColorStop(0.48, rgba(col, 1));
      grad.addColorStop(0.86, rgba(mix(col, [200, 236, 255], 0.62), 1));
      grad.addColorStop(1, rgba(white, 1));
      ctx.fillStyle = grad;
      ctx.fillRect(x0, yStart, w, h);

      // Two hard complementary facets, flat fills and flat boundaries.
      ctx.fillStyle = 'rgba(237,251,255,0.28)';
      ctx.beginPath();
      ctx.moveTo(x0, yStart);
      ctx.lineTo(x0 + w * 0.34, yStart);
      ctx.lineTo(x0 + w * 0.53, yEnd);
      ctx.lineTo(x0, yEnd);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = 'rgba(7,12,50,0.38)';
      ctx.beginPath();
      ctx.moveTo(x0 + w * 0.64, yStart);
      ctx.lineTo(x1, yStart);
      ctx.lineTo(x1, yEnd);
      ctx.lineTo(x0 + w * 0.47, yEnd);
      ctx.closePath();
      ctx.fill();

      // One-pixel-cut facet seam.
      ctx.strokeStyle = 'rgba(236,252,255,0.3)';
      ctx.lineWidth = Math.max(0.6, 0.8 / dpr);
      ctx.beginPath();
      ctx.moveTo(x0 + w * 0.34, yStart);
      ctx.lineTo(x0 + w * 0.53, yEnd);
      ctx.stroke();

      // Flat specular bar and bright center ridge (solid blocks, no blur).
      ctx.fillStyle = 'rgba(255,255,255,0.78)';
      ctx.fillRect(x0 + w * 0.09, yStart + Math.min(topCut, h * 0.2) + 4, Math.max(1.1, w * 0.055), Math.max(0, h - 16));
      const ridgeW = Math.max(1.25, w * 0.075);
      ctx.fillStyle = 'rgba(247,254,255,0.62)';
      ctx.fillRect(x0 + w * 0.5 - ridgeW / 2, yStart + 2, ridgeW, Math.max(0, h - 4));

      // Flat fracture slashes, deterministic.
      if (h > 42) {
        const count = h > 120 ? 2 : 1;
        ctx.lineWidth = Math.max(0.65, 0.95 / dpr);
        for (let j = 0; j < count; j++) {
          const f = 0.2 + j * 0.27 + hash(note.id * 3.71 + j * 9.2) * 0.08;
          const fy = yStart + h * f;
          if (fy < yStart + 16 || fy > yEnd - 22) continue;
          const lean = (hash(note.id * 2.1 + j) - 0.5) * 0.14;
          ctx.strokeStyle = 'rgba(240,253,255,0.3)';
          ctx.beginPath();
          ctx.moveTo(x0 + w * (0.1 + lean), fy);
          ctx.lineTo(x0 + w * 0.58, fy + Math.min(13, h * 0.024));
          ctx.stroke();
        }
      }

      // Flat gem-cut chevron near the far end.
      if (h > 28) {
        const cutH = Math.min(22, Math.max(8, w * 0.62), h * 0.28);
        ctx.fillStyle = 'rgba(9,19,68,0.34)';
        ctx.beginPath();
        ctx.moveTo(x0 + w * 0.29, yStart);
        ctx.lineTo(x1 - w * 0.29, yStart);
        ctx.lineTo(x0 + w * 0.5, yStart + cutH);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = 'rgba(245,254,255,0.82)';
        ctx.lineWidth = Math.max(0.8, 1.05 / dpr);
        ctx.beginPath();
        ctx.moveTo(x0 + w * 0.29, yStart + 1);
        ctx.lineTo(x0 + w * 0.5, yStart + cutH);
        ctx.lineTo(x1 - w * 0.29, yStart + 1);
        ctx.stroke();
      }

      // Razor top edge, solid leading cap, solid white front rule.
      ctx.fillStyle = 'rgba(248,254,255,0.9)';
      ctx.fillRect(x0, yStart, w, Math.max(1.3, 1.6));
      const leadH = Math.min(10, Math.max(4, h * 0.2));
      ctx.fillStyle = 'rgba(235,250,255,0.96)';
      ctx.fillRect(x0, yEnd - leadH, w, leadH);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(x0, yEnd - 2, w, 2);
      ctx.restore();

      // Crisp silhouette: two-colour stroke, no glow.
      crystalPath(ctx, x0 + 0.7, yStart + 0.7, w - 1.4, h - 1.4, Math.max(1, topCut - 0.4), Math.max(1, bottomCut - 0.4));
      ctx.strokeStyle = 'rgba(233,250,255,0.96)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      crystalPath(ctx, x0 + 2.0, yStart + 2.0, w - 4, h - 4, Math.max(0.8, topCut - 1.2), Math.max(0.8, bottomCut - 1.2));
      ctx.strokeStyle = 'rgba(7,20,62,0.36)';
      ctx.lineWidth = 0.75;
      ctx.stroke();
    }

    _drawFlatHitEffects(ctx, hits, t) {
      const geom = this.geom;
      const top = geom.keyboardTop;
      const dpr = this.dpr;
      ctx.save();

      for (const note of hits) {
        const age = t - note.start;
        if (age < 0) continue;
        const key = geom.keyMap[note.midi];
        if (!key) continue;
        const cx = key.center;
        const col = key.color;

        // Flat rail pulse: a single hard lozenge + white core rule.
        if (age < 0.62) {
          const fade = Math.pow(1 - age / 0.62, 2);
          const halfW = key.w * (0.65 + age * 1.45);
          ctx.fillStyle = rgba(mix(col, ICE_WHITE, 0.58), fade * 0.88);
          diamondPath(ctx, cx, top - 1.6, halfW, 2.4);
          ctx.fill();
          ctx.fillStyle = rgba(ICE_WHITE, fade);
          ctx.fillRect(Math.round((cx - halfW * 0.48) * dpr) / dpr, top - 2.6, halfW * 0.96, 1.6);
        }

        // Crisp four-point cross: two flat rhombi, no shadow or blur.
        if (age < 0.46) {
          const q = age / 0.46;
          const fade = Math.pow(1 - q, 2);
          const s = key.w * (0.72 + q * 0.55);
          ctx.fillStyle = rgba(mix(col, ICE_WHITE, 0.72), fade);
          diamondPath(ctx, cx, top - 2.4, s * 1.8, Math.max(1.0, s * 0.075));
          ctx.fill();
          diamondPath(ctx, cx, top - 2.4 - s * 0.25, Math.max(1.0, s * 0.075), s * 1.45);
          ctx.fill();
          ctx.fillStyle = 'rgba(255,255,255,0.94)';
          ctx.fillRect(cx - s * 0.08, top - 2.4 - s * 0.08, s * 0.16, s * 0.16);
        }

        if (!this.showParticles) continue;

        // Cut-diamond ice dust, crisp and deterministic.
        for (let i = 0; i < 4; i++) {
          const seed = (note.id + 1) * 7.13 + i * 31.71;
          const r1 = hash(seed + 0.7);
          const r2 = hash(seed + 4.4);
          const r3 = hash(seed + 9.8);
          const life = 0.48 + r1 * 0.48;
          const p = age / life;
          if (p <= 0 || p >= 1) continue;
          const ease = 1 - Math.pow(1 - p, 2.2);
          const drift = (r2 - 0.5) * key.w * (2.0 + p * 2.6);
          const x = cx + drift + Math.sin(p * 5 + r3 * 9) * key.w * 0.16;
          const y = top - 4 - (22 + r3 * 82) * ease;
          const size = (1.0 + r1 * 1.8) * (1 - p * 0.25);
          const fade = Math.pow(1 - p, 1.5) * (0.52 + note.velocity * 0.4);
          ctx.fillStyle = rgba(mix(col, ICE_WHITE, 0.62), fade);
          if (i % 2 === 0) {
            diamondPath(ctx, x, y, Math.max(0.65, size * 0.46), size * 1.6);
            ctx.fill();
            diamondPath(ctx, x, y, size * 1.05, Math.max(0.65, size * 0.32));
            ctx.fill();
          } else {
            const sz = Math.max(1.2, size * 1.25);
            ctx.fillRect(Math.round(x * dpr) / dpr - sz / 2, Math.round(y * dpr) / dpr - sz / 2, sz, sz);
          }
        }
      }
      ctx.restore();
    }

    _drawFlatKeyboard(ctx, activeMap) {
      const g = this.geom;
      const dpr = this.dpr;
      const cache = this._ensureKeyboardCache();

      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(cache, 0, Math.round(g.keyboardTop * dpr));
      ctx.restore();

      if (!activeMap.size) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const gap = Math.max(1.0, Math.min(1.35, g.whiteWidth * 0.042));
      const entries = Array.from(activeMap.values()).sort((a, b) => Number(a.key.isBlack) - Number(b.key.isBlack));

      for (const entry of entries) {
        const key = entry.key;
        const col = entry.color;

        if (!key.isBlack) {
          const kx = Math.round((key.x + gap / 2) * dpr) / dpr;
          const kx2 = Math.round((key.x + key.w - gap / 2) * dpr) / dpr;
          const kw = kx2 - kx;
          const ky = g.whiteTop;
          const h = g.whiteBottom - ky;
          const r = Math.min(3.4, kw * 0.13);

          ctx.save();
          roundedRect(ctx, kx, ky, kw, h, [0, 0, r, r]);
          ctx.clip();
          ctx.fillStyle = 'rgba(199,231,255,0.96)';
          ctx.fillRect(kx, ky, kw, h);
          ctx.fillStyle = rgba(mix(col, ICE_WHITE, 0.34), 0.98);
          ctx.fillRect(kx, ky, kw, 4);
          ctx.fillStyle = 'rgba(255,255,255,0.94)';
          ctx.fillRect(kx + 1, ky + 1, kw - 2, 1.7);
          ctx.fillStyle = 'rgba(255,255,255,0.66)';
          ctx.fillRect(kx + Math.max(1.6, kw * 0.1), ky + 10, Math.max(1.0, kw * 0.04), Math.max(0, h - 24));
          ctx.fillStyle = rgba(mix(col, ICE_WHITE, 0.55), 0.86);
          ctx.fillRect(kx, ky + h - 6, kw, 6);
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(kx + 1, ky + h - 1.6, kw - 2, 1.2);
          ctx.restore();

          ctx.strokeStyle = rgba(mix(col, ICE_WHITE, 0.62), 0.98);
          ctx.lineWidth = 1.5;
          roundedRect(ctx, kx + 0.6, ky + 0.6, kw - 1.2, h - 1.2, [0, 0, r, r]);
          ctx.stroke();
        } else {
          const kx = Math.round(key.x * dpr) / dpr;
          const kx2 = Math.round((key.x + key.w) * dpr) / dpr;
          const kw = kx2 - kx;
          const ky = g.blackTop;
          const kh = g.blackH;
          const r = Math.min(2.2, kw * 0.14);

          ctx.save();
          roundedRect(ctx, kx, ky, kw, kh, [0, 0, r, r]);
          ctx.clip();
          ctx.fillStyle = rgba(mix(col, [12, 26, 54], 0.5), 0.96);
          ctx.fillRect(kx, ky, kw, kh);
          ctx.fillStyle = rgba(mix(col, ICE_WHITE, 0.38), 0.95);
          ctx.fillRect(kx, ky, kw, 4);
          ctx.fillStyle = 'rgba(255,255,255,0.9)';
          ctx.fillRect(kx + 1, ky + 1, kw - 2, 1.6);
          ctx.fillStyle = rgba(mix(col, ICE_WHITE, 0.3), 0.46);
          ctx.fillRect(kx + kw * 0.18, ky + 10, Math.max(1.0, kw * 0.05), Math.max(0, kh * 0.3));
          ctx.restore();

          ctx.strokeStyle = rgba(mix(col, ICE_WHITE, 0.5), 0.96);
          ctx.lineWidth = 1.35;
          roundedRect(ctx, kx + 0.6, ky + 0.6, kw - 1.2, kh - 1.2, [0, 0, r, r]);
          ctx.stroke();
        }

        // Flat lit notch on the wine felt.
        const markW = key.isBlack ? Math.max(2.2, key.w * 0.2) : Math.max(2.8, key.w * 0.14);
        const markH = Math.max(1.6, g.feltH * 0.6);
        const markX = Math.round(key.center * dpr) / dpr - markW / 2;
        const markY = g.keyboardTop + g.slipH + (g.feltH - markH) / 2;
        ctx.fillStyle = rgba(mix(col, ICE_WHITE, 0.62), 0.98);
        ctx.fillRect(markX, markY, markW, markH);
      }
    }
  }

  global.LumenVisualizer = { PianoVisualizer, tintForPitch };
})(typeof window !== 'undefined' ? window : globalThis);
