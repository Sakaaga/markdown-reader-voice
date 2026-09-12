# 読み上げリーダー (Markdown Voice Reader)

<a href="https://tsukutta.app/apps/7c82391d-9226-45da-a45f-db4ea8504254"><img src="https://tsukutta.app/api/badge/7c82391d-9226-45da-a45f-db4ea8504254?lang=ja" alt="Tsukuttaに掲載中" width="200" height="40"></a>

Markdown・PDF・EPUBファイルを読み込み、表示しながら音声で読み上げる単一HTMLのWebアプリです。
`docs/index.html` を GitHub Pages / Cloudflare Pages などにそのまま置くだけで動作します（ビルド不要）。

## 公開URL

https://rt2231.github.io/markdown-reader-voice/

## ファイル構成

| ファイル | 役割 |
|---|---|
| `docs/index.html` | アプリ本体（これ1ファイルで完結。静的ホスティングにそのまま配置） |
| `docs/privacy.html` / `docs/terms.html` | アプリ内からリンクするプライバシーポリシー・利用規約（表示用） |
| `PRIVACY.md` / `TERMS.md` | 同内容のMarkdown版（GitHub上での閲覧用） |
| `worker.js` | MarkdownをURL指定で読み込む際のCORS回避プロキシ（**任意**。無くてもアプリの基本機能は動作します） |

## セットアップ

### 1. アプリ本体（必須）

`docs/index.html` を GitHub Pages などにアップロードするだけで、**ブラウザ標準音声（SpeechSynthesis）・Markdown/PDF/EPUBの読み込みはすぐ使えます**。追加設定は不要です。

### 2. ElevenLabsを使う場合（利用者ご自身での設定）

ElevenLabsによる高品質な音声合成は、**利用者ご自身のElevenLabs APIキー**を使って、ブラウザから直接ElevenLabsのAPIを呼び出す方式です（運営者のサーバーは一切経由しません）。

1. [ElevenLabs](https://elevenlabs.io/)でアカウントを作成し、[APIキー管理ページ](https://elevenlabs.io/app/settings/api-keys)でAPIキーを取得
2. アプリの設定画面 → 「読み上げエンジン」で **ElevenLabs** を選択
3. 表示される欄にAPIキーを入力

入力したAPIキーは、その利用者自身のブラウザのLocalStorageにのみ保存され、他の利用者とは共有されません。

**注意:** ElevenLabsのFree（無料）プランのAPIキーは、プロキシ経由・ブラウザ以外からの利用を不正利用として検知しブロックする場合がありますが、本アプリのようにブラウザから直接呼び出す方式であれば、通常の個人利用として扱われるため問題になりにくいはずです。それでも読み上げに失敗する場合は、有料プランへのアップグレードをご検討ください。

### 3. URLからのMarkdown読み込みでCORSエラーが出る場合（任意）

一部のサイトはCORS設定の都合でブラウザから直接取得できないことがあります。その場合の代理取得用に、Cloudflare Workerを1つ用意できます（無くても、対応しているサイトのURL読み込みやファイルアップロードは問題なく使えます）。

1. Cloudflareダッシュボード → **Workers & Pages** → **Workers を作成する**
2. 名前を付けて作成（例: `markdown-reader-voice-api`）
3. エディタを開き、`worker.js` の中身を全部貼り付けて **保存してデプロイ**
4. （推奨）Workerの **設定 → 変数とシークレット** で `ALLOWED_ORIGIN` にアプリを公開しているオリジン（例: `https://your-name.github.io`）を設定
5. Workerの **設定 → トリガー** に表示されるURLをコピーし、`docs/index.html` 内の `const WORKER_URL = "..."` に貼り付けてから配信

KV・D1・Pagesは使用していません（Worker単体で完結します）。

## 主な機能

- **Markdown・PDF・EPUB**の読み込み: ファイル選択 / ドラッグ&ドロップ / URL指定
  - PDF: 文字の位置・サイズから見出し・段落を推測して表示。文字情報のないスキャンページはブラウザ内OCR（Tesseract.js）で読み取り、認識精度が低い場合は註釈を表示
  - EPUB: 章の構成そのまま読み込み、画像も表示
- 表示: 見出し・段落・強調・打ち消し線・引用・リスト・番号付きリスト・チェックリスト・表・コードブロック・インラインコード・数式（KaTeX）・Mermaid図に対応
- サイドバーに見出し一覧、クリックでジャンプ、読み上げ中の見出しをハイライト
- 読み上げ中の文章を1文単位でハイライト、**本文中の好きな文をクリックするとそこから再生**
- 読み上げエンジン: ブラウザ標準（SpeechSynthesis） / ElevenLabs（利用者ご自身のAPIキー）をワンタッチで切替
- 読み方の詳細設定（見出し・リスト・引用・強調・コードブロック・URL・画像altそれぞれの読み方）
- 再生・一時停止・停止・前/次の文へ移動・シークバー・速度・ピッチ・音量・音声の変更
- **続きから再生（しおり）**・**文字サイズ/行間/本文幅の調整**・**スリープタイマー**・ダークモード
- 音声ファイル保存（ElevenLabsエンジンのみ、MP3 / WAV）
- 設定はすべてLocalStorageに自動保存（他の利用者・運営者とは共有されません）

## ご質問への回答

### バックグラウンド再生について

- **ElevenLabsエンジン**は実音声ファイルを `<audio>` 要素で再生しており、Media Session API に対応しています。画面ロック中や他アプリ表示中でも再生が継続しやすく、ロック画面・通知エリアからの再生/一時停止/次へ/前へ/シーク操作にも対応します。
- **ブラウザ標準エンジン（SpeechSynthesis）**は仕組み上、タブがバックグラウンドになったりOSの制約（特にiOS Safari）がかかると、ブラウザ側が音声合成を強制的に一時停止することがあります。Androidでは特に、無音のまま処理が落ちる既知の不具合があり、これを検知して自動的に読み直す・次の文へ進む仕組みを実装していますが、完全な保証はできません。

### シークバーの不安定な挙動について

ドラッグ中はエンジンへ指示を送らず見た目のみ更新し、指を離した瞬間に一度だけ実際のシークを実行します。「再生トークン」により、古い読み上げ完了イベントが新しい位置の再生を妨げないようにしています。

## セキュリティについて

- ElevenLabsのAPIキーは利用者自身のブラウザのLocalStorageにのみ保存され、運営者のサーバーには一切送信されません。
- `worker.js`（任意・URL読み込みのCORS回避用）は、`localhost`・プライベートIP宛のリクエストを拒否（SSRF対策）、タイムアウト（10秒）・取得サイズ上限（2MB）を設定しています。
- 読み込んだMarkdown/PDF/EPUB内のHTMLはDOMPurifyでサニタイズし、`<script>`・`<iframe>`・`<form>`・インラインイベントハンドラ等を除去しています。
- 詳細は[SECURITY.md](./SECURITY.md)を参照してください。

## プライバシーポリシー・利用規約

- [プライバシーポリシー](./PRIVACY.md)
- [利用規約](./TERMS.md)

## 既知の制限

- 音声ファイルの保存（ダウンロード）はElevenLabsエンジンのみ対応です。
- PDF・EPUBの抽出結果は元のレイアウトを完全に再現するものではなく、OCR結果には誤読が含まれる場合があります。
- SpeechSynthesisのバックグラウンド動作はブラウザ・OS依存です。
