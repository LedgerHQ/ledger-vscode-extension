import * as assert from "assert";
import { serialized } from "../../asyncRunners";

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
});
