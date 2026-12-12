import { useState } from "react";

import { dayTime, durationLabel } from "../lib/grid";
import { ada, exactAmount, formatPrice, formatUnits, parseAmount, toBig, usd } from "../lib/money";
import { useAppState, useLive, useNow, usePhone, useStore } from "../store/react";
import { depositSources } from "../store/store";
import { AmountField, blockWait, CopyText, ErrorNote, FaucetButton, TxLink, useAction, Working } from "./common";
import { Coin, IconBolt, IconCheck, IconDown, IconUp, Logo, Wordmark } from "./icons";
import { WalletChoices } from "./Sheets";
import { ClosedList, HistoryTable } from "./Trade";

function sparkPath(points: [number, number][], width: number, height: number): string {
  if (points.length < 2) return "";
  const step = Math.max(1, Math.floor(points.length / 60));
  const sample = points.filter((_, i) => i % step === 0 || i === points.length - 1);
  let lo = Infinity;
  let hi = -Infinity;
  for (const [, p] of sample) {
    if (p < lo) lo = p;
    if (p > hi) hi = p;
  }
  const span = hi - lo || 1;
  return sample
    .map(([, p], i) => `${i === 0 ? "M" : "L"}${((i / (sample.length - 1)) * width).toFixed(1)} ${(height - ((p - lo) / span) * height).toFixed(1)}`)
    .join(" ");
}

export function Spark({ feed, width = 44, height = 22 }: { feed: string; width?: number; height?: number }) {
  const store = useStore();
  const points = store.recent(feed);
  const first = points[0]?.[1] ?? 0;
  const last = points[points.length - 1]?.[1] ?? 0;
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" style={{ display: "block", flex: "none" }}>
      <path d={sparkPath(points, width, height)} fill="none" stroke={last >= first ? "#3BD16F" : "#FF6B5B"} strokeWidth="1.5" />
    </svg>
  );
}

// ------------------------------------------------------------------ welcome

export function Welcome() {
  const store = useStore();
  const { config, vault, sim } = useAppState();
  useLive(2);
  const [connecting, setConnecting] = useState(false);
  if (!config) return null;
  const top = Math.max(...config.feeds.map((f) => f.payoutBps), 0);
  const shortest = Math.min(...config.durations.map((d) => d.seconds));
  const hero = config.feeds[0];
  const heroPrice = hero ? store.live.prices.get(hero.id)?.price : undefined;
  const network = config.network === "devnet" ? "a local devnet" : `Cardano ${config.network[0]?.toUpperCase()}${config.network.slice(1)}`;

  return (
    <div className="welcome dots">
      <header className="welcome-bar">
        <span className="brand">
          <Logo size={28} /> <Wordmark />
        </span>
        <button className="btn btn-outline" onClick={() => setConnecting(true)}>
          Connect wallet
        </button>
      </header>
      <main className="welcome-main">
        <section className="welcome-copy">
          <h1>Trade the next {durationLabel(shortest).replace(" min", " minutes")}.</h1>
          <p>
            {sim
              ? "Higher or lower on crypto, in test dollars. This is the built-in simulation: nothing is sent to a chain. With the service running, every trade is a Cardano transaction and winners are paid from an onchain vault."
              : `Higher or lower on crypto, in test dollars. Every trade is a transaction on ${network}, and winners are paid from an onchain vault.`}
          </p>
          {connecting ? (
            <div className="welcome-connect rise">
              <WalletChoices />
            </div>
          ) : (
            <div className="welcome-cta">
              <button className="btn btn-primary btn-big" onClick={() => setConnecting(true)}>
                Connect wallet
              </button>
              <button className="btn btn-ghost btn-big" onClick={() => store.enter()}>
                Look around first
              </button>
            </div>
          )}
          <dl className="welcome-stats">
            <div>
              <dt>{vault ? usd(vault.nav, { cents: false }) : "–"}</dt>
              <dd>in the vault</dd>
            </div>
            <div>
              <dt>{Math.round(top / 100)}%</dt>
              <dd>top payout</dd>
            </div>
            <div>
              <dt>{durationLabel(shortest)}</dt>
              <dd>shortest trade</dd>
            </div>
          </dl>
        </section>
        {hero ? (
          <section className="welcome-card" aria-label={`${hero.id} right now`}>
            <div className="welcome-card-head">
              <Coin symbol={hero.id} size={34} />
              <div>
                <b>{hero.id}</b>
                <span>{durationLabel(shortest)} trade</span>
              </div>
              <strong>{heroPrice === undefined ? "–" : formatPrice(heroPrice, hero.decimals)}</strong>
            </div>
            <div className="welcome-spark">
              <Spark feed={hero.id} width={360} height={120} />
            </div>
            <div className="welcome-sides">
              <div className="welcome-side side-up">
                <IconUp size={22} stroke={2.2} /> Higher
              </div>
              <div className="welcome-profit">
                <span>Profit</span>
                <b>+{Math.round(hero.payoutBps / 100)}%</b>
              </div>
              <div className="welcome-side side-down">
                <IconDown size={22} stroke={2.2} /> Lower
              </div>
            </div>
          </section>
        ) : null}
      </main>
      <footer className="welcome-ticker">
        {config.feeds.map((f) => {
          const price = store.live.prices.get(f.id)?.price;
          return (
            <span key={f.id}>
              <Coin symbol={f.id} size={20} />
              <b>{f.id}</b>
              {price === undefined ? "–" : formatPrice(price, f.decimals)}
              <Spark feed={f.id} />
            </span>
          );
        })}
      </footer>
    </div>
  );
}

