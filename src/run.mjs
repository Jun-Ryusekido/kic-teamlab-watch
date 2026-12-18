// 1回分の実行。ワークフローから `node src/run.mjs [check|test-mail|test-failure-mail]` で呼ぶ。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { jstParts, shouldCheck } from './schedule.mjs';
import { parseCalendar } from './parse.mjs';
import { detect } from './detect.mjs';
import { buildNoticeMail, buildFailureMail, sendMail } from './mail.mjs';
import { loadConfig } from './config.mjs';
export { loadConfig };

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

export const emptyState = () => ({
  version: 1, knownMonths: [], lastBucketKey: null, lastCheckedAt: null, lastSuccessAt: null,
  consecutiveFailures: 0, lastError: null, failureAlertSentAt: null,
  pendingNotice: null, notifiedAt: null, notifiedConditions: null, lastKeepaliveAt: null,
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

/** 1回分の処理。副作用(取得・メール送信)は引数で差し替え可能(テスト用) */
export async function runOnce({ config, state, now, env, fetchImpl = fetch, log = console.log }) {
  const out = { state, sent: [], done: false, keepalive: false, failed: false };
  const at = jstParts(now);
  const sendOpts = { apiKey: env.RESEND_API_KEY, fetchImpl };
  const from = env.MAIL_FROM;

  // 1) 通知済み、または監視期間を過ぎたら、何もせず終了(ワークフロー自身を止める合図を出す)
  if (state.notifiedAt) { log(`通知済み(${state.notifiedAt})。何もしない`); out.done = true; return out; }
  const gate = shouldCheck(now, state.lastBucketKey, config.stopAfter);
  if (gate.ended) { log(gate.reason); out.done = true; return out; }

  // 2) 前回の通知送信に失敗していたら、確認の枠に関係なく再送を試みる(通知は、成功するまで繰り返す=成功後は1回だけ)
  if (state.pendingNotice) {
    try {
      await sendMail(config, buildNoticeMail(config, { ...state.pendingNotice, from }), { ...sendOpts, idempotencyKey: 'teamlab-notice-' + config.targetMonth });
      state.notifiedAt = now.toISOString(); state.notifiedConditions = state.pendingNotice.detection.conditions.map((c) => c.id);
      state.pendingNotice = null; out.sent.push('notice(retry)'); out.done = true; log('通知メールを再送して成功');
    } catch (e) { out.failed = true; log(`::error::通知メールの再送に失敗: ${e.message}`); }
    return out;
  }

  // 3) 今回は確認する回か
  if (!gate.check) { log(`確認しない(${gate.reason}) JST ${at.text}`); return out; }
  log(`確認する(${gate.reason}) JST ${at.text}`);
  state.lastBucketKey = gate.bucketKey; state.lastCheckedAt = now.toISOString();
  if (!state.lastKeepaliveAt || now - new Date(state.lastKeepaliveAt) > 7 * 86400e3) { out.keepalive = true; state.lastKeepaliveAt = now.toISOString(); }

  // 4) 取得・解析
  let parsed;
  try {
    parsed = parseCalendar(await fetchPage(config.url, fetchImpl));
  } catch (e) {
    state.consecutiveFailures += 1; state.lastError = String(e.message || e);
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

  // 6) 通知(1回だけ)。送信成功を確認してから「通知済み」を記録。失敗時は pendingNotice に残して次回再送
  const notice = { detection, detectedAtText: at.text };
  try {
    await sendMail(config, buildNoticeMail(config, { ...notice, from }), { ...sendOpts, idempotencyKey: 'teamlab-notice-' + config.targetMonth });
    state.notifiedAt = now.toISOString(); state.notifiedConditions = detection.conditions.map((c) => c.id);
    out.sent.push('notice'); out.done = true; log('通知メールを送信しました: ' + state.notifiedConditions.join(','));
  } catch (e) { state.pendingNotice = notice; out.failed = true; log(`::error::通知メールの送信に失敗(次回再送): ${e.message}`); }
  return out;
}

async function main() {
  const mode = process.argv[2] || 'check';
  const config = loadConfig();
  const env = process.env;
  const now = env.WATCH_NOW ? new Date(env.WATCH_NOW) : new Date();
  if (mode === 'test-mail' || mode === 'test-failure-mail') {
    const mail = mode === 'test-mail'
      ? buildNoticeMail(config, { detection: { conditions: [{ label: '(テスト送信)実際の検知ではありません', detail: '送信経路の確認用' }] }, detectedAtText: jstParts(now).text, from: env.MAIL_FROM, test: true })
      : buildFailureMail(config, { failures: 6, lastError: '(テスト送信)', atText: jstParts(now).text, from: env.MAIL_FROM, test: true });
    await sendMail(config, mail, { apiKey: env.RESEND_API_KEY });
    console.log(`テストメールを管理者宛て(${mail.to.length}件)に送信しました`);
    return;
  }
  const stateFile = env.STATE_FILE || path.join(ROOT, 'state.json');
  const state = loadState(stateFile);
  const out = await runOnce({ config, state, now, env });
  saveState(stateFile, out.state);
  if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `done=${out.done}\nkeepalive=${out.keepalive}\n`);
  if (out.failed && env.WATCH_FAIL_ON_MAIL_ERROR !== '0') process.exitCode = 1;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
