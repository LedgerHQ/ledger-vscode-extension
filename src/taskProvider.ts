"use strict";

import * as vscode from "vscode";
import * as path from "path";
import * as os from "os";
import * as fs from "fs";
import * as fg from "fast-glob";
import { platform } from "node:process";
import { getDockerUserOpt, getComposeServiceName } from "./containerManager";
import { TargetSelector, specialAllDevice } from "./targetSelector";
import { getSelectedApp, getVerboseTests, getParallelTests, downloadAppSwapDependencies, App, AppLanguage } from "./appSelector";
import type { TaskSpec } from "./types";
import { Webview } from "./webview/webviewProvider";
import { pushError } from "./extension";
import { splitSelectedTests, buildPytestChain } from "./pytestTargets";
import { cmakeBuildCommand, cmakeCleanTargetCommand, cmakeCleanAllCommand } from "./cmake";
import { unitTestsBuildCommand, unitTestsRunCommand, unitTestsCoverageCommand, unitTestsCleanCommand } from "./unitTests";
import { debug } from "vscode";

export type { TaskSpec };

export const taskType = "L";

// Udev rules (for Linux app loading requirements)
const udevRulesFilePath = "/etc/udev/rules.d/";
const udevRulesUrl = "https://raw.githubusercontent.com/LedgerHQ/udev-rules/master/20-hw1.rules";
let udevRulesDone: boolean = false;

type CustomTaskFunction = () => void;

// Tasks that run the functional tests. extension.ts uses this list too, so that the two cannot differ.
export const TESTS_TASK_NAMES = ["Run Tests", "Tests with Display", "Tests on Device", "Generate Snapshots"];

export interface ChecksList {
  selected: string;
  values: string[];
}
const validChecks: string[] = ["All", "manifest", "icons", "app_load_params", "makefile", "readme", "scan"];
export const checks: ChecksList = {
  selected: "All",
  values: validChecks,
};

let checkSelectedEmitter: vscode.EventEmitter<void> = new vscode.EventEmitter<void>();
export const onCheckSelectedEvent: vscode.Event<void> = checkSelectedEmitter.event;

export async function showChecks() {
  let result = undefined;
  result = await vscode.window.showQuickPick(validChecks, {
    placeHolder: "Please select a check to run",
  });
  if (result) {
    checks.selected = result.toString();
    checkSelectedEmitter.fire();
  }
  return result;
}

export function setSelectedCheck(selected: string) {
  if (validChecks.includes(selected)) {
    checks.selected = selected;
  }
}

export function getChecks(): ChecksList {
  return checks;
}

// Cache the Promise to ensure the function is only executed once
let appLoadRequirementsPromise: Promise<string> | null = null;

// Fetch the udev rules file from the URL and write it to a temporary file
async function fetchUdevRules(): Promise<string> {
  const response = await fetch(udevRulesUrl);
  const udevRulesFile = path.basename(udevRulesUrl);
  if (!response.ok) {
    throw new Error(`Failed to fetch udev rules: ${response.statusText}`);
  }
  const tempFilePath = path.join(os.tmpdir(), udevRulesFile);
  const rulesContent = await response.text();

  // Write the content to a temporary file
  fs.writeFileSync(tempFilePath, rulesContent, { encoding: "utf8" });

  return tempFilePath; // Return the path to the temporary file
}

class MyTask extends vscode.Task {
  public customFunction: CustomTaskFunction | undefined;
  constructor(
    definition: vscode.TaskDefinition,
    scope: vscode.TaskScope,
    name: string,
    source: string,
    execution: vscode.ShellExecution,
    customFunction: CustomTaskFunction | undefined,
  ) {
    super(definition, scope, name, source, execution);
    this.customFunction = customFunction;
  }
}

