import type { Position, PricePoint } from "../api/types";
import { clock, countdown, countdownPadded } from "../lib/grid";
import { formatPrice, toBig, usd, usdShort } from "../lib/money";

// The trade chart, drawn on a canvas every frame: candles or a line, the
// current price, the purchase-time and expiry markers of the round a tap would
// join, and one entry line per open trade. A trade's line is dashed while its
// transaction is on the way ("Sending") and solid once it is in a block.

export type ChartModel = {
  now: number;
  points: PricePoint[];
  price: number | null;
  decimals: number;
  duration: number;
  cutoff: number;
  /** Expiry of the round a tap would join now. */
  expiry: number;
  positions: Position[];
  /** Trades that ended a moment ago, with when their result arrived. */
  results: { position: Position; at: number }[];
  /** When each position was first seen on chain. */
  landedAt: Map<string, number>;
  mode: "candles" | "line";
  compact: boolean;
};

export type ChartView = { t0: number; t1: number; p0: number; p1: number };
export type ChartHit = { x: number; y: number; w: number; h: number; ids: string[] };

const FONT = "Roboto, 'Helvetica Neue', Arial, sans-serif";
const GREEN = "#3BD16F";
const RED = "#FF6B5B";
const GREEN_DEEP = "#00852A";
const RED_DEEP = "#C13B2B";
const MUTED = "#8F95A3";
const SOFT = "#C9CDD6";

const CANDLE_SECONDS: Record<number, number> = { 180: 10, 300: 15, 900: 30 };

export function candleSeconds(duration: number): number {
  return CANDLE_SECONDS[duration] ?? Math.max(5, Math.round(duration / 18));
}

type Candle = { t: number; o: number; h: number; l: number; c: number };

