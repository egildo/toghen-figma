/**
 * What the libraries enabled in the file hold of the variables a first sync would make. A library that is only enabled
 * has left no copy in the file, so nothing local tells of it; a sync of its own tokens would make every one a second
 * time, and a component that uses the library would then find each name twice. See `specs.md`, *A library that already
 * has the variables*.
 */

import { loadLock } from './lockStore.js';

/** An enabled library, as the target lists it. */
export interface EnabledLibrary {
  name: string;
  /** FigCraft's id for it, which the lock keeps too. */
  id?: string;
  /** Its variables, `<collection>/<name>`. */
  variables: string[];
  /** Why it could not be read, or not whole. */
  unread?: string;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Figma's: a collection is read only where its name is one asked for, since each is a request of its own. */
async function inFigma(collections: ReadonlySet<string>): Promise<EnabledLibrary[]> {
  const libraries = new Map<string, EnabledLibrary>();
  for (const { name, key, libraryName } of await figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync()) {
    if (!collections.has(name)) continue;
    const library = libraries.get(libraryName) ?? { name: libraryName, variables: [] };
    libraries.set(libraryName, library);
    try {
      for (const variable of await figma.teamLibrary.getVariablesInLibraryCollectionAsync(key))
        library.variables.push(`${name}/${variable.name}`);
    } catch (error) {
      library.unread = messageOf(error);
    }
  }
  return [...libraries.values()];
}

/** How the enabled libraries are read: Figma's API, or what the command line's FigCraft target gives in its place. */
let read: (collections: ReadonlySet<string>) => Promise<EnabledLibrary[]> = inFigma;
export function readLibrariesWith(next: typeof read | undefined): void {
  read = next ?? inFigma;
}

export interface HeldByLibraries {
  /** Each library that holds any of the variables asked for, with those. */
  holding: { library: string; variables: string[] }[];
  /** Each that could not be read and is not known to hold any: unknown, not absent. No `library` where none could be listed. */
  unread: { library?: string; why: string }[];
}

/**
 * Which enabled libraries hold any of `variables`, each `<collection>/<name>`. One that cannot be read is answered from
 * its lock entry, where the file has one.
 */
export async function heldByLibraries(variables: ReadonlySet<string>, collections: ReadonlySet<string>): Promise<HeldByLibraries> {
  let libraries: EnabledLibrary[];
  try {
    libraries = await read(collections);
  } catch (error) {
    return { holding: [], unread: [{ why: messageOf(error) }] };
  }
  const found: HeldByLibraries = { holding: [], unread: [] };
  const lock = loadLock().libraries;
  for (const { name, id, variables: listed, unread } of libraries) {
    const locked = id !== undefined ? Object.values(lock).find((entry) => entry.id === id) : lock[name];
    const names = unread === undefined ? listed : [...new Set([...listed, ...Object.keys(locked?.variables ?? {})])];
    const held = names.filter((variable) => variables.has(variable));
    if (held.length > 0) found.holding.push({ library: name, variables: held });
    else if (unread !== undefined) found.unread.push({ library: name, why: unread });
  }
  return found;
}
