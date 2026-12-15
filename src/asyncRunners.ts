// Helpers that control when asynchronous tasks run (no vscode dependency, so they can be unit tested).

// Run `run` one call at a time. A call made during a run does not start a second run: it asks for one more
// run when the current run ends, with the arguments of the latest call. Several calls during a run give one
// rerun only. `run` gets `firstRun` true for the first run of a series, and can ask for a rerun by returning
// true. An error of `run` goes to `onError` and does not stop the series.
export function serialized<A extends unknown[]>(
  run: (firstRun: boolean, ...args: A) => Promise<boolean | void>,
  onError: (error: unknown, ...args: A) => void,
): (...args: A) => Promise<void> {
  let running = false;
  let rerun = false;
  let lastArgs: A;
  return async (...args: A) => {
    lastArgs = args;
    if (running) {
      rerun = true;
      return;
    }
    running = true;
    try {
      let firstRun = true;
      do {
        rerun = false;
        try {
          if (await run(firstRun, ...lastArgs)) {
            rerun = true;
          }
        }
        catch (error) {
          onError(error, ...lastArgs);
        }
        firstRun = false;
      } while (rerun);
    }
    finally {
      running = false;
    }
  };
}
