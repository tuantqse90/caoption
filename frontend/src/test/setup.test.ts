import { describe, expect, it } from "vitest";

import type { Health, Setup } from "../api/types";
import { fundedShare, networkLabel, setupOf, untilReady, wholeAda } from "../lib/setup";

// What the app makes of a service that answers but is still setting up its
// instance: the first run on a public network.

const ADDRESS = "addr_test1qryhtlhcr39jw4ksygqlltel9vsaqpfju9dp4sl2z2d3lsfrazcn5hg2pdc4ys7nd7atstvlnfjzh5g27par9a4h462sq54rgy";

const funding = (held: string): Setup => ({
  phase: "funding",
  address: ADDRESS,
  needed: "150000000",
  held,
  faucet: "https://docs.cardano.org/cardano-testnets/tools/faucet",
  log: [],
  doing: "Waiting for the funds",
});
const waiting = (setup: Setup): Health => ({ ok: false, network: "preprod", setup });
const READY: Health = { ok: true, network: "preprod", tip: { slot: 1, time: 1 } };

describe("the setup in a health answer", () => {
  it("is read from a service that is setting up", () => {
    expect(setupOf(waiting(funding("0")))).toEqual(funding("0"));
  });

  it("is not there once the service is ready", () => {
    expect(setupOf(READY)).toBeNull();
  });

  it("is not read from an answer that is neither", () => {
    // An older service, or something else on the port: no setup to show.
    expect(setupOf({ ok: false } as unknown as Health)).toBeNull();
    expect(setupOf({ ok: false, network: "preprod", setup: { phase: "resting" } } as unknown as Health)).toBeNull();
    expect(setupOf({ ok: false, network: "preprod", setup: { phase: "funding" } } as unknown as Health)).toBeNull();
  });

  it("fills in what an answer leaves out", () => {
    const bare = { ok: false, network: "devnet", setup: { phase: "deploying", address: ADDRESS, log: ["a", 1] } };
    expect(setupOf(bare as unknown as Health)).toEqual({
      phase: "deploying",
      address: ADDRESS,
      needed: "0",
      held: "0",
      faucet: null,
      log: ["a"],
      doing: "",
    });
  });
});

describe("what has arrived", () => {
  it("is counted in whole ADA, rounded down", () => {
    expect(wholeAda("150000000")).toBe("150");
    expect(wholeAda("149999999")).toBe("149");
    expect(wholeAda("0")).toBe("0");
    expect(wholeAda("not a number")).toBe("0");
  });

  it("is a share of what the deployment needs", () => {
    expect(fundedShare(funding("0"))).toBe(0);
    expect(fundedShare(funding("75000000"))).toBe(0.5);
    expect(fundedShare(funding("150000000"))).toBe(1);
    expect(fundedShare(funding("10000000000"))).toBe(1);
  });

  it("is all of it where nothing is needed", () => {
    // A devnet funds its own operator.
    expect(fundedShare({ ...funding("0"), needed: "0" })).toBe(1);
  });
});

describe("the network's name", () => {
  it("is spelled out", () => {
    expect(networkLabel("preprod")).toBe("Cardano Preprod");
    expect(networkLabel("devnet")).toBe("a local devnet");
  });
});

describe("waiting for the service", () => {
  /** A service that gives these answers in turn; an Error is a request that failed. */
  function scripted(answers: (Health | Error)[]) {
    let asked = 0;
    return {
      api: {
        async health(): Promise<Health> {
          const answer = answers[Math.min(asked++, answers.length - 1)]!;
          if (answer instanceof Error) throw answer;
          return answer;
        },
      },
      asked: () => asked,
    };
  }
  const sleep = async () => {};

  it("follows the setup until the API is there", async () => {
    const deploying: Setup = {
      ...funding("150000000"),
      phase: "deploying",
      log: ["Settings launched in f7ac3dcc"],
      doing: "Creating the market",
    };
    const { api, asked } = scripted([
      waiting(funding("0")),
      waiting(funding("150000000")),
      waiting(deploying),
      // The API takes the stand-in's place: nobody answers for a moment.
      new Error("unreachable"),
      READY,
    ]);
    const seen: (Setup | null)[] = [];
    const ready = await untilReady(api, (setup) => seen.push(setup), { everyMs: 3000, sleep });
    expect(ready).toBe(true);
    expect(asked()).toBe(5);
    expect(seen).toEqual([funding("0"), funding("150000000"), deploying, null]);
  });

  it("waits as long as asked between two questions", async () => {
    const { api } = scripted([waiting(funding("0")), READY]);
    const waits: number[] = [];
    await untilReady(api, () => {}, { everyMs: 3000, sleep: async (ms) => void waits.push(ms) });
    expect(waits).toEqual([3000]);
  });

  it("stops when it is no longer wanted", async () => {
    const { api, asked } = scripted([waiting(funding("0"))]);
    const watch = { stopped: false };
    const seen: (Setup | null)[] = [];
    const ready = await untilReady(
      api,
      (setup) => {
        seen.push(setup);
        if (seen.length === 2) watch.stopped = true;
      },
      { everyMs: 3000, watch, sleep },
    );
    expect(ready).toBe(false);
    expect(asked()).toBe(2);
  });

  it("does not report an answer that came after it was stopped", async () => {
    const watch = { stopped: false };
    const api = {
      async health(): Promise<Health> {
        watch.stopped = true;
        return waiting(funding("0"));
      },
    };
    const seen: (Setup | null)[] = [];
    expect(await untilReady(api, (setup) => seen.push(setup), { everyMs: 3000, watch, sleep })).toBe(false);
    expect(seen).toEqual([]);
  });
});
