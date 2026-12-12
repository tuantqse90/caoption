import "@fontsource/roboto/300.css";
import "@fontsource/roboto/400.css";
import "@fontsource/roboto/500.css";
import "@fontsource/roboto/700.css";
import "./styles.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { HttpClient } from "./api/http";
import { SimService } from "./api/sim";
import type { ApiClient } from "./api/types";
import { App } from "./App";
import { runDemo } from "./demo";
import { browserStore } from "./lib/storage";
import { StoreProvider } from "./store/react";
import { Store } from "./store/store";

/**
 * The operator service when one answers, else the built-in simulation.
 *
 * In development the service is reached through the dev server's /v1 proxy
 * (same origin). A production build calls VITE_API_URL directly when it is
 * set, else its own origin.
 */
async function pickClient(): Promise<ApiClient> {
  const query = new URLSearchParams(window.location.search);
  const forced = import.meta.env.VITE_SIM === "1" || query.has("sim") || query.has("demo");
  if (!forced) {
    const base = import.meta.env.DEV ? "" : ((import.meta.env.VITE_API_URL as string | undefined) ?? "");
    const http = new HttpClient(base);
    try {
      const health = await http.health();
      if (health.ok === true) return http;
    } catch {
      // No service: fall through to the simulation.
    }
  }
  const sim = new SimService({ failRate: 0.04, rebuildRate: 0.06, latencyMs: 90, blockTimeMs: 6000, crowd: true });
  sim.start();
  return sim;
}

async function main(): Promise<void> {
  const api = await pickClient();
  const storage = browserStore();
  const store = new Store({ api, storage });
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <StoreProvider value={store}>
        <App />
      </StoreProvider>
    </StrictMode>,
  );
  await store.init();
  // ?demo=<state>: a ready-made state of the simulation, for screenshots.
  const demo = new URLSearchParams(window.location.search).get("demo");
  if (demo && api instanceof SimService) await runDemo(demo, store, api);
}

void main();
