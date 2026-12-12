# CLAUDE.md

TOC の「必要条件で遡る」逆算ネットワーク図と CCPM（クリティカルチェーン・バッファ）を扱うブラウザツール。プロジェクトは 1 つの JSON にまとまり、人と Claude Code の共通の作業台になる。利用者とのやりとりは日本語で行う。

## プロジェクトの JSON を操作するとき

**JSON を手で書き換えず、コマンドを使う。** コマンドの使い方と TOC の進め方は、`guide` コマンドが出力する案内（[docs/agent-guide.md](docs/agent-guide.md)）にある。ツールを使うプロジェクトのリポジトリのエージェントにも同じ案内を届けるため、本体はそちらに 1 つだけ置く。

@docs/agent-guide.md

このリポジトリの中では `toc-ccpm-network` の代わりに `node scripts/toc.js` で呼べる（`npm link` していなくてよい）。試すデータは `--file` で一時フォルダなどを指し、このリポジトリにデータを置かない。ほかのプロジェクトで使う手順は [docs/setup.md](docs/setup.md)。

## 開発

```sh
npm test            # node:test（ドメイン・ユースケース・コマンド・層の依存）
npm run build       # dist/toc-network.html（1 ファイル版）
node server.js      # LAN で共有するサーバー
```

- **`main` を送る（`git push`）前に、版を上げる。** `package.json` の `version` と `src/infrastructure/app-version.js` の `VERSION` を同じ値にする。送ると写しの Pages や共有サーバーで開いているメンバーに配られ、画面は新しい版を見つけると「新しい版を配りました」と知らせる。上げ忘れは `.githooks/pre-push` が止める（`git config core.hooksPath .githooks` で使う。上げ方の目安は [docs/development.md](docs/development.md)）。
- コマンド名 `toc-ccpm-network` は `package.json` の `bin`、プロジェクトに置く目印の名前は `scripts/plans.js` の `MARKER`、計画を集めるフォルダ（複数。`setup` で足し `folders remove` で外す）は `~/.config/toc-ccpm-network/config.json` の `plans`（環境変数 `TOC_PLANS` で上書き）。変えるときは docs も直す。
- `guide` は計画の一覧（`scripts/toc.js` の `guide()` が作る）を先頭に付けて `docs/agent-guide.md` を出力する。一覧の読み方を含め、案内の文はこのファイルだけに書く。
- 読み書きする先の優先順位は `scripts/target.js`、計画名の規則・計画を集めるフォルダ・目印・個人の設定は `scripts/plans.js` にまとめる（`scripts/toc.js` はそれを組み立てるだけ）。

- ファイルごとの役割の表は [docs/development.md](docs/development.md)。ファイルを足したり役割を変えたりしたら直す。README は使う人の入口なので、開発の話は docs に書く。
- 層: `src/domain` → `src/application` → `src/infrastructure`（保存先）→ `src/presentation`（画面）。組み立ては `src/main.js`。コマンドは `src/cli`（ドメインとアプリケーション層だけを使う）。依存の向きは `test/architecture.test.js` が確かめる。
- ビルドなしで `index.html` を `file://` で開けるよう、ES Modules ではなく `<script>` と `window.Toc.<名前>` を使う。Node では `require`。
- 項目を足して形式を変えたら `schema` を上げ、`docs/data-format.md` を直す。