export class TaskProvider implements vscode.TaskProvider {
  private webviewProvider: Webview;
  private tgtSelector: TargetSelector;
  private image: string;
  private onboardPin: string;
  private onboardSeed: string;
  private scpConfig: boolean;
  private enableNanoxOps: boolean;
  private additionalReqs?: string;
  private buildDir: string;
  private workspacePath: string;
  private containerName: string;
  private appFolderUri?: vscode.Uri;
  private appName: string;
  private appLanguage: AppLanguage;
  private standaloneTestsDir?: string;
  private swapTestsDir?: string;
  private packageName?: string;
  private tasks: MyTask[] = [];
  private currentApp?: App;
  private dockerRunArgs: string = "";
  private tasksReadyPromise: Promise<void> | null = null;
  private tasksReadyResolve: (() => void) | null = null;
  private selectedTests?: string[];
  private taskSpecs: TaskSpec[] = [
    {
      group: "Tools",
      name: "Update Container",
      icon: "desktop-download",
      builders: { ["Both"]: this.runDevToolsImageExec },
      toolTip: "Update docker container (pull image and restart container)",
      state: "enabled",
      allSelectedBehavior: "enable",
    },
    {
      group: "Tools",
      name: "Create Container",
      icon: "vm",
      builders: { ["Both"]: this.createContainerExec },
      toolTip: "Create docker container from existing local image (without pulling)",
      state: "enabled",
      allSelectedBehavior: "enable",
    },
    {
      group: "Tools",
      name: "Open Terminal",
      icon: "terminal",
      builders: { ["Both"]: this.openDefaultTerminalExec },
      toolTip: "Open terminal in container with default configuration",
      state: "enabled",
      allSelectedBehavior: "enable",
      mainCommand: true,
    },
    {
      group: "Tools",
      name: "Open Compose Terminal",
      icon: "terminal-bash",
      builders: { ["Both"]: this.openComposeTerminalExec },
      toolTip: "Open terminal in container with 'docker-compose.yml' configuration",
      state: "disabled",
      allSelectedBehavior: "disable",
    },
    {
      group: "Build",
      name: "Build App",
      icon: "tools",
      builders: { ["c"]: this.cBuildExec, ["rust"]: this.rustBuildExec },
      toolTip: "Build app incrementally (faster, only rebuilds changed files)",
      state: "enabled",
      allSelectedBehavior: "executeForEveryTarget",
      mainCommand: true,
    },
    {
      group: "Build",
      name: "Clean & Build",
      icon: "sync",
      builders: { ["c"]: this.cBuildFullExec },
      toolTip: "Clean and build application from scratch (guarantees fresh build)",
      state: "enabled",
      allSelectedBehavior: "executeForEveryTarget",
    },
    {
      group: "Build",
      name: "Update Rust SDK",
      icon: "cloud-download",
      builders: { ["rust"]: this.rustUpdateSdkExec },
      toolTip: "Update ledger_device_sdk to the latest version in Cargo.lock",
      state: "enabled",
      allSelectedBehavior: "enable",
    },
    {
      group: "Build",
      name: "Clean Target Build",
      icon: "trash",
      builders: { ["c"]: this.cCleanTargetExec },
      toolTip: "Clean the app build files for the selected target",
      state: "enabled",
      allSelectedBehavior: "disable",
    },
    {
      group: "Build",
      name: "Clean All Builds",
      icon: "clear-all",
      builders: { ["c"]: this.cCleanAllExec, ["rust"]: this.rustCleanAllExec },
      toolTip: "Clean the app build files for all targets",
      state: "enabled",
      allSelectedBehavior: "enable",
    },
    {
      group: "Emulator",
      name: "Run with Emulator",
      icon: "play",
      builders: { ["Both"]: this.runInSpeculosExec },
      toolTip: "Run app with emulator (Speculos)",
      state: "enabled",
      allSelectedBehavior: "disable",
      mainCommand: true,
    },
    {
      group: "Emulator",
      name: "Kill Emulator",
      icon: "debug-stop",
      builders: { ["Both"]: this.killSpeculosExec },
      toolTip: "Kill emulator (Speculos) instance",
      state: "enabled",
      allSelectedBehavior: "disable",
    },
    {
      group: "Tests",
      name: "Run Tests",
      icon: "beaker",
      builders: { ["Both"]: this.functionalTestsExec },
      dependsOn: this.functionalTestsRequirementsExec,
      toolTip: "Run Python functional tests (with Qt display disabled)",
      state: "enabled",
      allSelectedBehavior: "executeForEveryTarget",
      mainCommand: true,
    },
    {
      group: "Tests",
      name: "Tests with Display",
      icon: "eye",
      builders: { ["Both"]: this.functionalTestsDisplayExec },
      dependsOn: this.functionalTestsRequirementsExec,
      toolTip: "Run Python functional tests (with Qt display enabled)",
      state: "enabled",
      allSelectedBehavior: "executeForEveryTarget",
    },
    {
      group: "Tests",
      name: "Tests on Device",
      icon: "device-mobile",
      builders: { ["Both"]: this.functionalTestsDisplayOnDeviceExec },
      dependsOn: this.functionalTestsRequirementsExec,
      toolTip: "Run Python functional tests (with Qt display enabled) on real device",
      state: "enabled",
      allSelectedBehavior: "disable",
    },
    {
      group: "Tests",
      name: "Generate Snapshots",
      icon: "file-media",
      builders: { ["Both"]: this.functionalTestsGoldenRunExec },
      dependsOn: this.functionalTestsRequirementsExec,
      toolTip:
        "Run Python functional tests with '--golden_run' option to generate golden snapshots. They are used during tests runs to check what should be displayed on the device screen",
      state: "enabled",
      allSelectedBehavior: "executeForEveryTarget",
    },
    {
      group: "Unit Tests",
      name: "Build Unit Tests",
      icon: "tools",
      builders: { ["c"]: this.unitTestsBuildExec },
      toolTip: "Build the C unit tests",
      state: "enabled",
      allSelectedBehavior: "enable",
    },
    {
      group: "Unit Tests",
      name: "Run Unit Tests",
      icon: "check-all",
      builders: { ["c"]: this.unitTestsExec },
      toolTip: "Run the C unit tests, as last built",
      state: "enabled",
      allSelectedBehavior: "enable",
      mainCommand: true,
    },
    {
      group: "Unit Tests",
      name: "Unit Tests Coverage",
      icon: "graph",
      builders: { ["c"]: this.unitTestsCoverageExec },
      toolTip: "Run the C unit tests, as last built, then generate the HTML coverage report",
      state: "enabled",
      allSelectedBehavior: "enable",
    },
    {
      group: "Unit Tests",
      name: "Clean Unit Tests",
      icon: "trash",
      builders: { ["c"]: this.unitTestsCleanExec },
      toolTip: "Clean the unit tests build and coverage files",
      state: "enabled",
      allSelectedBehavior: "enable",
    },
    {
      group: "Device",
      name: "Load on Device",
      icon: "cloud-upload",
      builders: { ["Both"]: this.appLoadExec },
      dependsOn: this.appLoadRequirementsExec,
      toolTip: "Load app on a physical device",
      state: "enabled",
      allSelectedBehavior: "disable",
      mainCommand: true,
    },
    {
      group: "Device",
      name: "Delete App from Device",
      icon: "trash",
      builders: { ["Both"]: this.appDeleteExec },
      dependsOn: this.appLoadRequirementsExec,
      toolTip: "Delete app from a physical device",
      state: "enabled",
      allSelectedBehavior: "disable",
    },
    {
      group: "Device",
      name: "Quick Device Setup",
      icon: "zap",
      builders: { ["Both"]: this.deviceOnboardingExec },
      dependsOn: this.appLoadRequirementsExec,
      toolTip: "Automatic initial device setup with pre-defined test seed and PIN",
      state: "enabled",
      allSelectedBehavior: "disable",
    },
    {
      group: "Tools",
      name: "Enforcer Checks",
      icon: "checklist",
      builders: { ["Both"]: this.runGuidelineEnforcer },
      toolTip:
        "Run Guideline Enforcer checks. These checks are also run in the app's repository CI and must pass before the app can be deployed.",
      state: "enabled",
      allSelectedBehavior: "enable",
    },
  ];

