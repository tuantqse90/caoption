import {
  type BuildOptions,
  type BuiltTx,
  type BuiltTxData,
  type Data,
  guard,
  mConStr,
  mint,
  type NetworkInput,
  networkConfig,
  output,
  type Payer,
  referenceInput,
  spend,
  toUtxo,
  TxBuilder,
  type Utxo,
  type UtxoInput,
  validity,
} from "@meshsdk/core";

import {
  type Account,
  ACCOUNT_MANAGE,
  ACCOUNT_TRADE,
  accountData,
  accountDatumCbor,
  decidedDatum,
  decodeAccount,
  decodeMarketDatum,
  marketAction,
  MINT_FOLLOW,
  MINT_INIT,
  type Params,
  type Position,
  positionDatum,
  type SignedPrice,
  vaultDatum,
  type VaultState,
  type Withdrawal,
  withdrawalDatum,
} from "./codec.js";
import {
  claimAmount,
  entryNav,
  feeOk,
  MIN_SHARES,
  outcome,
  protocolFee,
  quiet,
  type Result,
  resultAt,
  sharesForDeposit,
} from "./math.js";
import {
  type MarketParams,
  NAMES,
  type ProtocolScripts,
  protocolScripts,
  type Script,
} from "./scripts.js";
import {
  type ChainProvider,
  decodeSettings,
  type SettingsDeployment,
  type SettingsRef,
  settingsRefFor,
} from "./settings.js";

// Every transaction of the protocol. Each method returns the built, UNSIGNED
// transaction; the caller collects the signatures and submits. The methods
// take the UTxOs they act on, so a service can hand them outputs of its own
// transactions that are not in a block yet (see `after` in `Chained`), and
// fall back to reading the chain when they are not given.

/** Lovelace the vault UTxO carries from its creation on. */
export const VAULT_LOVELACE = 5_000_000n;

/** What a deployed instance is made of. Public data; persist it. */
export type Deployment = {
  settings: SettingsDeployment;
  market: { seed: { txHash: string; outputIndex: number } };
  /** Outputs holding the market and account scripts as reference scripts. */
  referenceScripts?: {
    market: { txHash: string; outputIndex: number };
    account: { txHash: string; outputIndex: number };
  };
};

/** Options every build takes: who pays, and what it builds on. */
export type Chained = {
  /** Who pays the fee, puts up collateral and gets the change. */
  payer: Payer;
  /** Transactions built before this one that are not in a block yet. */
  after?: readonly BuiltTxData[];
  /** Outputs the provider may not know yet. */
  knownUtxos?: readonly UtxoInput[];
  /**
   * The last moment the transaction may land (POSIX ms). A service that
   * builds on unconfirmed transactions sets it, so that every transaction
   * either lands or is known to be dead.
   */
  until?: number;
};

/**
 * The vault UTxO. `liquid` is the providers' free tUSD: what the UTxO holds
 * less the protocol's fees (`state.fees`), which sit in the same UTxO.
 */
export type VaultView = { utxo: Utxo; liquid: bigint; state: VaultState };
export type PositionView = { utxo: Utxo; position: Position };
/**
 * A position decided without the vault, waiting for the vault to take it in:
 * the reserve to release, and the tUSD it holds for the vault.
 */
export type DecidedView = { utxo: Utxo; reserve: bigint; held: bigint };
export type RequestView = { utxo: Utxo; withdrawal: Withdrawal };

/**
 * The margin between the end of a request's validity and the start of its
 * wait: the node rounds validity to whole slots.
 */
const SLOT_MARGIN_MS = 1_000;

/** How often, and how far apart, a missing vault is looked for again. */
const VAULT_READS = 6;
const VAULT_READ_GAP_MS = 500;
export type AccountView = { utxo: Utxo; account: Account; datum: string; tusd: bigint };

/** Where the stake of a new position comes from, and so where it pays. */
export type StakeSource =
  | { kind: "wallet"; address: string; owner: string }
  | { kind: "account"; utxos: AccountView[]; signer: "session" | "owner" };

export type OpenInput = Omit<Chained, "until"> & {
  source: StakeSource;
  feed: string;
  side: "higher" | "lower";
  /** The oracle's price at `openedAt`, times 10^8. */
  strike: bigint;
  openedAt: number;
  expiry: number;
  stake: bigint;
  reserve: bigint;
  /** The key hash of the oracle, which must co-sign. */
  oracleKeyHash: string;
  /** The last moment the transaction may land (POSIX ms). */
  until: number;
  vault?: VaultView;
  settings?: Utxo;
};

export type CloseInput = Chained & {
  positions: PositionView[];
  /** Positions decided without the vault, to take in along the way. */
  decided?: DecidedView[];
  vault?: VaultView;
  settings?: Utxo;
};

export type SettleResult = { id: string; result: Result; price: bigint };

function inlineDatum(utxo: Utxo): string | undefined {
  return utxo.datum?.type === "inline" ? utxo.datum.data.content : undefined;
}

function quantity(utxo: Utxo, unit: string): bigint {
  return utxo.value[unit] ?? 0n;
}

/** The id of an output: "<txHash>#<index>". */
export function outRefId(ref: { txHash: string; outputIndex: number }): string {
  return `${ref.txHash}#${ref.outputIndex}`;
}

