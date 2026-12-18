// メール組み立てと送信(Resend)。自動予約・自動送信の機能は無い(通知のみ)。
export const TEST_PREFIX = '【テスト】';
const WD = ['日', '月', '火', '水', '木', '金', '土'];

export function entryLine(i, e) {
  const [, mo, d] = e.date.split('-');
  const wd = WD[new Date(`${e.date}T00:00:00Z`).getUTCDay()];
  return `${i + 1} ${e.ref} ${Number(mo)}/${Number(d)}(${wd}) ${e.time}入場 【${e.tag}】`;
}

export function buildNoticeMail(config, { detection, detectedAtText, from, test = false }) {
  const lines = [
    '【予約ページ】', config.url, '',
    '【検知日時(日本時間)】', detectedAtText, '',
    '【検知した条件】', ...detection.conditions.map((c) => `・${c.label}\n  (${c.detail})`), '',
    '【入力用リスト】', config.listHeader, config.ticketNote, '',
    ...config.entries.map((e, i) => entryLine(i, e)),
    '', '※このメールは自動通知です。予約の入力・送信は行っていません。',
  ];
  return finalize(config, { from, to: config.noticeRecipients, subject: config.noticeSubject, text: lines.join('\n'), test });
}

export function buildFailureMail(config, { failures, lastError, atText, from, test = false }) {
  const text = [
    `teamLab Planets の団体予約ページを確認できない状態が、${failures}回連続で続いています。`,
    '(取得に失敗した、またはカレンダーを読み取れなかった)', '',
    `日時(日本時間): ${atText}`, `直近のエラー: ${lastError}`, `対象: ${config.url}`, '',
    '「開放の検知」が動いていない可能性があります。ページの構造が変わった場合は、解析部分(src/parse.mjs)の修正が必要です。',
    'このメールは、この状態が続く間は1回だけ送られます(回復後にまた6回連続で失敗した場合は再度送られます)。',
  ].join('\n');
  return finalize(config, { from, to: [config.adminRecipient], subject: config.failureSubject, text, test });
}

/** テストは必ず管理者1人宛て+件名【テスト】。本番の通知先には絶対に送らない(ここで強制する)。 */
function finalize(config, { from, to, subject, text, test }) {
  if (!test) return { from, to, subject, text };
  return { from, to: [config.adminRecipient], subject: TEST_PREFIX + subject, text };
}

export function assertSendSafety(config, mail) {
  if (mail.subject.startsWith(TEST_PREFIX)) {
    if (mail.to.length !== 1 || mail.to[0] !== config.adminRecipient) throw new Error('テストメールは管理者宛て1通のみ許可');
  }
  if (!mail.from) throw new Error('MAIL_FROM(送信元)が未設定');
}

/** Resend API。同じidempotencyKeyでの二重送信は、Resend側でも24時間は1通にまとめられる */
export async function sendMail(config, mail, { apiKey, fetchImpl = fetch, idempotencyKey }) {
  assertSendSafety(config, mail);
  if (!apiKey) throw new Error('RESEND_API_KEY が未設定');
  const res = await fetchImpl('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'User-Agent': 'kic-teamlab-watch/1.0',
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    },
    body: JSON.stringify({ from: mail.from, to: mail.to, subject: mail.subject, text: mail.text }),
  });
  const body = await res.text();
  if (!res.ok) {
    // 本文(message)には宛先などが含まれることがあるので、公開ログには出さない。エラーの種類(name)だけ出す
    let kind = ''; try { kind = String(JSON.parse(body).name || '').replace(/[^\w-]/g, '').slice(0, 40); } catch { /* 本文はJSONでない */ }
    throw new Error(`Resend送信失敗 HTTP ${res.status}${kind ? ' (' + kind + ')' : ''}`);
  }
  return body;
}
