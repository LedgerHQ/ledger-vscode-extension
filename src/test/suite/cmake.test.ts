import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { detectCMakeApp, parseLedgerAppCMake, parseCMakeListInfo, cmakeBuildCommand } from "../../cmake";

function makeApp(cmakeLists: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmake-app-"));
  fs.writeFileSync(path.join(dir, "CMakeLists.txt"), cmakeLists);
  fs.writeFileSync(path.join(dir, "CMakePresets.json"), "{}");
  return dir;
}

suite("CMake Test Suite", () => {
  test("detectCMakeApp looks for a ledger_app() call outside comments", () => {
    const app = makeApp("include(${SDK}/cmake/LedgerApp.cmake)\nLedger_App(NAME Foo VARIANT_PARAM COIN VARIANTS BOL)");
    const noListInfo = () => assert.fail("no configure expected for literal values");
    assert.deepStrictEqual(detectCMakeApp(app, noListInfo), { name: "Foo", variantParam: "COIN", variants: ["BOL"] });
    assert.strictEqual(detectCMakeApp(makeApp("# ledger_app(NAME Foo)\nproject(foo)"), noListInfo), undefined);
  });

  test("detectCMakeApp configures the app when ledger_app() uses variables", () => {
    const app = makeApp("ledger_app(NAME \"${APPNAME}\" VARIANT_PARAM CHAIN VARIANTS ${SUPPORTED_CHAINS})");
    const listInfo = () => "Start dumping params\nAPPNAME=Ethereum\nStop dumping params\nVARIANTS CHAIN ethereum sepolia\n";
    assert.deepStrictEqual(detectCMakeApp(app, listInfo), { name: "Ethereum", variantParam: "CHAIN", variants: ["ethereum", "sepolia"] });
    assert.throws(() => parseCMakeListInfo("APPNAME=Foo\n"), /Cannot read/);
  });

  test("parseLedgerAppCMake reads name and variants", () => {
    const content = `
include($ENV{BOLOS_SDK}/cmake/LedgerApp.cmake)
ledger_app(
    # Application name
    NAME        "Passwords"

    VARIANT_PARAM NONE
    VARIANTS      pwmgr other # trailing comment

    ICON_NANOX  icons/nanox_icon_passwords.gif
    CURVES      secp256k1
    PATHS       "5265220'"
)
target_compile_definitions(app PRIVATE USE_CTAES)
`;
    assert.deepStrictEqual(parseLedgerAppCMake(content), {
      name: "Passwords",
      variantParam: "NONE",
      variants: ["pwmgr", "other"],
    });
  });

  test("parseLedgerAppCMake knows every ledger_app() keyword", () => {
    const content = `ledger_app(NAME "Foo" AUTHOR "Ledger" VARIANT_PARAM COIN VARIANTS BOL other DEPENDENCIES lib)`;
    assert.deepStrictEqual(parseLedgerAppCMake(content), { name: "Foo", variantParam: "COIN", variants: ["BOL", "other"] });
  });

  test("parseLedgerAppCMake keeps spaces of a quoted name", () => {
    const content = `ledger_app(NAME "Boilerplate App" VARIANT_PARAM COIN VARIANTS BOL CURVES secp256k1)`;
    assert.strictEqual(parseLedgerAppCMake(content)?.name, "Boilerplate App");
  });

  test("parseLedgerAppCMake ignores ) inside a comment or a quoted name", () => {
    const content = `LEDGER_APP(
    # Application name (shown on device)
    NAME "Foo (beta)" VARIANT_PARAM COIN VARIANTS BOL other
)`;
    assert.deepStrictEqual(parseLedgerAppCMake(content), { name: "Foo (beta)", variantParam: "COIN", variants: ["BOL", "other"] });
  });

  test("parseLedgerAppCMake rejects missing values and skips variables", () => {
    assert.throws(() => parseLedgerAppCMake("project(foo)"));
    assert.throws(() => parseLedgerAppCMake(`ledger_app(NAME "Foo" VARIANT_PARAM COIN VARIANTS BOL`), /Unterminated/);
    assert.throws(() => parseLedgerAppCMake(`ledger_app(NAME "Foo" VARIANT_PARAM COIN)`));
    assert.strictEqual(parseLedgerAppCMake(`ledger_app(NAME \${APP_NAME} VARIANT_PARAM COIN VARIANTS BOL)`), undefined);
  });

  test("cmakeBuildCommand converts use case flags and adds the variant", () => {
    const configureArgs = (options: Parameters<typeof cmakeBuildCommand>[2]) =>
      /cmake --preset flex --fresh ?(.*?) &&/.exec(cmakeBuildCommand("./", "flex", options))![1];
    assert.strictEqual(configureArgs({ flags: " TESTING=1  POPULATE=2 " }), "-DTESTING=1 -DPOPULATE=2");
    assert.strictEqual(configureArgs({ flags: "DEBUG" }), "-DDEBUG=1");
    assert.strictEqual(configureArgs({ flags: "" }), "");
    assert.strictEqual(configureArgs({ flags: "", variant: { name: "COIN", selected: "BOL" } }), "-DCOIN=BOL");
  });

  test("cmakeBuildCommand rejects defines unsafe in a shell command", () => {
    assert.throws(() => cmakeBuildCommand("./", "flex", { flags: `CFLAGS="-O0 -g"` }), /Unsupported character/);
    assert.throws(() => cmakeBuildCommand("./", "flex", { flags: "FOO=$(id)" }), /Unsupported character/);
    assert.throws(() => cmakeBuildCommand("./", "flex", { flags: "", variant: { name: "COIN", selected: "a'b" } }), /Unsupported/);
  });

  test("cmakeBuildCommand configures from scratch only on new arguments", () => {
    assert.strictEqual(
      cmakeBuildCommand("./", "flex", { flags: "DEBUG=1", variant: { name: "COIN", selected: "BOL" } }),
      `cd ./ && if [ ! -f build/flex/CMakeCache.txt ] || [ "$(cat build/flex/.vscode_configure_args 2>/dev/null)" != "-DDEBUG=1 -DCOIN=BOL" ]; then `
      + `cmake --preset flex --fresh -DDEBUG=1 -DCOIN=BOL && echo "-DDEBUG=1 -DCOIN=BOL" > build/flex/.vscode_configure_args; fi && `
      + `cmake --build --preset flex`,
    );
  });
});
