import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
export const realHtml = () => fs.readFileSync(path.join(dir, 'fixtures', 'real_2026-12-18.html'), 'utf8');

/** startIdx にある <div ...> を閉じる </div> の直後の位置 */
function closeOf(html, startIdx) {
  let depth = 0;
  const re = /<div\b|<\/div>/g;
  re.lastIndex = startIdx;
  let m;
  while ((m = re.exec(html))) {
    depth += m[0] === '</div>' ? -1 : 1;
    if (depth === 0) return m.index + m[0].length;
  }
  throw new Error('div not closed');
}
const nth = (html, needle, n) => { let i = -1; for (let k = 0; k < n; k++) i = html.indexOf(needle, i + 1); return i; };

/** 実ページの「最後の月(2027年2月)」を複製して、月を足した疑似ページを作る */
export function withExtraMonth(html, ym, { newSlide = false } = {}) {
  const calStart = nth(html, '<div class="p-purchaseCalendar group fn-calendar">', 3);
  const calEnd = closeOf(html, calStart);
  const [y, m] = ym.split('-');
  const clone = html.slice(calStart, calEnd)
    .replace(/2027年2月/g, `${y}年${Number(m)}月`).replace(/202702(\d\d)/g, `${y}${m}$1`);
  if (!newSlide) return html.slice(0, calEnd) + '\n' + clone + html.slice(calEnd);
  const setStart = nth(html, '<div class="p-ticketTime_calendarSliderSet fn-calendarSliderSet">', 2);
  const setEnd = closeOf(html, setStart);
  return html.slice(0, setEnd) + `\n<div class="p-ticketTime_calendarSliderSet fn-calendarSliderSet">\n${clone}\n</div>\n` + html.slice(setEnd);
}
