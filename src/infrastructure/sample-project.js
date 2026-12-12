/* インフラ層: 初回表示用のサンプル（架空のプロジェクト）。開始日は今日の 7 日前にずらす。 */
(function (root, factory) {
  var m = factory();
  if (typeof module === 'object' && module.exports) module.exports = m;
  else (root.Toc = root.Toc || {}).sampleProject = m;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  function sample(today) {
    var d = today ? new Date(today + 'T00:00:00') : new Date();
    d.setDate(d.getDate() - 7);
    var base = d.getTime();
    function day(n) {
      var x = new Date(base);
      x.setDate(x.getDate() + n);
      return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
    }
    var start = day(0);
    return {
      schema: 6,
      project: { name: 'サンプル: 新しい受発注フローの本番稼働', bufferRatio: 0.5, startDate: start, leveling: false, rosterOrg: null },
      members: [
        { id: 'm1', name: '佐藤', ref: null },
        { id: 'm2', name: '田中', ref: null },
        { id: 'm3', name: '鈴木', ref: null }
      ],
      tasks: [
        { id: 'g1', kind: 'goal', title: '新しい受発注フローで全拠点が業務を回せている',
          objective: '受注の手入力と転記をなくし、受注から出荷までの日数を縮める',
          deliverables: ['設定とデータ移行を済ませた新しい受発注システム', '操作マニュアル', '拠点ごとの問い合わせ窓口'],
          successCriteria: ['全拠点で 1 週間、旧システムを使わずに受注から出荷まで回せた', '問い合わせ窓口で受けた不具合がすべて片付いている'] },
        { id: 't1', title: '本番切替と稼働確認', duration: 3, ownerId: 'm1', status: 'todo' },
        { id: 't2', title: '利用者トレーニングを実施', duration: 2, ownerId: 'm2', status: 'todo' },
        { id: 't3', title: '操作マニュアルを作る', duration: 4, ownerId: 'm2', status: 'todo' },
        { id: 't4', title: '受入テストで合格', duration: 5, ownerId: 'm3', status: 'todo' },
        { id: 't5', title: 'システム設定とデータ移行', duration: 6, ownerId: 'm1', status: 'todo' },
        { id: 't6', title: '新フローの要件を関係者と合意', duration: 4, ownerId: 'm3', status: 'doing', remaining: 3, startedOn: day(4) },
        { id: 't7', title: '現行フローと困りごとを調べる', duration: 3, ownerId: 'm3', status: 'done', actual: 4, startedOn: day(0), finishedOn: day(4) },
        { id: 't8', title: '移行するマスタデータを整理', duration: 5, ownerId: 'm2', status: 'doing', remaining: 2, startedOn: day(0) },
        { id: 't9', title: 'トレーニングの会場と日程を押さえる', duration: 1, ownerId: 'm2', status: 'todo' },
        // 以下は担当者の作業が重なる例（山崩しを試すため、田中さん・佐藤さんに作業を寄せている）
        { id: 't10', title: 'トレーニング用の練習データを作る', duration: 3, ownerId: 'm2', status: 'todo' },
        { id: 't11', title: '拠点ごとの問い合わせ窓口を決める', duration: 2, ownerId: 'm2', status: 'todo' },
        { id: 't12', title: '帳票と画面の権限を設定', duration: 4, ownerId: 'm1', status: 'todo' },
        { id: 't13', title: '関係部署へ切替日を周知', duration: 2, ownerId: 'm1', status: 'todo' },
        { id: 't14', title: '受入テストのシナリオを作る', duration: 3, ownerId: 'm3', status: 'todo' },
        // 途中の到達点（マイルストーン）
        // 固定日の例: 通しの確認に外部の監査が立ち会う日が決まっている（見込みがはみ出すように置いている）
        { id: 'ms1', kind: 'milestone', title: '新システムで受注から出荷まで通しで動く', fixedOn: day(16),
          successCriteria: ['受入テストの項目がすべて合格している'] }
      ],
      links: [
        { from: 't1', to: 'g1' },
        { from: 't2', to: 'g1' },
        { from: 't4', to: 't1' },
        { from: 't3', to: 't2' },
        { from: 't9', to: 't2' },
        { from: 't5', to: 'ms1' },
        { from: 'ms1', to: 't4' },
        { from: 't6', to: 't3' },
        { from: 't6', to: 't5' },
        { from: 't7', to: 't6' },
        { from: 't8', to: 't5' },
        { from: 't10', to: 't2' },
        { from: 't8', to: 't10' },
        { from: 't11', to: 't1' },
        { from: 't12', to: 'ms1' },
        { from: 't13', to: 'g1' },
        { from: 't14', to: 't4' },
        { from: 't6', to: 't14' }
      ]
    };
  }
  return sample;
});
