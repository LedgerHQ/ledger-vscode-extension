import * as assert from "assert";
import { coalescedByKey, serialized } from "../../asyncRunners";

// A promise that the test resolves when it wants.
function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

suite("Async runners", () => {
  test("serialized runs one call at a time and reruns once for the calls made during a run", async () => {
    const runs: [boolean, string][] = [];
    const gate = deferred();
    const run = serialized(async (firstRun: boolean, name: string) => {
      runs.push([firstRun, name]);
      if (runs.length === 1) {
        await gate.promise;
      }
    }, () => {});
    const first = run("a");
    void run("b");
    void run("c");
    gate.resolve();
    await first;
    assert.deepStrictEqual(runs, [[true, "a"], [false, "c"]]);
  });

  test("serialized reruns when the run asks for it", async () => {
    let count = 0;
    const run = serialized(async () => ++count < 3, () => {});
    await run();
    assert.strictEqual(count, 3);
  });

  test("serialized reports an error and still accepts the next calls", async () => {
    const errors: unknown[] = [];
    let fail = true;
    let runs = 0;
    const run = serialized(async () => {
      runs++;
      if (fail) {
        throw new Error("boom");
      }
    }, error => errors.push(error));
    await run();
    fail = false;
    await run();
    assert.strictEqual(runs, 2);
    assert.strictEqual(errors.length, 1);
  });

  test("coalescedByKey makes a call for the same key wait for the running run", async () => {
    const coalesced = coalescedByKey<number>();
    const gate = deferred();
    let runs = 0;
    const run = async () => {
      runs++;
      await gate.promise;
      return runs;
    };
    const first = coalesced("app", false, run);
    const second = coalesced("app", false, run);
    gate.resolve();
    assert.deepStrictEqual(await Promise.all([first, second]), [1, 1]);
    assert.strictEqual(runs, 1);
  });

  test("coalescedByKey runs a full call after a running run that is not full", async () => {
    const coalesced = coalescedByKey<string>();
    const gate = deferred();
    const order: string[] = [];
    const first = coalesced("app", false, async () => {
      order.push("start light");
      await gate.promise;
      order.push("end light");
      return "light";
    });
    const second = coalesced("app", true, async () => {
      order.push("full");
      return "full";
    });
    const third = coalesced("app", false, async () => "not run");
    gate.resolve();
    assert.deepStrictEqual(await Promise.all([first, second, third]), ["light", "full", "full"]);
    assert.deepStrictEqual(order, ["start light", "end light", "full"]);
  });

  test("coalescedByKey runs different keys independently", async () => {
    const coalesced = coalescedByKey<string>();
    const gate = deferred();
    const blocked = coalesced("app A", false, async () => {
      await gate.promise;
      return "A";
    });
    assert.strictEqual(await coalesced("app B", false, async () => "B"), "B");
    gate.resolve();
    assert.strictEqual(await blocked, "A");
  });

  test("coalescedByKey starts a new run after a failed run", async () => {
    const coalesced = coalescedByKey<string>();
    await assert.rejects(coalesced("app", false, async () => {
      throw new Error("boom");
    }));
    assert.strictEqual(await coalesced("app", false, async () => "ok"), "ok");
  });
});
