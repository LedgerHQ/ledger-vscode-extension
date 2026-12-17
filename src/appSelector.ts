import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import * as fg from "fast-glob";
import * as toml from "@ltd/j-toml";
import { platform } from "node:process";
import * as cp from "child_process";
import { getDockerUserOpt } from "./containerManager";
import { TaskProvider } from "./taskProvider";
import { LedgerDevice, TargetSelector } from "./targetSelector";
import { pushError, updateSetting, getSetting } from "./extension";
import { Webview } from "./webview/webviewProvider";
import { detectCMakeApp, cmakeBuildCommand, cmakeListInfoCommand } from "./cmake";
import { CHECK_INTERVAL_MS, SwapDependency, clearConfigurationErrors, downloadSwapDependencies } from "./swapDependencies";
import { TestsListResult, mergeSelection, selectedTestsAfterRefresh, testIdFromAppRoot } from "./pytestTargets";
import { coalescedByKey, serialized } from "./asyncRunners";
import { UnitTests, detectUnitTests } from "./unitTests";
const APP_DETECTION_FILES: string[] = ["Makefile", "ledger_app.toml"];
const C_APP_DETECTION_STRING: string = "include $(BOLOS_SDK)/Makefile.defines";
const C_APP_NAME_MAKEFILE_VAR: string = "APPNAME";
const C_VARIANT_MAKEFILE_VAR: string = "VARIANTS";
const PYTEST_DETECTION_FILE: string = "conftest.py";
const GIT_MODULES_FILE: string = ".gitmodules";

type AppType = "manifest" | "legacyManifest" | "makefile";

// Define valid app languages
const validLanguages = ["rust", "c"] as const;
// Define the AppLanguage type
export type AppLanguage = (typeof validLanguages)[number];
// Build system of an app: make or cmake for a C app, cargo for a Rust app
export type BuildSystem = "make" | "cmake" | "cargo";

export interface TestDependency {
  gitRepoUrl: string;
  gitRepoRef: string;
  useCase: string;
}
export interface TestUseCase {
  name: string;
  dependencies: TestDependency[];
}
export interface BuildUseCase {
  name: string;
  // Make variable assignments of the use case, e.g. "DEBUG=1"
  flags: string;
}
export interface VariantList {
  name: string;
  selected: string;
  values: string[];
}

export interface App {
  name: string;
  folderName: string;
  folderUri: vscode.Uri;
  containerName: string;
  buildDirPath: string;
  language: AppLanguage;
  buildSystem: BuildSystem;
  // If the manifest has a pytest.standalone directory property, it is parsed here
  standaloneTestsDir?: string;
  // If the manifest has a pytest.swap directory property, it is parsed here
  swapTestsDir?: string;
  // Dependencies of the swap tests (pytest.swap.dependencies in the manifest), downloaded from their latest release
  swapDependencies?: SwapDependency[];
  // If the app has a swap tests directory, the tests list is parsed here
  swapTestsList?: string[];
  // Unit tests of a C app, if any
  unitTests?: UnitTests;
  // If the app has a functional tests directory, the tests list is parsed here
  functionalTestsList?: string[];
  selectedTests?: string[];
  // The new manifest format allows to specify the compatible devices
  compatibleDevices: LedgerDevice[];
  // If the app is a Rust app, the package name is parsed from the Cargo.toml
  packageName?: string;
  // If the app manifest has a tests dependencies (optional) section with use cases, they are parsed here
  testsUseCases?: TestUseCase[];
  selectedTestUseCase?: TestUseCase;
  builtTestDependencies?: boolean;
  // If the app manifest has build use cases (optional) section they are parsed here
  buildUseCases?: BuildUseCase[];
  selectedBuildUseCase?: BuildUseCase;
  // Supported variants
  variants?: VariantList;
}

let appList: App[] = [];
let selectedApp: App | undefined;

let appSelectedEmitter: vscode.EventEmitter<string> = new vscode.EventEmitter<string>();
export const onAppSelectedEvent: vscode.Event<string> = appSelectedEmitter.event;

let testUseCaseSelected: vscode.EventEmitter<void> = new vscode.EventEmitter<void>();
export const onTestUseCaseSelected: vscode.Event<void> = testUseCaseSelected.event;

let useCaseSelectedEmitter: vscode.EventEmitter<string> = new vscode.EventEmitter<string>();
export const onUseCaseSelectedEvent: vscode.Event<string> = useCaseSelectedEmitter.event;

let variantSelectedEmitter: vscode.EventEmitter<void> = new vscode.EventEmitter<void>();
export const onVariantSelectedEvent: vscode.Event<void> = variantSelectedEmitter.event;

let testsSelectedEmitter: vscode.EventEmitter<void> = new vscode.EventEmitter<void>();
export const onTestsSelectedEvent: vscode.Event<void> = testsSelectedEmitter.event;

export function getSelectedBuidUseCase(): string {
  if (selectedApp && selectedApp.selectedBuildUseCase) {
    return selectedApp.selectedBuildUseCase.name;
  }
  // No use case defined in manifest, no selection
  return "";
}

export function setBuildUseCase(name: string) {
  if (selectedApp && selectedApp?.buildUseCases) {
    for (let useCase of selectedApp?.buildUseCases) {
      if (useCase.name === name) {
        selectedApp.selectedBuildUseCase = useCase;
        // Save the selected use case in the app repo settings
        updateSetting("selectedUseCase", name, selectedApp.folderUri);
        break;
      }
    }
  }
}

export async function showBuildUseCase() {
  const buildUseCaseNames = selectedApp?.buildUseCases?.map(buildUseCases => buildUseCases.name);
  let result = undefined;
  if (buildUseCaseNames) {
    result = await vscode.window.showQuickPick(buildUseCaseNames, {
      placeHolder: "Please select a use case",
    });
  }
  if (result) {
    setBuildUseCase(result.toString());
    useCaseSelectedEmitter.fire(result.toString());
  }
  return result;
}

export function setVariant(name: string) {
  if (selectedApp && selectedApp?.variants) {
    for (let variant of selectedApp?.variants.values) {
      if (variant === name) {
        selectedApp.variants.selected = variant;
        // Save the selected variant in the app repo settings
        updateSetting("selectedVariant", name, selectedApp.folderUri);
        break;
      }
    }
  }
}

