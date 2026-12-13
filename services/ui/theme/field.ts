/**
 * The one background layer behind the two material themes (`lumen` / `glass`).
 *
 * Why this exists: the two styles differ in what has to *move* behind their glass slabs. Lumen's
 * "liquid light" reads as light only when the field actually flows; glass reads as frosted glass
 * only when the blur has high-frequency detail to chew on. Both used to be a static gradient, so
 * both surfaces looked like plain white sheets.
 *
 * One mechanism, two materials:
 *  - `#themeField` is the only element this module creates. It is `position:fixed; inset:0;
 *    z-index:0; pointer-events:none`, and the themes give `.app-shell` `z-index:1`, so every
 *    `#app::before { backdrop-filter }` in the app samples this layer.
 *  - `lumen` gets a single full-screen WebGL2 fragment pass (one canvas, one rAF, 30 fps, DPR/area
 *    budget). Without WebGL2, on the Android low-effects tier, or after a context loss it degrades
 *    to three blurred CSS colour blots whose `transform` is animated — never `background-position`.
 *  - `glass` gets a static programmatic SVG turbulence/grid tile plus two soft light washes. Its
 *    only motion is a 140 s transform drift, disabled by reduced-motion and the low-effects tier;
 *    it never runs a second rAF.
 *
 * Lifecycle: `sync(style, scheme)` is idempotent and is called by the style applier on every theme,
 * scheme and custom-background change. Switching away removes the element and all listeners; the
 * WebGL program is deleted and the context is dropped. `document.hidden` stops the loop; returning
 * to the tab restarts it. `prefers-reduced-motion` renders one static lumen frame and freezes the
 * glass drift.
 *
 * Budget: the canvas is sized to at most 900 000 device pixels (`width * height`), DPR capped at
 * 1.5, and draws at most 30 frames per second. A user-set photo background (`has-bg` /
 * `#ue-bg-layer`) wins: the field does not mount, so `applyBg()` is still the single owner of that
 * case.
 *
 * @module services/ui/theme/field
 */

import { composerLive, isLowEffectsHost } from "./effects";

export type ThemeFieldRenderer = "webgl2" | "css" | "none";

export interface ThemeField {
  /** Mount, unmount or recolour the layer for the effective style + scheme. Idempotent. */
  sync(style: string, scheme: string): void;
  /** Remove the layer and every listener; used when the whole theme product is torn down. */
  destroy(): void;
}

const FIELD_ID = "themeField";
/** One full-screen pass ceiling; the CSS layer is displayed at CSS pixels regardless. */
const MAX_PIXELS = 900000;
/** Lumen's frame ceiling. The compositor may run at 60 Hz; this loop does not. */
const FRAME_MS = 1000 / 30;
/** A mid-flow frame is more representative than t=0 when motion is reduced. */
const STATIC_TIME = 7.5;

const VERT_SRC = `#version 300 es
in vec2 aPos;
void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

/* Original GLSL. Four flowing bands over a two-field domain warp, a slow whole-field turn and a
   radial breathing pulse; the palette arrives as uniforms so day/night share one program. */
const FRAG_SRC = `#version 300 es
precision highp float;

uniform vec2 uRes;
uniform float uTime;
uniform vec3 uCool;
uniform vec3 uWarm;
uniform vec3 uGlow;
uniform vec3 uInk;

out vec4 fragColor;

mat2 turn(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat2(c, -s, s, c);
}

float band(vec2 p, float t, float speed, float freq, float width) {
  float w = sin(p.x * freq + sin(p.y * freq * 0.62 + t * 0.47) * 1.4 + t * speed);
  return smoothstep(1.0 - width, 1.0, w);
}

