/**
 * What a target cannot bind is written as the token's value in the modes the layer stands in: its own pins over those of
 * what holds it, of the component an instance shows, and of what holds the slot it fills. The report names those modes.
 */

import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { LOAD_DOCUMENT } from '../../main/handlers/loadDocument.js';
import { resetState } from '../../main/runtimeState.js';
import { main } from '../../cli/main.js';
import { startFakeFigcraft } from '../support/fakeFigcraft.js';
import { createFigmaMock, useFigmaMock } from '../support/figmaMock.js';
import { oneFile } from '../support/oneFile.js';
import { resolve } from '../../main/components/resolve.js';
import type { Desired, Layer } from '../../shared/components/index.js';
import { byAddress, planned, runFile, walk } from './support.js';

type Node = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const px = (value: number) => ({ value, unit: 'px' });
const dim = (value: unknown) => ({ $type: 'dimension', $value: value });
const num = (value: unknown) => ({ $type: 'number', $value: value });
const ink = (alpha: number) => ({ $type: 'color', $value: { colorSpace: 'srgb', components: [0, 0, 1], alpha } });
const stroke = (...lengths: number[]) => ({ $type: 'strokeStyle', $value: { dashArray: lengths.map(px), lineCap: 'butt' } });
const fade = (position: number) => ({
  $type: 'gradient',
  $value: [
    { color: '{solid}', position: 0 },
    { color: '{solid}', position },
  ],
});
const drop = (blur: number) => ({
  $type: 'shadow',
  $value: { color: '{solid}', offsetX: px(0), offsetY: px(1), blur: px(blur), spread: px(0) },
});

const DOCUMENT = {
  version: '2025-11-01',
  name: 'Core',
  sets: {
    base: {
      sources: [
        {
          solid: ink(1),
          veil: ink(0.5),
          at: { x: dim(px(10)), y: dim(px(1)), sum: dim('calc({at.x} + {at.y})'), wrong: num(3) },
          smooth: num(0.2),
          lines: num(2),
          leading: num(1.5),
          tracking: { $type: 'letterSpacing', $value: { value: 0.1, unit: 'em' } },
          dash: stroke(4, 2),
          fade: fade(1),
          drop: drop(3),
          ui: {
            $extensions: { 'com.toghen': { css: { parts: { tone: { error: '.error' } } } } },
            chip: { x: dim(px(5)), error: { x: dim(px(70)) } },
            tag: { x: dim('{ui.chip.x}') },
          },
        },
      ],
    },
  },
  modifiers: {
    theme: {
      default: 'light',
      contexts: {
        light: [],
        dark: [
          {
            veil: ink(0.25),
            at: { y: dim(px(2)) },
            smooth: num(0.6),
            dash: stroke(8, 6),
            fade: fade(0.5),
            drop: drop(9),
          },
        ],
      },
    },
    density: {
      default: 'cozy',
      contexts: {
        cozy: [],
        compact: [
          {
            at: { x: dim(px(30)) },
            lines: num(4),
            leading: num(1.2),
            tracking: { $type: 'letterSpacing', $value: { value: 0.2, unit: 'em' } },
          },
        ],
      },
    },
  },
  resolutionOrder: [{ $ref: '#/sets/base' }, { $ref: '#/modifiers/theme' }, { $ref: '#/modifiers/density' }],
};

const blue = (a: number) => ({ r: 0, g: 0, b: 1, a });
const mockOf = () =>
  createFigmaMock()
    .withCollection('Core', ['default'])
    .withCollection('theme', ['light', 'dark'])
    .withCollection('density', ['cozy', 'compact'])
    .withCollection('tone', ['rest', 'error'])
    .withVariable('Core', 'solid', 'COLOR', { default: blue(1) })
    .withVariable('theme', 'veil', 'COLOR', { light: blue(0.5), dark: blue(0.25) });

const LAYERS = `
        FRAME Box x="{at.x}" y="{at.sum}" cornerSmoothing="{smooth}" {
            fills "{veil}"
            strokes "{fade}"
            effects "{drop}"
            dashPattern "{dash}"
            layoutGrids { GRID sectionSize=(literal)8 color="{veil}"; }
        }
        TEXT Text characters="Go" lineHeight="{leading}" letterSpacing="{tracking}" maxLines="{lines}" textTruncation=ENDING`;
