<script lang="ts" module>
  export interface TestCase {
    id: string;
    name: string;
    selected: boolean;
  }

  interface TestGroup {
    file: string;
    tests: TestCase[];
    collapsed: boolean;
  }
</script>

<script lang="ts">
  import autoAnimate from "@formkit/auto-animate";
  import { fade } from "svelte/transition";
  import Switch from "./Switch.svelte";

  interface Props {
    testCases: TestCase[];
    verboseTests?: boolean;
    parallelTests?: boolean;
    isRefreshing: boolean;
    // No tests list received yet (container still starting): not the same as "no tests found"
    testsPending?: boolean;
    // Swap tests directory of the app, relative to the app root
    swapDir?: string;
    refreshTests: () => void;
    sendSelectedTests: (testCases: TestCase[]) => void;
  }

  let {
    testCases = $bindable([]),
    verboseTests = $bindable(false),
    parallelTests = $bindable(false),
    isRefreshing,
    testsPending = false,
    swapDir,
    refreshTests,
    sendSelectedTests,
  }: Props = $props();

  let searchQuery = $state("");
  let searchOpen = $state(false);
  let searchInput = $state<HTMLInputElement | null>(null);
  let collapsedFiles = $state<Set<string>>(new Set());

  function toggleSearch() {
    searchOpen = !searchOpen;
    if (!searchOpen) searchQuery = "";
    else setTimeout(() => searchInput?.focus(), 0);
  }

  let groups = $derived.by<TestGroup[]>(() => {
    const map = new Map<string, TestCase[]>();
    for (const t of testCases) {
      // Group on the full file path: two folders can have files with the same name.
      const parts = t.id.split("::");
      let file = parts.length > 1 ? parts[0] : "";
      const normSwapDir = swapDir?.replace(/^\.\//, "").replace(/\/$/, "");
      if (normSwapDir && t.id.startsWith(normSwapDir + "/")) file = "[swap] " + file;
      if (!map.has(file)) map.set(file, []);
      map.get(file)!.push(t);
    }
    return Array.from(map.entries()).map(([file, tests]) => ({
      file,
      tests,
      collapsed: collapsedFiles.has(file),
    }));
  });

  let filteredGroups = $derived.by<TestGroup[]>(() => {
    const q = searchQuery.trim().toLowerCase();
    return groups
      .map((g) => ({
        ...g,
        tests: q ? g.tests.filter((t) => t.name.toLowerCase().includes(q)) : g.tests,
      }))
      .filter((g) => g.tests.length > 0);
  });

  let filteredTests = $derived.by<TestCase[]>(() => filteredGroups.flatMap((g) => g.tests));

  function toggleAllTests(select: boolean) {
    testCases.forEach((t) => (t.selected = select));
    sendSelectedTests(testCases);
  }

  function toggleFilteredTests(select: boolean) {
    const ids = new Set(filteredTests.map((t) => t.id));
    testCases.forEach((t) => {
      if (ids.has(t.id)) t.selected = select;
    });
    sendSelectedTests(testCases);
  }

  function getSelectedTestCount(): number {
    return testCases.filter((t) => t.selected).length;
  }

  function onTestChange() {
    sendSelectedTests(testCases);
  }

  function toggleFile(file: string) {
    const next = new Set(collapsedFiles);
    if (next.has(file)) next.delete(file);
    else next.add(file);
    collapsedFiles = next;
  }

  function fileLabel(file: string): string {
    return file || "(root)";
  }

  let allCollapsed = $derived(groups.length > 0 && groups.every((g) => g.collapsed));
  let allSelected = $derived(testCases.length > 0 && testCases.every((t) => t.selected));
  let allFilteredSelected = $derived(
    filteredTests.length > 0 && filteredTests.every((t) => t.selected),
  );

  function toggleCollapseTestsGroups() {
    collapsedFiles = allCollapsed ? new Set() : new Set(groups.map((g) => g.file));
  }
</script>

<div class="test-selector-embedded">
  <div class="test-selector-divider"></div>
  <div class="verbose-toggle-row">
    <span class="verbose-label">
      <i class="codicon codicon-output"></i>
      Verbose output
    </span>
    <Switch bind:checked={verboseTests} aria-label="Verbose output" />
  </div>
  <div
    class="verbose-toggle-row"
    title="Run Tests and Generate Snapshots with pytest-xdist (-n auto). Needs ragger 1.49.0 or later."
  >
    <span class="verbose-label">
      <i class="codicon codicon-run-all"></i>
      Parallel run
    </span>
    <Switch bind:checked={parallelTests} aria-label="Parallel run" />
  </div>
  <div class="test-selector-header-inline">
    <span class="test-selector-title">
      <i class="codicon codicon-list-selection"></i>
      Tests to run
    </span>
    <div class="test-header-actions">
      {#if !isRefreshing && testCases.length > 0}
        <button
          class="icon-button"
          onclick={() => toggleCollapseTestsGroups()}
          title={allCollapsed ? "Expand all" : "Collapse all"}
        >
          {#if allCollapsed}
            <i class="codicon codicon-expand-all"></i>
          {:else}
            <i class="codicon codicon-collapse-all"></i>
          {/if}
        </button>
        <button
          class="icon-button"
          onclick={() => toggleAllTests(!allSelected)}
          title={allSelected ? "Deselect all" : "Select all"}
        >
          <i class="codicon {allSelected ? 'codicon-close-all' : 'codicon-check-all'}"></i>
        </button>
        <button
          class="icon-button {searchOpen ? 'active' : ''}"
          onclick={toggleSearch}
          title="Filter tests"
        >
          <i class="codicon codicon-search"></i>
        </button>
      {/if}
      <button class="icon-button" onclick={refreshTests} title="Refresh test list">
        <i class="codicon codicon-refresh {isRefreshing ? 'spinning' : ''}"></i>
      </button>
      {#if !isRefreshing}
        {#if testsPending}
          <span
            transition:fade={{ duration: 150 }}
            class="test-count-pending"
            title="Waiting for the container">-/-</span
          >
        {:else}
          <span
            transition:fade={{ duration: 150 }}
            class={testCases.length === 0 ? "test-count-no-tests-error" : "test-count"}
            >{getSelectedTestCount()}/{testCases.length}</span
          >
        {/if}
      {/if}
    </div>
  </div>
  <div class="test-search-wrapper" use:autoAnimate>
    {#if searchOpen && !isRefreshing}
      <div class="test-search">
        <div class="search-input-wrapper">
          <input
            type="text"
            class="search-input"
            placeholder="Filter tests..."
            bind:value={searchQuery}
            bind:this={searchInput}
            style:padding-right={searchQuery ? "62px" : "4px"}
          />
          {#if searchQuery}
            <div class="search-input-actions">
              <button
                class="icon-button"
                onclick={() => toggleFilteredTests(!allFilteredSelected)}
                title={allFilteredSelected ? "Deselect filtered" : "Select filtered"}
              >
                <i class="codicon {allFilteredSelected ? 'codicon-dash' : 'codicon-check'}"></i>
              </button>
              <button class="icon-button" onclick={() => (searchQuery = "")} title="Clear filter">
                <i class="codicon codicon-x"></i>
              </button>
            </div>
          {/if}
        </div>
      </div>
    {/if}
  </div>
  <div class="test-list-compact">
    {#each filteredGroups as group (group.file)}
      {#if group.file}
        <button class="file-header" onclick={() => toggleFile(group.file)} title={group.file}>
          <i
            class="codicon {group.collapsed
              ? 'codicon-chevron-right'
              : 'codicon-chevron-down'} collapse-icon"
          ></i>
          <i class="codicon codicon-file file-icon"></i>
          <span class="file-name">{fileLabel(group.file)}</span>
        </button>
      {/if}
      {#if !group.collapsed}
        <div class="file-tests" use:autoAnimate>
          {#each group.tests as test (test.id)}
            <label class="test-item-compact {group.file ? 'indented' : ''}" title={test.id}>
              <input type="checkbox" bind:checked={test.selected} onchange={onTestChange} />
              <span class="test-name">{test.name}</span>
            </label>
          {/each}
        </div>
      {/if}
    {/each}
  </div>
</div>

<style>
  .test-selector-embedded {
    margin-top: 4px;
  }

  .test-selector-divider {
    height: 1px;
    background-color: var(--vscode-panel-border);
    margin: 8px 0;
  }

  .verbose-toggle-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 10px;
    margin-bottom: 4px;
  }

  .verbose-label {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--vscode-foreground);
  }

  .test-selector-header-inline {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 4px 10px;
  }

  .test-header-actions {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .icon-button {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    padding: 0;
    border: none;
    background: none;
    color: var(--vscode-descriptionForeground);
    cursor: pointer;
    border-radius: 3px;
  }

  .icon-button:hover {
    background-color: var(--vscode-list-hoverBackground);
    color: var(--vscode-foreground);
  }

  .icon-button.active {
    color: var(--vscode-foreground);
    background-color: var(--vscode-list-hoverBackground);
  }

  .icon-button .spinning {
    animation: spin 0.8s linear infinite;
  }

  .test-selector-title {
    display: flex;
    align-items: center;
    gap: 4px;
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    text-transform: uppercase;
    letter-spacing: 0.4px;
  }

  .test-count {
    font-size: 10px;
    background-color: var(--vscode-badge-background);
    color: var(--vscode-badge-foreground);
    padding: 1px 5px;
    border-radius: 8px;
  }

  .test-count-pending {
    font-size: 10px;
    background-color: var(--vscode-badge-background);
    color: var(--vscode-badge-foreground);
    opacity: 0.6;
    padding: 1px 5px;
    border-radius: 8px;
  }

  .test-count-no-tests-error {
    font-size: 10px;
    background-color: var(--vscode-errorForeground);
    color: var(--vscode-editor-background);
    padding: 1px 5px;
    border-radius: 8px;
  }

  .test-search {
    padding: 4px 10px;
  }

  .search-input-wrapper {
    position: relative;
    display: flex;
    align-items: center;
  }

  .search-input {
    width: 100%;
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border, transparent);
    border-radius: 2px;
    padding: 2px 4px;
    font-size: 11px;
    outline: none;
    box-sizing: border-box;
  }

  .search-input-actions {
    position: absolute;
    right: 2px;
    top: 50%;
    transform: translateY(-50%);
    display: flex;
    align-items: center;
    gap: 2px;
  }

  .search-input:focus {
    border-color: var(--vscode-focusBorder);
  }

  .search-input::placeholder {
    color: var(--vscode-input-placeholderForeground);
  }

  .test-list-compact {
    display: flex;
    flex-direction: column;
    max-height: 250px;
    overflow-y: auto;
    padding: 0 4px;
  }

  .file-header {
    display: flex;
    align-items: center;
    gap: 4px;
    width: 100%;
    padding: 3px 6px;
    border: none;
    background: none;
    color: var(--vscode-descriptionForeground);
    cursor: pointer;
    border-radius: 2px;
    font-size: 11px;
    text-align: left;
  }

  .file-header:hover {
    background-color: var(--vscode-list-hoverBackground);
    color: var(--vscode-foreground);
  }

  .collapse-icon {
    font-size: 10px;
    flex-shrink: 0;
  }

  .file-icon {
    font-size: 11px;
    flex-shrink: 0;
  }

  .file-name {
    font-family: var(--vscode-editor-font-family);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .file-tests {
    display: flex;
    flex-direction: column;
  }

  .test-item-compact {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 3px 6px;
    border-radius: 2px;
    cursor: pointer;
    font-size: 11px;
  }

  .test-item-compact.indented {
    padding-left: 22px;
  }

  .test-item-compact:hover {
    background-color: var(--vscode-list-hoverBackground);
  }

  .test-item-compact input[type="checkbox"] {
    width: 12px;
    height: 12px;
    accent-color: var(--vscode-focusBorder);
    flex-shrink: 0;
  }

  .test-name {
    font-family: var(--vscode-editor-font-family);
    color: var(--vscode-foreground);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