/** The order the ledger puts inputs in: by transaction hash, then by index. */
function byOutRef(a: Utxo, b: Utxo): number {
  if (a.txHash !== b.txHash) return a.txHash < b.txHash ? -1 : 1;
  return a.outputIndex - b.outputIndex;
}

const cborDatum = (content: string) =>
  ({ type: "inline", data: { type: "CBOR", content } }) as const;

export class Tick {
  readonly provider: ChainProvider;
  readonly network: NetworkInput;
  readonly networkId: number;
  readonly deployment: Deployment;
  readonly scripts: ProtocolScripts;
  readonly settingsRef: SettingsRef;
  readonly builder: TxBuilder;
  private referenceUtxos: { market: Utxo; account: Utxo } | null = null;

  constructor(input: { provider: ChainProvider; network: NetworkInput; deployment: Deployment }) {
    this.provider = input.provider;
    this.network = input.network;
    this.networkId = networkConfig(input.network).networkId === 1 ? 1 : 0;
    this.deployment = input.deployment;
    this.settingsRef = settingsRefFor(input.deployment.settings, this.networkId);
    this.scripts = protocolScripts(marketParams(input.deployment, this.networkId), input.network);
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
  }

  // ------------------------------------------------------------------ reads

  /** The Settings UTxO, to attach as a reference input. */
  async fetchSettings(): Promise<Utxo> {
    const utxos = await this.provider.fetchAddressUTxOs(
      this.settingsRef.address,
      this.settingsRef.policyId + this.settingsRef.tokenName,
    );
    const found = utxos.find((u) => u.output.plutusData !== undefined);
    if (found === undefined) {
      throw new Error(`Settings UTxO not found at ${this.settingsRef.address}`);
    }
    return toUtxo(found);
  }

  /** The current protocol parameters. */
  async fetchParams(settings?: Utxo): Promise<Params> {
    const utxo = settings ?? (await this.fetchSettings());
    return decodeSettings(inlineDatum(utxo)!).state.params;
  }

  /** Read a vault UTxO: its liquid stablecoin and its state. */
  vaultView(given: UtxoInput): VaultView {
    const utxo = toUtxo(given);
    const datum = inlineDatum(utxo);
    if (datum === undefined) throw new Error("The vault UTxO has no inline datum");
    const decoded = decodeMarketDatum(datum, this.networkId);
    if (decoded.kind !== "vault") throw new Error("The UTxO is not the vault");
    const held = quantity(utxo, this.scripts.tusd.unit);
    return { utxo, liquid: held - decoded.vault.fees, state: decoded.vault };
  }

  /**
   * The vault as the provider sees it. Once the market is created the vault
   * always exists, but an indexer that is between two blocks can miss it for
   * a moment, so a miss is asked again a few times before it is believed.
   */
  async fetchVault(): Promise<VaultView> {
    for (let attempt = 1; ; attempt++) {
      const utxos = await this.provider.fetchAddressUTxOs(
        this.scripts.market.address,
        this.scripts.market.vaultUnit,
      );
      const found = utxos[0];
      if (found !== undefined) return this.vaultView(found);
      if (attempt >= VAULT_READS) {
        throw new Error(`Vault UTxO not found at ${this.scripts.market.address}`);
      }
      await new Promise((done) => setTimeout(done, VAULT_READ_GAP_MS));
    }
  }

  /** Read a position UTxO, or null when it is not one. */
  positionView(given: UtxoInput): PositionView | null {
    const utxo = toUtxo(given);
    const datum = inlineDatum(utxo);
    if (datum === undefined || quantity(utxo, this.scripts.market.positionUnit) !== 1n) return null;
    try {
      const decoded = decodeMarketDatum(datum, this.networkId);
      return decoded.kind === "position" ? { utxo, position: decoded.position } : null;
    } catch {
      return null;
    }
  }

  /** Read the UTxO a decided position left for the vault, or null when it is not one. */
  decidedView(given: UtxoInput): DecidedView | null {
    const utxo = toUtxo(given);
    const datum = inlineDatum(utxo);
    if (datum === undefined || quantity(utxo, this.scripts.market.positionUnit) !== 1n) return null;
    try {
      const decoded = decodeMarketDatum(datum, this.networkId);
      return decoded.kind === "decided"
        ? { utxo, reserve: decoded.reserve, held: quantity(utxo, this.scripts.tusd.unit) }
        : null;
    } catch {
      return null;
    }
  }

  /** Read a withdrawal request UTxO, or null when it is not one. */
  requestView(given: UtxoInput): RequestView | null {
    const utxo = toUtxo(given);
    const datum = inlineDatum(utxo);
    if (datum === undefined || quantity(utxo, this.scripts.market.requestUnit) !== 1n) return null;
    try {
      const decoded = decodeMarketDatum(datum, this.networkId);
      return decoded.kind === "withdrawal" ? { utxo, withdrawal: decoded.withdrawal } : null;
    } catch {
      return null;
    }
  }

  /** Every withdrawal request the provider sees. */
  async fetchRequests(): Promise<RequestView[]> {
    const utxos = await this.provider.fetchAddressUTxOs(
      this.scripts.market.address,
      this.scripts.market.requestUnit,
    );
    return utxos.map((u) => this.requestView(u)).filter((r): r is RequestView => r !== null);
  }

