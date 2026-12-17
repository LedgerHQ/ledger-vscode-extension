import * as vscode from "vscode";
import { TaskSpec } from "../taskProvider";
import { setSelectedTests, setVerboseTests, setParallelTests } from "../appSelector";
import { LedgerDevice, SpecialAllDevice, getDeviceLabel } from "../targetSelector";
import { DevImageStatus } from "../types";
import { setSelectedModel } from "../aiReviewer";
/**
 * Options for refreshing the webview content.
 * - undefined: skip, don't update this section
 * - null: clear the content for this section
 * - object: update with provided data
 */
export interface WebviewRefreshOptions {
  apps?: {
    list: string[];
    selected: string;
  } | null;
  targets?: {
    list: (LedgerDevice | SpecialAllDevice)[];
    selected: string;
  } | null;
  buildUseCases?: {
    list: string[];
    selected: string;
  } | null;
  testCases?: {
    list: string[];
    selected?: string[];
    // Swap tests directory of the app: the webview shows its tests in separate groups
    swapDir?: string;
  } | null;
  // true: the tests list is being fetched, the webview shows its refreshing state until testCases arrive
  testsLoading?: boolean;
  tasks?: {
    list: TaskSpec[];
  } | null;
  variants?: {
    list: string[];
    selected: string;
  } | null;
  containerStatus?: DevImageStatus | null;
  dockerRunning?: boolean;
  imageOutdated?: boolean;
  enforcerChecks?: {
    list: string[];
    selected: string;
  } | null;
}

/**
 * Manages the Webview panel in the VS Code extension
 */
export class Webview implements vscode.WebviewViewProvider {
  private _view?: vscode.WebviewView;
  private appSelectedEmitter: vscode.EventEmitter<string> = new vscode.EventEmitter<string>();
  public onAppSelectedEvent: vscode.Event<string> = this.appSelectedEmitter.event;
  private targetSelectedEmitter: vscode.EventEmitter<string> = new vscode.EventEmitter<string>();
  public onTargetSelectedEvent: vscode.Event<string> = this.targetSelectedEmitter.event;
  private useCaseSelectedEmitter: vscode.EventEmitter<string> = new vscode.EventEmitter<string>();
  public onUseCaseSelectedEvent: vscode.Event<string> = this.useCaseSelectedEmitter.event;
  private variantSelectedEmitter: vscode.EventEmitter<string> = new vscode.EventEmitter<string>();
  public onVariantSelectedEvent: vscode.Event<string> = this.variantSelectedEmitter.event;
  private checkSelectedEmitter: vscode.EventEmitter<string> = new vscode.EventEmitter<string>();
  public onCheckSelectedEvent: vscode.Event<string> = this.checkSelectedEmitter.event;
  private testDepsUpdatedEmitter: vscode.EventEmitter<string> = new vscode.EventEmitter<string>();
  public onTestDepsUpdatedEvent: vscode.Event<string> = this.testDepsUpdatedEmitter.event;
  private testOptionsChangedEmitter: vscode.EventEmitter<void> = new vscode.EventEmitter<void>();
  public onTestOptionsChangedEvent: vscode.Event<void> = this.testOptionsChangedEmitter.event;
  private webviewReadyEmitter: vscode.EventEmitter<void> = new vscode.EventEmitter<void>();
  public onWebviewReadyEvent: vscode.Event<void> = this.webviewReadyEmitter.event;
  private visibilityChangedEmitter: vscode.EventEmitter<boolean> = new vscode.EventEmitter<boolean>();
  public onVisibilityChangedEvent: vscode.Event<boolean> = this.visibilityChangedEmitter.event;
  // Promise resolve for when the webview is ready
  private _webviewReadyResolve!: () => void;
  private _webviewReady: Promise<void>;
  private readonly _extensionUri: vscode.Uri;
  private readonly _context: vscode.ExtensionContext;

  constructor(context: vscode.ExtensionContext) {
    this._extensionUri = context.extensionUri;
    this._context = context;
    this._webviewReady = new Promise((resolve) => {
      this._webviewReadyResolve = resolve;
    });
  }

  // Wait until the webview is fully loaded and ready
  public async waitUntilReady(): Promise<void> {
    return this._webviewReady;
  }

  public isVisible(): boolean {
    if (!this._view) {
      return false;
    }
    if (!this._webviewReady) {
      return false;
    }
    return this._view.visible;
  }

