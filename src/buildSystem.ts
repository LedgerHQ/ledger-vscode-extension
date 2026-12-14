/**
 * Build systems of Ledger apps: make and cmake for C apps, cargo for Rust apps.
 * Each build system turns the same build context into shell scripts to run with bash in the app container.
 * This file must NOT import any VS Code module, so that it can be unit tested.
 */
import { cmakeBuildCommand } from "./cmake";

export type BuildSystemName = "make" | "cmake" | "cargo";

// Everything a build system needs to build an app, resolved by the caller
export interface BuildContext {
  // App folder in the container, relative to /app
  buildDir: string;
  // Value of BOLOS_SDK for the selected device
  sdk: string;
  // Device model name for cargo-ledger, e.g. "flex"
  sdkModel: string;
  // Device folder name in the build output, e.g. "flex"
  targetDirName: string;
  // Rust package name
  packageName?: string;
  // Selected build use case: its name and its make-style flags
  useCase?: { name: string; flags: string };
  // Variant parameter and selected value
  variant?: { name: string; selected: string };
}

export interface BuildSystem {
  // Shell script building the app for the selected device
  build(ctx: BuildContext): string;
  // Shell script cleaning the build files of the selected device. Undefined when not supported.
  cleanTarget?(ctx: BuildContext): string;
  // Shell script cleaning the build files of all devices
  cleanAll(ctx: BuildContext): string;
  // Shell script updating the SDK of the app. Undefined when not supported.
  updateSdk?(ctx: BuildContext): string;
}

const makeBuildSystem: BuildSystem = {
  build(ctx) {
    let buildOpt = "";
    const useCaseName = ctx.useCase?.name;
    switch (useCaseName) {
      case undefined:
      case "release":
        // Default release use case requires no options
        break;
      case "debug":
        buildOpt = "DEBUG=1";
        break;
      default:
        // For other use cases, the name is the build option
        buildOpt = useCaseName;
    }
    if (ctx.variant?.selected) {
      buildOpt += ` ${ctx.variant.name}=${ctx.variant.selected}`;
    }
    return `export BOLOS_SDK=$(echo ${ctx.sdk}) && make -C ${ctx.buildDir} -j ${buildOpt}`;
  },
  cleanTarget(ctx) {
    return `export BOLOS_SDK=$(echo ${ctx.sdk}) && make -C ${ctx.buildDir} clean_target`;
  },
  cleanAll(ctx) {
    return `make -C ${ctx.buildDir} clean`;
  },
};

const cmakeBuildSystem: BuildSystem = {
  build(ctx) {
    const buildCmd = cmakeBuildCommand(ctx.buildDir, ctx.targetDirName, {
      flags: ctx.useCase?.flags ?? "",
      variant: ctx.variant,
    });
    return `export BOLOS_SDK=$(echo ${ctx.sdk}) && ${buildCmd}`;
  },
  cleanTarget(ctx) {
    return `cd ${ctx.buildDir} && rm -rf build/${ctx.targetDirName}`;
  },
  cleanAll(ctx) {
    return `cd ${ctx.buildDir} && rm -rf build`;
  },
};

const cargoBuildSystem: BuildSystem = {
  build(ctx) {
    const debug = ctx.useCase?.name === "debug" ? "--features debug" : "";
    const out = `build/${ctx.targetDirName}/bin`;
    return (
      `cd ${ctx.buildDir} && cargo ledger build ${ctx.sdkModel} -- ${debug} -Zunstable-options --artifact-dir=${out}`
      + ` && mv ${out}/${ctx.packageName} ${out}/app.elf && mv ${out}/${ctx.packageName}.apdu ${out}/app.apdu`
    );
  },
  cleanAll(ctx) {
    return `cd ${ctx.buildDir} && cargo clean ; rm -rf build`;
  },
  updateSdk(ctx) {
    return `cd ${ctx.buildDir} && cargo update ledger_device_sdk`;
  },
};

const buildSystems: Record<BuildSystemName, BuildSystem> = {
  make: makeBuildSystem,
  cmake: cmakeBuildSystem,
  cargo: cargoBuildSystem,
};

export function getBuildSystem(name: BuildSystemName): BuildSystem {
  return buildSystems[name];
}
