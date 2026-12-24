/**
 * The command line's connections end, rather than wait for an answer that cannot come: a plugin window another one
 * replaced, FigCraft's control socket after it closed, and a headless `figcraft-cli mcp` that never answers or writes
 * something that is not MCP on its standard output. And what reaches the bridge from anything but the plugin neither
 * stops a run nor keeps it from ending. Synthetic stand-ins only.
 */

import { after, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { connect as connectSocket, createServer, type Server, type Socket } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { REFUSED, REPLACED, serve } from '../cli/bridge.js';
import { connect, HEADLESS_WAITS, headless, tokenFile } from '../cli/figcraft.js';
import type { Command, Response } from '../shared/protocol.js';

const folder = mkdtempSync(join(tmpdir(), 'toghen-connections-'));
after(() => rmSync(folder, { recursive: true, force: true }));
// A folder with no token file in it: the person's own is never looked in.
process.env.FIGCRAFT_CONTROL_DIR = folder;
delete process.env.FIGCRAFT_CONTROL_TOKEN;

/**
 * A stand-in for `figcraft-cli`, written as an executable script: `body` runs as `figcraft-cli mcp` would. One that fails
 * sets `process.exitCode`: on a loaded machine, `process.exit` right after a write crashes Node 24.7 (SIGSEGV) now and then.
 */
function cliScript(name: string, body: string): string {
  const path = join(folder, name);
  writeFileSync(path, `#!/usr/bin/env node\n${body}\n`, { mode: 0o755 });
  return path;
}

/** Answers `initialize` as figcraft-cli 0.20.0 does, and every other request with `then`, when given. */
const answering = (then = '') => `
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  for (const line of chunk.split('\\n').filter(Boolean)) {
    const { id, method } = JSON.parse(line);
    if (method === 'initialize')
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { serverInfo: { name: 'figcraft', version: '0.20.0' } } }) + '\\n');
    ${then}
  }
});`;

/** A socket that pairs with `code` and then holds every command it is sent, answering none. */
function holdingPlugin(port: number, code: string) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}`);
  const closed = new Promise<number>((resolve) => (socket.onclose = (event) => resolve(event.code)));
  const paired = new Promise<void>((resolve) => {
    socket.onmessage = (event) => {
      if (JSON.parse(String(event.data)).paired) resolve();
    };
  });
  socket.onopen = () => socket.send(JSON.stringify({ pair: code }));
  return { paired, closed, send: (said: string) => socket.send(said) };
}

describe('the plugin bridge, when another window pairs with the same code', () => {
  it('refuses the question the replaced window held, with a sentence, and closes that window as replaced', { timeout: 5000 }, async () => {
    const roles = await serve(0, { target: 'ABCD-EFGH' });
    try {
      const first = holdingPlugin(roles.target.port, 'ABCD-EFGH');
      await first.paired;
      const asked = assert.rejects(
        roles.target.request({ type: 'GET_LOCK', payload: {} } as Command, ['LOCK'] as Response['type'][]),
        /another plugin window paired with the same code/,
      );
      await holdingPlugin(roles.target.port, 'ABCD-EFGH').paired;
      await asked;
      assert.equal(await first.closed, REPLACED);
    } finally {
      await roles.target.close();
    }
  });

  it("is not reconnected by the replaced window's bridge, which would take the place back", async () => {
    // The screen's bridge in Node: the few globals its imports reach, and a WebSocket that only records itself.
    const sockets: Array<{ onclose?: (event: { code: number }) => void; close(): void }> = [];
    const { WebSocket: real } = globalThis;
    Object.assign(globalThis, {
      window: globalThis,
      parent: { postMessage() {} },
      HTMLElement: class {},
      customElements: { define() {}, get() {} },
      document: { querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, documentElement: { dataset: {} } },
      WebSocket: class {
        constructor() {
          sockets.push(this as never);
        }
        send() {}
        close() {}
      },
    });
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const { connectCommandLine, disconnectCommandLine } = await import(new URL('../ui/bridge.js', import.meta.url).href);
      connectCommandLine('ABCD-EFGH');
      sockets[0].onclose?.({ code: 1006 });
      mock.timers.tick(1000);
      assert.equal(sockets.length, 2, 'a lost connection is tried again');
      sockets[1].onclose?.({ code: REPLACED });
      mock.timers.tick(5000);
      assert.equal(sockets.length, 2, 'a replaced one is not');
      disconnectCommandLine();
    } finally {
      mock.timers.reset();
      globalThis.WebSocket = real;
    }
  });
});

/** A connection upgraded by hand and not paired, for a frame no WebSocket client would send. */
async function upgraded(port: number): Promise<Socket> {
  const socket = connectSocket(port, '127.0.0.1');
  socket.on('error', () => {});
  socket.write(
    'GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
      'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\n\r\n',
  );
  await once(socket, 'data');
  return socket;
}

describe('the plugin bridge, when what it reads is not a message', () => {
  it('closes a connection that has not paired and sends the text null, and still waits for the plugin', { timeout: 5000 }, async (t) => {
    const roles = await serve(0, { target: 'ABCD-EFGH' });
    t.after(() => roles.target.close());
    const page = new WebSocket(`ws://127.0.0.1:${roles.target.port}`);
    const closed = new Promise<number>((resolve) => (page.onclose = (event) => resolve(event.code)));
    page.onopen = () => page.send('null');
    assert.equal(await closed, REFUSED);
    await holdingPlugin(roles.target.port, 'ABCD-EFGH').paired;
  });

  // Client frames, masked with a key of zeros.
  const frames: Array<[string, Buffer]> = [
    ['a malformed frame', Buffer.from([0xff, 0xff, 0, 0, 0, 0])],
    ['the announcement of a message of 512 MB', Buffer.from([0x81, 0xff, 0, 0, 0, 0, 0x20, 0, 0, 0, 0, 0, 0, 0])],
  ];
  for (const [what, frame] of frames)
    it(`closes a connection that has not paired and sends ${what}, and still waits for the plugin`, { timeout: 5000 }, async (t) => {
      const roles = await serve(0, { target: 'ABCD-EFGH' });
      t.after(() => roles.target.close());
      const page = await upgraded(roles.target.port);
      t.after(() => page.destroy());
      page.resume().write(frame);
      await once(page, 'close');
      await holdingPlugin(roles.target.port, 'ABCD-EFGH').paired;
    });

  for (const said of ['null', '{"type":"ERROR"}'])
    it(`refuses the question asked when the paired plugin answers ${said}`, { timeout: 5000 }, async (t) => {
      const roles = await serve(0, { target: 'ABCD-EFGH' });
      t.after(() => roles.target.close());
      const plugin = holdingPlugin(roles.target.port, 'ABCD-EFGH');
      await plugin.paired;
      const asked = assert.rejects(
        roles.target.request({ type: 'GET_LOCK', payload: {} } as Command, ['LOCK'] as Response['type'][]),
        /the plugin disconnected/,
      );
      plugin.send(said);
      await asked;
      assert.equal(await plugin.closed, REFUSED);
    });
});

