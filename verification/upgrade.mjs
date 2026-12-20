// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';

const phase = process.argv[2];
const inputs = {
  before: 'We chose MySQL for Mercury.',
  upgrade: 'Our Atlas database is PostgreSQL.',
  retain: 'We chose MongoDB for Mars.',
};
assert.ok(Object.hasOwn(inputs, phase));
const requests = [];
const model = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  requests.push(JSON.parse(body).messages);
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const [content, finish_reason] of [
    ['OK', null],
    ['', 'stop'],
  ]) {
    const delta = { role: 'assistant', content };
    const chunk = {
      id: 'chatcmpl-test',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'mock',
      choices: [{ index: 0, delta, finish_reason }],
    };
    res.write('data: ' + JSON.stringify(chunk) + '\n\n');
  }
  res.end('data: [DONE]\n\n');
}).listen(9801, '127.0.0.1');

import { promisify } from 'node:util';
const ctl = '/opt/fabric/bin/fabric-agent-ctl';
mkdirSync('/sandbox/workspace', { recursive: true });
Object.assign(process.env, {
  PATH: '/opt/fabric/bin:/usr/local/bin:/usr/bin:/bin',
  FABRIC_HOST_SOCKET: '/tmp/fabric.sock',
  NEMOCLAW_ANONYMOUS_API_KEY: 'unused',
  ADAPTER_PYTHON: '/opt/fabric/bin/python',
});
async function call(args, value) {
  const promise = promisify(execFile)(ctl, args, { timeout: 100000 });
  promise.child.stdin.end(JSON.stringify(value));
  try {
    return JSON.parse((await promise).stdout).result;
  } catch (err) {
    console.error(err.stdout, err.stderr);
    throw err;
  }
}
const child = spawn(ctl, ['serve'], { stdio: 'inherit' });
try {
  for (let i = 0; i < 100 && !existsSync(process.env.FABRIC_HOST_SOCKET); i++) await wait(100);
  const config = {
    schema_version: 'fabric.agent/v1alpha1',
    metadata: { name: 'main' },
    environment: { provider: 'local', workspace: '/sandbox/workspace' },
    harness: { adapter_id: 'nvidia.fabric.openclaw' },
    models: {
      default: {
        provider: 'test',
        model: 'mock',
        base_url: 'http://127.0.0.1:9801/v1',
        api_key_env: 'NEMOCLAW_ANONYMOUS_API_KEY',
        max_tokens: 4096,
      },
    },
  };
  if (phase === 'retain') config.environment.env = { NEMOCLAW_CLAUDE_MEM: 'off' };
  const start = await call(['start', '--agent', 'main', '--config', '-'], config);
  const args = ['--agent', 'main', '--runtime-id', start.runtime_id];
  for (const input of [inputs[phase], 'Which database does Atlas use?']) {
    const turn = await call(['invoke', ...args, '--input', '-'], input);
    assert.equal(turn.status, 'succeeded');
  }
  assert.equal(existsSync('/sandbox/.claude-mem/claude-mem.db'), phase !== 'before');
  assert.ok(requests.length >= 2);
  // Native history can repeat the first message. Require a separate memory contribution.
  assert.equal(/Untrusted historical notes.*PostgreSQL/s.test(JSON.stringify(requests.at(-1))), phase === 'upgrade');
  await call(['stop', ...args]);
} finally {
  child.kill();
  model.close();
}

const marker = '/sandbox/workspace/marker';
if (phase === 'before') writeFileSync(marker, 'ok');
else assert.equal(readFileSync(marker, 'utf8'), 'ok');
if (phase === 'retain') {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync('/sandbox/.claude-mem/claude-mem.db', { readOnly: true });
  const notes = db
    .prepare('select narrative from observations order by id')
    .all()
    .map((x) => x.narrative);
  assert.deepEqual(notes, ['Our Atlas database is PostgreSQL.']);
  db.close();
  console.log('existing note retained, no new writes');
}
console.log(phase, 'OK');
