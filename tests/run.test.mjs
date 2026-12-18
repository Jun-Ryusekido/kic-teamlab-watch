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

test('送信に失敗したら「通知済み」にせず、次の回で再送(成功後は1回だけ)', async () => {
  const w = makeWorld({ page: withExtraMonth(realHtml(), '2027-03'), resendOk: false }); const st = emptyState(); st.knownMonths = ['2026-12', '2027-01', '2027-02'];
  let r = await step(w, st, '2026-12-26 10:00');
  assert.equal(r.failed, true); assert.equal(st.notifiedAt, null); assert.ok(st.pendingNotice);
  r = await step(w, st, '2026-12-26 10:01'); assert.equal(r.failed, true); // 枠に関係なく再試行
  w.resendOk = true;
  r = await step(w, st, '2026-12-26 10:02');
  assert.equal(w.sent.length, 1); assert.ok(st.notifiedAt); assert.equal(st.pendingNotice, null); assert.equal(r.done, true);
  await step(w, st, '2026-12-26 10:10'); assert.equal(w.sent.length, 1);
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