export async function showVariant() {
  if (selectedApp) {
    if (selectedApp.variants) {
      const items: string[] = [];
      for (let variant of selectedApp.variants.values) {
        items.push(variant);
      }
      const result = await vscode.window.showQuickPick(items, {
        placeHolder: "Please select a variant",
      });
      if (result) {
        setVariant(result.toString());
        variantSelectedEmitter.fire();
      }
      return result;
    }
    return "";
  }
}

function detectAppType(appFolder: vscode.Uri): [AppType?, string?] {
  const searchPatterns = APP_DETECTION_FILES.map(file => path.join(appFolder.fsPath, `**/${file}`).replace(/\\/g, "/"));
  const makefileOrToml = fg.sync(searchPatterns, { onlyFiles: true, deep: 2 });

  let appTypeAndFile: [AppType?, string?] = [undefined, undefined];

  if (makefileOrToml.length > 0) {
    const manifest = makefileOrToml.find(file => file.endsWith("ledger_app.toml"));
    if (manifest) {
      const fileContent = fs.readFileSync(manifest, "utf-8");
      const tomlContent = toml.parse(fileContent);
      if (tomlContent["rust-app"]) {
        appTypeAndFile = ["legacyManifest", manifest];
      }
      else {
        appTypeAndFile = ["manifest", manifest];
      }
    }
    else {
      for (let file of makefileOrToml) {
        const fileContent = fs.readFileSync(file, "utf-8");
        if (fileContent.includes(C_APP_DETECTION_STRING)) {
          appTypeAndFile = ["makefile", file];
          break;
        }
      }
    }
  }
  return appTypeAndFile;
}

export function findAppInFolder(folderUri: vscode.Uri): App | undefined {
  let app: App | undefined = undefined;

  const appFolderUri = folderUri;
  const folderStr = folderUri.toString(true);
  const appFolderName = path.basename(folderStr);
  const containerName = `${appFolderName}-container`;

  let appName = "unknown";
  let appLanguage: AppLanguage = "c";
  let testsDir = undefined;
  let swapTestsDir = undefined;
  let swapDependencies: SwapDependency[] | undefined = undefined;
  let packageName = undefined;
  let compatibleDevices: LedgerDevice[] = ["Nano S", "Nano S Plus", "Nano X", "Stax", "Flex", "Apex p", "Apex m", "Apollo"];
  let testsUseCases = undefined;
  let buildUseCases = undefined;
  let variants = undefined;
  let buildDirPath = "./";
  let buildSystem: BuildSystem = "make";
  let cmakeVariantParam = "";
  let cmakeVariants: string[] = [];
  let unitTests: UnitTests | undefined = undefined;
  let found = true;

  try {
    let [appType, appFile] = detectAppType(folderUri);

    let fileContent = "";
    if (appFile) {
      fileContent = fs.readFileSync(appFile || "", "utf-8");
    }

    buildDirPath = path.relative(folderUri.fsPath, path.dirname(appFile || ""));
    buildDirPath = buildDirPath === "" ? "./" : buildDirPath;

    switch (appType) {
      case "manifest": {
        console.log("Found manifest in " + appFolderName);
        let tomlContent = toml.parse(fileContent);
        [appLanguage, buildDirPath, compatibleDevices, testsDir, swapTestsDir, testsUseCases, buildUseCases, swapDependencies]
          = parseManifest(tomlContent);
        if (appLanguage === "c") {
          const hostBuildDirPath = path.resolve(appFolderUri.fsPath, buildDirPath);
          // A Makefile app takes precedence over CMake
          const cmakeInfo = isMakefileApp(hostBuildDirPath)
            ? undefined
            : detectCMakeApp(hostBuildDirPath, () => getCMakeListInfo(folderUri.fsPath, buildDirPath));
          if (cmakeInfo) {
            buildSystem = "cmake";
            appName = cmakeInfo.name;
            cmakeVariantParam = cmakeInfo.variantParam;
            cmakeVariants = cmakeInfo.variants;
          }
          else {
            appName = getAppName(folderUri.fsPath);
          }
          unitTests = detectUnitTests(appFolderUri.fsPath, buildDirPath, getProperty(tomlContent, "tests.unit_directory"));
          vscode.commands.executeCommand("setContext", "ledgerDevTools.showSelectBuildMode", true);
        }
        else {
          let hostBuildDirPath = buildDirPath.startsWith("./") ? path.join(appFolderUri.fsPath, buildDirPath) : buildDirPath;
          [appName, packageName] = parseCargoToml(path.join(hostBuildDirPath, "Cargo.toml"));
          vscode.commands.executeCommand("setContext", "ledgerDevTools.showSelectBuildMode", false);
        }
        break;
      }
      case "legacyManifest": {
        console.log("Found deprecated rust manifest in " + appFolderName);
        let tomlContent = toml.parse(fileContent);
        [buildDirPath, appName, packageName] = parseLegacyRustManifest(tomlContent, appFolderUri);
        testsDir = findFunctionalTestsWithoutManifest(appFolderUri);
        compatibleDevices = ["Nano S", "Nano S Plus", "Nano X"];
        appLanguage = "rust";
        showManifestWarning(appFolderName, true);
        break;
      }
      case "makefile": {
        appName = getAppName(folderUri.fsPath);
        testsDir = findFunctionalTestsWithoutManifest(appFolderUri);
        unitTests = detectUnitTests(appFolderUri.fsPath, "./");
        showManifestWarning(appFolderName, false);
        break;
      }
      default:
        found = false;
        break;
    }
  }
  catch (error) {
    let err = new Error();
    if (!(error instanceof Error)) {
      err.message = String(error);
    }
    else {
      err = error;
    }
    pushError("App detection failed in " + appFolderName + ". " + err.message);
    found = false;
  }

  // Add the app to the list
  if (found) {
    if (appLanguage === "c") {
      variants
        = buildSystem === "cmake"
          ? getCMakeAppVariants(cmakeVariantParam, cmakeVariants, appName, appFolderUri)
          : getAppVariants(folderUri.fsPath, appName, appFolderUri);
      if (variants.values.length > 1) {
        vscode.commands.executeCommand("setContext", "ledgerDevTools.showSelectVariant", true);
      }
      else {
        vscode.commands.executeCommand("setContext", "ledgerDevTools.showSelectVariant", false);
      }
    }
    else {
      buildSystem = "cargo";
      vscode.commands.executeCommand("setContext", "ledgerDevTools.showSelectVariant", false);
    }
    // Log all found fields
    console.log(
      `Found app '${appName}' in folder '${appFolderName}' with buildDirPath '${buildDirPath}', language '${appLanguage}' and build system '${buildSystem}'`,
    );

    // Retrieve last use case name from settings
    let selectedBuildUseCase = getLastSelectedUseCase(buildUseCases, folderUri);

    app = {
      name: appName,
      folderName: appFolderName,
      folderUri: appFolderUri,
      containerName: containerName,
      buildDirPath: buildDirPath,
      language: appLanguage,
      buildSystem: buildSystem,
      standaloneTestsDir: testsDir,
      swapTestsDir: swapTestsDir,
      swapDependencies: swapDependencies,
      unitTests: unitTests,
      compatibleDevices: compatibleDevices,
      packageName: packageName,
      testsUseCases: testsUseCases,
      selectedTestUseCase: testsUseCases ? testsUseCases[0] : undefined,
      builtTestDependencies: false,
      buildUseCases: buildUseCases,
      selectedBuildUseCase: selectedBuildUseCase,
      variants: variants,
    };
  }

  return app;
}

