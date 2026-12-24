export interface TokenTypeRoute {
  target: 'variable' | 'style' | 'skip';
  variableType?: VariableResolvedDataType;
  styleType?: 'TEXT' | 'EFFECT' | 'PAINT';
}

export type TokenTypeConversionMap = Record<string, TokenTypeRoute>;

/** What Figma holds each `$type` as. */
export const defaultTokenTypeMap: TokenTypeConversionMap = {
  color: { target: 'variable', variableType: 'COLOR' },
  dimension: { target: 'variable', variableType: 'FLOAT' },
  letterSpacing: { target: 'variable', variableType: 'FLOAT' },
  number: { target: 'variable', variableType: 'FLOAT' },
  fontFamily: { target: 'variable', variableType: 'STRING' },
  fontWeight: { target: 'variable', variableType: 'FLOAT' },
  string: { target: 'variable', variableType: 'STRING' },
  boolean: { target: 'variable', variableType: 'BOOLEAN' },
  duration: { target: 'variable', variableType: 'TIMING' },
  cubicBezier: { target: 'variable', variableType: 'EASING' },
  typography: { target: 'style', styleType: 'TEXT' },
  shadow: { target: 'style', styleType: 'EFFECT' },
  gradient: { target: 'style', styleType: 'PAINT' },
};

/** What FigCraft holds each `$type` as, from 0.21.0: a duration is a number there, in milliseconds. */
export const figcraftTokenTypeMap: TokenTypeConversionMap = {
  ...defaultTokenTypeMap,
  duration: { target: 'variable', variableType: 'FLOAT' },
};

const { cubicBezier: _, ...withoutEasings } = figcraftTokenTypeMap;
/** FigCraft before 0.21.0, which has no easing variables. */
export const figcraftTokenTypeMapBefore021: TokenTypeConversionMap = withoutEasings;
