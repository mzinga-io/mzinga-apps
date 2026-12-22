import express from "express";
import { rateLimit } from "express-rate-limit";
import { inject } from "light-my-request";
import { TrustProxy } from "../../../src/utils/TrustProxy";

describe("TrustProxy", () => {
  it("trusts one proxy by default", () => {
    expect(TrustProxy.Hops({})).toBe(1);
    expect(TrustProxy.Hops({ MZINGA_TRUST_PROXY: "" })).toBe(1);
  });

  it("accepts a number of hops, true and false", () => {
    expect(TrustProxy.Hops({ MZINGA_TRUST_PROXY: "0" })).toBe(0);
    expect(TrustProxy.Hops({ MZINGA_TRUST_PROXY: " 2 " })).toBe(2);
    expect(TrustProxy.Hops({ MZINGA_TRUST_PROXY: "TRUE" })).toBe(1);
    expect(TrustProxy.Hops({ MZINGA_TRUST_PROXY: "false" })).toBe(0);
  });

  it.each(["-1", "1.5", "yes", "10.0.0.0/8"])("stops on %s", (value) => {
    expect(() => TrustProxy.Hops({ MZINGA_TRUST_PROXY: value })).toThrow(
      /MZINGA_TRUST_PROXY=.* is not valid/,
    );
  });
});

describe("rate limit behind a proxy", () => {
  const PROXY = "10.0.0.1";
  const appWith = (hops: number) => {
    const app = express();
    app.set("trust proxy", hops);
    app.use(rateLimit({ limit: 1, windowMs: 60000, validate: false }));
    app.get("/", (_, res) => {
      res.sendStatus(200);
    });
    return async (forwardedFor: string) =>
      (
        await inject(app as any, {
          method: "GET",
          url: "/",
          headers: { "x-forwarded-for": forwardedFor },
          remoteAddress: PROXY,
        })
      ).statusCode;
  };

  it("counts each client on its own with one trusted hop", async () => {
    const get = appWith(TrustProxy.Hops({}));
    expect(await get("203.0.113.1")).toBe(200);
    expect(await get("203.0.113.2")).toBe(200);
    expect(await get("203.0.113.1")).toBe(429);
  });

  it("ignores addresses a client adds itself", async () => {
    const get = appWith(1);
    expect(await get("198.51.100.1, 203.0.113.1")).toBe(200);
    expect(await get("198.51.100.2, 203.0.113.1")).toBe(429);
  });

  it("counts the proxy's address when no hop is trusted", async () => {
    const get = appWith(0);
    expect(await get("203.0.113.1")).toBe(200);
    expect(await get("203.0.113.2")).toBe(429);
  });
});
