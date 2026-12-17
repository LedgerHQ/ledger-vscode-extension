# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.8.0]

### Added

* Run swap tests: the extension downloads the swap dependencies (Exchange test build from the `test-binaries` release,
  Ethereum from its latest release), shows swap tests as a group, and runs them in a pytest session separate
  from the standalone tests.
* Add a Parallel run toggle to the test options: Run Tests and Generate Snapshots run the standalone tests with pytest-xdist.
* Add a Unit Tests action group for C apps: build, run, HTML coverage report and clean.
* Add the Apollo device.
* Show the commercial name of Apex p and Apollo in the device selectors and the status bar.

### Changed

* Test IDs now start with the tests directory: the saved tests selection is reset once after the update.
* The tests list shows a loading state while it is fetched. It stays empty, not stuck in loading, when the fetch fails.

### Fixed

* Fix the build, clean and test dependencies tasks of Makefile apps with app-builder 5.9.4 and later:
  the extension now passes `TARGET` to `make`, because these images have no `.target` file in the SDK.
* Functional tests actions are unavailable for an app without functional tests.

## [2.7.0]

### Added

* Support C apps built with CMake (SDK `ledger_app()` function and presets): build, clean, use cases, variants and test dependencies.

### Fixed

* Fix the extension tests launch on macOS with VS Code 1.110 and later.

## [2.6.0]

### Added

* Add search/filter bar to the test list with select/deselect filtered buttons.
* Organize test list as a tree grouped by test file, with collapsible file sections.
* Add tooltip on each test item showing the full pytest node ID (file path + test name).

## [2.5.4]

### Changed

* Allow user to use Tests action group even if no tests are found.

## [2.5.3]

### Fixed

* Removed C app walkthrough steps + "Create C app" command.

## [2.5.2]

### Fixed

* AI review : fix command injection vulnerability (only use trusted instruction files + use spawnSync instead of execSync)
* AI review : block path traversal in `ledger_readFile` and `ledger_grepCode` tools

## [2.5.1]

### Added

* Fixed Rust app building issue with new cargo-ledger

## [2.4.2]

### Added

* CI : publish to open-vsx store

## [2.4.1]

### Changed

* Improve walkthrough content / wording.

## [2.4.0]

### Added

* Add "create app" button to the welcome view.
* Add device picture to "create app" walkthrough step.
* Add onboarding walkthrough steps for ERC-7730, Bitcoin clones, and custom networks.
* Implement verbose tests toggle button.

### Changed

* Enforce `app-` prefix in app name during creation by wizard.
* Auto open new app folder after creation by wizard.
* Switch order between "create app" and "learn more" onboarding walkthrough steps.
* Refactor onboarding walkthrough markdown content.

### Fixed

* Suppress VS Code "welcome" editor page when opening new app folder from wizard.
* Open C or Rust app customization walkthrough regardless of webview display state.

### Removed

* Remove unused instructions files (they are now fetched from the repository).

## [2.3.1]

### Fixed

* Fetch AI review instruction files from repository instead of using hardcoded ones if workspace files can't be used.

## [2.3.0]

### Added

* Add walkthroughs : onboarding and C / Rust apps customization.

### Fixed

* Keep original build use case format (do not capitalize first letter).
* Fix clean & build task on Windows.
* Fix AI review status : don't wait for user click to show success.

## [2.2.0]

### Added

* AI powered code review. Uses Ledger's own [agent instructions](https://github.com/LedgerHQ/ledger-app-ai-instructions).

## [2.1.0]

### Added

* Add a toolbar that shows pinned actions and introduce pin controls for action groups.
* Persist/restore webview UI state via globalState (pinnedActions, expandedGroups, showActions).
* Add setting to enable/disable auto pull of docker image when managing container.

### Changed

* Expand container/Docker status handling (welcome view when docker not running, image-outdated check + UI/status bar updates).
* Improve docker-compose.yml file detection.
* Remove footer info (redundant with selectors showing app, target, variant).

### Fixed

* Fixed debug mode for Rust apps (now uses `--features debug`)
* Fix test detection for apps with relative paths in requirements.txt (e.g. app-misc)
* Fix persistence of 'All' target selection (it is now saved and restored when going from one app to another.)
* Fix container status bar item display and behavior

