import * as cp from "child_process";
import * as fs from "fs";
import * as path from "path";
import { unzip, Unzipped } from "fflate";

// Swap tests need the Exchange app (main app) and other coin apps (libraries) as prebuilt binaries.
// The manifest use case of each dependency selects where its binaries come from:
// - `default`: the latest release of the repo, with one `app-<tag>-<device>.elf` file per device.
// - any other use case: the rolling pre-release tagged `test-binaries`, rebuilt on every push to the
//   master branch. It holds one zip per use case, named `<use_case>.zip`, with the
//   `build/<device>/bin/app.elf` files of all devices.
// The binaries are put where ragger expects them: `<MAIN_APP_DIR | SIDELOADED_APPS_DIR>/<repo>/build/<device>/bin/app.elf`.

const MAIN_APP_REPO = /^app-exchange(-dev)?$/;
const RELEASE_TAG = "test-binaries";
const DEFAULT_USE_CASE = "default";
// Minimum time between two GitHub checks of the same dependency.
export const CHECK_INTERVAL_MS = 10 * 60 * 1000;

// Configuration errors (missing pre-release, use case or ELF files) of each dependency. They are shown
// again without GitHub calls during CHECK_INTERVAL_MS: without a marker, each call would query GitHub.
const configErrors = new Map<string, { time: number; message: string }>();

// Forget the configuration errors: the next download queries GitHub again.
export function clearConfigurationErrors() {
  configErrors.clear();
}

export interface SwapDependency {
  gitRepoUrl: string;
  useCase: string;
}

export interface ConftestDirs {
  mainDir?: string;
  libsDir?: string;
}

export interface DownloadPlanItem {
  repoSlug: string;
  // `<use_case>.zip` of the `test-binaries` release, or undefined for the latest release (`default` use case).
  asset?: string;
  destDir: string;
}

interface ReleaseInfo {
  // Commit of the `test-binaries` tag, or tag of the latest release.
  version: string;
  assets: Map<string, number>;
}

// Read the dependencies directories configured in the swap conftest.py (ragger options).
export function parseConftestDirs(conftest: string): ConftestDirs {
  // No "#" before the option on its line: a commented-out assignment does not match.
  const read = (option: string) => conftest.match(new RegExp(`^[^#\\n]*\\b${option}\\s*=\\s*["']([^"']+?)/?["']`, "m"))?.[1];
  return { mainDir: read("MAIN_APP_DIR"), libsDir: read("SIDELOADED_APPS_DIR") };
}

export function planDownloads(deps: SwapDependency[], dirs: { mainDir: string; libsDir: string }): DownloadPlanItem[] {
  return deps.map((dep) => {
    const repoSlug = dep.gitRepoUrl.replace(/\.git$/, "").split("/").slice(-2).join("/");
    const repoName = path.posix.basename(repoSlug);
    const baseDir = MAIN_APP_REPO.test(repoName) ? dirs.mainDir : dirs.libsDir;
    const asset = dep.useCase === DEFAULT_USE_CASE ? undefined : `${dep.useCase}.zip`;
    return { repoSlug, asset, destDir: path.posix.join(baseDir, repoName) };
  });
}

// Token for private repositories (and a higher API rate limit): GH_TOKEN, GITHUB_TOKEN, else the `gh` CLI login.
export function getGithubToken(): string | undefined {
  const fromEnv = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (fromEnv) {
    return fromEnv;
  }
  try {
    return cp.execFileSync("gh", ["auth", "token"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim() || undefined;
  }
  catch {
    return undefined;
  }
}

// GitHub could not answer: no network, rate limit or server error. The check is done again at the next
// call. Other errors (missing release, asset or file) come from the configuration: they do not change soon.
class GithubUnreachableError extends Error {}

// The release does not hold what the manifest asks for: missing pre-release, use case or ELF files, or an
// invalid device name. Only these errors are remembered for CHECK_INTERVAL_MS.
class ConfigurationError extends Error {}

// Read a response body: a network failure during the read means that GitHub cannot be reached.
async function readBody<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  }
  catch (error) {
    throw new GithubUnreachableError(`GitHub cannot be reached: ${error instanceof Error ? error.message : error}`);
  }
}

