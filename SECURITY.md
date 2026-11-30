# セキュリティポリシー

このリポジトリは「読み上げリーダー（Markdown Voice Reader）」— Markdown / PDF / EPUB を読み込んで表示・音声読み上げするクライアントサイドWebアプリと、それを支えるCloudflare Workerプロキシで構成されています。

## 対応バージョン

このプロジェクトは単一の `docs/index.html`（アプリ本体）と `worker.js`（APIプロキシ）で構成されており、バージョン番号による管理は行っていません。**常に `master` ブランチの最新版のみをサポート対象とします。**

## 脆弱性の報告方法

脆弱性を見つけた場合は、**公開のGitHub Issueは使わずに**、リポジトリオーナー（[@Sakaaga](https://github.com/Sakaaga)）へ直接ご連絡ください。GitHubの [Private vulnerability reporting](https://docs.github.com/ja/code-security/security-advisories/guidance-on-reporting-and-writing/privately-reporting-a-security-vulnerability) 機能（Security タブ → 「Report a vulnerability」）の利用を推奨します。

## 自動コードスキャン

このリポジトリでは、`master` ブランチへのpush・週次で以下のスキャンを自動実行し、結果をGitHubの Security → Code scanning タブに集約しています（`.github/workflows/` 配下）。

- **CodeQL**（GitHub公式）: JavaScriptの脆弱性パターンを静的解析
- **Microsoft Security DevOps**: ESLintセキュリティルール・既知脆弱性のある依存関係チェックなどをまとめて実行

あわせて、リポジトリの **Settings → Code security** から以下をダッシュボード操作で有効にしておくことを推奨します（コード変更不要）。

- Dependabot alerts / Dependabot security updates
- Secret scanning + Push protection

## このアプリのセキュリティ設計

### クライアントサイドアプリ（`docs/index.html`）

**入力のサニタイズ**
- 読み込んだMarkdown / PDF / EPUBの内容は、表示前に必ず [DOMPurify](https://github.com/cure53/DOMPurify) でサニタイズしています。`<script>` `<iframe>` `<object>` `<form>` `<style>` `<meta>`、`on*` イベントハンドラ、`javascript:` / `data:` のURL、`style` 属性は除去されます。
- `<input>` はGFMチェックリスト用の読み取り専用チェックボックスだけを残し、パスワード欄などの入力欄（フィッシング用）は削除します。
- 文書内の `id` / `name` には `user-content-` を付与し、文書側がアプリ自身の要素（`#toast` など）を乗っ取れないようにしています（DOM Clobbering対策）。
- すべてのリンクに `rel="noopener noreferrer"`、すべての画像に `referrerpolicy="no-referrer"` を付与し、ページのURLが外部へ漏れないようにしています（`<meta name="referrer" content="no-referrer">` も設定）。
- PDFから抽出した生テキスト（OCR結果を含む）はHTMLエスケープしてから挿入しています。

**悪意あるファイルへの対策**
- PDF.js は `isEvalSupported: false` で動作させています（細工されたPDFで任意のJavaScriptが実行される脆弱性 CVE-2024-4367 の公式な緩和策）。ページ数にも上限（3,000ページ）を設けています。
- EPUBはZipボム対策として、ファイル数（5,000）と展開後サイズ（500MB）に上限を設けています。EPUB内の画像はBlob URLにして `<img>` でのみ使うため、実行されることはありません。
- 100MBを超えるファイルの読み込みはブロックしています。

**APIキーの扱い**
- **ElevenLabsのAPIキーは利用者自身のブラウザのLocalStorageにのみ保存され、運営者のサーバーには一切送信されません。** 音声合成はブラウザからElevenLabsへ直接リクエストする方式です。
- LocalStorageは同一オリジンのスクリプトから読めるため、万一XSSが成立するとAPIキーが盗まれ得ます。そのため上記のサニタイズと、依存ライブラリの更新（後述）を重視しています。共用PCではAPIキーの入力を避け、使用後はキーを削除してください。

**配信ヘッダー（`docs/_headers`、Cloudflare Pages）**
- `X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`Permissions-Policy`（カメラ・マイク・位置情報などを無効化）、`Cross-Origin-Opener-Policy: same-origin`
- `Content-Security-Policy: frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'`（クリックジャッキング・プラグイン・フォーム送信・`<base>` 書き換えを防止）

このアプリはHTML/CSS/JSがすべて1ファイルにインライン記述されたシングルファイル構成のため、`script-src` を厳格化したContent-Security-Policyは（自分自身のスクリプトも一緒にブロックしてしまうため）導入していません。XSS対策は主にDOMPurifyによる入力サニタイズに依存しています。

### Cloudflare Worker（`worker.js`）

`worker.js` は、URL指定でMarkdown・PDF・EPUBを読み込む際にCORSを回避するための代理取得（`/api/fetch-url`、`/api/fetch-file`）のみを行います（任意・設置しなくてもアプリの基本機能は動作します）。APIキー等の秘匿情報は扱いません。

- **SSRF対策**: 最初のURLと**リダイレクトの各ホップ**の両方で、次を検証します（リダイレクトは自動追従せず、Worker側で1ホップずつ検証。最大5回）。
  - `http` / `https` のみ許可、URL内の認証情報（`user:pass@`）は拒否、ポートは 80 / 443 のみ
  - IPv6アドレスの直指定はすべて拒否（`[::1]`、`[::ffff:127.0.0.1]`、`[fd00::1]` など）
  - IPv4のプライベート・ループバック・リンクローカル（クラウドメタデータ `169.254.169.254` を含む）・CGNAT（`100.64.0.0/10`）・テスト用・マルチキャスト・予約アドレスを拒否（10進・16進・8進表記は正規化して判定）
  - `localhost`（末尾ドット付き含む）・`*.localhost`・`*.local`・`*.internal` などの内部向けホスト名、および `.` を含まない単一ラベルのホスト名を拒否
- **応答の安全性**: 配信元の `Content-Type` は信用せず、PDF/EPUBは中身（マジックバイト）で判定して返します（判定できないものは `415`）。`X-Content-Type-Options: nosniff` と `Content-Security-Policy: default-src 'none'; sandbox` を付け、Workerのオリジン上で悪意あるHTMLが実行されることを防ぎます。
- **上限**: タイムアウトは**本体の受信完了まで**を含む10秒、サイズ上限はMarkdown 2MB / PDF・EPUB 100MBです。
- **既知の限界**: この対策はURLの文字列を検査するもので、DNSの名前解決結果は見ていません。そのため、DNSリバインディング（公開ドメインが後からプライベートIPに解決される攻撃）までは防げません。Cloudflare Workersの実行環境自体がプラットフォームレベルで内部ネットワークへのアクセスを制限しているため実際の悪用可能性は低いと考えていますが、完全な保証はできません。
- `ALLOWED_ORIGIN`（カンマ区切りで複数指定可）はブラウザ経由のCORSリクエストを制限するだけで、curl等による直接アクセスは防げません。レート制限も実装していないため、第三者にWorkerを任意のURL取得の踏み台として使われる可能性があります（APIキー等の秘匿情報は含まれないため、実害は軽微です）。

## 依存ライブラリ

すべてCDN（jsDelivr / Google Fonts）から読み込み、バージョンはコード内で固定（ピン留め）しています。本リポジトリのDependabot設定（`.github/dependabot.yml`）はGitHub Actionsの更新のみを監視し、CDNのライブラリは自動追従されません。**ライブラリは定期的に [npmのセキュリティアドバイザリ](https://docs.npmjs.com/auditing-package-dependencies-for-security-vulnerabilities) で既知の脆弱性を確認し、手動で更新します。**

| ライブラリ | バージョン | 用途 | 備考 |
|---|---|---|---|
| marked | 12.0.2 | Markdownパース | 既知の脆弱性なし |
| DOMPurify | 3.5.0 | HTMLサニタイズ | 旧3.0.6には高リスクを含む23件のアドバイザリがあり更新済み |
| highlight.js | 11.9.0（`@highlightjs/cdn-assets`） | コードシンタックスハイライト | 既知の脆弱性なし |
| KaTeX | 0.16.47 | 数式表示 | 旧0.16.9の脆弱性は更新済み |
| Mermaid | 10.9.8 | 図表表示 | 旧10.9.0の高リスクを含む脆弱性は更新済み |
| pdf.js | 3.11.174（UMD最終版） | PDFテキスト抽出 | **CVE-2024-4367 が未修正のバージョンのため、`isEvalSupported: false` で緩和**。修正版（4.2.67以降）はES Modules形式のみのため、移行は動作確認が取れてから実施予定 |
| JSZip | 3.10.1 | EPUB（ZIP）展開 | 既知の脆弱性なし |
| Tesseract.js | 7.0.0 | PDFのOCR | 既知の脆弱性なし |

**既知の残リスク**: CDNから読み込むスクリプトに SRI（Subresource Integrity）を付けていないため、CDN側が改ざんされた場合は影響を受けます。また、アプリ側では、文書の作者が指定した外部画像を表示するため、画像の配信元には閲覧者のIPアドレスが伝わります。