export function findAppsInWorkspace(): App[] | undefined {
  const workspaceFolders = vscode.workspace.workspaceFolders;
  appList = [];

  if (workspaceFolders) {
    workspaceFolders.forEach((folder) => {
      const app = findAppInFolder(folder.uri);
      if (app) {
        appList.push(app);
      }
    });
  }

  return appList;
}

// Check if git submodules are initialized, and initialize them if needed
export function initializeAppSubmodulesIfNeeded(appFolderUri: vscode.Uri) {
  const gitModulesPath = path.join(appFolderUri.fsPath, GIT_MODULES_FILE);

  // Check if .gitmodules file exists
  if (!fs.existsSync(gitModulesPath)) {
    console.log(`Ledger: No .gitmodules file found in ${appFolderUri.fsPath}, skipping submodule init`);
    return;
  }

  // Check if submodules are already initialized
  let optionsExecSync: cp.ExecSyncOptions = { cwd: appFolderUri.fsPath, stdio: "pipe", encoding: "utf-8" };
  if (platform === "win32") {
    let shell: string = "C:\\windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
    optionsExecSync.shell = shell;
  }

  try {
    // Check if any submodule path is not initialized yet
    // git submodule status shows '-' prefix for uninitialized submodules
    const status = cp.execSync("git submodule status", optionsExecSync).toString();
    const hasUninitializedSubmodules = status.split("\n").some(line => line.trim().startsWith("-"));

    if (hasUninitializedSubmodules) {
      console.log(`Ledger: Initializing git submodules for ${appFolderUri.fsPath}`);
      cp.execSync("git submodule update --init --recursive", optionsExecSync);
      vscode.window.showInformationMessage(`Git submodules initialized for ${path.basename(appFolderUri.fsPath)}`);
    }
    else {
      console.log(`Ledger: Git submodules already initialized in ${appFolderUri.fsPath}`);
    }
  }
  catch (error) {
    pushError(`Failed to check or initialize git submodules in ${appFolderUri.fsPath}: ${error}`);
  }
}

export async function showAppSelectorMenu(targetSelector: TargetSelector) {
  const appFolderNames = appList.map(app => app.folderName);
  const result = await vscode.window.showQuickPick(appFolderNames, {
    placeHolder: "Please select an app",
  });
  if (result) {
    setSelectedApp(appList.find(app => app.folderName === result));
  }
  getAndBuildAppTestsDependencies(targetSelector);
  return result;
}

export async function showTestUseCaseSelectorMenu(targetSelector: TargetSelector) {
  const testUseCaseNames = selectedApp?.testsUseCases?.map(testUseCase => testUseCase.name);
  let result: string | undefined = undefined;
  if (testUseCaseNames) {
    result = await vscode.window.showQuickPick(testUseCaseNames, {
      placeHolder: "Please select a test use case",
    });
    if (result) {
      selectedApp!.selectedTestUseCase = selectedApp!.testsUseCases?.find(testUseCase => testUseCase.name === result);
      testUseCaseSelected.fire();
    }
  }
  getAndBuildAppTestsDependencies(targetSelector, true);
  return result;
}

export function getSelectedApp() {
  return selectedApp;
}

export function setSelectedAppByName(appName: string): App | undefined {
  const app = appList.find(app => app.folderName === appName);
  setSelectedApp(app);
  return app;
}

export function setSelectedApp(app: App | undefined) {
  selectedApp = app;
  if (app) {
    appSelectedEmitter.fire(app.folderName);
    if (app.testsUseCases) {
      vscode.commands.executeCommand("setContext", "ledgerDevTools.showRebuildTestUseCaseDeps", true);
      if (app.testsUseCases.length > 1) {
        vscode.commands.executeCommand("setContext", "ledgerDevTools.showSelectTestUseCase", true);
      }
      else {
        vscode.commands.executeCommand("setContext", "ledgerDevTools.showSelectTestUseCase", false);
      }
    }
    else {
      vscode.commands.executeCommand("setContext", "ledgerDevTools.showRebuildTestUseCaseDeps", false);
      vscode.commands.executeCommand("setContext", "ledgerDevTools.showSelectTestUseCase", false);
    }
  }
}

export function setSelectedTests(tests: string[] | undefined) {
  if (selectedApp) {
    selectedApp.selectedTests = tests;
    updateSetting("selectedTests", tests ? tests : [], selectedApp.folderUri);
    testsSelectedEmitter.fire();
  }
}

let verboseTests: boolean = false;

export function getVerboseTests(): boolean {
  return verboseTests;
}

export function setVerboseTests(value: boolean) {
  verboseTests = value;
}

let parallelTests: boolean = false;

export function getParallelTests(): boolean {
  return parallelTests;
}

export function setParallelTests(value: boolean) {
  parallelTests = value;
}

export function getAppList() {
  return appList;
}

export function getAppTestsPrerequisites(): string {
  const currentApp = getSelectedApp();
  if (!currentApp) {
    return "";
  }
  const conf = vscode.workspace.getConfiguration("ledgerDevTools");
  const additionalReqsPerApp = conf.get<Record<string, string>>("additionalReqsPerApp");
  if (additionalReqsPerApp && additionalReqsPerApp[currentApp.folderName]) {
    return additionalReqsPerApp[currentApp.folderName];
  }
  return "";
}

