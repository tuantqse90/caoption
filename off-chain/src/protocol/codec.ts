import {
  type Data,
  deserializeAddress,
  deserializeDatum,
  mConStr,
  pubKeyAddress,
  scriptAddress,
  serializeAddressObj,
  serializeData,
} from "@meshsdk/core";

import type { Side } from "./math.js";

// Datums and redeemers of the protocol, to and from Plutus data. The layouts
// are those of on-chain/lib/tick/types.ak (see the blueprint's definitions).
// Encoders return Mesh `Data` (hex strings are byte arrays); decoders read the
// JSON form `deserializeDatum` gives.

// ------------------------------------------------------------------- shapes

export type Account = {
  owner: string;
  session: string;
  sessionExpiry: number;
};

/** Where a position pays: an address, and the inline datum CBOR it needs. */
export type Payout = {
  address: string;
  /** CBOR hex of the datum the payout output must carry, or null. */
  datum: string | null;
};

export type Position = {
  owner: string;
  payout: Payout;
  /** The feed id as text, e.g. "ADA/USD". */
  feed: string;
  side: Side;
  strike: bigint;
  openedAt: number;
  expiry: number;
  stake: bigint;
  reserve: bigint;
};

export type VaultState = {
  shares: bigint;
  reserved: bigint;
  /**
   * tUSD in the vault UTxO that is the protocol's: the fees of the positions
   * opened so far, less what the treasury collected. Not the providers'.
   */
  fees: bigint;
};

/** A liquidity provider's notice that shares are leaving the vault. */
export type Withdrawal = {
  /** Key hash of who may cancel it, and take the exit price at any time. */
  owner: string;
  payout: Payout;
  /** The LP shares locked next to the datum. */
  shares: bigint;
  /** From this time on (POSIX ms) it can be paid. */
  claimableAt: number;
};

export type MarketDatum =
  | { kind: "vault"; vault: VaultState }
  | { kind: "position"; position: Position }
  | { kind: "withdrawal"; withdrawal: Withdrawal }
  /** A position decided without the vault: the reserve the vault releases when it takes it in. */
  | { kind: "decided"; reserve: bigint };

export type SignedPrice = {
  feed: string;
  time: number;
  price: bigint;
  /** Ed25519 signature, 64 bytes hex. */
  signature: string;
};

/** The protocol parameters held in the Settings UTxO. */
export type Params = {
  paused: boolean;
  /** Oracle Ed25519 public key, 32 bytes hex. */
  oracle: string;
  payoutMinBps: number;
  payoutMaxBps: number;
  minStake: bigint;
  maxStake: bigint;
  maxExposureBps: number;
  minLeadMs: number;
  maxDurationMs: number;
  maxQuoteAgeMs: number;
  refundDelayMs: number;
  /** The least time between a withdrawal request and its payment. */
  withdrawDelayMs: number;
  /**
   * A due request is paid without its owner's signature only while at most
   * this part of the vault is set aside for open positions.
   */
  autoPayMaxBps: number;
  /**
   * The protocol's fee on every stake, in basis points, set aside in the vault
   * when a position opens. The validator refuses more than 200 (2%).
   */
  protocolFeeBps: number;
  /** Payment key hash that may collect the fees. */
  treasury: string;
};

// ------------------------------------------------------------------ helpers

const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder();

