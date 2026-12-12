import type { BuiltTx } from "@meshsdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { NodeProvider } from "../node.js";
import type { Tick } from "../protocol/tick.js";
import { Chain, reason } from "./chain.js";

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
function world(log: string[] = []) {
  const state = {
    vault: vaultAt("a0") as Out | undefined,
    /** Transactions in a block, with the vault output each spent. */
    blocks: new Map<string, string | null>(),
    /** What else each of them spent: positions, requests. */
    took: new Map<string, string[]>(),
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
          ...(state.took.get(txHash!) ?? []).map((id) => ({
            tx_hash: id.split("#")[0],
            output_index: Number(id.split("#")[1]),
            amount: [{ unit: "lovelace", quantity: "2000000" }],
          })),
        ],
        outputs: [],
      };
    },
  };
  const tick = { scripts: { market: { address: MARKET, vaultUnit: VAULT, positionUnit: POSITION, requestUnit: REQUEST } } };
  const chain = new Chain(tick as unknown as Tick, provider as unknown as NodeProvider, 60_000, true, 0, (line) =>
    log.push(line),
  );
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
// it stands on: it has to go at once, with everything built on it. And again
// only on proof, which is a transaction in a block that spent it: an output
// missing from what the provider shows is not one. On preprod the indexer
// showed a withdrawal request seconds after the transaction that made it, and
// a first version of this, which believed two looks, gave up a cancellation
// that then landed.

/** A position (or what a decided one left) at the market, in a block. */
const positionAt = (tag: string, unit = POSITION): Out => ({
  txHash: hash(tag),
  outputIndex: 1,
  address: MARKET,
  value: { lovelace: 2_000_000n, [unit]: 1n },
});
const id = (out: Out) => `${out.txHash}#${out.outputIndex}`;

/** Move the clock on. */
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

type World = ReturnType<typeof world>;
/**
 * Someone else's transaction lands without touching the vault, as a `Decide`
 * does: it spends `takes` and leaves `leaves` at the market.
 */
function closes({ state }: World, tag: string, takes: Out[], leaves: Out[] = []) {
  state.blocks.set(hash(tag), null);
  state.took.set(hash(tag), takes.map(id));
  state.held = state.held.filter((out) => !takes.includes(out)).concat(leaves);
}

/** A close of the service's own without the vault: it spends a position and leaves its token in an output. */
function decide(tag: string, position: Out): { built: BuiltTx; left: Out } {
  const left = positionAt(tag);
  const built = {
    txHash: hash(tag),
    inputs: [position],
    outputs: [{ txHash: hash(tag), outputIndex: 0, address: MARKET, value: { lovelace: 1n } }, left],
    submit: async () => {},
  } as unknown as BuiltTx;
  return { built, left };
}

