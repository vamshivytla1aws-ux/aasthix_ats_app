const path = require("path");
const { app, BrowserWindow, Menu, shell, Tray, nativeImage, ipcMain, Notification, session, desktopCapturer } = require("electron");
const { autoUpdater } = require("electron-updater");

const APP_NAME = "Aasthix chat";
const APP_ID = "com.aasthix.ats.desktop";
app.setName(APP_NAME);
if (process.platform === "win32") {
  app.setAppUserModelId(APP_ID);
}
const TARGET_URL = process.env.ATS_DESKTOP_TARGET_URL || "https://app.aasthix.com";
const ENTRY_PATH = process.env.ATS_DESKTOP_ENTRY_PATH || "/chat-app";
const CHAT_ENTRY_URL = `${TARGET_URL.replace(/\/+$/, "")}${ENTRY_PATH.startsWith("/") ? ENTRY_PATH : `/${ENTRY_PATH}`}`;
const CHANNEL = process.env.ATS_DESKTOP_CHANNEL || "stable";
const WINDOW_STATE_KEY = "window-state";
const SETTINGS_KEY = "desktop-settings";
const HEALTH_PATH = "/api/desktop/health";
const UPDATE_CHECK_INTERVAL_MS = 1000 * 60 * 30;
const IN_APP_PATH_PREFIXES = ["/chat-app", "/login", "/employee/login", "/signup", "/invite/accept", "/api", "/_next", "/uploads", "/favicon.ico"];
const WORKSPACE_LANDINGS = new Set(["/dashboard", "/hrms"]);
const ALLOWED_MEDIA_PERMISSIONS = new Set(["media", "display-capture", "notifications", "clipboard-read", "clipboard-sanitized-write"]);

function isAllowedMediaOrigin(rawUrl) {
  if (!rawUrl) return false;
  try {
    return new URL(rawUrl).origin === new URL(TARGET_URL).origin;
  } catch {
    return false;
  }
}

function isAllowedInAppUrl(url) {
  try {
    const safeOrigin = new URL(TARGET_URL).origin;
    const parsed = new URL(url);
    if (parsed.origin !== safeOrigin) return false;
    return IN_APP_PATH_PREFIXES.some((prefix) => parsed.pathname === prefix || parsed.pathname.startsWith(`${prefix}/`));
  } catch {
    return false;
  }
}

let tray = null;
let mainWindow = null;
let screenPickerWindow = null;
let pendingScreenPicker = null;
let didQuit = false;
let updateCheckTimer = null;
let healthRetryTimer = null;
let store = null;

function openChat() {
  return mainWindow?.loadURL(CHAT_ENTRY_URL).catch(() => loadFallbackPage("Initial connection failed"));
}

function openExternal(url) {
  try {
    if (["https:", "http:", "mailto:", "tel:"].includes(new URL(url).protocol)) {
      void shell.openExternal(url).catch((error) => console.error("Could not open link", error));
    }
  } catch {}
}

function safeStore() {
  if (store) return store;
  const fs = require("fs");
  const storePath = path.join(app.getPath("userData"), "desktop-config.json");
  const defaults = {
    [WINDOW_STATE_KEY]: { width: 1320, height: 860, isMaximized: true },
    [SETTINGS_KEY]: { launchAtLogin: false, minimizeToTray: true },
  };

  function readAll() {
    try {
      if (!fs.existsSync(storePath)) return defaults;
      const raw = fs.readFileSync(storePath, "utf8");
      return { ...defaults, ...JSON.parse(raw) };
    } catch {
      return defaults;
    }
  }

  function writeAll(next) {
    try {
      fs.writeFileSync(storePath, JSON.stringify(next, null, 2), "utf8");
    } catch (error) {
      console.error("desktop store write failed", error);
    }
  }

  store = {
    get(key) {
      return readAll()[key];
    },
    set(key, value) {
      const current = readAll();
      current[key] = value;
      writeAll(current);
    },
  };

  return store;
}

function getSettings() {
  const s = safeStore().get(SETTINGS_KEY) || {};
  return {
    launchAtLogin: !!s.launchAtLogin,
    minimizeToTray: s.minimizeToTray !== false,
  };
}

function applyLaunchAtLogin() {
  const settings = getSettings();
  app.setLoginItemSettings({ openAtLogin: settings.launchAtLogin });
}

