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
  /**
   * Since when the ledger itself has refused it while it waited for no other
   * transaction of the service's.
   */
  refusedSince?: number;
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
 * How many transactions the provider is asked about, in one pass, when
 * something a waiting transaction spends is missing from the market.
 */
const MAX_ASKED = 12;

/**
 * How long a transaction the ledger refuses is offered again when it stands
 * on nothing of the service's own that is still waiting. Everything it spends
 * is then in a block, so no node is missing a parent of it, and a block's
 * time is enough for every node to have seen them.
 */
const REFUSED_MS = 45_000;

/** What one error in a chain of causes says, in words safe to log. */
function said(value: unknown): string | null {
  if (value instanceof Error) return value.message;
  if (typeof value !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed !== null && typeof parsed === "object") {
      // A provider's answer, as its client reports it: the status and the node's own words.
      const { data, status, message } = parsed as { data?: unknown; status?: unknown; message?: unknown };
      if (data !== undefined) return `${status ?? ""} ${typeof data === "string" ? data : JSON.stringify(data)}`.trim();
      if (typeof message === "string") return message;
      // Anything else is a dump of the request, which says nothing and may name the provider's key.
      return null;
    }
  } catch {
    // Plain words.
  }
  return value;
}

/**
 * Why a node refused, in one line for the log: what the node itself said
 * first, then what that was wrapped in. No address of a provider is logged:
 * it can hold a key.
 */
export function reason(error: unknown): string {
  const parts: string[] = [];
  let at: unknown = error;
  for (let depth = 0; depth < 5 && at !== undefined && at !== null; depth++) {
    const text = said(at);
    if (text !== null && text !== "" && !parts.includes(text)) parts.push(text);
    at = typeof at === "object" ? (at as { cause?: unknown }).cause : undefined;
  }
  return (parts.reverse().join(" | ") || "refused")
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, "<url>")
    .replace(/\s+/g, " ")
    .slice(0, 700);
}

/** Whether a failed submit is the ledger's refusal, and not an answer that was lost. */
function refusedBy(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "REJECTED";
}

export class Chain {
  private pending: Pending[] = [];
  private settingsCache: { utxo: Utxo; at: number } | null = null;
  /** What a transaction in a block spent: read once, it never changes. */
  private readonly spentBy = new Map<string, { all: Set<string>; vault: string | null }>();
  /** The transactions of the service that were seen in a block. */
  private readonly landed = new Set<string>();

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
   * What a transaction in a block spent, as the provider reports that
   * transaction's inputs: all of them, and the vault output among them, if
   * any.
   */
  private async inputsOf(txHash: string): Promise<{ all: Set<string>; vault: string | null }> {
    const known = this.spentBy.get(txHash);
    if (known !== undefined) return known;
    const data = await this.provider.get(`txs/${txHash}/utxos`);
    if (!Array.isArray(data?.inputs)) throw new Error("The provider does not report inputs");
    const unit = this.tick.scripts.market.vaultUnit;
    const all = new Set<string>();
    let vault: string | null = null;
    for (const input of data.inputs) {
      if (input?.collateral === true || input?.reference === true) continue;
      if (typeof input?.tx_hash !== "string" || !Number.isInteger(input?.output_index)) continue;
      const spent = `${input.tx_hash}#${input.output_index}`;
      all.add(spent);
      if (Array.isArray(input.amount) && input.amount.some((a: { unit?: string }) => a?.unit === unit)) vault = spent;
    }
    if (this.spentBy.size > 2_000) this.spentBy.clear();
    const found = { all, vault };
    this.spentBy.set(txHash, found);
    return found;
  }

  /** The vault output a transaction in a block spent; null when it spent none. */
  private async vaultSpentBy(txHash: string): Promise<string | null> {
    return (await this.inputsOf(txHash)).vault;
  }

  /** Whether a transaction spends an output of another tracked one that is in no block yet. */
  private waitsForOurs(p: Pending): boolean {
    const waiting = new Set(
      this.pending.filter((q) => q !== p && q.confirmedAt === undefined).map((q) => q.built.txHash),
    );
    return p.built.inputs.some((input) => waiting.has(input.txHash));
  }

