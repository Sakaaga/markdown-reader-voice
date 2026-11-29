/**
 * 読み上げリーダー — Cloudflare Worker
 * ------------------------------------------------------------
 * このWorkerは「読み上げリーダー」アプリが使う、単一の固定エンドポイントです。
 * 利用者側で個別にWorkerを用意する必要はありません（開発者が1つだけデプロイして運用します）。
 *
 * 役割:
 *   1. /api/fetch-url   外部URLのMarkdownをサーバー側で取得し、CORSを回避する
 *
 * ※ ElevenLabsのText-to-Speechは、利用者ご自身のAPIキーを使ってブラウザから直接
 *   ElevenLabsのAPIを呼び出す方式に変更されたため、このWorkerは音声合成には関与しません
 *   （APIキーは運営者のサーバーを一切経由せず、利用者のブラウザからElevenLabsへ直接送信されます）。
 *
 * デプロイ方法（Cloudflareダッシュボードのみで完結・1回だけ実施）:
 *   1. Cloudflareダッシュボード → Workers & Pages → 「Workers を作成する」
 *   2. 適当な名前（例: markdown-reader-voice-api）で作成し、エディタにこのファイルの
 *      中身を貼り付けて保存・デプロイ
 *   3. （推奨）作成したWorkerの「設定」→「変数とシークレット」で以下を追加:
 *        - 名前: ALLOWED_ORIGIN  値: アプリを公開しているオリジン
 *          （例: https://your-name.github.io）種別: 変数
 *          未設定の場合、どのWebサイトからでも呼び出せてしまうため設定を推奨します。
 *   4. 「設定」→「トリガー」に表示されている Worker の URL をコピーし、
 *      index.html 内の `const WORKER_URL = "..."` にその値を貼り付けてから配信してください
 *      （利用者が各自で入力する項目ではなく、アプリ側に固定で埋め込む値です）。
 *
 * 本Workerのコード自体はCloudflareダッシュボードのエディタに貼り付けるだけで動作し、
 * KVやD1などの追加サービスは使用していません（レート制限も行っていません）。
 *
 * ---------------------------------------------------------------
 * セキュリティについて
 * ---------------------------------------------------------------
 * ・`/api/fetch-url` はSSRF対策として、localhostやプライベートIP宛のURLを拒否します。
 * ・すべての外部リクエストにはタイムアウト（10秒）と、取得できるサイズの上限（2MB）を設けています。
 * ・`ALLOWED_ORIGIN` はブラウザ経由のCORSリクエストを制限するだけで、curl等による直接
 *   アクセスまでは防げません。
 */

const FETCH_TIMEOUT_MS = 10000;
const MAX_TEXT_BYTES = 2 * 1024 * 1024;     // Markdown: 2MB is plenty
const MAX_FILE_BYTES = 100 * 1024 * 1024;   // PDF/EPUB: matches the app's own 100MB limit

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // ALLOWED_ORIGIN may list several origins, comma-separated, e.g.
    //   https://sakaaga.github.io,https://markdown-reader-voicer-rt2231.pages.dev
    // The browser only accepts ONE value, so we echo back the request's Origin
    // when it is on the list, and never reflect an origin that isn't.
    const allowed = (env.ALLOWED_ORIGIN || "").split(",").map(s => s.trim()).filter(Boolean);
    const reqOrigin = request.headers.get("Origin") || "";
    const allowOrigin = allowed.length === 0 ? "*"
      : (allowed.includes(reqOrigin) ? reqOrigin : allowed[0]);

    // CORS: the browser may only read this response if the origin matches. When
    // ALLOWED_ORIGIN is set, we echo it back exactly (never "*" in that case), and
    // expose the headers the app reads (content type / length) for binary files.
    const corsHeaders = {
      "Access-Control-Allow-Origin": allowOrigin,
      "Access-Control-Allow-Methods": "GET,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Expose-Headers": "Content-Type, Content-Length",
      "Vary": "Origin",
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }

    try {
      if (url.pathname === "/api/fetch-url" && request.method === "GET") {
        return await handleFetchUrl(url, corsHeaders, "text");
      }
      if (url.pathname === "/api/fetch-file" && request.method === "GET") {
        return await handleFetchUrl(url, corsHeaders, "binary");
      }
      return new Response("Not found", { status: 404, headers: corsHeaders });
    } catch (err) {
      return json({ error: "Worker error: " + err.message }, 500, corsHeaders);
    }
  },
};

