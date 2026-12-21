import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runOnce, emptyState, loadConfig } from '../src/run.mjs';
import { buildNoticeMail, buildFailureMail, sendMail, entryLine } from '../src/mail.mjs';
import { parseConfig } from '../src/config.mjs';
import { realHtml, withExtraMonth } from './helpers.mjs';

const config = loadConfig({ WATCH_CONFIG_FILE: new URL('./fixtures/config.dummy.json', import.meta.url).pathname });
const ADMIN = config.adminRecipient;
const env = { RESEND_API_KEY: 'test-key', MAIL_FROM: 'teamLab監視 <watch@example.test>' };
const jst = (s) => new Date(s.replace(' ', 'T') + ':00+09:00');
const quiet = () => {};

/** ページと Resend を差し替えた fetch。sent に送信内容が溜まる */
function makeWorld({ page = realHtml(), pageStatus = 200, resendOk = true } = {}) {
  const w = { page, pageStatus, resendOk, sent: [], pageFetches: 0 };
  w.fetch = async (url, opts = {}) => {
    if (String(url).startsWith('https://api.resend.com/')) {
      if (!w.resendOk) return new Response('{"message":"boom"}', { status: 500 });
      w.sent.push({ ...JSON.parse(opts.body), headers: opts.headers });
      return new Response('{"id":"x"}', { status: 200 });
    }
    w.pageFetches++;
    if (w.pageStatus !== 200) return new Response('err', { status: w.pageStatus });
    return new Response(w.page, { status: 200 });
  };
  return w;
}
const step = (w, state, t) => runOnce({ config, state, now: jst(t), env, fetchImpl: w.fetch, log: quiet });

test('通知は1回だけ: 3月が出現したら1通送り、その後は何度実行しても送らない(取得もしない)', async () => {
  const w = makeWorld(); const st = emptyState();
  let r = await step(w, st, '2026-12-26 10:00'); assert.equal(w.sent.length, 0); assert.deepEqual(st.knownMonths, ['2026-12', '2027-01', '2027-02']);
  r = await step(w, st, '2026-12-26 10:05'); assert.equal(w.sent.length, 0);
  w.page = withExtraMonth(realHtml(), '2027-03');
  r = await step(w, st, '2026-12-26 10:10');
  assert.equal(w.sent.length, 1); assert.equal(r.done, true); assert.ok(st.notifiedAt);
  const fetchesAfter = w.pageFetches;
  for (const t of ['2026-12-26 10:15', '2026-12-26 10:20', '2026-12-27 09:00', '2027-02-01 12:00']) { await step(w, st, t); }
  assert.equal(w.sent.length, 1, '2通目が送られた');
  assert.equal(w.pageFetches, fetchesAfter, '通知後は取得もしない');
});

test('同じ状態(state.json)を読み直しても2通目は送らない(別プロセス=毎回新しいジョブを想定)', async () => {
  const w = makeWorld({ page: withExtraMonth(realHtml(), '2027-03') }); let st = emptyState();
  st.knownMonths = ['2026-12', '2027-01', '2027-02'];
  await step(w, st, '2026-12-26 10:00');
  st = JSON.parse(JSON.stringify(st)); // 保存→読み込み
  await step(w, st, '2026-12-26 10:05'); await step(w, st, '2026-12-26 12:00');
  assert.equal(w.sent.length, 1);
});

test('通知メールの中身: 宛先・件名・URL・検知日時・条件・入力リスト(ダミーの値)', async () => {
  const w = makeWorld({ page: withExtraMonth(realHtml(), '2027-03') }); const st = emptyState(); st.knownMonths = ['2026-12', '2027-01', '2027-02'];
  await step(w, st, '2026-12-26 10:07');
  const m = w.sent[0];
  assert.deepEqual(m.to, config.noticeRecipients);
  assert.equal(m.subject, config.noticeSubject);
  assert.equal(m.from, env.MAIL_FROM);
  assert.equal(m.headers['Idempotency-Key'], 'teamlab-notice-2027-03');
  for (const s of [config.url, '2026/12/26 10:07', '(a)「2027年3月」の文字', '(c) 前回までに無かった月が増えた', config.listHeader, config.ticketNote,
    '1 SAMPLE_001 3/6(土) 09:30～10:00入場 【土曜】', '2 SAMPLE_002 3/10(水) 10:30～11:00入場 【平日】']) assert.ok(m.text.includes(s), '本文に無い: ' + s);
});

test('入力リストの順番どおりに番号が付く・曜日は日付から計算される', () => {
  assert.equal(entryLine(0, config.entries[0]), '1 SAMPLE_001 3/6(土) 09:30～10:00入場 【土曜】');
  assert.equal(entryLine(1, { ref: 'X', date: '2027-03-28', time: 't', tag: 'g' }), '2 X 3/28(日) t入場 【g】');
});

