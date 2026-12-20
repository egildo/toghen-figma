/**
 * A font stack is a fallback in Figma too: a text style takes the first family
 * of the stack that Figma lists with the style asked for, as CSS takes the first
 * the platform has. The generic families are CSS keywords, never in Figma's
 * list, so they are named but not looked up.
 */

const GENERIC_FAMILIES: ReadonlySet<string> = new Set([
  'monospace',
  'serif',
  'sans-serif',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-monospace',
  'ui-sans-serif',
  'ui-serif',
  'ui-rounded',
]);

const keyOf = (family: string, style: string): string => `${family}\u0000${style}`;

/** The fonts Figma lists, as a lookup by family and style. Read once per plan. */
export async function listFonts(): Promise<ReadonlySet<string>> {
  const fonts = await figma.listAvailableFontsAsync();
  return new Set(fonts.map(({ fontName }) => keyOf(fontName.family, fontName.style)));
}

/**
 * The W3C names of a font weight, spelled as `plain` spells a face's style. The first of a weight is the one taken where
 * a family lists two.
 */
const WEIGHTS: Record<string, number> = {
  thin: 100,
  hairline: 100,
  extralight: 200,
  ultralight: 200,
  light: 300,
  regular: 400,
  normal: 400,
  book: 400,
  medium: 500,
  semibold: 600,
  demibold: 600,
  bold: 700,
  extrabold: 800,
  ultrabold: 800,
  black: 900,
  heavy: 900,
  extrablack: 950,
  ultrablack: 950,
};

const plain = (style: string): string => style.toLowerCase().replace(/[\s_-]/g, '');

/** The number of a token's weight, or of an upright face's style name; `undefined` for a name that is neither. */
export const weightOf = (weight: unknown): number | undefined =>
  typeof weight === 'number' ? weight : typeof weight === 'string' ? WEIGHTS[plain(weight)] : undefined;

/** The style of the face `family` lists at `weight`, in the list's own spelling: `SemiBold` in one, `Semi Bold` in another. */
function faceAt(family: string, weight: number, listed: ReadonlySet<string>): string | undefined {
  const styles = [...listed].filter((key) => key.startsWith(keyOf(family, ''))).map((key) => key.slice(family.length + 1));
  for (const name of Object.keys(WEIGHTS)) {
    const style = WEIGHTS[name] === weight ? styles.find((candidate) => plain(candidate) === name) : undefined;
    if (style !== undefined) return style;
  }
  return undefined;
}

export interface FontChoice {
  family: string;
  /** The style asked for, or the family's face at the weight asked for. */
  style: string;
  /** The families before it that were passed over, in stack order. */
  passedOver: string[];
}

/**
 * The first family that is listed with `style`, or nothing when none is. With a `weight`, a family is taken with its
 * face at that weight, else with `style`: the family comes before the weight, as in CSS.
 */
export function chooseFamily(
  stack: readonly string[],
  style: string,
  listed: ReadonlySet<string>,
  weight?: number,
): FontChoice | undefined {
  for (const [at, family] of stack.entries()) {
    if (GENERIC_FAMILIES.has(family.toLowerCase())) continue;
    const face = weight === undefined ? undefined : faceAt(family, weight, listed);
    if (face !== undefined || listed.has(keyOf(family, style))) return { family, style: face ?? style, passedOver: stack.slice(0, at) };
  }
  return undefined;
}

/** `"a"`, `"a" and "b"`, `"a", "b" and "c"`. */
function quoted(names: readonly string[]): string {
  const all = names.map((name) => `"${name}"`);
  return all.length < 2 ? all.join('') : `${all.slice(0, -1).join(', ')} and ${all[all.length - 1]}`;
}

const areNotAvailable = (names: readonly string[]): string => `${quoted(names)} ${names.length === 1 ? 'is' : 'are'} not available`;

/** What a style that fell back to a later family says. */
export function fallbackNote(path: string, choice: FontChoice): string {
  return `"${path}" uses "${choice.family}": ${areNotAvailable(choice.passedOver)} in Figma.`;
}

/** Why a style none of whose families loads is skipped. */
export function noFamilyReason(path: string, stack: readonly string[]): string {
  return `"${path}" has no family Figma can load: ${areNotAvailable(stack)}.`;
}
