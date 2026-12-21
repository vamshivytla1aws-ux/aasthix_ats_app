export type DesktopDiagnostics = {
  appVersion: string;
  channel: string;
  targetUrl: string;
  launchAtLogin: boolean;
  minimizeToTray: boolean;
  platform: string;
};

export type AtsDesktopBridge = {
  getDiagnostics: () => Promise<DesktopDiagnostics>;
  setLaunchAtLogin: (enabled: boolean) => Promise<{ ok: boolean }>;
  setMinimizeToTray?: (enabled: boolean) => Promise<{ ok: boolean }>;
  setUnreadCount?: (count: number) => Promise<{ ok: boolean }>;
  setTheme?: (theme: "dark" | "light") => Promise<{ ok: boolean }>;
  notify: (
    title: string,
    body: string,
    meta?: { conversationId?: number }
  ) => Promise<{ ok: boolean }>;
  onOpenConversation?: (callback: (conversationId: number) => void) => () => void;
  minimizeWindow: () => Promise<{ ok: boolean }>;
  maximizeRestoreWindow: () => Promise<{ ok: boolean; maximized?: boolean }>;
  closeWindow: () => Promise<{ ok: boolean }>;
  runMenuAction?: (
    action:
      | "reload"
      | "hardReload"
      | "toggleDevTools"
      | "zoomIn"
      | "zoomOut"
      | "resetZoom"
      | "toggleFullscreen"
      | "checkForUpdates"
      | "minimize"
      | "quit"
  ) => Promise<{ ok: boolean }>;
};

export function getDesktopBridge(): AtsDesktopBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = (window as unknown as { atsDesktop?: AtsDesktopBridge }).atsDesktop;
  return bridge ?? null;
}

export function isDesktopAppEnvironment(): boolean {
  if (typeof window === "undefined") return false;
  return Boolean(getDesktopBridge()) || window.location.pathname.startsWith("/chat-app");
}

export async function sendChatDesktopNotification(params: {
  title: string;
  body: string;
  tag: string;
  conversationId?: number;
  onSelectConversation?: (conversationId: number) => void;
}): Promise<boolean> {
  const { title, body, tag, conversationId, onSelectConversation } = params;
  const bridge = getDesktopBridge();
  if (bridge?.notify) {
    try {
      const res = await bridge.notify(title, body, { conversationId });
      return Boolean(res?.ok);
    } catch {
      return false;
    }
  }

  const androidBridge =
    typeof window !== "undefined"
      ? (
          window as unknown as {
            atsAndroid?: {
              notify?: (t: string, b: string, id: number) => void;
              notifyWithId?: (t: string, b: string, id: number, messageId: number) => void;
            };
          }
        ).atsAndroid
      : undefined;
  if (androidBridge?.notifyWithId || androidBridge?.notify) {
    try {
      const msgMatch = /-(\d+)$/.exec(tag);
      const messageId = msgMatch ? Number(msgMatch[1]) : 0;
      if (androidBridge.notifyWithId) {
        androidBridge.notifyWithId(title, body, conversationId || 0, messageId);
      } else {
        androidBridge.notify?.(title, body, conversationId || 0);
      }
      return true;
    } catch {
      return false;
    }
  }

  if (typeof window === "undefined" || !("Notification" in window)) {
    return false;
  }

  const showBrowserNotification = () => {
    try {
      const n = new Notification(title, { body, tag });
      if (conversationId && onSelectConversation) {
        n.onclick = () => {
          window.focus();
          onSelectConversation(conversationId);
        };
      }
      return true;
    } catch {
      return false;
    }
  };

  if (Notification.permission === "granted") {
    return showBrowserNotification();
  }
  if (Notification.permission === "default") {
    const permission = await Notification.requestPermission().catch(() => "denied" as NotificationPermission);
    if (permission === "granted") {
      return showBrowserNotification();
    }
  }
  return false;
}