  constructor(targetSelector: TargetSelector, webviewProvider: Webview) {
    this.webviewProvider = webviewProvider;
    this.tgtSelector = targetSelector;
    this.appLanguage = "c";
    this.appName = "";
    this.containerName = "";
    this.workspacePath = "";
    this.buildDir = "";
    this.currentApp = getSelectedApp();
    const conf = vscode.workspace.getConfiguration("ledgerDevTools");
    this.image = conf.get<string>("dockerImage") || "";
    this.onboardPin = conf.get<string>("onboardingPin") || "";
    this.onboardSeed = conf.get<string>("onboardingSeed") || "";
    this.scpConfig = conf.get<boolean>("userScpPrivateKey") || false;
    this.enableNanoxOps = conf.get<boolean>("enableDeviceOpsForNanoX") || false;
    const configReqs = conf.get<Record<string, string>>("additionalReqsPerApp");
    if (this.currentApp && configReqs && configReqs[this.currentApp.folderName]) {
      this.additionalReqs = configReqs[this.currentApp.folderName];
    }
    // Create promise that will be resolved when tasks are first generated
    this.tasksReadyPromise = new Promise((resolve) => {
      this.tasksReadyResolve = resolve;
    });
  }

  private resetVars() {
    this.containerName = "";
    this.workspacePath = "";
    this.buildDir = "";
    this.standaloneTestsDir = undefined;
    this.swapTestsDir = undefined;
    this.selectedTests = undefined;
    this.packageName = undefined;
    const conf = vscode.workspace.getConfiguration("ledgerDevTools");
    this.image = conf.get<string>("dockerImage") || "";
    this.onboardPin = conf.get<string>("onboardingPin") || "";
    this.onboardSeed = conf.get<string>("onboardingSeed") || "";
    this.scpConfig = conf.get<boolean>("userScpPrivateKey") || false;
    this.enableNanoxOps = conf.get<boolean>("enableDeviceOpsForNanoX") || false;
    this.currentApp = getSelectedApp();
    if (this.currentApp) {
      const configReqs = conf.get<Record<string, string>>("additionalReqsPerApp");
      if (configReqs && configReqs[this.currentApp.folderName]) {
        this.additionalReqs = configReqs[this.currentApp.folderName];
      }
      else {
        this.additionalReqs = undefined;
      }
      this.standaloneTestsDir = this.currentApp.standaloneTestsDir;
      this.swapTestsDir = this.currentApp.swapTestsDir;

      if (
        (this.standaloneTestsDir && this.currentApp.functionalTestsList && this.currentApp.functionalTestsList.length > 0)
        || (this.swapTestsDir && this.currentApp.swapTestsList && this.currentApp.swapTestsList.length > 0)
      ) {
        this.selectedTests
          = this.currentApp.selectedTests && this.currentApp.selectedTests.length > 0 ? this.currentApp.selectedTests : undefined;
        console.log(`Task provider selected tests after reset: ${this.selectedTests}`);
      }

      this.appName = this.currentApp.name;
      this.appLanguage = this.currentApp.language;
      this.containerName = this.currentApp.containerName;
      this.appFolderUri = this.currentApp.folderUri;
      this.buildDir = this.currentApp.buildDirPath;
      this.workspacePath = this.currentApp.folderUri.path;
      this.packageName = this.currentApp.packageName;

      const appConf = vscode.workspace.getConfiguration("ledgerDevTools", this.appFolderUri);
      this.dockerRunArgs = appConf.get<string>("dockerRunArgs") || "";
    }
  }

  /**
   * Apply dynamic labels to task specs based on current settings.
   * Returns a copy of the specs with transformed labels for webview display.
   */
  private getWebviewTaskSpecs(): TaskSpec[] {
    const conf = vscode.workspace.getConfiguration("ledgerDevTools");
    const openAsRoot = conf.get<boolean>("openContainerAsRoot") ?? true;

    return this.taskSpecs.map((spec) => {
      // Dynamic label for Open Terminal based on root setting
      if (spec.name === "Open Terminal" && openAsRoot) {
        return { ...spec, label: "Open Terminal as root" };
      }
      return spec;
    });
  }

  public generateTasks() {
    // Create new promise for this generation cycle if needed
    if (!this.tasksReadyResolve) {
      this.tasksReadyPromise = new Promise((resolve) => {
        this.tasksReadyResolve = resolve;
      });
    }

    this.tasks = [];
    this.resetVars();
    this.checkDisabledTasks(this.taskSpecs);
    this.pushTasks(this.taskSpecs);
    this.webviewProvider.refresh({ tasks: { list: this.getWebviewTaskSpecs() } });

    // Signal that tasks are ready
    if (this.tasksReadyResolve) {
      this.tasksReadyResolve();
      this.tasksReadyResolve = null;
    }
  }

  public regenerateSubset(taskNames: string[]) {
    if (!this.currentApp) {
      return;
    }
    // Re-gate the tasks-ready promise so executeTaskByName waits for this regeneration
    if (!this.tasksReadyResolve) {
      this.tasksReadyPromise = new Promise((resolve) => {
        this.tasksReadyResolve = resolve;
      });
    }
    // Reset provider vars
    this.resetVars();
    // Keep track of existing tasks that aren't being regenerated
    const preservedTasks = this.tasks.filter(task => !taskNames.includes(task.name));
    // Clear only the tasks we want to regenerate
    this.tasks = preservedTasks;
    // Only process specs for the tasks we want to regenerate
    const specsToRegenerate = this.taskSpecs.filter(spec => taskNames.includes(spec.name));
    // Check disabled state for the subset
    this.checkDisabledTasks(specsToRegenerate);
    // Push only the regenerated tasks
    this.pushTasks(specsToRegenerate);
    // Refresh webview with updated specs (apply dynamic labels)
    this.webviewProvider.refresh({ tasks: { list: this.getWebviewTaskSpecs() } });

    // Resolve the tasks-ready promise so executeTaskByName doesn't hang
    if (this.tasksReadyResolve) {
      this.tasksReadyResolve();
      this.tasksReadyResolve = null;
    }
  }

  public async provideTasks(): Promise<vscode.Task[]> {
    // Tasks are generated by extension.ts when webview is ready
    return this.tasks;
  }

  public async resolveTask(task: vscode.Task): Promise<vscode.Task | undefined> {
    return undefined;
  }

