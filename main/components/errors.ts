/**
 * The one way the component engine stops.
 *
 * A plugin's writes are not rolled back when it throws, so what the engine can
 * foresee, such as a name that does not resolve or a set that must not be touched,
 * is thrown before its first write, with every reason at once so one run is enough
 * to fix a file.
 */
export class ComponentRunError extends Error {
  readonly problems: string[];

  constructor(headline: string, problems: string[]) {
    super(`${headline}\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
    this.name = 'ComponentRunError';
    this.problems = problems;
  }
}
