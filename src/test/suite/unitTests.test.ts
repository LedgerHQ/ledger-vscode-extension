import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { detectUnitTests, unitTestsBuildCommand, unitTestsRunCommand, unitTestsCoverageCommand, unitTestsCleanCommand } from "../../unitTests";

// Temporary app folders, removed at the end of the suite
const appDirs: string[] = [];

function makeApp(files: [string, string][]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ut-app-"));
  appDirs.push(dir);
  for (const [file, content] of files) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
  }
  return dir;
}

suite("Unit Tests Test Suite", () => {
  suiteTeardown(() => {
    for (const dir of appDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("detectUnitTests finds the unit-tests preset of a CMake app", () => {
    const app = makeApp([
      ["CMakeLists.txt", "if(BUILD_UNIT_TESTS)\n  add_subdirectory(unit-tests)\nendif()"],
      ["CMakePresets.json", "{}"],
    ]);
    assert.deepStrictEqual(detectUnitTests(app, "./"), {
      mode: "presets",
      dir: "./",
      buildDir: "build/unit-tests",
      coverageReport: "build/unit-tests/coverage/index.html",
    });
    assert.strictEqual(detectUnitTests(makeApp([["CMakeLists.txt", "ledger_app()"], ["CMakePresets.json", "{}"]]), "./"), undefined);
  });

  test("detectUnitTests finds the unit tests of a Makefile app", () => {
    const ledgerUT = makeApp([["tests/unit/CMakeLists.txt", "include(${SDK_DIR}/cmake/LedgerUT.cmake)"]]);
    assert.strictEqual(detectUnitTests(ledgerUT, "./", "./tests/unit")?.mode, "ledgerUT");

    const legacy = makeApp([["unit-tests/CMakeLists.txt", "project(tests)"]]);
    assert.strictEqual(detectUnitTests(legacy, "./", "unit-tests")?.coverageReport, "coverage/index.html");

    const moduleInclude = makeApp([["unit-tests/CMakeLists.txt", "# LedgerUT setup\ninclude(LedgerUT)"]]);
    assert.strictEqual(detectUnitTests(moduleInclude, "./")?.mode, "ledgerUT");

    const quotedInclude = makeApp([["unit-tests/CMakeLists.txt", "include(\"$ENV{BOLOS_SDK}/cmake/LedgerUT.cmake\")"]]);
    assert.strictEqual(detectUnitTests(quotedInclude, "./")?.mode, "ledgerUT");

    const upperCaseInclude = makeApp([["unit-tests/CMakeLists.txt", "INCLUDE(LedgerUT)"]]);
    assert.strictEqual(detectUnitTests(upperCaseInclude, "./")?.mode, "ledgerUT");

    assert.strictEqual(detectUnitTests(makeApp([["tests/conftest.py", ""]]), "./", "./tests/"), undefined);
    assert.strictEqual(detectUnitTests(legacy, "./")?.dir, "unit-tests");
    assert.strictEqual(detectUnitTests(makeApp([["tests/conftest.py", ""]]), "./"), undefined);
  });

  test("unit tests commands", () => {
    const presets = { mode: "presets" as const, dir: "./", buildDir: "build/unit-tests", coverageReport: "x" };
    assert.strictEqual(
      unitTestsBuildCommand(presets),
      "cd \"./\" && cmake --preset unit-tests && cmake --build --preset unit-tests",
    );
    assert.strictEqual(
      unitTestsRunCommand(presets),
      "cd \"./\" && { [ -f \"build/unit-tests/CTestTestfile.cmake\" ] || { echo \"Build your unit tests before running them\"; exit 1; }; } && "
      + "ctest --preset unit-tests --output-on-failure",
    );
    assert.strictEqual(unitTestsCoverageCommand(presets), "cmake --build --preset unit-tests --target generate_coverage");

    const ledgerUT = { mode: "ledgerUT" as const, dir: "tests/unit tests", buildDir: "build", coverageReport: "x" };
    assert.strictEqual(
      unitTestsBuildCommand(ledgerUT),
      "cd \"tests/unit tests\" && cmake -B \"build\" -S . -DCMAKE_BUILD_TYPE=Debug && cmake --build \"build\"",
    );
    assert.match(unitTestsRunCommand(ledgerUT), /&& ctest --test-dir "build" --output-on-failure$/);
    assert.strictEqual(unitTestsCoverageCommand(ledgerUT), "cmake --build \"build\" --target generate_coverage");

    const legacy = { mode: "legacy" as const, dir: "./tests/unit/", buildDir: "build" };
    const coverage = unitTestsCoverageCommand(legacy);
    assert.match(coverage, /^lcov --directory \. -b "\$\(realpath "build"\)" .* --capture --initial -o coverage\.base && /);
    assert.match(coverage, / --remove coverage\.info "\*\/tests\/unit\/\*" "\/usr\/\*" "\/opt\/\*" -o coverage\.info && /);
    assert.match(coverage, / && genhtml .* coverage\.info -o coverage$/);
    assert.strictEqual(
      unitTestsCleanCommand(legacy),
      "cd \"./tests/unit/\" && rm -rf \"build\" coverage coverage.info coverage.base coverage.capture",
    );
  });
});
