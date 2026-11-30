/**
 * Satsuki Ambient Watercolor Canvas Engine
 *
 * Lightweight, zero-dependency procedural watercolor canvas that renders
 * ethereal, breathing pigment washes and soft fluid diffusion.
 *
 * Designed to provide the signature Satsuki ethereal atmosphere:
 * - Whisper-thin, disappearing boundaries
 * - Wet-on-wet watercolor washes with organic pigment migration
 * - Interactive pointer pigment stirring (brush trail)
 * - 60 FPS performance with automated DPR optimization
 */

export const SATSUKI_PALETTES = {
  meadow: {
    bg: '#FAF7F2',
    pigments: [
      { r: 254, g: 243, b: 199, a: 0.65, radiusRatio: 0.45 }, // Sunlight yellow
      { r: 220, g: 252, b: 231, a: 0.55, radiusRatio: 0.40 }, // Meadow mint
      { r: 224, g: 242, b: 254, a: 0.50, radiusRatio: 0.38 }, // Clear azure
      { r: 254, g: 226, b: 226, a: 0.35, radiusRatio: 0.32 }, // Soft blossom
    ],
  },
  dawn: {
    bg: '#FAF3EC',
    pigments: [
      { r: 254, g: 215, b: 170, a: 0.65, radiusRatio: 0.46 }, // Coastal peach
      { r: 251, g: 207, b: 232, a: 0.55, radiusRatio: 0.42 }, // Dawn rose
      { r: 254, g: 243, b: 199, a: 0.50, radiusRatio: 0.36 }, // Morning gold
      { r: 255, g: 237, b: 213, a: 0.40, radiusRatio: 0.34 }, // Warm sand
    ],
  },
  twilight: {
    bg: '#0B1120',
    pigments: [
      { r: 30, g: 58, b: 138, a: 0.50, radiusRatio: 0.48 },  // Deep sea indigo
      { r: 88, g: 28, b: 135, a: 0.40, radiusRatio: 0.42 },  // Violet twilight
      { r: 6, g: 78, b: 59, a: 0.35, radiusRatio: 0.38 },    // Emerald deep
      { r: 251, g: 191, b: 36, a: 0.28, radiusRatio: 0.30 }, // Floating lantern gold
    ],
  },
};