  /** Every open position the provider sees. */
  async fetchPositions(): Promise<PositionView[]> {
    const utxos = await this.provider.fetchAddressUTxOs(
      this.scripts.market.address,
      this.scripts.market.positionUnit,
    );
    return utxos.map((u) => this.positionView(u)).filter((p): p is PositionView => p !== null);
  }

  /** Every decided position the vault has not taken in yet. */
  async fetchDecided(): Promise<DecidedView[]> {
    const utxos = await this.provider.fetchAddressUTxOs(
      this.scripts.market.address,
      this.scripts.market.positionUnit,
    );
    return utxos.map((u) => this.decidedView(u)).filter((d): d is DecidedView => d !== null);
  }

  /**
   * Read an account UTxO, or null when it is not a plain one: a UTxO holding
   * anything but ADA and the stablecoin is left alone.
   */
  accountView(given: UtxoInput): AccountView | null {
    const utxo = toUtxo(given);
    const datum = inlineDatum(utxo);
    if (datum === undefined || utxo.script !== undefined) return null;
    const units = Object.keys(utxo.value).filter((unit) => unit !== "lovelace");
    if (units.some((unit) => unit !== this.scripts.tusd.unit)) return null;
    try {
      return {
        utxo,
        account: decodeAccount(datum),
        datum,
        tusd: quantity(utxo, this.scripts.tusd.unit),
      };
    } catch {
      return null;
    }
  }

  /** The account UTxOs of an owner the provider sees. */
  async fetchAccount(owner: string): Promise<AccountView[]> {
    const utxos = await this.provider.fetchAddressUTxOs(this.scripts.account.address);
    return utxos
      .map((u) => this.accountView(u))
      .filter((a): a is AccountView => a !== null && a.account.owner === owner);
  }

  // ---------------------------------------------------------------- scripts

  /** Load the reference script outputs, when the deployment has them. */
  async loadReferenceScripts(): Promise<void> {
    const refs = this.deployment.referenceScripts;
    if (refs === undefined || this.referenceUtxos !== null) return;
    const read = async (ref: { txHash: string; outputIndex: number }) => {
      const utxos = await this.provider.fetchUTxOs(ref.txHash, ref.outputIndex);
      const found = utxos[0];
      if (found === undefined) throw new Error(`Reference script ${outRefId(ref)} not found`);
      return toUtxo(found);
    };
    this.referenceUtxos = { market: await read(refs.market), account: await read(refs.account) };
  }

  private marketScript(): Script | { reference: Utxo } {
    return this.referenceUtxos
      ? { reference: this.referenceUtxos.market }
      : this.scripts.market.script;
  }

  private accountScript(): Script | { reference: Utxo } {
    return this.referenceUtxos
      ? { reference: this.referenceUtxos.account }
      : this.scripts.account.script;
  }

  private options(input: Chained): BuildOptions {
    return { payer: input.payer, after: input.after, knownUtxos: input.knownUtxos };
  }

  /** The validity part of a transaction that only has an end. */
  private ttl(input: Chained) {
    return input.until === undefined ? [] : [validity({ until: input.until })];
  }

  /** The next vault: `liquid` for the providers, and next to it the fees of `state`. */
  private vaultOutput(vault: VaultView, liquid: bigint, state: VaultState) {
    const value: Record<string, bigint> = {
      lovelace: vault.utxo.value.lovelace,
      [this.scripts.market.vaultUnit]: 1n,
    };
    const held = liquid + state.fees;
    if (held > 0n) value[this.scripts.tusd.unit] = held;
    return output({
      address: this.scripts.market.address,
      value,
      datum: { type: "inline", data: vaultDatum(state) },
      label: "vault",
    });
  }

  // ----------------------------------------------------------- transactions

  /**
   * Put the market and account scripts on chain as reference scripts, in
   * outputs nobody can spend (the market script refuses a UTxO without a
   * datum). Later transactions point at them and stay small.
   */
  deployReferenceScripts = async (input: Chained): Promise<BuiltTx> => {
    return this.builder.build(
      [
        output({
          address: this.scripts.market.address,
          value: {},
          scriptRef: this.scripts.market.script,
          label: "market-script",
        }),
        output({
          address: this.scripts.market.address,
          value: {},
          scriptRef: this.scripts.account.script,
          label: "account-script",
        }),
        ...this.ttl(input),
      ],
      this.options(input),
    );
  };

  /**
   * Mint test tUSD to an address (at most 10,000 per transaction), optionally
   * into a trading account, and optionally with ADA from the payer.
   */
  faucet = async (
    input: Chained & {
      to: string;
      amount: bigint;
      account?: Account;
      /** Plain ADA outputs to send along, in lovelace: test ADA for fees. */
      ada?: bigint[];
    },
  ): Promise<BuiltTx> => {
    return this.builder.build(
      [
        mint.plutus({
          script: this.scripts.tusd.script,
          redeemer: { data: mConStr(0, []) },
          assets: { [NAMES.stable]: input.amount },
        }),
        output({
          address: input.to,
          value: { [this.scripts.tusd.unit]: input.amount },
          datum: input.account
            ? { type: "inline", data: accountData(input.account) }
            : undefined,
          label: "tusd",
        }),
        ...(input.ada ?? []).map((lovelace) => output({ address: input.to, value: { lovelace } })),
        ...this.ttl(input),
      ],
      this.options(input),
    );
  };

