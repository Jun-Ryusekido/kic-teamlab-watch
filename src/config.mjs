// 設定の読み込み。会社の情報(宛先・ツアーのリスト・メール文面)はコードに書かず、
// GitHub の Secret `WATCH_CONFIG_JSON`(1行のJSON)から環境変数で受け取る。
import fs from 'node:fs';

// 公開してよい既定値(対象は公開ページのURLと、監視の仕様だけ)
export const DEFAULTS = {
  url: 'https://teamlabplanets.dmm.com/group/admission_date',
  targetMonth: '2027-03',
  stopAfter: '2027-03-31',
  failureThreshold: 6,
};
export const REQUIRED = ['noticeRecipients', 'adminRecipient', 'noticeSubject', 'failureSubject', 'listHeader', 'ticketNote', 'entries'];

export function parseConfig(json) {
  let user;
  try { user = JSON.parse(json); } catch { throw new Error('WATCH_CONFIG_JSON が正しいJSONではありません(値は表示しません)'); }
  const config = { ...DEFAULTS, ...user };
  const missing = REQUIRED.filter((k) => config[k] == null || (Array.isArray(config[k]) && config[k].length === 0));
  if (missing.length) throw new Error('WATCH_CONFIG_JSON に必要な項目がありません: ' + missing.join(', '));
  return config;
}

/** 環境変数 WATCH_CONFIG_JSON、無ければ WATCH_CONFIG_FILE(ローカル確認用)から読む */
export function loadConfig(env = process.env) {
  if (env.WATCH_CONFIG_JSON) return parseConfig(env.WATCH_CONFIG_JSON);
  if (env.WATCH_CONFIG_FILE) return parseConfig(fs.readFileSync(env.WATCH_CONFIG_FILE, 'utf8'));
  throw new Error('設定がありません。Secret WATCH_CONFIG_JSON を登録してください(config.example.json を参照)');
}

/** 公開ログに出してはいけない値(会社の情報)。Secretから取り出した値は GitHub が自動では伏せないため、自分で伏せる */
export function sensitiveValues(config, env = {}) {
  const v = [...(config.noticeRecipients || []), config.adminRecipient, config.noticeSubject, config.failureSubject, config.listHeader,
    ...String(config.ticketNote || '').split(/\r?\n/), env.MAIL_FROM, env.RESEND_API_KEY];
  for (const e of config.entries || []) v.push(e.ref);
  // MAIL_FROM は「名前 <アドレス>」の形なので、アドレス部分も別に伏せる
  const m = /<([^>]+)>/.exec(env.MAIL_FROM || ''); if (m) v.push(m[1]);
  return [...new Set(v.filter((x) => typeof x === 'string' && x.trim().length >= 3).map((x) => x.trim()))].sort((a, b) => b.length - a.length);
}

/** 文字列中の機微な値を *** に置き換える関数 */
export function makeRedactor(values) {
  return (text) => values.reduce((t, x) => t.split(x).join('***'), String(text));
}

/** GitHub Actions のログで、以後その値を伏せ字にする命令(1行ずつ) */
export function maskCommands(values) {
  return values.flatMap((x) => x.split(/\r?\n/)).filter((x) => x.length >= 3).map((x) => `::add-mask::${x}`);
}
