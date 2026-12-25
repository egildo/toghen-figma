/** Every type a variable has. A record, so that the compiler says when Figma's typings add or drop one. */
const VARIABLE_TYPE_NAMES: Record<VariableResolvedDataType, true> = {
  BOOLEAN: true,
  COLOR: true,
  EASING: true,
  FLOAT: true,
  STRING: true,
  TIMING: true,
};
export const VARIABLE_TYPES: readonly string[] = Object.keys(VARIABLE_TYPE_NAMES);

/** Every type a layer has, in Figma, FigJam and Slides, kept as `VARIABLE_TYPE_NAMES` is. */
const LAYER_TYPE_NAMES: Record<SceneNode['type'], true> = {
  BOOLEAN_OPERATION: true,
  CODE_BLOCK: true,
  COMPONENT: true,
  COMPONENT_SET: true,
  CONNECTOR: true,
  ELLIPSE: true,
  EMBED: true,
  FRAME: true,
  GROUP: true,
  HIGHLIGHT: true,
  INSTANCE: true,
  INTERACTIVE_SLIDE_ELEMENT: true,
  LINE: true,
  LINK_UNFURL: true,
  MEDIA: true,
  POLYGON: true,
  RECTANGLE: true,
  SECTION: true,
  SHAPE_WITH_TEXT: true,
  SLICE: true,
  SLIDE: true,
  SLIDE_GRID: true,
  SLIDE_ROW: true,
  SLOT: true,
  STAMP: true,
  STAR: true,
  STICKY: true,
  TABLE: true,
  TEXT: true,
  TEXT_PATH: true,
  TRANSFORM_GROUP: true,
  VECTOR: true,
  WASHI_TAPE: true,
  WIDGET: true,
};
export const LAYER_TYPES: readonly string[] = Object.keys(LAYER_TYPE_NAMES);

export interface PropertyConvention {
  id: string;
  pattern: string;
  property: FigmaNodeProperty;
  nodeTypes: NodeType[];
  variableType: VariableResolvedDataType;
  description?: string;
}

export type FigmaNodeProperty =
  | 'paddingLeft'
  | 'paddingRight'
  | 'paddingTop'
  | 'paddingBottom'
  | 'itemSpacing'
  | 'cornerRadius'
  | 'topLeftRadius'
  | 'topRightRadius'
  | 'bottomLeftRadius'
  | 'bottomRightRadius'
  | 'fills[0].color'
  | 'strokes[0].color'
  | 'strokeWeight'
  | 'opacity'
  | 'width'
  | 'height'
  | 'characters'
  | string;
