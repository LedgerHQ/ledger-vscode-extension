import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { zipSync } from "fflate";
import { clearConfigurationErrors, downloadSwapDependencies, getGithubToken, parseConftestDirs, planDownloads } from "../../swapDependencies";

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
const ETHEREUM_RELEASE = [{ gitRepoUrl: "https://github.com/LedgerHQ/app-ethereum", useCase: "default" }];

interface FakeGithub {
  commit: string;
  assets: Record<string, Uint8Array>;
  // Latest release, used by the `default` use case.
  latestTag: string;
  latestAssets: Record<string, Uint8Array>;
  releaseStatus: number;
  // The repository is visible (public, or private with a valid token).
  repoVisible: boolean;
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
    latestTag: "1.0.0",
    latestAssets: {},
    releaseStatus: 200,
    repoVisible: true,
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
    // Asset ids: test-binaries assets from 1, latest release assets from 1001.
    const latestNames = Object.keys(github.latestAssets);
    let match: RegExpMatchArray | null;
    if (/^repos\/[^/]+\/[^/]+$/.test(apiPath)) {
      return new Response("{}", { status: github.repoVisible ? 200 : 404 });
    }
    if (github.releaseStatus !== 200) {
      return new Response("", { status: github.releaseStatus });
    }
    if (/^repos\/[^/]+\/[^/]+\/git\/ref\/tags\/test-binaries$/.test(apiPath)) {
      return json({ object: { sha: github.commit } });
    }
    if (/^repos\/[^/]+\/[^/]+\/releases\/tags\/test-binaries$/.test(apiPath)) {
      return json({ assets: names.map((name, index) => ({ name, id: index + 1 })) });
    }
    if (/^repos\/[^/]+\/[^/]+\/releases\/latest$/.test(apiPath)) {
      return json({ ["tag_name"]: github.latestTag, assets: latestNames.map((name, index) => ({ name, id: index + 1001 })) });
    }
    if ((match = apiPath.match(/^repos\/[^/]+\/[^/]+\/releases\/assets\/(\d+)$/))) {
      const id = Number(match[1]);
      const data = id > 1000 ? github.latestAssets[latestNames[id - 1001]] : github.assets[names[id - 1]];
      return new Response(data, { status: 200 });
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

  test("parseConftestDirs skips a commented-out assignment", () => {
    assert.deepStrictEqual(parseConftestDirs(`# configuration.OPTIONAL.MAIN_APP_DIR = "old"\n${CONFTEST}`), {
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

  test("planDownloads uses the latest release (no asset) for the default use case", () => {
    const plan = planDownloads(ETHEREUM_RELEASE, { mainDir: "m", libsDir: "l" });
    assert.deepStrictEqual(plan, [{ repoSlug: "LedgerHQ/app-ethereum", destDir: "l/app-ethereum", asset: undefined }]);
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
    test("default use case: downloads the elf of each device of the latest release", () => withFakeGithub(async ({ appRoot, github }) => {
      github.latestTag = "1.24.0";
      github.latestAssets["app-1.24.0-flex.elf"] = new TextEncoder().encode("eth-flex");
      github.latestAssets["app-1.24.0-apex_p.elf"] = new TextEncoder().encode("eth-apex_p");
      github.latestAssets["app-1.24.0-flex.elf.sha256"] = new TextEncoder().encode("not an elf");
      assert.deepStrictEqual(await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM_RELEASE), []);
      const destDir = path.join(appRoot, LIBS_DIR, "app-ethereum");
      assert.strictEqual(fs.readFileSync(path.join(destDir, "build/flex/bin/app.elf"), "utf8"), "eth-flex");
      assert.strictEqual(fs.readFileSync(path.join(destDir, "build/apex_p/bin/app.elf"), "utf8"), "eth-apex_p");
      assert.strictEqual(fs.readFileSync(path.join(destDir, MARKER), "utf8"), "release@1.24.0");
      assert.strictEqual(github.assetCalls(), 2);
    }));

    test("default use case: downloads again only when the release tag changes", () => withFakeGithub(async ({ appRoot, github }) => {
      github.latestAssets["app-1.0.0-flex.elf"] = new TextEncoder().encode("v1");
      await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM_RELEASE);
      await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM_RELEASE);
      assert.strictEqual(github.assetCalls(), 1);
      github.latestTag = "1.1.0";
      github.latestAssets = {};
      github.latestAssets["app-1.1.0-flex.elf"] = new TextEncoder().encode("v2");
      assert.deepStrictEqual(await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM_RELEASE), []);
      assert.strictEqual(github.assetCalls(), 2);
      const elfPath = path.join(appRoot, LIBS_DIR, "app-ethereum/build/flex/bin/app.elf");
      assert.strictEqual(fs.readFileSync(elfPath, "utf8"), "v2");
    }));

    test("removes the binaries of devices missing from the new version", () => withFakeGithub(async ({ appRoot, github }) => {
      github.assets["use_test_keys.zip"] = makeZip([["build/stax/bin/app.elf", "zip-stax"], ["build/flex/bin/app.elf", "zip-flex"]]);
      assert.deepStrictEqual(await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM), []);
      github.latestAssets["app-1.0.0-flex.elf"] = new TextEncoder().encode("release-flex");
      assert.deepStrictEqual(await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM_RELEASE), []);
      const buildDir = path.join(appRoot, LIBS_DIR, "app-ethereum", "build");
      assert.strictEqual(fs.readFileSync(path.join(buildDir, "flex/bin/app.elf"), "utf8"), "release-flex");
      assert.ok(!fs.existsSync(path.join(buildDir, "stax")));
    }));

    test("default use case: rejects a device name that leaves the destination folder", () => withFakeGithub(async ({ appRoot, github }) => {
      github.latestAssets["app-1.0.0-../../../x.elf"] = new TextEncoder().encode("bad");
      const errors = await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM_RELEASE);
      assert.strictEqual(errors.length, 1);
      assert.ok(errors[0].includes("invalid device name"), errors[0]);
      assert.ok(!fs.existsSync(path.join(appRoot, LIBS_DIR, "x.elf")));
      assert.strictEqual(github.assetCalls(), 0);
    }));