export function textToHex(text: string): string {
  return Array.from(utf8.encode(text), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function hexToText(hex: string): string {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return fromUtf8.decode(bytes);
}

type Json = {
  constructor?: number | bigint;
  fields?: Json[];
  int?: number | bigint;
  bytes?: string;
  list?: Json[];
};

/** A Plutus constructor index. Every JS object has `constructor`: check its type. */
function tag(value: Json | undefined): number {
  const index = value?.constructor;
  if (typeof index !== "number" && typeof index !== "bigint") {
    throw new Error("Expected a constructor in Plutus data");
  }
  return Number(index);
}

function field(value: Json, index: number): Json {
  const found = value.fields?.[index];
  if (found === undefined) throw new Error(`Plutus data has no field ${index}`);
  return found;
}

function int(value: Json): bigint {
  if (value.int === undefined) throw new Error("Expected an integer in Plutus data");
  return BigInt(value.int);
}

function bytes(value: Json): string {
  if (typeof value.bytes !== "string") throw new Error("Expected bytes in Plutus data");
  return value.bytes;
}

const bool = (value: boolean): Data => mConStr(value ? 1 : 0, []);

// ---------------------------------------------------------------- addresses

/** A bech32 address as the Plutus `Address` record. */
export function addressData(address: string): Data {
  const parts = deserializeAddress(address);
  const payment = parts.scriptHash
    ? mConStr(1, [parts.scriptHash])
    : mConStr(0, [parts.pubKeyHash]);
  let stake: Data = mConStr(1, []);
  if (parts.stakeCredentialHash) {
    stake = mConStr(0, [mConStr(0, [mConStr(0, [parts.stakeCredentialHash])])]);
  } else if (parts.stakeScriptCredentialHash) {
    stake = mConStr(0, [mConStr(0, [mConStr(1, [parts.stakeScriptCredentialHash])])]);
  }
  return mConStr(0, [payment, stake]);
}

function decodeAddress(value: Json, networkId: number): string {
  const payment = field(value, 0);
  const stake = field(value, 1);
  let stakeHash: string | undefined;
  let stakeIsScript = false;
  if (tag(stake) === 0) {
    const referenced = field(stake, 0);
    if (tag(referenced) !== 0) throw new Error("Pointer addresses are not supported");
    const credential = field(referenced, 0);
    stakeHash = bytes(field(credential, 0));
    stakeIsScript = tag(credential) === 1;
  }
  const hash = bytes(field(payment, 0));
  const object =
    tag(payment) === 1
      ? scriptAddress(hash, stakeHash, stakeIsScript)
      : pubKeyAddress(hash, stakeHash, stakeIsScript);
  return serializeAddressObj(object, networkId);
}

// ------------------------------------------------------------------ account

export function accountData(account: Account): Data {
  return mConStr(0, [account.owner, account.session, account.sessionExpiry]);
}

/** The account datum's CBOR: what a payout into the account must carry. */
export function accountDatumCbor(account: Account): string {
  return serializeData(accountData(account));
}

export function decodeAccount(datumCbor: string): Account {
  const json = deserializeDatum<Json>(datumCbor);
  return {
    owner: bytes(field(json, 0)),
    session: bytes(field(json, 1)),
    sessionExpiry: Number(int(field(json, 2))),
  };
}

export const ACCOUNT_MANAGE: Data = mConStr(0, []);
export const ACCOUNT_TRADE: Data = mConStr(1, []);

// ------------------------------------------------------------------- market

/**
 * Plutus data given as CBOR, as Mesh `Data`. A datum inside a datum (the
 * payout's) has to be the same data as the output's own datum; decoding the
 * CBOR back into Mesh's form keeps the two equal on chain.
 */
function dataFromCbor(cbor: string): Data {
  const convert = (json: Json): Data => {
    if (json.int !== undefined) return BigInt(json.int);
    if (typeof json.bytes === "string") return json.bytes;
    if (json.list !== undefined) return json.list.map(convert);
    if (json.fields !== undefined) return mConStr(tag(json), json.fields.map(convert));
    throw new Error("Unsupported Plutus data in a payout datum");
  };
  return convert(deserializeDatum<Json>(cbor));
}

function payoutData(payout: Payout): Data {
  const datum: Data =
    payout.datum === null ? mConStr(1, []) : mConStr(0, [dataFromCbor(payout.datum)]);
  return mConStr(0, [addressData(payout.address), datum]);
}

function decodePayout(json: Json, networkId: number): Payout {
  const datum = field(json, 1);
  return {
    address: decodeAddress(field(json, 0), networkId),
    datum: tag(datum) === 0 ? serializeData(field(datum, 0) as object, "JSON") : null,
  };
}

function positionData(position: Position): Data {
  return mConStr(0, [
    position.owner,
    payoutData(position.payout),
    textToHex(position.feed),
    mConStr(position.side === "higher" ? 0 : 1, []),
    position.strike,
    position.openedAt,
    position.expiry,
    position.stake,
    position.reserve,
  ]);
}

export function vaultDatum(vault: VaultState): Data {
  return mConStr(0, [vault.shares, vault.reserved, vault.fees]);
}

export function positionDatum(position: Position): Data {
  return mConStr(1, [positionData(position)]);
}

/** What a position decided without the vault leaves at the market, next to its token. */
export function decidedDatum(reserve: bigint): Data {
  return mConStr(3, [reserve]);
}

export function withdrawalDatum(withdrawal: Withdrawal): Data {
  return mConStr(2, [
    mConStr(0, [
      withdrawal.owner,
      payoutData(withdrawal.payout),
      withdrawal.shares,
      withdrawal.claimableAt,
    ]),
  ]);
}

function decodeWithdrawal(json: Json, networkId: number): Withdrawal {
  return {
    owner: bytes(field(json, 0)),
    payout: decodePayout(field(json, 1), networkId),
    shares: int(field(json, 2)),
    claimableAt: Number(int(field(json, 3))),
  };
}

function decodePosition(json: Json, networkId: number): Position {
  return {
    owner: bytes(field(json, 0)),
    payout: decodePayout(field(json, 1), networkId),
    feed: hexToText(bytes(field(json, 2))),
    side: tag(field(json, 3)) === 0 ? "higher" : "lower",
    strike: int(field(json, 4)),
    openedAt: Number(int(field(json, 5))),
    expiry: Number(int(field(json, 6))),
    stake: int(field(json, 7)),
    reserve: int(field(json, 8)),
  };
}

export function decodeMarketDatum(datumCbor: string, networkId: number): MarketDatum {
  const json = deserializeDatum<Json>(datumCbor);
  const kind = tag(json);
  if (kind === 0) {
    return {
      kind: "vault",
      vault: { shares: int(field(json, 0)), reserved: int(field(json, 1)), fees: int(field(json, 2)) },
    };
  }
  if (kind === 1) {
    return { kind: "position", position: decodePosition(field(json, 0), networkId) };
  }
  if (kind === 2) {
    return { kind: "withdrawal", withdrawal: decodeWithdrawal(field(json, 0), networkId) };
  }
  if (kind === 3) {
    return { kind: "decided", reserve: int(field(json, 0)) };
  }
  throw new Error("Not a market datum");
}

export const MINT_INIT: Data = mConStr(0, []);
export const MINT_FOLLOW: Data = mConStr(1, []);

const signedPriceData = (p: SignedPrice): Data =>
  mConStr(0, [textToHex(p.feed), p.time, p.price, p.signature]);

export const marketAction = {
  deposit: (vaultOut: number): Data => mConStr(0, [vaultOut]),
  /** Pay the withdrawal requests among the inputs. */
  withdraw: (vaultOut: number, payoutsFrom: number): Data => mConStr(1, [vaultOut, payoutsFrom]),
  open: (vaultOut: number, positionOut: number): Data => mConStr(2, [vaultOut, positionOut]),
  settle: (vaultOut: number, payoutsFrom: number, prices: SignedPrice[]): Data =>
    mConStr(3, [vaultOut, payoutsFrom, prices.map(signedPriceData)]),
  refund: (vaultOut: number, payoutsFrom: number): Data => mConStr(4, [vaultOut, payoutsFrom]),
  /** The redeemer of a position input, decided or not, and of a withdrawal request input. */
  close: (): Data => mConStr(5, []),
  request: (vaultOut: number, requestOut: number): Data => mConStr(6, [vaultOut, requestOut]),
  cancel: (vaultOut: number): Data => mConStr(7, [vaultOut]),
  /**
   * The redeemer of a position input closed on its own, without the vault, at
   * the oracle's price for its expiry: the trader is paid at `payoutOut`, the
   * vault's part waits at `restOut`.
   */
  decide: (price: SignedPrice, payoutOut: number, restOut: number): Data =>
    mConStr(8, [signedPriceData(price), payoutOut, restOut]),
  /** Take the protocol's fees out of the vault: the treasury signs. */
  collect: (vaultOut: number): Data => mConStr(9, [vaultOut]),
};

// ----------------------------------------------------------------- settings

/** `ProtocolSettings { params }`: a record of one field, as Settings needs. */
export function paramsData(params: Params): Data {
  return mConStr(0, [
    mConStr(0, [
      bool(params.paused),
      params.oracle,
      params.payoutMinBps,
      params.payoutMaxBps,
      params.minStake,
      params.maxStake,
      params.maxExposureBps,
      params.minLeadMs,
      params.maxDurationMs,
      params.maxQuoteAgeMs,
      params.refundDelayMs,
      params.withdrawDelayMs,
      params.autoPayMaxBps,
      params.protocolFeeBps,
      params.treasury,
    ]),
  ]);
}

export function decodeParams(json: Json): Params {
  if (tag(json) !== 0) throw new Error("Settings value is not a ProtocolSettings record");
  const record = field(json, 0);
  const flag = tag(field(record, 0));
  if (flag !== 0 && flag !== 1) throw new Error("Settings pause flag is not a Bool");
  const number = (index: number) => Number(int(field(record, index)));
  return {
    paused: flag === 1,
    oracle: bytes(field(record, 1)),
    payoutMinBps: number(2),
    payoutMaxBps: number(3),
    minStake: int(field(record, 4)),
    maxStake: int(field(record, 5)),
    maxExposureBps: number(6),
    minLeadMs: number(7),
    maxDurationMs: number(8),
    maxQuoteAgeMs: number(9),
    refundDelayMs: number(10),
    withdrawDelayMs: number(11),
    autoPayMaxBps: number(12),
    protocolFeeBps: number(13),
    treasury: bytes(field(record, 14)),
  };
}

export type { Json as PlutusJson };
