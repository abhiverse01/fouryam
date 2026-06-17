import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { Toaster } from "@/components/ui/toaster";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Fouryam — a quiet building game",
  description:
    "An endless meadow under a slow sun. Lay roads, raise walls, plant lanterns in a meditative first-person builder built with Three.js and Next.js.",
  keywords: [
    "Fouryam",
    "building game",
    "voxel",
    "Three.js",
    "Next.js",
    "relaxing game",
    "open world",
    "minecraft-like",
  ],
  authors: [{ name: "Fouryam" }],
  openGraph: {
    title: "Fouryam — a quiet building game",
    description:
      "An endless meadow under a slow sun. A meditative first-person builder.",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Fouryam — a quiet building game",
    description:
      "An endless meadow under a slow sun. A meditative first-person builder.",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  themeColor: "#0a0e10",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased bg-background text-foreground`}
      >
        {children}
        <Toaster />
      </body>
    </html>
  );
}
