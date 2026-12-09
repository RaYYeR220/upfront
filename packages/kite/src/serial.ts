import type { KiteExecutor } from "./types.ts";

/**
 * One payment at a time across every check and watch sharing a Passport session:
 * Kite reserves the balance for each payment in flight, and a second payment
 * started meanwhile can be refused for "insufficient balance".
 */
export function serialized(k: KiteExecutor): KiteExecutor {
  let tail: Promise<unknown> = Promise.resolve();
  const queue = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn, fn);
    tail = run.catch(() => undefined);
    return run;
  };
  return {
    execute: (req, payer) => queue(() => k.execute(req, payer)),
    activity: (payer, limit) => k.activity(payer, limit),
  };
}
