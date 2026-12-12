import { useState } from "react";

import type { Position } from "../api/types";
import { clock, countdown, durationLabel, expiryFor } from "../lib/grid";
import { formatPrice, mulBps, parseAmount, toBig, usd, usdShort } from "../lib/money";
import { useAppState, useLive, useNow, usePhone, useStore } from "../store/react";
import { isFinal } from "../store/store";
import { Chart } from "./Chart";
import { candles, candleSeconds } from "./chart-draw";
import {
  Coin,
  IconArrowDown,
  IconArrowUp,
  IconBolt,
  IconCandles,
  IconChevron,
  IconClock,
  IconDown,
  IconLine,
  IconMinus,
  IconPlus,
  IconUp,
  Spinner,
} from "./icons";

const STAKE_STEPS = [1, 2, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000].map((n) => BigInt(n) * 1_000_000n);

function stepStake(stake: bigint, up: boolean): bigint {
  if (up) return STAKE_STEPS.find((s) => s > stake) ?? stake;
  return [...STAKE_STEPS].reverse().find((s) => s < stake) ?? stake;
}

/** The trade screen: chart, ticket, open trades. */
export function TradeScreen() {
  const phone = usePhone();
  const [mode, setMode] = useState<"candles" | "line">("candles");
  const [showPositions, setShowPositions] = useState(true);
  if (phone) {
    return (
      <div className="ptrade">
        <div className="chart-pane">
          <Chart mode={mode} compact />
          <ChartTools mode={mode} setMode={setMode} />
        </div>
        <PhoneTicket />
      </div>
    );
  }
  return (
    <div className="trade">
      <div className="trade-main">
        <div className="chart-pane dots">
          <ChartHead />
          <Chart mode={mode} compact={false} />
          <ChartTools mode={mode} setMode={setMode} />
        </div>
        <PositionsPanel open={showPositions} toggle={() => setShowPositions((v) => !v)} />
      </div>
      <Ticket />
    </div>
  );
}

function ChartHead() {
  const store = useStore();
  const { feed, duration, config } = useAppState();
  useLive(2);
  const info = store.feedOf(feed);
  if (!config || !info) return null;
  const points = store.live.history.get(feed) ?? [];
  const price = store.live.prices.get(feed)?.price;
  const first = points[0]?.[1];
  const change = price !== undefined && first ? ((price - first) / first) * 100 : null;
  const bars = candles(points, candleSeconds(duration), store.now() - 60_000);
  const bar = bars[bars.length - 1];
  const fmt = (p: number) => formatPrice(p, info.decimals);
  return (
    <div className="chart-head">
      <button className="market" onClick={() => store.open({ kind: "markets" })}>
        <Coin symbol={feed} size={30} />
        <span className="market-text">
          <span className="market-name">
            {feed} <IconChevron size={16} stroke={2} />
          </span>
          <span className="market-sub">{durationLabel(duration)} option</span>
        </span>
      </button>
      {change !== null ? (
        <span className="pill">
          <span className={change >= 0 ? "up" : "down"}>
            {change >= 0 ? "+" : ""}
            {change.toFixed(2)}%
          </span>{" "}
          last 30 min
        </span>
      ) : null}
      {bar ? (
        <span className="ohlc">
          O <b>{fmt(bar.o)}</b> H <b>{fmt(bar.h)}</b> L <b>{fmt(bar.l)}</b> C <b>{fmt(bar.c)}</b>
          <span className="ma"> MA 9</span>
        </span>
      ) : null}
    </div>
  );
}

function ChartTools({ mode, setMode }: { mode: "candles" | "line"; setMode: (m: "candles" | "line") => void }) {
  const { duration } = useAppState();
  return (
    <div className="chart-tools">
      <button className={`tool${mode === "candles" ? " tool-on" : ""}`} onClick={() => setMode("candles")} aria-label="Candles" title="Candles">
        <IconCandles size={18} />
      </button>
      <button className={`tool${mode === "line" ? " tool-on" : ""}`} onClick={() => setMode("line")} aria-label="Line" title="Line">
        <IconLine size={18} />
      </button>
      <span className="tool tool-label" title="Candle size">
        {candleSeconds(duration)}s
      </span>
    </div>
  );
}