## [2.0.0]

### Changed

* Refactor UI to use a Webview (Svelte) instead of a Treeview.

## [1.4.0]

### Changed

* use_case selection is flattened alongside device and variant selection
* Change C build [full] option (now implemented as clean + incremental build)
* Auto container restart now does not automatically pull the docker image

### Fixed

* Fixed docker container status when VSCode connects to already running image at startup

## [1.3.2]

### Changed

* "Run with emulator" now respects build_directory path

### Fixed

* Fix "update container" task not being properly executed at extension activation.

## [1.3.1]

### Changed

* Run docker containers as non-root user

## [1.3.0]

### Added

* Add two new targets (apex).

## [1.2.0]

### Changed

* Execute build command using the use-case name instead of list of flags (from the manifest)
* Improve Build command display in UI, indicating `[Full|Incremental]` directly on the line

### Fixed

* Improve the startup

## [1.1.0]

### Added

* Add clean 'target' entry to only remove build files for the selected target.

### Changed

* Separate Build Incremental for Rust for clarity
* Update guideline enforcer to run scan-build on selected target only, or All in loop
* Update packages used by the extension.

### Fixed

* Fix #69: wrong detection of the SDK (lowercase vs uppercase)
* Fix #71: obsolete udev rules
* Robustify docker-compose analyze, using the app current path

## [1.0.0]

### Added

* Add support for `docker-compose.yml`.

### Changed

* Integrate new Debian based app-dev-tools docker image.

## [0.9.3]

### Fixed

* Fix `getAppTestsList` creating `root` owned files
* Fix `SCP_PRIVKEY` read at command execution instead of extension init
* Fix test suite bad `glob` api

## [0.9.2]

### Fixed

* Fix extension dependencies (again)

## [0.9.1]

### Fixed

* Fix extension dependencies

## [0.9.0]

### Added

* Add new functional tests selection menu, with refresh buttons.

### Changed

* Optimize task generation by factorizing some loops.
* Update packages used by the extension.

## [0.8.0]

### Added

* Add new setting to Open Terminal as `root` (enabled by default).
* Add item to run the `Guideline Enforcer`, with possibility to run a single check or all (by default)
* Add `xhost+` command when updating the container, to ensure compatibility with Ubuntu 24.04

### Changed

* Update the message for NanoX unsupported device operations

### Fixed

* Fix menu selection (device, variant...) to not select the 1st item as soon as the menu is displayed
* Fix `BOLOS_SDK` variable when entering the container

## [0.7.2]

### Added

* Added `dockerRunArgs` setting.

## [0.7.1]

### Fixed

* Fix regression on AppName detection on Windows platform
* Fix Env variable in Deploy workflow

## [0.7.0]

### Changed

* Update `webpack` and `electron` versions and dependencies
* Update `KeepTerminal` to also include `Load app on device` and `Delete app from device`

### Added

