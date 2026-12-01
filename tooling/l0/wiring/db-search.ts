// Browser wiring, appended by tooling/l0/emit.mjs. Engine: lib/db-search.ts (surface + scope + q → SQL; pure
// string building; it moved out of core/ in the boundary split).
//
// Public API: window.dbSearchSql = { v, SEARCH_SURFACES, limits, buildSearchQuery, likePattern,
// ftsPhrase, codePointLength }. The Tauri adapter (no server to ask) and the tests read the builder
// here; the HTTP adapters only use it to normalise what they put on the query string.
(function (g) {
  "use strict";
  if (g.hostApi.service("dbSearchSql")) return;
  g.dbSearchSql = {
    v: 1,
    SEARCH_SURFACES: SEARCH_SURFACES,
    DEFAULT_SEARCH_LIMIT: DEFAULT_SEARCH_LIMIT,
    MAX_SEARCH_LIMIT: MAX_SEARCH_LIMIT,
    MAX_QUERY_CHARS: MAX_QUERY_CHARS,
    MAX_SCOPE_CHARS: MAX_SCOPE_CHARS,
    buildSearchQuery: buildSearchQuery,
    clampSearchLimit: clampSearchLimit,
    likePattern: likePattern,
    ftsPhrase: ftsPhrase,
    codePointLength: codePointLength,
  };
})(window);

import type * as LibDbSearch from "../../../lib/db-search.ts";
declare const DEFAULT_SEARCH_LIMIT: typeof LibDbSearch.DEFAULT_SEARCH_LIMIT;
declare const MAX_QUERY_CHARS: typeof LibDbSearch.MAX_QUERY_CHARS;
declare const MAX_SCOPE_CHARS: typeof LibDbSearch.MAX_SCOPE_CHARS;
declare const MAX_SEARCH_LIMIT: typeof LibDbSearch.MAX_SEARCH_LIMIT;
declare const SEARCH_SURFACES: typeof LibDbSearch.SEARCH_SURFACES;
declare const buildSearchQuery: typeof LibDbSearch.buildSearchQuery;
declare const clampSearchLimit: typeof LibDbSearch.clampSearchLimit;
declare const codePointLength: typeof LibDbSearch.codePointLength;
declare const ftsPhrase: typeof LibDbSearch.ftsPhrase;
declare const likePattern: typeof LibDbSearch.likePattern;
export type {};