function iconPath() {
  const icoPath = path.join(__dirname, "resources", "icon.ico");
  return icoPath;
}

function refreshTrayMenu() {
  if (!tray) return;
  const contextMenu = Menu.buildFromTemplate([
    { label: "Open Aasthix Chat", click: () => showMainWindow() },
    { type: "separator" },
    {
      label: "Launch at login",
      type: "checkbox",
      checked: getSettings().launchAtLogin,
      click: (item) => {
        const settings = getSettings();
        safeStore().set(SETTINGS_KEY, { ...settings, launchAtLogin: item.checked });
        applyLaunchAtLogin();
        refreshTrayMenu();
      },
    },
    {
      label: "Minimize to tray",
      type: "checkbox",
      checked: getSettings().minimizeToTray,
      click: (item) => {
        const settings = getSettings();
        safeStore().set(SETTINGS_KEY, { ...settings, minimizeToTray: item.checked });
        refreshTrayMenu();
      },
    },
    { type: "separator" },
    { label: "Quit", click: () => quitApp() },
  ]);
  tray.setContextMenu(contextMenu);
}

function createTray() {
  const icon = nativeImage.createFromPath(iconPath());
  tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon);
  tray.setToolTip(APP_NAME);
  refreshTrayMenu();
  tray.on("double-click", () => showMainWindow());
}

function loadFallbackPage(reason) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const fallbackPath = path.join(__dirname, "offline.html");
  mainWindow.loadFile(fallbackPath, { query: { target: CHAT_ENTRY_URL, reason } }).catch((err) => {
    console.error("fallback load failed", err);
  });
}

async function validateHealth() {
  const url = `${TARGET_URL.replace(/\/+$/, "")}${HEALTH_PATH}`;
  if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.webContents.getURL().startsWith("file:")) return;
  const ctrl = new AbortController();
  const timeout = setTimeout(() => ctrl.abort(), 7000);
  try {
    const resp = await fetch(url, { method: "GET", signal: ctrl.signal });
    if (!resp.ok) throw new Error(`Health check returned ${resp.status}`);
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.getURL().includes("offline.html")) {
      await openChat();
    }
  } catch (error) {
    console.error("health check failed", error);
  } finally {
    clearTimeout(timeout);
  }
}

function startHealthChecks() {
  if (healthRetryTimer) clearInterval(healthRetryTimer);
  healthRetryTimer = setInterval(validateHealth, 1000 * 30);
}