const page = (inside: string): string => `artboard Board\nFRAME Board {\n${inside}\n}\n`;
const held = (modes: string): string => page(`FRAME Holder {\n        ${modes && `modes ${modes}`}\n${LAYERS}\n    }`);

const start = async () => {
  const mock = mockOf().install();
  await LOAD_DOCUMENT(oneFile(JSON.stringify(DOCUMENT), 'core.resolver.json'));
  const run = (text: string, options = {}) => runFile(mock, text, options, 'board.artboard.kdl');
  const component = (text: string) => runFile(mock, text, {}, 'part.component.kdl');
  const layers = (id: string | undefined): Map<string, Node> => byAddress(mock.node(id!) as Node);
  return { mock, run, component, layers };
};

/** Every value written in place on the layers of `LAYERS`. */
const valuesOf = (layers: Map<string, Node>) => {
  const [box, text] = [layers.get('Box'), layers.get('Text')];
  return {
    at: [box.x, box.y],
    smooth: box.cornerSmoothing,
    alpha: box.fills[0].opacity,
    stop: box.strokes[0].gradientStops[1].position,
    blur: box.effects[0].radius,
    dash: box.dashPattern,
    grid: box.layoutGrids[0].color.a,
    text: [text.lineHeight.value, text.letterSpacing.value, text.maxLines].map((value) => Math.round(value * 100) / 100),
  };
};
const REST = { at: [10, 11], smooth: 0.2, alpha: 0.5, stop: 1, blur: 3, dash: [4, 2], grid: 0.5, text: [150, 10, 2] };
const DARK = { ...REST, at: [10, 12], smooth: 0.6, alpha: 0.25, stop: 0.5, blur: 9, dash: [8, 6], grid: 0.25 };

