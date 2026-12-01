import type { Metadata, Viewport } from "next";
import DirectorMobileRedirect from "@/components/DirectorMobileRedirect";
import "./globals.css";

export const metadata: Metadata = {
  title: "STRONG ERP",
  description: "스트롱복싱 운영 ERP",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "STRONG ERP",
    startupImage: [],
  },
  icons: {
    apple: "/apple-touch-icon-v3.png",
  },
};

export const viewport: Viewport = {
  themeColor: "#020617",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="ko">
      <head>
        <link href="https://fonts.googleapis.com/css2?family=Black+Han+Sans&display=swap" rel="stylesheet" />
      </head>
      <body><DirectorMobileRedirect>{children}</DirectorMobileRedirect></body>
    </html>
  );
}