  public getTaskByName(taskName: string) {
    return this.tasks.find(task => task.name === taskName);
  }

  public async executeTaskByName(taskName: string) {
    // Wait for tasks to be generated (promise is created in constructor)
    await this.tasksReadyPromise;
    const task = this.getTaskByName(taskName);
    if (task) {
      // Only downloads the swap dependencies that are not there yet. The download errors are already
      // shown: without the binaries the swap tests would fail with an unclear message, so they do not start.
      // Standalone tests do not need these binaries.
      const swapTarget = splitSelectedTests(this.selectedTests, this.standaloneTestsDir, this.swapTestsDir).swap;
      if (TESTS_TASK_NAMES.includes(taskName) && swapTarget && !(await downloadAppSwapDependencies(false))) {
        vscode.window.showErrorMessage(`${taskName} not started: the swap tests dependencies are missing.`);
        return;
      }
      if (task.customFunction) {
        task.customFunction();
      }
      vscode.tasks.executeTask(task);
    }
  }

  private runDevToolsImageExec(): string {
    let exec = "";

    let dockerRunOpts = getDockerUserOpt();

    if (this.currentApp) {
      // Pull image first, then stop and remove existing container if it exists, finally create new container
      if (platform === "linux") {
        // Linux
        exec = `xhost + ; docker pull ${this.image} && (docker ps -a --format '{{.Names}}' | grep -q ${this.containerName} && (docker container stop ${this.containerName} && docker container rm ${this.containerName}) || true) && docker run ${dockerRunOpts} --privileged -e DISPLAY=$DISPLAY -v '/dev/bus/usb:/dev/bus/usb' -v '/tmp/.X11-unix:/tmp/.X11-unix' -v '${this.workspacePath}:/app' ${this.dockerRunArgs} -t -d --name ${this.containerName} ${this.image}`;
      }
      else if (platform === "darwin") {
        // macOS
        exec = `xhost + ; docker pull ${this.image} && (docker ps -a --format '{{.Names}}' | grep -q ${this.containerName} && (docker container stop ${this.containerName} && docker container rm ${this.containerName}) || true) && docker run ${dockerRunOpts} --privileged -e DISPLAY='host.docker.internal:0' -v '/tmp/.X11-unix:/tmp/.X11-unix' -v '${this.workspacePath}:/app' ${this.dockerRunArgs} -t -d --name ${this.containerName} ${this.image}`;
      }
      else {
        // Assume windows
        const winWorkspacePath = this.workspacePath.substring(1); // Remove first '/' from windows workspace path URI. Otherwise it is not valid.
        exec = `docker pull ${this.image}; if (docker ps -a --format '{{.Names}}' | Select-String -Quiet ${this.containerName}) { docker container stop ${this.containerName}; docker container rm ${this.containerName} }; docker run ${dockerRunOpts} --privileged -e DISPLAY='host.docker.internal:0' -v '${winWorkspacePath}:/app' ${this.dockerRunArgs} -t -d --name ${this.containerName} ${this.image}`;
      }
    }

    return exec;
  }

  private createContainerExec(): string {
    let exec = "";

    let dockerRunOpts = getDockerUserOpt();

    if (this.currentApp) {
      // Creates container from existing local image without pulling (removes existing container first if needed)
      if (platform === "linux") {
        // Linux
        exec = `xhost + ; (docker ps -a --format '{{.Names}}' | grep -q ${this.containerName} && (docker container stop ${this.containerName} && docker container rm ${this.containerName}) || true) && docker run ${dockerRunOpts} --privileged -e DISPLAY=$DISPLAY -v '/dev/bus/usb:/dev/bus/usb' -v '/tmp/.X11-unix:/tmp/.X11-unix' -v '${this.workspacePath}:/app' ${this.dockerRunArgs} -t -d --name ${this.containerName} ${this.image}`;
      }
      else if (platform === "darwin") {
        // macOS
        exec = `xhost + ; (docker ps -a --format '{{.Names}}' | grep -q ${this.containerName} && (docker container stop ${this.containerName} && docker container rm ${this.containerName}) || true) && docker run ${dockerRunOpts} --privileged -e DISPLAY='host.docker.internal:0' -v '/tmp/.X11-unix:/tmp/.X11-unix' -v '${this.workspacePath}:/app' ${this.dockerRunArgs} -t -d --name ${this.containerName} ${this.image}`;
      }
      else {
        // Assume windows
        const winWorkspacePath = this.workspacePath.substring(1); // Remove first '/' from windows workspace path URI. Otherwise it is not valid.
        exec = `if (docker ps -a --format '{{.Names}}' | Select-String -Quiet ${this.containerName}) { docker container stop ${this.containerName}; docker container rm ${this.containerName} }; docker run ${dockerRunOpts} --privileged -e DISPLAY='host.docker.internal:0' -v '${winWorkspacePath}:/app' ${this.dockerRunArgs} -t -d --name ${this.containerName} ${this.image}`;
      }
    }

    return exec;
  }

  private cBuildExec(): string {
    return this.currentApp?.buildSystem === "cmake" ? this.cmakeBuildExec() : this.makeBuildExec();
  }

  // Build a Makefile app with the selected use case and variant
  private makeBuildExec(): string {
    let buildOpt: string = "";
    if (this.currentApp) {
      if (this.currentApp.selectedBuildUseCase?.name) {
        // Handle Default cases
        switch (this.currentApp.selectedBuildUseCase.name) {
          case "release":
            // Default release use-case requires no options
            break;
          case "debug":
            // Check if this use-case name is defined in the manifest
            if ((this.currentApp.buildUseCases) && ("debug" in this.currentApp.buildUseCases)) {
              buildOpt = this.currentApp.selectedBuildUseCase.name;
            }
            else {
            // Default debug use-case
              buildOpt = "DEBUG=1";
            }
            break;
          default:
            // For other use cases, just use the name as the build option
            buildOpt = this.currentApp.selectedBuildUseCase.name;
        }
      }

      // Add build option for the selected variant
      if (this.currentApp.variants && this.currentApp.variants.selected) {
        buildOpt += " " + this.currentApp.variants.name + "=" + this.currentApp.variants.selected;
      }
    }

    const exec = `docker exec ${getDockerUserOpt()} -it ${
      this.containerName
    } bash -c 'export BOLOS_SDK=$(echo ${this.tgtSelector.getSelectedSDK()}) && make -C ${this.buildDir} -j TARGET=${this.tgtSelector.getMakeTarget()} ${buildOpt}'`;
    return exec;
  }

