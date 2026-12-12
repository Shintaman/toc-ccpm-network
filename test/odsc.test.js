'use strict';
// 到達点の ODSC（目的・成果物・成功の基準）: 形をそろえる規則と、一覧の編集
const test = require('node:test');
const assert = require('node:assert/strict');
const odsc = require('../src/domain/odsc');

const c = (text, met) => ({ text, met: !!met });
const D = 'deliverables', S = 'successCriteria';
/** 一覧を変えた結果（断られたら reason） */
const edited = (list, key, op) => { const r = odsc.editList(list, key, op); return r.ok ? r.list : r.reason; };

test('coerce: 改行区切り・文字列の基準を受け取り、空と同じ文を除く（先の印を残す）', () => {
  const o = odsc.coerce({ objective: null, deliverables: ' A \n\nB\nA', successCriteria: ['X', '', { text: 'X', met: true }, { text: ' Y ', met: true }, { text: 'Z', met: 'yes' }, 3] });
  assert.deepEqual(o, { objective: '', deliverables: ['A', 'B'], successCriteria: [c('X'), c('Y', true), c('Z'), c('3')] });
  assert.equal(odsc.has(odsc.coerce({})), false);
  assert.equal(odsc.has(odsc.coerce({ objective: '  ' })), false, '空白だけの目的は書いていないのと同じ');
});

test('editList: 足す・直す・消す・上へ・印', () => {
  const list = [c('A'), c('B', true), c('C')];
  const cases = [
    ['足す（何行かは 1 行ずつ、空行は捨てる）', D, ['a'], { type: 'add', text: 'b\n\n c ' }, ['a', 'b', 'c']],
    ['足す（同じ文は足さない）', D, ['a'], { type: 'add', text: 'a' }, ['a']],
    ['直す（印は残す）', S, list, { type: 'set', i: 1, was: 'B', text: ' B2 ' }, [c('A'), c('B2', true), c('C')]],
    ['直す（空にすると消える）', S, list, { type: 'set', i: 1, was: 'B', text: '  ' }, [c('A'), c('C')]],
    ['直す（改行があればその位置に分ける。印は 1 行めに）', S, list, { type: 'set', i: 1, was: 'B', text: 'B1\nB2' }, [c('A'), c('B1', true), c('B2'), c('C')]],
    ['消す', D, ['a', 'b'], { type: 'remove', i: 0, was: 'a' }, ['b']],
    ['上へ', D, ['a', 'b', 'c'], { type: 'move', i: 2, was: 'c', by: -1 }, ['a', 'c', 'b']],
    ['上へ（先頭は動かない）', D, ['a', 'b', 'c'], { type: 'move', i: 0, was: 'a', by: -1 }, ['a', 'b', 'c']],
    ['下へ', D, ['a', 'b', 'c'], { type: 'move', i: 0, was: 'a', by: 1 }, ['b', 'a', 'c']],
    ['下へ（末尾は動かない）', D, ['a', 'b', 'c'], { type: 'move', i: 2, was: 'c', by: 1 }, ['a', 'b', 'c']],
    ['基準を足す（まだ満たしていない）', S, [c('A', true)], { type: 'add', text: 'B' }, [c('A', true), c('B')]],
    ['直す（ほかの行と同じ文になったら 1 つにまとめ、その行の印を残す）', S, [c('a', true), c('b')], { type: 'set', i: 0, was: 'a', text: 'b' }, [c('b')]],
    ['直す（同じ文になった行が上にあるときも、その行の印）', S, [c('b', true), c('a')], { type: 'set', i: 1, was: 'a', text: 'b' }, [c('b', true)]],
    ['印を付ける', S, list, { type: 'met', i: 2, was: 'C', met: true }, [c('A'), c('B', true), c('C', true)]],
    ['印を外す', S, list, { type: 'met', i: 1, was: 'B', met: false }, [c('A'), c('B'), c('C')]]
  ];
  for (const [name, key, before, op, after] of cases) assert.deepEqual(edited(before, key, op), after, name);
  assert.deepEqual(list, [c('A'), c('B', true), c('C')], '元の一覧は変えない');
});