  /**
   * Refresh webview with optional data updates.
   * - undefined: skip, don't update this section
   * - null: clear the content for this section
   * - object: update with provided data
   */
  public async refresh(options: WebviewRefreshOptions): Promise<void> {
    await this._webviewReady;
    if (!this._view) {
      return;
    }

    if (options.apps !== undefined) {
      this._view.webview.postMessage({
        command: "addApps",
        apps: options.apps?.list ?? [],
        selectedApp: options.apps?.selected ?? "",
      });
    }

    if (options.targets !== undefined) {
      const targetsNames = options.targets?.list.map(device => device.toString()) ?? [];
      this._view.webview.postMessage({
        command: "addTargets",
        targets: targetsNames,
        targetLabels: targetsNames.map(getDeviceLabel),
        selectedTarget: options.targets?.selected ?? "",
      });
    }

    if (options.buildUseCases !== undefined) {
      this._view.webview.postMessage({
        command: "addBuildUseCases",
        buildUseCases: options.buildUseCases?.list ?? [],
        selectedBuildUseCase: options.buildUseCases?.selected ?? "",
      });
    }

    if (options.testsLoading) {
      this._view.webview.postMessage({ command: "testsLoading" });
    }

    if (options.testCases !== undefined) {
      this._view.webview.postMessage({
        command: "addTestCases",
        testCases: options.testCases?.list ?? [],
        selectedTestCases: options.testCases?.selected ?? [],
        swapDir: options.testCases?.swapDir,
      });
    }

    if (options.tasks !== undefined) {
      this._view.webview.postMessage({
        command: "addTasks",
        specs: options.tasks?.list ?? [],
      });
    }

    if (options.variants !== undefined) {
      this._view.webview.postMessage({
        command: "addVariants",
        variants: options.variants?.list ?? [],
        selectedVariant: options.variants?.selected ?? "",
      });
    }

    if (options.enforcerChecks !== undefined) {
      this._view.webview.postMessage({
        command: "addEnforcerChecks",
        enforcerChecks: options.enforcerChecks?.list ?? [],
        selectedEnforcerCheck: options.enforcerChecks?.selected ?? "",
      });
    }

    // Send containerStatus last — the webview uses it as a "ready" signal
    if (options.containerStatus !== undefined) {
      this._view.webview.postMessage({
        command: "containerStatus",
        status: options.containerStatus ?? DevImageStatus.stopped,
        imageOutdated: options.imageOutdated ?? false,
        dockerRunning: options.dockerRunning ?? false,
      });
    }
  }

  public async sendReady(): Promise<void> {
    await this._webviewReady;
    if (this._view) {
      this._view.webview.postMessage({ command: "ready" });
    }
  }

  public async sendTestDependencies(value: string): Promise<void> {
    await this._webviewReady;
    if (this._view) {
      this._view.webview.postMessage({
        command: "setTestDependencies",
        testDependencies: value,
      });
    }
  }

  public async sendAiModels(models: string[], selected: string): Promise<void> {
    await this._webviewReady;
    if (this._view) {
      this._view.webview.postMessage({
        command: "addAiModels",
        models,
        selectedModel: selected,
      });
    }
  }

  public async onEndTaskProcess(taskName: string, success: boolean) {
    await this._webviewReady;
    if (this._view) {
      this._view.webview.postMessage({
        command: "endTaskProcess",
        taskName: taskName,
        success: success,
      });
    }
  }