  // Configure and build a CMake app with the device preset, the selected use case and variant
  private cmakeBuildExec(): string {
    let buildCmd: string;
    try {
      buildCmd = cmakeBuildCommand(this.buildDir, this.tgtSelector.getTargetBuildDirName(), {
        flags: this.currentApp?.selectedBuildUseCase?.flags ?? "",
        variant: this.currentApp?.variants,
      });
    }
    catch (error) {
      pushError(error instanceof Error ? error.message : String(error));
      return "";
    }
    return `docker exec ${getDockerUserOpt()} -it ${this.containerName} bash -c 'export BOLOS_SDK=$(echo ${this.tgtSelector.getSelectedSDK()}) && ${buildCmd}'`;
  }

  private rustBuildExec(): string {
    const tgtBuildDir = this.tgtSelector.getTargetBuildDirName();
    let debug: string = "";
    if (this.currentApp?.selectedBuildUseCase?.name === "debug") {
      debug = "--features debug";
    }

    const exec = `docker exec ${getDockerUserOpt()} -it ${this.containerName} bash -c 'cd ${
      this.buildDir
    } && cargo ledger build ${this.tgtSelector.getSelectedSDKModel()} -- ${debug} -Zunstable-options --artifact-dir=build/${tgtBuildDir}/bin && mv build/${tgtBuildDir}/bin/${

      this.packageName
    } build/${tgtBuildDir}/bin/app.elf && mv build/${tgtBuildDir}/bin/${
      this.packageName
    }.apdu build/${tgtBuildDir}/bin/app.apdu'`;
    return exec;
  }

  private cBuildFullExec(): string {
    // Full build: clean target then build (equivalent to clean + incremental build)
    const cleanExec = this.cCleanTargetExec();
    const buildExec = this.cBuildExec();
    const separator = platform === "win32" ? ";" : "&&";
    const exec = `${cleanExec} ${separator} ${buildExec}`;
    return exec;
  }

  // Cleans all app build files (for the selected device model).
  private cCleanTargetExec(): string {
    return this.currentApp?.buildSystem === "cmake" ? this.cmakeCleanTargetExec() : this.makeCleanTargetExec();
  }

  private makeCleanTargetExec(): string {
    const exec = `docker exec ${getDockerUserOpt()} -it ${this.containerName} bash -c 'export BOLOS_SDK=$(echo ${this.tgtSelector.getSelectedSDK()}) && make -C ${this.buildDir} clean_target TARGET=${this.tgtSelector.getMakeTarget()}'`;
    return exec;
  }

  private cmakeCleanTargetExec(): string {
    return `docker exec ${getDockerUserOpt()} -it ${this.containerName} bash -c '${cmakeCleanTargetCommand(this.buildDir, this.tgtSelector.getTargetBuildDirName())}'`;
  }

  // Cleans all app build files (for all device models).
  private cCleanAllExec(): string {
    return this.currentApp?.buildSystem === "cmake" ? this.cmakeCleanAllExec() : this.makeCleanAllExec();
  }

  private makeCleanAllExec(): string {
    const exec = `docker exec ${getDockerUserOpt()} -it ${this.containerName} bash -c 'export BOLOS_SDK=$(echo ${this.tgtSelector.getMakeSDK()}) && make -C ${this.buildDir} clean TARGET=${this.tgtSelector.getMakeTarget()}'`;
    return exec;
  }

  private cmakeCleanAllExec(): string {
    return `docker exec ${getDockerUserOpt()} -it ${this.containerName} bash -c '${cmakeCleanAllCommand(this.buildDir)}'`;
  }

  private rustUpdateSdkExec(): string {
    const exec = `docker exec ${getDockerUserOpt()} -it ${this.containerName} bash -c 'cd ${this.buildDir} && cargo update ledger_device_sdk'`;
    return exec;
  }

  private rustCleanAllExec(): string {
    // Cleans all app build files (for all device models).
    const exec = `docker exec ${getDockerUserOpt()} -it ${this.containerName} bash -c 'cd ${this.buildDir} && cargo clean ; rm -rf build'`;
    return exec;
  }

  private openDefaultTerminalExec(): string {
    const exec = `docker exec -it ${getDockerUserOpt()} ${
      this.containerName
    } bash -c 'export BOLOS_SDK=${this.tgtSelector.getMakeSDK()} TARGET=${this.tgtSelector.getMakeTarget()} && bash'`;
    return exec;
  }

  private openComposeTerminalExec(): string {
    const serviceName = getComposeServiceName();
    const exec = `docker compose run --rm --remove-orphans ${getDockerUserOpt()} ${serviceName}`;
    return exec;
  }

  private runInSpeculosExec(): string {
    // Runs the app on the speculos emulator for the selected device model, in the docker container.
    const prefix = this.buildDir ? (this.buildDir.endsWith("/") ? this.buildDir : this.buildDir + "/") : "";
    const exec = `docker exec ${getDockerUserOpt()} -it ${
      this.containerName
    } bash -c 'speculos --model ${this.tgtSelector.getSelectedSpeculosModel()} ${prefix}build/${this.tgtSelector.getTargetBuildDirName()}/bin/app.elf'`;
    return exec;
  }

  private killSpeculosExec(): string {
    // Kills speculos emulator in the docker container.
    const exec = `docker exec ${getDockerUserOpt()} -it ${this.containerName} bash -c 'pkill -f speculos'`;
    return exec;
  }

