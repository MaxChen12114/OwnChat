// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/ui/settings-deploy.ts (the pack
// catalogue, the addressed copy and the preview/outcome formatting) plus the card, executor ports,
// state and first-connect factories under services/ui/settings-deploy/; this file owns the frozen
// global name and the boot kickoff.
//
// Why these globals stay here: `settingsDeploy.mountCard` is called by settings.js's MOUNTS table and
// `preview`/`applyFirstConnect`/`checkFirstConnect` are the manual/debug entries the settings panel and
// the console use, so the adapter — the only file that sees the window globals — publishes the six
// members and nothing else. The dependency resolver in services/ui/settings-deploy/deps.ts is the
// slice's single reader of deployerSvc / backupSvc / syncSvc / runtimeManifest / __i18n.
//
// Boot order matches the old file: the bounded wait-for-manifest probe starts first, then the facade
// is published. The probe is asynchronous (or spends its first pass on absent DOM), so nothing can
// observe the facade half-built.
(function (g) {
  "use strict";
  if (g.hostApi.service("settingsDeploy")) return;

  var product = initSettingsDeploy(resolveDeployDeps());

  product.boot();

  g.settingsDeploy = {
    keys: product.keys,
    catalog: product.catalog,
    mountCard: product.mountCard,
    checkFirstConnect: product.checkFirstConnect,
    preview: product.preview,
    applyFirstConnect: product.applyFirstConnect,
  };
})(window);

import type * as SettingsDeployDeps from "../../../services/ui/settings-deploy/deps.ts";
declare const initSettingsDeploy: (deps: SettingsDeployDeps.DeployDeps) => { boot(): void } & NonNullable<Window["settingsDeploy"]>;
declare const resolveDeployDeps: typeof SettingsDeployDeps.resolveDeployDeps;
export type {};
