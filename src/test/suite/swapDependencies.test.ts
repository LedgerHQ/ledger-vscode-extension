import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { zipSync } from "fflate";
import { downloadSwapDependencies, getGithubToken, parseConftestDirs, planDownloads } from "../../swapDependencies";

const CONFTEST = `
configuration.OPTIONAL.BACKEND_SCOPE = "class"
configuration.OPTIONAL.MAIN_APP_DIR = "tests/swap/.test_dependencies/main"
configuration.OPTIONAL.SIDELOADED_APPS_DIR = "tests/swap/.test_dependencies/libraries/"
`;

const deps = [
  { gitRepoUrl: "https://github.com/LedgerHQ/app-exchange", useCase: "dbg_use_test_keys" },
  { gitRepoUrl: "https://github.com/LedgerHQ/app-ethereum.git", useCase: "use_test_keys" },
];

const SWAP_TESTS_DIR = "tests/swap";
const MAIN_DIR = "tests/swap/.test_dependencies/main";
const LIBS_DIR = "tests/swap/.test_dependencies/libraries";
const MARKER = ".test-binaries-commit";
const EXCHANGE = [deps[0]];
const ETHEREUM = [deps[1]];

interface FakeGithub {
  commit: string;
  assets: Record<string, Uint8Array>;
  releaseStatus: number;
  unreachable: boolean;
  calls: string[];
  assetCalls: () => number;
}

interface Env {
  root: string;
  appRoot: string;
  github: FakeGithub;
}

function makeZip(files: [string, string][]): Uint8Array {
  return zipSync(Object.fromEntries(files.map(([name, content]) => [name, new TextEncoder().encode(content)])));
}

function writeConftest(appRoot: string, content: string) {
  fs.mkdirSync(path.join(appRoot, SWAP_TESTS_DIR), { recursive: true });
  fs.writeFileSync(path.join(appRoot, SWAP_TESTS_DIR, "conftest.py"), content);
}