  private setUdevRulesLinux(tempFilePath: string) {
    // Dedicated function to set the udev rules on Linux
    const udevRulesFile = path.basename(udevRulesUrl);
    let setUdevRules: boolean = false;
    if (fs.existsSync(`${udevRulesFilePath}${udevRulesFile}`)) {
      const existingContent = fs.readFileSync(`${udevRulesFilePath}${udevRulesFile}`, "utf8");
      const newContent = fs.readFileSync(tempFilePath, "utf8");
      // Compare the existing content with the new content
      if (existingContent !== newContent) {
        setUdevRules = true;
      }
      else {
        console.log("Ledger: udev rules are up to date");
      }
    }
    else {
      console.log("Ledger: No rules detected");
      setUdevRules = true;
    }
    if (setUdevRules) {
      // Show the warning message
      const warningMessage = vscode.window.showWarningMessage(
        `Udev rules need to be updated for sideloading to be executed properly. Please enter your password in the terminal panel to update ${udevRulesFilePath}${udevRulesFile}.`,
      );

      // Add a marker to indicate when the command finishes
      const markerFilePath = path.join(os.tmpdir(), "udev_rules_update_done.marker");
      const execCommand = `sudo mv ${tempFilePath} ${udevRulesFilePath} && sudo udevadm control --reload-rules && sudo udevadm trigger && echo "done" > ${markerFilePath}`;

      // Check if any terminal exists
      let terminal: vscode.Terminal;
      if (vscode.window.terminals.length > 0) {
        // Reuse the first existing terminal
        terminal = vscode.window.terminals[0];
      }
      else {
        // Create a new terminal if none exist
        terminal = vscode.window.createTerminal("Update Udev Rules");
      }
      // Send the command (requesting the sudo password) to the terminal
      terminal.show();
      terminal.sendText(execCommand);

      // Simulate dismissing the warning message after a delay
      setTimeout(() => {
        warningMessage.then(() => {
          // No action needed, this ensures the message is dismissed
        });
      }, 10000);

      // Poll for the marker file and close the terminal when the command is done
      const checkInterval = setInterval(() => {
        if (fs.existsSync(markerFilePath)) {
          clearInterval(checkInterval); // Stop polling
          fs.unlinkSync(markerFilePath); // Clean up the marker file
          terminal.dispose(); // Close the terminal
        }
      }, 1000); // Check every second
    }
  }

  private appLoadRequirementsExec(): string {
    let exec = "";
    if (platform === "linux") {
      // Linux

      // If the Promise already exists, return it
      if (appLoadRequirementsPromise) {
        return "";
      }

      // Create a new Promise and cache it
      appLoadRequirementsPromise = new Promise((resolve, reject) => {
        if (udevRulesDone) {
          resolve(""); // If rules are already applied, resolve immediately
          return;
        }

        udevRulesDone = true;
        fetchUdevRules().then((tempFilePath) => {
          this.setUdevRulesLinux(tempFilePath); // Call the function to set udev rules
          resolve(""); // Resolve the Promise after execution
        }).catch((error) => {
          console.error("Error fetching udev rules:", error);
          reject(error); // Reject the Promise on error
        });
      });
    }
    else if (platform === "darwin") {
      // macOS
      // Checks that virtual env is installed, otherwise installs it. Then installs ledgerblue in a virtualenv.
      exec = `[ -d 'ledger' ] || python3 -m venv ledger && source ledger/bin/activate && python3 -m pip show ledgerblue >/dev/null 2>&1 || python3 -m pip install ledgerblue`;
    }
    else {
      // Assume windows
      // Checks that virtual env is installed, otherwise installs it. Then installs ledgerblue in a virtualenv.
      exec = `cmd.exe /C 'if not exist ledger (python -m pip install virtualenv && python -m venv ledger && call ledger\\Scripts\\activate.bat && python -m pip install ledgerblue)'`;
    }
    return exec;
  }

  private appLoadExec(): string {
    let exec = "";
    let keyconfig = "";
    if (!this.appFolderUri) {
      return exec;
    }
    const hostBuildDirPath = path.join(this.appFolderUri.fsPath, this.buildDir);
    const tgtBuildDir = this.tgtSelector.getTargetBuildDirName();

    if (this.scpConfig === true) {
      const keyvarEnv: string = process.env.SCP_PRIVKEY as string;
      keyconfig = `--rootPrivateKey ${keyvarEnv}`;
    }

    if (platform === "linux") {
      // Linux
      // Executes make load in the container to load the app on a physical device.
      const binPath = path.join(this.buildDir, "build", tgtBuildDir, "bin");
      exec = `docker exec ${getDockerUserOpt()} -it ${this.containerName} bash -c 'python3 -m ledgerblue.runScript ${keyconfig} --scp --fileName ${binPath}/app.apdu --elfFile ${binPath}/app.elf'`;
    }
    else if (platform === "darwin") {
      // macOS
      // Side loads the app APDU file using ledgerblue runScript.
      const binPath = path.join(hostBuildDirPath, "build", tgtBuildDir, "bin");
      exec = `source ledger/bin/activate && python3 -m ledgerblue.runScript ${keyconfig} --scp --fileName ${binPath}/app.apdu --elfFile ${binPath}/app.elf`;
    }
    else {
      // Assume windows
      // Side loads the app APDU file using ledgerblue runScript.
      const binPath = path.join(hostBuildDirPath, "build", tgtBuildDir, "bin").replace(/\\/g, "/");
      exec = `cmd.exe /C '.\\ledger\\Scripts\\activate.bat && python -m ledgerblue.runScript ${keyconfig} --scp --fileName ${binPath}/app.apdu --elfFile ${binPath}/app.elf'`;
    }
    return exec;
  }

  private appDeleteExec(): string {
    let exec = "";
    let keyconfig = "";

    if (this.scpConfig === true) {
      const keyvarEnv: string = process.env.SCP_PRIVKEY as string;
      keyconfig = `--rootPrivateKey ${keyvarEnv}`;
    }

    if (platform === "linux") {
      // Linux
      exec = `docker exec ${getDockerUserOpt()} -it ${
        this.containerName
      } bash -c 'python3 -m ledgerblue.deleteApp ${keyconfig} --targetId ${this.tgtSelector.getSelectedTargetId()} --appName "${
        this.appName
      }"'`;
    }
    else if (platform === "darwin") {
      // macOS
      // Delete the app using ledgerblue runScript.
      exec = `source ledger/bin/activate && python3 -m ledgerblue.deleteApp ${keyconfig} --targetId ${this.tgtSelector.getSelectedTargetId()} --appName "${
        this.appName
      }"`;
    }
    else {
      // Assume windows
      exec = `cmd.exe /C '.\\ledger\\Scripts\\activate.bat && python -m ledgerblue.deleteApp ${keyconfig} --targetId ${this.tgtSelector.getSelectedTargetId()} --appName "${
        this.appName
      }"'`;
    }
    return exec;
  }

