// 実行間隔(日本時間の日付で切り替え)。ワークフローは常に起動され、ここで「今回は確認する回か」を決める。
export const PERIODS = [
  { from: '2026-12-18', to: '2026-12-20', intervalMin: 30 },
  { from: '2026-12-21', to: '2026-12-25', intervalMin: 10 },
  { from: '2026-12-26', to: '9999-12-31', intervalMin: 5 },
];

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const p2 = (n) => String(n).padStart(2, '0');

/** Date → 日本時間の { date:'YYYY-MM-DD', minuteOfDay, text:'YYYY/MM/DD HH:MM' } */
export function jstParts(now) {
  const d = new Date(now.getTime() + JST_OFFSET_MS);
  const date = `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`;
  const hh = d.getUTCHours(), mm = d.getUTCMinutes();
  return { date, minuteOfDay: hh * 60 + mm, text: `${date.replace(/-/g, '/')} ${p2(hh)}:${p2(mm)}` };
}

/** 日本時間の日付 → 確認間隔(分)。期間外(2026-12-18より前)は null */
export function intervalFor(jstDate) {
  const p = PERIODS.find((x) => jstDate >= x.from && jstDate <= x.to);
  return p ? p.intervalMin : null;
}

/**
 * 今回は確認する回か。
 * 1日を「間隔(分)」ごとの枠に区切り、その枠で最初に動いた回だけが確認する(lastBucketKey で重複を防ぐ)。
 * GitHub側で起動が遅れたり抜けたりしても、同じ枠の中の次の回が拾う。
 */
export function shouldCheck(now, lastBucketKey, stopAfter) {
  const { date, minuteOfDay } = jstParts(now);
  if (stopAfter && date > stopAfter) return { check: false, ended: true, reason: `監視期間(${stopAfter})を過ぎた` };
  const intervalMin = intervalFor(date);
  if (intervalMin == null) return { check: false, reason: `開始日(${PERIODS[0].from})より前` };
  const bucketKey = `${date}#${intervalMin}m#${Math.floor(minuteOfDay / intervalMin)}`;
  if (bucketKey === lastBucketKey) return { check: false, intervalMin, bucketKey, reason: '同じ枠で確認済み' };
  return { check: true, intervalMin, bucketKey, reason: `${intervalMin}分間隔の新しい枠` };
}