test('editList: 描いたあとで並びが変わっていても、描いたときの文の行に当てる。なくなっていれば断る', () => {
  // 画面で 3 行め「C」を描いたあと、ほかの人が先頭を消した
  assert.deepEqual(edited([c('B'), c('C')], S, { type: 'met', i: 2, was: 'C', met: true }), [c('B'), c('C', true)]);
  assert.deepEqual(edited(['b', 'c'], D, { type: 'remove', i: 0, was: 'c' }), ['b'], '番号が別の行を指していても、文で探し直す');
  assert.match(edited(['b'], D, { type: 'remove', i: 1, was: 'c' }), /2 番目が見つかりません/);
  assert.match(edited(['a'], D, { type: 'remove', i: 3 }), /見つかりません/, '文を添えないときは番号の範囲で確かめる');
  assert.match(edited(['a'], D, { type: 'met', i: 0, was: 'a', met: true }), /成功の基準だけ/);
  assert.match(edited([], 'objective', { type: 'add', text: 'x' }), /一覧の名前/);
});

test('editList: 置き換える。同じ文の基準は印を残し、空と重複は除く', () => {
  assert.deepEqual(edited([c('A', true), c('B', true)], S, { type: 'replace', texts: ['B', ' ', 'C', 'B'] }), [c('B', true), c('C')]);
  assert.deepEqual(edited([], D, { type: 'replace', texts: [null, 1, 'a'] }), ['1', 'a'], '文でない値は文にし、空は捨てる');
  assert.deepEqual(edited(['a'], D, { type: 'replace', texts: [] }), []);
});

test('merge: 目的はつなぎ（同じなら 1 つ）、一覧は重なりを除いて残すほうの後ろに足す', () => {
  const a = odsc.coerce({ objective: '目的', deliverables: ['共通', 'A'], successCriteria: [c('共通')] });
  const b = odsc.coerce({ objective: '目的', deliverables: ['共通', 'B'], successCriteria: [c('共通', true), c('B', true)] });
  assert.deepEqual(odsc.merge(a, b), { objective: '目的', deliverables: ['共通', 'A', 'B'], successCriteria: [c('共通'), c('B', true)] });
  assert.equal(odsc.merge(odsc.coerce({ objective: 'x' }), odsc.coerce({ objective: 'y' })).objective, 'x\ny');
});

test('noteWith: メモの後ろに ODSC を移す（書いていなければメモのまま）', () => {
  const o = odsc.coerce({ objective: '目的', deliverables: ['成果物'], successCriteria: [c('済み', true)] });
  const note = odsc.noteWith('メモ', o);
  for (const part of ['メモ', '目的: 目的', '- 成果物', '- 済み（満たした）']) assert.ok(note.includes(part), part);
  assert.ok(note.startsWith('メモ'));
  assert.equal(odsc.noteWith('メモ', odsc.coerce({})), 'メモ');
});

test('一覧は、足した文だけで重なりを判定する（constructor などの名前も消えない）', () => {
  const names = ['constructor', 'toString', 'hasOwnProperty', '__proto__', '通常'];
  assert.deepEqual(odsc.coerce({ deliverables: names }).deliverables, names);
  assert.deepEqual(odsc.coerce({ successCriteria: ['constructor'] }).successCriteria, [c('constructor')]);
  assert.deepEqual(edited([], D, { type: 'add', text: 'constructor' }), ['constructor']);
});

test('editList: その行の文だけが変わったか（inPlace）を返す。画面はこれで描き直すかを決める', () => {
  const inPlace = (list, key, op) => odsc.editList(list, key, op).inPlace;
  assert.equal(inPlace([c('A'), c('B')], S, { type: 'set', i: 0, was: 'A', text: ' A2 ' }), true);
  assert.equal(inPlace([c('A'), c('B')], S, { type: 'set', i: 0, was: 'A', text: 'A' }), true, '変わらなくても並びはそのまま');
  // 分けたうえで重なりを除くと、件数は同じでも並びが変わる（件数だけでは見分けられない）
  assert.equal(inPlace([c('A'), c('B')], S, { type: 'set', i: 0, was: 'A', text: 'C\nB' }), false);
  assert.equal(inPlace([c('A'), c('B')], S, { type: 'set', i: 0, was: 'A', text: '' }), false);
  assert.equal(inPlace([c('A'), c('B')], S, { type: 'set', i: 0, was: 'A', text: 'B' }), false);
  assert.equal(inPlace([c('A')], S, { type: 'met', i: 0, was: 'A', met: true }), false);
});

test('editList: 操作が正しくなければ、番号の文言に頼らず断る', () => {
  assert.match(edited(['a'], D, { type: 'shuffle' }), /操作が正しくありません/);
  assert.match(edited(['a'], D, { type: 'remove' }), /番号が正しくありません/);
  assert.match(edited(['a'], D, { type: 'remove', i: 1.5 }), /番号が正しくありません/);
  assert.match(edited(['a'], D, null), /操作が正しくありません/);
});