export function updateAppTestsPrerequisites(value: string) {
  const currentApp = getSelectedApp();
  if (!currentApp) {
    return;
  }
  const conf = vscode.workspace.getConfiguration("ledgerDevTools");
  const additionalReqsPerApp = conf.get<Record<string, string>>("additionalReqsPerApp") ?? {};
  additionalReqsPerApp[currentApp.folderName] = value;
  conf.update("additionalReqsPerApp", additionalReqsPerApp, vscode.ConfigurationTarget.Global);
  console.log(`Ledger: Updated test dependencies for ${currentApp.folderName}: ${value}`);
}

export function setAppTestsPrerequisites(taskProvider: TaskProvider) {
  const currentApp = getSelectedApp();
  const conf = vscode.workspace.getConfiguration("ledgerDevTools");
  let currentValue = "";
  const additionalReqsPerApp = conf.get<Record<string, string>>("additionalReqsPerApp");
  if (currentApp) {
    if (additionalReqsPerApp && additionalReqsPerApp[currentApp.folderName]) {
      currentValue = additionalReqsPerApp[currentApp.folderName];
    }
    // Let user input string in a popup and save it in the additionalReqsPerApp configuration
    vscode.window
      .showInputBox({
        prompt: "Enter additional test dependencies for this app",
        value: currentValue,
        ignoreFocusOut: true,
      })
      .then((value) => {
        if (value) {
          const conf = vscode.workspace.getConfiguration("ledgerDevTools");
          const additionalReqsPerApp = conf.get<Record<string, string>>("additionalReqsPerApp");
          // Account for the fact that maybe the app is not yet in the configuration
          if (additionalReqsPerApp && additionalReqsPerApp[currentApp.folderName]) {
            additionalReqsPerApp[currentApp.folderName] = value;
            conf.update("additionalReqsPerApp", additionalReqsPerApp, vscode.ConfigurationTarget.Global);
            console.log(
              `Ledger: additionalReqsPerApp configuration found (current value: ${additionalReqsPerApp[
                currentApp.folderName
              ].toString()}), updating it with ${currentApp.folderName}:${value}`,
            );
          }
          else {
            console.log(
              `Ledger: no additionalReqsPerApp configuration found, creating it with ${currentApp.folderName}:${value}`,
            );
            conf.update("additionalReqsPerApp", { [currentApp.folderName]: value }, vscode.ConfigurationTarget.Global);
          }
        }
      });
  }
}

// Show warning if a detected app does not have a manifest or has a deprecated manifest.
async function showManifestWarning(appFolderName: string, deprecated: boolean) {
  let message = `App found in ${appFolderName} does not have a manifest.`;
  let fix = "add a manifest to your app.";
  if (deprecated) {
    message = `App found in ${appFolderName} has a deprecated manifest.`;
    fix = "update your manifest to the new format.";
  }

  const openDoc = await vscode.window.showWarningMessage(`${message} Please refer to the documentation to ${fix}`, "Show doc");

  if (openDoc) {
    vscode.commands.executeCommand(
      "vscode.open",
      vscode.Uri.parse("https://github.com/LedgerHQ/ledgered/blob/master/doc/manifest.md"),
    );
  }
}

// Convert a manifest device to a LedgerDevice
function manifestDevicesToLedgerDevices(manifestDevices: string): LedgerDevice[] {
  return manifestDevices
    .toString()
    .split(",")
    .map((device: string) => {
      switch (device) {
        case "nanos":
          return "Nano S";
        case "nanox":
          return "Nano X";
        case "nanos+":
          return "Nano S Plus";
        case "stax":
          return "Stax";
        case "flex":
          return "Flex";
        case "apex_p":
          return "Apex p";
        case "apex_m":
          return "Apex m";
        case "apollo":
          return "Apollo";
        default:
          throw new Error("Invalid device in manifest : " + device);
      }
    });
}

// Returns true if the folder holds a Makefile including the SDK Makefile.defines
function isMakefileApp(buildDir: string): boolean {
  const makefile = path.join(buildDir, "Makefile");
  return fs.existsSync(makefile) && fs.readFileSync(makefile, "utf-8").includes(C_APP_DETECTION_STRING);
}

/**
 * Get the variants of a CMake app, and restore the last selected one.
 * By default, as for a Makefile app: the variant named as the app, else the first variant.
 */
function getCMakeAppVariants(variantParam: string, values: string[], appName: string, folderUri: vscode.Uri): VariantList {
  let selected = getSetting("selectedVariant", folderUri) as string;
  if (!selected || !values.includes(selected)) {
    selected = values.find(value => value.toLowerCase() === appName.toLowerCase()) ?? values[0];
    updateSetting("selectedVariant", selected, folderUri);
  }
  return { name: variantParam, selected: selected, values: values };
}

// Get the app name (for C apps)
function getAppName(appdir: string): string {
  let optionsExecSync: cp.ExecSyncOptions = { stdio: "pipe", encoding: "utf-8" };
  // If platform is windows, set shell to powershell for cp exec.
  if (platform === "win32") {
    let shell: string = "C:\\windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
    optionsExecSync.shell = shell;
  }

  const conf = vscode.workspace.getConfiguration("ledgerDevTools");
  const image = conf.get<string>("dockerImage") || "";

  // BOLOS_SDK value doesn't impact the APPNAME
  let cleanCmd: string = `docker run ${getDockerUserOpt()} --rm -v '${appdir}:/app' ${image} bash -c 'BOLOS_SDK=$STAX_SDK make listinfo TARGET=stax | grep ${C_APP_NAME_MAKEFILE_VAR} | cut -d= -f2'`;
  return cp.execSync(cleanCmd, optionsExecSync).toString().trim();
}

// Get the CMake app name and variants from a configure in a throwaway container (for CMake C apps)
function getCMakeListInfo(appdir: string, buildDirPath: string): string {
  let optionsExecSync: cp.ExecSyncOptions = { stdio: "pipe", encoding: "utf-8" };
  // If platform is windows, set shell to powershell for cp exec.
  if (platform === "win32") {
    let shell: string = "C:\\windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
    optionsExecSync.shell = shell;
  }

  const conf = vscode.workspace.getConfiguration("ledgerDevTools");
  const image = conf.get<string>("dockerImage") || "";

  // As for a Makefile app, the Stax SDK and preset give the default name and the variants list
  const listCmd = `export BOLOS_SDK=$STAX_SDK && cd ${buildDirPath} && ${cmakeListInfoCommand("stax")}`;
  const cmd = `docker run ${getDockerUserOpt()} --rm -v '${appdir}:/app' -w /app ${image} bash -c '${listCmd}'`;
  return cp.execSync(cmd, optionsExecSync).toString();
}

