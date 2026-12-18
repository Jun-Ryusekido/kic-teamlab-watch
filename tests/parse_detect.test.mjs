import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCalendar, ParseError } from '../src/parse.mjs';
import { detect } from '../src/detect.mjs';
import { realHtml, withExtraMonth } from './helpers.mjs';

const KNOWN = ['2026-12', '2027-01', '2027-02'];
const T = '2027-03';
const ids = (d) => d.conditions.map((c) => c.id).sort();

test('実ページ(2026-12-18取得): 3か月・スライド2枚・開放なし', () => {
  const p = parseCalendar(realHtml());
  assert.deepEqual(p.months, KNOWN);
  assert.equal(p.sliderSetCount, 2);
  assert.equal(p.nextArrowInHtml, true); // 矢印はHTMLに常に存在する(=矢印の有無だけでは判定できない)
  assert.equal(detect(p, KNOWN, T).opened, false);
  assert.equal(detect(p, [], T).opened, false); // 初回(基準づくり)も誤検知しない
});

test('3月が同じスライドに出現 → (a)文字 と (c)月の増加 で検知。矢印(b)は出ない(実ページのJS規則どおり)', () => {
  const p = parseCalendar(withExtraMonth(realHtml(), '2027-03'));
  assert.deepEqual(p.months, [...KNOWN, '2027-03']);
  assert.equal(p.sliderSetCount, 2);
  const d = detect(p, KNOWN, T);
  assert.equal(d.opened, true);
  assert.deepEqual(ids(d), ['new-month', 'text']);
  assert.deepEqual(d.newMonths, ['2027-03']);
});

test('3月が新しいスライドに出現(矢印が出る状態) → (a)(b)(c)すべて成立', () => {
  const p = parseCalendar(withExtraMonth(realHtml(), '2027-03', { newSlide: true }));
  assert.equal(p.sliderSetCount, 3);
  assert.deepEqual(ids(detect(p, KNOWN, T)), ['arrow', 'new-month', 'text']);
});

test('4月が先に開いた(3月以外) → (c)月の増加で検知(取りこぼさない)', () => {
  const p = parseCalendar(withExtraMonth(realHtml(), '2027-04'));
  const d = detect(p, KNOWN, T);
  assert.equal(d.opened, true);
  assert.deepEqual(ids(d), ['new-month']);
  assert.deepEqual(d.newMonths, ['2027-04']);
});

test('スライドだけ3枚に増えた(月の見出しは同じ) → (b)で検知', () => {
  const p = parseCalendar(withExtraMonth(realHtml(), '2027-02', { newSlide: true }));
  assert.ok(detect(p, [...KNOWN], T).conditions.some((c) => c.id === 'arrow'));
});

test('お知らせ文として「2027年3月」だけが出た → (a)のみ。メールには「月見出しではない」と書く', () => {
  const html = realHtml().replace('</body>', '<p class="notice">2027年3月分は1月5日に受付開始予定です</p></body>');
  const d = detect(parseCalendar(html), KNOWN, T);
  assert.deepEqual(ids(d), ['text']);
  assert.match(d.conditions[0].detail, /文言として出現/);
});

test('scriptやコメント内の「2027年3月」では反応しない', () => {
  const html = realHtml().replace('</body>', '<script>var x="2027年3月";</script><!-- 2027年3月 --></body>');
  assert.equal(detect(parseCalendar(html), KNOWN, T).opened, false);
});

test('一時的に月が少なく見えて、あとで戻っても「増えた」と誤検知しない(既知の月は増える一方の集合)', () => {
  const known = [...new Set([...KNOWN])];
  const partial = parseCalendar(realHtml());
  assert.equal(detect(partial, known, T).opened, false);
});

test('構造が変わって読めない → ParseError(故障扱い)', () => {
  assert.throws(() => parseCalendar('<html>' + 'x'.repeat(2000) + '</html>'), ParseError);
  assert.throws(() => parseCalendar(''), ParseError);
  assert.throws(() => parseCalendar(realHtml().replace(/name="calendar"/g, 'name="x"')), ParseError);
  assert.throws(() => parseCalendar(realHtml().replace(/p-purchaseCalendar_date/g, 'p-renamed')), ParseError);
});
