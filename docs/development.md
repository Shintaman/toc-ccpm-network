# 開発

```sh
npm test
npm run build
node server.js
```

- `npm test`：ドメイン・ユースケース・コマンド・層の依存のテスト（node:test）。
- `npm run build`：`dist/toc-network.html`（1 ファイル版）を作る。`node scripts/build.js --viewer` で見るだけのページの 1 ファイル版（`dist/toc-viewer.html`）、`node scripts/build.js --resources` で名簿のエディタの 1 ファイル版（`dist/toc-resources.html`）を作る。配る形（ページと計画）にするのは `node scripts/site.js`。
- `node server.js`：LAN で共有するサーバー（Node.js のみ、追加パッケージなし）。

設計で決めたことと見送った案は [adr/](adr/README.md)、まだ残っている作業は [検討中.md](検討中.md)、組織で複数の計画とリソースを扱う検討は [multi-project.md](multi-project.md)、このリポジトリの計画をエージェントで進める回し方の案は [agent-flow.md](agent-flow.md) にあります。

ビルドしなくても `index.html` をそのまま開けば動くように、ES Modules ではなく通常の `<script>` で読み込んでいます（`file://` では ES Modules が使えないため）。各ファイルはブラウザでは `window.Toc.<名前>`、Node では `require` で使えます。

試すデータは `--file` で一時フォルダなどを指し、このリポジトリにデータを置かないでください。項目を足して JSON の形式を変えたら、`schema` を上げて [data-format.md](data-format.md) を直します。

## 改善を送るとき

改善はプルリクエストで歓迎します。

> [!IMPORTANT]
> **GitHub の画面ではマージしないでください。** このツールは 1 つの元のリポジトリから、ほかのリポジトリへ写して配っています。写し先の画面でマージすると、元と写しの中身がずれてしまいます。マージはメンテナーが手元で行い、元と写しの両方に送ります。

<details>
<summary>メンテナー向け: プルリクエストを手元で取り込む手順</summary>

例として、プルリクエスト #12 を取り込みます。`<プルリクエストを受けたリポジトリ>` は、そのリポジトリの URL です。

```sh
git switch main
git pull
git fetch <プルリクエストを受けたリポジトリ> pull/12/head:pr-12
git switch pr-12
npm test
git switch main
git merge --no-ff pr-12
git push
git branch -d pr-12
```

- プルリクエストのコミットがそのまま `main` に入るので、GitHub はそのプルリクエストを自動で「Merged」にします。
- コミットをまとめて（squash）取り込んだときは自動で閉じないので、「取り込みました」とコメントして手で閉じます。
- `git push` は、元と写しの両方に送る設定にしておきます（`git remote set-url --add --push origin <URL>` を、元と写しのそれぞれについて実行する）。

</details>

### 版を上げてから配る

`main` を送る（`git push`）と、写しの GitHub Pages や共有サーバー（`server.js`）で開いているメンバーにも、その版が配られます。送る前に、`package.json` の `version` と `src/infrastructure/app-version.js` の `VERSION` を同じ値に上げます（そろっているかは `npm test` が確かめます）。

- 画面はファイルメニューの下に版を出し、配っている `package.json` の版のほうが新しければ「新しい版を配りました」と知らせて、読み直せるようにします。版を上げ忘れると、前の版のまま使っている人に知らせが出ません。
- 上げ忘れは、`main` を送るときに git のフックが止めます（配るファイルが変わったのに版が上がっていないとき。`docs/`・`test/`・`*.md`・ドットで始まる設定だけの変更は止めない）。使うには、clone したあとに 1 回 `git config core.hooksPath .githooks` を実行します。中身は `.githooks/pre-push` と `scripts/check-version.js` です。
- 上げ方の目安: データの形式（`schema`）を上げたときと、機能を足したときは 2 つめの数（`0.2.0` → `0.3.0`）、直しだけなら 3 つめの数（`0.2.0` → `0.2.1`）。

