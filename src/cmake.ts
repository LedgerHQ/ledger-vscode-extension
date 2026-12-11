/**
 * CMake build system helpers for apps built with the SDK `ledger_app()` CMake function.
 * This file must NOT import any VS Code module, so that it can be unit tested.
 */
import * as fs from "fs";
import * as path from "path";

export const CMAKE_LISTS_FILE = "CMakeLists.txt";
export const CMAKE_PRESETS_FILE = "CMakePresets.json";

// File holding the configure arguments of the last configure run, in each preset build directory
const CONFIGURE_ARGS_FILE = ".vscode_configure_args";

// Keywords of ledger_app() not starting with ICON_, as in the SDK cmake/LedgerApp.cmake
const LEDGER_APP_KEYWORDS = [
  "NAME", "AUTHOR", "COPYRIGHT", "VERSION_SUFFIX", "VARIANT_PARAM", "GLYPHS_DIR", "CUSTOM_APP_FLAGS", "APP_STORAGE_SIZE",
  "VARIANTS", "PERMISSIONS", "FEATURES", "DISABLE", "EXCLUDE_SOURCES", "INCLUDE_DIRS", "CURVES", "PATHS", "DEPENDENCIES",
];

export interface LedgerAppCMakeInfo {
  name: string;
  variantParam: string;
  variants: string[];
}