function rememberWindowBounds(win) {
  if (!win || win.isDestroyed()) return;
  if (win.isMaximized()) {
    const current = safeStore().get(WINDOW_STATE_KEY) || {};
    safeStore().set(WINDOW_STATE_KEY, { ...current, isMaximized: true });
    return;
  }
  const bounds = win.getBounds();
  safeStore().set(WINDOW_STATE_KEY, {
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    isMaximized: false,
  });
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function configureUpdater() {
  autoUpdater.autoDownload = true;
  autoUpdater.channel = CHANNEL;

  autoUpdater.on("update-available", () => {
    new Notification({ title: APP_NAME, body: "Update available. Downloading in background." }).show();
  });
  autoUpdater.on("update-downloaded", () => {
    new Notification({ title: APP_NAME, body: "Update ready. It will install on next restart." }).show();
  });
  autoUpdater.on("error", (err) => {
    console.error("auto update error", err);
  });

  autoUpdater.checkForUpdates().catch((err) => console.error("check updates failed", err));
  updateCheckTimer = setInterval(() => {
    autoUpdater.checkForUpdates().catch((err) => console.error("scheduled update check failed", err));
  }, UPDATE_CHECK_INTERVAL_MS);
}

function createMainWindow() {
  const saved = safeStore().get(WINDOW_STATE_KEY) || {};
  const preload = path.join(__dirname, "preload.cjs");
  const icon = iconPath();
  mainWindow = new BrowserWindow({
    width: saved.width || 1320,
    height: saved.height || 860,
    x: saved.x,
    y: saved.y,
    minWidth: 1080,
    minHeight: 700,
    title: APP_NAME,
    icon,
    show: false,
    frame: false,
    backgroundColor: "#0f141c",
    webPreferences: {
      preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: true,
      spellcheck: true,
    },
  });
  mainWindow.on("closed", () => { mainWindow = null; });

  mainWindow.once("ready-to-show", () => {
    if (!mainWindow) return;
    const state = safeStore().get(WINDOW_STATE_KEY) || {};
    if (state.isMaximized || (!state.x && !state.y)) {
      mainWindow.maximize();
    }
    mainWindow.show();
  });
  mainWindow.on("resize", () => rememberWindowBounds(mainWindow));
  mainWindow.on("move", () => rememberWindowBounds(mainWindow));
  mainWindow.on("maximize", () => rememberWindowBounds(mainWindow));
  mainWindow.on("unmaximize", () => rememberWindowBounds(mainWindow));

  mainWindow.on("close", (event) => {
    if (didQuit) return;
    const settings = getSettings();
    if (settings.minimizeToTray) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (!isAllowedInAppUrl(url)) {
      openExternal(url);
      return { action: "deny" };
    }
    return { action: "allow" };
  });

  function guardNavigation(event, url, _isInPlace, isMainFrame = true) {
    if (!isMainFrame) return;
    if (!isAllowedInAppUrl(url)) {
      event.preventDefault();
      const destination = new URL(url);
      if (destination.origin === new URL(TARGET_URL).origin && WORKSPACE_LANDINGS.has(destination.pathname)) {
        void openChat();
      } else {
        openExternal(url);
      }
    }
  }
  mainWindow.webContents.on("will-navigate", guardNavigation);
  mainWindow.webContents.on("will-redirect", guardNavigation);

  mainWindow.webContents.on("did-fail-load", (_event, code, _description, url, isMainFrame) => {
    if (isMainFrame && code !== -3 && isAllowedInAppUrl(url)) loadFallbackPage("Unable to open Aasthix Chat.");
  });
  mainWindow.webContents.on("render-process-gone", () => loadFallbackPage("The chat window stopped. Retry to reconnect."));
  void openChat();
}

function quitApp() {
  didQuit = true;
  if (updateCheckTimer) clearInterval(updateCheckTimer);
  if (healthRetryTimer) clearInterval(healthRetryTimer);
  app.quit();
}

function createAppMenu() {
  if (process.platform !== "darwin") {
    Menu.setApplicationMenu(null);
    return;
  }
  const template = [
    {
      label: "Aasthix Chat",
      submenu: [
        { label: "Open Aasthix Chat", click: () => showMainWindow() },
        { label: "Reload", click: () => mainWindow && mainWindow.webContents.reload() },
        {
          label: "Check for updates",
          click: () => autoUpdater.checkForUpdates().catch((err) => console.error(err)),
        },
        { type: "separator" },
        { label: "Quit", click: () => quitApp() },
      ],
    },
    {
      label: "View",
      submenu: [{ role: "reload" }, { role: "toggledevtools" }, { role: "resetzoom" }, { role: "zoomIn" }, { role: "zoomOut" }],
    },
    {
      label: "Window",
      submenu: [{ role: "togglefullscreen" }, { role: "minimize" }, { role: "close" }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

ipcMain.handle("desktop:getDiagnostics", () => {
  const settings = getSettings();
  return {
    appVersion: app.getVersion(),
    channel: CHANNEL,
    targetUrl: CHAT_ENTRY_URL,
    launchAtLogin: settings.launchAtLogin,
    minimizeToTray: settings.minimizeToTray,
    platform: process.platform,
  };
});

ipcMain.handle("desktop:setLaunchAtLogin", (_evt, enabled) => {
  const settings = getSettings();
  safeStore().set(SETTINGS_KEY, { ...settings, launchAtLogin: !!enabled });
  applyLaunchAtLogin();
  refreshTrayMenu();
  return { ok: true };
});

ipcMain.handle("desktop:setMinimizeToTray", (_evt, enabled) => {
  const settings = getSettings();
  safeStore().set(SETTINGS_KEY, { ...settings, minimizeToTray: !!enabled });
  refreshTrayMenu();
  return { ok: true };
});

ipcMain.handle("desktop:setUnreadCount", (_evt, rawCount) => {
  const count = Math.max(0, Number(rawCount) || 0);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setTitle(count > 0 ? `(${count}) ${APP_NAME}` : APP_NAME);
  }
  if (tray) {
    tray.setToolTip(count > 0 ? `${APP_NAME} (${count} unread)` : APP_NAME);
  }
  try {
    if (typeof app.setBadgeCount === "function") {
      app.setBadgeCount(count);
    }
  } catch {}
  return { ok: true };
});

ipcMain.handle("desktop:setTheme", (_evt, theme) => {
  const isDark = theme !== "light";
  if (mainWindow && !mainWindow.isDestroyed() && typeof mainWindow.setTitleBarOverlay === "function") {
    try {
      mainWindow.setTitleBarOverlay({
        color: isDark ? "#0f141c" : "#f4f3ee",
        symbolColor: isDark ? "#94a3b8" : "#475569",
        height: 44,
      });
    } catch {}
  }
  return { ok: true };
});

ipcMain.handle("desktop:notify", (_evt, payload) => {
  if (!payload || !payload.title) return { ok: false };
  const notifIcon = nativeImage.createFromPath(iconPath());
  const notification = new Notification({
    title: payload.title,
    body: payload.body || "",
    ...(notifIcon.isEmpty() ? {} : { icon: notifIcon }),
  });
  notification.on("click", () => {
    showMainWindow();
    const conversationId = Number(payload.conversationId || 0);
    if (conversationId > 0 && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("desktop:openConversation", conversationId);
    }
  });
  notification.show();
  return { ok: true };
});

ipcMain.handle("desktop:window:minimize", () => {
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
  mainWindow.minimize();
  return { ok: true };
});

ipcMain.handle("desktop:window:toggleMaximize", () => {
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, maximized: false };
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
  return { ok: true, maximized: mainWindow.isMaximized() };
});

ipcMain.handle("desktop:window:close", () => {
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
  mainWindow.close();
  return { ok: true };
});

ipcMain.handle("desktop:menuAction", (_evt, action) => {
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
  const wc = mainWindow.webContents;
  switch (action) {
    case "reload":
      if (wc.getURL().includes("offline.html")) void openChat();
      else wc.reload();
      return { ok: true };
    case "hardReload":
      wc.reloadIgnoringCache();
      return { ok: true };
    case "toggleDevTools":
      wc.toggleDevTools();
      return { ok: true };
    case "zoomIn":
      wc.setZoomLevel(Math.min(3, wc.getZoomLevel() + 0.5));
      return { ok: true };
    case "zoomOut":
      wc.setZoomLevel(Math.max(-3, wc.getZoomLevel() - 0.5));
      return { ok: true };
    case "resetZoom":
      wc.setZoomLevel(0);
      return { ok: true };
    case "toggleFullscreen":
      mainWindow.setFullScreen(!mainWindow.isFullScreen());
      return { ok: true };
    case "checkForUpdates":
      autoUpdater.checkForUpdates().catch((err) => console.error(err));
      return { ok: true };
    case "minimize":
      mainWindow.minimize();
      return { ok: true };
    case "quit":
      quitApp();
      return { ok: true };
    default:
      return { ok: false };
  }
});

function settlePendingScreenPicker(streams = {}) {
  const pending = pendingScreenPicker;
  pendingScreenPicker = null;
  if (pending && !pending.settled) {
    pending.settled = true;
    try {
      pending.callback(streams);
    } catch (error) {
      console.error("display media callback failed", error);
    }
  }
  const win = screenPickerWindow;
  screenPickerWindow = null;
  if (win && !win.isDestroyed()) {
    win.removeAllListeners("closed");
    win.close();
  }
}

function registerMediaHandlers() {
  session.defaultSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    if (!ALLOWED_MEDIA_PERMISSIONS.has(permission)) return false;
    return isAllowedMediaOrigin(requestingOrigin || TARGET_URL);
  });

  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    if (!ALLOWED_MEDIA_PERMISSIONS.has(permission)) {
      callback(false);
      return;
    }
    const origin = (details && (details.requestingUrl || details.embeddingOrigin)) || webContents?.getURL?.() || "";
    callback(isAllowedMediaOrigin(origin));
  });

  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    if (!request.videoRequested) {
      callback({});
      return;
    }
    const frameUrl = request.securityOrigin || request.frame?.url || "";
    if (!isAllowedMediaOrigin(frameUrl)) {
      callback({});
      return;
    }
    settlePendingScreenPicker({});

    let rawSources = [];
    try {
      rawSources = await desktopCapturer.getSources({
        types: ["screen", "window"],
        thumbnailSize: { width: 384, height: 216 },
        fetchWindowIcons: true,
      });
    } catch (error) {
      console.error("desktopCapturer.getSources failed", error);
      callback({});
      return;
    }

    if (!rawSources.length) {
      callback({});
      return;
    }

    const canShareAudio = process.platform === "win32";
    const serializedSources = rawSources.map((src) => ({
      id: src.id,
      name: src.name,
      type: src.id.startsWith("screen:") ? "screen" : "window",
      thumbnail: src.thumbnail && !src.thumbnail.isEmpty() ? src.thumbnail.toDataURL() : "",
      appIcon: src.appIcon && !src.appIcon.isEmpty() ? src.appIcon.toDataURL() : "",
    }));
    const sourceMap = new Map(rawSources.map((src) => [src.id, src]));

    pendingScreenPicker = {
      callback,
      settled: false,
      sources: serializedSources,
      sourceMap,
      canShareAudio,
      audioRequested: Boolean(request.audioRequested),
    };

    const picker = new BrowserWindow({
      width: 680,
      height: 520,
      minWidth: 520,
      minHeight: 400,
      parent: mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined,
      modal: Boolean(mainWindow && !mainWindow.isDestroyed()),
      resizable: true,
      minimizable: false,
      maximizable: false,
      title: "Share your screen",
      icon: iconPath(),
      frame: false,
      backgroundColor: "#09090b",
      webPreferences: {
        preload: path.join(__dirname, "screen-picker-preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        devTools: false,
      },
    });
    screenPickerWindow = picker;
    picker.on("closed", () => {
      if (screenPickerWindow === picker) {
        screenPickerWindow = null;
      }
      settlePendingScreenPicker({});
    });
    picker.loadFile(path.join(__dirname, "screen-picker.html")).catch((error) => {
      console.error("screen picker load failed", error);
      settlePendingScreenPicker({});
    });
  });
}

