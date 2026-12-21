import type { Metadata } from "next";
import { Inter, Space_Grotesk } from "next/font/google";
import "./careers-theme.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-careers-sans",
  display: "swap",
});

const spaceGrotesk = Space_Grotesk({
  subsets: ["latin"],
  variable: "--font-careers-display",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Careers | AASTHIX Open Opportunities",
  description: "Explore open roles at AASTHIX. Apply securely — your profile goes straight to our recruiting team.",
  openGraph: {
    title: "AASTHIX — Careers",
    description: "Open job opportunities and direct applications.",
  },
};

export default function CareersLayout({ children }: { children: React.ReactNode }) {
  return (
    <div
      className={`careers-theme ${inter.variable} ${spaceGrotesk.variable} flex min-h-screen w-full flex-col overflow-x-hidden bg-[#09090b] text-[#fafafa] antialiased`}
    >
      {children}
    </div>
  );
}