describe('the plugin bridge, when it closes', () => {
  it('ends while a browser tab holds a request open on its port', { timeout: 5000 }, async (t) => {
    const roles = await serve(0, { target: 'ABCD-EFGH' });
    const tab = connectSocket(roles.target.port, '127.0.0.1');
    t.after(() => tab.destroy());
    tab.on('error', () => {});
    await once(tab, 'connect');
    tab.write('GET / HTTP/1.1\r\nHost: localhost\r\n\r\n');
    await new Promise((resolve) => setTimeout(resolve, 50));
    await roles.target.close();
  });
});

describe("FigCraft's control socket", () => {
  const listening = async (onLine: (line: string, socket: import('node:net').Socket) => void): Promise<Server> => {
    const server = createServer((socket) => {
      socket.setEncoding('utf8');
      socket.on('data', (chunk: string) => {
        for (const line of chunk.split('\n').filter(Boolean)) onLine(line, socket);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return server;
  };
  const portOf = (server: Server) => (server.address() as { port: number }).port;

  it('refuses a call made after FigCraft closed the connection, as its idle timeout does', { timeout: 5000 }, async () => {
    const server = await listening((line, socket) => {
      socket.end(`${JSON.stringify({ id: JSON.parse(line).id, ok: true, result: [] })}\n`);
    });
    try {
      const control = await connect(portOf(server));
      assert.deepEqual(await control.call('engine.execute', { command: 'doc.list', params: {} }), []);
      await new Promise((resolve) => setTimeout(resolve, 50));
      await assert.rejects(control.call('engine.execute', { command: 'doc.list', params: {} }), /FigCraft closed the connection/);
    } finally {
      server.close();
    }
  });

  it('shows its token with the first request only: the one FIGCRAFT_CONTROL_TOKEN holds, else the one in the file', async () => {
    const seen: unknown[] = [];
    const server = await listening((line, socket) => {
      const { id, token } = JSON.parse(line);
      seen.push(token);
      socket.write(`${JSON.stringify({ id, ok: true, result: [] })}\n`);
    });
    const twice = async (): Promise<unknown[]> => {
      const control = await connect(portOf(server));
      await control.call('window.list', {});
      await control.call('window.list', {});
      control.close();
      return seen.splice(0);
    };
    const [written, given] = ['a'.repeat(64), 'b'.repeat(32)];
    try {
      assert.deepEqual(await twice(), [undefined, undefined], 'an app before 0.19.0 writes no file, and asks for none');
      writeFileSync(join(folder, `${portOf(server)}.token`), `${written}\n`);
      assert.deepEqual(await twice(), [written, undefined]);
      process.env.FIGCRAFT_CONTROL_TOKEN = ` ${given} `;
      assert.deepEqual(await twice(), [given, undefined]);
      process.env.FIGCRAFT_CONTROL_TOKEN = 'short';
      assert.deepEqual(await twice(), [written, undefined], 'FigCraft takes none under 32 characters');
    } finally {
      delete process.env.FIGCRAFT_CONTROL_TOKEN;
      server.close();
    }
  });

  for (const [as, answer, said] of [
    ['as text', (line) => `ERR unknown command '${line}'`, /FigCraft answered with what is not JSON: "ERR unknown command '.*"<token>"/],
    ['in a refusal', (line) => JSON.stringify({ id: 1, ok: false, error: `unknown: ${line}` }), /unknown: .*"<token>"/],
    ['in a refusal of no request', (line) => JSON.stringify({ id: null, ok: false, error: `unknown: ${line}` }), /unknown: .*"<token>"/],
  ] as [string, (line: string) => string, RegExp][])
    it(`never prints the token, even where something else listens and says back ${as} what it was sent`, { timeout: 5000 }, async () => {
      const server = await listening((line, socket) => void socket.end(`${answer(line)}\n`));
      const token = 'c'.repeat(64);
      writeFileSync(join(folder, `${portOf(server)}.token`), token);
      try {
        const control = await connect(portOf(server));
        const refused = () => control.call('window.list', {}).then(String, String);
        const first = await refused();
        await new Promise((resolve) => setTimeout(resolve, 50));
        // The next call is refused with why the connection closed, which holds what was said before it did.
        for (const error of [first, await refused()]) {
          assert.match(error, said);
          assert.ok(!error.includes(token));
        }
      } finally {
        server.close();
      }
    });

  it('refuses the call and lets the connection go where the answer is null', { timeout: 5000 }, async (t) => {
    const server = await listening((_line, socket) => void socket.write('null\n'));
    t.after(() => server.close());
    const connection = once(server, 'connection') as Promise<[Socket]>;
    const control = await connect(portOf(server));
    const [socket] = await connection;
    const gone = once(socket, 'close');
    await assert.rejects(control.call('window.list', {}), /FigCraft refused the request/);
    await gone;
  });

  it('asks FigCraft to wait for each answer as long as a headless run does, not its minute', async (t) => {
    const waits: unknown[] = [];
    const server = await listening((line, socket) => {
      const { id, timeoutMs } = JSON.parse(line);
      waits.push(timeoutMs);
      socket.write(`${JSON.stringify({ id, ok: true, result: [] })}\n`);
    });
    t.after(() => server.close());
    const control = await connect(portOf(server));
    await control.call('engine.execute', { command: 'batch', params: {} });
    control.close();
    assert.deepEqual(waits, [HEADLESS_WAITS.request]);
  });

  it('is closed whole when the run ends, since FigCraft 0.21.0 never closes its own side', { timeout: 5000 }, async (t) => {
    const answer = `${JSON.stringify({ id: 1, ok: true, result: [] })}\n`;
    const server = createServer({ allowHalfOpen: true }, (socket) => {
      socket.on('error', () => {});
      socket.on('data', () => void socket.write(answer));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const connection = once(server, 'connection') as Promise<[Socket]>;
    const control = await connect(portOf(server));
    const [socket] = await connection;
    t.after(() => socket.destroy());
    await control.call('window.list', {});
    const heard = once(socket, 'end');
    control.close();
    await heard;
    // A side that only stopped sending still takes these, and keeps the command from ending; a closed one resets them.
    const gone = new Promise<unknown>((resolve) => socket.on('close', resolve));
    const late = setInterval(() => socket.write(answer), 10);
    t.after(() => clearInterval(late));
    await gone;
  });

  it("looks for the token file in FigCraft's settings folder, wherever it is told that is", () => {
    const at = (platform: NodeJS.Platform, env: NodeJS.ProcessEnv = {}) => tokenFile(7979, env, platform);
    const control = join('FigCraft', 'control', '7979.token');
    assert.equal(at('darwin'), join(homedir(), 'Library', 'Application Support', control));
    assert.equal(at('win32', { APPDATA: '/roaming' }), join('/roaming', control));
    assert.equal(at('linux'), join(homedir(), '.config', control));
    assert.equal(at('linux', { XDG_CONFIG_HOME: '/xdg' }), join('/xdg', control));
    assert.equal(at('darwin', { FIGCRAFT_CONFIG_DIR: '/settings' }), join('/settings', 'control', '7979.token'));
    assert.equal(at('darwin', { FIGCRAFT_CONFIG_DIR: '' }), undefined, 'set to nothing, it means no settings at all');
    assert.equal(at('darwin', { FIGCRAFT_CONFIG_DIR: '', FIGCRAFT_CONTROL_DIR: '/tokens' }), join('/tokens', '7979.token'));
  });

  it('gives each call the reply that carries its id', { timeout: 5000 }, async () => {
    const held: Array<{ id: number; socket: import('node:net').Socket }> = [];
    const server = await listening((line, socket) => {
      held.push({ id: JSON.parse(line).id, socket });
      // Answered last first.
      if (held.length === 2)
        for (const { id, socket: to } of held.reverse()) to.write(`${JSON.stringify({ id, ok: true, result: `answer ${id}` })}\n`);
    });
    try {
      const control = await connect(portOf(server));
      const answers = await Promise.all([control.call('engine.execute', {}), control.call('engine.execute', {})]);
      assert.deepEqual(answers, ['answer 1', 'answer 2']);
      control.close();
    } finally {
      server.close();
    }
  });
});

describe('a headless figcraft-cli that does not answer as MCP', () => {
  const file = join(folder, 'none.figcraft');
  // Long enough for a script to start, short enough for a test.
  const waits = { start: 10_000, request: 300 };

  it('gives up on an initialize that never comes', { timeout: 5000 }, async () => {
    const cli = cliScript('silent', "process.stdin.on('data', () => {});");
    await assert.rejects(headless(file, cli, { ...waits, start: 300 }), /silent mcp did not answer initialize within 0\.3 s/);
  });

  it('gives up on a request that never comes back, and refuses every one after it', { timeout: 5000 }, async () => {
    const control = await headless(file, cliScript('stalls', answering()), waits);
    await assert.rejects(
      control.call('engine.execute', { command: 'doc.list', params: {} }),
      /stalls mcp did not answer doc\.list within 0\.3 s/,
    );
    await assert.rejects(control.call('engine.execute', { command: 'doc.list', params: {} }), /did not answer doc\.list/);
    control.close();
  });

  it('reports a line that is not JSON on its standard output, and stops, rather than throwing', { timeout: 5000 }, async () => {
    const cli = cliScript('noisy', `process.stdout.write('indexing fonts...\\n');\n${answering()}`);
    await assert.rejects(headless(file, cli, waits), /noisy mcp wrote what is not MCP on its standard output: "indexing fonts\.\.\."/);
  });

  it('starts it in a session of its own, with the folders of the files the run names, each once and only those there', {
    timeout: 5000,
  }, async () => {
    const cli = cliScript('argued', 'process.stderr.write(JSON.stringify(process.argv.slice(2)));\nprocess.exitCode = 3;');
    const other = join(folder, 'other');
    mkdirSync(other);
    const error = await headless(file, cli, waits, [other, folder, join(folder, 'missing')]).then(
      () => assert.fail('it ended'),
      (e: Error) => e,
    );
    assert.deepEqual(JSON.parse(error.message.slice(error.message.indexOf('['))), [
      'mcp',
      '--headless',
      ...[folder, other].flatMap((root) => ['--automation-read-root', root, '--automation-write-root', root]),
    ]);
  });

  it('says all of what it said when it ended, not its last line', { timeout: 5000 }, async () => {
    const cli = cliScript(
      'refuses',
      "process.stderr.write('error: the reason\\n\\nFor more information, try --help.\\n');\nprocess.exitCode = 2;",
    );
    await assert.rejects(headless(file, cli, waits), /refuses mcp ended \(exit 2\): error: the reason\n\nFor more information/);
  });

  it('names the signal that ended it, where one did', { timeout: 5000 }, async () => {
    const cli = cliScript('killed', "process.kill(process.pid, 'SIGKILL');");
    await assert.rejects(headless(file, cli, waits), /killed mcp ended \(SIGKILL\)$/);
  });

  it('passes over a line that is null on its standard output, rather than throwing', { timeout: 5000 }, async () => {
    const control = await headless(file, cliScript('nulls', `process.stdout.write('null\\n');\n${answering()}`), waits);
    control.close();
  });

  it('says which version it needs when the flag is one it does not know', { timeout: 5000 }, async () => {
    const cli = cliScript('old', `process.stderr.write("error: unexpected argument '--headless' found\\n");\nprocess.exitCode = 2;`);
    await assert.rejects(headless(file, cli, waits), /old takes no --headless: a headless run needs figcraft-cli 0\.19\.0 or later/);
  });
});
