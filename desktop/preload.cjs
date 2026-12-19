const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("atsDesktop", {
  getDiagnostics: () => ipcRenderer.invoke("desktop:getDiagnostics"),
  setLaunchAtLogin: (enabled) => ipcRenderer.invoke("desktop:setLaunchAtLogin", enabled),
  setMinimizeToTray: (enabled) => ipcRenderer.invoke("desktop:setMinimizeToTray", enabled),
  setUnreadCount: (count) => ipcRenderer.invoke("desktop:setUnreadCount", count),
  setTheme: (theme) => ipcRenderer.invoke("desktop:setTheme", theme),
  notify: (title, body, meta) => ipcRenderer.invoke("desktop:notify", { title, body, ...(meta || {}) }),
  onOpenConversation: (callback) => {
    if (typeof callback !== "function") return () => {};
    const listener = (_evt, conversationId) => callback(conversationId);
    ipcRenderer.on("desktop:openConversation", listener);
    return () => ipcRenderer.removeListener("desktop:openConversation", listener);
  },
  minimizeWindow: () => ipcRenderer.invoke("desktop:window:minimize"),
  maximizeRestoreWindow: () => ipcRenderer.invoke("desktop:window:toggleMaximize"),
  closeWindow: () => ipcRenderer.invoke("desktop:window:close"),
  runMenuAction: (action) => ipcRenderer.invoke("desktop:menuAction", action),
});
