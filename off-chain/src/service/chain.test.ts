import type { BuiltTx } from "@meshsdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { NodeProvider } from "../node.js";
import type { Tick } from "../protocol/tick.js";
import { Chain } from "./chain.js";

// The vault is one UTxO that anyone can spend. A transaction of the service
// that stands on a vault output someone else spent first can never land: the
// chain view has to see that from the chain itself, give the transaction up at
// once, and never give one up without proof.

// Any address and any token will do for the vault here.
const MARKET =
  "addr_test1qrz7qx6ax4pglvegzwxsau9whzle30emnra3x9xehwq36k9d309zjg6xv5c23dp4jzc2rvqemc49pyf2zrxgrj64lkys765avg";
const VAULT = "ab".repeat(28) + "5641554c54";
const POSITION = "ab".repeat(28) + "504f53";
const REQUEST = "ab".repeat(28) + "574452";
const hash = (tag: string) => tag.padEnd(64, "0");
const ref = (tag: string, index = 0) => `${hash(tag)}#${index}`;

type Out = { txHash: string; outputIndex: number; address: string; value: Record<string, bigint> };
const vaultAt = (tag: string): Out => ({
  txHash: hash(tag),
  outputIndex: 0,
  address: MARKET,
  value: { lovelace: 2_000_000n, [VAULT]: 1n },
});

/** A transaction of the service: it spends one vault output and makes the next. */
function tx(tag: string, spends: Out, other: Out[] = []): BuiltTx {
  return {
    txHash: hash(tag),
    inputs: [spends, ...other],
    outputs: [vaultAt(tag), { txHash: hash(tag), outputIndex: 1, address: MARKET, value: { lovelace: 1n } }],
    submit: async () => {},
  } as unknown as BuiltTx;
}

/** A chain as a provider reports it: the vault now, and what each transaction in a block spent. */
function world() {
  const state = {
    vault: vaultAt("a0") as Out | undefined,
    /** Transactions in a block, with the vault output each spent. */
    blocks: new Map<string, string | null>(),
    /** The positions and the withdrawal requests at the market. */
    held: [] as Out[],
    asked: [] as string[],
    broken: false,
    /** The provider does not answer for the market's UTxOs. */
    silent: false,
    time: 0,
  };
  const provider = {
    fetchAddressUTxOs: async (_address: string, unit?: string) => {
      if (unit !== VAULT) {
        if (state.silent) throw new Error("no answer");
        return state.held
          .filter((out) => unit !== undefined && (out.value[unit] ?? 0n) > 0n)
          .map((out) => ({
            input: { txHash: out.txHash, outputIndex: out.outputIndex },
            output: {
              address: MARKET,
              amount: Object.entries(out.value).map(([u, quantity]) => ({ unit: u, quantity: quantity.toString() })),
            },
          }));
      }
      return state.vault === undefined
        ? []
        : [
            {
              input: { txHash: state.vault.txHash, outputIndex: state.vault.outputIndex },
              output: { address: MARKET, amount: [{ unit: "lovelace", quantity: "2000000" }, { unit: VAULT, quantity: "1" }] },
            },
          ];
    },
    fetchUTxOs: async (txHash: string) => (state.blocks.has(txHash) ? [{}] : []),
    get: async (path: string) => {
      state.asked.push(path);
      if (state.broken) throw new Error("no answer");
      if (path === "blocks/latest") return { time: state.time };
      const txHash = /^txs\/([0-9a-z]{64})\/utxos$/.exec(path)?.[1];
      const spent = txHash === undefined ? undefined : state.blocks.get(txHash);
      if (spent === undefined) throw new Error("not found");
      const [from, index] = spent === null ? [hash("ff"), "0"] : spent.split("#");
      return {
        inputs: [
          { tx_hash: hash("fe"), output_index: 3, amount: [{ unit: "lovelace", quantity: "5000000" }] },
          // Collateral that happens to hold the token would not count.
          { tx_hash: hash("fd"), output_index: 0, collateral: true, amount: [{ unit: VAULT, quantity: "1" }] },
          ...(spent === null
            ? []
            : [{ tx_hash: from, output_index: Number(index), amount: [{ unit: VAULT, quantity: "1" }] }]),
        ],
        outputs: [],
      };
    },
  };
  const tick = { scripts: { market: { address: MARKET, vaultUnit: VAULT, positionUnit: POSITION, requestUnit: REQUEST } } };
  const chain = new Chain(tick as unknown as Tick, provider as unknown as NodeProvider, 60_000, true);
  /** Someone else's transaction lands: it spends the vault at `spends` and makes a new one. */
  const lands = (tag: string, spends: string) => {
    state.blocks.set(hash(tag), spends);
    state.vault = vaultAt(tag);
  };
  return { state, chain, lands };
}

const until = () => Date.now() + 300_000;

