const { contextBridge, ipcRenderer } = require("electron");

/** The page's window.ogb: a native folder picker and opening http(s) links in the default browser. Nothing else, so the
 * page treats every other desktop feature as absent. */
contextBridge.exposeInMainWorld("ogb", {
  pickFolder: (current) => ipcRenderer.invoke("omb:pick-folder", current),
  openExternal: (url) => ipcRenderer.invoke("omb:open-external", url),
});