## 構成（クリーンアーキテクチャ）

依存は外から内への一方向だけです（表示層 → アプリケーション層 → ドメイン層）。保存先・読み先（インフラ層）はアプリケーション層が決めた約束を満たす部品として、組み立て役（ファイル版は `src/main.js`、見るだけのページは `src/viewer-main.js`、名簿のエディタは `src/resources-main.js`）から渡します。コマンド（`src/cli`）はドメイン層とアプリケーション層だけを使い、GitHub から計画を組み立てる処理（`src/github`）はドメイン層だけを使います。`test/architecture.test.js` がこの向きを確かめます。

```mermaid
flowchart LR
  subgraph pages["ページ"]
    IX["index.html<br>src/main.js"]
    VW["viewer.html<br>src/viewer-main.js"]
    RS["resources.html<br>src/resources-main.js"]
  end
  PR["表示層<br>src/presentation"]
  AP["アプリケーション層<br>src/application"]
  DM["ドメイン層<br>src/domain"]
  IF["インフラ層<br>src/infrastructure"]
  CL["コマンド<br>src/cli・scripts/toc.js"]
  GH["GitHub から組み立てる<br>src/github・scripts/github-plan.js"]

  IX & VW & RS --> PR --> AP --> DM
  IX & VW & RS -->|組み立てて渡す| IF -->|約束を満たす| AP
  CL --> AP
  GH --> DM
```

ページは 3 つあります。計画のページ 2 つ（[github.md](github.md) の「ページの分け方」）のうち、見るだけのページ（`viewer.html`）は、編集・保存の部品を読み込みません。名簿のエディタ（`resources.html`）は名簿の部品だけを読み込み、計画の部品は読み込みません。共有サーバー（`server.js`）が配るのはファイル版（`index.html`）だけです。