  private deviceOnboardingExec(): string {
    let exec = "";
    if (platform === "linux") {
      // Linux
      // Executes make load in the container to load the app on a physical device.
      exec = `docker exec ${getDockerUserOpt()} -it ${
        this.containerName
      } bash -c 'export BOLOS_SDK=$(echo ${this.tgtSelector.getSelectedSDK()}) && python3 -m ledgerblue.hostOnboard --apdu --id 0 --pin ${
        this.onboardPin
      } --prefix \"\" --passphrase \"\" --words \"${this.onboardSeed}\"'`;
    }
    else if (platform === "darwin") {
      // macOS
      // Side loads the app APDU file using ledgerblue runScript.
      exec = `source ledger/bin/activate && python3 -m ledgerblue.hostOnboard --apdu --id 0 --pin ${this.onboardPin} --prefix \"\" --passphrase \"\" --words \"${this.onboardSeed}\"`;
    }
    else {
      // Assume windows
      // Side loads the app APDU file using ledgerblue runScript.
      exec = `cmd.exe /C '.\\ledger\\Scripts\\activate.bat && python -m ledgerblue.hostOnboard --apdu --id 0 --pin ${this.onboardPin} --prefix=\"\" --passphrase=\"\" --words \\\"${this.onboardSeed}\\\"'`;
    }
    return exec;
  }

  private getSelectedTests(): [string, string, string] {
    let execQuotes = `"`;
    if (platform === "win32") {
      execQuotes = `\\\"`;
    }

    const { standalone, swap } = splitSelectedTests(this.selectedTests, this.standaloneTestsDir, this.swapTestsDir);
    return [standalone, swap, execQuotes];
  }

  // `parallel`: the standalone tests run with pytest-xdist when the Parallel run option is on
  private buildPytestCmd(pytestArgs: string = "", parallel: boolean = false): string {
    const [standaloneTarget, swapTarget, execQuotes] = this.getSelectedTests();
    const verboseOpt = getVerboseTests() ? "-s " : "";
    const baseArgs = `--tb=short -v ${verboseOpt}${pytestArgs} --device ${this.tgtSelector.getSelectedSpeculosModel()}`;
    const [parallelPrefix, parallelOpt] = parallel && standaloneTarget ? this.parallelTestsOpts() : ["", ""];
    const chain = buildPytestChain({ standalone: standaloneTarget, swap: swapTarget }, baseArgs, parallelOpt);
    const inner = `source /opt/venv/bin/activate && ${parallelPrefix}${chain}`;
    return `docker exec ${getDockerUserOpt()} -it ${this.containerName} bash -c ${execQuotes}${inner}${execQuotes}`;
  }

  // Shell prefix and pytest option of a parallel run with pytest-xdist, empty when disabled
  private parallelTestsOpts(): [string, string] {
    if (!getParallelTests()) {
      return ["", ""];
    }
    // Version of the installed ragger package, read from its metadata
    const raggerCheck = "python -c 'import sys, ragger; from importlib.metadata import version; "
      + "sys.exit(tuple(map(int, version(ragger.__name__).split(chr(46))[:2])) < (1, 49))'";
    const prefix = `{ ${raggerCheck} || { echo Parallel run needs ragger 1.49.0 or later; false; }; } && `
      + "(pip show -q pytest-xdist >/dev/null 2>&1 || pip install -q pytest-xdist) && ";
    return [prefix, "-n auto"];
  }

  private functionalTestsExec(): string {
    return this.buildPytestCmd("", true);
  }

  private functionalTestsDisplayExec(): string {
    return this.buildPytestCmd(`--display`);
  }

  private functionalTestsGoldenRunExec(): string {
    return this.buildPytestCmd(`--golden_run`, true);
  }

  private functionalTestsDisplayOnDeviceExec(): string {
    return this.buildPytestCmd(`--display --backend ledgerwallet`);
  }

  // Run a shell command on the unit tests, in the container, with an SDK set
  private unitTestsDockerExec(command: string): string {
    return `docker exec ${getDockerUserOpt()} -it ${this.containerName} bash -c 'export BOLOS_SDK=$(echo ${this.tgtSelector.getAnySDK()}) && ${command}'`;
  }

  private unitTestsBuildExec(): string {
    const ut = this.currentApp?.unitTests;
    return ut ? this.unitTestsDockerExec(unitTestsBuildCommand(ut)) : "";
  }

  private unitTestsExec(): string {
    const ut = this.currentApp?.unitTests;
    return ut ? this.unitTestsDockerExec(unitTestsRunCommand(ut)) : "";
  }

  private unitTestsCoverageExec(): string {
    const ut = this.currentApp?.unitTests;
    const coverage = ut ? unitTestsCoverageCommand(ut) : undefined;
    if (!ut || !coverage || !ut.coverageReport || !this.appFolderUri) {
      return "";
    }
    const report = path.join(this.appFolderUri.fsPath, ut.dir, ut.coverageReport);
    return this.unitTestsDockerExec(`${unitTestsRunCommand(ut)} && ${coverage} && echo "Coverage report: ${report}"`);
  }

  private unitTestsCleanExec(): string {
    const ut = this.currentApp?.unitTests;
    return ut ? this.unitTestsDockerExec(unitTestsCleanCommand(ut)) : "";
  }

