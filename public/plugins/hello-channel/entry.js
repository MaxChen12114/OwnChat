// hello-channel — the smallest plugin that still exercises the whole path: the gate admits it, the
// loader imports it, the host mounts it, and the channel bridge turns its declarative channel into a
// normal `custom:` provider.
//
// A classic entry hands its exports back through window.ownchatPluginExports[id]; the loader reads
// that bucket and passes it to apply(). A module entry would export the same object instead.
(function (g) {
  "use strict";
  var id = "hello-channel";
  g.ownchatPluginExports = g.ownchatPluginExports || {};
  g.ownchatPluginExports[id] = {
    v: 1,
    /** Called once on mount; the returned function is the teardown. */
    apply: function (ctx) {
      // A plugin may read services the container holds; this one only proves the seam is live.
      var host = ctx && typeof ctx.get === "function" ? ctx.get("runtimeCore") : null;
      g.console.log("[hello-channel] mounted; runtimeCore present:", !!host);
      return function () {
        g.console.log("[hello-channel] unmounted");
      };
    },
  };
})(window);