// Run `body` with a temporary app folder, a fake GitHub API behind `fetch` and a dummy GH_TOKEN (the `gh` CLI is never called).
async function withFakeGithub(body: (env: Env) => Promise<void>, conftest: string = CONFTEST) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "swap-deps-test-"));
  const appRoot = path.join(root, "app");
  const savedFetch = globalThis.fetch;
  const savedToken = process.env.GH_TOKEN;
  const github: FakeGithub = {
    commit: "sha1",
    assets: {},
    releaseStatus: 200,
    unreachable: false,
    calls: [],
    assetCalls: () => github.calls.filter(call => call.includes("/releases/assets/")).length,
  };
  const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200 });
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input);
    github.calls.push(url);
    if (github.unreachable) {
      throw new TypeError("fetch failed");
    }
    const apiPath = url.replace("https://api.github.com/", "");
    const names = Object.keys(github.assets);
    let match: RegExpMatchArray | null;
    if (github.releaseStatus !== 200) {
      return new Response("", { status: github.releaseStatus });
    }
    if (/^repos\/[^/]+\/[^/]+\/git\/ref\/tags\/test-binaries$/.test(apiPath)) {
      return json({ object: { sha: github.commit } });
    }
    if (/^repos\/[^/]+\/[^/]+\/releases\/tags\/test-binaries$/.test(apiPath)) {
      return json({ assets: names.map((name, index) => ({ name, id: index + 1 })) });
    }
    if ((match = apiPath.match(/^repos\/[^/]+\/[^/]+\/releases\/assets\/(\d+)$/))) {
      return new Response(github.assets[names[Number(match[1]) - 1]], { status: 200 });
    }
    return new Response("", { status: 404 });
  }) as typeof fetch;
  process.env.GH_TOKEN = "dummy-token";
  writeConftest(appRoot, conftest);
  try {
    await body({ root, appRoot, github });
  }
  finally {
    globalThis.fetch = savedFetch;
    if (savedToken === undefined) {
      delete process.env.GH_TOKEN;
    }
    else {
      process.env.GH_TOKEN = savedToken;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}

suite("Swap dependencies", () => {
  test("parseConftestDirs reads main and libraries dirs", () => {
    assert.deepStrictEqual(parseConftestDirs(CONFTEST), {
      mainDir: "tests/swap/.test_dependencies/main",
      libsDir: "tests/swap/.test_dependencies/libraries",
    });
  });

  test("parseConftestDirs returns undefined when dirs are missing", () => {
    assert.deepStrictEqual(parseConftestDirs("pytest_plugins = ()"), { mainDir: undefined, libsDir: undefined });
  });

  test("planDownloads puts exchange in main and others in libraries", () => {
    const plan = planDownloads(deps, { mainDir: "m", libsDir: "l" });
    assert.deepStrictEqual(plan, [
      { repoSlug: "LedgerHQ/app-exchange", destDir: "m/app-exchange", asset: "dbg_use_test_keys.zip" },
      { repoSlug: "LedgerHQ/app-ethereum", destDir: "l/app-ethereum", asset: "use_test_keys.zip" },
    ]);
  });

  test("planDownloads treats app-exchange-dev as the main app too", () => {
    const plan = planDownloads([{ gitRepoUrl: "https://github.com/me/app-exchange-dev", useCase: "u" }], { mainDir: "m", libsDir: "l" });
    assert.strictEqual(plan[0].destDir, "m/app-exchange-dev");
  });

  test("getGithubToken prefers the GH_TOKEN environment variable", () => {
    const saved = process.env.GH_TOKEN;
    process.env.GH_TOKEN = "token-from-env";
    try {
      assert.strictEqual(getGithubToken(), "token-from-env");
    }
    finally {
      if (saved === undefined) {
        delete process.env.GH_TOKEN;
      }
      else {
        process.env.GH_TOKEN = saved;
      }
    }
  });

  test("getGithubToken falls back to GITHUB_TOKEN when GH_TOKEN is unset", () => {
    const savedGh = process.env.GH_TOKEN;
    const savedGithub = process.env.GITHUB_TOKEN;
    delete process.env.GH_TOKEN;
    process.env.GITHUB_TOKEN = "github-token-from-env";
    try {
      assert.strictEqual(getGithubToken(), "github-token-from-env");
    }
    finally {
      if (savedGh === undefined) {
        delete process.env.GH_TOKEN;
      }
      else {
        process.env.GH_TOKEN = savedGh;
      }
      if (savedGithub === undefined) {
        delete process.env.GITHUB_TOKEN;
      }
      else {
        process.env.GITHUB_TOKEN = savedGithub;
      }
    }
  });

  suite("downloadSwapDependencies", () => {
    test("downloads and extracts the zips and writes the commit marker", () => withFakeGithub(async ({ appRoot, github }) => {
      github.assets["dbg_use_test_keys.zip"] = makeZip([["build/stax/bin/app.elf", "exchange-elf"]]);
      github.assets["use_test_keys.zip"] = makeZip([["build/flex/bin/app.elf", "eth-elf"]]);
      const errors = await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, deps);
      assert.deepStrictEqual(errors, []);
      const exchangeDir = path.join(appRoot, MAIN_DIR, "app-exchange");
      const ethereumDir = path.join(appRoot, LIBS_DIR, "app-ethereum");
      assert.strictEqual(fs.readFileSync(path.join(exchangeDir, "build/stax/bin/app.elf"), "utf8"), "exchange-elf");
      assert.strictEqual(fs.readFileSync(path.join(ethereumDir, "build/flex/bin/app.elf"), "utf8"), "eth-elf");
      assert.strictEqual(fs.readFileSync(path.join(exchangeDir, MARKER), "utf8"), "dbg_use_test_keys.zip@sha1");
      assert.strictEqual(fs.readFileSync(path.join(ethereumDir, MARKER), "utf8"), "use_test_keys.zip@sha1");
    }));

    test("does not download the asset again for the same commit", () => withFakeGithub(async ({ appRoot, github }) => {
      github.assets["use_test_keys.zip"] = makeZip([["app.elf", "v1"]]);
      assert.deepStrictEqual(await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM), []);
      assert.strictEqual(github.assetCalls(), 1);
      assert.deepStrictEqual(await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM), []);
      assert.strictEqual(github.assetCalls(), 1);
    }));

    test("downloads again when the commit changes", () => withFakeGithub(async ({ appRoot, github }) => {
      github.assets["use_test_keys.zip"] = makeZip([["app.elf", "v1"]]);
      await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM);
      github.commit = "sha2";
      github.assets["use_test_keys.zip"] = makeZip([["app.elf", "v2"]]);
      assert.deepStrictEqual(await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM), []);
      const destDir = path.join(appRoot, LIBS_DIR, "app-ethereum");
      assert.strictEqual(github.assetCalls(), 2);
      assert.strictEqual(fs.readFileSync(path.join(destDir, "app.elf"), "utf8"), "v2");
      assert.strictEqual(fs.readFileSync(path.join(destDir, MARKER), "utf8"), "use_test_keys.zip@sha2");
    }));

    test("makes no request without checkForUpdates when a marker exists", () => withFakeGithub(async ({ appRoot, github }) => {
      github.assets["use_test_keys.zip"] = makeZip([["app.elf", "v1"]]);
      await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM);
      github.calls.length = 0;
      github.commit = "sha2";
      assert.deepStrictEqual(await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM, false), []);
      assert.deepStrictEqual(github.calls, []);
    }));

    test("downloads without checkForUpdates when no marker exists", () => withFakeGithub(async ({ appRoot, github }) => {
      github.assets["use_test_keys.zip"] = makeZip([["app.elf", "v1"]]);
      assert.deepStrictEqual(await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM, false), []);
      assert.strictEqual(github.assetCalls(), 1);
      assert.ok(fs.existsSync(path.join(appRoot, LIBS_DIR, "app-ethereum", MARKER)));
    }));

    test("keeps the downloaded files when GitHub is unreachable", () => withFakeGithub(async ({ appRoot, github }) => {
      github.assets["use_test_keys.zip"] = makeZip([["app.elf", "v1"]]);
      await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM);
      github.unreachable = true;
      assert.deepStrictEqual(await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM), []);
      const destDir = path.join(appRoot, LIBS_DIR, "app-ethereum");
      assert.strictEqual(fs.readFileSync(path.join(destDir, "app.elf"), "utf8"), "v1");
      assert.strictEqual(fs.readFileSync(path.join(destDir, MARKER), "utf8"), "use_test_keys.zip@sha1");
    }));

    test("returns an error when GitHub is unreachable and nothing was downloaded", () => withFakeGithub(async ({ appRoot, github }) => {
      github.unreachable = true;
      const errors = await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM);
      assert.strictEqual(errors.length, 1);
      assert.ok(errors[0].startsWith("Download of use_test_keys.zip failed"), errors[0]);
    }));

    test("leaves no marker when the extraction fails", () => withFakeGithub(async ({ appRoot, github }) => {
      github.assets["use_test_keys.zip"] = new TextEncoder().encode("this is not a zip file");
      const errors = await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM);
      assert.strictEqual(errors.length, 1);
      assert.ok(errors[0].startsWith("Download of use_test_keys.zip failed"), errors[0]);
      assert.ok(!fs.existsSync(path.join(appRoot, LIBS_DIR, "app-ethereum", MARKER)));
    }));

    test("removes the old marker when the extraction of an update fails", () => withFakeGithub(async ({ appRoot, github }) => {
      github.assets["use_test_keys.zip"] = makeZip([["app.elf", "v1"]]);
      await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM);
      github.commit = "sha2";
      github.assets["use_test_keys.zip"] = new TextEncoder().encode("this is not a zip file");
      const errors = await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM);
      assert.strictEqual(errors.length, 1);
      assert.ok(!fs.existsSync(path.join(appRoot, LIBS_DIR, "app-ethereum", MARKER)));
    }));

    test("returns an error when the asset is missing in the release", () => withFakeGithub(async ({ appRoot, github }) => {
      github.assets["other.zip"] = makeZip([["app.elf", "v1"]]);
      const errors = await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM);
      assert.strictEqual(errors.length, 1);
      assert.ok(errors[0].includes("Download of use_test_keys.zip failed"), errors[0]);
      assert.ok(errors[0].includes("not found"), errors[0]);
    }));

    test("returns an error naming the repository and GH_TOKEN when the release is missing", () => withFakeGithub(async ({ appRoot, github }) => {
      github.releaseStatus = 404;
      const errors = await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM);
      assert.strictEqual(errors.length, 1);
      assert.ok(errors[0].includes("LedgerHQ/app-ethereum"), errors[0]);
      assert.ok(errors[0].includes("GH_TOKEN"), errors[0]);
      assert.ok(errors[0].includes("404"), errors[0]);
    }));

    test("returns an error when conftest.py is missing", () => withFakeGithub(async ({ appRoot, github }) => {
      fs.rmSync(path.join(appRoot, SWAP_TESTS_DIR, "conftest.py"));
      const errors = await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM);
      assert.strictEqual(errors.length, 1);
      assert.ok(errors[0].includes("MAIN_APP_DIR or SIDELOADED_APPS_DIR not found"), errors[0]);
      assert.deepStrictEqual(github.calls, []);
    }));

    test("returns an error when conftest.py has no dependencies directories", () => withFakeGithub(async ({ appRoot, github }) => {
      const errors = await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM);
      assert.strictEqual(errors.length, 1);
      assert.ok(errors[0].includes("MAIN_APP_DIR or SIDELOADED_APPS_DIR not found"), errors[0]);
      assert.deepStrictEqual(github.calls, []);
    }, "pytest_plugins = ()"));

    test("skips a destination outside the app folder", () => withFakeGithub(async ({ root, appRoot, github }) => {
      github.assets["dbg_use_test_keys.zip"] = makeZip([["app.elf", "exchange"]]);
      github.assets["use_test_keys.zip"] = makeZip([["app.elf", "eth"]]);
      const errors = await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, deps);
      assert.strictEqual(errors.length, 1);
      assert.ok(errors[0].includes("outside the app folder"), errors[0]);
      assert.ok(!fs.existsSync(path.join(root, "outside")));
      assert.ok(fs.existsSync(path.join(appRoot, MAIN_DIR, "app-exchange", MARKER)));
      assert.strictEqual(github.assetCalls(), 1);
    }, `MAIN_APP_DIR = "${MAIN_DIR}"\nSIDELOADED_APPS_DIR = "../outside"\n`));

    test("rejects a zip entry escaping the destination folder", () => withFakeGithub(async ({ appRoot, github }) => {
      github.assets["use_test_keys.zip"] = makeZip([["../evil.txt", "evil"]]);
      const errors = await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM);
      const libsDir = path.join(appRoot, LIBS_DIR);
      assert.strictEqual(errors.length, 1);
      assert.ok(errors[0].includes("unsafe path in zip"), errors[0]);
      assert.ok(!fs.existsSync(path.join(libsDir, "evil.txt")));
      assert.ok(!fs.existsSync(path.join(libsDir, "app-ethereum", MARKER)));
    }));
  });
});