describe("a settlement someone else has outrun", () => {
  it("is given up as soon as the chain shows its vault spent", async () => {
    const { chain, lands } = world();
    const settle = tx("b1", vaultAt("a0"));
    await chain.submit(settle, until());
    expect(await chain.poll()).toMatchObject({ confirmed: [], failed: [] });

    lands("e1", ref("a0"));
    const result = await chain.poll();
    expect(result.failed.map((p) => p.built.txHash)).toEqual([hash("b1")]);
    expect([...result.outrun]).toEqual([hash("b1")]);
    expect(chain.has(hash("b1"))).toBe(false);
    // Its outputs are gone from the view with it.
    expect(chain.after()).toEqual([]);
  });

  it("is found behind several transactions of someone else", async () => {
    const { chain, lands } = world();
    await chain.submit(tx("b1", vaultAt("a0")), until());
    lands("e1", ref("a0"));
    lands("e2", ref("e1"));
    lands("e3", ref("e2"));
    const result = await chain.poll();
    expect([...result.outrun]).toEqual([hash("b1")]);
  });

  it("takes with it everything built on it", async () => {
    const { chain, lands } = world();
    const settle = tx("b1", vaultAt("a0"));
    const trade = tx("b2", vaultAt("b1"));
    const unrelated = { ...tx("b3", vaultAt("zz")), inputs: [{ txHash: hash("77"), outputIndex: 0, address: MARKET, value: { lovelace: 1n } }] };
    await chain.submit(settle, until());
    await chain.submit(trade, until());
    await chain.submit(unrelated as unknown as BuiltTx, until());
    lands("e1", ref("a0"));
    const result = await chain.poll();
    expect(result.failed.map((p) => p.built.txHash).sort()).toEqual([hash("b1"), hash("b2")]);
    // Only the one that was outrun is reported as such; the other fell with it.
    expect([...result.outrun]).toEqual([hash("b1")]);
    expect(chain.has(hash("b3"))).toBe(true);
  });

  it("is left alone while the vault it stands on is still there", async () => {
    const { chain, state } = world();
    await chain.submit(tx("b1", vaultAt("a0")), until());
    for (let i = 0; i < 3; i++) expect((await chain.poll()).failed).toEqual([]);
    // Nothing had to be asked about any transaction's inputs.
    expect(state.asked.filter((path) => path.startsWith("txs/"))).toEqual([]);
  });

  it("is left alone when it lands itself", async () => {
    const { chain, state } = world();
    await chain.submit(tx("b1", vaultAt("a0")), until());
    await chain.submit(tx("b2", vaultAt("b1")), until());
    state.blocks.set(hash("b1"), ref("a0"));
    state.vault = vaultAt("b1");
    const result = await chain.poll();
    expect(result.confirmed.map((p) => p.built.txHash)).toEqual([hash("b1")]);
    expect(result.failed).toEqual([]);
    expect(chain.has(hash("b2"))).toBe(true);
  });

  it("is outrun when someone spends the vault our last transaction made", async () => {
    const { chain, state, lands } = world();
    await chain.submit(tx("b1", vaultAt("a0")), until());
    state.blocks.set(hash("b1"), ref("a0"));
    state.vault = vaultAt("b1");
    await chain.poll();
    await chain.submit(tx("b2", vaultAt("b1")), until());
    lands("e1", ref("b1"));
    const result = await chain.poll();
    expect([...result.outrun]).toEqual([hash("b2")]);
    // The one in a block stays.
    expect(chain.has(hash("b1"))).toBe(true);
  });

  it("is not given up on a provider that lags behind", async () => {
    const { chain, state } = world();
    // Our first transaction is in a block; the second stands on it.
    await chain.submit(tx("b1", vaultAt("a0")), until());
    state.blocks.set(hash("b1"), ref("a0"));
    await chain.poll();
    await chain.submit(tx("b2", vaultAt("b1")), until());
    // The address index still shows the vault from before both, and the one
    // before that: neither was made by spending what the second stands on.
    state.blocks.set(hash("a0"), ref("9f"));
    state.blocks.set(hash("9f"), null);
    state.vault = vaultAt("a0");
    expect((await chain.poll()).failed).toEqual([]);
    state.vault = vaultAt("9f");
    expect((await chain.poll()).failed).toEqual([]);
    expect(chain.has(hash("b2"))).toBe(true);
  });

  it("is not given up when the provider cannot say what was spent", async () => {
    const { chain, state, lands } = world();
    await chain.submit(tx("b1", vaultAt("a0")), until());
    lands("e1", ref("a0"));
    state.broken = true;
    expect((await chain.poll()).failed).toEqual([]);
    expect(chain.has(hash("b1"))).toBe(true);
    // Once it answers, the proof is there.
    state.broken = false;
    expect([...(await chain.poll()).outrun]).toEqual([hash("b1")]);
  });

  it("is not looked for further back than a few transactions", async () => {
    const { chain, state, lands } = world();
    await chain.submit(tx("b1", vaultAt("a0")), until());
    let last = "a0";
    for (let i = 1; i <= 9; i++) {
      lands(`e${i}`, ref(last));
      last = `e${i}`;
    }
    expect((await chain.poll()).failed).toEqual([]);
    // What was read is remembered: looking again asks nothing new.
    const asked = state.asked.length;
    expect((await chain.poll()).failed).toEqual([]);
    expect(state.asked.length).toBe(asked);
  });
});

