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

// Coalesce the runs of a task by key. A call made while a run for the same key is in progress waits for
// that run, unless the call needs a full run (`full` true) and the running one is not full: then a new run
// starts after the running one. Runs of different keys are independent.
export function coalescedByKey<T>(): (key: string, full: boolean, run: () => Promise<T>) => Promise<T> {
  const inFlight = new Map<string, { promise: Promise<T>; full: boolean }>();
  return (key, full, run) => {
    const current = inFlight.get(key);
    if (current && (current.full || !full)) {
      return current.promise;
    }
    const promise: Promise<T> = (current ? current.promise.then(() => {}, () => {}) : Promise.resolve())
      .then(() => run())
      .finally(() => {
        if (inFlight.get(key)?.promise === promise) {
          inFlight.delete(key);
        }
      });
    inFlight.set(key, { promise, full });
    return promise;
  };
}