  private runGuidelineEnforcer(): string {
    let checkOpt: string = "";
    // Retrieve the selected check, if any
    if (checks.selected !== "All") {
      checkOpt = `-c ${checks.selected}`;
    }

    if (this.tgtSelector.getSelectedTarget() !== specialAllDevice) {
      if (checkOpt) {
        checkOpt += " ";
      }
      checkOpt += `-t ${this.tgtSelector.getSelectedSDKModel()}`;
    }
    // Runs checks inside the docker container.
    const exec = `docker exec -it ${getDockerUserOpt()} ${
      this.containerName
    } bash -c 'export BOLOS_SDK=${this.tgtSelector.getSelectedSDK()} && /opt/enforcer.sh ${checkOpt}'`;
    return exec;
  }

  private functionalTestsRequirementsExec(): string {
    // Use additionalReqsPerApp configuration to install additional dependencies for current app.
    const steps = ["source /opt/venv/bin/activate"];
    if (this.additionalReqs) {
      steps.push(this.additionalReqs);
      console.log(`Ledger: Installing additional dependencies : ${this.additionalReqs}`);
    }
    // One independent step per tests directory: a directory without requirements.txt is skipped.
    for (const testsDir of [this.standaloneTestsDir, this.swapTestsDir]) {
      if (testsDir) {
        const reqFilePath = testsDir + "/requirements.txt";
        steps.push(`{ [ ! -f ${reqFilePath} ] || pip install -r ${reqFilePath}; }`);
      }
    }
    const exec = `docker exec ${getDockerUserOpt()} -it ${this.containerName} bash -c '${steps.join(" && ")}'`;
    return exec;
  }

  private pushTasks(specs: TaskSpec[]): void {
    type DefineExecFunc = (item: TaskSpec) => [string, CustomTaskFunction | undefined];
    let defineExec: DefineExecFunc = (item: TaskSpec) => {
      let dependExec = "";
      let customFunc: CustomTaskFunction | undefined;
      let dependFunc: CustomTaskFunction | undefined;
      if (item.dependsOn) {
        let dependResult = item.dependsOn.call(this);
        // Check if the result is not empty
        if (dependResult) {
          if (typeof dependResult === "string") {
            dependExec = dependResult + " ; ";
          }
          else {
            dependExec = dependResult[0] + " ; ";
            dependFunc = dependResult[1];
          }
        }
      }
      const builderResult = item.builders[this.appLanguage]?.call(this) || item.builders["Both"]?.call(this) || "";
      let languageExec = "";
      if (typeof builderResult === "string") {
        languageExec = builderResult;
      }
      else {
        languageExec = builderResult[0];
        customFunc = builderResult[1];
      }

      let func: CustomTaskFunction | undefined;
      if (dependFunc || customFunc) {
        func = () => {
          if (dependFunc) {
            dependFunc();
          }
          if (customFunc) {
            customFunc();
          }
        };
      }
      const exec = dependExec + languageExec;
      return [exec, func];
    };

    specs.forEach((item) => {
      if (this.currentApp && item.state === "enabled") {
        console.log("Pushing task: " + item.name + " for app: " + this.currentApp.name);
        let exec = "";
        let customFunction: CustomTaskFunction | undefined;
        let defineResult = defineExec(item);
        exec = defineResult[0];
        customFunction = defineResult[1];
        // If the selected target is all and the task behavior is to be executed for all targets,
        // define the exec for all targets of the app
        if (this.tgtSelector.getSelectedTarget() === specialAllDevice && item.allSelectedBehavior === "executeForEveryTarget") {
          exec = "";
          this.tgtSelector.getTargetsArray().forEach((target) => {
            // Use transient setter: builds per-device exec strings without persisting
            // intermediate device selections to settings (avoids async conf.update races
            // that could corrupt the stored "All" value).
            this.tgtSelector.setSelectedTargetTransient(target);
            exec += defineExec(item)[0] + " ; ";
          });
          // Restore in-memory state to "All" — no settings write needed here since the
          // caller already persisted "All" before generateTasks() was invoked.
          this.tgtSelector.setSelectedTargetTransient(specialAllDevice);
          customFunction = undefined;
        }

        const task = new MyTask(
          { type: taskType, task: item.name },
          vscode.TaskScope.Workspace,
          item.name,
          taskType,
          new vscode.ShellExecution(exec),
          customFunction,
        );
        task.group = vscode.TaskGroup.Build;
        this.tasks.push(task);
      }
    });
  }

  private checkDisabledTasks(specs: TaskSpec[]): void {
    if (this.currentApp) {
      specs.forEach((item) => {
        // Reset state before checking
        if (item.builders[this.appLanguage] || item.builders["Both"]) {
          item.state = "enabled";
        }
        else {
          item.state = "unavailable";
        }

        // Check functional tests availability
        if (
          !this.currentApp!.standaloneTestsDir
          && !this.currentApp!.swapTestsDir
          && item.group === "Tests"
          && !item.name.includes("emulator")
        ) {
          item.state = "unavailable";
        }

        // Check unit tests availability
        if (item.group === "Unit Tests") {
          const ut = this.currentApp!.unitTests;
          if (ut === undefined || (item.name === "Unit Tests Coverage" && ut.coverageReport === undefined)) {
            item.state = "unavailable";
          }
        }

        // Check docker-compose.yml availability
        if (item.name === "Open Compose Terminal") {
          const dockerComposeFile: string = "docker-compose.yml";
          const appDir = this.currentApp!.folderUri.fsPath;
          const searchPatterns = path.join(appDir, `**/${dockerComposeFile}`).replace(/\\/g, "/");
          const dockerCompose = fg.sync(searchPatterns, { onlyFiles: true, deep: 2 });
          // check if docker-compose.yml file is found
          if (dockerCompose.length > 0) {
            console.log("Ledger: docker-compose.yml found");
          }
          else {
            console.log("Ledger: docker-compose.yml not found");
            item.state = "unavailable";
          }
        }

        // Check target selection conditions
        if (this.tgtSelector.getSelectedTarget() === specialAllDevice) {
          if (item.allSelectedBehavior === "disable" && item.state === "enabled") {
            item.state = "disabled";
          }
        }
        else if (
          this.tgtSelector.getSelectedTarget() === "Nano X"
          && this.enableNanoxOps === false
          && item.group === "Device"
        ) {
          item.state = "disabled";
        }
      });
    }
  }
}
