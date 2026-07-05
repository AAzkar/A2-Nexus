import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "A2 Nexus",
  description: "Operational governance platform for A2 Commercial Cleaning",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
