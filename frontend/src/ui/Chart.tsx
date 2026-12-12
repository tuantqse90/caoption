import { useEffect, useRef } from "react";

import { expiryFor } from "../lib/grid";
import { useStore } from "../store/react";
import { drawChart, type ChartHit, type ChartView } from "./chart-draw";

/** The live chart of the market in the ticket. Clicking a trade's chip opens its details. */
export function Chart({ mode, compact }: { mode: "candles" | "line"; compact: boolean }) {
  const store = useStore();
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const hits = useRef<ChartHit[]>([]);
  const modeRef = useRef(mode);
  modeRef.current = mode;

  useEffect(() => {
    const el = canvas.current;
    const box = wrap.current;
    if (!el || !box) return;
    const ctx = el.getContext("2d");
    if (!ctx) return;
    let raf = 0;
    let view: ChartView | null = null;
    let feed = "";
    let duration = 0;

    const frame = () => {
      raf = requestAnimationFrame(frame);
      const state = store.getState();
      const config = state.config;
      if (!config) return;
      const width = box.clientWidth;
      const height = box.clientHeight;
      if (width < 20 || height < 20) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (el.width !== Math.round(width * dpr) || el.height !== Math.round(height * dpr)) {
        el.width = Math.round(width * dpr);
        el.height = Math.round(height * dpr);
        el.style.width = `${width}px`;
        el.style.height = `${height}px`;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // Another market or duration is another picture: do not ease into it.
      if (feed !== state.feed || duration !== state.duration) {
        view = null;
        feed = state.feed;
        duration = state.duration;
      }
      const now = store.now();
      const slot = config.durations.find((d) => d.seconds === state.duration) ?? { seconds: state.duration, cutoff: 45 };
      const results = [];
      for (const position of state.closed) {
        if (position.feed !== state.feed) continue;
        const at = store.closedAt.get(position.id);
        if (at !== undefined && now - at < 6000) results.push({ position, at });
      }
      const drawn = drawChart(
        ctx,
        width,
        height,
        {
          now,
          points: store.live.history.get(state.feed) ?? [],
          price: store.live.prices.get(state.feed)?.price ?? null,
          decimals: config.feeds.find((f) => f.id === state.feed)?.decimals ?? 2,
          duration: slot.seconds,
          cutoff: slot.cutoff,
          expiry: expiryFor(now, slot.seconds, slot.cutoff),
          positions: state.positions.filter((p) => p.feed === state.feed),
          results,
          landedAt: store.landedAt,
          mode: modeRef.current,
          compact,
        },
        view,
      );
      view = drawn.view;
      hits.current = drawn.hits;
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [store, compact]);

  const pick = (event: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const px = event.clientX - rect.left;
    const py = event.clientY - rect.top;
    const hit = hits.current.find((h) => px >= h.x && px <= h.x + h.w && py >= h.y - 4 && py <= h.y + h.h + 4);
    if (!hit) return;
    if (hit.ids.length === 1 && hit.ids[0]) store.open({ kind: "receipt", id: hit.ids[0] });
    else store.open({ kind: "positions" });
  };

  return (
    <div ref={wrap} className="chart-box">
      <canvas ref={canvas} onClick={pick} aria-label="Price chart with your open trades" role="img" />
    </div>
  );
}
