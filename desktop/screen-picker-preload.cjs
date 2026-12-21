const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("screenPicker", {
  getSources: () => ipcRenderer.invoke("desktop:screenPicker:getSources"),
  select: (payload) => ipcRenderer.invoke("desktop:screenPicker:select", payload),
  cancel: () => ipcRenderer.invoke("desktop:screenPicker:cancel"),
});