// A 404 on a release is a configuration error only if the repository is visible. Else the repository is
// private and the token is missing or expired.
async function releaseNotFoundError(res: Response, repoSlug: string, token: string | undefined, notFound: string, what: string): Promise<Error> {
  const message = httpErrorMessage(res, what);
  if (isUnreachable(res)) {
    return new GithubUnreachableError(message);
  }
  if (res.status === 404 && (await github(`repos/${repoSlug}`, token)).ok) {
    return new ConfigurationError(notFound);
  }
  return new Error(message);
}

function isUnreachable(res: Response): boolean {
  return res.status >= 500 || ((res.status === 403 || res.status === 429) && res.headers.get("x-ratelimit-remaining") === "0");
}

async function github(apiPath: string, token: string | undefined, accept = "application/vnd.github+json"): Promise<Response> {
  const headers = new Headers();
  headers.set("Accept", accept);
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  try {
    return await fetch(`https://api.github.com/${apiPath}`, { headers });
  }
  catch (error) {
    throw new GithubUnreachableError(`GitHub cannot be reached: ${error instanceof Error ? error.message : error}`);
  }
}

// Error message of a failed GitHub API response: rate limit, or release not found.
function httpErrorMessage(res: Response, what: string): string {
  if ((res.status === 403 || res.status === 429) && res.headers.get("x-ratelimit-remaining") === "0") {
    return `GitHub API rate limit reached while reading ${what} (HTTP ${res.status}). Set GH_TOKEN or log in with 'gh auth login'.`;
  }
  return `${what} not found (HTTP ${res.status}). Private repository? Set GH_TOKEN or log in with 'gh auth login'.`;
}

// Only Exchange publishes a `test-binaries` pre-release: tell the user how to fix the manifest.
function missingPreReleaseMessage(repoSlug: string): string {
  return `${repoSlug} has no '${RELEASE_TAG}' pre-release. Only Exchange publishes one. `
    + `If this dependency is not Exchange, set use_case = "${DEFAULT_USE_CASE}" for it in ledger_app.toml to use its latest release. `
    + "If it is Exchange, the pre-release appears after the next push to its public master branch. "
    + "If the repository is private, set GH_TOKEN or log in with 'gh auth login'.";
}

// The release tag is moved to the commit the binaries were built from: its SHA tells if they changed.
async function getRelease(repoSlug: string, token: string | undefined): Promise<ReleaseInfo> {
  const ref = await github(`repos/${repoSlug}/git/ref/tags/${RELEASE_TAG}`, token);
  const release = await github(`repos/${repoSlug}/releases/tags/${RELEASE_TAG}`, token);
  if (!ref.ok || !release.ok) {
    const failed = ref.ok ? release : ref;
    throw await releaseNotFoundError(failed, repoSlug, token, missingPreReleaseMessage(repoSlug), `${repoSlug} release '${RELEASE_TAG}'`);
  }
  const assets = (await readBody(() => release.json()) as { assets: { name: string; id: number }[] }).assets;
  return {
    version: (await readBody(() => ref.json()) as { object: { sha: string } }).object.sha,
    assets: new Map(assets.map(asset => [asset.name, asset.id])),
  };
}

// The latest release holds one `app-<tag>-<device>.elf` file per device: its tag tells if they changed.
async function getLatestRelease(repoSlug: string, token: string | undefined): Promise<ReleaseInfo> {
  const release = await github(`repos/${repoSlug}/releases/latest`, token);
  if (!release.ok) {
    throw await releaseNotFoundError(release, repoSlug, token, `${repoSlug} has no release.`, `${repoSlug} latest release`);
  }
  const data = await readBody(() => release.json()) as Record<string, unknown>;
  const assets = data.assets as { name: string; id: number }[];
  return { version: String(data["tag_name"]), assets: new Map(assets.map(asset => [asset.name, asset.id])) };
}