/** Shown on a screen that needs a wallet when none is connected. */
function NeedWallet({ what }: { what: string }) {
  const store = useStore();
  return (
    <div className="page">
      <div className="card card-center">
        <h2>Connect a wallet</h2>
        <p className="muted">{what}</p>
        <button className="btn btn-primary" onClick={() => store.open({ kind: "connect" })}>
          Connect wallet
        </button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------- wallet

export function WalletScreen() {
  const store = useStore();
  const { wallet, balance, positions, vault, activity, config } = useAppState();
  if (!wallet) return <NeedWallet what="Your balances and your deposits live with your wallet." />;
  const walletTusd = toBig(balance?.wallet?.tusd);
  const accountTusd = toBig(balance?.account.tusd);
  const inTrades = positions.reduce((sum, p) => sum + toBig(p.stake), 0n);
  const inVault = toBig(vault?.yourValue);
  const total = walletTusd + accountTusd + inTrades + inVault;
  const lovelace = toBig(balance?.wallet?.lovelace);
  return (
    <div className="page">
      <div className="page-head">
        <h1>Wallet</h1>
        <CopyText text={wallet.address} label="your address" />
        <span className="page-actions">
          <button className="btn btn-green" onClick={() => store.open({ kind: "deposit" })}>
            Deposit
          </button>
          <button className="btn btn-ghost" onClick={() => store.open({ kind: "withdraw" })} disabled={accountTusd === 0n}>
            Withdraw
          </button>
        </span>
      </div>
      <div className="tiles">
        <div className="tile">
          <span>In your wallet</span>
          <b>{usd(walletTusd)}</b>
          <small>tUSD, plus {ada(lovelace)} for fees</small>
        </div>
        <div className="tile">
          <span>Trading account</span>
          <b>{usd(accountTusd)}</b>
          <small>{store.tradingKey() ? "One tap trades spend this" : "One tap is off"}</small>
        </div>
        <div className="tile">
          <span>In open trades</span>
          <b>{usd(inTrades)}</b>
          <small>
            {positions.length} open {positions.length === 1 ? "trade" : "trades"}
          </small>
        </div>
        <div className="tile">
          <span>In the vault</span>
          <b>{usd(inVault)}</b>
          <small>{formatUnits(toBig(vault?.yourShares), 6, 2, 2)} shares</small>
        </div>
        <div className="tile tile-total">
          <span>Total</span>
          <b>{usd(total)}</b>
          <small>tUSD is a test stablecoin with no value</small>
        </div>
      </div>
      {walletTusd === 0n && accountTusd === 0n ? (
        <div className="card">
          <h2>Get test funds</h2>
          <p className="muted">
            The faucet sends {usd(config?.faucet.tusd ?? "0", { cents: false })} of test tUSD to your wallet
            {config?.faucet.ada ? `, with ${ada(config.faucet.ada)} for network fees` : ""}. It is free and has no value.
          </p>
          <FaucetButton />
        </div>
      ) : null}
      <div className="card">
        <h2>Activity in this session</h2>
        {activity.length === 0 ? (
          <p className="muted">Deposits, withdrawals and vault moves you make here are listed with their transactions.</p>
        ) : (
          <div className="positions-scroll">
            <table className="pos">
              <thead>
                <tr>
                  <th>Type</th>
                  <th>Details</th>
                  <th className="num">Amount</th>
                  <th className="num">Time</th>
                  <th className="num">Transaction</th>
                </tr>
              </thead>
              <tbody>
                {activity.map((a) => (
                  <tr key={a.id}>
                    <td>
                      <b>{a.label}</b>
                    </td>
                    <td className="muted">{a.detail}</td>
                    <td className="num">{a.amount}</td>
                    <td className="num">{dayTime(a.at)}</td>
                    <td className="num">
                      <TxLink hash={a.txHash} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

// -------------------------------------------------------------------- vault

export function VaultScreen() {
  const store = useStore();
  const { vault, wallet, balance, config } = useAppState();
  const [tab, setTab] = useState<"deposit" | "withdraw">("deposit");
  const [amount, setAmount] = useState("");
  const { stage, run, reset } = useAction();
  if (!vault || !config) return <div className="page muted">Loading the vault</div>;

  const nav = toBig(vault.nav);
  const liquid = toBig(vault.liquid);
  const reserved = toBig(vault.reserved);
  const shares = toBig(vault.shares);
  const yourShares = toBig(vault.yourShares);
  const yourValue = toBig(vault.yourValue);
  const walletTusd = toBig(balance?.wallet?.tusd);
  const accountTusd = toBig(balance?.account.tusd);
  const parsed = parseAmount(amount);
  // A deposit takes from the wallet first, then from the trading account.
  const sources = depositSources(parsed ?? 0n, balance);
  const cap = config.params.maxExposureBps;
  const lockedPct = nav === 0n ? 0 : Number((reserved * 10_000n) / nav) / 100;

  // Shares for a deposit, and shares to burn for a withdrawal, at today's price.
  const minted = parsed !== null && nav > 0n && shares > 0n ? (parsed * shares) / nav : parsed ?? 0n;
  // Within a cent of the whole share: burn every share, so none is left as dust.
  const whole = parsed !== null && parsed <= yourValue && yourValue - parsed < 10_000n;
  const burnt = parsed !== null && nav > 0n ? (whole ? yourShares : (parsed * shares) / nav) : 0n;
  const tooMuch = parsed !== null && (tab === "deposit" ? parsed > sources.available : parsed > yourValue);
  const locked = tab === "withdraw" && parsed !== null && parsed > liquid;

  const submit = () => {
    if (parsed === null || parsed <= 0n || tooMuch || locked) return;
    if (tab === "deposit") void run(() => store.vaultDeposit(parsed));
    else void run(() => store.vaultWithdraw(burnt, whole ? yourValue : parsed));
  };

  return (
    <div className="page">
      <div className="page-head">
        <span className="vault-logo">
          <Logo size={40} />
        </span>
        <div>
          <h1>CAOPTION Vault</h1>
          <p className="muted">The vault on the other side of every trade</p>
        </div>
      </div>
      <div className="tiles">
        <div className="tile">
          <span>Vault size</span>
          <b>{usd(nav, { cents: false })}</b>
          <small>tUSD, free and in open trades</small>
        </div>
        <div className="tile">
          <span>Share price</span>
          <b>${vault.sharePrice.toFixed(4)}</b>
          <small>{formatUnits(shares, 6, 0, 0)} shares</small>
        </div>
        <div className="tile">
          <span>Open trades</span>
          <b>{vault.openPositions}</b>
          <small>{usd(reserved, { cents: false })} set aside to pay them</small>
        </div>
        <div className="tile">
          <span>Largest trade</span>
          <b>{usd(config.params.maxStake, { cents: false })}</b>
          <small>per trade</small>
        </div>
      </div>

      <div className="vault-grid">
        <div className="card">
          <h2>Where the money is</h2>
          <div className="bar" role="img" aria-label={`${lockedPct.toFixed(1)} percent set aside for open trades`}>
            <span style={{ width: `${Math.min(100, lockedPct)}%` }} />
            <i style={{ left: `${Math.min(100, cap / 100)}%` }} />
          </div>
          <dl className="rows">
            <div>
              <dt>Free</dt>
              <dd>{usd(liquid)}</dd>
            </div>
            <div>
              <dt>Set aside for open trades</dt>
              <dd>
                {usd(reserved)} ({lockedPct.toFixed(1)}%)
              </dd>
            </div>
            <div>
              <dt>Limit on open trades</dt>
              <dd>{(cap / 100).toFixed(0)}% of the vault</dd>
            </div>
          </dl>
          <h2 className="gap">How it earns</h2>
          <p className="muted">
            When a trade opens, the vault sets aside what a win would pay, next to the trader's stake. A trader who is right takes both.
            A trader who is wrong leaves the stake to the vault. A win pays {Math.round(config.params.payoutMinBps / 100)} to{" "}
            {Math.round(config.params.payoutMaxBps / 100)}% of the stake, so over many trades the vault keeps the difference, and the
            share price moves with it, up or down.
          </p>
          <p className="muted">
            Shares can be withdrawn at any time, up to what is free. Pausing the protocol stops new trades only: open trades still settle
            and withdrawals still work.
          </p>
        </div>

        <div className="card">
          <h2>Your share</h2>
          <div className="mine">
            <b>{usd(yourValue)}</b>
            <span>{formatUnits(yourShares, 6, 2, 2)} shares</span>
          </div>
          {!wallet ? (
            <button className="btn btn-primary" onClick={() => store.open({ kind: "connect" })}>
              Connect wallet
            </button>
          ) : stage.kind === "working" ? (
            <Working />
          ) : stage.kind === "sent" ? (
            <div className="state">
              <div className="state-icon state-ok">
                <IconCheck size={30} stroke={2.4} />
              </div>
              <div className="state-title">{tab === "deposit" ? "Deposit sent" : "Withdrawal sent"}</div>
              <div className="state-text">On chain in {blockWait(config.blockTimeMs)}.</div>
              <TxLink hash={stage.txHash} />
              <button
                className="btn btn-ghost"
                onClick={() => {
                  setAmount("");
                  reset();
                }}
              >
                Done
              </button>
            </div>
          ) : (
            <>
              <div className="tabs2" role="tablist">
                <button role="tab" aria-selected={tab === "deposit"} className={tab === "deposit" ? "on" : ""} onClick={() => (setTab("deposit"), setAmount(""), reset())}>
                  Deposit
                </button>
                <button role="tab" aria-selected={tab === "withdraw"} className={tab === "withdraw" ? "on" : ""} onClick={() => (setTab("withdraw"), setAmount(""), reset())}>
                  Withdraw
                </button>
              </div>
              <AmountField
                label="Amount"
                value={amount}
                onChange={(text) => {
                  setAmount(text);
                  if (stage.kind === "error") reset();
                }}
                hint={
                  tab === "withdraw" ? (
                    <>Your share: {usd(yourValue)}</>
                  ) : accountTusd > 0n ? (
                    <>
                      Wallet {usd(walletTusd)}, trading account {usd(accountTusd)}
                    </>
                  ) : (
                    <>In your wallet: {usd(walletTusd)}</>
                  )
                }
                quick={[
                  { label: "$100", value: "100" },
                  { label: "$500", value: "500" },
                  { label: "All", value: exactAmount(tab === "deposit" ? sources.available : yourValue) },
                ]}
              />
              <dl className="rows">
                <div>
                  <dt>Shares</dt>
                  <dd>{parsed !== null && parsed > 0n ? formatUnits(tab === "deposit" ? minted : burnt, 6, 2, 2) : "–"}</dd>
                </div>
                <div>
                  <dt>Share price</dt>
                  <dd>${vault.sharePrice.toFixed(4)}</dd>
                </div>
                {tab === "deposit" && parsed !== null && !tooMuch && sources.fromAccount > 0n ? (
                  <>
                    {sources.fromWallet > 0n ? (
                      <div>
                        <dt>From your wallet</dt>
                        <dd>{usd(sources.fromWallet)}</dd>
                      </div>
                    ) : null}
                    <div>
                      <dt>From your trading account</dt>
                      <dd>{usd(sources.fromAccount)}</dd>
                    </div>
                  </>
                ) : null}
                <div>
                  <dt>Network fee</dt>
                  <dd>about 0.4 ADA</dd>
                </div>
              </dl>
              {tooMuch ? (
                <ErrorNote
                  text={
                    tab === "withdraw"
                      ? "That is more than your share."
                      : accountTusd > 0n
                        ? "Your wallet and trading account together do not hold that much tUSD."
                        : "Your wallet does not hold that much tUSD."
                  }
                />
              ) : null}
              {tab === "deposit" && sources.available === 0n ? <FaucetButton compact /> : null}
              {locked && !tooMuch ? <ErrorNote text="Part of the vault is set aside for open trades. Try a smaller amount or wait a few minutes." /> : null}
              {stage.kind === "error" ? <ErrorNote text={stage.text} /> : null}
              <button className="btn btn-primary" disabled={parsed === null || parsed <= 0n || tooMuch || locked} onClick={submit}>
                {tab === "deposit" ? "Deposit" : "Withdraw"} {parsed !== null && parsed > 0n && !tooMuch ? usd(parsed) : ""}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ account

export function AccountScreen() {
  const store = useStore();
  const { wallet, balance, config, oneTapOn, sim } = useAppState();
  const now = useNow(5000);
  const { stage, run } = useAction();
  if (!wallet || !config) return <NeedWallet what="Your account is your wallet: there is nothing else to sign up for." />;
  const key = store.tradingKey();
  const session = balance?.account.session ?? null;
  const accountTusd = toBig(balance?.account.tusd);
  const elsewhere = session !== null && key === null && session.expiry > now;
  return (
    <div className="page">
      <div className="page-head">
        <h1>Account</h1>
      </div>
      <div className="card">
        <div className="acct">
          <span className="acct-avatar">{wallet.kind === "browser" ? <Logo size={30} /> : wallet.icon ? <img src={wallet.icon} alt="" width={30} height={30} /> : null}</span>
          <div>
            <b>{wallet.name}</b>
            <CopyText text={wallet.address} label="your address" />
          </div>
          <button className="btn btn-ghost" onClick={() => store.disconnect()}>
            Sign out
          </button>
        </div>
        <p className="muted">
          {wallet.kind === "browser"
            ? "The key of this wallet is kept in this browser's storage. Clearing the browser's data removes it, so only keep test funds here."
            : "CAOPTION never sees your wallet's keys. It asks the wallet to sign the transactions you approve."}{" "}
          Network: {sim ? "simulation" : config.network}.
        </p>
      </div>

      <div className="card">
        <div className="acct">
          <span className={`acct-avatar${key ? " acct-on" : ""}`}>
            <IconBolt size={22} stroke={2} />
          </span>
          <div>
            <b>One tap trading</b>
            <span className="muted">
              {key
                ? `On. ${usd(accountTusd)} in your trading account, the trading key ends ${dayTime(key.expiry)}.`
                : elsewhere
                  ? `A trading key from another browser is active until ${dayTime(session.expiry)}. Turn one tap on here to replace it.`
                  : "Off. Every trade asks your wallet."}
            </span>
          </div>
          {key ? (
            <label className="switch">
              <input type="checkbox" checked={oneTapOn} onChange={(e) => store.setOneTapOn(e.target.checked)} />
              <span>Use it</span>
            </label>
          ) : (
            <button className="btn btn-primary" onClick={() => store.open({ kind: "onetap" })}>
              Turn on
            </button>
          )}
        </div>
        <dl className="rows">
          <div>
            <dt>The trading key can</dt>
            <dd>Place trades with the money in your trading account</dd>
          </div>
          <div>
            <dt>It can't</dt>
            <dd>Withdraw or move your money</dd>
          </div>
        </dl>
        {accountTusd > 0n ? (
          stage.kind === "working" ? (
            <Working />
          ) : stage.kind === "sent" ? (
            <p className="muted">
              Sent. Your money is back in your wallet in {blockWait(config.blockTimeMs)}. <TxLink hash={stage.txHash} />
            </p>
          ) : (
            <>
              {stage.kind === "error" ? <ErrorNote text={stage.text} /> : null}
              <button className="btn btn-ghost" onClick={() => void run(() => store.withdrawAccount("all"))}>
                Turn off and withdraw {usd(accountTusd)}
              </button>
            </>
          )
        ) : null}
      </div>

      <div className="card">
        <h2>Protocol</h2>
        <dl className="rows">
          <div>
            <dt>Trading</dt>
            <dd>{config.settings.paused ? "Paused: open trades still settle" : "Open"}</dd>
          </div>
          <div>
            <dt>Stake per trade</dt>
            <dd>
              {usd(config.params.minStake, { cents: false })} to {usd(config.params.maxStake, { cents: false })}
            </dd>
          </div>
          <div>
            <dt>If no closing price is published</dt>
            <dd>Stakes are refunded after {durationLabel(config.params.refundDelayMs / 1000)}</dd>
          </div>
          <div>
            <dt>Test stablecoin</dt>
            <dd className="mono">{config.tusd.policyId.slice(0, 10)}…{config.tusd.policyId.slice(-6)}</dd>
          </div>
        </dl>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ history

export function HistoryScreen() {
  const { closed, wallet } = useAppState();
  const phone = usePhone();
  if (!wallet) return <NeedWallet what="Your finished trades are listed here." />;
  const won = closed.filter((p) => p.state === "won");
  const lost = closed.filter((p) => p.state === "lost");
  const net = won.reduce((sum, p) => sum + toBig(p.reserve), 0n) - lost.reduce((sum, p) => sum + toBig(p.stake), 0n);
  return (
    <div className="page">
      <div className="page-head">
        <h1>History</h1>
      </div>
      <div className="tiles">
        <div className="tile">
          <span>Finished trades</span>
          <b>{closed.length}</b>
          <small>
            {won.length} won, {lost.length} lost
          </small>
        </div>
        <div className="tile">
          <span>Result</span>
          <b className={net > 0n ? "up" : net < 0n ? "down" : ""}>{usd(net, { signed: true })}</b>
          <small>across what is listed</small>
        </div>
      </div>
      {phone ? (
        // On a phone the table's last column, the result, would be off screen.
        <div className="card">
          {closed.length === 0 ? <p className="muted">No finished trades yet.</p> : <ClosedList positions={closed} />}
        </div>
      ) : (
        <div className="card card-flush">
          <HistoryTable closed={closed} />
        </div>
      )}
    </div>
  );
}
