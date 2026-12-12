import { ed25519 } from "@noble/curves/ed25519";
import { blake2b } from "@noble/hashes/blake2b";
import { bech32 } from "bech32";

import { fromHex, isHex, toHex } from "./hex";

// Keys and addresses, with no wasm: Ed25519 from @noble/curves, BLAKE2b from
// @noble/hashes. A Cardano key hash is BLAKE2b-224 of the 32-byte public key;
// an enterprise address is one header byte (0x60 testnet, 0x61 mainnet)
// followed by that hash, in bech32 with the prefix addr_test or addr.

/** A fresh 32-byte Ed25519 private key (seed), as hex. */
export function newKey(): string {
  const seed = new Uint8Array(32);
  crypto.getRandomValues(seed);
  return toHex(seed);
}

/** The 32-byte public key of a private key, as hex. */
export function publicKey(privateKey: string): string {
  return toHex(ed25519.getPublicKey(fromHex(privateKey)));
}

/** BLAKE2b-224 of a public key: the key hash scripts and addresses use. */
export function keyHash(publicKeyHex: string): string {
  return toHex(blake2b(fromHex(publicKeyHex), { dkLen: 28 }));
}

/** The enterprise address (payment key only, no stake part) of a key hash. */
export function enterpriseAddress(keyHashHex: string, mainnet = false): string {
  if (!isHex(keyHashHex, 28)) throw new Error("A key hash is 28 bytes");
  const bytes = new Uint8Array(29);
  bytes[0] = mainnet ? 0x61 : 0x60;
  bytes.set(fromHex(keyHashHex), 1);
  return bech32.encode(mainnet ? "addr" : "addr_test", bech32.toWords(bytes), 1023);
}

/** The bytes of an address given in bech32 or in hex (as CIP-30 wallets give it). */
export function addressBytes(address: string): Uint8Array {
  if (isHex(address) && address.length >= 58) return fromHex(address);
  const decoded = bech32.decode(address, 1023);
  return Uint8Array.from(bech32.fromWords(decoded.words));
}

/** An address in bech32, whichever form it came in. */
export function toBech32Address(address: string): string {
  const bytes = addressBytes(address);
  const mainnet = ((bytes[0] ?? 0) & 0x0f) === 1;
  return bech32.encode(mainnet ? "addr" : "addr_test", bech32.toWords(bytes), 1023);
}

/** 0 for a testnet address, 1 for mainnet. */
export function addressNetwork(address: string): number {
  return (addressBytes(address)[0] ?? 0) & 0x0f;
}

/**
 * The payment key hash of a Shelley address: bytes 1 to 28. Throws for an
 * address paid to a script (types 1, 3, 5, 7) or one too short to hold a hash.
 */
export function paymentKeyHash(address: string): string {
  const bytes = addressBytes(address);
  const type = (bytes[0] ?? 0xff) >> 4;
  if (bytes.length < 29 || type > 7 || type % 2 === 1) {
    throw new Error("This address has no payment key");
  }
  return toHex(bytes.slice(1, 29));
}

/** Ed25519 signature of the 32 bytes of a transaction hash, as hex. */
export function signTxHash(privateKey: string, txHash: string): string {
  if (!isHex(txHash, 32)) throw new Error("A transaction hash is 32 bytes");
  return toHex(ed25519.sign(fromHex(txHash), fromHex(privateKey)));
}

export function verifyTxHash(publicKeyHex: string, txHash: string, signature: string): boolean {
  try {
    return ed25519.verify(fromHex(signature), fromHex(txHash), fromHex(publicKeyHex));
  } catch {
    return false;
  }
}

/**
 * Ed25519 signature of a text (its UTF-8 bytes), as hex. Never of a bare
 * transaction hash: what is signed here is a readable line that starts with
 * what it is for, so it cannot pass for a transaction.
 */
export function signText(privateKey: string, text: string): string {
  return toHex(ed25519.sign(new TextEncoder().encode(text), fromHex(privateKey)));
}

export function verifyText(publicKeyHex: string, text: string, signature: string): boolean {
  try {
    return ed25519.verify(fromHex(signature), new TextEncoder().encode(text), fromHex(publicKeyHex));
  } catch {
    return false;
  }
}