// Get the app build use cases
function getLastSelectedUseCase(buildUseCases: BuildUseCase[] | undefined, folderUri: vscode.Uri): BuildUseCase | undefined {
  // Retrieve last selected use case name from settings
  let selectedBuildUseCase: BuildUseCase | undefined = undefined;
  if (buildUseCases) {
    const lastUseCase = getSetting("selectedUseCase", folderUri);
    if (lastUseCase) {
      selectedBuildUseCase = buildUseCases.find(useCase => useCase.name === lastUseCase);
    }
    if (selectedBuildUseCase === undefined) {
      selectedBuildUseCase = buildUseCases[0];
      updateSetting("selectedUseCase", selectedBuildUseCase.name, folderUri);
    }
  }
  return selectedBuildUseCase;
}

export function getAppUseCaseNames(appName: string): string[] {
  let useCaseNames: string[] = [];
  const app = appList.find(app => app.folderName === appName);
  if (app && app.buildUseCases) {
    useCaseNames = app.buildUseCases.map(useCase => useCase.name);
  }
  return useCaseNames;
}

// Get the app variants (for C apps)
function getAppVariants(appdir: string, appName: string, folderUri: vscode.Uri): VariantList {
  let optionsExecSync: cp.ExecSyncOptions = { stdio: "pipe", encoding: "utf-8" };
  // If platform is windows, set shell to powershell for cp exec.
  if (platform === "win32") {
    let shell: string = "C:\\windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
    optionsExecSync.shell = shell;
  }

  let variants: VariantList = {
    name: "",
    selected: "",
    values: [],
  };
  // Retrieve the last selected variant from settings
  variants.selected = getSetting("selectedVariant", folderUri) as string;

  const conf = vscode.workspace.getConfiguration("ledgerDevTools", folderUri);
  const image = conf.get<string>("dockerImage") || "";

  // BOLOS_SDK value doesn't impact the APPNAME
  let cleanCmd: string = `docker run ${getDockerUserOpt()} --rm -v '${appdir}:/app' ${image} bash -c 'BOLOS_SDK=$STAX_SDK make listvariants TARGET=stax | grep ${C_VARIANT_MAKEFILE_VAR} | cut -d\\  -f2-'`;
  let result = cp.execSync(cleanCmd, optionsExecSync).toString().trim().split(" ");
  // Variant name is the 2nd word, and the values are following from the 3rd word
  variants.name = result[0];
  variants.values = result.slice(1);

  if (variants.selected === "") {
    // Try to guess the default variant, using the APPNAME
    const selected = result.find(elt => elt.toLowerCase() === appName.toLowerCase());
    if (selected) {
      variants.selected = selected;
    }
    else {
      // Variant not found: Init with 1st element in the list
      variants.selected = result[1];
    }
    updateSetting("selectedVariant", variants.selected, folderUri);
  }

  return variants;
}

function getTestsListShellScript(targetSelector: TargetSelector, testsDir: string): string {
  let deviceArg = targetSelector.getEffectiveDeviceArg();
  let fallbackDeviceArg = targetSelector.getFirstCompatibleSpeculosModel();
  const varPrefix = process.platform === "win32" ? "\`$" : "$";
  const quotesAroundBashCommand = process.platform === "win32" ? "\"" : "";

  // Note: pip install must run from the app root (not tests dir) to correctly
  // resolve relative paths in requirements.txt (e.g. './client[tests]').
  // When 'All' targets is selected:
  //   - ragger's --device option accepts 'all' natively: one run, all devices,
  //     tests parametrized as test_foo[nanos], test_foo[nanox], etc.
  //   - The legacy --model option does not support 'all', so we fall back to
  //     the first compatible device in that case.
  return `${quotesAroundBashCommand}source /opt/venv/bin/activate &&
      { [ ! -f ${testsDir}/requirements.txt ] || pip install -r ${testsDir}/requirements.txt > /dev/null 2>&1; } &&
      cd ${testsDir} &&
        device_option=${varPrefix}(pytest --help |
            awk '/[C|c]ustom options/,/^$/' |
            grep -E -- '--model|--device'   |
            head -n 1    |
            tr ' =' '\n' |
            grep -v '^$' |
            head -n 1
        );
        if [ -n '${varPrefix}device_option' ]; then
            if [ '${varPrefix}device_option' = '--device' ]; then
                pytest --collect-only -q --device ${deviceArg}
            else
                pytest --collect-only -q ${varPrefix}device_option ${fallbackDeviceArg}
            fi
        else
            pytest --collect-only -q
        fi;
        if [ $? -eq 5 ]; then
            exit 0
        fi${quotesAroundBashCommand}`;
}

interface TestsListConfig {
  testsDir: string;
  settingsListKey: string;
  clearDir: () => void;
  setList: (list: string[]) => void;
}

// Get pytest tests list
async function fetchTestsList(app: App, targetSelector: TargetSelector, config: TestsListConfig): Promise<TestsListResult> {
  const testsPath = path.join(app.folderUri.fsPath, config.testsDir);
  let testsList: string[] = [];
  if (!fs.existsSync(testsPath)) {
    console.log(`Ledger: directory '${testsPath}' does not exist`);
    config.clearDir();
    config.setList([]);
    return { list: [], changed: false };
  }

  const lastTests = getSetting(config.settingsListKey, app.folderUri) as string[] | undefined;
  config.setList([]);
  let optionsExec: cp.ExecOptions = { cwd: app.folderUri.fsPath, windowsHide: true, timeout: 60000 };
  if (platform === "win32") {
    let shell: string = "C:\\windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
    optionsExec.shell = shell;
  }

  // Find the tests list with pytest :
  // * Get the device option from pytest help (either --model or --device)
  // * If the device option is found, run pytest with --collect-only and the device option
  // * If the device option is not found, run pytest with --collect-only
  const shellScript: string = getTestsListShellScript(targetSelector, config.testsDir);
  let getTestsListArgs = [
    // Resolve UID and GID on the host
    "exec", ...getDockerUserOpt().split(" "), app.containerName!, "bash", "-c",
    shellScript,
  ];

  return new Promise<TestsListResult>((resolve) => {
    cp.execFile("docker", getTestsListArgs, optionsExec, (error, stdout) => {
      if (error) {
        pushError(`Error while getting tests list: ${error.message}`);
        // Keep the other list: the merged refresh must still run.
        resolve({ list: [], changed: false, failedDir: config.testsDir });
        return;
      }

      stdout.toString().split("\n").forEach((line: string) => {
        if (line.includes("::")) {
          let parts = line.split("::");
          if (parts.length > 0) {
            let testName = parts[parts.length - 1].split("[")[0];
            let filePath = parts.slice(0, parts.length - 1).join("::").trim();
            const fullId = testIdFromAppRoot(filePath ? `${filePath}::${testName}` : testName, config.testsDir);
            if (testName !== undefined && testName !== "" && !testsList.includes(fullId)) {
              testsList.push(fullId);
            }
          }
        }
      });

      let changed = false;
      if (testsList.length > 1) {
        config.setList(testsList);
        changed = JSON.stringify(testsList) !== JSON.stringify(lastTests);
        if (changed) {
          updateSetting(config.settingsListKey, testsList, app.folderUri);
        }
      }
      resolve({ list: testsList, changed });
    });
  });
}

