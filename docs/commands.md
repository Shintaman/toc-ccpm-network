# コマンド（toc-ccpm-network）

`toc-ccpm-network` は、計画の JSON を画面と同じ規則で読み書きするコマンドです（番号の振り方、循環の拒否、削除のつなぎ直し、新しい版のデータを開かないしくみ、計算結果も画面と同じ）。AI エージェントが JSON を手で書き換えずに済むためのもので、ブラウザで同期中のファイルに使えば、画面にもすぐ反映されます。入れ方は [setup.md](setup.md) を見てください。

行末の `#` から後ろは説明です。ターミナルに貼るときは、`#` の前までにしてください（zsh では `#` もコマンドの一部として渡されます）。

```sh
toc-ccpm-network setup ~/Projects/GitHub/toc-plans   # 計画を集めるフォルダを足す（見せる範囲ごとにいくつでも）
toc-ccpm-network folders           # 計画を集めるフォルダの一覧（folders remove <フォルダ> で外す）
toc-ccpm-network init my-project 'プロジェクト名'   # my-project.json を作る（フォルダが 2 つ以上なら --in <フォルダ>）
toc-ccpm-network plans             # 計画の一覧（フォルダごと）
toc-ccpm-network help              # コマンドの一覧
toc-ccpm-network guide             # エージェント向けの進め方の案内
toc-ccpm-network summary --plan my-project      # 完了予定・バッファ・件数（使い始める前に終わっていた作業は除き、除いた数を添える）
toc-ccpm-network ready --plan my-project        # 着手可能な作業（カンバンと同じ順）
toc-ccpm-network task '#5' --plan my-project    # 1 件とその前工程・後工程
toc-ccpm-network check --plan my-project        # 検証（問題があれば終了コード 2）
toc-ccpm-network add '受入環境を用意する' --after '#6' --before '#16' --days 2 --owner 佐藤 --plan my-project
toc-ccpm-network set '#1' --objective '受注の手入力をなくす' --deliverable '新システム' --deliverable '操作マニュアル' --criterion '全拠点で 1 週間、旧システムなしで回る' --plan my-project   # ゴール・マイルストーンの ODSC
toc-ccpm-network set '#16' --fixed 2026-11-27 --plan my-project   # マイルストーンの固定日（--no-fixed で外す）
toc-ccpm-network done '#7' --actual 4 --plan my-project
toc-ccpm-network remove '#15' --plan my-project # 前工程と後工程はつなぎ直す
toc-ccpm-network split '#8' 設計 実装 --days 2,3 --plan my-project   # 直列に分ける（--parallel で並列）
toc-ccpm-network merge '#9' '#10' --plan my-project   # #10 を #9 にまとめる
toc-ccpm-network roster import --add 佐藤 --plan my-project   # 同じフォルダの名簿の人を担当者として取り込む
toc-ccpm-network serve --plan my-project        # この計画を同じ LAN で共有する
```

