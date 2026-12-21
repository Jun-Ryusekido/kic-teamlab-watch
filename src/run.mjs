// 1回分の実行。ワークフローから `node src/run.mjs [check|test-mail|test-failure-mail]` で呼ぶ。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { jstParts, shouldCheck } from './schedule.mjs';
import { parseCalendar } from './parse.mjs';
import { detect } from './detect.mjs';
import { buildNoticeMail, buildFailureMail, sendMail } from './mail.mjs';
import { loadConfig, sensitiveValues, makeRedactor, maskCommands } from './config.mjs';
export { loadConfig };

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

export const emptyState = () => ({
  version: 1, knownMonths: [], lastBucketKey: null, lastCheckedAt: null, lastSuccessAt: null,
  consecutiveFailures: 0, lastError: null, failureAlertSentAt: null,
  pendingNotice: null, notifiedAt: null, notifiedConditions: null, lastKeepaliveAt: null,
  gapCount: 0, longestGapMinutes: 0, lastGapMinutes: 0,
});

export function loadState(file) {
  try { return { ...emptyState(), ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch { return emptyState(); }
}
export const saveState = (file, st) => fs.writeFileSync(file, JSON.stringify(st, null, 2) + '\n');

export async function fetchPage(url, fetchImpl = fetch) {
  let lastErr;
  for (let i = 0; i < 2; i++) {
    try {
      const res = await fetchImpl(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; kic-teamlab-watch/1.0)', 'Accept-Language': 'ja' },
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

const monthLabel = (config) => String(Number(config.targetMonth.slice(5))) + '月';

/** 1回分の処理。副作用(取得・メール送信)は引数で差し替え可能(テスト用) */
export async function runOnce({ config, state, now, env, fetchImpl = fetch, log = console.log, redact = (x) => x }) {
  const out = { state, sent: [], done: false, keepalive: false, failed: false };
  const at = jstParts(now);
  const sendOpts = { apiKey: env.RESEND_API_KEY, fetchImpl };
  const from = env.MAIL_FROM;

  // 1) 通知済み、または監視期間を過ぎたら、何もせず終了(ワークフロー自身を止める合図を出す)
  if (state.notifiedAt) { log(`通知済み(${state.notifiedAt})。何もしない`); out.done = true; return out; }
  const gate = shouldCheck(now, state.lastBucketKey, config.stopAfter);
  if (gate.ended) { log(gate.reason); out.done = true; return out; }

  // 2) 検知済みでメール未送信(Resend未設定など)の間: ページは見に行かず、確認の枠ごとにメール送信だけをこっそり再試行する。
  //    ここでの失敗は「失敗終了」にしない(失敗通知は、検知した最初の1回だけ)。送信できたら通知済みにして終わる
  if (state.pendingNotice) {
    if (!gate.check) { log(`検知済み・メール未送信。再試行しない(${gate.reason}) JST ${at.text}`); return out; }
    state.lastBucketKey = gate.bucketKey; state.lastCheckedAt = now.toISOString();
    try {
      await sendMail(config, buildNoticeMail(config, { ...state.pendingNotice, from }), { ...sendOpts, idempotencyKey: 'teamlab-notice-' + config.targetMonth });
      state.notifiedAt = now.toISOString(); state.notifiedConditions = state.pendingNotice.detection.conditions.map((c) => c.id);
      state.pendingNotice = null; out.sent.push('notice(retry)'); out.done = true; log('検知済みだったメールを、再試行で送信できました(これで通知済み)');
    } catch (e) { log(`::warning::${monthLabel(config)}開放を検知済み・メール未送信(再試行も失敗: ${e.message})。送信設定ができ次第、自動で送ります`); }
    return out;
  }

  // 3) 今回は確認する回か
  if (!gate.check) { log(`確認しない(${gate.reason}) JST ${at.text}`); return out; }
  log(`確認する(${gate.reason}) JST ${at.text}`);
  // 前回の確認からの空白(定期実行の遅れ・抜けの実測)。間隔の2.5倍を超えたら「抜け」として数える
  if (state.lastCheckedAt) {
    const gap = Math.round((now - new Date(state.lastCheckedAt)) / 60000);
    state.lastGapMinutes = gap;
    if (gap > gate.intervalMin * 2.5) {
      state.gapCount = (state.gapCount || 0) + 1; state.longestGapMinutes = Math.max(state.longestGapMinutes || 0, gap);
      log(`::warning::前回の確認から${gap}分あいた(今の間隔は${gate.intervalMin}分)。起動の遅れ・抜けの可能性`);
    }
  }
  state.lastBucketKey = gate.bucketKey; state.lastCheckedAt = now.toISOString();
  if (!state.lastKeepaliveAt || now - new Date(state.lastKeepaliveAt) > 7 * 86400e3) { out.keepalive = true; state.lastKeepaliveAt = now.toISOString(); }

  // 4) 取得・解析
  let parsed;
  try {
    parsed = parseCalendar(await fetchPage(config.url, fetchImpl));
  } catch (e) {
    state.consecutiveFailures += 1; state.lastError = redact(String(e.message || e)).slice(0, 300);
    log(`::warning::取得/解析に失敗(${state.consecutiveFailures}回連続): ${state.lastError}`);
    if (state.consecutiveFailures >= config.failureThreshold && !state.failureAlertSentAt) {
      try {
        await sendMail(config, buildFailureMail(config, { failures: state.consecutiveFailures, lastError: state.lastError, atText: at.text, from }), { ...sendOpts, idempotencyKey: `teamlab-failure-${at.date}-${state.consecutiveFailures}` });
        state.failureAlertSentAt = now.toISOString(); out.sent.push('failure-alert');
      } catch (e2) { out.failed = true; log(`::error::故障メールの送信に失敗: ${e2.message}`); }
    }
    return out;
  }
  if (state.consecutiveFailures) log(`回復(それまで${state.consecutiveFailures}回連続失敗)`);
  state.consecutiveFailures = 0; state.lastError = null; state.failureAlertSentAt = null; state.lastSuccessAt = now.toISOString();

  // 5) 判定
  const detection = detect(parsed, state.knownMonths, config.targetMonth);
  state.knownMonths = [...new Set([...state.knownMonths, ...parsed.months])].sort();
  log(`月: ${parsed.months.join(',')} / スライド${parsed.sliderSetCount}枚 / 日の内訳 ${JSON.stringify(parsed.dayCounts)} / 開放=${detection.opened}`);
  if (!detection.opened) return out;

  // 6) 通知(1回だけ)。送信成功を確認してから「通知済み」を記録。
  //    失敗したら pendingNotice に残し(=検知済みの記録)、この回だけ「失敗終了」にする(GitHubの失敗通知メールで知らせるため)。以降の回は失敗にしない
  const notice = { detection, detectedAtText: at.text };
  try {
    await sendMail(config, buildNoticeMail(config, { ...notice, from }), { ...sendOpts, idempotencyKey: 'teamlab-notice-' + config.targetMonth });
    state.notifiedAt = now.toISOString(); state.notifiedConditions = detection.conditions.map((c) => c.id);
    out.sent.push('notice'); out.done = true; log('通知メールを送信しました: ' + state.notifiedConditions.join(','));
  } catch (e) {
    state.pendingNotice = notice; out.failed = true;
    log(`::error::${monthLabel(config)}開放を検知。メール未送信。(検知した条件: ${detection.conditions.map((c) => c.id).join(',')} / 送信失敗の理由: ${e.message})`);
    log(`::error::このメッセージは検知した最初の1回だけ失敗で知らせます。以降の実行は失敗にせず、メールの送信設定(RESEND_API_KEY・MAIL_FROM)ができ次第、自動で送ります。予約ページを直接確認してください。`);
  }
  return out;
}

/** 公開ログの伏せ字の自己点検(ダミー値だけを使う。手動実行のみ): ::add-mask:: の後は、値をそのまま出しても *** になるはず */
function selftestLog(env, redactRef) {
  const config = loadConfig({ WATCH_CONFIG_FILE: path.join(ROOT, 'tests/fixtures/config.dummy.json') });
  const values = sensitiveValues(config, env);
  for (const line of maskCommands(values)) console.log(line);
  redactRef.fn = makeRedactor(values);
  console.log('[自己点検] 次の行は、ダミーの値を「伏せ字にせず」出力しています。GitHubが *** にしていれば成功:');
  for (const v of values) console.log(`  生の値: ${v}`);
  console.log('[自己点検] 次の行は、自前の伏せ字を通した出力です: ' + redactRef.fn(`宛先 ${config.noticeRecipients[0]} / ツアー ${config.entries[0].ref}`));
  throw new Error(`[自己点検] 例外のメッセージにダミーの値が入った場合: ${config.noticeRecipients[0]} ${config.entries[0].ref}`);
}

async function main(redactRef) {
  const mode = process.argv[2] || 'check';
  const env = process.env;
  if (mode === 'selftest-log') return selftestLog(env, redactRef);
  const config = loadConfig();
  // 読み込んだ直後に、会社の情報を伏せ字にする(以後のログに出ても *** になる)。さらに自分でも伏せてから出す
  const values = sensitiveValues(config, env);
  for (const line of maskCommands(values)) console.log(line);
  const redact = makeRedactor(values); redactRef.fn = redact;
  const log = (m) => console.log(redact(m));
  const now = env.WATCH_NOW ? new Date(env.WATCH_NOW) : new Date();
  if (mode === 'test-mail' || mode === 'test-failure-mail') {
    const mail = mode === 'test-mail'
      ? buildNoticeMail(config, { detection: { conditions: [{ label: '(テスト送信)実際の検知ではありません', detail: '送信経路の確認用' }] }, detectedAtText: jstParts(now).text, from: env.MAIL_FROM, test: true })
      : buildFailureMail(config, { failures: 6, lastError: '(テスト送信)', atText: jstParts(now).text, from: env.MAIL_FROM, test: true });
    await sendMail(config, mail, { apiKey: env.RESEND_API_KEY });
    log(`テストメールを管理者宛て(${mail.to.length}件)に送信しました`);
    return;
  }
  const stateFile = env.STATE_FILE || path.join(ROOT, 'state.json');
  const state = loadState(stateFile);
  const out = await runOnce({ config, state, now, env, log, redact });
  saveState(stateFile, out.state);
  if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `done=${out.done}\nkeepalive=${out.keepalive}\n`);
  if (out.failed && env.WATCH_FAIL_ON_MAIL_ERROR !== '0') process.exitCode = 1;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // 想定外のエラーでも、スタックトレース(値を含みうる)は出さず、伏せ字にした1行だけ出す
  const ref = { fn: (x) => x };
  try { await main(ref); } catch (e) { console.log(`::error::${ref.fn(String(e && e.message || e)).slice(0, 300)}`); process.exitCode = 1; }
}