ipcMain.handle("desktop:screenPicker:getSources", (event) => {
  if (!screenPickerWindow || event.sender !== screenPickerWindow.webContents || !pendingScreenPicker) {
    return { sources: [], canShareAudio: false, audioRequested: false };
  }
  return {
    sources: pendingScreenPicker.sources,
    canShareAudio: pendingScreenPicker.canShareAudio,
    audioRequested: pendingScreenPicker.audioRequested,
  };
});

ipcMain.handle("desktop:screenPicker:select", (event, payload) => {
  if (!screenPickerWindow || event.sender !== screenPickerWindow.webContents || !pendingScreenPicker) {
    return { ok: false };
  }
  const sourceId = typeof payload?.sourceId === "string" ? payload.sourceId : "";
  const chosen = pendingScreenPicker.sourceMap.get(sourceId);
  if (!chosen) {
    settlePendingScreenPicker({});
    return { ok: false };
  }
  const includeAudio = Boolean(payload?.includeAudio && pendingScreenPicker.canShareAudio);
  settlePendingScreenPicker(includeAudio ? { video: chosen, audio: "loopback" } : { video: chosen });
  return { ok: true };
});

ipcMain.handle("desktop:screenPicker:cancel", (event) => {
  if (!screenPickerWindow || event.sender !== screenPickerWindow.webContents) {
    return { ok: false };
  }
  settlePendingScreenPicker({});
  return { ok: true };
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => showMainWindow());
  app.whenReady().then(() => {
    if (process.platform === "win32") {
      app.setAppUserModelId("com.aasthix.ats.desktop");
    }
    registerMediaHandlers();
    session.defaultSession.on("will-download", (_event, item) => {
      try {
        const parsed = new URL(item.getURL());
        const queryName = parsed.searchParams.get("name")?.trim();
        const currentName = item.getFilename();
        const looksLikeGenerated = /^\d{10,}-[0-9a-f]{8,}\./i.test(currentName);
        if (queryName && looksLikeGenerated) {
          const safe = path.basename(queryName).replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim();
          const ext = path.extname(currentName);
          const finalName = ext && !safe.toLowerCase().endsWith(ext.toLowerCase()) ? `${safe}${ext}` : safe;
          if (finalName) {
            item.setSaveDialogOptions({ defaultPath: path.join(app.getPath("downloads"), finalName) });
          }
        }
      } catch {}
    });
    applyLaunchAtLogin();
    createTray();
    createAppMenu();
    createMainWindow();
    configureUpdater();
    validateHealth();
    startHealthChecks();
  });
}

app.on("before-quit", () => {
  didQuit = true;
  settlePendingScreenPicker({});
});

app.on("activate", () => showMainWindow());

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    // Keep running in tray on Windows unless quit is explicit.
  }
});