  // Called when the webview is resolved (or re-resolved after being moved)
  public resolveWebviewView(webviewView: vscode.WebviewView) {
    this._view = webviewView;

    // Reset the ready promise for this (re-)resolution
    this._webviewReady = new Promise((resolve) => {
      this._webviewReadyResolve = resolve;
    });

    // Fire visibility event on initial resolve (view just became visible)
    this.visibilityChangedEmitter.fire(webviewView.visible);

    // Forward subsequent visibility changes
    webviewView.onDidChangeVisibility(() => {
      this.visibilityChangedEmitter.fire(webviewView.visible);
    });

    // Enable scripts in the webview
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this._extensionUri],
    };

    // Set the HTML content for the webview
    webviewView.webview.html = this._getHtmlForWebview(webviewView.webview);

    // Listen messages from the webview (frontend)
    webviewView.webview.onDidReceiveMessage(async (data) => {
      switch (data.command) {
        case "webviewReady":
          {
            console.log("Webview signaled ready");
            // Signal that the webview is ready - this resolves pending refresh calls
            this._webviewReadyResolve();
            // Restore UI state from global state (only on activation)
            const persistedVerboseTests = this._context.globalState.get<boolean>("verboseTests", false);
            setVerboseTests(persistedVerboseTests);
            const persistedParallelTests = this._context.globalState.get<boolean>("parallelTests", false);
            setParallelTests(persistedParallelTests);
            this._view?.webview.postMessage({
              command: "setState",
              pinnedIds: this._context.globalState.get<string[]>("pinnedActions", []),
              expandedIds: this._context.globalState.get<string[]>("expandedGroups", []),
              showActions: this._context.globalState.get<boolean>("showActions", true),
              verboseTests: persistedVerboseTests,
              parallelTests: persistedParallelTests,
            });
            // Fire event for extension.ts to handle
            this.webviewReadyEmitter.fire();
          }
          break;
        case "executeTask":
          {
            const taskName: string = data.taskName;
            console.log("Executing task from webview : ", taskName);
            await vscode.commands.executeCommand("executeTask", taskName);
          }
          break;
        case "executeCommand":
        {
          const command: string = data.commandName;
          const args: any[] = data.args || [];
          console.log("Executing command from webview : ", command, args);
          await vscode.commands.executeCommand(command, ...args);
        }
        case "updateSelectedTests":
          {
            const selectedTests: string[] = data.selectedTests;
            console.log("Updating selected tests from webview : ", selectedTests);
            setSelectedTests(selectedTests);
          }
          break;
        case "appSelected":
          {
            const selectedApp: string = data.selectedApp;
            console.log("App selected in webview : ", selectedApp);
            this.appSelectedEmitter.fire(selectedApp);
          }
          break;
        case "refreshTests":
          {
            console.log("Refresh tests requested from webview");
            await vscode.commands.executeCommand("refreshTests");
          }
          break;
        case "targetSelected":
          {
            const selectedTarget: string = data.selectedTarget;
            console.log("Updating selected target from webview : ", selectedTarget);
            this.targetSelectedEmitter.fire(selectedTarget);
          }
          break;
        case "newApp":
          {
            console.log("Create new Rust app requested from webview");
            await vscode.commands.executeCommand("ledgerDevTools.newApp");
          }
          break;
        case "openApp":
          {
            console.log("Open app folder requested from webview");
            await vscode.commands.executeCommand("vscode.openFolder");
          }
          break;
        case "openWorkspace":
          {
            console.log("Open workspace folder requested from webview");
            await vscode.commands.executeCommand("workbench.action.openWorkspace");
          }
          break;
        case "buildUseCaseSelected":
          {
            const selectedBuildUseCase: string = data.selectedBuildUseCase;
            console.log("Updating selected build use case from webview : ", selectedBuildUseCase);
            this.useCaseSelectedEmitter.fire(selectedBuildUseCase);
          }
          break;
        case "variantSelected":
          {
            const selectedVariant: string = data.selectedVariant;
            console.log("Variant selected in webview : ", selectedVariant);
            this.variantSelectedEmitter.fire(selectedVariant);
          }
          break;
        case "enforcerCheckSelected":
          {
            const selectedEnforcerCheck: string = data.selectedEnforcerCheck;
            console.log("Updating selected enforcer check from webview : ", selectedEnforcerCheck);
            this.checkSelectedEmitter.fire(selectedEnforcerCheck);
          }
          break;
        case "testDependenciesUpdated":
          {
            const deps: string = data.testDependencies;
            console.log("Updating test dependencies from webview : ", deps);
            this.testDepsUpdatedEmitter.fire(deps);
          }
          break;
        case "aiModelSelected":
          {
            const selectedModel: string = data.selectedModel;
            console.log("AI model selected in webview : ", selectedModel);
            setSelectedModel(selectedModel);
          }
          break;
        case "saveUIState":
          {
            const pinnedIds: string[] = data.pinnedIds ?? [];
            const expandedIds: string[] = data.expandedIds ?? [];
            const showActions: boolean = data.showActions ?? true;
            const verboseTests: boolean = data.verboseTests ?? false;
            const verboseTestsChanged = verboseTests !== this._context.globalState.get<boolean>("verboseTests", false);
            const parallelTests: boolean = data.parallelTests ?? false;
            const parallelTestsChanged = parallelTests !== this._context.globalState.get<boolean>("parallelTests", false);
            this._context.globalState.update("pinnedActions", pinnedIds);
            this._context.globalState.update("expandedGroups", expandedIds);
            this._context.globalState.update("showActions", showActions);
            this._context.globalState.update("verboseTests", verboseTests);
            this._context.globalState.update("parallelTests", parallelTests);
            if (verboseTestsChanged || parallelTestsChanged) {
              setVerboseTests(verboseTests);
              setParallelTests(parallelTests);
              this.testOptionsChangedEmitter.fire();
            }
          }
          break;
      }
    });
  }

  /**
   * Returns the HTML shell for the Svelte webview
   */
  private _getHtmlForWebview(webview: vscode.Webview) {
    // Get the local path to main script run in the webview (bundled by webpack to dist/).
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this._extensionUri, "dist", "webview.js"));
    const codiconsUri = webview.asWebviewUri(vscode.Uri.joinPath(this._extensionUri, "dist", "codicon.css"));
    const wordmarkUri = webview.asWebviewUri(vscode.Uri.joinPath(this._extensionUri, "resources", "ledger-wordmark-transparent.png"));

    // TODO : add security policies
    return /* html */ `
        <!DOCTYPE html>
        <html lang="en">
        <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <link href="${codiconsUri}" rel="stylesheet" id="vscode-codicon-stylesheet" />
            <title>Create Ledger App</title>
        </head>
        <body>
            <script>
              window.resourceUris = {
                wordmark: "${wordmarkUri}"
              };
            </script>
            <script src="${scriptUri}"></script>
        </body>
        </html>`;
  }
}