* Start `Update Container` task in background
* 1st CI workflows to perform:
  * Spelling check
  * Build / Lint / Test (Fix _Add CI with some checks and publishing mechanism_ [#10](https://github.com/LedgerHQ/ledger-vscode-extension/issues/10))
  * Deploy (when a new tag is pushed)
* Export the chosen device when opening the terminal (Fix _Export currently chosen device when opening the terminal_ [#15](https://github.com/LedgerHQ/ledger-vscode-extension/issues/15))
* Add function to properly retrieve the `APPNAME`, using `make listinfo` (Fix Improve App detection [#40](https://github.com/LedgerHQ/ledger-vscode-extension/issues/40))
* Add _build use case_ feature, allowing to build selecting a use case defined in the manifest
  (Fix _Add an easy way to build with flags_ [#14](https://github.com/LedgerHQ/ledger-vscode-extension/issues/14))
* Add _build variant_ feature, allowing to build a specific **variant**
  (Fix _Add an easy way to build with flags_ [#14](https://github.com/LedgerHQ/ledger-vscode-extension/issues/14))
* Save the selected target device in settings (Fix _Memorize target device when VS Code is quit_ [#39](https://github.com/LedgerHQ/ledger-vscode-extension/issues/39))

## [0.6.1]

### Fixed

* Fix macOS venv creation for device operation tasks.

## [0.6.0]

### Added

* Flex device support.

### Fixed

* Fix wording case for "Update container" task.

## [0.5.2]

### Fixed

* Fix plugin support on Windows : clone and build of test dependencies were not working properly.

## [0.5.1]

### Fixed

* Fix bugs introduced in 0.5.0 :
  * "dependsOn" task execution string was missing when generating tasks.
  * When one app detection failed, it prevented any app in the workspace to be detected afterwards.
  * Extension update was not triggered properly when selecting app through the quick pick menu.

## [0.5.0]

### Added

* New setting to allow / deny device operations on Nano X (denied by default).
* Support parsing of `test.dependencies` fields from the [app manifest specification](https://github.com/LedgerHQ/ledgered/blob/master/doc/utils/manifest.md).
  Speed up the setup for running functional tests by automating the clone/build of tests dependencies when needed.
* Add button to rebuild test dependencies (if any) in treeview.

### Changed

* Refactor of `appSelected.ts` for better maintainability.

### Fixed

* Replace TOML parsing package (previous one couldn't parse 1.0.0 TOML)
* Update Udev rules for sideloading following hidapi python package update.
  Display warning message when rules need to be updated.
* Wording in some tree view items.

## [0.4.0]

### Added

* Add "select all targets" command with a button in the main tree view.

### Changed

* Replace `.png` icons with `vscode.ThemeIcon` icons.

### Fixed

* Fix app sideload task requirements installation on macOS.

## [0.3.4]

### Fixed

* Fix section titles in README.

## [0.3.3]

### Changed

* Fix logo link in README.

## [0.3.2]

### Changed

* Update README + displayed extension name.

## [0.3.1]

### Changed

* Clean debug logs

## [0.3.0]

### Added

* Support for new manifest (keep support of legacy Rust manifest and Makefile only C apps)

### Changed

* Refactor code of TargetSelector, make it a real class.
* Rename tree view elements.

### Fixed

* Fix target name bug for Rust apps.

## [0.2.1]

### Added

* Add command in group `Functional Tests` to run tests with option `--golden_run`.
* Add setting parameter to use the host's `SCP_PRIVKEY` environment variable when loading/deleting app on device.
* Add setting parameter to set the default device.

## [0.2.0]

### Added

* Add support for Rust apps (no sideloading yet).
* Add welcome view when no app folder is detected in the workspace.
* Dynamic tasks list : disable functional tests tasks when no `conftest.py` file is found
  or if task is not defined for app language.

### Fixed

* Fix various display bugs.

## [0.1.6]

### Added

    - Add setting parameter allowing to automatically close the terminal Window when the Container Update is successful.
    - Add setting parameter to set the max number of allowed Container Update retries.

### Fixed

    - Infinite loops when the Container Update fails.

## [0.1.5]

### Added

    - Add 'delete app from device' feature.
    - Do a 'git submodule update --init --recursive' before the build tasks.

## [0.1.4]

### Fixed

    - Remove unfinished 'delete app from device' feature.

## [0.1.3]

### Fixed

    - Fix infinite container spawning loop bug on Windows (for real this time).

## [0.1.2]

### Added

    - Better tooltips for sidebar items.
    - New command to add additional test dependencies in app docker container.

### Fixed

    - Fix infinite container spawning loop bug.

## [0.1.1]

### Added

    - Add icons to side bar root items.
    - Add auto run of docker containers.

## [0.1.0]

### Changed

    - Code refactoring.

### Added

    - New tasks :
      - Run app in Speculos,
      - Kill Speculos,
      - On device functional tests,
      - Device quick onboarding.

## [0.0.6]

### Fixed

    - Fixes app detection for Windows.

## [0.0.5] - 2023-07-05

### Added

    - Add multi-folder workspace support. User can now choose which app to build from a quickpick menu.

## [0.0.4] - 2023-07-04

### Added

    - Adds container terminal task to side bar items.

## [0.0.3] - 2023-07-04

### Fixed

    - Fixes workspace path in docker run task for Windows.

## [0.0.2] - 2023-07-04

### Added

    - Added icon for extension.

## [0.0.1] - 2023-07-04

    - Initial release.
