'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const holidays = require('../src/domain/holidays');
const calendar = require('../src/domain/calendar');
const project = require('../src/domain/project');
const schedule = require('../src/domain/schedule');
const sample = require('../src/infrastructure/sample-project');

test('日本の祝日: 2026 年（振替休日・国民の休日を含む）', () => {
  assert.deepEqual(Object.keys(holidays.ofYear(2026)).sort(), [
    '2026-01-01', '2026-01-12', '2026-02-11', '2026-02-23', '2026-03-20', '2026-04-29',
    '2026-05-03', '2026-05-04', '2026-05-05', '2026-05-06', '2026-07-20', '2026-08-11',
    '2026-09-21', '2026-09-22', '2026-09-23', '2026-10-12', '2026-11-03', '2026-11-23'
  ]);
  assert.equal(holidays.nameOf('2026-05-06'), '振替休日');
  assert.equal(holidays.nameOf('2026-09-22'), '国民の休日');
  assert.equal(holidays.nameOf('2026-10-13'), null);
});

test('日本の祝日: 日曜の祝日の振替と、年ごとの特例', () => {
  const y2025 = holidays.ofYear(2025);
  assert.equal(y2025['2025-02-24'], '振替休日');
  assert.equal(y2025['2025-05-06'], '振替休日');
  assert.equal(y2025['2025-11-24'], '振替休日');
  assert.equal(holidays.nameOf('2021-07-23'), 'スポーツの日');
  assert.equal(holidays.nameOf('2021-10-11'), null);
});

test('稼働日: 土日・祝日・ほかの休みを飛ばして数える', () => {
  // 2026-10-09 は金曜、10/10・10/11 は土日、10/12 はスポーツの日
  const cal = calendar.create('2026-10-09', { extra: ['2026-10-14'] });
  assert.equal(cal.dateAt(0), '2026-10-09');
  assert.equal(cal.dateAt(1), '2026-10-13');
  assert.equal(cal.dateAt(2), '2026-10-15'); // 10/14 はほかの休み
  assert.equal(cal.index('2026-10-13'), 1);
  assert.equal(cal.index('2026-10-11'), 1); // 休みの日は次の稼働日と同じ
  assert.equal(cal.index('2026-10-08'), -1);
  // 2 日の作業: 10/9 に始まり 10/13 に終わる。画面上は 10/9 の頭から 10/13 の終わりまで
  assert.equal(cal.startOf(0), '2026-10-09');
  assert.equal(cal.endOf(2), '2026-10-13');
  assert.equal(cal.startOffset(1), 4);
  assert.equal(cal.endOffset(1), 1); // 1 日目の終わりは休みの前（10/9 の終わり）
  assert.equal(cal.endOffset(2), 5);
  assert.equal(cal.reason('2026-10-12'), 'スポーツの日');
  assert.equal(cal.reason('2026-10-10'), '土曜');
  assert.equal(cal.reason('2026-10-14'), '休み');
});

test('稼働日: 休みの設定を外すと暦日、ほかの休みは期間でも書ける', () => {
  const off = calendar.create('2026-10-09', { weekends: false, national: false });
  assert.equal(off.dateAt(1), '2026-10-10');
  assert.deepEqual(calendar.parseExtra('2026-12-29〜2027-01-03\n2026-11-02, だめな行\n2027-01-03~2026-12-29'),
    ['2026-12-29〜2027-01-03', '2026-11-02']);
  const ny = calendar.create('2026-12-28', { extra: ['2026-12-29〜2027-01-03'] });
  assert.equal(ny.dateAt(1), '2027-01-04');
});

test('日程: どの作業も稼働日に始まり、稼働日に終わる', () => {
  const d = project.normalize(sample('2026-10-12'));
  assert.deepEqual(d.project.nonWorking, { weekends: true, national: true, extra: [] }); // 既定は土日祝を休む
  const r = schedule.analyze(d, { today: '2026-10-12' });
  const cal = r.calendar;
  d.tasks.filter((t) => t.kind === 'task').forEach((t) => {
    const x = r.tasks[t.id];
    [x.startDate, x.finishDate, x.fStartDate, x.fFinishDate].forEach((iso) => assert.ok(cal.isWorking(iso), t.id + ' ' + iso));
  });
  assert.ok(cal.isWorking(r.dates.end));
  // 見積は稼働日なので、暦の上では休みの分だけ長い
  const t5 = r.tasks.t5;
  assert.ok(require('../src/domain/dates').daysBetween(t5.startDate, t5.finishDate) + 1 >= 6);
});

test('休みの設定は読み込みで整え、変更できる', () => {
  const d = project.normalize({ tasks: [], project: { nonWorking: { weekends: false, extra: ['2026-13-01', '2026-12-31'] } } });
  assert.deepEqual(d.project.nonWorking, { weekends: false, national: true, extra: ['2026-12-31'] });
  project.setNonWorking(d, { extra: '2026-12-29〜2027-01-03' });
  assert.deepEqual(d.project.nonWorking, { weekends: false, national: true, extra: ['2026-12-29〜2027-01-03'] });
});

test('稼働日の数え方: 1 日ずつ数えた結果と一致し、遠い日付でもすぐ返る', () => {
  const dates = require('../src/domain/dates');
  const settings = [{}, { weekends: false }, { national: false, extra: ['2026-12-29〜2027-01-03', '2027-02-10'] }];
  settings.forEach((nw) => {
    const cal = calendar.create('2026-10-09', nw);
    const naive = (iso) => {
      let n = 0;
      if (iso >= '2026-10-09') { for (let d = '2026-10-09'; d < iso; d = dates.addDays(d, 1)) if (cal.isWorking(d)) n++; return n; }
      for (let d = iso; d < '2026-10-09'; d = dates.addDays(d, 1)) if (cal.isWorking(d)) n--;
      return n;
    };
    for (let k = -400; k <= 600; k += 7) {
      const iso = dates.addDays('2026-10-09', k);
      assert.equal(cal.index(iso), naive(iso), JSON.stringify(nw) + ' ' + iso);
      assert.equal(cal.dateAt(cal.index(iso)) >= iso, true);
    }
  });
  const t0 = Date.now();
  calendar.create('2026-10-09', {}).index('2206-10-01');
  assert.ok(Date.now() - t0 < 200);
});

test('休み: 種類（週末・祝日・ほかの休み）と、読めない行', () => {
  const cal = calendar.create('2026-10-09', { extra: ['2026-10-14'] });
  assert.equal(cal.kind('2026-10-10'), 'weekend');
  assert.equal(cal.kind('2026-10-12'), 'holiday');
  assert.equal(cal.kind('2026-10-14'), 'extra');
  assert.equal(cal.kind('2026-10-13'), null);
  // 重なりは読めない行ではない
  assert.deepEqual(calendar.invalidExtra('2026-12-29\n2026-12-29, だめ'), ['だめ']);
});
