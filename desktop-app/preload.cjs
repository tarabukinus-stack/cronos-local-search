const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("cronosDesk", {
  openDatabase: () => ipcRenderer.invoke("db:open"),
  toggleBank: (id, enabled) => ipcRenderer.invoke("db:toggle", id, enabled),
  related: (bank, index) => ipcRenderer.invoke("db:related", bank, index),
  search: (payload) => ipcRenderer.invoke("db:search", payload),
  exportResults: (query) => ipcRenderer.invoke("db:export", query),
  onStatus: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("app:status", listener);
    return () => ipcRenderer.removeListener("app:status", listener);
  }
});