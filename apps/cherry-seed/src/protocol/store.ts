import { createDemoState } from "./demo-data";
import type { State } from "./types";

// load() always returns a copy the caller may change; save() replaces what is stored.
export interface Store {
  load(): State;
  save(state: State): void;
  reset(): State;
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export class MemoryStore implements Store {
  private state: State;
  private readonly seed: () => State;
  constructor(seed: () => State = () => createDemoState(new Date())) {
    this.seed = seed;
    this.state = seed();
  }
  load(): State {
    return clone(this.state);
  }
  save(state: State): void {
    this.state = clone(state);
  }
  reset(): State {
    this.state = this.seed();
    return this.load();
  }
}
