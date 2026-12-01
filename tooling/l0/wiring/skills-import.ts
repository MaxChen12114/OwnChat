// Classic binding for services/agent/skills-import.ts. The importer facade keeps its frozen name;
// both IO ports resolve on every call so a lazily loaded reader is visible to an importer that was
// already installed at boot. All package decisions live in the service, none in this file.
(function () {
  window.hostApi.provide("skillsImport", createSkillImport({
    store: function () { return window.hostApi.service("skillsSvc") || null; },
    zip: function (bytes, limits) {
      var reader = window.hostApi.service("ZipRead");
      if (!reader || typeof reader.readZip !== "function") return null;
      return reader.readZip(bytes, limits);
    },
    now: function () { return Date.now(); },
    random: function () { return Math.random(); },
  }));
})();


declare const createSkillImport: (ports: unknown) => ReturnType<typeof import("../../../services/agent/skills-import.ts")["createSkillImport"]>;
export type {};