void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 p = (uv - 0.5) * vec2(uRes.x / uRes.y, 1.0);
  float t = uTime;

  vec2 q = turn(0.14 * sin(t * 0.045)) * p;

  // Two low-frequency fields bend the space the ribbons live in (domain warp).
  float wa = sin(q.x * 1.7 + q.y * 1.15 + t * 0.21) + 0.55 * sin(q.y * 3.3 - t * 0.16);
  float wb = cos(q.y * 1.95 - q.x * 1.25 - t * 0.15) + 0.55 * cos(q.x * 3.05 + t * 0.12);
  vec2 r = q + vec2(wa, wb) * 0.105;

  float b1 = band(r * turn(0.38), t, 0.52, 1.85, 0.20);
  float b2 = band(r * turn(-0.72) + vec2(0.55, -0.2), t * 1.13, -0.39, 2.95, 0.14);
  float b3 = band(r * turn(1.05) - vec2(0.3, 0.45), t * 0.81, 0.31, 4.2, 0.11);

  float d = length(p * vec2(1.0, 0.94));
  // A wide, soft breathing ring: a pulse of light, not a drawn circle.
  float ring = 1.0 - smoothstep(0.0, 0.16, abs(d - (0.30 + 0.085 * sin(t * 0.17))));
  float breathe = 0.5 + 0.5 * sin(t * 0.22 - d * 2.3);

  vec3 col = mix(uCool, uWarm, 0.5 + 0.2 * wa);
  col = mix(col, uWarm, b1 * 0.62);
  col = mix(col, uGlow, b2 * 0.46);
  col = mix(col, uCool * 0.9, b3 * 0.36);
  // A narrow specular line on the leading ribbon edge is what makes the bands read as light
  // rather than as another pastel wash.
  col += vec3(0.09) * pow(b1, 3.0);
  col += uGlow * ring * 0.07;
  col *= 0.94 + breathe * 0.08;

  // Corners settle toward ink so the floating slab keeps a readable edge.
  float vig = 1.0 - smoothstep(0.22, 1.28, length(p * vec2(1.0, 1.14)));
  col = mix(uInk, col, 0.62 + 0.38 * vig);

  // A sub-LSB dither is the cheapest cure for banding across a 0.9 MP gradient.
  float grain = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
  col += (grain - 0.5) / 255.0;

  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

/** RGBA uniforms per appearance, taken from the Daygo substrate (cool / warm / accent / ink). */
function paletteOf(scheme: string): { cool: number[]; warm: number[]; glow: number[]; ink: number[] } {
  if (scheme === "dark") {
    return {
      cool: [0.188, 0.235, 0.357], // #303c5b
      warm: [0.231, 0.161, 0.294], // #3b294b
      glow: [0.953, 0.522, 0.294], // #f3854b (Daygo accent)
      ink: [0.098, 0.106, 0.165], // #191b2a
    };
  }
  return {
    cool: [0.737, 0.839, 1.0], // #bcd6ff
    warm: [1.0, 0.824, 0.659], // #ffd2a8
    glow: [1.0, 0.761, 0.722], // #ffc2b8
    ink: [0.667, 0.776, 0.910], // #aac6e8
  };
}

function reducedMotion(): boolean {
  try {
    return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches === true;
  } catch (e) {
    return false;
  }
}

/** A user photo background outranks a generated field; applyBg() stays its single owner. */
function hasCustomBackground(): boolean {
  try {
    return document.documentElement.classList.contains("has-bg") || !!document.getElementById("ue-bg-layer");
  } catch (e) {
    return false;
  }
}

function viewport(): { w: number; h: number } {
  let w = 0;
  let h = 0;
  try {
    w = innerWidth || document.documentElement.clientWidth || 0;
    h = innerHeight || document.documentElement.clientHeight || 0;
  } catch (e) {
    w = 0;
    h = 0;
  }
  return { w: Math.max(1, Math.round(w)), h: Math.max(1, Math.round(h)) };
}

