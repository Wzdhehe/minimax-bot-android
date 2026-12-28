// SPDX-License-Identifier: AGPL-3.0-only
// Keep new callers out while the candidate is being published or restored.
// Do not hold the shared database open across an asynchronous hook.
export function pluginPublication(runtime, available, failure=()=>"PLUGIN_BUSY") {
  let active = 0;
  const guarded = {};
  for (const name of ["listTools", "prepare", "invokeTool", "skill", "lifecycle", "manage"]) {
    if (typeof runtime[name] !== "function") continue;
    guarded[name] = async (...args) => {
      if (!available() && !(name==="lifecycle" && args[0]==="SessionEnd")) throw Error(failure());
      active++;
      try {
        return await runtime[name](...args);
      } finally {
        active--;
      }
    };
  }
  guarded.close = () => runtime.close?.();
  return {
    guarded,
    async publish(snapshot, ctx) {
      if (active) throw Object.assign(Error("PLUGIN_BUSY"), { beforePublish: true });
      if(ctx?.check?.()===false)throw Object.assign(Error("ACCOUNT_CHANGED"),{beforePublish:true});
      await runtime.syncPlugins(snapshot, ctx);
      if(ctx?.check?.()===false)throw Error("ACCOUNT_CHANGED");
    },
  };
}
