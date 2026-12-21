// 公開リポジトリのログ・stateブランチに、会社の情報(宛先・ツアーコード・文面)が出ないことの確認。ダミー値を使う。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { runOnce, emptyState } from '../src/run.mjs';
import { loadConfig, sensitiveValues, makeRedactor, maskCommands } from '../src/config.mjs';
import { sendMail } from '../src/mail.mjs';
import { realHtml, withExtraMonth } from './helpers.mjs';

const cfgFile = new URL('./fixtures/config.dummy.json', import.meta.url).pathname;
const config = loadConfig({ WATCH_CONFIG_FILE: cfgFile });
const env = { RESEND_API_KEY: 're_dummy_key_123', MAIL_FROM: 'ダミー監視 <watch@send.example.test>' };
const values = sensitiveValues(config, env);
const redact = makeRedactor(values);
const jst = (s) => new Date(s.replace(' ', 'T') + ':00+09:00');
const leaks = (text) => values.filter((v) => text.includes(v));

test('伏せる対象に、宛先・ツアーコード・件名・文面・送信元が入っている', () => {
  for (const x of [...config.noticeRecipients, config.adminRecipient, 'SAMPLE_001', 'SAMPLE_002', config.noticeSubject, config.listHeader, config.ticketNote, 'watch@send.example.test']) assert.ok(values.includes(x), x);
});

test('::add-mask:: の命令が、各値について出る', () => {
  const cmds = maskCommands(values);
  for (const x of ['SAMPLE_001', config.adminRecipient]) assert.ok(cmds.includes(`::add-mask::${x}`));
});

function world({ resendBody, page = realHtml() }) {
  const sent = [];
  return { sent, fetch: async (url, opts) => {
    if (String(url).startsWith('https://api.resend.com/')) { sent.push(opts.body); return new Response(resendBody ?? '{"id":"x"}', { status: resendBody ? 422 : 200 }); }
    return new Response(page, { status: 200 });
  } };
}

test('通知・失敗・再送・故障のすべての場面で、ログとstateに会社の情報が出ない(Resendが宛先入りのエラー文を返しても)', async () => {
  // Resend が、宛先やツアーコードを含む本文でエラーを返す最悪ケース
  const echo = JSON.stringify({ statusCode: 422, name: 'validation_error', message: `Invalid to: ${config.noticeRecipients[0]} / ${config.entries[0].ref} / ${config.noticeSubject}` });
  const logs = [];
  const log = (m) => logs.push(redact(m)); // 本番のmainと同じ: 伏せ字を通してから出す
  const rawLogs = []; // 伏せ字を通す「前」のメッセージ(sendMail自身が値を出していないかの確認用)
  const st = emptyState(); st.knownMonths = ['2026-12', '2027-01', '2027-02'];
  // 1) 通知の送信に失敗 → pendingNotice に残る
  let w = world({ resendBody: echo, page: withExtraMonth(realHtml(), '2027-03') });
  await runOnce({ config, state: st, now: jst('2026-12-26 10:00'), env, fetchImpl: w.fetch, log: (m) => { rawLogs.push(m); log(m); }, redact });
  // 2) 再送も失敗
  await runOnce({ config, state: st, now: jst('2026-12-26 10:01'), env, fetchImpl: w.fetch, log: (m) => { rawLogs.push(m); log(m); }, redact });
  // 3) 故障: ページが取れず6回連続・故障メールの送信も失敗
  const st2 = emptyState(); const bad = { fetch: async (u) => (String(u).startsWith('https://api.resend.com/') ? new Response(echo, { status: 422 }) : new Response('x', { status: 503 })) };
  for (let i = 0; i < 7; i++) await runOnce({ config, state: st2, now: jst(`2026-12-26 11:${String(i * 5).padStart(2, '0')}`), env, fetchImpl: bad.fetch, log: (m) => { rawLogs.push(m); log(m); }, redact });
  const all = logs.join('\n'), stateText = JSON.stringify(st) + JSON.stringify(st2);
  assert.deepEqual(leaks(rawLogs.join('\n')), [], '伏せ字を通す前のログに、すでに値が出ている');
  assert.deepEqual(leaks(all), [], 'ログに会社の情報が出た');
  assert.deepEqual(leaks(stateText), [], 'stateに会社の情報が入った');
  assert.ok(logs.some((l) => l.includes('::error::')), '失敗の場面がテストできていない');
  // 成功した通知のstate
  const st3 = emptyState(); st3.knownMonths = ['2026-12', '2027-01', '2027-02']; const ok = world({ page: withExtraMonth(realHtml(), '2027-03') });
  await runOnce({ config, state: st3, now: jst('2026-12-26 10:00'), env, fetchImpl: ok.fetch, log, redact });
  assert.ok(st3.notifiedAt); assert.deepEqual(leaks(JSON.stringify(st3)), []);
  assert.deepEqual(leaks(logs.join('\n')), []);
});

