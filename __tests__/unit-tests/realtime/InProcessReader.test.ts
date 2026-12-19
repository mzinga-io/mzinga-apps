import express from "express";
import http from "http";
import type { AddressInfo } from "net";
import { InProcessReader } from "../../../src/realtime/StartRealtime";

describe("InProcessReader", () => {
  it("reads from the private app and leaves other Express apps working", async () => {
    const publicApp = express();
    publicApp.get("/probes/health", (_, res) => {
      res.sendStatus(200);
    });
    const privateApp = express();
    privateApp.get("/api/things", (req, res) => {
      res.json({
        docs: [{ id: "1" }],
        auth: req.headers.authorization || null,
      });
    });

    const read = InProcessReader(privateApp);
    expect(await read("/api/things", { authorization: "JWT x" })).toEqual({
      status: 200,
      body: { docs: [{ id: "1" }], auth: "JWT x" },
    });
    expect((await read("/api/missing", {})).status).toBe(404);

    const server = http.createServer(publicApp).listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      expect(
        (
          await fetch(`${base}/probes/health`, {
            signal: AbortSignal.timeout(5000),
          })
        ).status,
      ).toBe(200);
      expect(
        (await fetch(`${base}/admin`, { signal: AbortSignal.timeout(5000) }))
          .status,
      ).toBe(404);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
