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
 *          （例: https://your-app.pages.dev）種別: 変数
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
    //   https://markdown-reader-voicer-rt2231.pages.dev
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
      "Access-Control-Max-Age": "86400",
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

/* ---------------- limits ---------------- */
const MAX_REDIRECTS = 5;
const ALLOWED_PORTS = new Set(["", "80", "443"]);

/* ---------------- SSRF guard ----------------
 * Everything here works on the *parsed* URL (WHATWG normalises decimal/hex/octal IPv4 like
 * http://2130706433/ to 127.0.0.1 for us). It is applied to the first URL AND to every
 * redirect hop, so a public URL can't bounce the Worker to an internal address.
 * Known limit: it can't see DNS results, so DNS rebinding is not covered (see SECURITY.md).
 */
function ipv4Blocked(a, b, c) {
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||        // 100.64.0.0/10 carrier-grade NAT
    (a === 169 && b === 254) ||                  // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||         // 192.0.0.0/24
    (a === 192 && b === 0 && c === 2) ||         // TEST-NET-1
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||     // benchmarking
    (a === 198 && b === 51 && c === 100) ||      // TEST-NET-2
    (a === 203 && b === 0 && c === 113) ||       // TEST-NET-3
    a >= 224                                     // multicast + reserved + broadcast
  );
}

function isBlockedUrl(u) {
  if (!["http:", "https:"].includes(u.protocol)) return "Only http/https URLs are allowed";
  if (u.username || u.password) return "Credentials in URLs are not allowed";
  if (!ALLOWED_PORTS.has(u.port)) return "Only the default ports (80/443) are allowed";

  let h = u.hostname.toLowerCase();
  // Any IPv6 literal (URL.hostname keeps the [brackets]): blocked outright. Legit documents
  // are practically never served from a bare IPv6 address, and ::1, ::ffff:127.0.0.1,
  // fc00::/7, fe80::/10, NAT64 etc. are all too easy to get wrong one by one.
  if (h.startsWith("[") || h.includes(":")) return "IP literals (IPv6) are not allowed";

  h = h.replace(/\.+$/, ""); // "localhost." is the same host as "localhost"
  const v4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b, c] = [Number(v4[1]), Number(v4[2]), Number(v4[3])];
    return ipv4Blocked(a, b, c) ? "This host is not allowed" : null;
  }
  if (!h.includes(".")) return "Single-label hostnames are not allowed"; // intranet, etc.
  if (
    h === "localhost" || h.endsWith(".localhost") ||
    /\.(local|localdomain|internal|intranet|lan|home|corp|private|home\.arpa)$/.test(h)
  ) return "This host is not allowed";
  return null;
}

/* ---------------- fetch with ONE deadline covering headers + body ---------------- */
async function fetchWithGuards(startUrl, maxBytes) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    let current = startUrl;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const blocked = isBlockedUrl(current);
      if (blocked) return { error: blocked, status: 400 };

      const res = await fetch(current.toString(), {
        headers: { "User-Agent": "markdown-reader-voice-worker/1.0" },
        redirect: "manual", // we follow redirects ourselves so each hop is validated
        signal: controller.signal,
      });

      if (res.status >= 300 && res.status < 400 && res.headers.get("Location")) {
        try { current = new URL(res.headers.get("Location"), current); }
        catch (e) { return { error: "Invalid redirect", status: 502 }; }
        continue;
      }
      if (!res.ok) return { error: `Fetch failed with status ${res.status}`, status: res.status };

      const declared = Number(res.headers.get("Content-Length") || 0);
      if (declared && declared > maxBytes) return { error: "Response too large", status: 413 };
      if (!res.body) return { error: "Empty response", status: 502 };

      const bytes = await readBodyWithLimit(res, maxBytes);
      return { bytes, contentType: res.headers.get("Content-Type") || "" };
    }
    return { error: "Too many redirects", status: 508 };
  } catch (err) {
    if (err.name === "AbortError") return { error: "Request timed out", status: 504 };
    if (/too large/i.test(err.message)) return { error: err.message, status: 413 };
    return { error: `Fetch failed: ${err.message}`, status: 502 };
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

// Identify what the bytes really are instead of trusting the remote server's Content-Type.
// (Reflecting an attacker-chosen "text/html" from our origin would be a hosted-XSS/phishing vector.)
function sniffFileType(bytes) {
  const startsWith = (s) => s.split("").every((ch, i) => bytes[i] === ch.charCodeAt(0));
  if (startsWith("%PDF-")) return "application/pdf";
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return "application/epub+zip"; // ZIP container
  return null;
}

async function handleFetchUrl(url, corsHeaders, mode) {
  const target = url.searchParams.get("url");
  if (!target) return json({ error: "url query parameter is required" }, 400, corsHeaders);
  let parsed;
  try { parsed = new URL(target); } catch (e) { return json({ error: "Invalid URL" }, 400, corsHeaders); }

  const limit = mode === "binary" ? MAX_FILE_BYTES : MAX_TEXT_BYTES;
  const result = await fetchWithGuards(parsed, limit);
  if (result.error) return json({ error: result.error }, result.status, corsHeaders);

  const headers = new Headers(corsHeaders);
  // Defence in depth for anyone who opens a /api/ URL directly in a browser tab.
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
  headers.set("Cache-Control", "no-store");

  if (mode === "binary") {
    const type = sniffFileType(result.bytes);
    if (!type) return json({ error: "Not a PDF or EPUB file" }, 415, corsHeaders);
    headers.set("Content-Type", type);
    headers.set("Content-Length", String(result.bytes.byteLength));
    return new Response(result.bytes, { status: 200, headers });
  }
  if (/^(image|video|audio)\//i.test(result.contentType) || /^application\/(pdf|zip|epub)/i.test(result.contentType)) {
    return json({ error: "Not a text document" }, 415, corsHeaders);
  }
  headers.set("Content-Type", "text/plain; charset=utf-8");
  return new Response(new TextDecoder("utf-8").decode(result.bytes), { status: 200, headers });
}

function json(obj, status, corsHeaders) {
  const headers = new Headers(corsHeaders);
  headers.set("Content-Type", "application/json");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(JSON.stringify(obj), { status, headers });
}
