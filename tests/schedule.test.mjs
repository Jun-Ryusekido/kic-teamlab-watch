import test from 'node:test';
import assert from 'node:assert/strict';
import { intervalFor, shouldCheck, jstParts } from '../src/schedule.mjs';

// 日本時間で「YYYY-MM-DD HH:MM」を指定して Date にする
const jst = (s) => new Date(s.replace(' ', 'T') + ':00+09:00');

test('日付ごとの間隔(日本時間): 12/18-20=30, 12/21-25=10, 12/26以降=5', () => {
  const exp = { '2026-12-17': null, '2026-12-18': 30, '2026-12-19': 30, '2026-12-20': 30, '2026-12-21': 10, '2026-12-23': 10, '2026-12-25': 10, '2026-12-26': 5, '2027-01-01': 5, '2027-03-31': 5 };
  for (const [d, v] of Object.entries(exp)) assert.equal(intervalFor(d), v, d);
});

test('日付の境界は日本時間の0時(UTCではない)', () => {
  assert.equal(jstParts(new Date('2026-12-20T14:59:00Z')).date, '2026-12-20'); // JST 23:59
  assert.equal(jstParts(new Date('2026-12-20T15:00:00Z')).date, '2026-12-21'); // JST 00:00
  assert.equal(shouldCheck(new Date('2026-12-20T14:59:00Z'), null).intervalMin, 30);
  assert.equal(shouldCheck(new Date('2026-12-20T15:00:00Z'), null).intervalMin, 10);
  assert.equal(shouldCheck(new Date('2026-12-25T14:59:00Z'), null).intervalMin, 10);
  assert.equal(shouldCheck(new Date('2026-12-25T15:00:00Z'), null).intervalMin, 5);
});

// 5分おきに起動される想定で1日ぶんシミュレーションし、確認した時刻(JST)を返す
function simulate(day, { drop = () => false, delayMin = 0 } = {}) {
  let last = null; const checks = [];
  for (let m = 0; m < 24 * 60; m += 5) {
    if (drop(m)) continue;
    const now = new Date(jst(`${day} 00:00`).getTime() + (m + delayMin) * 60000);
    if (jstParts(now).date !== day) continue;
    const g = shouldCheck(now, last);
    if (g.check) { last = g.bucketKey; checks.push(jstParts(now).text.slice(11)); }
  }
  return checks;
}

test('30分おきの日(12/19): 1日48回・毎時 00分台と30分台', () => {
  const c = simulate('2026-12-19');
  assert.equal(c.length, 48);
  assert.deepEqual(c.slice(0, 4), ['00:00', '00:30', '01:00', '01:30']);
  assert.ok(c.every((t) => ['00', '30'].includes(t.slice(3))));
});
test('10分おきの日(12/23): 1日144回', () => {
  const c = simulate('2026-12-23'); assert.equal(c.length, 144); assert.deepEqual(c.slice(0, 3), ['00:00', '00:10', '00:20']);
});
test('5分おきの日(12/27・2027-02-01): 1日288回', () => {
  assert.equal(simulate('2026-12-27').length, 288); assert.equal(simulate('2027-02-01').length, 288);
});

test('確認する回・しない回(30分の日の1時間分)', () => {
  let last = null; const seq = [];
  for (const t of ['2026-12-19 10:00', '10:05', '10:10', '10:25', '10:30', '10:35', '10:55', '11:00']) {
    const now = jst(t.length === 5 ? `2026-12-19 ${t}` : t);
    const g = shouldCheck(now, last); if (g.check) last = g.bucketKey; seq.push(g.check);
  }
  assert.deepEqual(seq, [true, false, false, false, true, false, false, true]);
});

test('起動が抜けても(ドロップ)、同じ枠の次の回が拾う。遅れても1枠1回', () => {
  // 30分の日で 10:00 の回が抜け落ちても、10:05 の回が確認する
  let g = shouldCheck(jst('2026-12-19 10:05'), '2026-12-19#30m#19'); // 直前の枠(9:30台)は確認済み
  assert.equal(g.check, true);
  // 10分の日: 10:20〜10:35 の4回の起動がすべて抜けると、10:20台と10:30台の2枠の確認が失われる(その前後は影響なし)
  const slow = simulate('2026-12-23', { drop: (m) => m >= 620 && m < 640 });
  assert.equal(slow.length, 144 - 2);
  assert.ok(!slow.includes('10:20') && !slow.includes('10:30') && slow.includes('10:10') && slow.includes('10:40'));
  // 1回だけ抜けた場合(10:20の回だけ)は、同じ枠の10:25の回が拾うので欠けない
  assert.equal(simulate('2026-12-23', { drop: (m) => m === 620 }).length, 144);
});

test('停止日(stopAfter)を過ぎたら確認せず ended', () => {
  assert.equal(shouldCheck(jst('2027-03-31 23:55'), null, '2027-03-31').check, true);
  const g = shouldCheck(jst('2027-04-01 00:00'), null, '2027-03-31');
  assert.equal(g.check, false); assert.equal(g.ended, true);
});
test('開始日より前は確認しない', () => assert.equal(shouldCheck(jst('2026-12-17 23:55'), null).check, false));
