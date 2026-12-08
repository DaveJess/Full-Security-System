import "./globals.css";
import type { ReactNode } from "react";
import Shell from "@/components/Shell";
import { SessionProvider } from "@/lib/session";

export const metadata = { title: "IIL-PSP" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-slate-50 text-slate-900 antialiased">
        <SessionProvider>
          <Shell>{children}</Shell>
        </SessionProvider>
      </body>
    </html>
  );
}
