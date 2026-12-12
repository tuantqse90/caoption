import { ed25519 } from "@noble/curves/ed25519";
import { blake2b } from "@noble/hashes/blake2b";
import { bytesToHex, hexToBytes, randomBytes } from "@noble/hashes/utils";

import type { SignedPrice } from "../protocol/codec.js";
import { PRICE_SCALE } from "../protocol/scripts.js";

// The oracle's signed price, as on-chain/lib/tick/oracle.ak verifies it: an
// Ed25519 signature over
//   "TICK" ‖ len(feed) (1 byte) ‖ feed ‖ time (8 bytes BE) ‖ price (8 bytes BE)

const DOMAIN = new TextEncoder().encode("TICK");

function bigEndian(value: bigint, size: number): Uint8Array {
  if (value < 0n || value >= 1n << BigInt(size * 8)) {
    throw new Error(`${value} does not fit in ${size} bytes`);
  }
  const out = new Uint8Array(size);
  let rest = value;
  for (let i = size - 1; i >= 0; i--) {
    out[i] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  return out;
}

/** The bytes the oracle signs for a feed, a time (POSIX ms) and a price. */
export function priceMessage(feed: string, time: number, price: bigint): Uint8Array {
  const name = new TextEncoder().encode(feed);
  if (name.length === 0 || name.length > 32) throw new Error("A feed name is 1 to 32 bytes");
  const out = new Uint8Array(DOMAIN.length + 1 + name.length + 16);
  out.set(DOMAIN, 0);
  out[DOMAIN.length] = name.length;
  out.set(name, DOMAIN.length + 1);
  out.set(bigEndian(BigInt(time), 8), DOMAIN.length + 1 + name.length);
  out.set(bigEndian(price, 8), DOMAIN.length + 9 + name.length);
  return out;
}

/** An Ed25519 key as the oracle and a trading key use it. Keys are hex. */
export type KeyPair = { secretKey: string; publicKey: string; keyHash: string };

/** The key hash of a public key: blake2b-224, as in a Cardano address. */
export function keyHashOf(publicKey: string): string {
  return bytesToHex(blake2b(hexToBytes(publicKey), { dkLen: 28 }));
}

/** The key pair of a 32-byte secret key (hex). */
export function keyPairFrom(secretKey: string): KeyPair {
  const publicKey = bytesToHex(ed25519.getPublicKey(hexToBytes(secretKey)));
  return { secretKey, publicKey, keyHash: keyHashOf(publicKey) };
}

export function generateKeyPair(): KeyPair {
  return keyPairFrom(bytesToHex(randomBytes(32)));
}

/** Sign a price for a feed at a time. */
export function signPrice(secretKey: string, feed: string, time: number, price: bigint): SignedPrice {
  const signature = ed25519.sign(priceMessage(feed, time, price), hexToBytes(secretKey));
  return { feed, time, price, signature: bytesToHex(signature) };
}

export function verifyPrice(publicKey: string, signed: SignedPrice): boolean {
  return ed25519.verify(
    hexToBytes(signed.signature),
    priceMessage(signed.feed, signed.time, signed.price),
    hexToBytes(publicKey),
  );
}

/** Sign the 32 bytes of a transaction hash, as a vkey witness needs. */
export function signTxHash(secretKey: string, txHash: string): { vkey: string; signature: string } {
  const signature = ed25519.sign(hexToBytes(txHash), hexToBytes(secretKey));
  return {
    vkey: bytesToHex(ed25519.getPublicKey(hexToBytes(secretKey))),
    signature: bytesToHex(signature),
  };
}

/** A price as the chain holds it: times 10^8, rounded. */
export function toChainPrice(price: number): bigint {
  return BigInt(Math.round(price * PRICE_SCALE));
}

export function fromChainPrice(price: bigint): number {
  return Number(price) / PRICE_SCALE;
}