- 読む: `summary` / `list` / `ready` / `doing` / `chain` / `task` / `check`
- 書く: `add` / `link` / `unlink` / `set` / `start` / `done` / `remaining` / `remove` / `split`（分ける）/ `merge`（まとめる）/ `tidy`（不要なつながりを外す）/ `member`（担当者の一覧・追加・名前変更・削除）/ `roster import`（名簿を取り込む）
- ODSC（目的・成果物・成功の基準）はゴールとマイルストーンにだけ書けます（`set` / `add --milestone` の `--objective`・`--deliverable`・`--criterion`）。`--deliverable`・`--criterion` は付けた分で一覧を置き換え、`''` で空にします（同じ文の基準は満たした印を残します）。満たした成功の基準は `set '#1' --met 2`（まだに戻すなら `--unmet 2`）で印を付けます。`--kind task` で作業にすると ODSC はメモに移ります（`--note` を一緒に付けても、その後ろに残ります）。番号と印は `task` で読めます。
- 固定日（この日までに到達すると決めた日）もゴールとマイルストーンにだけ付けられます（`set` / `add --milestone` の `--fixed YYYY-MM-DD`、外すのは `set --no-fixed`）。ゴールに固定日を付けると、計画はその日から逆算して組まれます（`summary` の知らせに出ます）。固定日のあるマイルストーンはマイルストーンバッファを持ち、見込みがはみ出すと `check` が問題として知らせ、`summary` に固定日ごとの見込みとはみ出す作業、`task` にそのことが出ます（`--json` では `summary` の `deadlines`、`task` の `fixedOn`・`deadline`・`overflows`）。
- 実行中は、`summary` と `task` にマイルストーンごとのバッファの減り方（画面のバッファ傾向グラフと同じ。バッファはそこまでの最も長い流れ × バッファ率、消費は計画の到達からの遅れ）も出ます（`--json` では `summary` の `milestones`、`task` の `fever`。計画中は出さず、`fever` は `null`）。`fever.bufferUsed` は遅れの日数で、早ければマイナスになります。`fever.retro` が `true` のものは、前工程の作業がみな確定した時点で終わっていたマイルストーンを、見積と着手日・完了日から振り返った値です（進捗は 100%。記録なので計画中も出します）。バッファが 0 日で出せないマイルストーンは、`task` に理由の行が出て、`--json` の `noBuffer` に `{ reason, missingDates }` が入ります（`reason` は `done` 確定した時点で前工程が終わっていた・計画中ならもう終わっている、`none` 前工程に日数のある作業がない、`ratio` バッファ率が 0%、`small` 0.1 日に満たない。`missingDates` は振り返りに要る日付のない作業）。`deadline.bufferUsed`（固定日の手前のマイルストーンバッファへの食い込み。0 からその日数まで）とは別の値です。
- `task` でマイルストーンを見ると、そこまでのチェーン（画面でマイルストーンを選んだときに赤く描く、そこまでの最も長い流れ。同じ長さの流れはすべて含む）を「マイルストーンまでのチェーン N 日: #3、#5」と出します（`--json` では `msChain` に `{ length, tasks, links }`。`links` の `resource` は山崩しのリソース依存か。流れが 0 日なら `null`）。計画中も出します。
- タスクは `#3`（番号）、ID、タイトルの一部で指します。`add` の `--after` と `--before` の間に線があれば、その間に挟みます。
- `--json` で機械向けの出力、`--dry-run` で書き込まずに結果を確かめられます。終了コードは 0 成功 / 1 拒否 / 2 `check` で問題あり。
- 書き込む直前にファイルを読み直し、読んだときから書き換わっていれば上書きしません。
- 計画の確定と計画中に戻すのは、人が画面で行います。

## 読み書きする先