async function downloadAsset(repoSlug: string, assetId: number, token: string | undefined): Promise<Uint8Array> {
  const res = await github(`repos/${repoSlug}/releases/assets/${assetId}`, token, "application/octet-stream");
  if (!res.ok) {
    throw isUnreachable(res) ? new GithubUnreachableError(`HTTP ${res.status}`) : new Error(`HTTP ${res.status}`);
  }
  return new Uint8Array(await readBody(() => res.arrayBuffer()));
}

// Unzip in memory and check every entry before anything is written. Asynchronous: the extension host
// stays responsive during the extraction.
async function unzipFiles(zip: Uint8Array, destDir: string): Promise<[string, Uint8Array][]> {
  const files = await new Promise<Unzipped>((resolve, reject) => {
    unzip(zip, (error, data) => (error ? reject(error) : resolve(data)));
  });
  const entries: [string, Uint8Array][] = [];
  for (const [name, data] of Object.entries(files)) {
    const filePath = path.resolve(destDir, name);
    if (name.endsWith("/")) {
      continue;
    }
    if (!filePath.startsWith(path.resolve(destDir) + path.sep)) {
      throw new Error(`unsafe path in zip: ${name}`);
    }
    entries.push([filePath, data]);
  }
  return entries;
}

async function writeFiles(files: [string, Uint8Array][]) {
  for (const [filePath, data] of files) {
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    await fs.promises.writeFile(filePath, data);
  }
}

// Remove the binaries of the previous version: the new source can hold fewer devices, and the
// binaries of two sources must not stay side by side.
function removeOldBinaries(destPath: string) {
  fs.rmSync(path.join(destPath, "build"), { recursive: true, force: true });
}

// Called with a short description of each download, for example "app-ethereum 1.24.0 (5 devices)".
export interface DownloadEvents {
  onStart: (label: string) => void;
  onDone: (label: string) => void;
  // GitHub could not answer (no network, rate limit, server error): the check must be done again soon.
  onCheckFailed?: () => void;
}

