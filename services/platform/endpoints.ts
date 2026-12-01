/**
 * The one table of local service addresses.
 *
 * Every optional local companion — the council board, the source/artifact server, the job runner,
 * the local-exec service, the desktop PC bridge, the standalone sandbox and ComfyUI — has exactly
 * one default base and, where the user may move it, one storage key. Callers resolve through
 * {@link EndpointsApi}; the browser adapter publishes the result as `window.endpointsSvc`, so no
 * module keeps a second copy of a literal.
 *
 * A fixed base (the PC bridge, ComfyUI) carries an empty key: those addresses are part of the
 * protocol and are never overridden. {@link EndpointsApi.resolve} is the shared rule the consumers
 * already applied — trim, strip trailing slashes, use the default when empty — so moving the
 * literals here changes no observable URL.
 *
 * Boundary: no `window`, no storage, no fetch. The table is data; the wiring only publishes it.
 * @module services/platform/endpoints
 */

/** Every local endpoint the page knows how to reach. */
export type EndpointName = "artifacts" | "comfy" | "council" | "localExec" | "panel" | "pcBridge" | "source";

/** One row: the storage override key ("" = fixed) and the default base. */
export interface EndpointSpec {
  readonly key: string;
  readonly base: string;
}

/** What consumers receive: defaults, override keys and the shared normalization. */
export interface EndpointsApi {
  readonly v: 1;
  names(): EndpointName[];
  spec(name: EndpointName): EndpointSpec;
  defaultBase(name: EndpointName): string;
  key(name: EndpointName): string;
  resolve(name: EndpointName, stored: unknown): string;
  /** Scheme + authority of the default, e.g. `http://127.0.0.1:8796` (no trailing slash). */
  origin(name: EndpointName): string;
  /** Authority only, e.g. `127.0.0.1:8802` — the form the setup copy prints. */
  host(name: EndpointName): string;
  /** Port only, e.g. `8798` — the form the council copy prints. */
  port(name: EndpointName): string;
}

const TABLE: Record<EndpointName, EndpointSpec> = {
  artifacts: { key: "cfw_artifact_url_v1", base: "http://127.0.0.1:8796/artifacts" },
  comfy: { key: "", base: "http://127.0.0.1:8188" },
  council: { key: "cfw_council_url_v1", base: "http://127.0.0.1:8798" },
  localExec: { key: "cfw_local_exec_url", base: "http://127.0.0.1:8801" },
  panel: { key: "cfw_panel_sandbox_url_v1", base: "http://127.0.0.1:8000/" },
  pcBridge: { key: "", base: "http://127.0.0.1:8802" },
  source: { key: "cfw_source_url_v1", base: "http://127.0.0.1:8797" },
};

const NAMES: readonly EndpointName[] = ["artifacts", "comfy", "council", "localExec", "panel", "pcBridge", "source"];

/** Same display coercion the consumers used: null reads empty, strings pass through. */
function textOf(value: unknown): string {
  return value == null ? "" : typeof value === "string" ? value : String(value);
}

/** Scheme + authority, path and trailing slash removed. */
function originOf(base: string): string {
  const scheme = base.indexOf("://");
  const start = scheme >= 0 ? scheme + 3 : 0;
  const slash = base.indexOf("/", start);
  return slash >= 0 ? base.slice(0, slash) : base;
}

/**
 * Build the endpoint table.
 * @returns The table the wiring publishes as `endpointsSvc` and the tests exercise.
 */
export function createEndpoints(): EndpointsApi {
  function spec(name: EndpointName): EndpointSpec {
    return TABLE[name];
  }

  function hostOf(name: EndpointName): string {
    const origin = originOf(spec(name).base);
    const scheme = origin.indexOf("://");
    return scheme >= 0 ? origin.slice(scheme + 3) : origin;
  }

  return {
    v: 1,
    names(): EndpointName[] {
      return NAMES.slice();
    },
    spec: spec,
    defaultBase(name: EndpointName): string {
      return spec(name).base;
    },
    key(name: EndpointName): string {
      return spec(name).key;
    },
    resolve(name: EndpointName, stored: unknown): string {
      const value = textOf(stored).trim().replace(/\/+$/, "");
      return value || spec(name).base;
    },
    origin(name: EndpointName): string {
      return originOf(spec(name).base);
    },
    host: hostOf,
    port(name: EndpointName): string {
      const host = hostOf(name);
      const at = host.lastIndexOf(":");
      return at >= 0 ? host.slice(at + 1) : "";
    },
  };
}