- 計画は、計画を集めるフォルダ（`setup` で足す。自分だけの手元のフォルダ、チームの共有フォルダなど）に `<計画名>.json` として集め、`--plan <計画名>` で指します。計画名はすべてのフォルダを通して重ならないようにします（重なると、どちらも扱わずに断ります）。プロジェクトのリポジトリには計画を置かず、どの作業がどの計画かをエージェントへの案内（`CLAUDE.local.md` など）に書きます。
- 組織で共有する名簿は、計画を集めるフォルダの `_toc-ccpm-network/resources.json` に置きます。フォルダの直下にないので、計画の一覧には出ず、`--plan` でも指せません（[data-format.md](data-format.md#名簿resources)）。
- 扱う計画が 1 つだけのリポジトリでは、`init <計画名> --mark` で目印 `.toc-ccpm-network` を置くと `--plan` を省けます（コマンドは今いるフォルダから親へ向かって目印を探します）。
- `--file` / `--server`（`TOC_FILE` / `TOC_SERVER`）でファイルやサーバーを直接指すこともできます。優先は `--file` / `--server` / `--plan` → `TOC_FILE` / `TOC_SERVER` → 目印です。
- 共有サーバーのデータは `--server http://<IP>:8080`（または `TOC_SERVER`）で操作できます。画面と同じく版番号で、ほかの人の保存を上書きしないようにします。
- エージェント向けの案内は `toc-ccpm-network guide`（[agent-guide.md](agent-guide.md)）にあります。プロジェクトには、それを読ませる数行と、どの作業がどの計画かを書きます（[setup.md](setup.md)）。

## 名簿を取り込む

組織で共有する名簿（[data-format.md](data-format.md#名簿resources)）の人を、計画の担当者として写します。名簿は読むだけで、書くのは計画だけです。名簿を直すのは専用のエディタです。名簿の人をみな計画に入れることはしません（計画ごとに、その計画に関わる人だけを入れます）。画面ではファイルのメニューの「担当者と名簿…」で同じことができます（[usage.md](usage.md#担当者と名簿)）。

```sh
toc-ccpm-network roster import --plan alpha              # 写した人の名前を名簿に合わせる（--dry-run で結果だけ見る）
toc-ccpm-network roster import --plan alpha --add 佐藤 --add 田中  # 名簿の人をこの計画に足す
toc-ccpm-network roster import --plan alpha --all        # 退いていない名簿の人をみな足す
toc-ccpm-network roster import --plan alpha --link 佐藤  # 名簿と同じ名前の「この計画だけの担当者」を、名簿の人としてつなぐ
```

- 名簿は、計画と同じフォルダの `_toc-ccpm-network/resources.json` を読みます（`--file` はそのファイルと同じフォルダ、`--plan` と目印は計画のフォルダ）。共有サーバー（`--server` / `TOC_SERVER`）では、サーバーが配っている計画と同じフォルダの名簿を `GET /api/roster` で読みます。
- もう写した人の名前を名簿に合わせます。名簿の人を担当者として足すのは、`--add <名前>`（繰り返せる）で指した人だけです。`--all` で退いていない人をみな足します。名簿にいない名前・退いた人を指すと断ります。もう写した人を指しても何もしません。何も足さなかったときは、この計画にいない名簿の人を一覧で示します。
- 名簿で退いた人の写しは残し（割り当てを崩さない）、その人が終わっていない作業を担当していれば注意を出します（終わった作業だけなら出しません）。退いた人を新しく写すことはしません。
- 初めて誰かを写したとき、計画に名簿の組織（`rosterOrg`）を記録します。違う組織の名簿は取り込みません（別の組織のフォルダから写した計画）。
- 足す人と同じ名前の、この計画だけの担当者がいると、黙ってまとめずに止めて候補を示します。同じ人なら `--link <名前>` を付けて取り込み直すと、名簿の人としてつなぎます（担当している作業はそのまま。`--link` だけでも、その人を入れます）。同じ名前の別の人なら、`member rename` で名前を変えてから取り込み直します。名前の違う人をつなぐ操作はまだありません。
- `--json` では、足した人（`added`）・名前を合わせた人（`renamed`）・名簿で退き、終わっていない作業を担当している人（`retired`）・つないだ人（`linked`）・この計画にいない名簿の人（`outside`）を返します。止めたときは候補（`conflicts`）を返します。

名簿から写した計画では、`check` と `summary` が写しと名簿を見比べます（名簿を使っていない計画では何も出しません）。名簿にいて計画にいない人は、違いとして知らせません（入れるかは計画ごとに決めるため）。

| 重さ | `check` の行 | 終了コード | 中身 |
| --- | --- | --- | --- |
| 問題 | `問題:` | 2 | 名簿の組織が違う、担当者の `ref` の人が名簿にいない |
| 注意 | `注意:` | 2 | 名簿と名前が違う、名簿で退いた人が終わっていない作業（未着手・作業中）を担当している、名簿が見つからない・読めない・新しい版の形式、名簿の衝突の写しがある |
| 知らせ | `知らせ:` | 変えない | 共有サーバーが古くて名簿を配っていない |

`summary` は、違いがあれば `名簿との違い: 名前が違う N 人・退いた N 人（check で詳しく）` の 1 行を出し、問題と注意を「確かめたいところ」に数えます。
