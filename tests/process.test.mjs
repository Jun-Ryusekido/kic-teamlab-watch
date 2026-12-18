// 実際に `node src/run.mjs` を起動して、終了コード(=GitHub Actionsの成功/失敗)を確認する。ページはローカルのサーバーで代用。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { loadConfig } from '../src/config.mjs';
import { realHtml, withExtraMonth } from './helpers.mjs';

const cfg = loadConfig({ WATCH_CONFIG_FILE: new URL('./fixtures/config.dummy.json', import.meta.url).pathname });
const root = new URL('..', import.meta.url).pathname;

const runNode = (env) => new Promise((resolve) => {
  const p = spawn('node', ['src/run.mjs', 'check'], { cwd: root, env: { PATH: process.env.PATH, ...env } });
  let out = ''; p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d));
  p.on('close', (code) => resolve({ code, out }));
});

test('3月開放を検知したがメール送信不可 → 1回目は終了コード1(失敗)、2回目以降は0。stateに検知が残る', async () => {
  const page = withExtraMonth(realHtml(), '2027-03');
  const server = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(page); });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tlw-'));
  const stateFile = path.join(dir, 'state.json');
  fs.writeFileSync(stateFile, JSON.stringify({ knownMonths: ['2026-12', '2027-01', '2027-02'] }));
  const env = (now) => ({ WATCH_CONFIG_JSON: JSON.stringify({ ...cfg, url }), STATE_FILE: stateFile, WATCH_NOW: now }); // RESEND_API_KEY・MAIL_FROM なし
  try {
    const r1 = await runNode(env('2026-12-26T01:00:00Z'));
    assert.equal(r1.code, 1, r1.out);
    assert.match(r1.out, /::error::3月開放を検知。メール未送信/);
    for (const v of [...cfg.noticeRecipients, 'SAMPLE_001', cfg.noticeSubject]) assert.ok(!r1.out.replace(/^::add-mask::.*$/gm, '').includes(v), '値がログに出た: ' + v);
    const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.ok(st.pendingNotice && st.notifiedAt == null, '検知がstateに残っていない');
    for (const t of ['2026-12-26T01:05:00Z', '2026-12-26T01:10:00Z', '2026-12-27T01:00:00Z']) {
      const r = await runNode(env(t)); assert.equal(r.code, 0, `${t}\\n${r.out}`);
    }
  } finally { server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
