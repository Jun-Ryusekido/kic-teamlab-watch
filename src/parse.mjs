// カレンダーページ(サーバーが最初のHTMLに月表示を含めている)の解析。依存パッケージなし。
export class ParseError extends Error {}

const DAY_CLASSES = ['available', 'undecided', 'noStock', 'soldOut', 'close'];

export function stripToText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ');
}

export function parseCalendar(html) {
  if (typeof html !== 'string' || html.length < 1000) throw new ParseError('HTMLが短すぎる/空');
  const months = [];
  const re = /<h3[^>]*class="[^"]*p-purchaseCalendar_date[^"]*"[^>]*>\s*(\d{4})\s*年\s*(\d{1,2})\s*月\s*<\/h3>/g;
  let m;
  while ((m = re.exec(html))) months.push(`${m[1]}-${String(m[2]).padStart(2, '0')}`);
  if (months.length === 0) throw new ParseError('月の見出し(p-purchaseCalendar_date)が1つも見つからない');

  const dateInputs = [...html.matchAll(/name="calendar"\s+value="(\d{8})"/g)].map((x) => x[1]);
  for (const mo of months) {
    const n = dateInputs.filter((v) => v.startsWith(mo.replace('-', ''))).length;
    if (n < 28) throw new ParseError(`${mo} の日付が${n}件(28件未満)。カレンダーの構造が変わった可能性`);
  }
  const dayCounts = {};
  for (const c of DAY_CLASSES) dayCounts[c] = (html.match(new RegExp(`<td class="p-purchaseCalendar_${c}"`, 'g')) || []).length;

  return {
    months,
    sliderSetCount: (html.match(/fn-calendarSliderSet"/g) || []).length,
    nextArrowInHtml: /fn-calendarArrow-next/.test(html),
    dayCounts,
    text: stripToText(html),
  };
}