// Returns true when the tests list must be fetched again, because another app is selected now.
async function fetchAppTestsList(targetSelector: TargetSelector, webView?: Webview, showLoading: boolean = true): Promise<boolean> {
  // The user can select another app during the fetch: this function uses only the app selected now.
  const app = selectedApp;
  let standaloneConfig: TestsListConfig | null = null;
  let swapConfig: TestsListConfig | null = null;

  if (app?.standaloneTestsDir && app.containerName) {
    standaloneConfig = {
      testsDir: app.standaloneTestsDir,
      settingsListKey: "testsList",
      clearDir: () => { app.standaloneTestsDir = undefined; },
      setList: (list) => { app.functionalTestsList = list; },
    };
  }

  if (app?.swapTestsDir && app.containerName) {
    swapConfig = {
      testsDir: app.swapTestsDir,
      settingsListKey: "swapTestsList",
      clearDir: () => { app.swapTestsDir = undefined; },
      setList: (list) => { app.swapTestsList = list; },
    };
  }

  if (showLoading && (standaloneConfig || swapConfig)) {
    void webView?.refresh({ testsLoading: true });
  }

  // The swap tests need their binaries to be collected.
  if (swapConfig) {
    await downloadAppSwapDependencies(false);
  }

  const noTests: TestsListResult = { list: [], changed: false };
  const [standalone, swap] = await Promise.all([
    standaloneConfig ? fetchTestsList(app!, targetSelector, standaloneConfig) : Promise.resolve(noTests),
    swapConfig ? fetchTestsList(app!, targetSelector, swapConfig) : Promise.resolve(noTests),
  ]);

  if (selectedApp !== app) {
    // Another app is selected now: fetch its tests, the tests of this app are not shown.
    return true;
  }

  // The webview saves the selection of both lists in the shared `selectedTests` setting.
  const { list, selected } = mergeSelection([standalone, swap], app ? getSetting("selectedTests", app.folderUri) : undefined);
  // The tasks read the selection from here.
  if (app) {
    app.selectedTests = selectedTestsAfterRefresh(selected);
  }
  webView?.refresh({ testCases: { list, selected, swapDir: app?.swapTestsDir } });
  return false;
}

// Fetch the tests lists, one fetch at a time. Concurrent fetches compete in the container and the
// last one to finish wins, even if it failed. A request received during a fetch triggers one more
// fetch when it ends, so the final result always comes from the latest request.
// A rerun refreshes a list that is already shown: no loading state for it.
export const getAppTestsList = serialized(
  (firstFetch: boolean, targetSelector: TargetSelector, webView?: Webview) => fetchAppTestsList(targetSelector, webView, firstFetch),
  (error, _targetSelector, webView) => {
    pushError(`Error while getting tests list: ${error instanceof Error ? error.message : error}`);
    // The webview must leave its loading state.
    webView?.refresh({ testCases: null });
  },
);

// Type guard function to check if a string is a valid app language
function isValidLanguage(value: string): AppLanguage {
  if (!validLanguages.includes(value.toLowerCase() as AppLanguage)) {
    throw new Error(`Invalid language: ${value} in manifest`);
  }
  return value.toLowerCase() as AppLanguage;
}

// Parse Cargo.toml and return app name and package name
function parseCargoToml(cargoTomlPath: string): [string, string] {
  const cargoTomlContent = toml.parse(fs.readFileSync(cargoTomlPath, "utf-8"));
  let packageName = getPropertyOrThrow(cargoTomlContent, "package.name");
  let appName = getPropertyOrThrow(cargoTomlContent, "package.metadata.ledger.name");
  return [appName, packageName];
}

// Check if pytest functional tests are present for an app without manifest
// or if the manifest does not specify the pytest directory (legacy manifest)
function findFunctionalTestsWithoutManifest(appFolderUri: vscode.Uri): string | undefined {
  // Check if pytest functional tests are present
  let testsDir = undefined;
  const searchPattern = path.join(appFolderUri.fsPath, `**/${PYTEST_DETECTION_FILE}`).replace(/\\/g, "/");
  const conftestFile = fg.sync(searchPattern, { onlyFiles: true, deep: 2 })[0];
  if (conftestFile) {
    // Get the tests folder path relative to current app folder
    testsDir = path.relative(appFolderUri.fsPath, path.dirname(conftestFile));
  }
  return testsDir;
}

// Get a nested property from a toml object, return undefined if not found
function getProperty(obj: any, objectPath: string): string | undefined {
  return objectPath.split(".").reduce((acc, key) => acc?.[key], obj);
}

// Get a nested property from a toml object, throw an error if not found
function getPropertyOrThrow(obj: any, path: string): string | any {
  const value = getProperty(obj, path);
  if (value === undefined) {
    throw new Error(`Wrong manifest format. Mandatory property "${path}" not found in "${JSON.stringify(obj)}"`);
  }
  return value;
}

function parseTestsUsesCasesFromManifest(tomlContent: any, section: string = "tests.dependencies"): TestUseCase[] | undefined {
  let dependenciesSection = getProperty(tomlContent, section);
  let testUseCases: TestUseCase[] | undefined = undefined;
  if (dependenciesSection) {
    testUseCases = [];
    const useCases = Object.keys(dependenciesSection);
    for (let useCase of useCases) {
      let testUseCase: TestUseCase = {
        name: useCase,
        dependencies: [],
      };
      let useCaseDependencies = getPropertyOrThrow(dependenciesSection, useCase);
      useCaseDependencies.forEach((dependency: any) => {
        testUseCase.dependencies.push({
          gitRepoUrl: getPropertyOrThrow(dependency, "url"),
          gitRepoRef: getPropertyOrThrow(dependency, "ref"),
          useCase: getPropertyOrThrow(dependency, "use_case"),
        });
      });
      testUseCases.push(testUseCase);
      console.log(`Found test use case ${useCase} with dependencies ${JSON.stringify(testUseCase.dependencies)}`);
    }
  }
  return testUseCases;
}