/** What the ticket needs, worked out once for the desktop and the phone layout. */
function useTicket() {
  const store = useStore();
  const state = useAppState();
  const now = useNow(500);
  const { config, feed, duration, stake } = state;
  const info = store.feedOf(feed);
  const slot = config?.durations.find((d) => d.seconds === duration) ?? { seconds: duration, cutoff: 45 };
  const payoutBps = info?.payoutBps ?? 0;
  const profit = mulBps(stake, payoutBps);
  const active = store.oneTapActive();
  const ready = store.tradingKey() !== null;
  const durations = config?.durations ?? [];
  const index = durations.findIndex((d) => d.seconds === duration);
  return {
    store,
    state,
    info,
    profit,
    percent: Math.round(payoutBps / 100),
    expiry: expiryFor(now, slot.seconds, slot.cutoff),
    active,
    ready,
    spendable: store.spendable(),
    blocker: store.blocker(),
    maxStake: toBig(config?.params.maxStake),
    nextDuration: () => {
      const next = durations[(index + 1) % Math.max(1, durations.length)];
      if (next) store.setDuration(next.seconds);
    },
    prevDuration: () => {
      const prev = durations[(index - 1 + durations.length) % Math.max(1, durations.length)];
      if (prev) store.setDuration(prev.seconds);
    },
    toggleOneTap: () => {
      if (!state.wallet) store.open({ kind: "connect" });
      else if (!ready) store.open({ kind: "onetap" });
      else store.setOneTapOn(!state.oneTapOn);
    },
  };
}

function StakeInput({ stake }: { stake: bigint }) {
  const store = useStore();
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      className="stake-input"
      inputMode="decimal"
      aria-label="Amount to invest, in tUSD"
      value={draft ?? usdShort(stake).slice(1)}
      onFocus={(e) => {
        setDraft(usdShort(stake).slice(1).replace(/,/g, ""));
        e.currentTarget.select();
      }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        const parsed = draft === null ? null : parseAmount(draft);
        if (parsed !== null && parsed > 0n) store.setStake(parsed);
        setDraft(null);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
      }}
    />
  );
}

function Ticket() {
  const t = useTicket();
  const { store, state } = t;
  return (
    <aside className="ticket">
      <div className="box">
        <div className="box-main">
          <span className="box-label">Invest</span>
          <span className="box-value">
            $ <StakeInput stake={state.stake} />
          </span>
        </div>
        <div className="box-steps">
          <button onClick={() => store.setStake(stepStake(state.stake, true))} aria-label="More">
            <IconPlus size={16} stroke={2} />
          </button>
          <button onClick={() => store.setStake(stepStake(state.stake, false))} aria-label="Less">
            <IconMinus size={16} stroke={2} />
          </button>
        </div>
      </div>
      <div className="box">
        <div className="box-main">
          <span className="box-label">Expiration</span>
          <span className="box-value">
            <IconClock size={17} stroke={1.8} /> {clock(t.expiry)}
          </span>
        </div>
        <div className="box-steps">
          <button onClick={t.nextDuration} aria-label="Longer trade">
            <IconPlus size={16} stroke={2} />
          </button>
          <button onClick={t.prevDuration} aria-label="Shorter trade">
            <IconMinus size={16} stroke={2} />
          </button>
        </div>
      </div>
      <div className="durations" role="group" aria-label="How long the trade lasts">
        {(state.config?.durations ?? []).map((d) => (
          <button key={d.seconds} className={`dur${d.seconds === state.duration ? " dur-on" : ""}`} onClick={() => store.setDuration(d.seconds)}>
            {durationLabel(d.seconds)}
          </button>
        ))}
      </div>

      <div className="profit">
        <div className="profit-label">Profit</div>
        <div className="profit-pct">
          +{t.percent}
          <span>%</span>
        </div>
        <div className="profit-amt">{usd(t.profit, { signed: true })}</div>
        <div className="profit-note">
          Paid by the Tick House vault
          <br />
          max {usd(t.maxStake, { cents: false })} a trade
        </div>
      </div>

      <button className="side side-up hl" onClick={() => store.tap("higher")}>
        <IconUp size={30} stroke={2.2} />
        <span>Higher</span>
      </button>
      <button className="side side-down hl" onClick={() => store.tap("lower")}>
        <IconDown size={30} stroke={2.2} />
        <span>Lower</span>
      </button>

      <button className={`onetap${t.active ? " onetap-on" : ""}`} onClick={t.toggleOneTap}>
        <IconBolt size={15} stroke={2} /> {t.active ? "One tap on" : "One tap off"}
      </button>
      <p className="ticket-hint">
        {t.active
          ? "Entry locks at the price you tap. Tap again any time."
          : t.ready
            ? "Every trade asks your wallet."
            : "Turn on one tap to trade without a wallet popup."}
      </p>
      {state.wallet ? (
        <p className={`ticket-funds${t.blocker ? " ticket-funds-low" : ""}`}>
          {t.active ? "Trading account" : "Wallet"} {usd(t.spendable)}
        </p>
      ) : null}
    </aside>
  );
}

