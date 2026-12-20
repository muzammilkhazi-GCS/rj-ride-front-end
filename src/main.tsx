import "@/lib/envShim";
import React from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { ApiProviders } from "@/lib/shared/api";
import { AppShell } from "@/components/layout/AppShell";
import { AppRoutes } from "@/App";
import "./globals.css";

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <BrowserRouter>
      <ApiProviders>
        <AppShell>
          <AppRoutes />
        </AppShell>
      </ApiProviders>
    </BrowserRouter>
  </React.StrictMode>,
);

// Splash: shown once per browser tab session, for at least 1.8s, then fades out.
const splash = document.getElementById("splash");
if (splash) {
  const seen = sessionStorage.getItem("ride_splash_seen") === "1";
  const wait = seen ? 0 : 2100;
  sessionStorage.setItem("ride_splash_seen", "1");
  setTimeout(() => {
    splash.classList.add("out");
    setTimeout(() => splash.remove(), 650);
  }, wait);
}