  /** A transaction of the service's own: one it tracks, or one it saw land. */
  private ours(txHash: string): boolean {
    return this.landed.has(txHash) || this.has(txHash);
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
   * The tracked transactions that spend a position, what a decided one left,
   * or a withdrawal request that a transaction in a block has already spent.
   * Anyone holding the signed price can settle or decide a position, an owner
   * can take or cancel their own request, and a service that starts again can
   * find its own earlier settlement still on its way; either way the waiting
   * transaction can never land. Without this it would be offered until its
   * validity ends, with every later transaction built on the vault output it
   * will never make.
   *
   * As with an outrun transaction, nothing is given up on a guess. That an
   * output is missing from what the provider shows proves nothing: an indexer
   * shows an output a moment after the transaction that made it, and not
   * every answer comes from the same moment. What counts is a transaction in
   * a block, not one of the service's own, whose inputs name the output. It
   * is looked for where it has to be: a close without the vault leaves the
   * position's token at the market in an output it made, and every other way
   * of spending a position or a request spends the vault, so it is among the
   * transactions that made the vault as it now is.
   */
  private async goneBy(): Promise<Pending[]> {
    const { address, vaultUnit, positionUnit, requestUnit } = this.tick.scripts.market;
    const waiting = this.pending.filter((p) => p.confirmedAt === undefined);
    // What each takes from the market that the service did not just make itself.
    const takes = new Map<Pending, string[]>();
    for (const p of waiting) {
      const taken = p.built.inputs
        .filter((input) => (input.value[positionUnit] ?? 0n) > 0n || (input.value[requestUnit] ?? 0n) > 0n)
        .filter((input) => !this.has(input.txHash))
        .map(outRefId);
      if (taken.length > 0) takes.set(p, taken);
    }
    if (takes.size === 0) return [];
    const dead: Pending[] = [];
    try {
      const positions = await this.read(address, positionUnit);
      const there = new Set(positions.map(outRefId));
      for (const request of await this.read(address, requestUnit)) there.add(outRefId(request));
      const lost = new Map<Pending, string[]>();
      for (const [p, taken] of takes) {
        const missing = taken.filter((id) => !there.has(id));
        if (missing.length > 0) lost.set(p, missing);
      }
      if (lost.size === 0) return [];

      // Who may have spent them: whoever made an output with a position token
      // at the market, and whoever made the vault as it is, a few steps back.
      let asked = 0;
      const looked = new Set<string>();
      /** What `txHash` spent, when it is not the service's own and can be asked about. */
      const spentBy = async (txHash: string) => {
        if (this.ours(txHash) || looked.has(txHash)) return null;
        looked.add(txHash);
        if (!this.spentBy.has(txHash) && ++asked > MAX_ASKED) return null;
        try {
          const spent = await this.inputsOf(txHash);
          for (const [p, missing] of lost) {
            if (!dead.includes(p) && missing.some((id) => spent.all.has(id))) dead.push(p);
          }
          return spent;
        } catch {
          // The provider does not know it yet, or does not answer.
          return null;
        }
      };
      for (const utxo of positions) await spentBy(utxo.txHash);
      let maker: string | undefined = (await this.read(address, vaultUnit))[0]?.txHash;
      for (let step = 0; step < MAX_WALK && maker !== undefined; step++) {
        maker = (await spentBy(maker))?.vault?.slice(0, 64);
      }
    } catch {
      // No more proof this time.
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
        if (this.landed.size > 20_000) this.landed.clear();
        this.landed.add(p.built.txHash);
        p.delivered = true;
        result.confirmed.push(p);
        continue;
      }
      if (!p.delivered && now <= p.until) {
        try {
          await p.built.submit();
          p.delivered = true;
          p.refusedSince = undefined;
          this.log(`Accepted by a node after ${Math.round((now - p.submittedAt) / 1000)} s: ${p.built.txHash}`);
        } catch (error) {
          // Still refused: offered again at the next look. Unless nothing can
          // change that: no delivery of it went through, so it cannot land
          // later, and it waits for no transaction of the service's, so no
          // node will come to know more about it than it knows now.
          if (!refusedBy(error) || this.waitsForOurs(p)) {
            p.refusedSince = undefined;
          } else {
            p.refusedSince ??= now;
            if (now - p.refusedSince >= REFUSED_MS) {
              const seconds = Math.round((now - p.submittedAt) / 1000);
              this.log(`Refused for ${seconds} s, given up: ${p.built.txHash} (${reason(error)})`);
              result.failed.push(p);
              continue;
            }
          }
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

    for (const p of await this.goneBy()) {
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