| 層 | ファイル | 役割 |
| --- | --- | --- |
| ドメイン | `src/domain/project.js` | 文書の形と不変条件、読み込み時の検証と旧形式からの移行、番号（`#45`）の読み方と番号での探し方（画面とコマンドで共通）、作業の状態ごとの件数（使い始める前に終わっていた作業は数えない） |
| | `src/domain/members.js` | 担当者の追加・名前変更・削除（名前の重複禁止、削除で担当を外す、名簿から写した担当者は名前を変えない）、担当者ごとの状態の件数 |
| | `src/domain/roster.js` | 組織で共有する名簿（`kind: "resources"`）の形と読み込み時の検証（組織や人の ID が壊れた名簿は直さずに断る）、人の追加・名前変更・退かせる（消さない）・戻す、名簿を直せる人（`editors`。人の ID で指す）の置き換え。ID はでたらめな文字列。置き場所の名前（`DIR`・`FILE`）と衝突の写しの見分け方（`isCopyName`）もここで決める。名簿かどうかの判定（`isRoster`）もここ。読み書きと画面は名簿のエディタ（`roster-service.js`・`roster-store.js`・`roster-editor.js`）とコマンド（`scripts/plans.js`） |
| | `src/domain/roster-import.js` | 名簿を計画に取り込む（写した人の名前を名簿に合わせる・指した人だけを写す・退いた人は残す・同じ名前の独自の担当者は止めて `--link` でつなぐ・違う組織は断る）と、写しと名簿の見比べ（名前が違う・退いた・名簿にない ref・組織が違う、名簿がない・読めない。名簿にいて計画にいない人は知らせず一覧で返す）、名簿の人ごとの計画との関わり（`people`。画面の入れる・外す・つなぐの出し分け）。名簿を探して読むのは呼ぶ側 |
| | `src/domain/network.js` | タスクと「原因と結果」のつながり（循環の禁止、分割・統合）。段の数え方（`levels`）と、残す作業だけにしたつながり（`contract`。隠した作業を飛ばしてつなぐ）も持つ |
| | `src/domain/odsc.js` | ゴール・マイルストーンの ODSC（目的・成果物・成功の基準）の形と、一覧の編集（画面とコマンドで共通）、作業のメモへ移す文（移すのは `project.js`） |
| | `src/domain/schedule.js` | CCPM の計算（担当者の重なり解消、チェーン、バッファ、進捗（ゴールとマイルストーンごとのバッファ傾向。バッファのないマイルストーンの理由と、確定前に終わった作業の振り返り）、固定日に合わせた配置（納期からの逆算・マイルストーンバッファ）、固定日と見込みの比べ・はみ出す作業、マイルストーンまでのチェーン `msChain`）。チェーンが決まったあとの計画の位置と、間（`gap`）・チェーンの先頭（`chainHead`）の印は `place` だけが決め、`analyze` はその結果を写し、見込み（`forecast`）は印を読む。結果は作業の並び順に依らない（番号順に回し、取り合いはチェーン上 → 余裕 → 番号で決める） |
| | `src/domain/dates.js` | 暦日の計算 |
| | `src/domain/holidays.js` | 日本の祝日（振替休日・国民の休日を含む） |
| | `src/domain/baseline.js` | 確定した計画（実行中に固定する日数と確定日、確定の記録） |
| | `src/domain/calendar.js` | 稼働日のカレンダー（休みを飛ばして数え、日付と画面上の位置に直す） |
| アプリケーション | `src/application/project-service.js` | ファイル版のユースケースの窓口。操作（ODSC の一覧の編集、名簿の取り込みを含む）・元に戻す・変更の通知 |
| | `src/application/sync-service.js` | 保存と同期（まとめて保存、他の人の変更の取り込み、衝突の解決） |
| | `src/application/backup-service.js` | 以前の版の控え（いつ取るか、上限、戻す。ファイルごとに分け、ほかのファイルの控えには戻さない） |
| | `src/application/file-sync-service.js` | 手元のファイルと同期（開く・新しく保存・つなぎ直す・最近のファイル・閉じる）。内容を差し替える直前に、内容がどのファイルのものか（`file-scope.js`）を変え、つなぎ直すときはこのタブのファイルを選ぶ |
| | `src/application/file-scope.js` | このタブの内容がどのファイルのものか（ブラウザへの保存と控えをファイルごとに分ける鍵。タブごとに覚える） |
| | `src/application/history.js` | 元に戻す・やり直す |
| | `src/application/roster-watch-service.js` | 計画の画面で名簿を読み、見張る。手元のファイルと同期しているときは選んだ名簿のファイル（その計画と一緒に覚え、次に開いたら読み直す。許可が要れば「名簿を読み直す」を待つ）、共有サーバーではサーバーの名簿を、開いたときと 4 秒ごとに読み、ドメイン層の「名簿の見つかり方」にして、変わったときだけ知らせる。名簿でないファイルは使わない。覚えて読み直せないブラウザでは選んだ中身を 1 回だけ読む |
| | `src/application/roster-service.js` | 名簿のエディタのユースケース。名簿を開く・新しく作る（既に名簿があれば書かずに開く。中に入りすぎたフォルダ・読めない名簿は断る）・閉じる（前回の名簿は忘れない）・直す（ドメイン層の `roster.js` を呼ぶ）・保存する。保存は「保存」を押したときだけで、外で変わっていれば上書きせずに知らせ（読み直すかは利用者が選ぶ）、外の中身が名簿として読めなければ断る。保存の途中で直した分は保存済みにしない |
| | `src/application/plan-reader-service.js` | 見るだけのページのユースケース。計画を開く・読み直す・切り替える（追い越された読み込みは捨てる、新しい形式は開かない、中身が同じなら取り込まない。見積のない作業の印が変わったときは取り込む）、計画中の計算を今日の分だけ覚える |
| インフラ | `src/infrastructure/browser-cache.js` | このブラウザへの保存（同期しているファイルごとに分ける形と、一覧から外れたファイルの分の片付けも） |
| | `src/infrastructure/file-repository.js` | JSON ファイルの読み書きと、前回・最近のファイルの記憶（IndexedDB）。保存の直前に外の中身を読み直す。`opts.accepts` を渡すと、外の中身が JSON として読めない・受け付けない種類のとき上書きせずに断る（渡さない計画の画面は上書きする）。最近のファイルの行には、その計画と一緒に読む名簿の取っ手も覚える（`rosterOf`・`setRoster`） |
| | `src/infrastructure/roster-reader.js` | 計画の画面が名簿を読む先（`roster-watch-service.js` の約束を満たす。読むだけ）。選んだ名簿のファイルを更新日時と大きさが変わったときだけ読み、読む許可を確かめる（尋ねるのはボタンを押したときだけ）。覚えるのは `file-repository.js` の最近のファイルの行。共有サーバーでは `GET api/roster` |
| | `src/infrastructure/roster-store.js` | 名簿のファイルの置き場（`roster-service.js` の約束を満たす）。読み書きは `file-repository.js` を使い、外の中身が名簿（`roster.isRoster`）でなければ上書きしない。最後に開いた名簿だけを、計画の画面とは別の IndexedDB（`toc-ccpm-network-resources`）に覚える。新しく作るときは計画を集めるフォルダを選んでもらい（`showDirectoryPicker`）、名簿の場所（`roster.js` の `DIR`・`FILE`。`_toc-ccpm-network/resources.json`）を探してなければ作る（保存の窓は既にあるファイルを選んだ時点で空にするため使わない） |
| | `src/infrastructure/server-repository.js` | LAN サーバー（`server.js`）との同期 |
| | `src/infrastructure/sample-project.js` | 初回のサンプル |
| | `src/infrastructure/app-version.js` | ツールの版と、配っている場所（Pages・共有サーバー）にある新しい版の見つけ方・読み直し方 |
| | `src/infrastructure/plan-feed.js` | 見るだけのページの隣の `plans/` から、組み立てた計画と組み立ての記録を読む（書かない）。`plan-reader-service.js` の約束を満たす |
| 表示 | `src/presentation/plan-view.js` | ファイル版と見るだけのページで共通の描き分け（タブと凡例を描く。ページには空の入れ物だけを置く。タブの切り替え・担当者の絞り込み・完了を隠す・番号で箱を探す・選択・押した所・拡大縮小・横の縮尺（日・週・月）・一覧とカンバンのクリック）。ページごとに違うこと（ヘッダー・パネル・案内の文・ファイル版だけの操作）は引数で受け取る |
| | `src/presentation/controller.js` | ファイル版の画面の出来事をユースケースにつなぎ、変更を受けて描き直す（描き分けは `plan-view.js`） |
| | `src/presentation/viewer-controller.js` | 見るだけのページの操作（計画の切り替え・30 秒ごとの読み直し・書き出し）。描き分けは `plan-view.js`、読む決まりは `plan-reader-service.js` に任せ、結果を見せるだけ。`test/viewer-controller.test.js` が偽の画面で、2 つのコントローラーと `plan-view.js` を動かして確かめる |
| | `src/presentation/viewer-panel.js` | 見るだけのページの右側のパネル（入力欄なし。イシューへのリンク、推し量った状態の印、見積のない作業の「見積なし」、ODSC、組み立ての警告）。組み立ての記録の見積のない作業を、ビューが引けるように番号から id に読み替える。ファイル版の計画を置いたサイトでは、説明を PM の計画向けに変え、メモの `チケット:` の行をチケットへのリンクにする（ID がイシューの作業は、そのイシューも開ける） |
| | `src/presentation/*-view.js`（`summary-view.js` はゴール・マイルストーンの線と担当者別の進捗）, `inspector.js`, `header.js`, `node-card.js`, `gantt-parts.js` | 文書と計算結果から HTML/SVG を組み立てるだけの部品（`gantt-parts.js` は日程・担当者別・サマリーで共用する目盛り（横の縮尺 `ctx.timeScale` で日・週・月）・バッファの位置・見込みの線・固定日の線とはみ出した帯）。`inspector.js` はファイル版だけ（右パネル。何も選ばないとゴール、マイルストーンを選ぶとそのマイルストーンのバッファ傾向グラフ。ネットワーク図はそのとき、`msChain` を赤く描く。担当者の欄は件数と「開く」だけ。管理は `members-window.js` の窓）、ほかは 2 つのページで共通。見るだけのページでは `ui.fixed` を受けて、編集の取っ手（カンバンのドラッグ、ネットワーク図の箱の「前工程を追加」「後工程を追加」）を描かない |
| | `src/presentation/network-layout.js` | 逆算ネットワーク図の配置と配線（DOM を使わない幾何計算） |
| | `src/presentation/view-context.js`, `format.js` | 描く部品に渡すもの（文書・計算結果・選択、見るだけのページでは見積のない作業）のまとめ（固定日の比べと、はみ出す作業の説明の文も）と、表示用の書式（見積のない作業の「見積なし」と説明の文も。ビューはここから引く） |
| | `src/presentation/viewport.js`, `shell.js` | 移動・拡大縮小、お知らせとダイアログ（`shell.js` は名簿のエディタも使う） |
| | `src/presentation/members-window.js` | ファイル版の「担当者と名簿…」の窓の中身（担当者の名前の変更・並べ替え・削除・追加、名簿を選ぶ・読み直す、名簿との違いと名前を合わせる、名簿の人を入れる・外す・同じ人としてつなぐ）と、右のパネルの「気になる点」に出す名簿の 1 行。規則はドメイン層（`members.js`・`roster-import.js`）を呼ぶだけ。閲覧モードでは違いの一覧だけ。`test/roster-watch.test.js` と `test/viewer-controller.test.js` が確かめる |
| | `src/presentation/roster-editor.js` | 名簿のエディタの画面（上に「直す人: …」、人を足す・名前を変える・退かせる・戻す、直す人のチェック、保存と知らせ）。`test/roster-editor.test.js` が偽の document で、本物のサービスと置き場を動かして確かめる |
| 組み立て | `index.html`, `src/main.js` | ファイル版のページと、部品をつないで起動する。新しいタブで開くファイル（`?file=`）を読み・作り、タブごとの置き場（sessionStorage）を渡す。名簿の見張り（`roster-watch-service.js` に `roster-reader.js` を組み込んだもの）も画面に渡す。`test/main.test.js` が偽の window で起動して確かめる |
| | `resources.html`, `src/resources-main.js` | 名簿のエディタ（Chrome / Edge）と、部品をつないで起動する。計画の部品は読み込まない。共有サーバーでは配らず、計画の画面からのリンクもまだない |
| | `viewer.html`, `src/viewer-main.js` | 見るだけのページ（GitHub ビュー版）と、部品をつないで起動する。編集・保存の部品（`project-service.js`・同期・控え・ブラウザの保存・ファイル同期・共有サーバー・`controller.js`・`inspector.js`）は読み込まない |
| コマンド | `src/cli/commands.js` | コマンドの中身（アプリケーション層を呼ぶだけ）。名簿は `run` の `roster` で受け取る |
| | `scripts/toc.js` | コマンドの入口。ファイル・サーバーの読み書きと、部品の組み立て。`check`・`summary`・`roster` では、計画と同じフォルダの名簿（共有サーバーなら `GET /api/roster`）も読んで渡す |
| | `scripts/target.js` | 読み書きする先の決め方（ファイルに触れない） |
| | `scripts/plans.js` | 計画名の規則（サイトに置ける名前の規則 `servedName` も）、計画を集めるフォルダ（複数）と計画の探し方、目印、個人の設定、フォルダの中の名簿の場所（`_toc-ccpm-network/resources.json`。名前は `roster.js` から）と読み方（中身は `roster.normalize` で確かめる）、衝突の写しの一覧、コマンドと共有サーバーで共通の名簿の形（`rosterState`）。`test/plans.test.js` が名簿の場所と、名簿が計画の一覧に出ないことを確かめる |
| | `scripts/files.js` | ファイルの書き込み（途中で失敗しても書きかけを残さない） |
| GitHub | `src/github/issue-plan.js` | イシューの項目から計画の JSON を組み立てる（本文のブロックの読み方、状態・種類・つながりの決め方、警告）。ドメイン層だけを使い、GitHub にも画面にも触れない（[github-format.md](github-format.md)） |
| | `scripts/github-plan.js` | GitHub の GraphQL でイシューを読み、組み立てて `plans/` に書き出す入口。`toc-ccpm-network` コマンドとは別で、GitHub を読むのはここだけ |
| 配る | `scripts/build.js` | 1 ファイル版（`dist/toc-network.html`・`dist/toc-viewer.html`・`dist/toc-resources.html`）を作る。まとめる処理（`bundle`）は `site.js` も使う |
| | `scripts/site.js` | 配るサイトのフォルダ（見るだけのページの 1 ファイル版・`package.json`・`plans/`）をつくる。`--config` を渡すと `github-plan.js` でイシューから計画を組み立て、`--plan-file` を渡すとファイル版の計画の JSON をそのまま置く。Pages・Codespaces・手元はどれもこれを配る |
| | `scripts/view.js` | `site.js` でつくったサイトのフォルダを手元か Codespaces で開く小さなサーバー（`index.html`・`package.json`・`plans/` の計画だけを、手元の名前と Codespaces の転送の名前で来た要求にだけ配る） |
| | `.github/workflows/publish.yml` | 共通のワークフロー。ダッシュボードのリポジトリ（同じリポジトリに置くならプロジェクトのリポジトリ）から呼ばれ、ツールを取ってきて `site.js` でサイトをつくる。`pages: true` なら Pages に配る（[github-setup.md](github-setup.md)） |
| | `scripts/check-version.js` | 配る前に版を上げたか確かめる（`.githooks/pre-push` から呼ぶ） |
| 共有サーバー | `server.js` | LAN で共有するサーバー（版番号で上書きを防ぐ）。`GET /api/roster` で、データと同じフォルダの名簿を毎回読んで配る（読むだけ） |
| | `server/backups.js` | 共有サーバーの過去の版を残す・選ぶ（1 時間に 1 つ、24 時間・30 日の残し方） |