// Download the swap dependencies binaries of the `test-binaries` releases and extract them. Returns the errors messages, if any.
// Without `checkForUpdates`, binaries that were already downloaded are kept without contacting GitHub.
export async function downloadSwapDependencies(
  appRoot: string,
  swapTestsDir: string,
  deps: SwapDependency[],
  checkForUpdates: boolean = true,
  events?: DownloadEvents,
): Promise<string[]> {
  const conftestPath = path.join(appRoot, swapTestsDir, "conftest.py");
  const { mainDir, libsDir } = fs.existsSync(conftestPath) ? parseConftestDirs(fs.readFileSync(conftestPath, "utf8")) : {};
  if (!mainDir || !libsDir) {
    return [`MAIN_APP_DIR or SIDELOADED_APPS_DIR not found in ${conftestPath}`];
  }

  const errors: string[] = [];
  const token = getGithubToken();
  const releases = new Map<string, Promise<ReleaseInfo>>();
  for (const { repoSlug, asset, destDir } of planDownloads(deps, { mainDir, libsDir })) {
    const label = asset ?? `${repoSlug} latest release`;
    const destPath = path.resolve(appRoot, destDir);
    if (!destPath.startsWith(path.resolve(appRoot) + path.sep)) {
      errors.push(`Download of ${label} skipped: ${destDir} is outside the app folder`);
      continue;
    }
    const commitPath = path.join(destPath, ".test-binaries-commit");
    if (!checkForUpdates && fs.existsSync(commitPath)) {
      continue;
    }
    const errorKey = `${destPath}@${asset ?? "latest"}`;
    const configError = configErrors.get(errorKey);
    if (configError && Date.now() - configError.time < CHECK_INTERVAL_MS) {
      if (!fs.existsSync(commitPath)) {
        errors.push(configError.message);
      }
      continue;
    }
    const releaseKey = `${repoSlug}@${asset ? RELEASE_TAG : "latest"}`;
    if (!releases.has(releaseKey)) {
      releases.set(releaseKey, asset ? getRelease(repoSlug, token) : getLatestRelease(repoSlug, token));
    }
    const repoName = repoSlug.split("/").pop()!;
    let downloadLabel = "";
    try {
      const { version, assets } = await releases.get(releaseKey)!;
      const downloaded = asset ? `${asset}@${version}` : `release@${version}`;
      if (fs.existsSync(commitPath) && fs.readFileSync(commitPath, "utf8") === downloaded) {
        continue;
      }
      if (asset) {
        const assetId = assets.get(asset);
        if (assetId === undefined) {
          const useCase = asset.replace(/\.zip$/, "");
          const available = [...assets.keys()].map(name => name.replace(/\.zip$/, "")).sort().join(", ") || "none";
          throw new ConfigurationError(`the '${RELEASE_TAG}' pre-release of ${repoSlug} has no ${asset} (available use cases: ${available}). `
            + `If you need ${useCase}, add it to use_cases in the publish_test_binaries.yml workflow of ${repoSlug}. `
            + "Else, set one of the available use cases in ledger_app.toml.");
        }
        downloadLabel = `${repoName} ${asset}`;
        events?.onStart(downloadLabel);
        const files = await unzipFiles(await downloadAsset(repoSlug, assetId, token), destPath);
        // Invalidate the marker first: a failed write must not look like a valid download.
        fs.rmSync(commitPath, { force: true });
        removeOldBinaries(destPath);
        await writeFiles(files);
      }
      else {
        const prefix = `app-${version}-`;
        const elfs = [...assets].filter(([name]) => name.startsWith(prefix) && name.endsWith(".elf"));
        if (elfs.length === 0) {
          throw new ConfigurationError(`the latest release (${version}) of ${repoSlug} has no ${prefix}<device>.elf file. `
            + `If the repository publishes a '${RELEASE_TAG}' pre-release, set a use case that it provides in ledger_app.toml.`);
        }
        // The device comes from the asset name: it must not change the folder the file is written to.
        // Check all names before anything is removed, so that an invalid name keeps the previous binaries.
        const devices = elfs.map(([name, assetId]) => ({ name, assetId, device: name.slice(prefix.length, -".elf".length) }));
        const invalid = devices.find(({ device }) => !/^[a-z0-9_]+$/.test(device));
        if (invalid) {
          throw new ConfigurationError(`the latest release (${version}) of ${repoSlug} has an asset with an invalid device name: ${invalid.name}`);
        }
        downloadLabel = `${repoName} ${version} (${elfs.length} devices)`;
        events?.onStart(downloadLabel);
        // Download all files before anything is removed: a failed download keeps the previous binaries.
        const files: [string, Uint8Array][] = [];
        for (const { assetId, device } of devices) {
          files.push([path.join(destPath, "build", device, "bin", "app.elf"), await downloadAsset(repoSlug, assetId, token)]);
        }
        fs.rmSync(commitPath, { force: true });
        removeOldBinaries(destPath);
        await writeFiles(files);
      }
      fs.writeFileSync(commitPath, downloaded);
      configErrors.delete(errorKey);
      events?.onDone(downloadLabel);
    }
    catch (error) {
      const message = `Download of ${label} failed: ${error instanceof Error ? error.message : error}`;
      // Keep binaries downloaded earlier when GitHub cannot be reached.
      if (!fs.existsSync(commitPath)) {
        errors.push(message);
      }
      if (error instanceof GithubUnreachableError) {
        events?.onCheckFailed?.();
      }
      else if (error instanceof ConfigurationError) {
        configErrors.set(errorKey, { time: Date.now(), message });
      }
    }
  }
  return errors;
}
