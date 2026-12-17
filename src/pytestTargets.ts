// Pure helpers building the pytest targets of the functional tests (no vscode dependency, so they can be unit tested).

export interface PytestTargets {
  standalone: string;
  swap: string;
}

function normalizeDir(dir: string | undefined): string | undefined {
  return dir?.replace(/^\.\//, "").replace(/\/$/, "");
}

// Split the selected tests between the standalone and the swap tests directories.
// Without selection, the whole directories are targeted. Selected IDs matching neither directory are dropped.
export function splitSelectedTests(
  selectedTests: string[] | undefined,
  standaloneDir: string | undefined,
  swapDir: string | undefined,
): PytestTargets {
  const normDir = normalizeDir(standaloneDir);
  const normSwapDir = normalizeDir(swapDir);

  if (selectedTests && (standaloneDir || swapDir)) {
    const standaloneTests: string[] = [];
    const swapTests: string[] = [];

    // Map each selected test to its appropriate path based on the directory prefix
    selectedTests.forEach((t) => {
      const filePart = t.indexOf("::") >= 0 ? t.substring(0, t.indexOf("::")) : t;

      if (normDir && filePart.startsWith(normDir + "/")) {
        standaloneTests.push(t);
      }
      else if (normSwapDir && filePart.startsWith(normSwapDir + "/")) {
        swapTests.push(t);
      }
    });

    return { standalone: standaloneTests.join(" "), swap: swapTests.join(" ") };
  }
  return { standalone: normDir ?? "", swap: normSwapDir ?? "" };
}

// Shell command used when no test is selected. It exits with 5, the pytest code for "no tests collected",
// so that the task does not look successful.
export const NO_TEST_SELECTED_COMMAND = "echo 'No test selected' && exit 5";

// Run one pytest invocation per non-empty target. The swap tests run also when the standalone tests fail,
// and the command fails if any run fails. Without any target, no test runs.
// `standaloneArgs` are added to the standalone session only
export function buildPytestChain(targets: PytestTargets, baseArgs: string, standaloneArgs: string = ""): string {
  const standalone = targets.standalone ? `pytest ${targets.standalone} ${baseArgs}${standaloneArgs ? ` ${standaloneArgs}` : ""}` : "";
  const swap = targets.swap ? `pytest ${targets.swap} ${baseArgs}` : "";
  if (standalone && swap) {
    // No shell variable: the command is quoted for the host shell too, which would expand it.
    return `if ${standalone}; then ${swap}; else ${swap}; false; fi`;
  }
  return standalone || swap || NO_TEST_SELECTED_COMMAND;
}

// Selection the tasks use after a tests list refresh. Without restored selection the webview selects
// every test: so must the tasks, which read `undefined` as "all tests". Old IDs must not stay.
export function selectedTestsAfterRefresh(restored: string[]): string[] | undefined {
  return restored.length > 0 ? restored : undefined;
}

// Make a pytest test ID relative to the app root. pytest gives IDs relative to its rootdir, which can be
// the tests directory (`test_x.py`), one of its parents (`functional/test_x.py` for `tests/functional`)
// or the app root (`tests/functional/test_x.py`).
export function testIdFromAppRoot(testId: string, testsDir: string): string {
  const normDir = normalizeDir(testsDir) ?? "";
  if (testId.startsWith(normDir + "/")) {
    return testId;
  }
  const dirComponents = normDir.split("/");
  for (let i = 1; i < dirComponents.length; i++) {
    if (testId.startsWith(dirComponents.slice(i).join("/") + "/")) {
      return `${dirComponents.slice(0, i).join("/")}/${testId}`;
    }
  }
  return `${normDir}/${testId}`;
}

export interface TestsListResult {
  list: string[];
  // The list differs from the one saved in the settings: the saved selection is not valid anymore.
  changed: boolean;
  // Set when the collection failed: the list is empty, but the saved tests of this directory may still exist.
  failedDir?: string;
}

// Merge the tests lists and restore the saved selection. The selection is restored only if no list
// changed: else every test is selected. `saved` is the `selectedTests` setting, "" when it is not set.
// If a collection failed, the saved IDs of its directory are kept: dropping them could leave an empty
// selection, and the tasks would then run all the tests. The lists that loaded follow the rule above.
export function mergeSelection(results: TestsListResult[], saved: unknown): { list: string[]; selected: string[] } {
  const list = results.flatMap(result => result.list);
  const savedIds = Array.isArray(saved) ? saved as string[] : [];
  const failedDirs = results.flatMap(result => (result.failedDir ? [normalizeDir(result.failedDir) + "/"] : []));
  const changed = results.some(result => result.changed);
  if (failedDirs.length === 0) {
    return { list, selected: changed ? [] : savedIds.filter(id => list.includes(id)) };
  }
  const keptFailed = savedIds.filter(id => failedDirs.some(dir => id.startsWith(dir)));
  // An empty selection means "all tests": with kept IDs, "all tests" of the loaded lists must be explicit.
  const loadedSelected = changed ? list : savedIds.filter(id => list.includes(id));
  return { list, selected: [...loadedSelected, ...keptFailed] };
}
