/**
 * Unit tests helpers, aligned on the LedgerHQ/ledger-app-workflows unit tests workflow.
 * This file must NOT import any VS Code module, so that it can be unit tested.
 */
import * as fs from "fs";
import * as path from "path";

/**
 * - presets: CMake app, unit tests built from the app with the SDK `unit-tests` preset
 * - ledgerUT: standalone CMake project in the unit tests directory, using the SDK LedgerUT framework
 * - legacy: standalone CMake project in the unit tests directory, with its own gen_coverage.sh
 */
export type UnitTestsMode = "presets" | "ledgerUT" | "legacy";

export interface UnitTests {
  mode: UnitTestsMode;
  // Directory the commands run from, relative to the app root
  dir: string;
  // Directory of the unit tests build, relative to dir
  buildDir: string;
  // HTML coverage report, relative to dir; undefined when coverage is not available
  coverageReport?: string;
}

// include(LedgerUT) or include(<path>/LedgerUT.cmake)
const LEDGER_UT_INCLUDE = /include\s*\([^)]*\bLedgerUT(\.cmake)?\s*\)/;
// Unit tests directory looked for when the manifest does not declare one
const DEFAULT_UNIT_DIRECTORY = "unit-tests";
const LEGACY_COVERAGE_SCRIPT = "gen_coverage.sh";

/**
 * Detect the unit tests of a C app.
 * @param appDir host path of the app root
 * @param buildDirPath app build directory, relative to appDir
 * @param unitDirectory manifest `tests.unit_directory`, relative to appDir; `unit-tests` when undefined
 */
export function detectUnitTests(appDir: string, buildDirPath: string, unitDirectory?: string): UnitTests | undefined {
  // CMake app using the SDK presets, with its unit tests enabled by BUILD_UNIT_TESTS
  const appCMakeLists = path.join(appDir, buildDirPath, "CMakeLists.txt");
  if (
    fs.existsSync(path.join(appDir, buildDirPath, "CMakePresets.json"))
    && fs.existsSync(appCMakeLists)
    && fs.readFileSync(appCMakeLists, "utf-8").includes("BUILD_UNIT_TESTS")
  ) {
    return { mode: "presets", dir: buildDirPath, buildDir: "build/unit-tests", coverageReport: "build/unit-tests/coverage/index.html" };
  }

  unitDirectory = unitDirectory ?? DEFAULT_UNIT_DIRECTORY;
  const cmakeLists = path.join(appDir, unitDirectory, "CMakeLists.txt");
  if (!fs.existsSync(cmakeLists)) {
    return undefined;
  }
  if (LEDGER_UT_INCLUDE.test(fs.readFileSync(cmakeLists, "utf-8"))) {
    return { mode: "ledgerUT", dir: unitDirectory, buildDir: "build", coverageReport: "build/coverage/index.html" };
  }
  const hasCoverage = fs.existsSync(path.join(appDir, unitDirectory, LEGACY_COVERAGE_SCRIPT));
  return { mode: "legacy", dir: unitDirectory, buildDir: "build", coverageReport: hasCoverage ? "coverage/index.html" : undefined };
}

// Shell command configuring (on first run only) and building the unit tests
export function unitTestsBuildCommand(ut: UnitTests): string {
  let configure: string;
  let build: string;
  if (ut.mode === "presets") {
    configure = "cmake --preset unit-tests";
    build = "cmake --build --preset unit-tests";
  }
  else {
    configure = `cmake -B ${ut.buildDir} -S .${ut.mode === "ledgerUT" ? " -DCMAKE_BUILD_TYPE=Debug" : ""}`;
    build = `cmake --build ${ut.buildDir}`;
  }
  return `cd ${ut.dir} && ([ -f ${ut.buildDir}/CMakeCache.txt ] || ${configure}) && ${build}`;
}

// Shell command running the built unit tests, failing with a hint when they are not built
export function unitTestsRunCommand(ut: UnitTests): string {
  const run = ut.mode === "presets"
    ? "ctest --preset unit-tests --output-on-failure"
    : `ctest --test-dir ${ut.buildDir} --output-on-failure`;
  return `cd ${ut.dir} && { [ -f ${ut.buildDir}/CTestTestfile.cmake ] || { echo "Build your unit tests before running them"; exit 1; }; } && ${run}`;
}

// Shell command generating the coverage report, to run after unitTestsRunCommand
export function unitTestsCoverageCommand(ut: UnitTests): string | undefined {
  switch (ut.mode) {
    case "presets":
      return "cmake --build --preset unit-tests --target generate_coverage";
    case "ledgerUT":
      return `cmake --build ${ut.buildDir} --target generate_coverage`;
    default:
      return ut.coverageReport ? `./${LEGACY_COVERAGE_SCRIPT}` : undefined;
  }
}

// Shell command removing the unit tests build and coverage files
export function unitTestsCleanCommand(ut: UnitTests): string {
  const legacyCoverage = ut.mode === "legacy" ? " coverage coverage.info" : "";
  return `cd ${ut.dir} && rm -rf ${ut.buildDir}${legacyCoverage}`;
}
