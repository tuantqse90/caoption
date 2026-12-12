import type { PricePoint } from "../api/types";
import {
  bollinger,
  ema,
  macd,
  readIndicators,
  rsi,
  sma,
  stochastic,
  INDICATOR_DEFAULTS,
  type IndicatorSettings,
  type Line,
} from "./indicators";

// What the chart shows besides the trades: candles of a chosen size, the
// indicators computed from them, and the lines a trader drew. All of it is
// plain data, kept apart from the canvas code so it can be tested.

export type Candle = { t: number; o: number; h: number; l: number; c: number };

/** Candle sizes a trader can pick, in seconds. */
export const INTERVALS = [5, 10, 15, 30, 60, 300];

const CANDLE_SECONDS: Record<number, number> = { 180: 10, 300: 15, 900: 30 };

/** The candle size that suits an option of `duration` seconds, when the trader has not picked one. */
export function candleSeconds(duration: number): number {
  return CANDLE_SECONDS[duration] ?? Math.max(5, Math.round(duration / 18));
}

/** `10s`, `1m`, `5m`. */
export function intervalLabel(seconds: number): string {
  return seconds < 60 ? `${seconds}s` : `${Math.round(seconds / 60)}m`;
}

/** Candles of `seconds` from one price a second. Each opens where the last one closed. */
export function candles(points: PricePoint[], seconds: number, from = 0): Candle[] {
  const size = seconds * 1000;
  const out: Candle[] = [];
  let current: Candle | null = null;
  for (const [t, p] of points) {
    if (t < from - size) continue;
    const bucket = Math.floor(t / size) * size;
    if (!current || current.t !== bucket) {
      current = { t: bucket, o: current ? current.c : p, h: p, l: p, c: p };
      if (current.o > current.h) current.h = current.o;
      if (current.o < current.l) current.l = current.o;
      out.push(current);
    } else {
      if (p > current.h) current.h = p;
      if (p < current.l) current.l = p;
      current.c = p;
    }
  }
  return out;
}

/** The index of the first candle at or after `t`. */
export function firstAt(bars: Candle[], t: number): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid]!.t < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The indicator lines of a set of candles: one entry per indicator that is switched on. */
export type Study = {
  sma: Line | null;
  ema: Line | null;
  bb: { mid: Line; upper: Line; lower: Line } | null;
  rsi: Line | null;
  macd: { macd: Line; signal: Line; hist: Line } | null;
  stoch: { k: Line; d: Line } | null;
};

export function study(bars: Candle[], settings: IndicatorSettings): Study {
  const close = bars.map((b) => b.c);
  return {
    sma: settings.sma.on ? sma(close, settings.sma.period) : null,
    ema: settings.ema.on ? ema(close, settings.ema.period) : null,
    bb: settings.bb.on ? bollinger(close, settings.bb.period, settings.bb.width) : null,
    rsi: settings.rsi.on ? rsi(close, settings.rsi.period) : null,
    macd: settings.macd.on ? macd(close, settings.macd.fast, settings.macd.slow, settings.macd.signal) : null,
    stoch: settings.stoch.on
      ? stochastic(
          bars.map((b) => b.h),
          bars.map((b) => b.l),
          close,
          settings.stoch.period,
          settings.stoch.smooth,
        )
      : null,
  };
}

// ------------------------------------------------------------- settings

export type ChartMode = "candles" | "line";

export type ChartPrefs = {
  mode: ChartMode;
  /** Candle size in seconds; null follows the length of the option. */
  interval: number | null;
  indicators: IndicatorSettings;
};

export const CHART_DEFAULTS: ChartPrefs = { mode: "candles", interval: null, indicators: INDICATOR_DEFAULTS };

export function readChartPrefs(raw: unknown): ChartPrefs {
  const source = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    mode: source.mode === "line" ? "line" : "candles",
    interval: typeof source.interval === "number" && INTERVALS.includes(source.interval) ? source.interval : null,
    indicators: readIndicators(source.indicators),
  };
}

/** A line a trader drew on the chart: a price level, or a line between two points in time and price. */
export type Drawing =
  | { kind: "level"; price: number }
  | { kind: "trend"; t1: number; p1: number; t2: number; p2: number };

export type DrawTool = "level" | "trend" | null;

/** No market keeps more drawings than this: the oldest goes. */
export const MAX_DRAWINGS = 20;

function readDrawing(raw: unknown): Drawing | null {
  if (!raw || typeof raw !== "object") return null;
  const d = raw as Record<string, unknown>;
  const finite = (...keys: string[]) => keys.every((k) => typeof d[k] === "number" && Number.isFinite(d[k]));
  if (d.kind === "level" && finite("price")) return { kind: "level", price: d.price as number };
  if (d.kind === "trend" && finite("t1", "p1", "t2", "p2")) {
    return { kind: "trend", t1: d.t1 as number, p1: d.p1 as number, t2: d.t2 as number, p2: d.p2 as number };
  }
  return null;
}

/** Drawings read back from storage, per market. Anything malformed is dropped. */
export function readDrawings(raw: unknown): Record<string, Drawing[]> {
  const out: Record<string, Drawing[]> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [feed, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue;
    const drawings = list.map(readDrawing).filter((d): d is Drawing => d !== null);
    if (drawings.length > 0) out[feed] = drawings.slice(-MAX_DRAWINGS);
  }
  return out;
}
