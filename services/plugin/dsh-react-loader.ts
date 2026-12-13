// services/plugin/dsh-react-loader.ts — lazy React for DSH client plugins.
//
// WHY LAZY, AND WHY NOT IN THE BOOT LIST
//
// React is 130 KB of JavaScript that only a DSH client plugin needs. Our page has never used it and
// most installs never will, so putting it in scripts.json's CDN entries would make everyone pay for
// a feature almost nobody turns on. This module loads it on demand, once, and hands the result to the
// module loader's `require` — which is the only place a plugin can ask for it.
//
// WHY A CDN AND NOT A BUNDLED COPY
//
// Bundling React into public/ would add ~130 KB to every install's asset tree, and vendoring it into
// the repo adds a licence obligation plus a file nobody reads. The CDN script carries a Subresource
// Integrity hash so a tampered or swapped file is REFUSED by the browser — the same standard every
// other CDN dependency in this repo already meets (see tooling/l0/scripts.json's `x` fields).
//
// WHY UMD AND NOT THE ESM BUILD
//
// React's own ESM build imports "react-dom/client" and "scheduler" as bare specifiers, which needs an
// import map before any module loads. The UMD build assigns to `window.React` / `window.ReactDOM` and
// works with a plain <script>. One extra global in a plugin-only code path is a smaller cost than an
// import map that has to be in the document before our own boot.
//
// THE FAILURE MODE THIS AVOIDS
//
// Two plugins asking for React at once must not fetch it twice, and a failed load must not leave a
// rejected promise cached forever (a transient network error would then look permanent until reload).
// So the promise is cached on success only, and a failure clears it for a later retry.
//
// @module services/plugin/dsh-react-loader

/** The React surface a DSH client plugin actually uses. Verified against dsh-pet 0.4.11: createElement
 *  (via its own `h`), useState, useEffect, useRef, useCallback, useMemo, Fragment. */
export interface ReactSurface {
  readonly [key: string]: unknown;
}

export interface ReactLoaderOptions {
  /** Origin that serves the two UMD files. Defaults to unpkg — the same CDN the repo already uses
   *  for marked/dompurify, and the one whose bytes the SRI hashes below were computed from. A
   *  self-hosting deployment passes its own base and must recompute the hashes for its copy. */
  readonly baseUrl?: string;
  /** Where a load failure is logged. Defaults to console.warn. */
  readonly onWarn?: (message: string) => void;
  /** Injected for tests: resolve a script tag's load/error without touching the DOM. */
  readonly loadScript?: (url: string, integrity: string) => Promise<void>;
}

/** The default CDN origin. Not a relative path: a relative one would resolve against OUR page and
 *  404, because React is not one of our assets. */
const DEFAULT_BASE_URL = "https://unpkg.com";

/** The two files React 18 needs, with their SRI hashes.
 *
 *  These are REAL hashes of the exact bytes unpkg serves, computed with:
 *    curl -sL https://unpkg.com/react@18.3.1/umd/react.production.min.js -o react.js
 *    openssl dgst -sha384 -binary react.js | openssl base64 -A
 *  (10751 bytes for react, 131835 for react-dom — both verified). Changing the version means
 *  recomputing BOTH: a stale hash makes the browser refuse to execute the script, which surfaces as
 *  "React 加载失败（integrity 或网络）" rather than as a working page running the wrong code.
 *
 *  test/dsh-react-loader.test.mjs pins these two strings and explains how to recompute them, so a
 *  version bump cannot silently ship a hash that was never checked against real bytes.
 *
 *  No `as const`: the shape is spelled out once as an interface below, which gives the same
 *  readonly guarantee without an escape-ratchet entry. */
interface ReactAsset {
  readonly path: string;
  readonly integrity: string;
}
interface ReactAssets {
  readonly react: ReactAsset;
  readonly reactDom: ReactAsset;
}
const REACT_FILES: ReactAssets = {
  react: {
    path: "react@18.3.1/umd/react.production.min.js",
    integrity: "sha384-DGyLxAyjq0f9SPpVevD6IgztCFlnMF6oW/XQGmfe+IsZ8TqEiDrcHkMLKI6fiB/Z",
  },
  reactDom: {
    path: "react-dom@18.3.1/umd/react-dom.production.min.js",
    integrity: "sha384-gTGxhz21lVGYNMcdJOyq01Edg0jhn/c22nsx0kyqP0TxaV5WVdsSH1fSDUf5YJj1",
  },
};

/** Build a script-tag loader. The default implementation appends to <head> and settles on
 *  load/error; the integrity attribute is what makes a wrong hash REFUSE to execute. */
