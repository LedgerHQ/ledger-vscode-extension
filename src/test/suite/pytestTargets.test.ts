import * as assert from "assert";
import { buildPytestChain, mergeSelection, selectedTestsAfterRefresh, splitSelectedTests, testIdFromAppRoot } from "../../pytestTargets";

const STANDALONE = "tests/standalone";
const SWAP = "tests/swap";

suite("Pytest targets", () => {
  test("splitSelectedTests keeps only standalone IDs", () => {
    const selected = ["tests/standalone/test_a.py", "tests/standalone/test_b.py"];
    assert.deepStrictEqual(splitSelectedTests(selected, STANDALONE, SWAP), {
      standalone: "tests/standalone/test_a.py tests/standalone/test_b.py",
      swap: "",
    });
  });

  test("splitSelectedTests keeps only swap IDs", () => {
    assert.deepStrictEqual(splitSelectedTests(["tests/swap/test_s.py"], STANDALONE, SWAP), {
      standalone: "",
      swap: "tests/swap/test_s.py",
    });
  });

  test("splitSelectedTests splits standalone and swap IDs", () => {
    const selected = ["tests/swap/test_s.py", "tests/standalone/test_a.py"];
    assert.deepStrictEqual(splitSelectedTests(selected, STANDALONE, SWAP), {
      standalone: "tests/standalone/test_a.py",
      swap: "tests/swap/test_s.py",
    });
  });

  test("splitSelectedTests supports IDs with a :: suffix", () => {
    const selected = ["tests/standalone/test_a.py::test_one", "tests/swap/test_s.py::TestClass::test_two"];
    assert.deepStrictEqual(splitSelectedTests(selected, STANDALONE, SWAP), {
      standalone: "tests/standalone/test_a.py::test_one",
      swap: "tests/swap/test_s.py::TestClass::test_two",
    });
  });

  test("splitSelectedTests drops stale IDs matching no directory", () => {
    const selected = ["tests/old/test_x.py", "tests/standalone/test_a.py", "other/test_y.py::test_z"];
    assert.deepStrictEqual(splitSelectedTests(selected, STANDALONE, SWAP), {
      standalone: "tests/standalone/test_a.py",
      swap: "",
    });
  });

  test("splitSelectedTests does not match a directory with the same prefix", () => {
    assert.deepStrictEqual(splitSelectedTests(["tests/swap_old/test_x.py"], STANDALONE, SWAP), { standalone: "", swap: "" });
  });

  test("splitSelectedTests normalizes the directories", () => {
    const selected = ["tests/swap/test_s.py", "tests/standalone/test_a.py"];
    assert.deepStrictEqual(splitSelectedTests(selected, "./tests/standalone/", "./tests/swap/"), {
      standalone: "tests/standalone/test_a.py",
      swap: "tests/swap/test_s.py",
    });
    assert.deepStrictEqual(splitSelectedTests(undefined, "./tests/standalone/", "./tests/swap/"), {
      standalone: "tests/standalone",
      swap: "tests/swap",
    });
  });

  test("splitSelectedTests targets the whole directories without selection", () => {
    assert.deepStrictEqual(splitSelectedTests(undefined, STANDALONE, SWAP), { standalone: STANDALONE, swap: SWAP });
  });

  test("splitSelectedTests targets the only configured directory without selection", () => {
    assert.deepStrictEqual(splitSelectedTests(undefined, STANDALONE, undefined), { standalone: STANDALONE, swap: "" });
    assert.deepStrictEqual(splitSelectedTests(undefined, undefined, SWAP), { standalone: "", swap: SWAP });
  });

  test("splitSelectedTests handles one configured directory with a selection", () => {
    const selected = ["tests/standalone/test_a.py", "tests/swap/test_s.py"];
    assert.deepStrictEqual(splitSelectedTests(selected, STANDALONE, undefined), {
      standalone: "tests/standalone/test_a.py",
      swap: "",
    });
  });

  test("splitSelectedTests returns empty targets when no directory is set", () => {
    assert.deepStrictEqual(splitSelectedTests(undefined, undefined, undefined), { standalone: "", swap: "" });
    assert.deepStrictEqual(splitSelectedTests(["tests/standalone/test_a.py"], undefined, undefined), { standalone: "", swap: "" });
  });

  test("buildPytestChain runs only the standalone tests", () => {
    assert.strictEqual(buildPytestChain({ standalone: "tests/standalone", swap: "" }, "--tb=short"), "pytest tests/standalone --tb=short");
  });

  test("buildPytestChain runs only the swap tests", () => {
    assert.strictEqual(buildPytestChain({ standalone: "", swap: "tests/swap" }, "--tb=short"), "pytest tests/swap --tb=short");
  });

  test("buildPytestChain runs the swap tests also when the standalone tests fail", () => {
    assert.strictEqual(
      buildPytestChain({ standalone: "tests/standalone", swap: "tests/swap" }, "--tb=short"),
      "if pytest tests/standalone --tb=short; then pytest tests/swap --tb=short; else pytest tests/swap --tb=short; false; fi",
    );
  });

  test("buildPytestChain adds the standalone arguments to the standalone tests only", () => {
    assert.strictEqual(
      buildPytestChain({ standalone: "tests/standalone", swap: "tests/swap" }, "--tb=short", "-n auto"),
      "if pytest tests/standalone --tb=short -n auto; then pytest tests/swap --tb=short; else pytest tests/swap --tb=short; false; fi",
    );
  });

  test("buildPytestChain prints a message and runs no test without targets", () => {
    assert.strictEqual(buildPytestChain({ standalone: "", swap: "" }, "--tb=short"), "echo 'No test selected' && exit 5");
  });

  test("deselecting every test targets nothing, so the chain runs no test", () => {
    const targets = splitSelectedTests([], "tests/standalone", "tests/swap");
    assert.deepStrictEqual(targets, { standalone: "", swap: "" });
    assert.strictEqual(buildPytestChain(targets, "--tb=short"), "echo 'No test selected' && exit 5");
  });

  test("selectedTestsAfterRefresh keeps the restored selection", () => {
    assert.deepStrictEqual(selectedTestsAfterRefresh(["tests/swap/test_a.py::test_x"]), ["tests/swap/test_a.py::test_x"]);
  });

  test("selectedTestsAfterRefresh selects all tests when nothing is restored", () => {
    assert.strictEqual(selectedTestsAfterRefresh([]), undefined);
  });

  test("testIdFromAppRoot prefixes IDs relative to the tests directory, a parent or the app root", () => {
    assert.strictEqual(testIdFromAppRoot("test_x.py::test_a", "tests/functional"), "tests/functional/test_x.py::test_a");
    assert.strictEqual(testIdFromAppRoot("functional/test_x.py::test_a", "./tests/functional/"), "tests/functional/test_x.py::test_a");
    assert.strictEqual(testIdFromAppRoot("tests/functional/test_x.py::test_a", "tests/functional"), "tests/functional/test_x.py::test_a");
  });

  const STANDALONE_TEST = "tests/standalone/test_a.py::test_x";
  const SWAP_TEST = "tests/swap/test_swap.py::test_y";

  test("mergeSelection restores the saved selection when no list changed", () => {
    const results = [{ list: [STANDALONE_TEST], changed: false }, { list: [SWAP_TEST], changed: false }];
    assert.deepStrictEqual(mergeSelection(results, [SWAP_TEST]), { list: [STANDALONE_TEST, SWAP_TEST], selected: [SWAP_TEST] });
  });

  test("mergeSelection resets the whole selection when one list changed", () => {
    const results = [{ list: [STANDALONE_TEST], changed: false }, { list: [SWAP_TEST], changed: true }];
    assert.deepStrictEqual(mergeSelection(results, [STANDALONE_TEST]).selected, []);
  });

  test("mergeSelection drops saved IDs that are not in the lists", () => {
    const results = [{ list: [STANDALONE_TEST], changed: false }, { list: [SWAP_TEST], changed: false }];
    assert.deepStrictEqual(mergeSelection(results, [SWAP_TEST, "tests/old/test_z.py::test_z"]).selected, [SWAP_TEST]);
  });

  test("mergeSelection keeps the saved IDs of a failed collection", () => {
    const results = [{ list: [STANDALONE_TEST], changed: false }, { list: [], changed: false, failedDir: SWAP }];
    assert.deepStrictEqual(mergeSelection(results, [SWAP_TEST]), { list: [STANDALONE_TEST], selected: [SWAP_TEST] });
  });

  test("mergeSelection selects all tests of a changed list next to a failed collection", () => {
    const newTest = "tests/standalone/test_new.py::test_new";
    const results = [{ list: [STANDALONE_TEST, newTest], changed: true }, { list: [], changed: false, failedDir: `./${SWAP}/` }];
    const selected = mergeSelection(results, [SWAP_TEST, "tests/standalone/test_old.py::test_old"]).selected;
    assert.deepStrictEqual(selected, [STANDALONE_TEST, newTest, SWAP_TEST]);
  });

  test("mergeSelection selects nothing when the setting is not set", () => {
    const results = [{ list: [STANDALONE_TEST], changed: false }];
    assert.deepStrictEqual(mergeSelection(results, "").selected, []);
    assert.deepStrictEqual(mergeSelection(results, undefined).selected, []);
  });
});
