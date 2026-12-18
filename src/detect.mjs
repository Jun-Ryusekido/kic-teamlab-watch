// 「翌月が開放された」判定。3条件のどれか1つでも成立すれば開放とみなす。
export function monthTextRegex(targetMonth) {
  const [y, mo] = targetMonth.split('-');
  return new RegExp(`${y}\\s*年\\s*0?${Number(mo)}\\s*月`);
}
const monthLabel = (k) => `${k.slice(0, 4)}年${Number(k.slice(5))}月`;

/**
 * @param parsed parseCalendar の結果
 * @param knownMonths これまでに一度でも見えた月(増える一方の集合。空なら初回=基準を作るだけ)
 */
export function detect(parsed, knownMonths, targetMonth) {
  const conditions = [];
  if (monthTextRegex(targetMonth).test(parsed.text)) {
    const inCal = parsed.months.includes(targetMonth);
    conditions.push({ id: 'text', label: `(a)「${monthLabel(targetMonth)}」の文字がページに出現`, detail: inCal ? 'カレンダーの月見出しに出現' : 'カレンダーの月見出しではなく、ページ内の文言として出現(お知らせ等の可能性。ページを確認してください)' });
  }
  // (b)「次へ」矢印。HTML上の矢印(fn-calendarArrow-next)は常に存在し、JSが最後のページで隠す。
  // JSの規則: ページ数=ceil(月数/2)、最後のページでは隠す。よって最後の月に矢印が出るのは「スライドが3枚以上」の時。
  if (parsed.sliderSetCount >= 3) {
    conditions.push({ id: 'arrow', label: '(b)「次へ」矢印が最後の月のページにも出る状態(カレンダーのスライドが3枚以上)', detail: `スライド${parsed.sliderSetCount}枚・月数${parsed.months.length}` });
  }
  const newMonths = knownMonths.length ? parsed.months.filter((x) => !knownMonths.includes(x)) : [];
  if (newMonths.length) {
    conditions.push({ id: 'new-month', label: '(c) 前回までに無かった月が増えた', detail: `${knownMonths.map(monthLabel).join('・')} → 新しく ${newMonths.map(monthLabel).join('・')}` });
  }
  return { opened: conditions.length > 0, conditions, newMonths };
}
