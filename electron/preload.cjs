const { contextBridge, ipcRenderer } = require("electron");

const notify = (note) => ipcRenderer.invoke("omb:notify", note);

/** The page's window.ogb: a native folder picker, opening http(s) links in the default browser, and system
 * notifications whose click brings this window to the front. Nothing else, so the page treats every other desktop
 * feature as absent. Main answers only the app's own page. */
contextBridge.exposeInMainWorld("ogb", {
  pickFolder: (current) => ipcRenderer.invoke("omb:pick-folder", current),
  openExternal: (url) => ipcRenderer.invoke("omb:open-external", url),
  /** Resolves false when nothing was shown. */
  notify: (note) => notify({ title: note?.title, body: note?.body }),
  /** The page's DesktopNotificationsBridge, without status, test or openSettings. */
  desktopNotifications: {
    show: (note) => notify(note),
    onOpen: (callback) => {
      const listener = (_event, target) => callback(target);
      ipcRenderer.on("omb:notification-open", listener);
      return () => ipcRenderer.removeListener("omb:notification-open", listener);
    },
  },
});