function PhoneTicket() {
  const t = useTicket();
  const { store, state } = t;
  return (
    <div className="pticket">
      <div className="pticket-row">
        <div className="pbox">
          <button onClick={() => store.setStake(stepStake(state.stake, false))} aria-label="Less">
            <IconMinus size={18} stroke={2} />
          </button>
          <div className="pbox-main">
            <span className="box-label">Invest</span>
            <span className="box-value">
              $<StakeInput stake={state.stake} />
            </span>
          </div>
          <button onClick={() => store.setStake(stepStake(state.stake, true))} aria-label="More">
            <IconPlus size={18} stroke={2} />
          </button>
        </div>
        <div className="pbox">
          <button onClick={t.prevDuration} aria-label="Shorter trade">
            <IconMinus size={18} stroke={2} />
          </button>
          <div className="pbox-main">
            <span className="box-label">Expiration · {durationLabel(state.duration)}</span>
            <span className="box-value">
              <IconClock size={15} stroke={1.8} /> {clock(t.expiry)}
            </span>
          </div>
          <button onClick={t.nextDuration} aria-label="Longer trade">
            <IconPlus size={18} stroke={2} />
          </button>
        </div>
      </div>
      <div className="pprofit">
        <span className="profit-label">Profit</span>
        <span className="pprofit-pct">+{t.percent}%</span>
        <span className="pprofit-amt">{usd(t.profit, { signed: true })}</span>
      </div>
      <div className="pticket-row">
        <button className="pside side-up hl" onClick={() => store.tap("higher")}>
          <IconUp size={24} stroke={2.2} /> Higher
        </button>
        <button className="pside side-down hl" onClick={() => store.tap("lower")}>
          <IconDown size={24} stroke={2.2} /> Lower
        </button>
      </div>
      <button className={`ponetap${t.active ? " onetap-on" : ""}`} onClick={t.toggleOneTap}>
        <IconBolt size={14} stroke={2} />
        {t.active ? (
          <span>
            <b>One tap on.</b> Entry locks at the price you tap
          </span>
        ) : (
          <span>
            <b>One tap off.</b> {t.ready ? "Every trade asks your wallet" : "Turn it on to skip the wallet popup"}
          </span>
        )}
      </button>
    </div>
  );
}