describe("a settlement of a position someone else has closed", () => {
  afterEach(() => vi.useRealTimers());

  it("is given up as soon as a transaction in a block is seen to have spent the position", async () => {
    const w = world();
    const { chain, state } = w;
    const position = positionAt("c1");
    state.held = [position];
    await chain.submit(tx("b1", vaultAt("a0"), [position]), until());
    expect((await chain.poll()).failed).toEqual([]);

    // A stranger's `Decide`: the vault is untouched, and the position's token
    // sits in an output that transaction made.
    closes(w, "e1", [position], [positionAt("e1")]);
    const result = await chain.poll();
    expect(result.failed.map((p) => p.built.txHash)).toEqual([hash("b1")]);
    expect([...result.gone]).toEqual([hash("b1")]);
    expect([...result.outrun]).toEqual([]);
    expect(chain.after()).toEqual([]);
  });

  it("is not given up because the position is missing from what the provider shows", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const w = world();
    const { chain, state } = w;
    const position = positionAt("c1");
    const other = positionAt("c9");
    state.held = [position, other];
    await chain.submit(tx("b1", vaultAt("a0"), [position]), until());
    // The provider stops showing the position, and somebody closes another
    // one: no transaction in a block spent the one the settlement takes.
    state.held = [other];
    closes(w, "e5", [other], [positionAt("e5")]);
    for (let i = 0; i < 5; i++) {
      later(10_000);
      expect((await chain.poll()).failed).toEqual([]);
    }
    expect(chain.has(hash("b1"))).toBe(true);
  });

  it("takes with it everything built on it", async () => {
    const w = world();
    const { chain, state } = w;
    const position = positionAt("c1");
    state.held = [position];
    await chain.submit(tx("b1", vaultAt("a0"), [position]), until());
    // A trade on the vault output the settlement would have made.
    await chain.submit(tx("b2", vaultAt("b1")), until());
    closes(w, "e1", [position], [positionAt("e1")]);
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
    state.took.set(hash("b1"), [id(position)]);
    state.vault = vaultAt("b1");
    const landed = await chain.poll();
    expect(landed.confirmed.map((p) => p.built.txHash)).toEqual([hash("b1")]);
    later(3_000);
    expect((await chain.poll()).failed).toEqual([]);
  });

  it("is not doubted over what a transaction of the service's own made, waiting or just landed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { chain, state } = world();
    // A close without the vault, and the taking in of what it leaves, built
    // on it before it is in a block.
    const position = positionAt("c1");
    state.held = [position];
    const first = decide("d1", position);
    await chain.submit(first.built, until());
    await chain.submit(tx("b1", vaultAt("a0"), [first.left]), until());
    for (let i = 0; i < 3; i++) {
      later(3_000);
      expect((await chain.poll()).failed).toEqual([]);
    }
    // The close lands. The provider knows the transaction, and does not show
    // the output it made yet: what happened on preprod.
    state.blocks.set(hash("d1"), null);
    state.took.set(hash("d1"), [id(position)]);
    state.held = [];
    expect((await chain.poll()).confirmed.map((p) => p.built.txHash)).toEqual([hash("d1")]);
    for (let i = 0; i < 12; i++) {
      // Past the time the close itself stays tracked, too.
      later(10_000);
      expect((await chain.poll()).failed).toEqual([]);
    }
    expect(chain.has(hash("d1"))).toBe(false);
    expect(chain.has(hash("b1"))).toBe(true);
  });

  it("is not given up while the provider does not answer, and is once it does", async () => {
    const w = world();
    const { chain, state } = w;
    const position = positionAt("c1");
    state.held = [position];
    await chain.submit(tx("b1", vaultAt("a0"), [position]), until());
    closes(w, "e1", [position], [positionAt("e1")]);
    // Nothing about the market's outputs.
    state.silent = true;
    expect((await chain.poll()).failed).toEqual([]);
    // The outputs, and nothing about the transactions that made them.
    state.silent = false;
    state.broken = true;
    expect((await chain.poll()).failed).toEqual([]);
    expect(chain.has(hash("b1"))).toBe(true);
    state.broken = false;
    expect([...(await chain.poll()).gone]).toEqual([hash("b1")]);
  });

  it("is found through the vault when the position was settled by someone else", async () => {
    const w = world();
    const { chain, state, lands } = w;
    // A close of the service's own without the vault, of a position a
    // stranger's settlement has closed through the vault: the token is burnt,
    // and the transaction that spent it is the one that made the vault.
    const position = positionAt("c1");
    state.held = [position];
    await chain.submit(decide("d1", position).built, until());
    expect((await chain.poll()).failed).toEqual([]);
    lands("e1", ref("a0"));
    state.took.set(hash("e1"), [id(position)]);
    state.held = [];
    const result = await chain.poll();
    expect([...result.gone]).toEqual([hash("d1")]);
    expect([...result.outrun]).toEqual([]);
  });

  it("goes with the vault it stood on when it pays a withdrawal its owner has taken", async () => {
    const w = world();
    const { chain, state, lands } = w;
    const request = positionAt("c2", REQUEST);
    state.held = [request];
    await chain.submit(tx("b1", vaultAt("a0"), [request]), until());
    expect((await chain.poll()).failed).toEqual([]);
    // The owner's own claim: it spends the request, and the vault.
    lands("e1", ref("a0"));
    state.took.set(hash("e1"), [id(request)]);
    state.held = [];
    const result = await chain.poll();
    expect(result.failed.map((p) => p.built.txHash)).toEqual([hash("b1")]);
    expect(chain.has(hash("b1"))).toBe(false);
  });

  it("asks about a few transactions at a time, and remembers the answers", async () => {
    const w = world();
    const { chain, state } = w;
    const position = positionAt("c1");
    state.held = [position];
    await chain.submit(tx("b1", vaultAt("a0"), [position]), until());
    // Twenty positions of other people, each made by a transaction of its
    // own, and the provider stops showing ours.
    const others = Array.from({ length: 20 }, (_, i) => positionAt(`f${i.toString().padStart(2, "0")}`));
    for (const out of others) state.blocks.set(out.txHash, null);
    state.blocks.set(hash("a0"), null);
    state.held = others;
    const about = () => state.asked.filter((path) => path.startsWith("txs/")).length;
    expect((await chain.poll()).failed).toEqual([]);
    expect(about()).toBe(12);
    // The rest of them, and the transaction that made the vault.
    expect((await chain.poll()).failed).toEqual([]);
    expect(about()).toBe(21);
    // All of them are known now: nothing more is asked.
    expect((await chain.poll()).failed).toEqual([]);
    expect(about()).toBe(21);
    expect(chain.has(hash("b1"))).toBe(true);
  });
});

// A node can refuse a transaction for a moment, when it has not yet seen the
// transaction this one stands on: that one is offered again. A transaction
// that stands on nothing of the service's own and is still refused will never
// be taken, and on preprod one such held five trades and a settlement behind
// it until its validity ended. It goes after three quarters of a minute, and
// the log says what the node said.

