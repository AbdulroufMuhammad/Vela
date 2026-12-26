#!/usr/bin/env node
// Stands in for Claude Code: speaks its output format, cut into odd pieces. The message on
// its input picks what it does.
import { readFileSync } from 'node:fs';

let text = '';
for await (const c of process.stdin) text += c;
const say = async (...lines) => {
    const all = lines.map((l) => `${JSON.stringify(l)}\n`).join('');
    for (let i = 0; i < all.length; i += 37) {
        process.stdout.write(all.slice(i, i + 37));
        await new Promise((r) => setImmediate(r));
    }
};
const delta = (d) => ({ type: 'stream_event', event: { type: 'content_block_delta', delta: d } });
const session = '00000000-0000-4000-8000-000000000001';

if (text === 'crash') {
    process.stderr.write('Something broke');
    process.exit(3);
}
await say({ type: 'system', subtype: 'init', session_id: session, model: 'some-model', mcp_servers: [{ name: 'vela', status: 'connected' }, { name: 'twelvedata', status: 'needs-auth' }] });
if (text === 'signed out') {
    await say({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login' });
    process.exit(1);
}
if (text === 'config') {
    await new Promise((r) => setTimeout(r, 150)); // until the other one has written its own
    const { mcpServers } = JSON.parse(readFileSync(process.argv[process.argv.indexOf('--mcp-config') + 1], 'utf8'));
    await say(delta({ type: 'text_delta', text: mcpServers.vela.url }), { type: 'result', subtype: 'success', is_error: false });
    process.exit(0);
}
if (text === 'wait') await new Promise((r) => setTimeout(r, 60_000));
await say(
    delta({ type: 'thinking_delta', thinking: 'Hm' }),
    delta({ type: 'text_delta', text: 'Ну 📈' }),
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Ну 📈' }, { type: 'tool_use', id: 't1', name: 'mcp__vela__get_market', input: { a: 1 } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: '{"x":1}' }] }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't2', is_error: true, content: 'No.' }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't3', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } }] }] } },
    { type: 'result', subtype: 'success', is_error: false, result: 'Ну 📈' },
);