export function createSatsukiAmbientCanvas(target, options = {}) {
  // Safe environment check for Node / SSR / JSDOM without canvas
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return {
      canvas: null,
      setPalette: () => {},
      destroy: () => {},
      pause: () => {},
      resume: () => {},
    };
  }

  let paletteName = options.palette || 'meadow';
  let isRunning = true;
  let animId = null;

  let canvas;
  let isCreated = false;

  if (target instanceof HTMLCanvasElement) {
    canvas = target;
  } else if (target && target.appendChild) {
    canvas = document.createElement('canvas');
    canvas.className = 'satsuki-ambient-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    target.prepend(canvas);
    isCreated = true;
  } else {
    canvas = document.createElement('canvas');
    canvas.className = 'satsuki-ambient-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.prepend(canvas);
    isCreated = true;
  }

  // Ensure canvas styling if not in stylesheet
  canvas.style.position = options.position || 'fixed';
  canvas.style.top = '0';
  canvas.style.left = '0';
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.pointerEvents = 'none';
  canvas.style.zIndex = options.zIndex !== undefined ? String(options.zIndex) : '-1';
  canvas.style.transition = 'opacity 0.6s ease';

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return {
      canvas,
      setPalette: () => {},
      destroy: () => {},
      pause: () => {},
      resume: () => {},
    };
  }

  let width = 0;
  let height = 0;
  let dpr = 1;

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    width = rect.width || window.innerWidth;
    height = rect.height || window.innerHeight;

    // Use a slightly reduced internal resolution for smooth watercolor diffusion
    const scaleFactor = 0.75;
    canvas.width = Math.max(100, Math.floor(width * dpr * scaleFactor));
    canvas.height = Math.max(100, Math.floor(height * dpr * scaleFactor));
  }

  resize();
  window.addEventListener('resize', resize, { passive: true });

  // Floating watercolor pigment nodes
  const nodes = [
    { baseAngle: 0, speed: 0.00045, distanceX: 0.32, distanceY: 0.22, phase: 0 },
    { baseAngle: 1.8, speed: 0.00038, distanceX: 0.28, distanceY: 0.26, phase: 2.1 },
    { baseAngle: 3.4, speed: 0.00052, distanceX: 0.35, distanceY: 0.18, phase: 4.2 },
    { baseAngle: 4.9, speed: 0.00041, distanceX: 0.24, distanceY: 0.28, phase: 1.1 },
  ];

  // Interactive brush ripples
  const ripples = [];
  const MAX_RIPPLES = 6;

  function onPointerMove(e) {
    if (!isRunning) return;
    const clientX = e.clientX || (e.touches && e.touches[0]?.clientX);
    const clientY = e.clientY || (e.touches && e.touches[0]?.clientY);
    if (clientX === undefined || clientY === undefined) return;

    const rect = canvas.getBoundingClientRect();
    const x = ((clientX - rect.left) / rect.width) * canvas.width;
    const y = ((clientY - rect.top) / rect.height) * canvas.height;

    ripples.push({
      x,
      y,
      radius: 10 * dpr,
      maxRadius: (80 + Math.random() * 40) * dpr,
      alpha: 0.32,
      decay: 0.004,
    });

    if (ripples.length > MAX_RIPPLES) {
      ripples.shift();
    }
  }

  window.addEventListener('pointermove', onPointerMove, { passive: true });

  let lastTime = performance.now();

  function render(now) {
    if (!isRunning) return;
    const dt = now - lastTime;
    lastTime = now;

    const currentPalette = SATSUKI_PALETTES[paletteName] || SATSUKI_PALETTES.meadow;
    const cw = canvas.width;
    const ch = canvas.height;
    const minDim = Math.min(cw, ch);

    ctx.clearRect(0, 0, cw, ch);

    // Composite mode for organic watercolor glaze layering
    ctx.globalCompositeOperation = paletteName === 'twilight' ? 'screen' : 'multiply';

    // Render drifting watercolor pigment pools
    nodes.forEach((node, idx) => {
      const pigment = currentPalette.pigments[idx % currentPalette.pigments.length];
      const t = now * node.speed + node.phase;

      // Soft harmonic sinusoidal drift
      const cx = (0.5 + Math.sin(t) * node.distanceX + Math.cos(t * 0.7) * 0.08) * cw;
      const cy = (0.5 + Math.cos(t * 0.85) * node.distanceY + Math.sin(t * 0.5) * 0.08) * ch;
      const r = minDim * pigment.radiusRatio * (1 + Math.sin(t * 1.3) * 0.12);

      const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      grad.addColorStop(0, `rgba(${pigment.r}, ${pigment.g}, ${pigment.b}, ${pigment.a})`);
      grad.addColorStop(0.55, `rgba(${pigment.r}, ${pigment.g}, ${pigment.b}, ${pigment.a * 0.55})`);
      grad.addColorStop(0.85, `rgba(${pigment.r}, ${pigment.g}, ${pigment.b}, ${pigment.a * 0.18})`);
      grad.addColorStop(1, `rgba(${pigment.r}, ${pigment.g}, ${pigment.b}, 0)`);

      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    });

    // Render interactive brush ripples
    ctx.globalCompositeOperation = 'lighter';
    for (let i = ripples.length - 1; i >= 0; i--) {
      const rip = ripples[i];
      rip.radius += 0.8 * (dt / 16.6);
      rip.alpha -= rip.decay * (dt / 16.6);

      if (rip.alpha <= 0 || rip.radius >= rip.maxRadius) {
        ripples.splice(i, 1);
        continue;
      }

      const grad = ctx.createRadialGradient(rip.x, rip.y, 0, rip.x, rip.y, rip.radius);
      const isDark = paletteName === 'twilight';
      const col = isDark ? '56, 189, 248' : '22, 163, 74';
      grad.addColorStop(0, `rgba(${col}, ${rip.alpha * 0.3})`);
      grad.addColorStop(0.7, `rgba(${col}, ${rip.alpha * 0.1})`);
      grad.addColorStop(1, `rgba(${col}, 0)`);

      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(rip.x, rip.y, rip.radius, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.globalCompositeOperation = 'source-over';
    animId = reqAnim(render);
  }

  const reqAnim = typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
    ? window.requestAnimationFrame.bind(window)
    : (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (cb) => setTimeout(cb, 16));
  const canAnim = typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function'
    ? window.cancelAnimationFrame.bind(window)
    : (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : (id) => clearTimeout(id));

  animId = reqAnim(render);

  return {
    canvas,
    setPalette(name) {
      if (SATSUKI_PALETTES[name]) {
        paletteName = name;
      }
    },
    pause() {
      isRunning = false;
      if (animId) canAnim(animId);
    },
    resume() {
      if (!isRunning) {
        isRunning = true;
        lastTime = performance.now();
        animId = reqAnim(render);
      }
    },
    destroy() {
      isRunning = false;
      if (animId) canAnim(animId);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', onPointerMove);
      if (isCreated && canvas.parentNode) {
        canvas.parentNode.removeChild(canvas);
      }
    },
  };
}
