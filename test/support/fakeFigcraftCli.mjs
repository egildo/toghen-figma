#!/usr/bin/env node
/**
 * `figcraft-cli` as a headless run meets it: `figcraft-cli mcp`, MCP's JSON-RPC over stdio, with the tools the run
 * calls (`run_command`, `open_file`, `save_file`). It holds no file of its own: each command goes on to the fake
 * control socket (`fakeFigcraft.ts`) at `FAKE_FIGCRAFT_PORT`, so a test reads what was written there. As 0.20.0's does,
 * it refuses to start without `--headless` and a folder to read and one to write, refuses a file outside them, links
 * followed, and runs each command for an agent named after the client, so `doc.list` gives no paths; `open_file` is `file.open`,
 * and `save_file` the shown file's `file.save`, refused for a folder that is not on disk. `FAKE_FIGCRAFT_VERSION` is
 * the version it says it is, and every tool call is appended to `FAKE_FIGCRAFT_LOG`, one JSON line each.
 */

import { appendFileSync, existsSync, readFileSync, realpathSync } from 'node:fs';
import { connect } from 'node:net';
import { basename, dirname, join, sep } from 'node:path';
import { createInterface } from 'node:readline';

const { FAKE_FIGCRAFT_PORT: port, FAKE_FIGCRAFT_VERSION: version = '0.20.0', FAKE_FIGCRAFT_LOG: log } = process.env;
if (process.argv[2] !== 'mcp') {
  process.stderr.write('the fake answers mcp only\n');
  process.exit(2);
}
const options = process.argv.slice(3);
const roots = (flag) => options.filter((_, i) => options[i - 1] === flag);
const [reads, writes] = [roots('--automation-read-root'), roots('--automation-write-root')];
if (!options.includes('--headless') || reads.length === 0 || writes.length === 0) {
  process.stderr.write(
    "error: headless mcp requires both --automation-read-root and --automation-write-root\n\nFor more information, try '--help'.\n",
  );
  process.exit(2);
}
/** Where a path leads, its links followed; its folder's, for a file that is not there yet. */
const real = (path) => (existsSync(path) || path === dirname(path) ? realpathSync(path) : join(real(dirname(path)), basename(path)));
/** Refuses a path outside the folders a kind of access was given. */
const within = (folders, path) => {
  if (!folders.some((folder) => real(path).startsWith(real(folder) + sep))) throw new Error(`automation path rejected: ${path}`);
};
process.stderr.write('figcraft MCP server (fake) on stdio\n');

const socket = connect(Number(port), '127.0.0.1');
socket.setEncoding('utf8');
const replies = createInterface({ input: socket });
const waiting = [];
replies.on('line', (line) => waiting.shift()(JSON.parse(line)));
const token = readFileSync(join(process.env.FIGCRAFT_CONTROL_DIR, `${port}.token`), 'utf8');
let next = 1;
/** The client's name, given at `initialize`: the agent every command it sends runs for. */
let agent = '';
const engine = (command, params = {}, as) =>
  new Promise((resolve, reject) => {
    waiting.push((reply) => (reply.ok ? resolve(reply.result) : reject(new Error(reply.error))));
    socket.write(
      `${JSON.stringify({ id: next++, method: 'engine.execute', params: { command, params, ...(as !== undefined ? { agent: as } : {}) }, token })}\n`,
    );
  });

const tools = {
  run_command: ({ command, params }) => {
    for (const step of params?.commands ?? [{ command, params }])
      if (typeof step.params?.path === 'string' && /^(file|library)\./.test(step.command)) within(reads, step.params.path);
    return engine(command, params, agent);
  },
  open_file: async ({ path }) => {
    within(reads, path);
    return { opened: await engine('file.open', { path }) };
  },
  save_file: async ({ path }) => {
    within(writes, path);
    if (!existsSync(dirname(path))) throw new Error(`${path}: No such file or directory (os error 2)`);
    return engine('file.save', { path });
  },
};

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
let queue = Promise.resolve();
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  queue = queue.then(async () => {
    if (id === undefined) return;
    if (method === 'initialize') {
      agent = params?.clientInfo?.name ?? '';
      return send({
        id,
        result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'figcraft', version } },
      });
    }
    if (method !== 'tools/call') return send({ id, error: { code: -32601, message: `unknown method ${method}` } });
    if (log) appendFileSync(log, `${JSON.stringify({ tool: params.name, arguments: params.arguments })}\n`);
    try {
      const tool = tools[params.name];
      if (!tool) throw new Error(`unknown tool ${params.name}`);
      send({
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(await tool(params.arguments ?? {}), null, 2) }], isError: false },
      });
    } catch (error) {
      send({ id, result: { content: [{ type: 'text', text: error.message }], isError: true } });
    }
  });
});
process.stdin.on('end', () => queue.then(() => socket.end()));
