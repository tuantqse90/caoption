import { describe, expect, it } from "vitest";

import { fillEnv } from "./node.js";

describe("reading the environment from several files", () => {
  it("lets the first value win", () => {
    const env: NodeJS.ProcessEnv = { CARDANO_NETWORK: "preprod" };
    fillEnv(env, { CARDANO_NETWORK: "preview", API_PORT: "8799" });
    fillEnv(env, { API_PORT: "9000" });
    expect(env).toEqual({ CARDANO_NETWORK: "preprod", API_PORT: "8799" });
  });

  it("does not take a blank for a value", () => {
    // The shared .env and the examples list their keys blank. A provider key
    // left blank in one file is still read from the next.
    const env: NodeJS.ProcessEnv = {};
    fillEnv(env, { BLOCKFROST_PROJECT_ID: "", DEMETER_API_KEY: "" });
    fillEnv(env, { BLOCKFROST_PROJECT_ID: "preprodExampleKey" });
    expect(env.BLOCKFROST_PROJECT_ID).toBe("preprodExampleKey");
    expect(env.DEMETER_API_KEY).toBe("");
  });

  it("leaves what the process environment sets", () => {
    const env: NodeJS.ProcessEnv = { BLOCKFROST_PROJECT_ID: "fromTheShell" };
    fillEnv(env, { BLOCKFROST_PROJECT_ID: "fromAFile" });
    expect(env.BLOCKFROST_PROJECT_ID).toBe("fromTheShell");
  });
});