### 計算の規則を変えるとき

`src/domain/schedule.js` の計算を変えるときの確かめ方（0.14.0 と、並び順に依らなくした回でうまくいった進め方）。

- **前の版と並べる**: 直す前の版を `git archive <コミット> src | tar -x -C <一時フォルダ>` で取り出し、乱数の計画で新旧の `analyze` を並べる。
  - 乱数の計画に混ぜるもの: ゴール 1〜2、マイルストーン（固定日あり/なし）、todo/doing/done、0 日の作業、担当なし、山崩しあり/なし、休みあり/なし、計画中と実行中、今日をずらす、実行中に固定日を変える。ID は実際の形（`t1`, `t2`, …, `t10`）にする（文字の順と番号の順が食い違う）。
  - 見ること: 変えるつもりのない計画で違いが 0 件か。固定日の比べ（`deadlines` の state・over）が悪くならないか。計画の位置が後ろへ動かないか。担当の重なりが増えないか。完了の見込みとチェーンの長さ。
  - 並び順: 作業とつながりの並びを入れ替えて、結果が変わらないか（[ADR 0009](adr/0009-results-do-not-depend-on-task-order.md)）。結果は ID で並べ直して比べる（`res.tasks` のキーの並びは番号順）。
- **わざと壊す**: 直した所を 1 つずつ壊し、足したテストが落ちることを確かめる。リポジトリの写し（`.git` を除く）で行う（写しでは「配る前の確かめ: 日本語のファイル名の docs」のテストが必ず落ちる）。テストが落ちなければ、壊した版と今の版を乱数の計画で並べ、結果が変わる場面があるかを見る（変わらなければ、その所は結果に効いていない）。
- **実際の計画で見る**: 固定日のあるマイルストーンが複数ある実際の計画で、前の版のコマンドと `summary`・`list`・`chain` の `--json` を比べる（読むだけ）。マイルストーンと完了の見込みの日付が変わらないことを確かめる。
- **レビュー**: 計算の規則を変えた周の依頼には、「直す前の版と比べて結果が悪くなる入力がないか」を必ず入れる。

