import { type BuiltTx, type BuiltTxData, toUtxo, type Utxo } from "@meshsdk/core";

import type { NodeProvider } from "../node.js";
import { chainTime } from "../protocol/settings.js";
import {
  type AccountView,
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
};

export type PollResult = { confirmed: Pending[]; failed: Pending[] };

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Why a node refused, in one short line for the log. */
function reason(error: unknown): string {
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : JSON.stringify(error);
  return (text ?? "refused").replace(/\s+/g, " ").slice(0, 300);
}

export class Chain {
  private pending: Pending[] = [];
  private settingsCache: { utxo: Utxo; at: number } | null = null;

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

  /**
   * Look at every tracked transaction: which are now in a block, and which
   * can no longer land. A dead transaction takes with it every transaction
   * built on its outputs.
   */
  async poll(): Promise<PollResult> {
    const result: PollResult = { confirmed: [], failed: [] };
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
