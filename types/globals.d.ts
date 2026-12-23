// What CoreLab's scripts share through globals (see index.html for the order they load in).

/** js/cmd/jqwasm.js: the real jq (Rust → WebAssembly). */
interface JqWasm {
  readonly FLAG: Record<"r" | "c" | "S" | "j" | "n" | "e" | "tab" | "s", number>;
  readonly ready: boolean;
  use(bytes: BufferSource): void;
  start(): Promise<void> | null;
  run(
    filter: string,
    input: string,
    args: Record<string, unknown> | null,
    flags: number,
    indent: number,
  ): { out: string; err: string; code: number; stopped?: undefined } | { stopped: true };
}

/** The namespace every script adds to. Typed members are checked; the rest is still open. */
interface CoreLab {
  /** Translate a Japanese screen text into the chosen language; {0}, {1}... are filled from args. */
  t(ja: string, ...args: unknown[]): string;
  jqWasm: JqWasm;
  [name: string]: any;
}

declare var IG: CoreLab;
interface Window {
  /** js/survey/survey.js and survey-data.js, loaded when #/survey is opened. */
  Survey: any;
  SURVEY: any;
}
/** Node's Buffer, when js/core and js/cmd run under tests/. */
declare var Buffer: any;