describe('a value written in place, in the modes its layer stands in', () => {
  useFigmaMock();
  beforeEach(() => resetState());

  it('is what it was on a layer that stands in none', async () => {
    const { run, layers } = await start();
    const report = await run(held(''));
    assert.deepEqual(valuesOf(layers(report.setId)), REST);
    assert.equal(report.warnings.length, 11);
    for (const line of report.warnings) assert.match(line, / is written as its value in "light\/cozy"; it will not follow/);
  });

  it('is the document’s in one mode pinned, and in two together, each named', async () => {
    const { run, layers } = await start();
    const dark = await run(held('theme=dark'));
    assert.deepEqual(valuesOf(layers(dark.setId)), DARK);
    for (const line of dark.warnings) assert.match(line, / is written as its value in theme=dark; it will not follow/);

    const text = held('density=compact theme=dark');
    const plan = await run(text, { dryRun: true });
    const both = await run(text);
    assert.deepEqual(valuesOf(layers(both.setId)), { ...DARK, at: [30, 32], text: [120, 20, 4] });
    assert.deepEqual(both.warnings, plan.warnings);
    for (const line of both.warnings) assert.match(line, / is written as its value in theme=dark density=compact; it will not follow/);
    assert.deepEqual(planned(await run(text)), []);
  });

  it('is read in the layer’s own pins over those around it', async () => {
    const { run, layers } = await start();
    const { setId } = await run(
      page(
        'FRAME Out {\n modes theme=dark density=compact\n FRAME In y="{at.sum}" {\n modes theme=light\n }\n FRAME Same y="{at.sum}"\n }\n FRAME Free y="{at.sum}"',
      ),
    );
    assert.deepEqual(
      ['In', 'Same', 'Free'].map((name) => layers(setId).get(name).y),
      [31, 32, 11],
    );
  });

  it('is read in the pins of a member, of an instance’s variant, and of what holds the slot a layer fills', async () => {
    const { mock, run, component, layers } = await start();
    const { setId } = await component(
      'component Den\nproperties {\n    VARIANT Density (modifier)"density"\n}\nFRAME Den {\n    FRAME Dot x="{at.x}"\n}\n',
    );
    const members = (mock.node(setId!) as Node).children.map((member: Node) => [member.name, byAddress(member).get('Dot').x]);
    assert.deepEqual(members, [
      ['Density=cozy', 10],
      ['Density=compact', 30],
    ]);
    await component(
      'component Night\nproperties {\n    SLOT Body\n}\nFRAME Night {\n    modes theme=dark\n    FRAME In {\n        modes density=compact\n        SLOT Body layoutMode=VERTICAL\n    }\n}\n',
    );
    const board = await run(
      page(
        `INSTANCE Usual component=Den x="{at.x}"
    INSTANCE Other component=Den x="{at.x}" { set Density=compact; }
    INSTANCE Own component=Den x="{at.x}" { set Density=compact; modes density=cozy; }
    INSTANCE Night component=Night y="{at.sum}" {
        slot Body { FRAME Fill cornerSmoothing="{smooth}" { dashPattern "{dash}"; TEXT Inner characters="Go" lineHeight="{leading}"; }; }
    }`,
      ),
    );
    const at = layers(board.setId);
    assert.deepEqual(
      ['Usual', 'Other', 'Own'].map((name) => at.get(name).x),
      [10, 30, 10],
    );
    assert.equal(at.get('Night').y, 12, 'the pin inside it is not the instance’s own');
    assert.equal(at.get('Fill').cornerSmoothing, 0.6);
    assert.equal(Math.round(at.get('Inner').lineHeight.value), 120);
  });

  it('is the part a folded axis shows, on the token or on what it is a reference to', async () => {
    const { run, layers } = await start();
    const { setId, warnings } = await run(
      page('FRAME Bad {\n modes tone=error\n FRAME Chip x="{ui.chip.x}"\n FRAME Tag x="{ui.tag.x}"\n }\n FRAME Rest x="{ui.tag.x}"'),
    );
    assert.deepEqual(
      ['Chip', 'Tag', 'Rest'].map((name) => layers(setId).get(name).x),
      [70, 70, 5],
    );
    assert.match(warnings.join('\n'), /"x" of "Board\/Tag": the token is written as its value in tone=error;/);
  });

  it('is what the variable of a folded token shows there, with two axes pinned', async () => {
    const document = structuredClone(DOCUMENT) as Node;
    document.sets.base.sources[0].ui = {
      $extensions: { 'com.toghen': { css: { parts: { tone: { error: '.error' }, state: { hover: ':hover' } } } } },
      chip: { x: dim(px(5)), error: { x: dim(px(70)) }, hover: { x: dim(px(80)) } },
      // A part that is only its rest again, beside a part of what the rest is and with none; one of another type; one named.
      tag: { x: dim('{ui.chip.x}'), error: { x: dim('{ui.tag.x}') } },
      top: { x: dim('{ui.chip.x}'), hover: { x: dim('{ui.top.x}') } },
      mid: { x: dim('{ui.wee.x}'), hover: { x: dim('{ui.mid.x}') } },
      wee: { x: dim(px(2)), error: { x: dim(px(22)) } },
      dot: { x: dim(px(6)), error: { x: ink(1) } },
      rod: { x: dim(px(3)), hover: { x: dim(px(9)) } },
      pin: { x: dim(px(4)), hover: { x: dim(px(44)) } },
      nib: { x: dim('{ui.rod.hover.x}') },
      cap: { x: dim('{ui.lid.hover.x}') },
      lid: { x: dim(px(1)), hover: { x: dim('{ui.pin.x}') } },
    };
    mockOf().withCollection('state', ['rest', 'hover']).install();
    await LOAD_DOCUMENT(oneFile(JSON.stringify(document), 'core.resolver.json'));
    for (const [path, modes, value] of [
      ['ui.chip.x', { tone: 'error', state: 'hover' }, 80],
      ['ui.chip.x', { tone: 'error', state: 'rest' }, 70],
      ['ui.tag.x', { tone: 'error' }, 5],
      ['ui.top.x', { tone: 'error' }, 70],
      ['ui.mid.x', { tone: 'error', state: 'hover' }, 22],
      ['ui.dot.x', { tone: 'error' }, 6],
      ['ui.nib.x', { state: 'hover' }, 9],
      ['ui.cap.x', { state: 'hover' }, 4],
    ] as const) {
      const tree = { kind: 'FRAME', address: 'A', fields: { x: { kind: 'token', path }, modes }, children: [] } as unknown as Layer;
      const desired = { component: { name: 'B', properties: [] }, members: [{ name: 'B', combination: {}, tree }] } as unknown as Desired;
      const resolved = await resolve(desired, { dryRun: true });
      assert.deepEqual([resolved.at(tree).valueOf(path)?.value, resolved.numberOf(path, modes)], [value, value], path);
    }
  });

  it('is said to be the default’s where a dry run cannot know the modes', async () => {
    const { run } = await start();
    const board = page('INSTANCE I component=Coming x="{at.x}"');
    const { warnings } = await run(board, {
      dryRun: true,
      pending: { variables: [], textStyles: [], effectStyles: [], components: ['Coming'] },
    });
    assert.deepEqual(warnings, [
      `"x" of "Board/I": the token is written as its value in "light/cozy", since the modes of what holds it are not known here; it will not follow the token until the next run`,
    ]);
  });

  it('is refused, naming the mode, where only a pinned mode gives none, and not where only the default does', async () => {
    const document = structuredClone(DOCUMENT) as Node;
    document.modifiers.theme.contexts.dark[0].at.y = dim('{at.x} {at.x}');
    document.sets.base.sources[0].smooth = dim('{at.x} {at.x}');
    const mock = mockOf().install();
    mock.collection('theme')!.addMode('gone');
    await LOAD_DOCUMENT(oneFile(JSON.stringify(document), 'core.resolver.json'));
    const run = (text: string) => runFile(mock, text, {}, 'board.artboard.kdl');
    const frame = (modes: string, field: string) => page(`FRAME A ${field} {\n ${modes && `modes ${modes}`}\n }`);
    await run(frame('', 'y="{at.y}"'));
    await assert.rejects(run(frame('theme=dark', 'y="{at.y}"')), /token \{at\.y\} \(line 3\) on "y" .* in theme=dark/);
    await assert.rejects(run(frame('', 'cornerSmoothing="{smooth}"')), /token \{smooth\} \(line 3\) on "cornerSmoothing" /);
    await run(frame('theme=dark', 'cornerSmoothing="{smooth}"'));
    // A mode the file still has and the document no longer does.
    await assert.rejects(run(frame('theme=gone', 'y="{at.y}"')), /on "y" .*, and the loaded design system has no theme=gone$/m);
    await run(frame('theme=gone', 'y="{at.x}"'));
  });

  it('is refused once, with no mode named, where the defaults have the same fault', async () => {
    const { run } = await start();
    for (const [field, why] of [
      ['y="{nope}"', /^token \{nope\} \(line \d\) on "y" is written .* the loaded design system has no such token$/],
      ['y="{veil}"', /^token \{veil\} \(line \d\) on "y" is written .*; it is a color, and "y" takes a dimension$/],
    ] as const)
      for (const last of ['', `\n FRAME C ${field}`])
        await assert.rejects(
          run(page(`FRAME A ${field} {\n modes theme=dark\n FRAME B ${field} {\n modes density=compact\n }\n }${last}`)),
          (error: Error) => {
            const lines = error.message.split('\n').slice(1);
            assert.equal(lines.length, 1, error.message);
            assert.match(lines[0].replace(/^\s*- /, ''), why);
            return true;
          },
        );
  });
});