export function createThemeField(): ThemeField {
  let kind = "none";
  let scheme = "light";
  let root: HTMLDivElement | null = null;

  // Lumen WebGL state. All of it is dropped by disposeGl().
  let canvas: HTMLCanvasElement | null = null;
  let gl: WebGL2RenderingContext | null = null;
  let program: WebGLProgram | null = null;
  let buffer: WebGLBuffer | null = null;
  let uTime: WebGLUniformLocation | null = null;
  let uRes: WebGLUniformLocation | null = null;
  let uCool: WebGLUniformLocation | null = null;
  let uWarm: WebGLUniformLocation | null = null;
  let uGlow: WebGLUniformLocation | null = null;
  let uInk: WebGLUniformLocation | null = null;

  // Loop state. `loopId` is the one scheduled callback; `frames` exists for debugging only.
  let loopId = 0;
  let running = false;
  let lastFrame = 0;
  let startedAt = 0;
  let frames = 0;

  // Environment listeners; bound once per mount and always removed with the layer.
  let motionQuery: MediaQueryList | null = null;
  let envBound = false;
  let resizeTimer: ReturnType<typeof setTimeout> | null = null;

  function ensureRoot(): HTMLDivElement | null {
    if (root && root.parentNode) return root;
    try {
      if (!document.body) return null;
      root = document.createElement("div");
      root.id = FIELD_ID;
      root.className = kind === "glass" ? "tf-glass" : "tf-lumen";
      root.setAttribute("aria-hidden", "true");
      if (typeof document.body.insertBefore === "function" && document.body.firstChild) {
        document.body.insertBefore(root, document.body.firstChild);
      } else {
        document.body.appendChild(root);
      }
      document.documentElement.classList.add("tf-active");
      return root;
    } catch (e) {
      root = null;
      return null;
    }
  }

  function removeRoot(): void {
    try {
      if (root && root.parentNode) root.parentNode.removeChild(root);
    } catch (e) {
      /* a detached body during unload is not an error */
    }
    root = null;
    try {
      document.documentElement.classList.remove("tf-active");
    } catch (e) {
      /* same posture */
    }
  }

  function stopLoop(): void {
    running = false;
    if (loopId) {
      try {
        cancelAnimationFrame(loopId);
      } catch (e) {
        /* rAF may already be gone during teardown */
      }
      loopId = 0;
    }
  }

  function disposeGl(): void {
    stopLoop();
    if (gl) {
      try {
        if (buffer) gl.deleteBuffer(buffer);
        if (program) gl.deleteProgram(program);
        const lose = gl.getExtension("WEBGL_lose_context");
        if (lose && typeof lose.loseContext === "function") lose.loseContext();
      } catch (e) {
        /* a lost context cannot be cleaned */
      }
    }
    gl = null;
    program = null;
    buffer = null;
    canvas = null;
    uTime = uRes = uCool = uWarm = uGlow = uInk = null;
  }

  function compile(ctx: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
    const sh = ctx.createShader(type);
    if (!sh) return null;
    ctx.shaderSource(sh, src);
    ctx.compileShader(sh);
    if (!ctx.getShaderParameter(sh, ctx.COMPILE_STATUS)) {
      ctx.deleteShader(sh);
      return null;
    }
    return sh;
  }

  function resizeCanvas(): void {
    if (!gl || !canvas) return;
    const vp = viewport();
    const dpr = Math.max(0.1, Math.min(typeof devicePixelRatio === "number" ? devicePixelRatio : 1, 1.5));
    const fit = Math.sqrt(MAX_PIXELS / (vp.w * vp.h));
    const scale = Math.max(0.1, Math.min(dpr, fit));
    const w = Math.max(1, Math.floor(vp.w * scale));
    const h = Math.max(1, Math.floor(vp.h * scale));
    if (canvas.width === w && canvas.height === h) return;
    canvas.width = w;
    canvas.height = h;
    gl.viewport(0, 0, w, h);
    // Uniforms belong to the current program; without this useProgram the very first resize
    // raises INVALID_OPERATION and uRes stays (0,0) — the shader then divides by zero and the
    // whole field renders black. This was the "no effect" bug in the first real-window pass.
    if (program) gl.useProgram(program);
    gl.uniform2f(uRes, w, h);
    if (root) {
      root.setAttribute("data-pixels", String(w * h));
      root.setAttribute("data-dpr", scale.toFixed(2));
    }
  }

  function applyPalette(): void {
    if (!gl || !program) return;
    const p = paletteOf(scheme);
    gl.useProgram(program);
    gl.uniform3f(uCool, p.cool[0], p.cool[1], p.cool[2]);
    gl.uniform3f(uWarm, p.warm[0], p.warm[1], p.warm[2]);
    gl.uniform3f(uGlow, p.glow[0], p.glow[1], p.glow[2]);
    gl.uniform3f(uInk, p.ink[0], p.ink[1], p.ink[2]);
  }

  function draw(seconds: number): void {
    if (!gl || !program) return;
    gl.useProgram(program);
    gl.uniform1f(uTime, seconds);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    frames++;
  }

  function tick(now: number): void {
    loopId = 0;
    if (!running || !gl) return;
    if (document.hidden) {
      running = false;
      return;
    }
    // Typing owns the frame budget: drop the decorative pass to 12 fps while the composer has
    // focus, then return to the normal 30 fps without tearing the context down.
    const frameMs = composerLive() ? 1000 / 12 : FRAME_MS;
    if (now - lastFrame < frameMs - 1.5) {
      loopId = requestAnimationFrame(tick);
      return;
    }
    lastFrame = now;
    if (!startedAt) startedAt = now;
    draw((now - startedAt) / 1000);
    loopId = requestAnimationFrame(tick);
  }

  function startLoop(): void {
    if (loopId || !gl || running || reducedMotion() || document.hidden) return;
    running = true;
    lastFrame = 0;
    loopId = requestAnimationFrame(tick);
  }

  function createLumenCanvas(host: HTMLDivElement): boolean {
    try {
      const el = document.createElement("canvas");
      el.className = "tf-canvas";
      const ctx = el.getContext("webgl2", {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        powerPreference: "low-power",
      });
      if (!ctx) return false;
      const vert = compile(ctx, ctx.VERTEX_SHADER, VERT_SRC);
      const frag = compile(ctx, ctx.FRAGMENT_SHADER, FRAG_SRC);
      if (!vert || !frag) {
        if (vert) ctx.deleteShader(vert);
        if (frag) ctx.deleteShader(frag);
        return false;
      }
      const prog = ctx.createProgram();
      if (!prog) return false;
      ctx.attachShader(prog, vert);
      ctx.attachShader(prog, frag);
      ctx.linkProgram(prog);
      ctx.deleteShader(vert);
      ctx.deleteShader(frag);
      if (!ctx.getProgramParameter(prog, ctx.LINK_STATUS)) {
        ctx.deleteProgram(prog);
        return false;
      }
      const buf = ctx.createBuffer();
      if (!buf) {
        ctx.deleteProgram(prog);
        return false;
      }
      const loc = ctx.getAttribLocation(prog, "aPos");
      if (loc < 0) {
        ctx.deleteBuffer(buf);
        ctx.deleteProgram(prog);
        return false;
      }
      ctx.bindBuffer(ctx.ARRAY_BUFFER, buf);
      ctx.bufferData(ctx.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), ctx.STATIC_DRAW);
      ctx.enableVertexAttribArray(loc);
      ctx.vertexAttribPointer(loc, 2, ctx.FLOAT, false, 0, 0);
      ctx.disable(ctx.DEPTH_TEST);
      ctx.disable(ctx.BLEND);

      gl = ctx;
      program = prog;
      buffer = buf;
      canvas = el;
      uRes = ctx.getUniformLocation(prog, "uRes");
      uTime = ctx.getUniformLocation(prog, "uTime");
      uCool = ctx.getUniformLocation(prog, "uCool");
      uWarm = ctx.getUniformLocation(prog, "uWarm");
      uGlow = ctx.getUniformLocation(prog, "uGlow");
      uInk = ctx.getUniformLocation(prog, "uInk");

      host.appendChild(el);
      resizeCanvas();
      applyPalette();

      el.addEventListener("webglcontextlost", onContextLost, false);
      return true;
    } catch (e) {
      disposeGl();
      return false;
    }
  }

  function onContextLost(event: Event): void {
    try {
      event.preventDefault();
    } catch (e) {
      /* preventDefault is best-effort */
    }
    // A lost context cannot be reused by this product; fall back for the rest of the mount.
    stopLoop();
    disposeGl();
    const host = root;
    if (!host) return;
    while (host.firstChild) host.removeChild(host.firstChild);
    buildFallback(host);
    host.setAttribute("data-renderer", "css");
  }

  function buildFallback(host: HTMLDivElement): void {
    if (host.getAttribute("data-blots") === "1") return;
    host.setAttribute("data-blots", "1");
    host.classList.add("tf-fallback");
    if (reducedMotion()) host.classList.add("tf-static");
    for (let i = 0; i < 3; i++) {
      const blot = document.createElement("i");
      blot.className = "tf-blot";
      host.appendChild(blot);
    }
  }

  function onMotionChange(): void {
    if (!root) return;
    if (kind !== "lumen") return;
    if (reducedMotion()) {
      stopLoop();
      root.classList.add("tf-static");
      if (gl) draw(STATIC_TIME);
      return;
    }
    root.classList.remove("tf-static");
    if (gl) startLoop();
  }

  function onVisibilityChange(): void {
    if (kind !== "lumen" || !gl) return;
    if (document.hidden) {
      stopLoop();
    } else {
      startLoop();
    }
  }

  function onResize(): void {
    if (kind !== "lumen" || !gl) return;
    if (resizeTimer !== null) {
      try {
        clearTimeout(resizeTimer);
      } catch (e) {
        /* ignore */
      }
    }
    try {
      resizeTimer = setTimeout(function () {
        resizeTimer = null;
        resizeCanvas();
      }, 120);
    } catch (e) {
      resizeTimer = null;
      resizeCanvas();
    }
  }

  function bindEnv(): void {
    if (envBound) return;
    envBound = true;
    try {
      document.addEventListener("visibilitychange", onVisibilityChange, false);
    } catch (e) {
      /* a document stub without listeners is acceptable */
    }
    try {
      addEventListener("resize", onResize);
    } catch (e) {
      /* same */
    }
    try {
      if (typeof matchMedia === "function") {
        motionQuery = matchMedia("(prefers-reduced-motion: reduce)");
        if (motionQuery && typeof motionQuery.addEventListener === "function") {
          motionQuery.addEventListener("change", onMotionChange);
        } else if (motionQuery && typeof motionQuery.addListener === "function") {
          motionQuery.addListener(onMotionChange);
        }
      }
    } catch (e) {
      motionQuery = null;
    }
  }

  function unbindEnv(): void {
    if (!envBound) return;
    envBound = false;
    try {
      document.removeEventListener("visibilitychange", onVisibilityChange, false);
    } catch (e) {
      /* ignore */
    }
    try {
      removeEventListener("resize", onResize);
    } catch (e) {
      /* ignore */
    }
    try {
      if (motionQuery) {
        if (typeof motionQuery.removeEventListener === "function") motionQuery.removeEventListener("change", onMotionChange);
        else if (typeof motionQuery.removeListener === "function") motionQuery.removeListener(onMotionChange);
      }
    } catch (e) {
      /* ignore */
    }
    motionQuery = null;
    if (resizeTimer !== null) {
      try {
        clearTimeout(resizeTimer);
      } catch (e) {
        /* ignore */
      }
      resizeTimer = null;
    }
  }

  function rebuild(): void {
    stopLoop();
    disposeGl();
    const host = ensureRoot();
    if (!host) return;
    host.className = kind === "glass" ? "tf-glass" : "tf-lumen";
    while (host.firstChild) host.removeChild(host.firstChild);
    host.removeAttribute("data-blots");
    host.setAttribute("data-field", kind);
    host.setAttribute("data-scheme", scheme);

    if (kind === "glass") {
      // The tile + washes are CSS pseudo-elements; there is nothing to run.
      host.setAttribute("data-renderer", "css");
      return;
    }

    if (!isLowEffectsHost() && createLumenCanvas(host)) {
      host.setAttribute("data-renderer", "webgl2");
      if (reducedMotion()) {
        host.classList.add("tf-static");
        draw(STATIC_TIME);
      } else if (!document.hidden) {
        startLoop();
      }
      return;
    }

    buildFallback(host);
    host.setAttribute("data-renderer", "css");
  }

  function sync(style: string, nextScheme: string): void {
    try {
      const wanted = (style === "lumen" || style === "glass") && !hasCustomBackground() ? style : "none";
      if (wanted === "none") {
        stopLoop();
        disposeGl();
        unbindEnv();
        removeRoot();
        kind = "none";
        scheme = nextScheme;
        return;
      }
      const themeChanged = wanted !== kind || !root;
      const schemeChanged = nextScheme !== scheme;
      kind = wanted;
      scheme = nextScheme;
      bindEnv();
      if (themeChanged) {
        rebuild();
        return;
      }
      if (!root) return;
      root.setAttribute("data-scheme", scheme);
      if (schemeChanged) {
        if (kind === "lumen" && gl) applyPalette();
      }
    } catch (e) {
      /* A background field must never break theme switching. */
    }
  }

  function destroy(): void {
    stopLoop();
    disposeGl();
    unbindEnv();
    removeRoot();
    kind = "none";
  }

  return { sync: sync, destroy: destroy };
}
