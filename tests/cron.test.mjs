// watch.yml の cron(UTC)が、日本時間の期間どおりに起動することを、1分ずつ数えて確認する。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { intervalFor, jstParts, shouldCheck } from '../src/schedule.mjs';

const yml = fs.readFileSync(new URL('../.github/workflows/watch.yml', import.meta.url), 'utf8');
const crons = [...yml.matchAll(/^\s*- cron: '([^']+)'/gm)].map((m) => m[1]);

function field(expr, min, max) {
  const set = new Set();
  for (const part of expr.split(',')) {
    const [range, step] = part.split('/');
    let [a, b] = range === '*' ? [min, max] : range.includes('-') ? range.split('-').map(Number) : [Number(range), step ? max : Number(range)];
    for (let v = a; v <= b; v += step ? Number(step) : 1) set.add(v);
  }
  return set;
}
const parsed = crons.map((c) => { const [mi, h, d, mo, w] = c.split(' '); assert.equal(w, '*'); return { mi: field(mi, 0, 59), h: field(h, 0, 23), d: field(d, 1, 31), mo: field(mo, 1, 12) }; });
const fires = (t) => parsed.some((p) => p.mi.has(t.getUTCMinutes()) && p.h.has(t.getUTCHours()) && p.d.has(t.getUTCDate()) && p.mo.has(t.getUTCMonth() + 1));

function simulate(fromIso, toIso) {
  const out = [];
  for (let t = Date.parse(fromIso); t < Date.parse(toIso); t += 60000) if (fires(new Date(t))) out.push(new Date(t));
  return out;
}

test('cron が9本ある', () => assert.equal(crons.length, 9));

test('毎時 :00(GitHubが最も混む分)には起動しない', () => {
  for (const f of simulate('2026-12-17T15:00:00Z', '2027-01-02T00:00:00Z')) assert.ok(![0].includes(f.getUTCMinutes()), f.toISOString());
});

test('開始(JST 12/18 0:00 = UTC 12/17 15:00)より前には起動しない', () => {
  assert.equal(simulate('2026-12-10T00:00:00Z', '2026-12-17T15:00:00Z').length, 0);
});

test('期間ごとの1日の起動回数(日本時間): 30分の日=48, 10分の日=144, 5分の日=288', () => {
  const f = simulate('2026-12-17T15:00:00Z', '2026-12-31T15:00:00Z');
  const perDay = {};
  for (const t of f) { const d = jstParts(t).date; perDay[d] = (perDay[d] || 0) + 1; }
  for (const [d, n] of Object.entries(perDay)) assert.equal(n, 1440 / intervalFor(d) , `${d}: ${n}回`);
  assert.equal(Object.keys(perDay).length, 14);
});

test('どの確認枠にも、cronの起動が必ず1回以上ある(枠の取りこぼしがない)=ゲートと整合', () => {
  for (const [from, to] of [['2026-12-17T15:00:00Z', '2026-12-31T15:00:00Z'], ['2027-01-01T00:00:00Z', '2027-04-01T00:00:00Z']]) {
    const seen = new Set(); let last = null; let checks = 0;
    for (const t of simulate(from, to)) { const g = shouldCheck(t, last, '2027-03-31'); if (g.check) { last = g.bucketKey; checks++; seen.add(g.bucketKey); } }
    // 期間内の全ての枠の数 = 確認した数
    let expected = 0;
    for (let t = Date.parse(from); t < Date.parse(to); t += 60000) {
      const d = new Date(t); const j = jstParts(d); const iv = intervalFor(j.date);
      if (iv && j.date <= '2027-03-31' && j.minuteOfDay % iv === 0) expected++;
    }
    assert.equal(checks, expected, `${from}〜: 確認${checks}回 / 枠${expected}`);
  }
});

test('2027年1〜3月は毎日5分おきに起動し、4月以降は起動しない(3月末まで止まらない)', () => {
  const f = simulate('2027-01-01T00:00:00Z', '2027-04-01T00:00:00Z');
  assert.equal(f.length, 288 * (31 + 28 + 31));
  assert.equal(simulate('2027-04-01T00:00:00Z', '2027-11-30T00:00:00Z').length, 0);
});
