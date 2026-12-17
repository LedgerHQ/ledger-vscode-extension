/**
 * Unit tests helpers, aligned on the LedgerHQ/ledger-app-workflows unit tests workflow.
 * This file must NOT import any VS Code module, so that it can be unit tested.
 */
import * as fs from "fs";
import * as path from "path";

/**
 * - presets: CMake app, unit tests built from the app with the SDK `unit-tests` preset
 * - ledgerUT: standalone CMake project in the unit tests directory, using the SDK LedgerUT framework
 * - legacy: standalone CMake project in the unit tests directory, without the LedgerUT framework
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

// include(LedgerUT) or include(<path>/LedgerUT.cmake), path quoted or not, command in any case
const LEDGER_UT_INCLUDE = /include\s*\([^)]*\bLedgerUT(\.cmake)?["']?\s*\)/i;
// Unit tests directory looked for when the manifest does not declare one
const DEFAULT_UNIT_DIRECTORY = "unit-tests";
// lcov error filters of the CI coverage script (ledger-app-workflows scripts/generate_coverage.sh)
const LCOV_CAPTURE = "--branch-coverage --rc geninfo_unexecuted_blocks=1 --ignore-errors negative,negative,gcov,gcov,inconsistent,inconsistent";
const LCOV_INCONSISTENT = "--branch-coverage --ignore-errors inconsistent,inconsistent";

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
  return { mode: "legacy", dir: unitDirectory, buildDir: "build", coverageReport: "coverage/index.html" };
}

// Shell command configuring and building the unit tests
export function unitTestsBuildCommand(ut: UnitTests): string {
  let configure: string;
  let build: string;
  if (ut.mode === "presets") {
    configure = "cmake --preset unit-tests";
    build = "cmake --build --preset unit-tests";
  }
  else {
    configure = `cmake -B "${ut.buildDir}" -S .${ut.mode === "ledgerUT" ? " -DCMAKE_BUILD_TYPE=Debug" : ""}`;
    build = `cmake --build "${ut.buildDir}"`;
  }
  return `cd "${ut.dir}" && ${configure} && ${build}`;
}

// Shell command running the built unit tests, failing with a hint when they are not built
export function unitTestsRunCommand(ut: UnitTests): string {
  const run = ut.mode === "presets"
    ? "ctest --preset unit-tests --output-on-failure"
    : `ctest --test-dir "${ut.buildDir}" --output-on-failure`;
  return `cd "${ut.dir}" && { [ -f "${ut.buildDir}/CTestTestfile.cmake" ] || { echo "Build your unit tests before running them"; exit 1; }; } && ${run}`;
}

// Shell command generating the coverage report, to run after unitTestsRunCommand
export function unitTestsCoverageCommand(ut: UnitTests): string {
  switch (ut.mode) {
    case "presets":
      return "cmake --build --preset unit-tests --target generate_coverage";
    case "ledgerUT":
      return `cmake --build "${ut.buildDir}" --target generate_coverage`;
    default:
      return legacyCoverageCommand(ut);
  }
}

// Same lcov and genhtml steps as the CI coverage script, without its Cobertura report
function legacyCoverageCommand(ut: UnitTests): string {
  const lcov = `lcov --directory . -b "$(realpath "${ut.buildDir}")"`;
  const testDir = path.posix.normalize(ut.dir).replace(/^\.\/?|\/$/g, "");
  return [
    `${lcov} ${LCOV_CAPTURE} --capture --initial -o coverage.base`,
    `${lcov} ${LCOV_CAPTURE} --capture -o coverage.capture`,
    `${lcov} ${LCOV_INCONSISTENT} --add-tracefile coverage.base --add-tracefile coverage.capture -o coverage.info`,
    `${lcov} ${LCOV_INCONSISTENT},unused,unused --remove coverage.info "*/${testDir}/*" "/usr/*" "/opt/*" -o coverage.info`,
    `genhtml ${LCOV_INCONSISTENT} coverage.info -o coverage`,
  ].join(" && ");
}

// Shell command removing the unit tests build and coverage files
export function unitTestsCleanCommand(ut: UnitTests): string {
  const legacyCoverage = ut.mode === "legacy" ? " coverage coverage.info coverage.base coverage.capture" : "";
  return `cd "${ut.dir}" && rm -rf "${ut.buildDir}"${legacyCoverage}`;
}