test('3月の文言だけが出た場合も通知。本文に「月見出しではない」と明記', async () => {
  const w = makeWorld({ page: realHtml().replace('</body>', '<p>2027年3月分は近日受付開始</p></body>') });
  await step(w, emptyState(), '2026-12-26 10:00');
  assert.equal(w.sent.length, 1); assert.match(w.sent[0].text, /文言として出現/);
});

test('送信に失敗したら「通知済み」にせず検知は記録。失敗終了はその回だけ。以降は失敗にせず、送信できるようになったら1通だけ送る', async () => {
  const w = makeWorld({ page: withExtraMonth(realHtml(), '2027-03'), resendOk: false }); const st = emptyState(); st.knownMonths = ['2026-12', '2027-01', '2027-02'];
  const logs = []; const run = (t) => runOnce({ config, state: st, now: jst(t), env, fetchImpl: w.fetch, log: (m) => logs.push(m) });
  let r = await run('2026-12-26 10:00');
  assert.equal(r.failed, true); assert.equal(st.notifiedAt, null); assert.ok(st.pendingNotice, '検知が記録されていない');
  assert.ok(logs.some((l) => l.startsWith('::error::') && l.includes('3月開放を検知。メール未送信')), logs.join('\n'));
  // 以降(複数の枠)は、送信に失敗し続けても「失敗終了」にしない・ページも取りに行かない
  const fetchesAfterDetect = w.pageFetches;
  for (const t of ['2026-12-26 10:01', '2026-12-26 10:05', '2026-12-26 10:10', '2026-12-26 11:00', '2026-12-27 09:00']) { r = await run(t); assert.equal(r.failed, false, t); }
  assert.equal(w.pageFetches, fetchesAfterDetect); assert.equal(w.sent.length, 0);
  assert.ok(logs.some((l) => l.startsWith('::warning::') && l.includes('メール未送信')));
  // 送信できるようになったら、次の枠で1通だけ送って通知済みになり、以後は何もしない
  w.resendOk = true;
  r = await run('2026-12-27 09:05');
  assert.equal(w.sent.length, 1); assert.ok(st.notifiedAt); assert.equal(st.pendingNotice, null); assert.equal(r.done, true); assert.equal(r.failed, false);
  await run('2026-12-27 09:10'); await run('2026-12-28 09:00'); assert.equal(w.sent.length, 1);
});

test('RESEND_API_KEY・MAIL_FROMが未設定: 検知した回だけ失敗終了(1回)、以降は失敗にならない。宛先・値はログに出ない', async () => {
  const w = makeWorld({ page: withExtraMonth(realHtml(), '2027-03') }); const st = emptyState(); st.knownMonths = ['2026-12', '2027-01', '2027-02'];
  const logs = []; let failures = 0;
  for (let i = 0; i < 30; i++) { // 5分おき30回(2.5時間)
    const t = jst('2026-12-26 10:00').getTime() + i * 5 * 60000;
    const r = await runOnce({ config, state: st, now: new Date(t), env: {}, fetchImpl: w.fetch, log: (m) => logs.push(m) });
    if (r.failed) failures++;
  }
  assert.equal(failures, 1, '失敗終了は1回だけのはず');
  assert.equal(w.sent.length, 0); assert.equal(st.notifiedAt, null); assert.ok(st.pendingNotice);
  const text = logs.join('\n');
  assert.match(text, /3月開放を検知。メール未送信/); assert.match(text, /RESEND_API_KEY/);
  for (const v of [...config.noticeRecipients, config.adminRecipient, 'SAMPLE_001', config.noticeSubject]) assert.ok(!text.includes(v), '出てはいけない値: ' + v);
  // 設定したあと(12/25以降を想定)は、自動で1通送信
  const later = await runOnce({ config, state: st, now: jst('2026-12-27 10:00'), env, fetchImpl: w.fetch, log: quiet });
  assert.equal(w.sent.length, 1); assert.equal(later.done, true);
});

test('壊れた時の検知: 5回連続は送らない・6回目で管理者だけに1通・以後は送らない・回復後の再発では再度', async () => {
  const w = makeWorld({ pageStatus: 503 }); const st = emptyState(); let t = 0;
  const next = () => step(w, st, `2026-12-26 10:${String(t++ * 5).padStart(2, '0')}`);
  for (let i = 0; i < 5; i++) await next();
  assert.equal(st.consecutiveFailures, 5); assert.equal(w.sent.length, 0);
  await next(); assert.equal(w.sent.length, 1);
  assert.deepEqual(w.sent[0].to, [ADMIN]); assert.equal(w.sent[0].subject, config.failureSubject);
  await next(); await next(); assert.equal(w.sent.length, 1, '2通目が送られた');
  w.pageStatus = 200; await step(w, st, '2026-12-26 11:00'); assert.equal(st.consecutiveFailures, 0);
  w.pageStatus = 503; for (let i = 0; i < 6; i++) await step(w, st, `2026-12-26 12:${String(i * 5).padStart(2, '0')}`);
  assert.equal(w.sent.length, 2);
});

