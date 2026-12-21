"use client";

import React from "react";
import { Bell, CalendarDays, Hash, MessageSquare, Moon, Sun, Users } from "lucide-react";
import styles from "@/app/(dashboard)/chat/chat-v2.module.css";

type RailFilter = "all" | "unread" | "direct" | "group";

type ChatAppRailProps = {
  activeFilter: RailFilter;
  onSelectFilter: (filter: RailFilter) => void;
  onOpenCalendar?: () => void;
  showCalendar?: boolean;
  unreadTotal: number;
  theme: "dark" | "light";
  onToggleTheme: () => void;
};

export default function ChatAppRail({
  activeFilter,
  onSelectFilter,
  onOpenCalendar,
  showCalendar = true,
  unreadTotal,
  theme,
  onToggleTheme,
}: ChatAppRailProps) {
  const navItems: Array<{
    id: RailFilter;
    label: string;
    icon: React.ReactNode;
    badge?: number;
  }> = [
    { id: "all", label: "All Chats", icon: <MessageSquare className="h-[18px] w-[18px]" /> },
    { id: "unread", label: "Unread", icon: <Bell className="h-[18px] w-[18px]" />, badge: unreadTotal },
    { id: "direct", label: "Direct Messages", icon: <Users className="h-[18px] w-[18px]" /> },
    { id: "group", label: "Groups & Channels", icon: <Hash className="h-[18px] w-[18px]" /> },
  ];

  return (
    <nav className={styles.appRail} aria-label="Chat workspace rail">
      <div className="flex flex-col items-center gap-2">
        {navItems.map((item) => {
          const isActive = activeFilter === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectFilter(item.id)}
              className={`${styles.appRailButton} ${isActive ? styles.appRailButtonActive : ""}`}
              title={item.label}
              aria-label={item.label}
              aria-pressed={isActive}
            >
              {item.icon}
              {item.badge && item.badge > 0 ? (
                <span className="absolute -right-0.5 -top-0.5 grid min-w-[16px] h-4 place-items-center rounded-full bg-[var(--chat-primary)] px-1 text-[9px] font-bold text-white">
                  {item.badge > 99 ? "99+" : item.badge}
                </span>
              ) : null}
            </button>
          );
        })}

        {showCalendar && onOpenCalendar ? (
          <>
            <div className="my-1 h-px w-6 bg-[var(--chat-border)]" />

            <button
              type="button"
              onClick={onOpenCalendar}
              className={styles.appRailButton}
              title="Calendar"
              aria-label="Open Calendar"
            >
              <CalendarDays className="h-[18px] w-[18px]" />
            </button>
          </>
        ) : null}
      </div>

      <div className="flex flex-col items-center gap-2">
        <button
          type="button"
          onClick={onToggleTheme}
          className={styles.appRailButton}
          title={theme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode"}
          aria-label={theme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode"}
        >
          {theme === "dark" ? <Sun className="h-[18px] w-[18px]" /> : <Moon className="h-[18px] w-[18px]" />}
        </button>
      </div>
    </nav>
  );
}