  /**
   * Add liquidity to the vault for LP shares, at the entry price: every open
   * position counts as won, so a deposit cannot buy a gain that is about to
   * be booked. The tUSD comes from the payer; with `account`, that much of it
   * comes out of the owner's trading account in the same transaction, which
   * the owner then signs.
   */
  vaultDeposit = async (
    input: Chained & {
      amount: bigint;
      vault?: VaultView;
      settings?: Utxo;
      account?: { utxos: AccountView[]; amount: bigint };
    },
  ): Promise<BuiltTx> => {
    const vault = input.vault ?? (await this.fetchVault());
    const settings = input.settings ?? (await this.fetchSettings());
    const params = await this.fetchParams(settings);
    const { shares, reserved } = vault.state;
    const issued = sharesForDeposit(
      entryNav(vault.liquid, reserved, params.payoutMinBps),
      shares,
      input.amount,
    );
    if (issued <= 0n) throw new Error("The deposit is too small to mint a share");
    if (shares === 0n && issued < MIN_SHARES) {
      throw new Error("The first deposit must be at least 1 tUSD");
    }
    if (input.account !== undefined && input.account.amount > input.amount) {
      throw new Error("More is taken from the trading account than is deposited");
    }
    const script = this.marketScript();
    return this.builder.build(
      [
        ...(input.account ? this.fromAccount(input.account.utxos, input.account.amount) : []),
        spend.plutus({
          utxo: vault.utxo,
          script,
          redeemer: { data: (tx) => marketAction.deposit(tx.output("vault")) },
        }),
        mint.plutus({
          script,
          policyId: this.scripts.market.hash,
          redeemer: { data: MINT_FOLLOW },
          assets: { [NAMES.share]: issued },
        }),
        referenceInput({ utxo: settings }),
        this.vaultOutput(vault, vault.liquid + input.amount, { ...vault.state, shares: shares + issued }),
        ...this.ttl(input),
      ],
      this.options(input),
    );
  };

  /**
   * Ask to take LP shares out of the vault: the shares are locked in a
   * request that can be paid `withdraw_delay_ms` after `until`, the last
   * moment this transaction may land. The shares come from the payer. Returns
   * the request as it will stand on chain.
   */
  vaultRequest = async (
    input: Omit<Chained, "until"> & {
      /** Key hash of who may cancel the request. */
      owner: string;
      /** Where the tUSD is paid. */
      to: string;
      shares: bigint;
      until: number;
      vault?: VaultView;
      settings?: Utxo;
    },
  ): Promise<{ built: BuiltTx; withdrawal: Withdrawal }> => {
    const vault = input.vault ?? (await this.fetchVault());
    const settings = input.settings ?? (await this.fetchSettings());
    const params = await this.fetchParams(settings);
    if (input.shares < MIN_SHARES) throw new Error("A withdrawal is at least 1 share");
    if (input.shares > vault.state.shares) throw new Error("More shares than the vault has issued");
    const until = Math.ceil(input.until / 1_000) * 1_000;
    const withdrawal: Withdrawal = {
      owner: input.owner,
      payout: { address: input.to, datum: null },
      shares: input.shares,
      claimableAt: until + SLOT_MARGIN_MS + params.withdrawDelayMs,
    };
    const script = this.marketScript();
    const built = await this.builder.build(
      [
        spend.plutus({
          utxo: vault.utxo,
          script,
          redeemer: {
            data: (tx) => marketAction.request(tx.output("vault"), tx.output("request")),
          },
        }),
        mint.plutus({
          script,
          policyId: this.scripts.market.hash,
          redeemer: { data: MINT_FOLLOW },
          assets: { [NAMES.request]: 1n },
        }),
        referenceInput({ utxo: settings }),
        this.vaultOutput(vault, vault.liquid, vault.state),
        output({
          address: this.scripts.market.address,
          value: {
            [this.scripts.market.requestUnit]: 1n,
            [this.scripts.market.shareUnit]: input.shares,
          },
          datum: { type: "inline", data: withdrawalDatum(withdrawal) },
          label: "request",
        }),
        validity({ until }),
      ],
      this.options(input),
    );
    return { built, withdrawal };
  };