// Anyone who holds the signed price can settle or decide a position, and an
// owner can take their own withdrawal. A transaction of the service that
// spends what someone else has spent can never land either, whatever the vault
// it stands on: it has to go at once, with everything built on it, and again
// never on one look.

/** A position (or what a decided one left) at the market, in a block. */
const positionAt = (tag: string, unit = POSITION): Out => ({
  txHash: hash(tag),
  outputIndex: 1,
  address: MARKET,
  value: { lovelace: 2_000_000n, [unit]: 1n },
});

/** Move the clock on; a look is believed only after a moment. */
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

describe("a settlement of a position someone else has closed", () => {
  afterEach(() => vi.useRealTimers());

  it("is given up once the position is gone on two looks", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { chain, state } = world();
    const position = positionAt("c1");
    state.held = [position];
    await chain.submit(tx("b1", vaultAt("a0"), [position]), until());
    expect((await chain.poll()).failed).toEqual([]);

    // Someone else's transaction closed it: the vault is untouched.
    state.held = [];
    expect((await chain.poll()).failed).toEqual([]);
    later(3_000);
    const result = await chain.poll();
    expect(result.failed.map((p) => p.built.txHash)).toEqual([hash("b1")]);
    expect([...result.gone]).toEqual([hash("b1")]);
    expect([...result.outrun]).toEqual([]);
    expect(chain.after()).toEqual([]);
  });

  it("is not given up on one look: an indexer can miss an output for a moment", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { chain, state } = world();
    const position = positionAt("c1");
    state.held = [position];
    await chain.submit(tx("b1", vaultAt("a0"), [position]), until());
    state.held = [];
    expect((await chain.poll()).failed).toEqual([]);
    // It is back at the next look, and the count starts again.
    state.held = [position];
    later(3_000);
    expect((await chain.poll()).failed).toEqual([]);
    state.held = [];
    later(3_000);
    expect((await chain.poll()).failed).toEqual([]);
    later(3_000);
    expect([...(await chain.poll()).gone]).toEqual([hash("b1")]);
  });

  it("takes with it everything built on it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { chain, state } = world();
    const position = positionAt("c1");
    state.held = [position];
    await chain.submit(tx("b1", vaultAt("a0"), [position]), until());
    // A trade on the vault output the settlement would have made.
    await chain.submit(tx("b2", vaultAt("b1")), until());
    state.held = [];
    await chain.poll();
    later(3_000);
    const result = await chain.poll();
    expect(result.failed.map((p) => p.built.txHash).sort()).toEqual([hash("b1"), hash("b2")]);
    expect([...result.gone]).toEqual([hash("b1")]);
  });

  it("is left alone when it has landed itself", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { chain, state } = world();
    const position = positionAt("c1");
    state.held = [position];
    await chain.submit(tx("b1", vaultAt("a0"), [position]), until());
    // Its own landing is what spent the position.
    state.held = [];
    state.blocks.set(hash("b1"), ref("a0"));
    state.vault = vaultAt("b1");
    const landed = await chain.poll();
    expect(landed.confirmed.map((p) => p.built.txHash)).toEqual([hash("b1")]);
    later(3_000);
    expect((await chain.poll()).failed).toEqual([]);
  });

  it("is not doubted over what one of its own waiting transactions makes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { chain, state } = world();
    // A close without the vault, and the taking in of what it leaves, built
    // on it before it is in a block: what it leaves is not on the chain yet.
    const position = positionAt("c1");
    state.held = [position];
    const left = positionAt("d1");
    const decide = {
      txHash: hash("d1"),
      inputs: [position],
      outputs: [{ txHash: hash("d1"), outputIndex: 0, address: MARKET, value: { lovelace: 1n } }, left],
      submit: async () => {},
    } as unknown as BuiltTx;
    await chain.submit(decide, until());
    await chain.submit(tx("b1", vaultAt("a0"), [left]), until());
    for (let i = 0; i < 3; i++) {
      later(3_000);
      expect((await chain.poll()).failed).toEqual([]);
    }
    expect(chain.has(hash("b1"))).toBe(true);
  });

  it("is not given up when the provider does not answer", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { chain, state } = world();
    const position = positionAt("c1");
    state.held = [position];
    await chain.submit(tx("b1", vaultAt("a0"), [position]), until());
    state.held = [];
    state.silent = true;
    for (let i = 0; i < 3; i++) {
      later(3_000);
      expect((await chain.poll()).failed).toEqual([]);
    }
    expect(chain.has(hash("b1"))).toBe(true);
  });

  it("goes the same way when it pays a withdrawal its owner has taken", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { chain, state } = world();
    const request = positionAt("c2", REQUEST);
    state.held = [request];
    await chain.submit(tx("b1", vaultAt("a0"), [request]), until());
    expect((await chain.poll()).failed).toEqual([]);
    state.held = [];
    await chain.poll();
    later(3_000);
    expect([...(await chain.poll()).gone]).toEqual([hash("b1")]);
  });
});