/** One open trade as numbers for a table row or a list item. */
export function usePositionRow(p: Position): {
  name: string;
  winning: boolean;
  /** The price is exactly the entry price: as it stands, the stake comes back. */
  level: boolean;
  current: string;
  open: string;
  left: string;
  pnl: string;
  pending: boolean;
} {
  const store = useStore();
  const now = store.now();
  const decimals = store.feedOf(p.feed)?.decimals ?? 2;
  const price = store.live.prices.get(p.feed)?.price;
  const level = price !== undefined && price === p.strike;
  const winning = price === undefined ? true : p.side === "higher" ? price > p.strike : price < p.strike;
  return {
    name: p.feed,
    winning,
    level,
    current: price === undefined ? "–" : formatPrice(price, decimals),
    open: formatPrice(p.strike, decimals),
    left: p.state === "settling" || now >= p.expiry ? "Settling" : countdown(p.expiry - now),
    pnl: level ? usd(0n) : winning ? usd(toBig(p.reserve), { signed: true }) : usd(-toBig(p.stake)),
    pending: p.state === "sending",
  };
}

function PositionRow({ p }: { p: Position }) {
  const store = useStore();
  const row = usePositionRow(p);
  return (
    <tr onClick={() => store.open({ kind: "receipt", id: p.id })} className="q">
      <td>
        <span className="asset">
          <Coin symbol={p.feed} size={22} />
          <b>{row.name}</b>
          {row.pending ? (
            <span className="tag tag-pend">
              <Spinner size={11} /> Sending
            </span>
          ) : null}
        </span>
      </td>
      <td>
        <span className={p.side === "higher" ? "dir up" : "dir down"}>
          {p.side === "higher" ? <IconArrowUp size={15} stroke={2.2} /> : <IconArrowDown size={15} stroke={2.2} />}
          {p.side === "higher" ? "Higher" : "Lower"}
        </span>
      </td>
      <td className="num">{usd(p.stake)}</td>
      <td className="num">{row.open}</td>
      <td className="num">{row.current}</td>
      <td className="num">{row.left}</td>
      <td className={`num ${row.level ? "" : row.winning ? "up" : "down"}`}>{row.pnl}</td>
    </tr>
  );
}