/* ---------------- fetch with timeout + size cap ---------------- */
async function safeFetch(input, init) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function readBodyWithLimit(res, maxBytes) {
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      reader.cancel();
      throw new Error(`Response too large (limit ${maxBytes} bytes)`);
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) { buf.set(c, offset); offset += c.byteLength; }
  return buf;
}

/* ---------------- SSRF guard for /api/fetch-url ---------------- */
function isBlockedHost(hostname) {
  const h = hostname.toLowerCase();
  if (h === "localhost" || h.endsWith(".local") || h === "0.0.0.0") return true;

  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 127) return true;                          // loopback
    if (a === 10) return true;                            // 10.0.0.0/8
    if (a === 172 && b >= 16 && b <= 31) return true;      // 172.16.0.0/12
    if (a === 192 && b === 168) return true;               // 192.168.0.0/16
    if (a === 169 && b === 254) return true;               // link-local / cloud metadata
    if (a === 0) return true;
    return false;
  }

  if (h === "::1" || h.startsWith("fe80:") || h.startsWith("fc") || h.startsWith("fd")) return true;

  return false;
}

async function handleFetchUrl(url, corsHeaders, mode) {
  const target = url.searchParams.get("url");
  if (!target) {
    return json({ error: "url query parameter is required" }, 400, corsHeaders);
  }
  let parsed;
  try {
    parsed = new URL(target);
  } catch (e) {
    return json({ error: "Invalid URL" }, 400, corsHeaders);
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    return json({ error: "Only http/https URLs are allowed" }, 400, corsHeaders);
  }
  if (isBlockedHost(parsed.hostname)) {
    return json({ error: "This host is not allowed" }, 400, corsHeaders);
  }

  let res;
  try {
    res = await safeFetch(parsed.toString(), {
      headers: { "User-Agent": "markdown-reader-voice-worker/1.0" },
      redirect: "follow",
    });
  } catch (err) {
    const msg = err.name === "AbortError" ? "Request timed out" : err.message;
    return json({ error: `Fetch failed: ${msg}` }, 502, corsHeaders);
  }
  if (!res.ok) {
    return json({ error: `Fetch failed with status ${res.status}` }, res.status, corsHeaders);
  }

  const limit = mode === "binary" ? MAX_FILE_BYTES : MAX_TEXT_BYTES;
  const declared = Number(res.headers.get("Content-Length") || 0);
  if (declared && declared > limit) {
    return json({ error: "Response too large" }, 413, corsHeaders);
  }

  let bytes;
  try {
    bytes = await readBodyWithLimit(res, limit);
  } catch (err) {
    return json({ error: err.message }, 413, corsHeaders);
  }

  const headers = new Headers(corsHeaders);
  if (mode === "binary") {
    // Pass the bytes through untouched so PDF/EPUB stay valid files.
    headers.set("Content-Type", res.headers.get("Content-Type") || "application/octet-stream");
    headers.set("Content-Length", String(bytes.byteLength));
    headers.set("Cache-Control", "no-store");
    return new Response(bytes, { status: 200, headers });
  }
  headers.set("Content-Type", "text/plain; charset=utf-8");
  return new Response(new TextDecoder("utf-8").decode(bytes), { status: 200, headers });
}

function json(obj, status, corsHeaders) {
  const headers = new Headers(corsHeaders);
  headers.set("Content-Type", "application/json");
  return new Response(JSON.stringify(obj), { status, headers });
}