test('構造が変わって読めない(HTMLは200)も、故障として数える', async () => {
  const w = makeWorld({ page: realHtml().replace(/p-purchaseCalendar_date/g, 'p-renamed') }); const st = emptyState();
  for (let i = 0; i < 6; i++) await step(w, st, `2026-12-26 10:${String(i * 5).padStart(2, '0')}`);
  assert.equal(w.sent.length, 1); assert.deepEqual(w.sent[0].to, [ADMIN]); assert.match(w.sent[0].text, /月の見出し/);
});

test('故障メールの本文に、6回連続・日時・エラー・対象URLが入る', () => {
  const m = buildFailureMail(config, { failures: 6, lastError: 'HTTP 503', atText: '2026/12/26 10:25', from: 'a@b.c' });
  for (const s of ['6回連続', '2026/12/26 10:25', 'HTTP 503', config.url]) assert.ok(m.text.includes(s));
});

test('テストメール: 宛先は管理者のみ・件名の先頭に【テスト】(本番の通知先には絶対に出ない)', async () => {
  for (const build of [(c) => buildNoticeMail(c, { detection: { conditions: [{ label: 'x', detail: 'y' }] }, detectedAtText: 't', from: 'a@b.c', test: true }), (c) => buildFailureMail(c, { failures: 6, lastError: 'e', atText: 't', from: 'a@b.c', test: true })]) {
    const m = build(config);
    assert.deepEqual(m.to, [ADMIN]); assert.ok(m.subject.startsWith('【テスト】'));
  }
  const w = makeWorld(); const bad = { from: 'a@b.c', to: config.noticeRecipients, subject: '【テスト】x', text: 'x' };
  await assert.rejects(() => sendMail(config, bad, { apiKey: 'k', fetchImpl: w.fetch }), /テストメールは管理者宛て/);
  assert.equal(w.sent.length, 0);
  await assert.rejects(() => sendMail(config, { ...bad, to: [ADMIN], from: '' }, { apiKey: 'k', fetchImpl: w.fetch }), /MAIL_FROM/);
});

test('実行間隔どおりにしか取得しない(30分の日に1時間=2回、10分の日=6回、5分の日=12回)', async () => {
  for (const [day, n] of [['2026-12-19', 2], ['2026-12-23', 6], ['2026-12-28', 12]]) {
    const w = makeWorld(); const st = emptyState();
    for (let m = 0; m < 60; m += 5) await step(w, st, `${day} 10:${String(m).padStart(2, '0')}`);
    assert.equal(w.pageFetches, n, day);
  }
});

test('設定の読み込み: 必須項目が欠けたら分かりやすく失敗・値は表示しない', () => {
  assert.throws(() => parseConfig('{"adminRecipient":"x"}'), /必要な項目がありません/);
  assert.throws(() => parseConfig('secret-looking-text'), (e) => !e.message.includes('secret-looking-text'));
  assert.throws(() => loadConfig({}), /WATCH_CONFIG_JSON/);
  assert.equal(parseConfig(JSON.stringify(config)).failureThreshold, 6);
  assert.equal(config.targetMonth, '2027-03');
});

test('テストモード(test-mail)のログに宛先のメールアドレスを出さない(公開リポジトリのログ対策)', () => {
  const src = fs.readFileSync(new URL('../src/run.mjs', import.meta.url), 'utf8');
  assert.ok(!/mail\.to\.join/.test(src));
});

test('確認の空白(定期実行の抜け)を実測して state に残す: 間隔の2.5倍を超えたら数える', async () => {
  const w = makeWorld(); const st = emptyState(); const logs = [];
  const run = (t) => runOnce({ config, state: st, now: jst(t), env, fetchImpl: w.fetch, log: (m) => logs.push(m) });
  await run('2026-12-21 14:10'); await run('2026-12-21 14:20'); // 10分おき: 空白10分=正常
  assert.equal(st.gapCount, 0); assert.equal(st.lastGapMinutes, 10);
  await run('2026-12-21 14:50'); // 30分あいた(10分間隔の2.5倍=25分を超える)
  assert.equal(st.gapCount, 1); assert.equal(st.longestGapMinutes, 30);
  await run('2026-12-21 20:00'); // 5時間以上
  assert.equal(st.gapCount, 2); assert.equal(st.longestGapMinutes, 310);
  assert.ok(logs.filter((l) => l.startsWith('::warning::前回の確認から')).length === 2);
  await run('2026-12-21 20:10'); assert.equal(st.gapCount, 2);
});