function PositionsPanel({ open, toggle }: { open: boolean; toggle: () => void }) {
  const { positions, inFlight, wallet } = useAppState();
  useLive(2);
  useNow(1000);
  const sending = positions.filter((p) => p.state === "sending").length + inFlight;
  return (
    <section className={`positions${open ? "" : " positions-closed"}`}>
      <div className="positions-head">
        <h2>Total portfolio</h2>
        {sending > 0 ? (
          <span className="tag tag-pend">
            <Spinner size={11} /> {sending} sending
          </span>
        ) : null}
        <button className="link" onClick={toggle}>
          {open ? "Hide positions" : `Show positions${positions.length ? ` (${positions.length})` : ""}`} <IconChevron size={15} stroke={2} />
        </button>
      </div>
      {open ? (
        <div className="positions-scroll">
          <table className="pos">
            <thead>
              <tr>
                <th>Asset</th>
                <th>Direction</th>
                <th className="num">Amount</th>
                <th className="num">Open price</th>
                <th className="num">Current price</th>
                <th className="num">Expires in</th>
                <th className="num">Profit</th>
              </tr>
            </thead>
            <tbody>
              {positions.map((p) => (
                <PositionRow key={p.id} p={p} />
              ))}
              {positions.length === 0 ? (
                <tr className="empty">
                  <td colSpan={7}>
                    {wallet ? "No open trades. Tap Higher or Lower to place one." : "Connect a wallet to place a trade."}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

/** Open trades as a list: the phone's positions sheet. */
export function PositionList({ positions }: { positions: Position[] }) {
  useLive(2);
  useNow(1000);
  if (positions.length === 0) return <p className="muted pad">No open trades.</p>;
  return (
    <ul className="plist">
      {positions.map((p) => (
        <PositionItem key={p.id} p={p} />
      ))}
    </ul>
  );
}

function PositionItem({ p }: { p: Position }) {
  const store = useStore();
  const row = usePositionRow(p);
  return (
    <li>
      <button className="pitem q" onClick={() => store.open({ kind: "receipt", id: p.id })}>
        <Coin symbol={p.feed} size={28} />
        <span className="pitem-main">
          <b>
            {p.feed}{" "}
            <span className={p.side === "higher" ? "up" : "down"}>{p.side === "higher" ? "Higher" : "Lower"}</span>
          </b>
          <span className="muted">
            {usd(p.stake)} at {row.open}
            {row.pending ? ", sending" : ""}
          </span>
        </span>
        <span className="pitem-end">
          <b className={row.level ? "" : row.winning ? "up" : "down"}>{row.pnl}</b>
          <span className="muted">{row.left}</span>
        </span>
      </button>
    </li>
  );
}

/** How a finished trade reads: word, amount and tone. */
export function outcome(p: Position): { word: string; amount: string; tone: "up" | "down" | "flat" } {
  const stake = toBig(p.stake);
  switch (p.state) {
    case "won":
      return { word: "Won", amount: usd(toBig(p.reserve), { signed: true }), tone: "up" };
    case "lost":
      return { word: "Lost", amount: usd(-stake), tone: "down" };
    case "tie":
      return { word: "Tie, stake returned", amount: usd(0n), tone: "flat" };
    case "refunded":
      return { word: "Refunded", amount: usd(0n), tone: "flat" };
    case "failed":
      return { word: "Not placed", amount: usd(0n), tone: "flat" };
    case "sending":
      return { word: "Sending", amount: usd(stake), tone: "flat" };
    case "settling":
      return { word: "Settling", amount: usd(stake), tone: "flat" };
    default:
      return { word: "Open", amount: usd(stake), tone: "flat" };
  }
}

/** Finished trades as a list: what the phone shows where the desktop has a table. */
export function ClosedList({ positions }: { positions: Position[] }) {
  const store = useStore();
  return (
    <ul className="plist">
      {positions.map((p) => {
        const result = outcome(p);
        return (
          <li key={p.id}>
            <button className="pitem q" onClick={() => store.open({ kind: "receipt", id: p.id })}>
              <Coin symbol={p.feed} size={28} />
              <span className="pitem-main">
                <b>
                  {p.feed} <span className={p.side === "higher" ? "up" : "down"}>{p.side === "higher" ? "Higher" : "Lower"}</span>
                </b>
                <span className="muted">
                  {usd(p.stake)}, closed {clock(p.expiry)}
                </span>
              </span>
              <span className="pitem-end">
                <b className={result.tone}>{result.tone === "flat" ? result.word : result.amount}</b>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function HistoryTable({ closed }: { closed: Position[] }) {
  const store = useStore();
  const done = closed.filter((p) => isFinal(p.state));
  if (done.length === 0) return <p className="muted pad">Finished trades appear here.</p>;
  return (
    <div className="positions-scroll">
      <table className="pos">
        <thead>
          <tr>
            <th>Asset</th>
            <th>Direction</th>
            <th className="num">Amount</th>
            <th className="num">Open price</th>
            <th className="num">Close price</th>
            <th className="num">Closed</th>
            <th className="num">Result</th>
          </tr>
        </thead>
        <tbody>
          {done.map((p) => {
            const decimals = store.feedOf(p.feed)?.decimals ?? 2;
            const result = outcome(p);
            return (
              <tr key={p.id} className="q" onClick={() => store.open({ kind: "receipt", id: p.id })}>
                <td>
                  <span className="asset">
                    <Coin symbol={p.feed} size={22} />
                    <b>{p.feed}</b>
                  </span>
                </td>
                <td>
                  <span className={p.side === "higher" ? "dir up" : "dir down"}>
                    {p.side === "higher" ? <IconArrowUp size={15} stroke={2.2} /> : <IconArrowDown size={15} stroke={2.2} />}
                    {p.side === "higher" ? "Higher" : "Lower"}
                  </span>
                </td>
                <td className="num">{usd(p.stake)}</td>
                <td className="num">{formatPrice(p.strike, decimals)}</td>
                <td className="num">{p.closePrice === null ? "–" : formatPrice(p.closePrice, decimals)}</td>
                <td className="num">{clock(p.expiry)}</td>
                <td className={`num ${result.tone}`}>{result.tone === "flat" ? result.word : result.amount}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