export function candles(points: PricePoint[], seconds: number, from: number): Candle[] {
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

function niceStep(raw: number): number {
  if (!(raw > 0)) return 1;
  const power = Math.pow(10, Math.floor(Math.log10(raw)));
  const unit = raw / power;
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * power;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function target(m: ChartModel): ChartView {
  const past = Math.min(m.compact ? m.duration * 1.5 : m.duration * 2.6, 1700) * 1000;
  const t0 = m.now - past;
  let end = m.expiry;
  for (const p of m.positions) if (p.expiry > end) end = p.expiry;
  const t1 = end + (end - t0) * (m.compact ? 0.13 : 0.085);

  let lo = Infinity;
  let hi = -Infinity;
  for (const [t, p] of m.points) {
    if (t < t0) continue;
    if (p < lo) lo = p;
    if (p > hi) hi = p;
  }
  if (m.price !== null) {
    lo = Math.min(lo, m.price);
    hi = Math.max(hi, m.price);
  }
  for (const p of m.positions) {
    lo = Math.min(lo, p.strike);
    hi = Math.max(hi, p.strike);
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    lo = 0;
    hi = 1;
  }
  const middle = (lo + hi) / 2;
  const span = Math.max(hi - lo, Math.abs(middle) * 0.0012, 1e-9);
  return { t0, t1, p0: lo - span * 0.24, p1: hi + span * 0.3 };
}

function approach(from: ChartView | null, to: ChartView): ChartView {
  if (!from) return to;
  // Time follows the clock exactly; only a jump of the far edge (a new round)
  // and the price range are eased.
  const k = 0.16;
  const mix = (a: number, b: number) => (Math.abs(b - a) < 1e-12 ? b : a + (b - a) * k);
  return { t0: to.t0, t1: mix(from.t1, to.t1), p0: mix(from.p0, to.p0), p1: mix(from.p1, to.p1) };
}

type Chip = {
  x: number;
  y: number;
  w: number;
  ids: string[];
  winning: boolean;
  side: Position["side"];
  label: string;
  pending: boolean;
  fresh: boolean;
  settling: boolean;
  note: string;
};

/** Draw one frame. Returns the eased view, to pass in again, and what can be clicked. */
export function drawChart(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  m: ChartModel,
  previous: ChartView | null,
): { view: ChartView; hits: ChartHit[] } {
  const view = approach(previous, target(m));
  const hits: ChartHit[] = [];
  // The axis is as wide as the price tag needs: a 9-character price does not fit what 0.4521 does.
  ctx.font = `700 ${m.compact ? 12 : 14}px ${FONT}`;
  const widest = formatPrice(Math.max(Math.abs(view.p1), m.price ?? 0), m.decimals);
  const axisW = Math.max(m.compact ? 58 : 88, Math.ceil(ctx.measureText(widest).width) + 26);
  const top = m.compact ? 6 : 10;
  const bottom = m.compact ? 30 : 36;
  const plotW = Math.max(40, w - axisW);
  const plotH = Math.max(40, h - top - bottom);
  const x = (t: number) => ((t - view.t0) / (view.t1 - view.t0)) * plotW;
  const y = (p: number) => top + (1 - (p - view.p0) / (view.p1 - view.p0)) * plotH;
  const small = m.compact ? 11 : 12;

  ctx.clearRect(0, 0, w, h);
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";

  // Price grid and axis labels.
  const step = niceStep((view.p1 - view.p0) / (m.compact ? 4 : 6));
  ctx.font = `400 ${small}px ${FONT}`;
  ctx.textAlign = "right";
  for (let p = Math.ceil(view.p0 / step) * step; p < view.p1; p += step) {
    const py = Math.round(y(p)) + 0.5;
    if (py < top + 8 || py > top + plotH - 4) continue;
    ctx.strokeStyle = "rgba(255,255,255,0.045)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, py);
    ctx.lineTo(plotW, py);
    ctx.stroke();
    ctx.fillStyle = SOFT;
    ctx.fillText(formatPrice(p, m.decimals), w - 8, py);
  }

  // Time grid and labels.
  const tickSeconds = m.duration <= 180 ? (m.compact ? 120 : 60) : m.duration <= 300 ? 120 : 300;
  ctx.textAlign = "center";
  for (let t = Math.ceil(view.t0 / (tickSeconds * 1000)) * tickSeconds * 1000; t < view.t1; t += tickSeconds * 1000) {
    const px = Math.round(x(t)) + 0.5;
    if (px < 24 || px > plotW - 24) continue;
    if (Math.abs(t - m.expiry) < tickSeconds * 400) continue;
    ctx.strokeStyle = "rgba(255,255,255,0.035)";
    ctx.beginPath();
    ctx.moveTo(px, top);
    ctx.lineTo(px, top + plotH);
    ctx.stroke();
    ctx.fillStyle = SOFT;
    ctx.fillText(clock(t), px, h - bottom / 2 + 2);
  }

  // Price history.
  const price = m.price;
  if (m.mode === "candles") {
    const size = candleSeconds(m.duration);
    const bars = candles(m.points, size, view.t0);
    const bw = Math.max(2, (x(size * 1000) - x(0)) * 0.68);
    for (const bar of bars) {
      const cx = x(bar.t + size * 500);
      if (cx < -bw) continue;
      const up = bar.c >= bar.o;
      ctx.strokeStyle = up ? GREEN : RED;
      ctx.fillStyle = up ? GREEN : RED;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(cx) + 0.5, y(bar.h));
      ctx.lineTo(Math.round(cx) + 0.5, y(bar.l));
      ctx.stroke();
      const yo = y(bar.o);
      const yc = y(bar.c);
      ctx.fillRect(cx - bw / 2, Math.min(yo, yc), bw, Math.max(1, Math.abs(yc - yo)));
    }
    // Moving average of the last nine closes.
    ctx.strokeStyle = "#F2C94C";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    let started = false;
    for (let i = 8; i < bars.length; i++) {
      let sum = 0;
      for (let j = i - 8; j <= i; j++) sum += bars[j]!.c;
      const px = x(bars[i]!.t + size * 500);
      const py = y(sum / 9);
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else ctx.lineTo(px, py);
    }
    ctx.stroke();
  } else {
    ctx.beginPath();
    let first: number | null = null;
    let lastX = 0;
    for (const [t, p] of m.points) {
      if (t < view.t0 - 2000) continue;
      const px = x(t);
      if (first === null) {
        first = px;
        ctx.moveTo(px, y(p));
      } else ctx.lineTo(px, y(p));
      lastX = px;
    }
    if (first !== null && price !== null) {
      ctx.lineTo(x(m.now), y(price));
      lastX = x(m.now);
      ctx.strokeStyle = "#E9EBEF";
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.lineTo(lastX, top + plotH);
      ctx.lineTo(first, top + plotH);
      ctx.closePath();
      const fill = ctx.createLinearGradient(0, top, 0, top + plotH);
      fill.addColorStop(0, "rgba(233,235,239,0.16)");
      fill.addColorStop(1, "rgba(233,235,239,0)");
      ctx.fillStyle = fill;
      ctx.fill();
    }
  }

  // Purchase time: buying into this round closes here.
  const buyX = Math.round(x(m.expiry - m.cutoff * 1000)) + 0.5;
  const expX = Math.round(x(m.expiry)) + 0.5;
  ctx.strokeStyle = "#FFFFFF";
  ctx.lineWidth = 1.5;
  ctx.setLineDash([2, 3]);
  ctx.beginPath();
  ctx.moveTo(buyX, 0);
  ctx.lineTo(buyX, top + plotH + 2);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = "#FFFFFF";
  ctx.beginPath();
  ctx.arc(buyX, top + plotH + 6, 10, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#1F2431";
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(buyX, top + plotH + 7, 5, 0, Math.PI * 2);
  ctx.moveTo(buyX, top + plotH + 4.5);
  ctx.lineTo(buyX, top + plotH + 7);
  ctx.lineTo(buyX + 2, top + plotH + 8.2);
  ctx.moveTo(buyX - 1.6, top + plotH + 0.8);
  ctx.lineTo(buyX + 1.6, top + plotH + 0.8);
  ctx.stroke();

  ctx.textAlign = "right";
  ctx.fillStyle = "#FFFFFF";
  const left = m.expiry - m.cutoff * 1000 - m.now;
  ctx.font = `300 ${m.compact ? 20 : 26}px ${FONT}`;
  const timer = countdownPadded(left);
  const timerW = ctx.measureText(timer).width;
  ctx.fillText(timer, buyX - 9, top + (m.compact ? 16 : 20));
  ctx.font = `700 ${m.compact ? 9 : 10}px ${FONT}`;
  ctx.fillText("Purchase", buyX - 15 - timerW, top + (m.compact ? 11 : 14));
  ctx.fillText("time", buyX - 15 - timerW, top + (m.compact ? 21 : 26));

  // Expiry of the round.
  ctx.strokeStyle = "#E0483A";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(expX, 0);
  ctx.lineTo(expX, top + plotH + 2);
  ctx.stroke();
  ctx.fillStyle = "#E0483A";
  ctx.beginPath();
  ctx.arc(expX, top + plotH + 6, 10, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#FFFFFF";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(expX - 3, top + plotH + 11);
  ctx.lineTo(expX - 3, top + plotH + 1.5);
  ctx.lineTo(expX + 4, top + plotH + 1.5);
  ctx.lineTo(expX + 4, top + plotH + 6.5);
  ctx.lineTo(expX - 3, top + plotH + 6.5);
  ctx.stroke();
  ctx.font = `700 ${m.compact ? 10 : 11}px ${FONT}`;
  ctx.textAlign = "center";
  const leftToExpiry = countdown(m.expiry - m.now);
  const chipW = ctx.measureText(leftToExpiry).width + 12;
  ctx.fillStyle = "#E0483A";
  roundRect(ctx, expX - chipW / 2, top + plotH - 26, chipW, 17, 3);
  ctx.fill();
  ctx.fillStyle = "#FFFFFF";
  ctx.fillText(leftToExpiry, expX, top + plotH - 17);
  ctx.font = `400 ${small}px ${FONT}`;
  ctx.fillStyle = SOFT;
  ctx.fillText(clock(m.expiry), expX, h - 6);

  // Current price: a line across, a dot at now.
  if (price !== null) {
    const py = Math.round(y(price)) + 0.5;
    ctx.strokeStyle = "rgba(255,255,255,0.55)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, py);
    ctx.lineTo(plotW, py);
    ctx.stroke();
    const nx = x(m.now);
    const pulse = (m.now % 1400) / 1400;
    ctx.fillStyle = `rgba(59,209,111,${0.35 * (1 - pulse)})`;
    ctx.beginPath();
    ctx.arc(nx, py, 4 + pulse * 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = GREEN;
    ctx.beginPath();
    ctx.arc(nx, py, 3.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Entry lines, one per open trade.
  const groups = new Map<string, Position[]>();
  for (const p of m.positions) {
    const pending = p.state === "sending";
    const winning = price === null ? true : p.side === "higher" ? price > p.strike : price < p.strike;
    const color = winning ? GREEN : RED;
    const py = Math.round(y(p.strike)) + 0.5;
    const x0 = x(p.openedAt);
    const x1 = x(p.expiry);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.setLineDash(pending ? [6, 4] : []);
    ctx.beginPath();
    ctx.moveTo(x0, py);
    ctx.lineTo(x1, py);
    ctx.stroke();
    ctx.setLineDash([]);
    if (!pending) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x1, py, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
    const key = `${p.side}|${p.expiry}|${pending ? "s" : p.state === "settling" ? "x" : "o"}`;
    const list = groups.get(key);
    if (list) list.push(p);
    else groups.set(key, [p]);
  }

  // One chip per side, round and state: `$75 ×3`.
  ctx.font = `700 ${m.compact ? 12 : 13}px ${FONT}`;
  const chips: Chip[] = [];
  for (const list of groups.values()) {
    const latest = list[list.length - 1]!;
    const first = list[0]!;
    let total = 0n;
    for (const p of list) total += toBig(p.stake);
    const pending = latest.state === "sending";
    const fresh = !pending && list.some((p) => m.now - (m.landedAt.get(p.id) ?? 0) < 3500);
    const label = `${usdShort(total)}${list.length > 1 ? ` ×${list.length}` : ""}`;
    const winning = price === null ? true : latest.side === "higher" ? price > latest.strike : price < latest.strike;
    const icon = pending || fresh || latest.state === "settling" ? 17 : 0;
    chips.push({
      x: Math.max(4, x(first.openedAt) - 6),
      y: y(latest.strike),
      w: ctx.measureText(label).width + 30 + icon,
      ids: list.map((p) => p.id),
      winning,
      side: latest.side,
      label,
      pending,
      fresh,
      settling: latest.state === "settling",
      note: pending
        ? list.length > 1
          ? `${list.length} sending`
          : "Sending"
        : latest.state === "settling"
          ? "Settling"
          : fresh
            ? "On chain"
            : "",
    });
  }
  chips.sort((a, b) => a.y - b.y);
  const placed: Chip[] = [];
  for (const chip of chips) {
    // Chips at close prices sit side by side instead of on top of each other.
    let right = Math.max(chip.x, chip.w + 4);
    for (const other of placed) {
      if (Math.abs(other.y - chip.y) < 25 && right > other.x - other.w - 6 && right - chip.w < other.x + 6) {
        right = Math.max(chip.w + 4, other.x - other.w - 6);
      }
    }
    chip.x = right;
    placed.push(chip);
    const cx = chip.x - chip.w;
    const cy = chip.y - 11;
    ctx.fillStyle = chip.winning ? GREEN_DEEP : RED_DEEP;
    roundRect(ctx, cx, cy, chip.w, 22, 3);
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.18)";
    ctx.lineWidth = 1;
    ctx.stroke();
    // Arrow: the side of the trade.
    ctx.strokeStyle = "#FFFFFF";
    ctx.lineWidth = 1.8;
    const ax = cx + 11;
    const dir = chip.side === "higher" ? -1 : 1;
    ctx.beginPath();
    ctx.moveTo(ax, chip.y - dir * 5);
    ctx.lineTo(ax, chip.y + dir * 5);
    ctx.moveTo(ax - 4, chip.y + dir * 1);
    ctx.lineTo(ax, chip.y + dir * 5);
    ctx.lineTo(ax + 4, chip.y + dir * 1);
    ctx.stroke();
    ctx.fillStyle = "#FFFFFF";
    ctx.textAlign = "left";
    ctx.fillText(chip.label, cx + 21, chip.y + 0.5);
    const ix = cx + chip.w - 13;
    if (chip.pending || chip.settling) {
      const turn = ((m.now % 900) / 900) * Math.PI * 2;
      ctx.strokeStyle = "rgba(255,255,255,0.35)";
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(ix, chip.y, 5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = "#FFFFFF";
      ctx.beginPath();
      ctx.arc(ix, chip.y, 5, turn, turn + Math.PI * 0.6);
      ctx.stroke();
    } else if (chip.fresh) {
      ctx.strokeStyle = "#FFFFFF";
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(ix - 4.5, chip.y + 0.5);
      ctx.lineTo(ix - 1, chip.y + 4);
      ctx.lineTo(ix + 5, chip.y - 3.5);
      ctx.stroke();
    }
    if (chip.note) {
      ctx.font = `500 ${m.compact ? 10 : 11}px ${FONT}`;
      ctx.fillStyle = chip.pending || chip.settling ? "#E9EBEF" : GREEN;
      const noteX = Math.min(chip.x + 12, plotW - 70);
      const noteY = chip.y + 15;
      const noteW = ctx.measureText(chip.note).width + 10;
      ctx.save();
      ctx.fillStyle = "rgba(31,36,49,0.82)";
      roundRect(ctx, noteX - 5, noteY - 8, noteW, 16, 3);
      ctx.fill();
      ctx.restore();
      ctx.fillText(chip.note, noteX, noteY + 0.5);
      ctx.font = `700 ${m.compact ? 12 : 13}px ${FONT}`;
    }
    hits.push({ x: cx, y: cy, w: chip.w, h: 22, ids: chip.ids });
  }

  // Results of the trades that just ended, rising off their closing price.
  for (const { position: p, at } of m.results) {
    const age = m.now - at;
    if (age < 0 || age > 6000) continue;
    const won = p.state === "won";
    const lost = p.state === "lost";
    const text = won ? usd(toBig(p.reserve), { signed: true }) : lost ? usd(-toBig(p.stake)) : `${usd(p.stake)} back`;
    const px = Math.min(x(p.expiry), plotW - 60);
    const py = y(p.closePrice ?? p.strike) - 18 - Math.min(26, age / 60);
    ctx.globalAlpha = age > 4800 ? Math.max(0, 1 - (age - 4800) / 1200) : 1;
    ctx.font = `700 ${m.compact ? 13 : 15}px ${FONT}`;
    const tw = ctx.measureText(text).width + 18;
    ctx.fillStyle = won ? GREEN_DEEP : lost ? RED_DEEP : "#3A4152";
    roundRect(ctx, px - tw / 2, py - 13, tw, 26, 4);
    ctx.fill();
    ctx.fillStyle = "#FFFFFF";
    ctx.textAlign = "center";
    ctx.fillText(text, px, py + 0.5);
    ctx.globalAlpha = 1;
  }

  // The current price, on the axis.
  if (price !== null) {
    const py = y(price);
    const text = formatPrice(price, m.decimals);
    ctx.font = `500 ${m.compact ? 12 : 14}px ${FONT}`;
    const tagX = plotW + 2;
    const tagW = axisW - 6;
    ctx.fillStyle = "#E9EBEF";
    ctx.beginPath();
    ctx.moveTo(tagX, py);
    ctx.lineTo(tagX + 9, py - 12);
    ctx.lineTo(tagX + tagW - 3, py - 12);
    ctx.arcTo(tagX + tagW, py - 12, tagX + tagW, py - 9, 3);
    ctx.lineTo(tagX + tagW, py + 9);
    ctx.arcTo(tagX + tagW, py + 12, tagX + tagW - 3, py + 12, 3);
    ctx.lineTo(tagX + 9, py + 12);
    ctx.closePath();
    ctx.fill();
    // The last two digits move the most: they are set apart, as on the design.
    const head = text.slice(0, -2);
    const tail = text.slice(-2);
    ctx.textAlign = "left";
    const headW = ctx.measureText(head).width;
    const total = headW + ctx.measureText(tail).width;
    const start = tagX + 9 + Math.max(2, (tagW - 12 - total) / 2);
    ctx.fillStyle = "#1F2431";
    ctx.fillText(head, start, py + 0.5);
    ctx.font = `700 ${m.compact ? 12 : 14}px ${FONT}`;
    ctx.fillStyle = "#D9463A";
    ctx.fillText(tail, start + headW, py + 0.5);
  }

  if (m.points.length === 0 && price === null) {
    ctx.font = `400 13px ${FONT}`;
    ctx.fillStyle = MUTED;
    ctx.textAlign = "center";
    ctx.fillText("Waiting for prices", plotW / 2, top + plotH / 2);
  }

  return { view, hits };
}
