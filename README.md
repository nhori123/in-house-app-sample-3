> **これまでの流れ**
>
> 以前作成した「[in-house-app-sample-api-crud2](https://github.com/nhori123/in-house-app-sample-api-crud2)」の改良版として、新しく書き直したプロジェクトです。
>
> 以前はHonoで業務用のAPIを作っていましたが、今回は独自の業務APIは作らず、SupabaseのData APIとEdge Functionsを利用する方針にしました。
>
> 今回は、CodexとClaude Codeで利用した[AGENTS.md](AGENTS.md)を公開しています。進め方の考え方は前作と同じですが、今回の構成に合わせてルールを見直しています。
>
> 今回も、AIにタスクを作らせ、一つずつ人間が確認・理解しながら、AIと一緒に開発を進められるようにしています。よければご利用ください。

# 社内業務アプリの基本構成サンプル

Microsoftアカウントでログインし、データの一覧・追加・編集・削除ができる、社内業務アプリのサンプルです。Astro、Supabase、Cloudflare Workersで作っています。

100名未満の組織で使う社内業務アプリを想定し、ログイン、画面の保護、データの操作、利用者の権限という**土台の部分**を検証しています。顧客管理や日報などの業務機能は含みません。

> **使う前に必ず読んでください**
> 依存パッケージに、**未対応の脆弱性警告（高4・中4、2026-12-13時点）**があります。本番で使う前に更新と確認をしてください。不具合や本番前に決めることも含めて、[既知の課題と注意事項](docs/既知の課題.md)にまとめています。

## 特徴

- **業務データ用のAPIサーバーを作らない**：画面（ブラウザー）から、Supabaseが用意するData APIを直接呼びます。データを守る役割は、データベース側の権限設定（GRANTとRLS）が担います。
- **まとめて処理する部分だけ関数を使う**：CSVでの一括追加のように、全件を確かめてから保存したい処理には、Supabase Edge Functionsを使います。
- **ログイン前に画面を渡さない**：ログインと利用の可否をサーバー側で確かめてから、業務画面のHTMLを返します。

「サーバーの処理がまったくない」わけではありません。画面の生成、ログイン、画面の保護は、Cloudflare Workers上のAstroが担当します。

### 前作との違い

以前公開した[in-house-app-sample-api-crud2](https://github.com/nhori123/in-house-app-sample-api-crud2)を見直し、新しく書き直したものです。前作を知らなくても、このリポジトリだけで使えます。

どちらも「Microsoftアカウントでログインする社内業務アプリのサンプル」ですが、データの読み書きの通り道が違います。

| | 前作 | このリポジトリ |
| --- | --- | --- |
| データの読み書き | 画面 → **自作のAPI**（Honoというライブラリで作成）→ データベース | 画面 → **Supabaseが用意するAPI** → データベース |
| CSVでの一括追加 | なし | Supabase Edge Functions |
| 自分で作って保守するもの | 画面と業務用API | 画面と、必要な関数だけ |
| 特に注意すること | APIの中で権限を正しく確認する | データベースの権限を正しく設定する |

自作のAPIを減らして保守するものを少なくする代わりに、データベースの権限設定がより重要になります。

## できること

| 画面 | URL | 内容 |
| --- | --- | --- |
| ログイン | `/login/` | Microsoft Entra IDのアカウントでログイン |
| ダッシュボード | `/dashboard/` | ログイン後の入口（中身は見本） |
| Sample | `/sample/` | 1項目だけのデータの一覧・追加・編集・削除と、CSVでの一括追加（最大100件）。新しい画面を作るときのひな形 |
| 部署管理 | `/departments/` | 最大3階層の部署の登録・編集・異動・削除 |
| ユーザー管理 | `/user-profiles/` | 利用者の表示名・表示順・所属部署の編集、利用の停止・再開 |

`/`は、ログインの失敗時にも使う固定のエラー画面です。故障ではありません。

ログインしていて利用が有効な人は、原則としてすべての業務データを操作できます。部署や役職による制限、管理者と一般利用者の区別はありません。

## 現在の段階

上の機能は実装済みで、ローカルと検証用のCloudflare Workers・Supabase・Entra IDで動作を確認しています。本番での利用実績はありません。確認した範囲と未確認の範囲は[検証方針](docs/検証方針.md)を参照してください。

## 技術構成

```text
ブラウザー
  ├─ 画面の表示・ログイン ──→ Cloudflare Workers（Astro）
  ├─ データの読み書き ──────→ Supabase Data API ──→ PostgreSQL（GRANT・RLSで保護）
  └─ CSV一括追加 ───────────→ Supabase Edge Functions ──→ PostgreSQL

ログイン：Supabase Auth ──→ Microsoft Entra ID
```

`package-lock.json`で固定している主な版は次のとおりです。

| 用途 | 技術 | 版 |
| --- | --- | --- |
| アプリ | Astro | 7.4.4 |
| 配置先への対応 | `@astrojs/cloudflare` | 14.4.3 |
| 配置ツール | Wrangler | 4.156.0 |
| 画面 | Bootstrap | 5.3.8 |
| 画面 | Sass | 1.107.1 |
| 一覧表 | Tabulator | 6.7.1 |
| 一覧表の型 | `@types/tabulator-tables` | 6.3.6 |
| Supabaseとの通信 | `@supabase/supabase-js` | 2.118.0 |
| ログイン状態の管理 | `@supabase/ssr` | 0.12.7 |
| CSVの解析 | `csv-parse` | 7.0.3 |
| テスト | Vitest | 5.1.0 |

## 動作環境

- Node.js 22.23.4以上
- Supabaseのプロジェクト
- Microsoft Entra IDのテナント（アプリを登録できる権限が必要）
- Cloudflareのアカウント（インターネット上へ配置する場合）

## セットアップ

Supabase・Entra ID・Cloudflareの設定が必要です。**[セットアップ](docs/セットアップ.md)の手順を上から順に進めてください。** 流れは次のとおりです。

1. ソースを取得して`npm ci`を実行する
2. `wrangler.jsonc`の`name`を、**自分のWorkerの名前に書き換える**（`in-house-app-sample`は例です）
3. Supabaseで`SQL/`の6ファイルを番号順に実行する
4. Entra IDにアプリを登録し、Supabase Authとつなぐ
5. `.dev.vars`に接続先を書き、ローカルで起動する
6. 最初の利用者を有効にする（新しい利用者は停止状態で登録されます）
7. Cloudflare Workersへ配置し、CSV一括追加の関数を配備する

## 使い方

### ローカルで動かす

| 方法 | コマンド | 用途 |
| --- | --- | --- |
| 開発サーバー | `npm run dev` | 編集しながら画面を確かめる |
| ローカルプレビュー | `npm run build`の後に`npm run preview` | 配置前に、ビルドした結果を確かめる |

実際にログインして確かめる場合は、次の手順で行います。

1. すでに動いている開発サーバーがあれば止めます。
2. ポート4321で起動します。

   ```powershell
   npm run dev -- --host localhost --port 4321 --strictPort
   ```

3. 表示されたポートが4321であることを確認し、`http://localhost:4321/login/`を開いてログインします。SupabaseのRedirect URLsには`http://localhost:4321/auth/callback`を登録しているため、ポートが違うとログインに失敗します。
4. 終わったら、ターミナルで`q`を入力してEnterを押します（またはCtrl+C）。バックグラウンドで動いている場合は、次のコマンドで止めます。

   ```powershell
   node ./node_modules/astro/bin/astro.mjs dev stop
   ```

`.dev.vars`の接続先が、検証用のSupabaseであることを必ず確認してください。ローカルでの操作も、接続先のデータを実際に変更します。CSV一括追加は、安全のためローカルからは送信できません。

### 画面の操作

- 新しい人がログインすると、停止状態で登録されます。有効な利用者が「ユーザー管理」で「状態変更」を行うと、使えるようになります。
- CSV一括追加の形式と上限は[Sample機能仕様12.4](docs/機能仕様/Sample.md#124-csvの入力規則)を参照してください。試すためのCSVは[docs/検証用CSV](docs/検証用CSV/)にあります。
- 退職などで使えなくする場合は、アプリ内の停止と、Entra IDの割り当て解除の両方を行います（[3つの止め方の違い](docs/機能仕様/利用停止.md#3つの止め方の違い)）。

### テスト

単体テストは外部のサービスに接続しません。

```powershell
node ./node_modules/vitest/vitest.mjs run --config vitest.config.ts
```

統合テストは、`.dev.vars`に書いたSupabaseへ実際に接続します。ログインしていない状態でデータを読めないことを確かめるもので、読み取りだけを行い、データは変更しません。

```powershell
node --env-file=.dev.vars ./node_modules/vitest/vitest.mjs run --config vitest.integration.config.ts
```

統合テストを誤って実行しないように、`npm test`は用意していません。

## 文書の入口

| 文書 | 内容 |
| --- | --- |
| [セットアップ](docs/セットアップ.md) | 外部サービスの設定から起動・配置までの手順 |
| [既知の課題と注意事項](docs/既知の課題.md) | 脆弱性、不具合、本番で使う前に決めること |
| [機能を追加する手順](docs/機能追加の手順.md) | 新しい画面・テーブル・Edge Functionを追加する流れ |
| [設計方針](docs/設計方針.md) | 構成、認証、データの保護についての考え方と理由 |
| [検証方針](docs/検証方針.md) | 確認する項目と、確認済み・未確認の範囲 |
| [認証機能仕様](docs/機能仕様/認証.md) | ログイン、画面の保護、ログアウト、外部設定 |
| [Sample CRUD機能仕様](docs/機能仕様/Sample.md) | 一覧・追加・編集・削除のひな形と、CSV一括追加 |
| [部署管理機能仕様](docs/機能仕様/部署.md) | 部署の階層、操作、権限 |
| [利用者名簿機能仕様](docs/機能仕様/利用者名簿.md) | 利用者の一覧、編集、メールの修正やアカウントの削除 |
| [利用停止機能仕様](docs/機能仕様/利用停止.md) | 利用できる条件、停止・再開・復旧 |
| [AGENTS.md](AGENTS.md) | AIと開発するときのルール |
| [タスク.md](タスク.md) | 開発の計画と進捗を書く場所（初期状態） |

## AIとの開発について

このプロジェクトは、開発初心者の人間とAIがペアで作りました。AIが計画と実装を担当し、人間が要件を決め、1ステップずつ内容を理解して承認する進め方です。

そのルールを[AGENTS.md](AGENTS.md)として公開しています。AIに一気に完成させるのではなく、人間が学びながら進める方法の一例です。計画は`タスク.md`に書き、終わったものを`タスク_完了履歴.md`へ移します。どちらもひな形だけを残しています。

## プロジェクト構成

```text
.
├─ AGENTS.md・CLAUDE.md（AIの作業ルール）
├─ LICENSE
├─ タスク.md・タスク_完了履歴.md（計画と履歴のひな形）
├─ docs/
│  ├─ セットアップ.md・既知の課題.md・機能追加の手順.md
│  ├─ 設計方針.md・検証方針.md
│  ├─ 機能仕様/
│  └─ 検証用CSV/（架空のデータ）
├─ SQL/（番号順に実行するテーブル・権限の定義）
├─ public/（ロゴとfavicon）
├─ src/
│  ├─ middleware.ts（画面の保護）
│  ├─ routes.ts（公開するURLの一覧）
│  ├─ pages/（画面とログイン処理）
│  ├─ features/（各画面のブラウザー側の処理）
│  ├─ lib/（認証とSupabase接続の共通処理）
│  ├─ components/・layouts/・styles/
│  └─ types/（データベースの型など）
├─ supabase/
│  ├─ config.toml（配備する関数の設定）
│  └─ functions/sample-import/（CSV一括追加の関数）
├─ tests/
│  ├─ unit/（外部に接続しないテスト）
│  └─ integration/（Supabaseに接続する読取専用のテスト）
├─ .claude/・.codex/・.mcp.json（AIツールの設定）
├─ .vscode/（エディターの設定）
├─ .dev.vars.example（接続先の設定の見本）
├─ astro.config.mjs
└─ wrangler.jsonc（Workerの名前などの設定）
```

## ライセンス

このリポジトリのソースコードと文書は、[MITライセンス](LICENSE)で公開しています。ただし、次のものは対象外です。

- **ロゴとfavicon**（`public/logo.webp`、`public/favicon.ico`、`public/favicon.svg`）：再利用せず、自分の画像に差し替えてください。
- **Astro、Bootstrap、Tabulator、Supabase SDKなどの外部ライブラリ**：それぞれのライセンスに従います。