  /**
   * Pay withdrawal requests that are due: their shares are burnt and each is
   * paid its part of the vault's free funds. Anyone can submit this while
   * little of the vault is at stake (`auto_pay_max_bps`); above that, every
   * request's owner has to sign. `from` is the start of the validity range: a
   * time the chain has reached, at or after every request's `claimableAt`.
   * Returns what each request is paid.
   */
  vaultClaim = async (
    input: Chained & {
      requests: RequestView[];
      from: number;
      /**
       * Key hashes that sign beside the payer. By default every request's
       * owner while the validator asks for them (more than
       * `auto_pay_max_bps` of the vault is at stake), and nobody otherwise.
       */
      signedBy?: string[];
      vault?: VaultView;
      settings?: Utxo;
    },
  ): Promise<{ built: BuiltTx; paid: { id: string; amount: bigint }[] }> => {
    if (input.requests.length === 0) throw new Error("No withdrawal request to pay");
    const vault = input.vault ?? (await this.fetchVault());
    const settings = input.settings ?? (await this.fetchSettings());
    const params = await this.fetchParams(settings);
    const { shares, reserved } = vault.state;
    // The validator walks the inputs in ledger order and takes one payout
    // output per request, in that order, each at the price before.
    const requests = [...input.requests].sort((a, b) => byOutRef(a.utxo, b.utxo));

    let burnt = 0n;
    let total = 0n;
    const paid: { id: string; amount: bigint }[] = [];
    for (const { utxo, withdrawal } of requests) {
      const amount = claimAmount(vault.liquid, shares, withdrawal.shares);
      if (amount <= 0n) throw new Error("These shares redeem nothing right now");
      burnt += withdrawal.shares;
      total += amount;
      paid.push({ id: outRefId(utxo), amount });
    }
    const left = shares - burnt;
    if (left < 0n) throw new Error("More shares than the vault has issued");
    if (left !== 0n && left < MIN_SHARES) {
      throw new Error("A withdrawal must leave at least 1 share, or none");
    }
    if (left === 0n && reserved !== 0n) {
      throw new Error("The last shares cannot leave while positions are open");
    }
    const owners =
      input.signedBy ??
      (quiet(vault.liquid, reserved, params.autoPayMaxBps)
        ? []
        : [...new Set(requests.map((r) => r.withdrawal.owner))]);

    const market = this.marketScript();
    const action = (tx: { output: (label: string) => number }): Data => {
      const first = tx.output("payout-0");
      requests.forEach((_, index) => {
        if (tx.output(`payout-${index}`) !== first + index) {
          throw new Error("Payout outputs are not consecutive");
        }
      });
      return marketAction.withdraw(tx.output("vault"), first);
    };
    const built = await this.builder.build(
      [
        spend.plutus({ utxo: vault.utxo, script: market, redeemer: { data: action } }),
        ...requests.map((view) =>
          spend.plutus({
            utxo: view.utxo,
            script: market,
            redeemer: { data: marketAction.close() },
          }),
        ),
        mint.plutus({
          script: market,
          policyId: this.scripts.market.hash,
          redeemer: { data: MINT_FOLLOW },
          assets: { [NAMES.share]: -burnt, [NAMES.request]: -BigInt(requests.length) },
        }),
        referenceInput({ utxo: settings }),
        this.vaultOutput(vault, vault.liquid - total, { ...vault.state, shares: left }),
        ...requests.map((view, index) =>
          output({
            address: view.withdrawal.payout.address,
            // The ADA the request held goes back with the payment; whoever
            // submits this pays the fee.
            value: {
              lovelace: view.utxo.value.lovelace,
              [this.scripts.tusd.unit]: paid[index]!.amount,
            },
            datum:
              view.withdrawal.payout.datum === null
                ? undefined
                : cborDatum(view.withdrawal.payout.datum),
            label: `payout-${index}`,
          }),
        ),
        ...owners.map((keyHash) => guard.pubKey({ keyHash })),
        validity({ from: input.from, until: input.until }),
      ],
      this.options(input),
    );
    return { built, paid };
  };

  /**
   * Take back withdrawal requests, signed by their owner: the markers are
   * burnt and the shares go to the payer's change.
   */
  vaultCancel = async (
    input: Chained & { requests: RequestView[]; vault?: VaultView },
  ): Promise<BuiltTx> => {
    if (input.requests.length === 0) throw new Error("No withdrawal request to cancel");
    const vault = input.vault ?? (await this.fetchVault());
    const owners = [...new Set(input.requests.map((r) => r.withdrawal.owner))];
    const market = this.marketScript();
    return this.builder.build(
      [
        spend.plutus({
          utxo: vault.utxo,
          script: market,
          redeemer: { data: (tx) => marketAction.cancel(tx.output("vault")) },
        }),
        ...input.requests.map((view) =>
          spend.plutus({
            utxo: view.utxo,
            script: market,
            redeemer: { data: marketAction.close() },
          }),
        ),
        mint.plutus({
          script: market,
          policyId: this.scripts.market.hash,
          redeemer: { data: MINT_FOLLOW },
          assets: { [NAMES.request]: -BigInt(input.requests.length) },
        }),
        this.vaultOutput(vault, vault.liquid, vault.state),
        ...owners.map((keyHash) => guard.pubKey({ keyHash })),
        ...this.ttl(input),
      ],
      this.options(input),
    );
  };

