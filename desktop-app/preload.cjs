const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("cronosDesk", {
  openDatabase: () => ipcRenderer.invoke("db:open"),
  selectCronosFolder: () => ipcRenderer.invoke("cronos:select-install-folder"),
  search: (payload) => ipcRenderer.invoke("db:search", payload),
  exportResults: (query) => ipcRenderer.invoke("db:export", query),
  onStatus: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("app:status", listener);
    return () => ipcRenderer.removeListener("app:status", listener);
  }
});