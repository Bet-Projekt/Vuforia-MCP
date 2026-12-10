import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Studio } from '../dist/studio.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

let server, base, directory;
before(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'studio-mcp-test-'));
  server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (req.url === '/frame') return res.end('<title>Frame</title>');
    if (req.url === '/preview') return res.end('<title>Preview</title><script>console.log("preview-ready")</script>');
    res.end(`<!doctype html><title>Studio fixture</title>
      <button onclick="document.querySelector('textarea').hidden=false">Startseite.js</button>
      <textarea data-studio-code></textarea>
      <button onclick="localStorage.code=document.querySelector('textarea').value">Save</button>
      <button onclick="window.open('/preview')">Preview</button>
      <input aria-label="Name"><select aria-label="Mode"><option value="a">A</option><option value="b">B</option></select>
      <button onclick="console.log('fixture-click')">Log</button>
      <iframe src="/frame"></iframe>
      <script>document.querySelector('textarea').value=localStorage.code ?? 'initial';</script>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise(resolve => server.close(resolve));
  await rm(directory, { recursive: true, force: true });
});

test('local origins only', () => {
  assert.throws(() => new Studio({ url: 'https://example.com', dataDir: directory }), /lokale/);
});

test('browser workflow, code persistence, conflicts, errors and reconnect', async () => {
  const studio = new Studio({ url: base, dataDir: path.join(directory, 'browser-test'), headless: true, timeout: 5000 });
  try {
    const connected = await studio.connect();
    const target = { pageId: connected.editorPageId };
    const inspected = await studio.inspect(target, true);
    assert.match(inspected.title, /fixture/);
    assert.ok(inspected.screenshot.length > 0);
    await studio.action(target, { action: 'fill', role: 'textbox', name: 'Name', value: 'Felix' });
    assert.equal(await studio.evaluate(target, '() => document.querySelector("input").value'), 'Felix');
    await studio.action(target, { action: 'select', selector: 'select', value: 'b' });
    assert.equal(await studio.evaluate(target, '(arg) => Promise.resolve(arg + 1)', 41), 42);
    assert.equal(await studio.evaluate({ ...target, frame: 1 }, '() => location.pathname'), '/frame');
    await studio.action(target, { action: 'click', role: 'button', name: 'Log' });
    assert.ok(studio.getLogs().entries.some(entry => entry.message === 'fixture-click'));
    const original = await studio.readCode(target.pageId, 'Startseite');
    const saved = await studio.writeCode(target.pageId, 'Startseite', 'console.log("saved");', original.hash, original.projectUrl);
    assert.equal(saved.verified, true);
    assert.equal(JSON.parse(await readFile(saved.backup, 'utf8')).code, 'initial');
    await assert.rejects(studio.writeCode(target.pageId, 'Startseite', 'overwrite', original.hash, original.projectUrl), /zwischenzeitlich/);
    const read = await studio.readCode(target.pageId, 'Startseite');
    await studio.evaluate(target, '() => { document.querySelector("textarea").value = "manual"; }');
    await assert.rejects(studio.writeCode(target.pageId, 'Startseite', 'overwrite', read.hash, read.projectUrl), /zwischenzeitlich/);
    await assert.rejects(studio.writeCode(target.pageId, 'Startseite', 'overwrite', read.hash, base + '/other'), /Projekt gewechselt/);
    const preview = await studio.preview(target.pageId);
    assert.ok(preview.previewPageId);
    assert.equal(await studio.evaluate({ pageId: preview.previewPageId }, '() => document.title'), 'Preview');
    assert.equal((await studio.preview(target.pageId)).previewPageId, preview.previewPageId);
    await assert.rejects(studio.evaluate(target, '() => { throw new Error("intentional"); }'), /intentional/);
    await assert.rejects(studio.action(target, { action: 'click', selector: '#missing' }), /Timeout/);
    await assert.rejects(studio.evaluate(target, '() => new Promise(() => {})'), /Zeitlimit/);
    assert.ok((await studio.connect()).editorPageId);
    await studio.close();
    assert.ok((await studio.connect()).editorPageId);
  } finally { await studio.close(); }
});

test('MCP stdio handshake, all tools, schema validation and unavailable Studio', async () => {
  const probe = http.createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const unused = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const client = new Client({ name: 'studio-test', version: '1' });
  const transport = new StdioClientTransport({ command: process.execPath,
    args: [path.resolve('dist/server.js')], env: { ...process.env, STUDIO_URL: `http://127.0.0.1:${unused}` } });
  try {
    await client.connect(transport);
    const listing = await client.listTools();
    assert.equal(listing.tools.length, 8);
    const result = await client.callTool({ name: 'studio_connect', arguments: {} });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /nicht erreichbar/);
    const logs = await client.callTool({ name: 'studio_logs', arguments: {} });
    assert.equal(JSON.parse(logs.content[0].text).cursor, 0);
    const invalid = await client.callTool({ name: 'studio_write_code', arguments: { pageId: 'x' } });
    assert.equal(invalid.isError, true);
  } finally { await client.close(); }
});
