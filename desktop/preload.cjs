const { contextBridge, ipcRenderer } = require("electron");
const call = (channel, ...args) => ipcRenderer.invoke(channel, ...args);
const subscribe = (channel, callback) => {
  const listener = (_, value) => callback(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};
contextBridge.exposeInMainWorld("fluxgrab", {
  bootstrap: () => call("app:bootstrap"),
  preferences: (patch) => call("preferences:save", patch),
  clipboard: () => call("clipboard:read"),
  pickOutput: () => call("output:pick"),
  fetch: (url) => call("info:fetch", { url }),
  cancelFetch: () => call("info:cancel"),
  add: (params) => call("queue:add", params),
  start: () => call("queue:start"),
  cancel: () => call("queue:cancel"),
  remove: (id) => call("queue:remove", { id }),
  retry: (id) => call("queue:retry", { id }),
  clear: () => call("queue:clear"),
  snapshot: () => call("state:snapshot"),
  transcribe: (id, index = 0) => call("result:transcribe", id, index),
  compress: (id, index = 0) => call("result:compress", id, index),
  reveal: (id, index = 0) => call("result:show", id, index),
  openOutput: () => call("output:open"),
  onState: (callback) => subscribe("state:changed", callback),
  onError: (callback) => subscribe("backend:error", callback),
});