  /**
   * Take the protocol's fees out of the vault, signed by the treasury key of
   * the Settings: `amount` of them (all, when left out) goes to `to`, or to
   * the payer's change. Nothing else of the vault moves.
   */
  collect = async (
    input: Chained & {
      amount?: bigint;
      to?: string;
      vault?: VaultView;
      settings?: Utxo;
      /** Who signs. Left out: the treasury, the only key the validator takes. */
      signedBy?: string[];
    },
  ): Promise<{ built: BuiltTx; amount: bigint }> => {
    const vault = input.vault ?? (await this.fetchVault());
    const settings = input.settings ?? (await this.fetchSettings());
    const params = await this.fetchParams(settings);
    const amount = input.amount ?? vault.state.fees;
    if (amount <= 0n) throw new Error("No fees to collect");
    if (amount > vault.state.fees) throw new Error("More than the fees the vault holds");
    const market = this.marketScript();
    const built = await this.builder.build(
      [
        spend.plutus({
          utxo: vault.utxo,
          script: market,
          redeemer: { data: (tx) => marketAction.collect(tx.output("vault")) },
        }),
        referenceInput({ utxo: settings }),
        this.vaultOutput(vault, vault.liquid, { ...vault.state, fees: vault.state.fees - amount }),
        ...(input.to === undefined
          ? []
          : [output({ address: input.to, value: { [this.scripts.tusd.unit]: amount }, label: "fees" })]),
        ...(input.signedBy ?? [params.treasury]).map((keyHash) => guard.pubKey({ keyHash })),
        ...this.ttl(input),
      ],
      this.options(input),
    );
    return { built, amount };
  };

  /** Move tUSD into a trading account: a new UTxO carrying the account datum. */
  accountFund = async (
    input: Chained & { account: Account; amount: bigint; lovelace?: bigint },
  ): Promise<BuiltTx> => {
    const value: Record<string, bigint> = { [this.scripts.tusd.unit]: input.amount };
    if (input.lovelace !== undefined) value.lovelace = input.lovelace;
    return this.builder.build(
      [
        output({
          address: this.scripts.account.address,
          value,
          datum: { type: "inline", data: accountData(input.account) },
          label: "account",
        }),
        ...this.ttl(input),
      ],
      this.options(input),
    );
  };

  /**
   * Take tUSD out of a trading account, signed by its owner. Spends the given
   * account UTxOs of that owner; what is not withdrawn goes back under the
   * first one's datum, the rest to the payer's change.
   */
  accountWithdraw = async (
    input: Chained & { utxos: AccountView[]; amount: bigint | "all" },
  ): Promise<BuiltTx> => {
    const parts = [...this.fromAccount(input.utxos, input.amount), ...this.ttl(input)];
    return this.builder.build(parts, this.options(input));
  };

  /**
   * The parts that take tUSD out of one owner's trading account: the given
   * account UTxOs are spent under the owner's signature, and what is not taken
   * goes back under the first one's datum. Where the taken tUSD goes is up to
   * the rest of the transaction (the payer's change, or the vault).
   */
  private fromAccount(utxos: AccountView[], take: bigint | "all") {
    const first = utxos[0];
    if (first === undefined) throw new Error("The trading account is empty");
    if (utxos.some((u) => u.account.owner !== first.account.owner)) {
      throw new Error("Withdraw one owner's account at a time");
    }
    const total = utxos.reduce((sum, u) => sum + u.tusd, 0n);
    const amount = take === "all" ? total : take;
    if (amount > total) throw new Error("The trading account holds less than that");
    const script = this.accountScript();
    return [
      ...utxos.map((u) =>
        spend.plutus({ utxo: u.utxo, script, redeemer: { data: ACCOUNT_MANAGE } }),
      ),
      guard.pubKey({ keyHash: first.account.owner }),
      ...(total > amount
        ? [
            output({
              address: this.scripts.account.address,
              value: { [this.scripts.tusd.unit]: total - amount },
              datum: cborDatum(first.datum),
              label: "account",
            }),
          ]
        : []),
    ];
  }

  /**
   * Open a position: the stake comes from a wallet or a trading account, the
   * vault adds the reserve, and the oracle co-signs the strike. The built
   * transaction needs the oracle's signature and the trader's (the wallet's,
   * or the trading key's).
   */
  open = async (input: OpenInput): Promise<{ built: BuiltTx; position: Position }> => {
    const vault = input.vault ?? (await this.fetchVault());
    const settings = input.settings ?? (await this.fetchSettings());
    const { source, stake, reserve } = input;
    // The protocol's fee on the stake: out of the providers' part of the vault
    // into the fees it holds, in this same output.
    const params = await this.fetchParams(settings);
    const fee = protocolFee(stake, params.protocolFeeBps);
    if (!feeOk(stake, reserve, fee, params.protocolFeeBps)) {
      throw new Error("The protocol fee is more than this trade's margin allows");
    }
    if (reserve + fee > vault.liquid) throw new Error("The vault cannot cover this trade right now");

    const first = source.kind === "account" ? source.utxos[0] : undefined;
    if (source.kind === "account") {
      if (first === undefined) throw new Error("The trading account is empty");
      if (source.utxos.some((u) => u.datum !== first.datum)) {
        throw new Error("Trade from one account datum at a time");
      }
    }
    const position: Position = {
      owner: first ? first.account.owner : (source as { owner: string }).owner,
      payout: first
        ? { address: this.scripts.account.address, datum: accountDatumCbor(first.account) }
        : { address: (source as { address: string }).address, datum: null },
      feed: input.feed,
      side: input.side,
      strike: input.strike,
      openedAt: input.openedAt,
      expiry: input.expiry,
      stake,
      reserve,
    };

    const market = this.marketScript();
    const parts = [
      spend.plutus({
        utxo: vault.utxo,
        script: market,
        redeemer: { data: (tx) => marketAction.open(tx.output("vault"), tx.output("position")) },
      }),
      mint.plutus({
        script: market,
        policyId: this.scripts.market.hash,
        redeemer: { data: MINT_FOLLOW },
        assets: { [NAMES.position]: 1n },
      }),
      referenceInput({ utxo: settings }),
      this.vaultOutput(vault, vault.liquid - reserve - fee, {
        shares: vault.state.shares,
        reserved: vault.state.reserved + reserve,
        fees: vault.state.fees + fee,
      }),
      output({
        address: this.scripts.market.address,
        value: {
          [this.scripts.market.positionUnit]: 1n,
          [this.scripts.tusd.unit]: stake + reserve,
        },
        datum: { type: "inline", data: positionDatum(position) },
        label: "position",
      }),
      guard.pubKey({ keyHash: input.oracleKeyHash }),
      validity({ until: input.until }),
    ];

    if (source.kind === "account" && first !== undefined) {
      const total = source.utxos.reduce((sum, u) => sum + u.tusd, 0n);
      if (stake > total) throw new Error("The trading account holds less than the stake");
      const lovelace = source.utxos.reduce((sum, u) => sum + u.utxo.value.lovelace, 0n);
      const back: Record<string, bigint> = { lovelace };
      if (total > stake) back[this.scripts.tusd.unit] = total - stake;
      const account = this.accountScript();
      parts.push(
        ...source.utxos.map((u) =>
          spend.plutus({ utxo: u.utxo, script: account, redeemer: { data: ACCOUNT_TRADE } }),
        ),
        output({
          address: this.scripts.account.address,
          value: back,
          datum: cborDatum(first.datum),
          label: "account",
        }),
        guard.pubKey({
          keyHash: source.signer === "session" ? first.account.session : first.account.owner,
        }),
      );
    }

    const built = await this.builder.build(parts, this.options(input));
    return { built, position };
  };