### あとで直すこと

- `src/domain/schedule.js` の `fitFixed` の後ろからの段は、山崩しのとき、ほかの作業の寄せる前の位置をすべて避けるので、寄せ方が控えめになることがある（前からの段で位置が決まった作業の元の位置は空ける）。それで固定日をはみ出す例は見つかっていない。
- 確定した日（何も進めていない）でも、作業の見込み（`fFinish`）が計画（`finish`）と食い違う計画がある。乱数の計画（休みなし・山崩しあり/なし・固定日あり/なし）2000 件のうち 39 件で、マイルストーンのバッファ消費（`tasks[id].fever`）が確定した直後から 0 にならず、そのうち 20 件はゴールのバッファ消費も 0 にならない。中には、固定日の寄せやチェーンを前へ寄せた計画で、マイルストーンや 0 日の作業が前工程の完了より前に置かれる例がある（確定した直後に消費 800% と出たものがあった）。配置（`place` / `fitFixed`）と見込み（`forecast`）のどちらを合わせるかを決めてから直す。
- マイルストーンの振り返り（`schedule.js` の `retro`）は、要らないと分かって完了にした作業（[agent-guide.md](agent-guide.md) の「着手の前に準備する」で勧めている）を、本当に終えた作業と区別できない。前工程のない作業なら着手日がないので振り返れず、前工程のある作業なら完了にした日までを遅れとして数える（見積 3 日の作業を 13 日後に外すと 10 日遅れ・要対策）。区別するには「外した作業」の印をデータに足す（`schema` を上げる）。

