import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Meeting AI — Transcribe, Translate & Summarize",
  description:
    "Record or upload a meeting and instantly get a transcript, translation and summary. Powered by n8n and a free AI API.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-gradient-to-br from-slate-50 via-indigo-50 to-sky-100 text-slate-800 antialiased">
        {children}
      </body>
    </html>
  );
}
