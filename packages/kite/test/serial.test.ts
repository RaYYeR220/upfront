import { describe, expect, it } from "vitest";
import { serialized } from "../src/serial.ts";
import type { ExecuteResult, KiteExecutor } from "../src/types.ts";

describe("serialized", () => {
  it("never has two payments in flight, and a failed one does not block the next", async () => {
    let inFlight = 0;
    let most = 0;
    const base: KiteExecutor = {
      async execute(req) {
        inFlight++;
        most = Math.max(most, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;
        if (req.url.endsWith("/fail")) throw new Error("boom");
        return { httpStatus: 200, body: {}, receipt: {} } as unknown as ExecuteResult;
      },
      async activity() {
        return [];
      },
    };
    const k = serialized(base);
    const payer = { payer: "house" as const, home: "/tmp" };
    const runs = ["/a", "/fail", "/b", "/c"].map((u, i) => k.execute({ url: `https://x${u}`, idempotencyKey: String(i) }, payer));
    const settled = await Promise.allSettled(runs);
    expect(most).toBe(1);
    expect(settled.map((s) => s.status)).toEqual(["fulfilled", "rejected", "fulfilled", "fulfilled"]);
  });
});