describe('a set built with the values at the defaults', () => {
  useFigmaMock();
  beforeEach(() => resetState());

  const text = held('theme=dark');
  const strip = (node: Node): void => {
    const stamp = JSON.parse(node.getSharedPluginData('toghen', 'stamp'));
    for (const variables of Object.values(stamp.bound ?? {}) as Node[]) for (const variable of variables) delete variable.alpha;
    node.setSharedPluginData('toghen', 'stamp', JSON.stringify(stamp));
  };
  /** The board as 0.3.2 left it: the alpha at the defaults, and nothing recorded of it. */
  const older = async () => {
    const file = await start();
    const { setId } = await file.run(text);
    const box = file.layers(setId).get('Box');
    box.fills = box.fills.map((paint: Node) => ({ ...paint, opacity: 0.5 }));
    for (const node of walk(file.mock.node(setId!) as Node)) if (node.getSharedPluginData('toghen', 'stamp')) strip(node);
    return { ...file, box };
  };
  const opacity = (box: Node, now?: number): number => {
    if (now !== undefined) box.fills = box.fills.map((paint: Node) => ({ ...paint, opacity: now }));
    return box.fills[0].opacity;
  };

  it('has its alpha corrected once, in Figma, and the next run writes nothing', async () => {
    const { run, box } = await older();
    assert.deepEqual(planned(await run(text, { dryRun: true })), ['PATCH_LAYER Box']);
    const report = await run(text);
    assert.equal(opacity(box), 0.25);
    assert.deepEqual(report.warnings, [
      `"fills" of "Board/Box": the colour's alpha is written as its value in theme=dark; it will not follow the token until the next run`,
    ]);
    assert.deepEqual(planned(await run(text)), []);
  });

  it('keeps an opacity changed by hand, before the correction and after, and says nothing of it', async () => {
    const { run, box } = await older();
    opacity(box, 0.75);
    for (const hand of [0.75, 0.5]) {
      if (hand === 0.5) {
        opacity(box, 0.5);
        await run(text);
        assert.equal(opacity(box), 0.25);
        // The very opacity 0.3.2 wrote, now a person's.
        opacity(box, 0.5);
      }
      const report = await run(text);
      assert.deepEqual([planned(report), report.notes, report.warnings], [[], [], []]);
      assert.equal(opacity(box), hand);
    }
  });

  it('leaves a paint a person bound to another colour, beside an alpha at the defaults', async () => {
    const { mock, run, box } = await older();
    const other = mock.variable('Core', 'solid')!;
    box.fills = box.fills.map((paint: Node) => ({ ...paint, boundVariables: { color: { type: 'VARIABLE_ALIAS', id: other.id } } }));
    const report = await run(text);
    assert.deepEqual(planned(report), []);
    assert.match(report.notes.join(), /"fills" was changed in Figma since Toghen wrote it, and was left as it is/);
    assert.deepEqual([opacity(box), box.fills[0].boundVariables.color.id], [0.5, other.id]);
  });

  it('follows the modes the layer stands in when the file changes them', async () => {
    const { run, layers } = await start();
    const { setId } = await run(text);
    const box = layers(setId).get('Box');
    await run(held('theme=light'));
    assert.equal(opacity(box), 0.5);
    await run(text);
    assert.equal(opacity(box), 0.25);
  });

  it('is read again under skipUnchanged when the component an instance shows pins another mode', async () => {
    const { mock, run, component, layers } = await start();
    const night = (mode: string): string => `component Night\nFRAME Night {\n    modes theme=${mode}\n}\n`;
    const board = page('INSTANCE I component=Night y="{at.y}"');
    await component(night('light'));
    const { setId } = await run(board);
    assert.equal((await run(board, { skipUnchanged: true })).unchanged, true);
    await component(night('dark'));
    await run(board, { skipUnchanged: true });
    assert.equal(layers(setId).get('I').y, 2);
    assert.ok(mock);
  });
});