test('sendMail のエラー文に、Resendの本文(宛先入り)を含めない', async () => {
  const body = JSON.stringify({ name: 'validation_error', message: `bad ${config.adminRecipient}` });
  const mail = { from: env.MAIL_FROM, to: [config.adminRecipient], subject: '【テスト】x', text: 'x' };
  await assert.rejects(() => sendMail(config, mail, { apiKey: 'k', fetchImpl: async () => new Response(body, { status: 422 }) }), (e) => /HTTP 422 \(validation_error\)/.test(e.message) && !e.message.includes(config.adminRecipient));
});

test('実際の起動(別プロセス): 設定の誤り・想定外の例外でも、値もスタックトレースも出ない', () => {
  const run = (envx, args = ['check']) => spawnSync('node', ['src/run.mjs', ...args], { cwd: new URL('..', import.meta.url).pathname, env: { PATH: process.env.PATH, ...envx }, encoding: 'utf8' });
  const outText = (r) => r.stdout + r.stderr;
  // 設定が壊れている
  let r = run({ WATCH_CONFIG_JSON: '{"noticeRecipients":["leak@example.test"' }); assert.equal(r.status, 1);
  assert.ok(!outText(r).includes('leak@example.test')); assert.ok(!/\n\s+at /.test(outText(r)), 'スタックトレースが出た');
  // 設定は正しいが送信元・キーが無い → 例外
  r = run({ WATCH_CONFIG_JSON: JSON.stringify(config) }, ['test-mail']); assert.equal(r.status, 1);
  assert.ok(!/\n\s+at /.test(outText(r)), 'スタックトレースが出た');
  const nonMask = outText(r).split('\n').filter((l) => !l.startsWith('::add-mask::')).join('\n');
  assert.deepEqual(leaks(nonMask), [], '::add-mask:: の行以外に値が出た');
  assert.ok(outText(r).includes('::add-mask::SAMPLE_001'));
  // 自己点検モード: 例外メッセージの中の値も、自前で伏せ字になる
  r = run({}, ['selftest-log']); assert.equal(r.status, 1);
  const err = r.stdout.split('\n').find((l) => l.startsWith('::error::'));
  assert.ok(err && !err.includes('SAMPLE_001') && !err.includes(config.noticeRecipients[0]), err);
});

test('state.json の項目は、決まったキーだけ(会社の情報を入れる場所がない)', () => {
  assert.deepEqual(Object.keys(emptyState()).sort(), ['consecutiveFailures', 'failureAlertSentAt', 'gapCount', 'lastGapMinutes', 'longestGapMinutes', 'knownMonths', 'lastBucketKey', 'lastCheckedAt', 'lastError', 'lastKeepaliveAt', 'lastSuccessAt', 'notifiedAt', 'notifiedConditions', 'pendingNotice', 'version'].sort());
});