// Returns true if the folder holds an app built with the SDK `ledger_app()` CMake function
function isCMakeApp(buildDir: string): boolean {
  const cmakeLists = path.join(buildDir, CMAKE_LISTS_FILE);
  if (!fs.existsSync(cmakeLists) || !fs.existsSync(path.join(buildDir, CMAKE_PRESETS_FILE))) {
    return false;
  }
  const content = fs.readFileSync(cmakeLists, "utf-8").replace(/#[^\n]*/g, "");
  return /^\s*ledger_app\s*\(/im.test(content);
}

function isKeyword(token: string): boolean {
  return token.startsWith("ICON_") || LEDGER_APP_KEYWORDS.includes(token);
}

/**
 * Split the arguments of a CMake command into tokens, without comments, unquoting quoted arguments.
 * Stops at the first ")" outside a comment or a quoted argument, which closes the command.
 */
function tokenize(args: string): { tokens: string[]; closed: boolean } {
  const tokens: string[] = [];
  const re = /#[^\n]*|"(?<quoted>(?:[^"\\]|\\.)*)"|(?<close>\))|(?<word>[^\s"#()]+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(args)) !== null) {
    const { quoted, close, word } = match.groups!;
    if (close !== undefined) {
      return { tokens, closed: true };
    }
    if (quoted !== undefined) {
      tokens.push(quoted);
    }
    else if (word !== undefined) {
      tokens.push(word);
    }
  }
  return { tokens, closed: false };
}

/**
 * Parse the app name and variants from the `ledger_app()` call of a CMakeLists.txt content.
 * Returns undefined when one of them is set through a CMake variable, which only a configure resolves.
 */
export function parseLedgerAppCMake(content: string): LedgerAppCMakeInfo | undefined {
  // CMake command names are case-insensitive
  const start = /^\s*ledger_app\s*\(/im.exec(content);
  if (!start) {
    throw new Error("No ledger_app() call found in CMakeLists.txt");
  }
  const { tokens, closed } = tokenize(content.substring(start.index + start[0].length));
  if (!closed) {
    throw new Error("Unterminated ledger_app() call in CMakeLists.txt");
  }

  const values: Record<string, string[]> = {};
  let current: string | undefined;
  for (const token of tokens) {
    if (isKeyword(token)) {
      current = token;
      values[current] = [];
    }
    else if (current) {
      values[current].push(token);
    }
  }

  const name = values["NAME"]?.[0];
  const variantParam = values["VARIANT_PARAM"]?.[0];
  const variants = values["VARIANTS"] ?? [];
  if (!name || !variantParam || variants.length === 0) {
    throw new Error("ledger_app() in CMakeLists.txt must define NAME, VARIANT_PARAM and VARIANTS");
  }
  if ([name, variantParam, ...variants].some(value => value.includes("${"))) {
    return undefined;
  }
  return { name, variantParam, variants };
}

/**
 * Shell command printing the app name and variants, as the SDK `listparams` and `listvariants` targets do,
 * from a configure of the preset in a temporary directory. To run with bash in the app folder.
 */
export function cmakeListInfoCommand(preset: string): string {
  return `D=$(mktemp -d) && cmake --preset ${preset} -B $D >/dev/null && cmake --build $D --target listparams listvariants`;
}

// Parse the output of cmakeListInfoCommand
export function parseCMakeListInfo(output: string): LedgerAppCMakeInfo {
  const name = /^APPNAME=(.*)$/m.exec(output)?.[1].trim();
  const [variantParam, ...variants] = /^VARIANTS (.*)$/m.exec(output)?.[1].trim().split(/\s+/) ?? [];
  if (!name || !variantParam || variants.length === 0) {
    throw new Error("Cannot read the app name and variants from the CMake listparams and listvariants targets");
  }
  return { name, variantParam, variants };
}

/**
 * Name and variants of the app built with the SDK `ledger_app()` CMake function in a folder,
 * undefined when the folder holds no such app. Throws when its ledger_app() call cannot be read.
 * @param listInfo runs cmakeListInfoCommand in the app folder and returns its output, used only
 *                 when ledger_app() sets the name or the variants through CMake variables
 */
export function detectCMakeApp(buildDir: string, listInfo: () => string): LedgerAppCMakeInfo | undefined {
  if (!isCMakeApp(buildDir)) {
    return undefined;
  }
  return parseLedgerAppCMake(fs.readFileSync(path.join(buildDir, CMAKE_LISTS_FILE), "utf-8"))
    ?? parseCMakeListInfo(listInfo());
}

// Characters allowed in a CMake define, which is pasted unquoted in a shell command
const SAFE_DEFINE = /^[\w.,:+/=-]+$/;

// Convert make-style use case flags ("DEBUG=1 FOO=bar") into CMake cache definitions
function flagsToCMakeDefines(flags: string): string[] {
  return flags
    .split(/\s+/)
    .filter(flag => flag !== "")
    .map(flag => (flag.includes("=") ? `-D${flag}` : `-D${flag}=1`));
}

export interface CMakeBuildOptions {
  // Make-style flags of the use case
  flags: string;
  // Variant parameter and selected value; the first variant of ledger_app() when undefined
  variant?: { name: string; selected: string };
}

/**
 * Shell command configuring and building an app for a preset, to run with bash in the app container.
 * Throws when a use case flag or the variant holds a character unsafe in a shell command.
 * The preset is configured from scratch only when its configure arguments differ from the last run,
 * so that cache values of another use case or variant never leak into the build.
 */
export function cmakeBuildCommand(buildDir: string, preset: string, options: CMakeBuildOptions): string {
  const defines = flagsToCMakeDefines(options.flags);
  if (options.variant?.selected) {
    defines.push(`-D${options.variant.name}=${options.variant.selected}`);
  }
  const unsafe = defines.find(define => !SAFE_DEFINE.test(define));
  if (unsafe) {
    throw new Error(`Unsupported character in CMake define '${unsafe}': use case flags and variants are limited to letters, digits and . , : + / = - _`);
  }
  const args = defines.join(" ");
  const argsFile = `build/${preset}/${CONFIGURE_ARGS_FILE}`;
  return (
    `cd ${buildDir} && `
    + `if [ ! -f build/${preset}/CMakeCache.txt ] || [ "$(cat ${argsFile} 2>/dev/null)" != "${args}" ]; then `
    + `cmake --preset ${preset} --fresh ${args} && echo "${args}" > ${argsFile}; fi && `
    + `cmake --build --preset ${preset}`
  );
}

// Shell command removing the build directory of a preset
export function cmakeCleanTargetCommand(buildDir: string, preset: string): string {
  return `cd ${buildDir} && rm -rf build/${preset}`;
}

// Shell command removing the build directories of every preset
export function cmakeCleanAllCommand(buildDir: string): string {
  return `cd ${buildDir} && rm -rf build`;
}