describe('a value written in place in FigCraft', () => {
  it('is the document’s in the modes the layer stands in, and refused where FigCraft would round it there', async () => {
    const document = structuredClone(DOCUMENT) as Node;
    document.modifiers.theme.contexts.dark[0].at.wrong = dim(px(2.125));
    document.sets.base.sources[0].at.wrong = dim(px(3));
    const fake = await startFakeFigcraft();
    const sync = async (board: string): Promise<[number, string]> => {
      const files: Record<string, string> = { 'c.resolver.json': JSON.stringify(document), 'b.artboard.kdl': board };
      let said = '';
      const say = (text: string): void => {
        said += text;
      };
      const code = await main(['sync', ...Object.keys(files), '--figcraft', String(fake.port)], {
        cwd: '/nowhere',
        readFile: (path: string) => files[path.split('/').pop()!],
        stdout: say,
        stderr: say,
        pairingFile: '/nowhere/none',
      });
      return [code, said];
    };
    try {
      const [code, said] = await sync(held('density=compact theme=dark').replace(' textTruncation=ENDING', ''));
      assert.equal(code, 0, said);
      assert.equal(said.match(/is written as its value in theme=dark density=compact/g)?.length, 10, said);
      const box = (fake.tabs[0] as Node).pages[0].children[0].children[0].children[0];
      assert.deepEqual([box.x, box.y, box.cornerSmoothing, box.dashes], [30, 32, 0.6, [8, 6]]);

      const [refused, why] = await sync(page('FRAME A x="{at.wrong}"\n FRAME B x="{at.wrong}" {\n modes theme=dark\n }'));
      assert.equal(refused, 1);
      assert.deepEqual(why.match(/"Board" \w+: .*/g), [
        '"Board" B: x follows {at.wrong}, written as 2.125 in theme=dark, and FigCraft keeps two decimals, so every run would write it again; give the token a value that needs no more (line 4)',
      ]);
    } finally {
      await fake.close();
    }
  });
});