function parseBuildUseCasesFromManifest(tomlContent: any): BuildUseCase[] | undefined {
  let useCasesSection = getProperty(tomlContent, "use_cases");
  let buildUseCases: BuildUseCase[] | undefined = undefined;
  let debugNameFound: Boolean = false;

  buildUseCases = [];
  // Add a default 'release' use case, to build in release mode, without any flag
  let useCaseFlags: string = "";
  let buildUseCase: BuildUseCase = {
    name: "release",
    flags: "",
  };
  buildUseCases.push(buildUseCase);

  // Parse 'use_cases' section from manifest to retrieve the configuration
  if (useCasesSection) {
    const useCases = Object.keys(useCasesSection);
    for (let useCase of useCases) {
      useCaseFlags = getPropertyOrThrow(useCasesSection, useCase);
      let buildUseCase: BuildUseCase = {
        name: useCase,
        flags: useCaseFlags,
      };
      if (buildUseCase.name === "debug") {
        // A use case with name 'debug' exists in the manifest
        debugNameFound = true;
      }
      buildUseCases.push(buildUseCase);
      console.log(`Found build use_case '${useCase}' with options ${JSON.stringify(useCaseFlags)}`);
    }
  }

  // Add a default 'debug' use case if not found in the manifest
  if (debugNameFound === false) {
    let buildUseCase: BuildUseCase = {
      name: "debug",
      flags: "DEBUG=1",
    };
    // Insert the debug use case at index 1 (after release and before application defined use cases)
    buildUseCases.splice(1, 0, buildUseCase);
  }
  return buildUseCases;
}

// An update check calls the GitHub API. It runs at most once every 10 minutes per app, so that the
// limit of 60 requests per hour without a token is not reached.
const lastSwapUpdateCheck = new Map<string, number>();
// One download at a time per app folder. A download with update check is a full run.
const swapDownload = coalescedByKey<boolean>();

// Download the swap dependencies of an app. A progress notification shows only when a download starts,
// and a message lists the downloads at the end: no notification when the binaries are up to date.
async function downloadWithNotifications(app: App, checkForUpdates: boolean, onCheckFailed: () => void): Promise<string[]> {
  const downloaded: string[] = [];
  let progress: vscode.Progress<{ message?: string }> | undefined;
  let currentLabel = "";
  let finish = () => {};
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let shown = false;
  const onStart = (label: string) => {
    currentLabel = label;
    progress?.report({ message: label });
    if (!shown) {
      shown = true;
      void vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: "Downloading the swap tests dependencies" },
        (p) => {
          progress = p;
          p.report({ message: currentLabel });
          return finished;
        },
      );
    }
  };
  try {
    return await downloadSwapDependencies(app.folderUri.fsPath, app.swapTestsDir!, app.swapDependencies!, checkForUpdates, {
      onStart,
      onDone: label => downloaded.push(label),
      onCheckFailed,
    });
  }
  finally {
    finish();
    if (downloaded.length > 0) {
      void vscode.window.showInformationMessage(`Swap tests dependencies downloaded: ${downloaded.join(", ")}`);
    }
  }
}

// Download the swap dependencies of the selected app. Returns false if binaries are missing.
// A call made during a download of the same app waits for that download. If that download does not
// check for updates and the call does, the update check runs after it.
export function downloadAppSwapDependencies(checkForUpdates: boolean = true): Promise<boolean> {
  const app = selectedApp;
  if (!app?.swapTestsDir || !app.swapDependencies) {
    return Promise.resolve(true);
  }
  const key = app.folderUri.fsPath;
  return swapDownload(key, checkForUpdates, async () => {
    const lastCheck = lastSwapUpdateCheck.get(key);
    const check = checkForUpdates && (lastCheck === undefined || Date.now() - lastCheck > CHECK_INTERVAL_MS);
    let checkFailed = false;
    const errors = await downloadWithNotifications(app, check, () => {
      checkFailed = true;
    });
    // A check that did not reach GitHub (offline, rate limit) is done again at the next call. A check that
    // reached GitHub waits for the interval, also when it found a configuration error: this limits the API calls.
    if (check && !checkFailed) {
      lastSwapUpdateCheck.set(key, Date.now());
    }
    errors.forEach(error => pushError(`Swap tests dependency: ${error}`));
    return errors.length === 0;
  });
}

