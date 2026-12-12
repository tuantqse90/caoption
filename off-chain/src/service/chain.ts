import { type BuiltTx, type BuiltTxData, toUtxo, type Utxo } from "@meshsdk/core";

import type { NodeProvider } from "../node.js";
import { chainTime } from "../protocol/settings.js";
import {
  type AccountView,
  type DecidedView,
  outRefId,
  type PositionView,
  type RequestView,
  type Tick,
  type VaultView,
} from "../protocol/tick.js";

// The service's view of the chain: what the provider reports, plus the
// transactions the service has submitted that are not in a block yet. Outputs
// of those are spendable at once and their inputs are gone, which is what lets
// one trade follow another without waiting for a block.

export type Pending = {
  built: BuiltTx;
  /** After this time (POSIX ms) the transaction can no longer land. */
  until: number;
  submittedAt: number;
  /** When the provider first showed it; kept a little longer, then dropped. */
  confirmedAt?: number;
  /** False while no node has accepted it yet: it is offered again. */
  delivered: boolean;
  /** Since when a position or a request it spends has been missing from the chain. */
  missingSince?: number;
};

export type PollResult = {
  confirmed: Pending[];
  /** Transactions that can no longer land, and everything built on them. */
  failed: Pending[];
  /**
   * Hashes, among `failed`, of the transactions that did not run out of time:
   * someone else spent the vault output they stood on.
   */
  outrun: Set<string>;
  /**
   * Hashes, among `failed`, of the transactions that lost an input: a
   * position they close, what a decided one left, or a withdrawal request
   * they pay was spent by someone else's transaction first.
   */
  gone: Set<string>;
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** How many vault transactions back an outrun transaction is looked for. */
const MAX_WALK = 8;
/**
 * How long a position or a request a transaction spends has to be missing
 * from the chain before the transaction is given up: an indexer between two
 * blocks can miss an output once, so one look is not believed.
 */
const GONE_AFTER_MS = 3_000;

/** Why a node refused, in one short line for the log. */
function reason(error: unknown): string {
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : JSON.stringify(error);
  return (text ?? "refused").replace(/\s+/g, " ").slice(0, 300);
}

export class Chain {
  private pending: Pending[] = [];
  private settingsCache: { utxo: Utxo; at: number } | null = null;
  /** Which vault output a transaction in a block spent: read once, it never changes. */
  private readonly vaultSpent = new Map<string, string | null>();

  constructor(
    private readonly tick: Tick,
    private readonly provider: NodeProvider,
    /** How long a confirmed transaction stays in the overlay: indexers lag. */
    private readonly graceMs: number,
    /**
     * On a public network a refused submit is not final: a node that has not
     * seen the transaction this one stands on refuses it, and takes it a
     * moment later. A patient chain keeps offering it until its validity ends.
     */
    private readonly patient: boolean,
    /**
     * How long an address's UTxOs, as the provider reported them, are reused.
     * Every reader of the vault and of the account script shares one read;
     * the service's own transactions are laid over it, so they show at once.
     */
    private readonly cacheMs: number = 0,
    private readonly log: (line: string) => void = () => {},
  ) {}

  private readonly cache = new Map<string, { at: number; utxos: Promise<Utxo[]> }>();

  private read(address: string, unit?: string): Promise<Utxo[]> {
    const key = `${address}|${unit ?? ""}`;
    const now = Date.now();
    const hit = this.cache.get(key);
    if (hit !== undefined && now - hit.at < this.cacheMs) return hit.utxos;
    const utxos = this.provider.fetchAddressUTxOs(address, unit).then((found) => found.map(toUtxo));
    if (this.cacheMs > 0) {
      this.cache.set(key, { at: now, utxos });
      utxos.catch(() => this.cache.delete(key));
      if (this.cache.size > 2_000) {
        for (const [k, v] of this.cache) if (now - v.at >= this.cacheMs) this.cache.delete(k);
      }
    }
    return utxos;
  }

  /** The transactions later builds stand on. */
  after(): BuiltTxData[] {
    return this.pending.map((p) => p.built);
  }

  /** Whether the service still tracks this transaction. */
  has(txHash: string): boolean {
    return this.pending.some((p) => p.built.txHash === txHash);
  }

  private spent(): Set<string> {
    const out = new Set<string>();
    for (const p of this.pending) for (const input of p.built.inputs) out.add(outRefId(input));
    return out;
  }

  /** Whether an output is spent by a transaction the service tracks. */
  isSpent(id: string): boolean {
    return this.spent().has(id);
  }

  /**
   * The unspent outputs at an address, optionally only those holding a unit:
   * the provider's, plus the outputs of pending transactions, minus what
   * pending transactions spend.
   */
  async utxosAt(address: string, unit?: string): Promise<Utxo[]> {
    const onChain = await this.read(address, unit);
    const merged = new Map<string, Utxo>();
    for (const utxo of onChain) merged.set(outRefId(utxo), utxo);
    for (const p of this.pending) {
      for (const output of p.built.outputs) {
        if (output.address !== address) continue;
        if (unit !== undefined && (output.value[unit] ?? 0n) <= 0n) continue;
        merged.set(outRefId(output), output);
      }
    }
    for (const id of this.spent()) merged.delete(id);
    return [...merged.values()];
  }

  async vault(): Promise<VaultView> {
    // The vault always exists; an indexer between two blocks can miss it for
    // a moment. Ask again before failing a request over it.
    for (let attempt = 1; ; attempt++) {
      const utxos = await this.utxosAt(this.tick.scripts.market.address, this.tick.scripts.market.vaultUnit);
      const found = utxos[0];
      if (found !== undefined) return this.tick.vaultView(found);
      if (attempt >= 4) throw new Error("The vault UTxO was not found");
      await new Promise((done) => setTimeout(done, 400));
    }
  }

  async positions(): Promise<PositionView[]> {
    const utxos = await this.utxosAt(
      this.tick.scripts.market.address,
      this.tick.scripts.market.positionUnit,
    );
    return utxos.map((u) => this.tick.positionView(u)).filter((p): p is PositionView => p !== null);
  }

  /** The positions decided without the vault that it has not taken in yet. */
  async decided(): Promise<DecidedView[]> {
    const utxos = await this.utxosAt(
      this.tick.scripts.market.address,
      this.tick.scripts.market.positionUnit,
    );
    return utxos.map((u) => this.tick.decidedView(u)).filter((d): d is DecidedView => d !== null);
  }

  /** The withdrawal requests waiting at the market. */
  async requests(): Promise<RequestView[]> {
    const utxos = await this.utxosAt(
      this.tick.scripts.market.address,
      this.tick.scripts.market.requestUnit,
    );
    return utxos.map((u) => this.tick.requestView(u)).filter((r): r is RequestView => r !== null);
  }

  async account(owner: string): Promise<AccountView[]> {
    const utxos = await this.utxosAt(this.tick.scripts.account.address);
    return utxos
      .map((u) => this.tick.accountView(u))
      .filter((a): a is AccountView => a !== null && a.account.owner === owner);
  }

  /** The Settings UTxO. It changes rarely: read at most every 20 s. */
  async settings(now = Date.now()): Promise<Utxo> {
    if (this.settingsCache === null || now - this.settingsCache.at > 20_000) {
      this.settingsCache = { utxo: await this.tick.fetchSettings(), at: now };
    }
    return this.settingsCache.utxo;
  }

  /**
   * Submit a signed transaction and track it. A transaction built on one that
   * is seconds old can reach a node that has not seen its parent yet, so a
   * refused submit is tried again; a patient chain then tracks it anyway and
   * keeps offering it (see `poll`). The bytes never change, so a repeat can
   * never pay twice.
   */
  async submit(built: BuiltTx, until: number): Promise<void> {
    let last: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await built.submit();
        this.pending.push({ built, until, submittedAt: Date.now(), delivered: true });
        return;
      } catch (error) {
        last = error;
        await wait(1_000 * (attempt + 1));
      }
    }
    if (!this.patient) throw last;
    this.log(`Not accepted by a node yet, offered again: ${built.txHash} (${reason(last)})`);
    this.pending.push({ built, until, submittedAt: Date.now(), delivered: false });
  }

  /** The vault output a transaction spends, when it spends one. */
  private vaultInput(built: BuiltTxData): Utxo | undefined {
    const unit = this.tick.scripts.market.vaultUnit;
    return built.inputs.find((input) => (input.value[unit] ?? 0n) > 0n);
  }

  /**
   * The vault output a transaction in a block spent, as the provider reports
   * that transaction's inputs; null when it spent none.
   */
  private async vaultSpentBy(txHash: string): Promise<string | null> {
    const known = this.vaultSpent.get(txHash);
    if (known !== undefined) return known;
    const data = await this.provider.get(`txs/${txHash}/utxos`);
    if (!Array.isArray(data?.inputs)) throw new Error("The provider does not report inputs");
    const unit = this.tick.scripts.market.vaultUnit;
    let spent: string | null = null;
    for (const input of data.inputs) {
      if (input?.collateral === true || input?.reference === true) continue;
      const holds = Array.isArray(input?.amount) && input.amount.some((a: { unit?: string }) => a?.unit === unit);
      if (holds && typeof input.tx_hash === "string" && Number.isInteger(input.output_index)) {
        spent = `${input.tx_hash}#${input.output_index}`;
      }
    }
    if (this.vaultSpent.size > 500) this.vaultSpent.clear();
    this.vaultSpent.set(txHash, spent);
    return spent;
  }

  /**
   * The tracked transactions that someone else has outrun: the vault output
   * they spend was spent first, by a transaction that is not ours and is in a
   * block. Their validity may have minutes left, but they can never land, so
   * they are given up at once and the service builds again on the vault as it
   * now is, or closes the positions without it.
   *
   * Nothing is given up on a guess. The vault the provider shows is followed
   * back, one spent vault output at a time, through the inputs of the
   * transactions that made it; only when that walk arrives at the output a
   * waiting transaction stands on is that transaction dead. A provider that
   * lags, or does not answer, proves nothing, and the transaction then simply
   * waits for the end of its validity as before.
   */
  private async outrunBy(): Promise<Pending[]> {
    const unconfirmed = new Set(
      this.pending.filter((p) => p.confirmedAt === undefined).map((p) => p.built.txHash),
    );
    // Those standing on a vault output that is in a block: the rest stand on
    // these, and fall with them.
    const waiting = this.pending.filter((p) => {
      if (p.confirmedAt !== undefined) return false;
      const input = this.vaultInput(p.built);
      return input !== undefined && !unconfirmed.has(input.txHash);
    });
    if (waiting.length === 0) return [];
    const standsOn = (id: string) => waiting.filter((p) => outRefId(this.vaultInput(p.built)!) === id);
    try {
      const { address, vaultUnit } = this.tick.scripts.market;
      const found = (await this.read(address, vaultUnit))[0];
      if (found === undefined || standsOn(outRefId(found)).length > 0) return [];
      let maker = found.txHash;
      for (let step = 0; step < MAX_WALK; step++) {
        // Made by a transaction of ours: nobody came in between.
        if (this.has(maker)) return [];
        const spent = await this.vaultSpentBy(maker);
        if (spent === null) return [];
        const dead = standsOn(spent);
        if (dead.length > 0) return dead;
        maker = spent.slice(0, 64);
      }
    } catch {
      // No proof this time.
    }
    return [];
  }

  /**
   * The tracked transactions that spend a position, or a withdrawal request,
   * somebody else has spent. Anyone holding the signed price can settle or
   * decide a position, an owner can take or cancel their own request, and a
   * service that starts again can find its own earlier settlement still on
   * its way; either way what a waiting transaction takes from the market is
   * then no longer there, and the transaction can never land. Without this it
   * would be offered until its validity ends, with every later transaction
   * built on the vault output it will never make.
   *
   * It looks at the inputs that hold a position or a request token and were
   * in a block when the transaction was built. One of them missing from the
   * market on two looks, a moment apart, while the transaction itself is in
   * no block, is taken as proof. A provider that does not answer proves
   * nothing.
   */
  private async goneBy(now: number): Promise<Pending[]> {
    const { address, positionUnit, requestUnit } = this.tick.scripts.market;
    const unconfirmed = new Set(
      this.pending.filter((p) => p.confirmedAt === undefined).map((p) => p.built.txHash),
    );
    const waiting = this.pending.filter((p) => p.confirmedAt === undefined);
    const missing = new Set<Pending>();
    for (const unit of [positionUnit, requestUnit]) {
      const taken = (p: Pending) =>
        p.built.inputs.filter((input) => (input.value[unit] ?? 0n) > 0n && !unconfirmed.has(input.txHash));
      const takers = waiting.filter((p) => taken(p).length > 0);
      if (takers.length === 0) continue;
      let there: Set<string>;
      try {
        there = new Set((await this.read(address, unit)).map(outRefId));
      } catch {
        // No proof this time, for any of them.
        return [];
      }
      for (const p of takers) {
        if (!taken(p).every((input) => there.has(outRefId(input)))) missing.add(p);
      }
    }
    const dead: Pending[] = [];
    // Two looks have to be two reads: the second comes after the first has
    // left the cache.
    const patience = Math.max(GONE_AFTER_MS, this.cacheMs);
    for (const p of waiting) {
      if (!missing.has(p)) {
        p.missingSince = undefined;
      } else if (p.missingSince === undefined) {
        p.missingSince = now;
      } else if (now - p.missingSince >= patience) {
        dead.push(p);
      }
    }
    return dead;
  }

  /**
   * Look at every tracked transaction: which are now in a block, and which
   * can no longer land, because their validity ended, because someone else
   * spent the vault they stood on, or because someone else closed a position
   * they spend. A dead transaction takes with it every transaction built on
   * its outputs.
   */
  async poll(): Promise<PollResult> {
    const result: PollResult = { confirmed: [], failed: [], outrun: new Set(), gone: new Set() };
    if (this.pending.length === 0) return result;
    const now = Date.now();
    let tip: number | null = null;

    for (const p of this.pending) {
      if (p.confirmedAt !== undefined) continue;
      let seen = false;
      try {
        seen = (await this.provider.fetchUTxOs(p.built.txHash)).length > 0;
      } catch {
        seen = false;
      }
      if (seen) {
        p.confirmedAt = now;
        p.delivered = true;
        result.confirmed.push(p);
        continue;
      }
      if (!p.delivered && now <= p.until) {
        try {
          await p.built.submit();
          p.delivered = true;
          this.log(`Accepted by a node after ${Math.round((now - p.submittedAt) / 1000)} s: ${p.built.txHash}`);
        } catch {
          // Still refused: offered again at the next look.
        }
      }
      if (now > p.until) {
        tip ??= await chainTime(this.provider).catch(() => 0);
        // Dead once the chain itself is past the end of its validity.
        if (tip > p.until) result.failed.push(p);
      }
    }

    for (const p of await this.outrunBy()) {
      if (result.failed.includes(p)) continue;
      result.failed.push(p);
      result.outrun.add(p.built.txHash);
    }

    for (const p of await this.goneBy(now)) {
      if (result.failed.includes(p)) continue;
      result.failed.push(p);
      result.gone.add(p.built.txHash);
    }

    if (result.failed.length > 0) {
      const dead = new Set(result.failed.map((p) => p.built.txHash));
      let grew = true;
      while (grew) {
        grew = false;
        for (const p of this.pending) {
          if (dead.has(p.built.txHash) || p.confirmedAt !== undefined) continue;
          if (p.built.inputs.some((input) => dead.has(input.txHash))) {
            dead.add(p.built.txHash);
            result.failed.push(p);
            grew = true;
          }
        }
      }
      this.pending = this.pending.filter((p) => !dead.has(p.built.txHash));
    }

    this.pending = this.pending.filter(
      (p) => p.confirmedAt === undefined || now - p.confirmedAt < this.graceMs,
    );
    // The chain moved: what was read before is out of date.
    if (result.confirmed.length > 0 || result.failed.length > 0) this.cache.clear();
    return result;
  }
}