  /**
   * Decide one expired position against the oracle's signed price at its
   * expiry, WITHOUT the vault: the trader is paid in this transaction, and
   * what is left for the vault stays at the market with the position token
   * until a `settle` (or `refund`) takes it in. It spends nothing anyone else
   * can spend, so nobody can keep it from landing by keeping the vault busy.
   * Anyone can submit this. One position per transaction, paid for from a
   * wallet: the validator refuses any other script input.
   */
  decide = async (
    input: Chained & { position: PositionView; price: SignedPrice; settings?: Utxo },
  ): Promise<{ built: BuiltTx; result: SettleResult }> => {
    const { utxo, position } = input.position;
    const { price } = input;
    if (price.feed !== position.feed || price.time !== position.expiry) {
      throw new Error(`The price is not that of ${position.feed} at ${position.expiry}`);
    }
    const settings = input.settings ?? (await this.fetchSettings());
    const result = resultAt(position.side, position.strike, price.price);
    const paid = outcome(result, position.stake, position.reserve);

    const rest: Record<string, bigint> = { [this.scripts.market.positionUnit]: 1n };
    if (paid.toVault > 0n) rest[this.scripts.tusd.unit] = paid.toVault;
    const parts = [
      spend.plutus({
        utxo,
        script: this.marketScript(),
        redeemer: {
          data: (tx) =>
            marketAction.decide(
              price,
              paid.toTrader > 0n ? tx.output("payout") : 0,
              tx.output("rest"),
            ),
        },
      }),
      referenceInput({ utxo: settings }),
      ...(paid.toTrader > 0n
        ? [
            output({
              address: position.payout.address,
              value: { [this.scripts.tusd.unit]: paid.toTrader },
              datum: position.payout.datum === null ? undefined : cborDatum(position.payout.datum),
              label: "payout",
            }),
          ]
        : []),
      output({
        address: this.scripts.market.address,
        value: rest,
        datum: { type: "inline", data: decidedDatum(position.reserve) },
        label: "rest",
      }),
      ...this.ttl(input),
    ];
    const built = await this.builder.build(parts, this.options(input));
    return { built, result: { id: outRefId(utxo), result, price: price.price } };
  };

  /**
   * Settle expired positions against oracle-signed prices at their expiry,
   * and take in the positions already decided without the vault (`decided`;
   * with no position to settle, this only takes those in). Anyone can submit
   * this. Returns how each position ended.
   */
  settle = async (
    input: CloseInput & { prices: SignedPrice[] },
  ): Promise<{ built: BuiltTx; results: SettleResult[] }> => {
    const used = new Map<string, SignedPrice>();
    const results: SettleResult[] = [];
    const built = await this.close(input, "settle", (view) => {
      const { position } = view;
      const signed = input.prices.find(
        (p) => p.feed === position.feed && p.time === position.expiry,
      );
      if (signed === undefined) {
        throw new Error(`No signed price for ${position.feed} at ${position.expiry}`);
      }
      used.set(`${signed.feed}@${signed.time}`, signed);
      const result = resultAt(position.side, position.strike, signed.price);
      results.push({ id: outRefId(view.utxo), result, price: signed.price });
      return result;
    }, () => [...used.values()]);
    return { built, results };
  };