### 見るだけのページを配る流れ

```mermaid
flowchart LR
  IS[("イシュー")]
  GP["github-plan.js<br>issue-plan.js"]
  BD["build.js<br>bundle"]
  ST["site.js"]
  SI[("サイトのフォルダ<br>index.html・package.json<br>plans/")]
  PG["Pages<br>publish.yml"]
  CS["Codespaces・手元<br>view.js"]

  IS --> GP --> ST
  BD --> ST --> SI
  SI --> PG
  SI --> CS
```

- どこで見ても同じサイトのフォルダを配るので、ビルドで起きる不具合は手元でも見つかる。`test/site.test.js` が、偽の GitHub の応答でサイトをつくり、見るだけのページの読み手（`plan-feed.js`・`plan-reader-service.js`）で開けるかを往復で確かめる。
- 共通のワークフロー（`.github/workflows/publish.yml`）の作り（ジョブが 2 つで片方だけ動く、手順をアンカーで写す）は `test/publish-workflow.test.js` が確かめる。権限・環境・課金は GitHub の側の動きなので、publish.yml を変えたら、`main` に入れる前にブランチを指して、ダッシュボードのリポジトリから Pages あり・なしの両方で 1 回ずつ動かす。
- 画面を直したときは、手元でも `site.js` でつくり直してから `view.js` で見る（[github-setup.md](github-setup.md) の「手元で見る」）。