export function getAndBuildAppTestsDependencies(targetSelector: TargetSelector, clean: boolean = false) {
  if (clean) {
    // A rebuild of the test dependencies checks GitHub again at once, for example after 'gh auth login'
    // or after the pre-release is published.
    clearConfigurationErrors();
    lastSwapUpdateCheck.clear();
  }
  void downloadAppSwapDependencies();
  const testDepDir = ".test_dependencies";
  let optionsExec: cp.ExecOptions = { cwd: selectedApp!.folderUri.fsPath, windowsHide: true };
  // If platform is windows, set shell to powershell for cp exec.
  if (platform === "win32") {
    optionsExec.shell = "C:\\windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
  }
  // Run a bash script in the app container, without a host shell; args are passed as $1, $2, ...
  const dockerExecScript = (script: string, args: string[]) =>
    cp.execFileSync(
      "docker",
      ["exec", ...getDockerUserOpt().split(" "), selectedApp!.containerName, "bash", "-c", script, "bash", ...args],
      { cwd: selectedApp!.folderUri.fsPath, stdio: "inherit", windowsHide: true },
    );
  // If the app has a functional tests directory and test use cases defined in the manifest with dependencies, clone the dependencies and build them.
  if (selectedApp && selectedApp.selectedTestUseCase && selectedApp.standaloneTestsDir) {
    const testDepDirPath = path.posix.join(selectedApp.standaloneTestsDir, testDepDir);
    // Clean the test dependencies folder if it exists and the clean flag is set
    if (clean) {
      try {
        vscode.commands.executeCommand("setContext", "ledgerDevTools.showRebuildTestUseCaseDeps", false);
        vscode.commands.executeCommand("setContext", "ledgerDevTools.showrebuildTestUseCaseDepsSpin", true);
        dockerExecScript("if [ -d \"$1\" ]; then rm -rf -- \"$1\"; fi", [testDepDirPath]);
      }
      catch (error) {
        pushError(`Clean of test dependencies failed. ${error}`);
      }
      selectedApp.builtTestDependencies = false;
    }

    if (!selectedApp.builtTestDependencies) {
      // First, clone the test dependencies.
      selectedApp.selectedTestUseCase.dependencies.forEach((dep) => {
        let depFolderName = path.basename(dep.gitRepoUrl, ".git") + "-" + dep.useCase;
        let depFolderPath = path.posix.join(testDepDirPath, depFolderName);
        try {
          dockerExecScript(
            "if [ ! -d \"$1\" ]; then git clone --branch \"$3\" -- \"$2\" \"$1\"; fi",
            [depFolderPath, dep.gitRepoUrl, dep.gitRepoRef],
          );
        }
        catch (error) {
          pushError(`Git clone of test dependency ${depFolderName} failed. ${error}`);
        }

        // Then, if the dependency is detected as an app, build it.
        let depApp = findAppInFolder(vscode.Uri.parse(path.join(selectedApp!.folderUri.fsPath, depFolderPath)));
        if (depApp) {
          let depAppBuildUseCase = depApp.buildUseCases?.find(useCase => useCase.name === dep.useCase);
          if (depAppBuildUseCase) {
            if (depApp.language === "c") {
              console.log(`Ledger: building C app ${depApp.name} in ${depFolderPath}`);

              // Initialize submodules if needed for the test dependency
              initializeAppSubmodulesIfNeeded(depApp.folderUri);

              // Build the app for all supported targets
              let buildCommand = "";
              let target = targetSelector.getSelectedTarget();
              try {
                targetSelector.getTargetsArray().forEach((target) => {
                  targetSelector.setSelectedTarget(target);
                  const depBuildDir = path.posix.join(depFolderPath, depApp!.buildDirPath);
                  if (depApp!.buildSystem === "cmake") {
                    const depBuildCmd = cmakeBuildCommand(depBuildDir, targetSelector.getTargetBuildDirName(), {
                      flags: depAppBuildUseCase!.flags,
                      variant: depApp!.variants,
                    });
                    buildCommand += `export BOLOS_SDK=$(echo ${targetSelector.getSelectedSDK()}) && (${depBuildCmd}) ; `;
                  }
                  else {
                    buildCommand += `export BOLOS_SDK=$(echo ${targetSelector.getSelectedSDK()}) && make -C ${depBuildDir} -j TARGET=${targetSelector.getMakeTarget()} ${depAppBuildUseCase!.name} ; `;
                  }
                });
              }
              catch (error) {
                pushError(`Build of test use case ${dep.useCase} dependency ${depApp!.folderName} failed. ${error}`);
                return;
              }
              finally {
                targetSelector.setSelectedTarget(target);
              }

              let execBuildCommand = `docker exec ${getDockerUserOpt()} ${selectedApp!.containerName} bash -c '${buildCommand}'`;

              vscode.commands.executeCommand("setContext", "ledgerDevTools.showRebuildTestUseCaseDeps", false);
              vscode.commands.executeCommand("setContext", "ledgerDevTools.showrebuildTestUseCaseDepsSpin", true);

              // Executing the command with a callback
              cp.exec(execBuildCommand, optionsExec, (error, stdout, stderr) => {
                if (error) {
                  pushError(`Build of test use case ${dep.useCase} dependency ${depApp!.folderName} failed. ${error}`);
                  return;
                }
                else {
                  selectedApp!.builtTestDependencies = true;
                  vscode.window.showInformationMessage(
                    `Build of test dependency ${depApp!.folderName} for all supported targets succeeded.`,
                  );
                }
                vscode.commands.executeCommand("setContext", "ledgerDevTools.showRebuildTestUseCaseDeps", true);
                vscode.commands.executeCommand("setContext", "ledgerDevTools.showrebuildTestUseCaseDepsSpin", false);
              });
            }
          }
          else {
            pushError(`Build use case ${dep.useCase} not found in ${depApp.folderName} manifest. Cannot build test dependency.`);
          }
        }
      });
    }
  }
}

// Parse manifest. Returns app language, build dir path, app name, devices, package name (for rust app), functional tests dir path (if any)
function parseManifest(tomlContent: any): [AppLanguage, string, LedgerDevice[], string?, string?, TestUseCase[]?, BuildUseCase[]?, SwapDependency[]?] {
  // Parse app language
  const appLanguage = isValidLanguage(getPropertyOrThrow(tomlContent, "app.sdk"));

  // Parse build dir path
  let buildDirPath = getPropertyOrThrow(tomlContent, "app.build_directory");

  // Parse compatible devices
  const compatibleDevices: LedgerDevice[] = manifestDevicesToLedgerDevices(getPropertyOrThrow(tomlContent, "app.devices"));

  // Check if pytest functional tests are present (new and legacy manifests)
  let standaloneTestsDir = getProperty(tomlContent, "pytest.standalone.directory") || getProperty(tomlContent, "tests.pytest_directory");

  // Check if pytest swap tests are present (new manifest)
  let swapTestsDir = getProperty(tomlContent, "pytest.swap.directory");

  // Parse test dependencies, if any.
  let testUseCases = parseTestsUsesCasesFromManifest(tomlContent);

  // Parse build use cases, if any.
  let buildUseCases = parseBuildUseCasesFromManifest(tomlContent);

  // Parse swap tests dependencies, if any. They are downloaded from releases, the first use case is used.
  let swapDependencies = parseTestsUsesCasesFromManifest(tomlContent, "pytest.swap.dependencies")?.[0]?.dependencies;

  return [appLanguage, buildDirPath, compatibleDevices, standaloneTestsDir, swapTestsDir, testUseCases, buildUseCases, swapDependencies];
}

// Parse legacy rust manifest and return build dir path, app name and package name
function parseLegacyRustManifest(tomlContent: any, appFolderUri: vscode.Uri): [string, string, string] {
  let cargoTomlPath = getPropertyOrThrow(tomlContent, "rust-app.manifest-path");
  const buildDirPath = path.dirname(cargoTomlPath);
  if (cargoTomlPath.startsWith("./")) {
    cargoTomlPath = path.join(appFolderUri.fsPath, cargoTomlPath);
  }
  let [appName, packageName] = parseCargoToml(cargoTomlPath);
  return [buildDirPath, appName, packageName];
}