function defaultLoadScript(url: string, integrity: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (typeof document === "undefined") {
      reject(new Error("没有 document，无法加载 React"));
      return;
    }
    const existing = document.querySelector("script[data-ownchat-react='" + url + "']");
    if (existing !== null) {
      // Another caller already put this tag in the document: wait for it rather than adding a
      // second copy (which would let two React instances coexist and break hooks).
      existing.addEventListener("load", () => resolve());
      existing.addEventListener("error", () => reject(new Error("React 加载失败：" + url)));
      return;
    }
    const el = document.createElement("script");
    el.src = url;
    el.integrity = integrity;
    el.crossOrigin = "anonymous";
    el.async = true;
    el.setAttribute("data-ownchat-react", url);
    el.addEventListener("load", () => resolve());
    el.addEventListener("error", () => reject(new Error("React 加载失败（integrity 或网络）：" + url)));
    document.head.appendChild(el);
  });
}

/**
 * The one-shot React loader.
 *
 * `ensure()` resolves with the two globals once both scripts have executed. Subsequent calls reuse
 * the settled promise; a failed call clears it so a retry is possible.
 */
export function createReactLoader(options: ReactLoaderOptions = {}): () => Promise<{ readonly react: ReactSurface; readonly reactDom: ReactSurface }> {
  const baseUrl = (options.baseUrl === undefined ? DEFAULT_BASE_URL : options.baseUrl).replace(/\/+$/, "");
  const onWarn = options.onWarn === undefined ? (m: string) => console.warn(m) : options.onWarn;
  const loadScript = options.loadScript === undefined ? defaultLoadScript : options.loadScript;

  let pending: Promise<{ readonly react: ReactSurface; readonly reactDom: ReactSurface }> | null = null;

  function readGlobal(name: string): ReactSurface | null {
    if (typeof window === "undefined") return null;
    const value: unknown = window[name as keyof Window];
    if (typeof value === "object" && value !== null) {
      const surface: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(value));
      return { ...surface };
    }
    return null;
  }

  return function ensure() {
    if (pending !== null) return pending;
    const promise = (async () => {
      // A page that already has React (someone bundled it, or another plugin loaded it) must not
      // fetch a second copy: two React instances in one document break hooks with a confusing
      // "invalid hook call" error.
      const existingReact = readGlobal("React");
      const existingDom = readGlobal("ReactDOM");
      if (existingReact !== null && existingDom !== null) {
        return { react: existingReact, reactDom: existingDom };
      }
      await loadScript(baseUrl + "/" + REACT_FILES.react.path, REACT_FILES.react.integrity);
      await loadScript(baseUrl + "/" + REACT_FILES.reactDom.path, REACT_FILES.reactDom.integrity);
      const react = readGlobal("React");
      const reactDom = readGlobal("ReactDOM");
      if (react === null || reactDom === null) {
        throw new Error("React 脚本执行后 window.React / window.ReactDOM 仍不存在");
      }
      return { react: react, reactDom: reactDom };
    })();
    // Cache only while it can still succeed: a transient failure must be retryable, and caching a
    // rejection would turn one bad network moment into a permanent "React unavailable".
    pending = promise;
    promise.catch((e) => {
      pending = null;
      onWarn("dsh-react-loader: " + (e instanceof Error ? e.message : String(e)));
    });
    return promise;
  };
}

/** The `require` a DSH client module gets, answering the four specifiers it may ask for. Anything
 *  else throws — which is the contract services/plugin/dsh-client-host.ts documents. */
export function createClientRequire(ports: {
  readonly react: ReactSurface;
  readonly reactDom: ReactSurface;
  /** Optional: DSH's UI kit. Absent = the plugin's own `primitives === void 0` fallback runs. */
  readonly primitives?: unknown;
}): (specifier: string) => unknown {
  return function require(specifier) {
    if (specifier === "react") return ports.react;
    if (specifier === "react-dom") return ports.reactDom;
    if (specifier === "react-dom/client") {
      // The client entry lives on ReactDOM in the UMD build; a plugin destructuring
      // `{createRoot}` from this specifier is the common shape.
      return ports.reactDom;
    }
    if (specifier === "react/jsx-runtime") {
      const react = ports.react;
      const createElement = react["createElement"];
      if (typeof createElement !== "function") throw new Error("react/jsx-runtime: React.createElement 不可用");
      // The automatic runtime's signature is (type, props, key). DSH plugins reach for `jsx` as
      // their `h`, so this adapter is what lets their components render at all.
      const jsx = (type: unknown, props: unknown, key?: unknown): unknown => {
        const merged: Record<string, unknown> = {};
        if (typeof props === "object" && props !== null) {
          for (const [k, v] of Object.entries(props)) merged[k] = v;
        }
        const args: unknown[] = [type, merged];
        if (key !== undefined) {
          merged["key"] = key;
          args.push(key);
        }
        return (createElement as (...a: unknown[]) => unknown).apply(react, args);
      };
      return { jsx: jsx, jsxs: jsx, Fragment: react["Fragment"] };
    }
    if (specifier === "@deepseek-ai/dsh-client-ui-primitives") {
      if (ports.primitives === undefined) throw new Error("UI primitives 未提供");
      return ports.primitives;
    }
    throw new Error("未提供的模块：" + specifier);
  };
}