    test("default use case: an invalid device name keeps the previous binaries", () => withFakeGithub(async ({ appRoot, github }) => {
      github.latestAssets["app-1.0.0-flex.elf"] = new TextEncoder().encode("v1");
      assert.deepStrictEqual(await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM_RELEASE), []);
      github.latestTag = "1.1.0";
      github.latestAssets = {};
      github.latestAssets["app-1.1.0-flex.elf"] = new TextEncoder().encode("v2");
      github.latestAssets["app-1.1.0-../x.elf"] = new TextEncoder().encode("bad");
      let started = 0;
      const events = { onStart: () => started++, onDone: () => {} };
      await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM_RELEASE, true, events);
      const destDir = path.join(appRoot, LIBS_DIR, "app-ethereum");
      assert.strictEqual(fs.readFileSync(path.join(destDir, "build/flex/bin/app.elf"), "utf8"), "v1");
      assert.strictEqual(fs.readFileSync(path.join(destDir, MARKER), "utf8"), "release@1.0.0");
      assert.strictEqual(started, 0);
      assert.strictEqual(github.assetCalls(), 1);
    }));

    test("default use case: returns an error when the latest release has no elf", () => withFakeGithub(async ({ appRoot }) => {
      const errors = await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM_RELEASE);
      assert.strictEqual(errors.length, 1);
      assert.match(errors[0], /has no app-1\.0\.0-<device>\.elf file/);
      assert.ok(errors[0].includes("set a use case that it provides"), errors[0]);
    }));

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
      let checkFailed = 0;
      const events = { onStart: () => {}, onDone: () => {}, onCheckFailed: () => checkFailed++ };
      assert.deepStrictEqual(await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM, true, events), []);
      assert.strictEqual(checkFailed, 1);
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

    test("an invalid zip update keeps the previous binaries and marker", () => withFakeGithub(async ({ appRoot, github }) => {
      github.assets["use_test_keys.zip"] = makeZip([["build/flex/bin/app.elf", "v1"]]);
      await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM);
      const destDir = path.join(appRoot, LIBS_DIR, "app-ethereum");
      for (const update of [new TextEncoder().encode("this is not a zip file"), makeZip([["build/flex/bin/app.elf", "v2"], ["../evil.txt", "evil"]])]) {
        github.commit = github.commit + "x";
        github.assets["use_test_keys.zip"] = update;
        await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM);
        assert.strictEqual(fs.readFileSync(path.join(destDir, "build/flex/bin/app.elf"), "utf8"), "v1");
        assert.strictEqual(fs.readFileSync(path.join(destDir, MARKER), "utf8"), "use_test_keys.zip@sha1");
      }
    }));

    test("default use case: a failed download keeps the previous binaries", () => withFakeGithub(async ({ appRoot, github }) => {
      github.latestAssets["app-1.0.0-flex.elf"] = new TextEncoder().encode("v1");
      await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM_RELEASE);
      github.latestTag = "1.1.0";
      github.latestAssets = {};
      github.latestAssets["app-1.1.0-flex.elf"] = new TextEncoder().encode("v2");
      github.latestAssets["app-1.1.0-stax.elf"] = new TextEncoder().encode("v2");
      const realFetch = globalThis.fetch;
      let assetCalls = 0;
      globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
        if (String(input).includes("/releases/assets/") && ++assetCalls === 2) {
          return new Response("", { status: 404 });
        }
        return realFetch(input);
      }) as typeof fetch;
      await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM_RELEASE);
      globalThis.fetch = realFetch;
      const destDir = path.join(appRoot, LIBS_DIR, "app-ethereum");
      assert.strictEqual(fs.readFileSync(path.join(destDir, "build/flex/bin/app.elf"), "utf8"), "v1");
      assert.ok(!fs.existsSync(path.join(destDir, "build/stax")));
      assert.strictEqual(fs.readFileSync(path.join(destDir, MARKER), "utf8"), "release@1.0.0");
    }));

    test("returns an error when the asset is missing in the release", () => withFakeGithub(async ({ appRoot, github }) => {
      github.assets["other.zip"] = makeZip([["app.elf", "v1"]]);
      const errors = await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM);
      assert.strictEqual(errors.length, 1);
      assert.ok(errors[0].includes("Download of use_test_keys.zip failed"), errors[0]);
      assert.ok(errors[0].includes("available use cases: other"), errors[0]);
      assert.ok(errors[0].includes("If you need use_test_keys, add it to use_cases"), errors[0]);
    }));

    test("reports a failed check for a server error, not for a missing pre-release", () => withFakeGithub(async ({ appRoot, github }) => {
      let checkFailed = 0;
      const events = { onStart: () => {}, onDone: () => {}, onCheckFailed: () => checkFailed++ };
      github.releaseStatus = 503;
      assert.strictEqual((await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM, true, events)).length, 1);
      assert.strictEqual(checkFailed, 1);
      github.releaseStatus = 404;
      assert.strictEqual((await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM, true, events)).length, 1);
      assert.strictEqual(checkFailed, 1);
    }));

    test("shows a configuration error again without GitHub calls", () => withFakeGithub(async ({ appRoot, github }) => {
      github.releaseStatus = 404;
      const first = await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM, false);
      github.calls.length = 0;
      assert.deepStrictEqual(await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM, false), first);
      assert.deepStrictEqual(await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM, true), first);
      assert.deepStrictEqual(github.calls, []);
    }));

    test("queries GitHub again after a failure where GitHub did not answer", () => withFakeGithub(async ({ appRoot, github }) => {
      github.releaseStatus = 503;
      await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM, false);
      github.calls.length = 0;
      await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM, false);
      assert.ok(github.calls.length > 0);
    }));

    test("does not remember a 404 of a private repository without a valid token", () => withFakeGithub(async ({ appRoot, github }) => {
      github.releaseStatus = 404;
      github.repoVisible = false;
      const errors = await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM, false);
      assert.ok(errors[0].includes("Private repository? Set GH_TOKEN"), errors[0]);
      github.calls.length = 0;
      await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM, false);
      assert.ok(github.calls.length > 0);
    }));

    test("a network failure while reading an asset is not a configuration error", () => withFakeGithub(async ({ appRoot, github }) => {
      github.assets["use_test_keys.zip"] = makeZip([["app.elf", "v1"]]);
      const realFetch = globalThis.fetch;
      globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
        const res = await realFetch(input);
        if (String(input).includes("/releases/assets/")) {
          return { ok: true, status: 200, headers: res.headers, arrayBuffer: () => Promise.reject(new TypeError("terminated")) } as unknown as Response;
        }
        return res;
      }) as typeof fetch;
      let checkFailed = 0;
      const events = { onStart: () => {}, onDone: () => {}, onCheckFailed: () => checkFailed++ };
      const errors = await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM, false, events);
      globalThis.fetch = realFetch;
      assert.ok(errors[0].includes("GitHub cannot be reached"), errors[0]);
      assert.strictEqual(checkFailed, 1);
      assert.deepStrictEqual(await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM, false), []);
    }));

    test("clearConfigurationErrors makes the next download query GitHub again", () => withFakeGithub(async ({ appRoot, github }) => {
      github.releaseStatus = 404;
      await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM, false);
      github.releaseStatus = 200;
      github.assets["use_test_keys.zip"] = makeZip([["app.elf", "v1"]]);
      assert.strictEqual((await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM, false)).length, 1);
      clearConfigurationErrors();
      assert.deepStrictEqual(await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM, false), []);
    }));

    test("returns an error that tells how to fix a missing pre-release", () => withFakeGithub(async ({ appRoot, github }) => {
      github.releaseStatus = 404;
      const errors = await downloadSwapDependencies(appRoot, SWAP_TESTS_DIR, ETHEREUM);
      assert.strictEqual(errors.length, 1);
      assert.ok(errors[0].includes("LedgerHQ/app-ethereum"), errors[0]);
      assert.ok(errors[0].includes("GH_TOKEN"), errors[0]);
      assert.ok(errors[0].includes("set use_case = \"default\""), errors[0]);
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