/** What a submit throws when the ledger refuses: the library's error, the node's answer as its cause. */
const refusal = () =>
  Object.assign(new Error("the ledger refused the transaction, and no delivery of it by this object may have gone through"), {
    code: "REJECTED",
    cause: JSON.stringify({ data: { message: "BadInputsUTxO (TxIn c1#1)" }, status: 400, headers: {} }),
  });

describe("a transaction the ledger refuses", () => {
  afterEach(() => vi.useRealTimers());

  /** A transaction whose submission fails with `fails()` for as long as that returns an error. */
  function failing(built: BuiltTx, fails: () => unknown): BuiltTx {
    (built as unknown as { submit: () => Promise<void> }).submit = async () => {
      const error = fails();
      if (error !== undefined) throw error;
    };
    return built;
  }
  /** Hand a transaction to the chain view, which tries three times over six seconds. */
  async function offer(chain: Chain, built: BuiltTx) {
    const sent = chain.submit(built, Date.now() + 300_000);
    await vi.advanceTimersByTimeAsync(7_000);
    await sent;
  }
  const failedAt = async (chain: Chain) => (await chain.poll()).failed.map((p) => p.built.txHash).sort();

  it("is given up after three quarters of a minute, with what was built on it, and the log has the node's words", async () => {
    vi.useFakeTimers();
    const log: string[] = [];
    const { chain } = world(log);
    await offer(chain, failing(tx("b1", vaultAt("a0")), refusal));
    expect(log[0]).toContain(hash("b1"));
    expect(log[0]).toContain("BadInputsUTxO (TxIn c1#1)");
    // A trade built on the vault output it would have made: refused too, for
    // the node knows nothing of the first.
    await offer(chain, failing(tx("b2", vaultAt("b1")), refusal));
    expect(await failedAt(chain)).toEqual([]);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(await failedAt(chain)).toEqual([]);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await failedAt(chain)).toEqual([hash("b1"), hash("b2")]);
    expect(chain.after()).toEqual([]);
    expect(log.some((line) => line.startsWith("Refused for") && line.includes(hash("b1")))).toBe(true);
  });

  it("is offered again for as long as it waits for another transaction of the service's", async () => {
    vi.useFakeTimers();
    const { chain, state } = world();
    await offer(chain, tx("b1", vaultAt("a0")));
    await offer(chain, failing(tx("b2", vaultAt("b1")), refusal));
    for (let i = 0; i < 12; i++) {
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await failedAt(chain)).toEqual([]);
    }
    // The first lands: from now on nothing explains a refusal of the second,
    // and the count starts.
    state.blocks.set(hash("b1"), ref("a0"));
    state.vault = vaultAt("b1");
    expect(await failedAt(chain)).toEqual([]);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(await failedAt(chain)).toEqual([]);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await failedAt(chain)).toEqual([hash("b2")]);
  });

  it("is not given up over an answer that was lost", async () => {
    vi.useFakeTimers();
    const { chain } = world();
    // No word from the ledger: the bytes may be on their way.
    await offer(chain, failing(tx("b1", vaultAt("a0")), () => new Error("socket hang up")));
    for (let i = 0; i < 12; i++) {
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await failedAt(chain)).toEqual([]);
    }
    expect(chain.has(hash("b1"))).toBe(true);
  });

  it("stays when a node takes it after all", async () => {
    vi.useFakeTimers();
    const log: string[] = [];
    const { chain } = world(log);
    let refused = true;
    await offer(chain, failing(tx("b1", vaultAt("a0")), () => (refused ? refusal() : undefined)));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await failedAt(chain)).toEqual([]);
    refused = false;
    expect(await failedAt(chain)).toEqual([]);
    expect(log.some((line) => line.startsWith("Accepted by a node"))).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await failedAt(chain)).toEqual([]);
    expect(chain.has(hash("b1"))).toBe(true);
  });
});

describe("why a node refused, as logged", () => {
  it("puts the node's own words first", () => {
    expect(reason(refusal())).toBe(
      '400 {"message":"BadInputsUTxO (TxIn c1#1)"} | the ledger refused the transaction, and no delivery of it by this object may have gone through',
    );
  });

  it("names no address of a provider, and repeats no dump of a request", () => {
    const withUrl = Object.assign(new Error("refused"), {
      cause: new Error("connect ECONNREFUSED https://secretkey.cardano-preprod.example.run/api/v0/tx/submit"),
    });
    expect(reason(withUrl)).toBe("connect ECONNREFUSED <url> | refused");
    const dump = Object.assign(new Error("refused"), {
      cause: JSON.stringify({ _header: "POST /api/v0/tx/submit", host: "secretkey.cardano-preprod.example.run" }),
    });
    expect(reason(dump)).toBe("refused");
    expect(reason(undefined)).toBe("refused");
  });
});
