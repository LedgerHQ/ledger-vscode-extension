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

// Chain one pytest invocation per non-empty target.
export function buildPytestChain(targets: PytestTargets, baseArgs: string): string {
  const parts: string[] = [];
  if (targets.standalone) {
    parts.push(`pytest ${targets.standalone} ${baseArgs}`);
  }
  if (targets.swap) {
    parts.push(`pytest ${targets.swap} ${baseArgs}`);
  }
  return parts.join(" && ");
}
