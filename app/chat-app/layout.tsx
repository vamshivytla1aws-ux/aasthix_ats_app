import type { Metadata } from "next";
import { Inter, Space_Grotesk } from "next/font/google";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-chat-sans",
  display: "swap",
});

const spaceGrotesk = Space_Grotesk({
  subsets: ["latin"],
  variable: "--font-chat-display",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Aasthix Chat",
  description: "Real-time team messaging for Aasthix Desktop and Mobile.",
};

export default function ChatAppLayout({ children }: { children: React.ReactNode }) {
  return (
    <div
      className={`chat-app-theme ${inter.variable} ${spaceGrotesk.variable} h-dvh w-full overflow-hidden bg-[#09090b] text-[#fafafa] antialiased`}
      style={
        {
          "--font-ats-body": "var(--font-chat-sans), 'Inter', ui-sans-serif, system-ui, sans-serif",
          "--font-ats-heading": "var(--font-chat-display), 'Space Grotesk', ui-sans-serif, system-ui, sans-serif",
          colorScheme: "dark",
        } as React.CSSProperties
      }
    >
      {children}
    </div>
  );
}