  /**
   * Refund positions the oracle never priced, once `refund_delay_ms` has
   * passed since their expiry: stake back to the trader, reserve back to the
   * vault. `from` is the start of the validity range: a time the chain has
   * reached, after every position's expiry plus the delay.
   */
  refund = async (input: CloseInput & { from: number }): Promise<BuiltTx> => {
    return this.close(input, "refund", () => "refund", () => [], input.from);
  };

  private async close(
    input: CloseInput,
    kind: "settle" | "refund",
    resolve: (view: PositionView) => Result | "refund",
    prices: () => SignedPrice[],
    from?: number,
  ): Promise<BuiltTx> {
    const decided = input.decided ?? [];
    if (input.positions.length === 0 && decided.length === 0) {
      throw new Error("No position to close");
    }
    const vault = input.vault ?? (await this.fetchVault());
    const settings = input.settings ?? (await this.fetchSettings());
    // The validator walks the inputs in ledger order and takes one payout
    // output per paid position, in that order.
    const positions = [...input.positions].sort((a, b) => byOutRef(a.utxo, b.utxo));

    let toVault = 0n;
    let released = 0n;
    const payouts: { address: string; datum: string | null; amount: bigint }[] = [];
    for (const view of positions) {
      const { position } = view;
      const paid = outcome(resolve(view), position.stake, position.reserve);
      toVault += paid.toVault;
      released += position.reserve;
      if (paid.toTrader > 0n) payouts.push({ ...position.payout, amount: paid.toTrader });
    }
    // A decided position has paid its trader: the vault takes what it holds.
    for (const view of decided) {
      toVault += view.held;
      released += view.reserve;
    }

    const market = this.marketScript();
    const action = (tx: { output: (label: string) => number }): Data => {
      const vaultOut = tx.output("vault");
      const first = payouts.length > 0 ? tx.output("payout-0") : 0;
      payouts.forEach((_, index) => {
        if (tx.output(`payout-${index}`) !== first + index) {
          throw new Error("Payout outputs are not consecutive");
        }
      });
      return kind === "settle"
        ? marketAction.settle(vaultOut, first, prices())
        : marketAction.refund(vaultOut, first);
    };

    const parts = [
      spend.plutus({ utxo: vault.utxo, script: market, redeemer: { data: action } }),
      ...[...positions, ...decided].map((view) =>
        spend.plutus({
          utxo: view.utxo,
          script: market,
          redeemer: { data: marketAction.close() },
        }),
      ),
      mint.plutus({
        script: market,
        policyId: this.scripts.market.hash,
        redeemer: { data: MINT_FOLLOW },
        assets: { [NAMES.position]: -BigInt(positions.length + decided.length) },
      }),
      referenceInput({ utxo: settings }),
      this.vaultOutput(vault, vault.liquid + toVault, {
        ...vault.state,
        reserved: vault.state.reserved - released,
      }),
      ...payouts.map((payout, index) =>
        output({
          address: payout.address,
          value: { [this.scripts.tusd.unit]: payout.amount },
          datum: payout.datum === null ? undefined : cborDatum(payout.datum),
          label: `payout-${index}`,
        }),
      ),
      ...(from === undefined ? this.ttl(input) : [validity({ from, until: input.until })]),
    ];
    return this.builder.build(parts, this.options(input));
  }
}

/** The market's parameters, from a deployment. */
export function marketParams(deployment: Deployment, networkId: number): MarketParams {
  const settings = settingsRefFor(deployment.settings, networkId);
  return {
    seed: deployment.market.seed,
    settingsPolicy: settings.policyId,
    settingsTokenName: settings.tokenName,
  };
}

/**
 * Build the transaction that creates the market: it spends a UTxO of the
 * payer as the one-shot seed, mints the vault's state token and locks it in
 * an empty vault. Returns the built, UNSIGNED transaction and the market part
 * of the deployment to persist once it is submitted.
 */
export async function launchMarket(input: {
  provider: ChainProvider;
  network: NetworkInput;
  payer: Payer;
  settings: SettingsDeployment;
  after?: readonly BuiltTxData[];
}): Promise<{ built: BuiltTx; market: Deployment["market"] }> {
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { utxos } = await builder.readPayer(input.payer);
  const spent = new Set((input.after ?? []).flatMap((tx) => tx.inputs.map(outRefId)));
  const seed = utxos.find((u) => !spent.has(outRefId(u)));
  if (seed === undefined) throw new Error("No UTxOs found in wallet");
  const market = { seed: { txHash: seed.txHash, outputIndex: seed.outputIndex } };
  const networkId = networkConfig(input.network).networkId === 1 ? 1 : 0;
  const scripts = protocolScripts(
    marketParams({ settings: input.settings, market }, networkId),
    input.network,
  );
  const built = await builder.build(
    [
      spend.pubKey({ utxo: seed, label: "seed" }),
      mint.plutus({
        script: scripts.market.script,
        redeemer: { data: MINT_INIT },
        assets: { [NAMES.vault]: 1n },
      }),
      output({
        address: scripts.market.address,
        value: { lovelace: VAULT_LOVELACE, [scripts.market.vaultUnit]: 1n },
        datum: { type: "inline", data: vaultDatum({ shares: 0n, reserved: 0n, fees: 0n }) },
        label: "vault",
      }),
    ],
    { payer: input.payer, after: input.after },
  );
  return { built, market };
}
