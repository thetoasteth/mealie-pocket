"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const zlib = require("node:zlib");

const { callProviderJson } = require("./ai-client");
const { createAiFeedStore } = require("./ai-feed");
const {
  CLARIFY_SYSTEM_PROMPT,
  GENERATE_STEPS_SYSTEM_PROMPT,
  buildGenerateStepsUserMessage,
  buildRecipePromptContext,
  normalizeClarifyingQuestions,
  normalizeGeneratedSteps,
} = require("./ai-steps");
const {
  buildRevertPatch,
  buildSchemaOrgForEnrichment,
  buildSelectedPatch,
  collectUnparsedIngredients,
  computeEnrichmentPlan,
  sanitizeStepSummaries,
  summarizeImportedRecipe,
} = require("./enrich");
const {
  collectMissingSubstituteFoodIds,
  expandRecipeIngredients,
  sanitizeParsedIngredient,
} = require("./ingredients");
const { createMealTypeService } = require("./meal-types");
const {
  POCKET_PROMPTS_VERSION,
  POCKET_PROMPT_PRESETS,
  createPromptStateStore,
  inspectPromptStatus,
} = require("./prompts");

const CSS_ROUTE = "/__pocket/custom.css";
const UI_JS_ROUTE = "/__pocket/pocket-ui.js";
const BRAND_DARK_ROUTE = "/__pocket/pockets-edition-dark.svg";
const BRAND_LIGHT_ROUTE = "/__pocket/pockets-edition-light.svg";
const SW_ROUTE = "/sw.js";
const STATIC_ASSET_EXT_RE =
  /\.(?:js|mjs|css|png|jpe?g|webp|gif|svg|ico|woff2?|ttf|eot|map|json|webmanifest|txt|xml)$/i;
const MAX_HTML_BYTES = 4 * 1024 * 1024;
const MAX_JSON_BYTES = 4 * 1024 * 1024;
const MAX_POCKET_API_BODY_BYTES = 256 * 1024;
const INTERNAL_TIMEOUT_MS = 5000;
const AI_ENRICH_TIMEOUT_MS = 180000;
const PREVIEW_TTL_MS = 15 * 60 * 1000;
const MAX_CACHED_PREVIEWS = 50;

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

const RECIPE_CREATE_JSON_PATHS = new Set([
  "/api/recipes/create/url",
  "/api/recipes/create/html-or-json",
]);
const RECIPE_CREATE_STREAM_PATHS = new Set([
  "/api/recipes/create/url/stream",
  "/api/recipes/create/html-or-json/stream",
]);
const RECIPE_AI_CREATE_JSON_PATH = "/api/recipes/create/ai";
const RECIPE_AI_CREATE_STREAM_PATH = "/api/recipes/create/ai/stream";
const PARSER_PATHS = new Set(["/api/parser/ingredient", "/api/parser/ingredients"]);
const PROVIDER_TEST_RE = /^\/api\/groups\/ai-providers\/providers(?:\/([^/]+))?\/test$/;
// Mealie's pages show only the full name from these, so a user without one looks nameless.
// Admin and household member lists are left alone: they show the username in its own column.
const USER_NAME_ROUTE_RE = /^\/api\/(?:users\/self|groups\/members(?:\/[^/]+)?)$/;
// Comments carry their author, both on their own and inside a recipe.
const COMMENT_ROUTE_RE = /^\/api\/(?:comments(?:\/[^/]+)?|recipes\/[^/]+(?:\/comments)?)$/;
const TIMELINE_ROUTE_RE = /^\/api\/recipes\/timeline\/events(?:\/[^/]+)?$/;
// Where Mealie leaves a gap when it writes "{name} made this for dinner" without a name. Every
// translation starts with the name, except in Greek, Hebrew and one Hungarian sentence.
const TIMELINE_NAME_GAP_RE = /^(?=\s)|^(?:Ο\/η|ezt) (?= )|על ידי $/;
const USER_UPDATE_ROUTE_RE = /^\/api\/users\/([0-9a-f-]{36})$/i;
const POCKET_ENRICH_ROUTE_RE =
  /^\/__pocket\/api\/recipes\/([^/]+)\/enrich\/(preview|apply|questions|generate-steps)$/;
const POCKET_MEAL_TYPES_ROUTE_RE = /^\/__pocket\/api\/meal-types(?:\/(suggest|apply|dismiss))?$/;
const POCKET_REVERT_ROUTE_RE = /^\/__pocket\/api\/ai-feed\/([^/]+)\/revert$/;

function serializeFeedEntryForClient(entry) {
  if (!entry || typeof entry !== "object") return entry;
  const { revertRecord, ...rest } = entry;
  return {
    ...rest,
    canRevert: Boolean(entry.status === "applied" && revertRecord),
  };
}

function computeHash(text) {
  return crypto.createHash("sha256").update(text).digest("hex").slice(0, 12);
}

function normalizeContentType(headerValue) {
  if (typeof headerValue !== "string") return "";
  return headerValue.toLowerCase().split(";")[0].trim();
}

function isHtmlContentType(headerValue) {
  return normalizeContentType(headerValue) === "text/html";
}

function isJsonContentType(headerValue) {
  const ct = normalizeContentType(headerValue);
  return ct === "application/json" || ct.endsWith("+json");
}

function hasBlankFullName(user) {
  return typeof user.fullName !== "string" || !user.fullName.trim();
}

// Shows the username wherever the full name is blank. Accepts users, comments, recipes with
// comments, or a list or page of any of them.
function fillBlankFullNames(data) {
  let changed = false;
  const fill = (user) => {
    if (user && typeof user === "object" && user.username && hasBlankFullName(user)) {
      user.fullName = user.username;
      changed = true;
    }
  };
  for (const item of listItems(data)) {
    fill(item);
    fill(item?.user);
    if (Array.isArray(item?.comments)) item.comments.forEach((comment) => fill(comment?.user));
  }
  return changed;
}

function listItems(data) {
  if (Array.isArray(data)) return data;
  return Array.isArray(data?.items) ? data.items : [data];
}

function isEventStreamContentType(headerValue) {
  return normalizeContentType(headerValue) === "text/event-stream";
}

function injectStylesheet(html, cssHash) {
  if (html.includes('id="pocket-custom-css"')) return html;
  const tag = `<link id="pocket-custom-css" rel="stylesheet" href="${CSS_ROUTE}?v=${cssHash}">`;
  if (/<\/head>/i.test(html)) {
    return html.replace(/<\/head>/i, `${tag}</head>`);
  }
  if (/<\/body>/i.test(html)) {
    return html.replace(/<\/body>/i, `${tag}</body>`);
  }
  return `${html}${tag}`;
}

function injectSignInScript(html, signInJs) {
  if (!signInJs || html.includes('id="pocket-sign-in"')) return html;
  // First in <head>, so it runs before anything is drawn. A function keeps "$" in the script literal.
  return html.replace(/<head[^>]*>/i, (head) => `${head}<script id="pocket-sign-in">${signInJs}</script>`);
}

function isEnabled(value) {
  return /^(?:true|1|yes|on|t|y)$/i.test(String(value || "").trim());
}

function injectPocketAssets(html, cssHash, uiHash, signInJs = "") {
  let out = injectSignInScript(injectStylesheet(html, cssHash), signInJs);
  if (!uiHash || out.includes('id="pocket-custom-js"')) return out;
  const scriptTag = `<script id="pocket-custom-js" defer src="${UI_JS_ROUTE}?v=${uiHash}"></script>`;
  if (/<\/head>/i.test(out)) {
    return out.replace(/<\/head>/i, `${scriptTag}</head>`);
  }
  if (/<\/body>/i.test(out)) {
    return out.replace(/<\/body>/i, `${scriptTag}</body>`);
  }
  return `${out}${scriptTag}`;
}

function patchServiceWorker(js, assetHash) {
  const updated = js.replace(
    /revision:"([a-f0-9]+)"/gi,
    (_, rev) => `revision:"${rev}-${assetHash}"`
  );
  return `${updated}\n/* pocket-css:${assetHash} */\n`;
}

function tagEtag(etag, assetHash) {
  if (typeof etag !== "string" || !etag) return etag;
  const suffix = `-pocket-${assetHash}`;
  if (etag.endsWith(`"`)) {
    return `${etag.slice(0, -1)}${suffix}"`;
  }
  return `${etag}${suffix}`;
}

function untagIfNoneMatch(headerValue, assetHash) {
  if (typeof headerValue !== "string" || !headerValue) return headerValue;
  const suffix = `-pocket-${assetHash}`;
  return headerValue
    .split(",")
    .map((part) => {
      const trimmed = part.trim();
      if (trimmed.endsWith(`${suffix}"`)) {
        return `${trimmed.slice(0, -(suffix.length + 1))}"`;
      }
      if (trimmed.endsWith(suffix)) {
        return trimmed.slice(0, -suffix.length);
      }
      return trimmed;
    })
    .join(", ");
}

function decodeBody(buffer, encoding) {
  const normalized = (encoding || "").toLowerCase().trim();
  if (!normalized || normalized === "identity") return { buffer, codec: "identity" };
  if (normalized === "gzip") return { buffer: zlib.gunzipSync(buffer), codec: "gzip" };
  if (normalized === "br") return { buffer: zlib.brotliDecompressSync(buffer), codec: "br" };
  if (normalized === "deflate") return { buffer: zlib.inflateSync(buffer), codec: "deflate" };
  return null;
}

function encodeBody(buffer, codec) {
  if (codec === "gzip") return zlib.gzipSync(buffer);
  if (codec === "br") return zlib.brotliCompressSync(buffer);
  if (codec === "deflate") return zlib.deflateSync(buffer);
  return buffer;
}

function isRewritableRequest(pathname, headers) {
  if (pathname === SW_ROUTE) return true;
  if (pathname.startsWith("/api/") || pathname.startsWith("/_nuxt/")) return false;
  const accept = typeof headers.accept === "string" ? headers.accept.toLowerCase() : "";
  if (accept.includes("text/html")) return true;
  return !STATIC_ASSET_EXT_RE.test(pathname);
}

function filterRequestHeaders(headers, assetHash, isRewritable) {
  const out = {};
  const connectionTokens = new Set();
  if (typeof headers.connection === "string") {
    for (const token of headers.connection.split(",")) {
      const trimmed = token.trim().toLowerCase();
      if (trimmed) connectionTokens.add(trimmed);
    }
  }
  const currentTag = `-pocket-${assetHash}`;
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower) || connectionTokens.has(lower)) continue;
    if (isRewritable && lower === "if-modified-since") continue;
    if (lower === "if-none-match" && typeof value === "string") {
      if (isRewritable && !value.includes(currentTag)) continue;
      out[key] = untagIfNoneMatch(value, assetHash);
    } else {
      out[key] = value;
    }
  }
  return out;
}

function filterResponseHeaders(headers) {
  const out = {};
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower)) continue;
    out[key] = value;
  }
  return out;
}

function parseCookieToken(cookieHeader, cookieName) {
  if (typeof cookieHeader !== "string" || !cookieHeader) return null;
  for (const pair of cookieHeader.split(";")) {
    const idx = pair.indexOf("=");
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    if (key === cookieName) {
      const val = pair.slice(idx + 1).trim();
      if (!val) return null;
      try {
        return decodeURIComponent(val);
      } catch {
        return val;
      }
    }
  }
  return null;
}

function extractAuthHeaders(headers) {
  const out = { Accept: "application/json", "Accept-Encoding": "identity" };
  if (typeof headers.authorization === "string" && headers.authorization) {
    out.Authorization = headers.authorization;
  } else if (typeof headers.cookie === "string" && headers.cookie) {
    const token = parseCookieToken(headers.cookie, "mealie.access_token");
    if (token) {
      out.Authorization = `Bearer ${token}`;
    }
  }
  if (typeof headers.cookie === "string" && headers.cookie) {
    out.Cookie = headers.cookie;
  }
  if (typeof headers["accept-language"] === "string" && headers["accept-language"]) {
    out["Accept-Language"] = headers["accept-language"];
  }
  return out;
}

function isSameOriginWrite(req) {
  const fetchSite = typeof req.headers["sec-fetch-site"] === "string"
    ? req.headers["sec-fetch-site"].toLowerCase().trim()
    : "";
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    return false;
  }

  const origin = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
  if (origin) {
    const expectedHost = String(req.headers["x-forwarded-host"] || req.headers.host || "")
      .split(",")[0]
      .trim()
      .toLowerCase();
    if (!expectedHost) return false;
    try {
      const originHost = new URL(origin).host.toLowerCase();
      if (originHost !== expectedHost) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function readJsonRequestBody(req, maxBytes = MAX_POCKET_API_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on("data", (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        const err = new Error("Request body too large");
        err.statusCode = 413;
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          resolve(parsed);
        } else {
          const err = new Error("Request body must be a JSON object");
          err.statusCode = 400;
          reject(err);
        }
      } catch {
        const err = new Error("Invalid JSON body");
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on("error", (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

function sendJson(res, statusCode, bodyObj) {
  const buf = Buffer.from(JSON.stringify(bodyObj), "utf8");
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(buf.length),
    "Cache-Control": "no-store",
  });
  res.end(buf);
}

function parseSseBlock(block) {
  let eventName = "";
  const dataLines = [];
  for (const rawLine of block.split(/\r?\n/)) {
    if (rawLine.startsWith("event:")) {
      eventName = rawLine.slice(6).trim().toLowerCase();
    } else if (rawLine.startsWith("data:")) {
      dataLines.push(rawLine.slice(5).trimStart());
    }
  }
  let payload = null;
  if (dataLines.length > 0) {
    try {
      payload = JSON.parse(dataLines.join("\n"));
    } catch {
      payload = null;
    }
  }
  return { eventName, payload };
}

function extractDoneSlugFromSseBlock(block) {
  const { eventName, payload } = parseSseBlock(block);
  if (eventName === "error") return null;
  if (payload && typeof payload.slug === "string" && payload.slug.trim()) {
    return payload.slug.trim();
  }
  return null;
}

function extractErrorFromSseBlock(block) {
  const { eventName, payload } = parseSseBlock(block);
  if (eventName !== "error") return null;
  if (payload && typeof payload === "object") {
    return payload.message || payload.detail || payload.error || "Import failed";
  }
  return "Import failed";
}

function buildRecipeUrlPath(groupSlug, recipeSlug) {
  if (!recipeSlug) return null;
  if (groupSlug) {
    return `/g/${encodeURIComponent(groupSlug)}/r/${encodeURIComponent(recipeSlug)}`;
  }
  return `/r/${encodeURIComponent(recipeSlug)}`;
}

function createUpstreamClient(hostname, port) {
  function requestJson(method, reqPath, authHeaders, bodyObj, options = {}) {
    const timeoutMs = options.timeoutMs || INTERNAL_TIMEOUT_MS;
    return new Promise((resolve, reject) => {
      const headers = { ...authHeaders };
      let payload = null;
      if (bodyObj !== undefined) {
        payload = Buffer.from(JSON.stringify(bodyObj), "utf8");
        headers["Content-Type"] = "application/json";
        headers["Content-Length"] = String(payload.length);
      }

      const req = http.request(
        { hostname, port, method, path: reqPath, headers, timeout: timeoutMs },
        (res) => {
          const chunks = [];
          let totalBytes = 0;
          res.on("data", (chunk) => {
            totalBytes += chunk.length;
            if (totalBytes <= MAX_JSON_BYTES) chunks.push(chunk);
          });
          res.on("end", () => {
            if (totalBytes > MAX_JSON_BYTES) {
              reject(new Error("Internal upstream response exceeded size limit"));
              return;
            }
            const raw = Buffer.concat(chunks);
            const decoded = decodeBody(raw, res.headers["content-encoding"]);
            const text = (decoded ? decoded.buffer : raw).toString("utf8");
            let json = null;
            try {
              json = text ? JSON.parse(text) : null;
            } catch {
              json = null;
            }
            resolve({ statusCode: res.statusCode || 502, json, text });
          });
        }
      );

      req.on("timeout", () => {
        req.destroy(new Error("Internal upstream request timed out"));
      });
      req.on("error", reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  async function resolveFoodsById(ids, authHeaders) {
    const map = new Map();
    if (!Array.isArray(ids) || ids.length === 0) return map;
    await Promise.all(
      ids.map(async (id) => {
        try {
          const res = await requestJson(
            "GET",
            `/api/foods/${encodeURIComponent(id)}`,
            authHeaders
          );
          if (res.statusCode >= 200 && res.statusCode < 300 && res.json && res.json.name) {
            map.set(id, res.json);
          }
        } catch {
          // Best-effort food name lookup.
        }
      })
    );
    return map;
  }

  async function fixImportedRecipeIngredients(slug, authHeaders) {
    if (!slug) return false;
    const encodedSlug = encodeURIComponent(slug);
    const getRes = await requestJson("GET", `/api/recipes/${encodedSlug}`, authHeaders);
    if (getRes.statusCode < 200 || getRes.statusCode >= 300 || !getRes.json) {
      return false;
    }

    const recipe = getRes.json;
    const patchBody = {};

    if (Array.isArray(recipe.recipeIngredient) && recipe.recipeIngredient.length > 0) {
      const { changed, ingredients } = await expandRecipeIngredients(recipe.recipeIngredient, {
        parseIngredients: async (texts) => {
          const res = await requestJson("POST", "/api/parser/ingredients", authHeaders, {
            parser: "nlp",
            ingredients: texts,
          });
          return res.statusCode >= 200 && res.statusCode < 300 && Array.isArray(res.json)
            ? res.json
            : null;
        },
        getFoodById: async (id) => {
          const res = await requestJson("GET", `/api/foods/${encodeURIComponent(id)}`, authHeaders);
          return res.statusCode >= 200 && res.statusCode < 300 ? res.json : null;
        },
      });
      if (changed) {
        patchBody.recipeIngredient = ingredients;
      }
    }

    if (Array.isArray(recipe.recipeInstructions) && recipe.recipeInstructions.length > 0) {
      const stepCheck = sanitizeStepSummaries(recipe.recipeInstructions);
      if (stepCheck.changed) {
        patchBody.recipeInstructions = stepCheck.instructions;
      }
    }

    if (Object.keys(patchBody).length === 0) return false;

    const patchRes = await requestJson("PATCH", `/api/recipes/${encodedSlug}`, authHeaders, patchBody);
    return patchRes.statusCode >= 200 && patchRes.statusCode < 300;
  }

  async function getCurrentUser(authHeaders) {
    if (!authHeaders.Authorization && !authHeaders.Cookie) return null;
    try {
      const res = await requestJson("GET", "/api/users/self", authHeaders);
      if (res.statusCode >= 200 && res.statusCode < 300 && res.json && res.json.id) {
        return res.json;
      }
    } catch {
      return null;
    }
    return null;
  }

  async function getAiSettingsAndProvider(authHeaders) {
    try {
      const settingsRes = await requestJson("GET", "/api/groups/ai-providers/settings", authHeaders);
      if (settingsRes.statusCode < 200 || settingsRes.statusCode >= 300 || !settingsRes.json) {
        return null;
      }
      const settings = settingsRes.json;
      let provider = null;
      if (settings.defaultProviderId) {
        const summaryMatch = Array.isArray(settings.providers)
          ? settings.providers.find((p) => p && p.id === settings.defaultProviderId)
          : null;
        provider = {
          id: settings.defaultProviderId,
          name: summaryMatch?.name || "AI Provider",
          model: null,
        };
        try {
          const provRes = await requestJson(
            "GET",
            `/api/groups/ai-providers/providers/${encodeURIComponent(settings.defaultProviderId)}`,
            authHeaders
          );
          if (provRes.statusCode >= 200 && provRes.statusCode < 300 && provRes.json) {
            provider = {
              id: provRes.json.id || settings.defaultProviderId,
              name: provRes.json.name || provider.name,
              model: provRes.json.model || null,
              baseUrl: provRes.json.baseUrl ?? null,
              timeout: provRes.json.timeout ?? 300,
              requestHeaders: provRes.json.requestHeaders || {},
              requestParams: provRes.json.requestParams || {},
            };
          }
        } catch {
          // Best-effort provider model lookup.
        }
      }
      return { settings, provider };
    } catch {
      return null;
    }
  }

  return {
    fixImportedRecipeIngredients,
    getAiSettingsAndProvider,
    getCurrentUser,
    requestJson,
    resolveFoodsById,
  };
}

function loadBrandAssets(assetsDir) {
  const dir = assetsDir || __dirname;
  const assets = new Map();
  const files = [
    [BRAND_DARK_ROUTE, "pockets-edition-dark.svg"],
    [BRAND_LIGHT_ROUTE, "pockets-edition-light.svg"],
  ];
  for (const [route, filename] of files) {
    const filePath = path.join(dir, filename);
    if (fs.existsSync(filePath)) {
      const content = fs.readFileSync(filePath);
      assets.set(route, {
        buffer: content,
        contentType: "image/svg+xml; charset=utf-8",
        etag: `"${computeHash(content)}"`,
      });
    }
  }
  return assets;
}

function createProxyServer({ upstreamUrl, cssContent, uiJsContent, assetsDir, dataDir, aiApiKey, signInJs = "" }) {
  const resolvedAiApiKey = typeof aiApiKey === "string" ? aiApiKey : process.env.AI_API_KEY || "";
  const upstream = new URL(upstreamUrl);
  const upstreamPort = upstream.port
    ? Number(upstream.port)
    : upstream.protocol === "https:"
      ? 443
      : 80;
  const cssText = typeof cssContent === "string" ? cssContent : "";
  const defaultUiJsPath = path.join(assetsDir || __dirname, "pocket-ui.js");
  const uiJsText =
    typeof uiJsContent === "string"
      ? uiJsContent
      : fs.existsSync(defaultUiJsPath)
        ? fs.readFileSync(defaultUiJsPath, "utf8")
        : "";

  const cssBuffer = Buffer.from(cssText, "utf8");
  const cssHash = computeHash(cssText);
  const cssEtag = `"${cssHash}"`;

  const uiJsBuffer = Buffer.from(uiJsText, "utf8");
  const uiHash = uiJsText ? computeHash(uiJsText) : "";
  const uiEtag = uiHash ? `"${uiHash}"` : "";

  const assetHash =
    uiHash || signInJs ? computeHash([cssHash, uiHash, signInJs].filter(Boolean).join(":")) : cssHash;
  const brandAssets = loadBrandAssets(assetsDir);
  const upstreamClient = createUpstreamClient(upstream.hostname, upstreamPort);
  const aiFeed = createAiFeedStore({ dataDir });
  const promptState = createPromptStateStore({ dataDir });
  const mealTypes = createMealTypeService({
    upstreamClient,
    aiFeed,
    dataDir,
    callAi: (request) => callProviderJson({ ...request, apiKey: resolvedAiApiKey }),
  });
  const promptSeedInFlight = new Map();

  // Preview cache & mutex for temporarily enabling enrichNonAiImports
  const previewCache = new Map();
  let enrichToggleChain = Promise.resolve();

  function prunePreviewCache() {
    const now = Date.now();
    for (const [key, item] of previewCache.entries()) {
      if (now - item.createdAt > PREVIEW_TTL_MS) {
        previewCache.delete(key);
      }
    }
    while (previewCache.size > MAX_CACHED_PREVIEWS) {
      const oldestKey = previewCache.keys().next().value;
      if (!oldestKey) break;
      previewCache.delete(oldestKey);
    }
  }

  async function withEnrichNonAiEnabled(authHeaders, settings, taskFn) {
    if (settings.enrichNonAiImports) {
      return taskFn();
    }

    const runLocked = async () => {
      const enablePayload = {
        defaultProviderId: settings.defaultProviderId ?? null,
        audioProviderId: settings.audioProviderId ?? null,
        imageProviderId: settings.imageProviderId ?? null,
        enrichNonAiImports: true,
      };
      const putRes = await upstreamClient.requestJson(
        "PUT",
        "/api/groups/ai-providers/settings",
        authHeaders,
        enablePayload
      );
      if (putRes.statusCode === 401 || putRes.statusCode === 403) {
        const err = new Error(
          "Auto-enrichment is off in Group Settings and your account doesn't have permission to toggle it temporarily. Ask a group manager to enable 'Enrich Non-AI Imports' in Group Settings."
        );
        err.statusCode = 403;
        err.code = "ENRICH_DISABLED";
        throw err;
      }
      if (putRes.statusCode < 200 || putRes.statusCode >= 300) {
        const err = new Error("Failed to enable AI enrichment for this run.");
        err.statusCode = 502;
        err.code = "ENRICH_TOGGLE_FAILED";
        throw err;
      }

      try {
        return await taskFn();
      } finally {
        try {
          await upstreamClient.requestJson(
            "PUT",
            "/api/groups/ai-providers/settings",
            authHeaders,
            {
              ...enablePayload,
              enrichNonAiImports: false,
            }
          );
        } catch {
          // Best-effort restore of original setting.
        }
      }
    };

    const next = enrichToggleChain.then(runLocked, runLocked);
    enrichToggleChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  async function logAutoRecipeImport(slug, authHeaders, durationMs, kind) {
    if (!slug) return;
    try {
      const [user, aiInfo] = await Promise.all([
        upstreamClient.getCurrentUser(authHeaders),
        upstreamClient.getAiSettingsAndProvider(authHeaders),
      ]);
      if (!aiInfo || !aiInfo.settings) return;
      if (kind === "enrich_auto" && !aiInfo.settings.enrichNonAiImportsEnabled) {
        return;
      }
      const recipeRes = await upstreamClient.requestJson(
        "GET",
        `/api/recipes/${encodeURIComponent(slug)}`,
        authHeaders
      );
      if (recipeRes.statusCode < 200 || recipeRes.statusCode >= 300 || !recipeRes.json) {
        return;
      }
      const recipe = recipeRes.json;
      const summaryData = summarizeImportedRecipe(recipe, { kind });
      aiFeed.addEntry({
        groupId: user?.groupId || recipe.groupId || null,
        kind,
        status: "completed",
        trigger: kind === "import_ai" ? "manual" : "auto",
        recipe: {
          name: recipe.name || slug,
          slug: recipe.slug || slug,
          urlPath: buildRecipeUrlPath(user?.groupSlug, recipe.slug || slug),
        },
        provider: aiInfo.provider ? { name: aiInfo.provider.name, model: aiInfo.provider.model } : null,
        durationMs,
        summary: summaryData.summary,
        details: summaryData.details,
      });
    } catch {
      // Never impact user imports on best-effort AI feed logging.
    }
  }

  async function logAiImportFailure(authHeaders, durationMs, errorMessage) {
    try {
      const [user, aiInfo] = await Promise.all([
        upstreamClient.getCurrentUser(authHeaders),
        upstreamClient.getAiSettingsAndProvider(authHeaders),
      ]);
      aiFeed.addEntry({
        groupId: user?.groupId || null,
        kind: "import_ai",
        status: "failed",
        trigger: "manual",
        recipe: null,
        provider: aiInfo?.provider ? { name: aiInfo.provider.name, model: aiInfo.provider.model } : null,
        durationMs,
        summary: `AI recipe import failed: ${errorMessage || "Unknown error"}`,
        details: { error: errorMessage || "Unknown error" },
      });
    } catch {
      // Best-effort.
    }
  }

  async function logAiParserRun(authHeaders, durationMs, ingredientCount, ok, errorMessage) {
    try {
      const [user, aiInfo] = await Promise.all([
        upstreamClient.getCurrentUser(authHeaders),
        upstreamClient.getAiSettingsAndProvider(authHeaders),
      ]);
      const count = ingredientCount || 1;
      const word = count === 1 ? "ingredient" : "ingredients";
      aiFeed.addEntry({
        groupId: user?.groupId || null,
        kind: "parse_ai",
        status: ok ? "completed" : "failed",
        trigger: "manual",
        recipe: null,
        provider: aiInfo?.provider ? { name: aiInfo.provider.name, model: aiInfo.provider.model } : null,
        durationMs,
        summary: ok
          ? `Parsed ${count} ${word} with AI`
          : `AI ingredient parse failed: ${errorMessage || "Request error"}`,
        details: {
          stats: { ingredientsParsed: count },
          ...(ok ? {} : { error: errorMessage || "Request error" }),
        },
      });
    } catch {
      // Best-effort.
    }
  }

  async function logProviderTest(authHeaders, providerId, durationMs, resultJson, statusCode) {
    try {
      const [user, aiInfo] = await Promise.all([
        upstreamClient.getCurrentUser(authHeaders),
        upstreamClient.getAiSettingsAndProvider(authHeaders),
      ]);
      let providerMeta = aiInfo?.provider || null;
      if (providerId && aiInfo?.settings?.providers) {
        const found = aiInfo.settings.providers.find((p) => p.id === providerId);
        if (found) {
          providerMeta = {
            name: found.name,
            model: providerMeta?.id === providerId ? providerMeta.model : null,
          };
        }
      }
      const ok = statusCode >= 200 && statusCode < 300 && resultJson?.success !== false;
      const detailMsg = resultJson?.message || resultJson?.detail || (ok ? "Connection succeeded" : "Test failed");
      aiFeed.addEntry({
        groupId: user?.groupId || null,
        kind: "provider_test",
        status: ok ? "completed" : "failed",
        trigger: "manual",
        recipe: null,
        provider: providerMeta ? { name: providerMeta.name, model: providerMeta.model } : null,
        durationMs,
        summary: ok ? `AI provider test passed` : `AI provider test failed: ${detailMsg}`,
        details: { message: detailMsg, ...(ok ? {} : { error: detailMsg }) },
      });
    } catch {
      // Best-effort.
    }
  }

  async function fetchPromptStatus(authHeaders) {
    try {
      const res = await upstreamClient.requestJson("GET", "/api/groups/ai-providers/prompts", authHeaders);
      if (res.statusCode >= 200 && res.statusCode < 300 && res.json) {
        return { promptsPayload: res.json, promptStatus: inspectPromptStatus(res.json) };
      }
    } catch {
      // Best-effort prompt inspection.
    }
    return { promptsPayload: null, promptStatus: null };
  }

  async function applyPocketPromptPresets(authHeaders, user, { onlyUntouched = true, trigger = "auto" } = {}) {
    const { promptsPayload } = await fetchPromptStatus(authHeaders);
    if (!promptsPayload || !Array.isArray(promptsPayload.prompts)) {
      return { ok: false, statusCode: 403, promptStatus: null, appliedLabels: [] };
    }

    const byName = new Map();
    for (const p of promptsPayload.prompts) {
      if (p && typeof p.name === "string") byName.set(p.name, p);
    }

    let latestPayload = promptsPayload;
    const appliedLabels = [];

    for (const preset of POCKET_PROMPT_PRESETS) {
      const current = byName.get(preset.name);
      if (!current) continue;
      if (onlyUntouched && current.mode) {
        continue;
      }
      const putRes = await upstreamClient.requestJson(
        "PUT",
        `/api/groups/ai-providers/prompts/${encodeURIComponent(preset.name)}`,
        authHeaders,
        { mode: preset.mode, content: preset.content }
      );
      if (putRes.statusCode === 401 || putRes.statusCode === 403) {
        return { ok: false, statusCode: putRes.statusCode, promptStatus: inspectPromptStatus(latestPayload), appliedLabels };
      }
      if (putRes.statusCode >= 200 && putRes.statusCode < 300) {
        if (putRes.json && Array.isArray(putRes.json.prompts)) {
          latestPayload = putRes.json;
        }
        appliedLabels.push(preset.label);
      }
    }

    promptState.setGroupState(user?.groupId || null, {
      seededVersion: POCKET_PROMPTS_VERSION,
      optedOut: false,
    });

    if (appliedLabels.length > 0) {
      aiFeed.addEntry({
        groupId: user?.groupId || null,
        kind: "prompt_defaults",
        status: "completed",
        trigger,
        recipe: null,
        provider: null,
        durationMs: null,
        summary: `Applied Pockets Edition AI prompt defaults (${appliedLabels.join(", ")})`,
        details: { appliedPrompts: appliedLabels },
      });
    }

    return {
      ok: true,
      statusCode: 200,
      promptStatus: inspectPromptStatus(latestPayload),
      appliedLabels,
    };
  }

  async function ensurePocketPromptsSeeded(authHeaders, user, aiSettings) {
    if (!aiSettings?.aiEnabled || !(user?.canManage || user?.admin)) {
      return null;
    }
    const groupKey = user.groupId || "default";
    const groupState = promptState.getGroupState(groupKey);
    if (groupState.optedOut || (groupState.seededVersion || 0) >= POCKET_PROMPTS_VERSION) {
      return null;
    }
    if (promptSeedInFlight.has(groupKey)) {
      return promptSeedInFlight.get(groupKey);
    }
    const task = applyPocketPromptPresets(authHeaders, user, {
      onlyUntouched: true,
      trigger: "auto",
    })
      .catch(() => null)
      .finally(() => {
        promptSeedInFlight.delete(groupKey);
      });
    promptSeedInFlight.set(groupKey, task);
    return task;
  }

  async function handleMealTypesApi(req, res, action, authHeaders) {
    if (req.method !== (action ? "POST" : "GET")) return false;
    if (action && !isSameOriginWrite(req)) {
      sendJson(res, 403, { message: "Cross-origin requests are not allowed" });
      return true;
    }
    const user = await upstreamClient.getCurrentUser(authHeaders);
    if (!user) {
      sendJson(res, 401, { message: "Authentication required" });
      return true;
    }
    try {
      const body = action ? await readJsonRequestBody(req) : null;
      let result;
      if (action === "suggest") result = await mealTypes.suggest(authHeaders, body);
      else if (action === "apply") result = await mealTypes.apply(authHeaders, user, body);
      else if (action === "dismiss") result = await mealTypes.dismiss(authHeaders, body);
      else result = await mealTypes.getOverview(authHeaders);
      sendJson(res, 200, result);
    } catch (err) {
      sendJson(res, err.statusCode || 502, {
        code: err.code || "MEAL_TYPES_FAILED",
        message: err.message || "Could not update meal types.",
      });
    }
    return true;
  }

  async function handlePocketApi(req, res, parsedUrl) {
    const authHeaders = extractAuthHeaders(req.headers);

    const mealTypesMatch = POCKET_MEAL_TYPES_ROUTE_RE.exec(parsedUrl.pathname);
    if (mealTypesMatch) {
      return handleMealTypesApi(req, res, mealTypesMatch[1] || null, authHeaders);
    }

    if (parsedUrl.pathname === "/__pocket/api/ai-status" && req.method === "GET") {
      const user = await upstreamClient.getCurrentUser(authHeaders);
      if (!user) {
        sendJson(res, 401, { message: "Authentication required" });
        return true;
      }
      const slugParam = (parsedUrl.searchParams.get("slug") || "").trim();
      const [aiInfo, recipeRes] = await Promise.all([
        upstreamClient.getAiSettingsAndProvider(authHeaders),
        slugParam
          ? upstreamClient
              .requestJson("GET", `/api/recipes/${encodeURIComponent(slugParam)}`, authHeaders)
              .catch(() => null)
          : Promise.resolve(null),
      ]);
      const settings = aiInfo?.settings || {};
      await ensurePocketPromptsSeeded(authHeaders, user, settings);
      let recipeHistory = null;
      let recipeMeta = null;
      let mealTypeSuggestion = null;
      if (slugParam) {
        const rawHist = aiFeed.getRecipeHistory(slugParam, { groupId: user.groupId || null });
        recipeHistory = {
          totalRuns: rawHist.totalRuns,
          alreadyEnriched: rawHist.alreadyEnriched,
          lastRun: rawHist.lastRun ? serializeFeedEntryForClient(rawHist.lastRun) : null,
          lastAppliedRun: rawHist.lastAppliedRun
            ? serializeFeedEntryForClient(rawHist.lastAppliedRun)
            : null,
        };
        if (recipeRes && recipeRes.statusCode >= 200 && recipeRes.statusCode < 300 && recipeRes.json) {
          const rec = recipeRes.json;
          mealTypeSuggestion = mealTypes.getImportSuggestion(slugParam, rec);
          const ings = Array.isArray(rec.recipeIngredient) ? rec.recipeIngredient : [];
          const steps = Array.isArray(rec.recipeInstructions) ? rec.recipeInstructions : [];
          recipeMeta = {
            stepCount: steps.length,
            ingredientCount: ings.length,
            unparsedIngredientCount: collectUnparsedIngredients(rec).length,
          };
        }
      }
      sendJson(res, 200, {
        aiEnabled: Boolean(settings.aiEnabled),
        enrichNonAiImports: Boolean(settings.enrichNonAiImports),
        enrichNonAiImportsEnabled: Boolean(settings.enrichNonAiImportsEnabled),
        provider: aiInfo?.provider
          ? { name: aiInfo.provider.name, model: aiInfo.provider.model }
          : null,
        groupSlug: user.groupSlug || null,
        canManage: Boolean(user.canManage || user.admin),
        recipeHistory,
        recipeMeta,
        mealTypeSuggestion,
      });
      return true;
    }

    if (parsedUrl.pathname === "/__pocket/api/ai-feed" && req.method === "GET") {
      const user = await upstreamClient.getCurrentUser(authHeaders);
      if (!user) {
        sendJson(res, 401, { message: "Authentication required" });
        return true;
      }
      const aiInfo = await upstreamClient.getAiSettingsAndProvider(authHeaders);
      const settings = aiInfo?.settings || {};
      await ensurePocketPromptsSeeded(authHeaders, user, settings);
      const { promptStatus } =
        user.canManage || user.admin ? await fetchPromptStatus(authHeaders) : { promptStatus: null };
      const limitParam = Number(parsedUrl.searchParams.get("limit") || "100");
      const entries = aiFeed
        .listEntries({
          groupId: user.groupId || null,
          limit: Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, 200) : 100,
        })
        .map(serializeFeedEntryForClient);
      sendJson(res, 200, {
        entries,
        aiSettings: {
          aiEnabled: Boolean(settings.aiEnabled),
          enrichNonAiImports: Boolean(settings.enrichNonAiImports),
          enrichNonAiImportsEnabled: Boolean(settings.enrichNonAiImportsEnabled),
          provider: aiInfo?.provider
            ? { name: aiInfo.provider.name, model: aiInfo.provider.model }
            : null,
        },
        promptStatus,
        canManage: Boolean(user.canManage || user.admin),
        groupSlug: user.groupSlug || null,
      });
      return true;
    }

    if (parsedUrl.pathname === "/__pocket/api/ai-prompts/apply" && req.method === "POST") {
      if (!isSameOriginWrite(req)) {
        sendJson(res, 403, { message: "Cross-origin requests are not allowed" });
        return true;
      }
      const user = await upstreamClient.getCurrentUser(authHeaders);
      if (!user) {
        sendJson(res, 401, { message: "Authentication required" });
        return true;
      }
      const result = await applyPocketPromptPresets(authHeaders, user, {
        onlyUntouched: false,
        trigger: "manual",
      });
      if (!result.ok) {
        sendJson(res, result.statusCode === 401 || result.statusCode === 403 ? 403 : 502, {
          message: "Group manager permissions are required to update AI prompts.",
        });
        return true;
      }
      sendJson(res, 200, {
        applied: true,
        appliedLabels: result.appliedLabels,
        promptStatus: result.promptStatus,
      });
      return true;
    }

    if (parsedUrl.pathname === "/__pocket/api/ai-feed" && req.method === "DELETE") {
      if (!isSameOriginWrite(req)) {
        sendJson(res, 403, { message: "Cross-origin requests are not allowed" });
        return true;
      }
      const user = await upstreamClient.getCurrentUser(authHeaders);
      if (!user) {
        sendJson(res, 401, { message: "Authentication required" });
        return true;
      }
      const cleared = aiFeed.clearEntries({ groupId: user.groupId || null });
      sendJson(res, 200, { cleared });
      return true;
    }

    const revertMatch = POCKET_REVERT_ROUTE_RE.exec(parsedUrl.pathname);
    if (revertMatch && req.method === "POST") {
      if (!isSameOriginWrite(req)) {
        sendJson(res, 403, { message: "Cross-origin requests are not allowed" });
        return true;
      }
      const user = await upstreamClient.getCurrentUser(authHeaders);
      if (!user) {
        sendJson(res, 401, { message: "Authentication required" });
        return true;
      }

      const entryId = decodeURIComponent(revertMatch[1]);
      const entry = aiFeed.getEntry(entryId, { groupId: user.groupId || null });
      if (!entry) {
        sendJson(res, 404, { code: "ENTRY_NOT_FOUND", message: "AI feed entry not found." });
        return true;
      }
      if (entry.status === "reverted") {
        sendJson(res, 409, { code: "ALREADY_REVERTED", message: "This AI edit was already reverted." });
        return true;
      }
      if (entry.status !== "applied" || !entry.revertRecord) {
        sendJson(res, 400, {
          code: "NOT_REVERTABLE",
          message: "This AI feed entry cannot be reverted automatically.",
        });
        return true;
      }

      const targetSlug = entry.revertRecord.recipeSlug || entry.recipe?.slug;
      if (!targetSlug) {
        sendJson(res, 400, { code: "MISSING_RECIPE", message: "Recipe slug is missing for this entry." });
        return true;
      }

      const recipeRes = await upstreamClient.requestJson(
        "GET",
        `/api/recipes/${encodeURIComponent(targetSlug)}`,
        authHeaders
      );
      if (recipeRes.statusCode === 404) {
        sendJson(res, 404, {
          code: "RECIPE_NOT_FOUND",
          message: "This recipe no longer exists in Mealie.",
        });
        return true;
      }
      if (recipeRes.statusCode < 200 || recipeRes.statusCode >= 300 || !recipeRes.json) {
        sendJson(res, 502, {
          code: "RECIPE_LOAD_FAILED",
          message: "Could not load the recipe from Mealie to revert.",
        });
        return true;
      }

      const revertPlan = buildRevertPatch(recipeRes.json, entry.revertRecord);
      if (revertPlan.hasChanges) {
        const patchRes = await upstreamClient.requestJson(
          "PATCH",
          `/api/recipes/${encodeURIComponent(targetSlug)}`,
          authHeaders,
          revertPlan.patch
        );
        if (patchRes.statusCode < 200 || patchRes.statusCode >= 300) {
          const detail =
            (patchRes.json && (patchRes.json.detail || patchRes.json.message)) ||
            "Failed to revert recipe changes.";
          sendJson(
            res,
            patchRes.statusCode >= 400 && patchRes.statusCode < 500 ? patchRes.statusCode : 502,
            {
              code: "REVERT_PATCH_FAILED",
              message: typeof detail === "string" ? detail : "Failed to revert recipe changes.",
            }
          );
          return true;
        }
      }

      const updatedEntry = aiFeed.updateEntry(entry.id, {
        status: "reverted",
        revertedAt: new Date().toISOString(),
        revertSummary: revertPlan.summary,
        revertRecord: null,
      });

      sendJson(res, 200, {
        reverted: true,
        slug: targetSlug,
        summary: revertPlan.summary,
        stats: revertPlan.stats,
        feedEntry: serializeFeedEntryForClient(updatedEntry),
      });
      return true;
    }

    const enrichMatch = POCKET_ENRICH_ROUTE_RE.exec(parsedUrl.pathname);
    if (enrichMatch && req.method === "POST") {
      if (!isSameOriginWrite(req)) {
        sendJson(res, 403, { message: "Cross-origin requests are not allowed" });
        return true;
      }
      const user = await upstreamClient.getCurrentUser(authHeaders);
      if (!user) {
        sendJson(res, 401, { message: "Authentication required" });
        return true;
      }

      const slug = decodeURIComponent(enrichMatch[1]);
      const action = enrichMatch[2];
      let body;
      try {
        body = await readJsonRequestBody(req);
      } catch (err) {
        sendJson(res, err.statusCode || 400, { message: err.message });
        return true;
      }

      if (action === "questions") {
        const startedAt = Date.now();
        const recipeUrlPath =
          typeof body.recipeUrlPath === "string" && body.recipeUrlPath.startsWith("/")
            ? body.recipeUrlPath
            : buildRecipeUrlPath(user.groupSlug, slug);

        const [recipeRes, aiInfo] = await Promise.all([
          upstreamClient.requestJson("GET", `/api/recipes/${encodeURIComponent(slug)}`, authHeaders),
          upstreamClient.getAiSettingsAndProvider(authHeaders),
        ]);

        if (recipeRes.statusCode < 200 || recipeRes.statusCode >= 300 || !recipeRes.json) {
          sendJson(res, recipeRes.statusCode === 404 ? 404 : 502, {
            code: "RECIPE_NOT_FOUND",
            message: "Could not load this recipe from Mealie.",
          });
          return true;
        }

        const originalRecipe = recipeRes.json;
        const settings = aiInfo?.settings || null;
        const fullProvider = aiInfo?.provider || null;
        const publicProvider = fullProvider
          ? { name: fullProvider.name, model: fullProvider.model }
          : null;

        if (!settings || !settings.aiEnabled || !fullProvider) {
          sendJson(res, 400, {
            code: "NO_AI_PROVIDER",
            message: "No AI provider is configured for your group. Configure one in Group Settings first.",
          });
          return true;
        }

        const recipeContext = buildRecipePromptContext(originalRecipe);
        if (!recipeContext) {
          sendJson(res, 400, {
            code: "EMPTY_RECIPE",
            message: "Add a title or ingredients first so AI has enough context to ask questions.",
          });
          return true;
        }

        try {
          const rawJson = await callProviderJson({
            provider: fullProvider,
            apiKey: resolvedAiApiKey,
            systemPrompt: CLARIFY_SYSTEM_PROMPT,
            userMessage: recipeContext,
            temperature: 0.25,
          });
          const normalized = normalizeClarifyingQuestions(rawJson);
          const durationMs = Date.now() - startedAt;

          aiFeed.addEntry({
            groupId: user.groupId || originalRecipe.groupId || null,
            kind: "clarify_ai",
            status: "completed",
            trigger: "manual",
            recipe: {
              name: originalRecipe.name || slug,
              slug: originalRecipe.slug || slug,
              urlPath: recipeUrlPath,
            },
            provider: publicProvider,
            durationMs,
            summary: normalized.needsQuestions
              ? `Asked ${normalized.questions.length} clarifying ${normalized.questions.length === 1 ? "question" : "questions"} before generating steps`
              : "No clarifying questions needed — ready to generate steps",
            details: {
              questions: normalized.questions.map((q) => q.question),
            },
          });

          sendJson(res, 200, {
            needsQuestions: normalized.needsQuestions,
            intro: normalized.intro,
            questions: normalized.questions,
            provider: publicProvider,
            durationMs,
          });
          return true;
        } catch (err) {
          const durationMs = Date.now() - startedAt;
          aiFeed.addEntry({
            groupId: user.groupId || originalRecipe.groupId || null,
            kind: "clarify_ai",
            status: "failed",
            trigger: "manual",
            recipe: {
              name: originalRecipe.name || slug,
              slug: originalRecipe.slug || slug,
              urlPath: recipeUrlPath,
            },
            provider: publicProvider,
            durationMs,
            summary: `AI questions failed: ${err.message || "Unknown error"}`,
            details: { error: err.message || "Unknown error" },
          });
          sendJson(res, err.statusCode || 502, {
            code: err.code || "CLARIFY_FAILED",
            message: err.message || "Could not generate clarifying questions.",
          });
          return true;
        }
      }

      if (action === "generate-steps") {
        const startedAt = Date.now();
        const includeTags = Boolean(body.includeTags);
        const includeCategories = Boolean(body.includeCategories);
        const wantParseIngredients = Boolean(body.parseIngredients);
        const answers = Array.isArray(body.answers) ? body.answers : [];
        const extraNotes = typeof body.extraNotes === "string" ? body.extraNotes : "";
        const recipeUrlPath =
          typeof body.recipeUrlPath === "string" && body.recipeUrlPath.startsWith("/")
            ? body.recipeUrlPath
            : buildRecipeUrlPath(user.groupSlug, slug);

        const [recipeRes, aiInfo] = await Promise.all([
          upstreamClient.requestJson("GET", `/api/recipes/${encodeURIComponent(slug)}`, authHeaders),
          upstreamClient.getAiSettingsAndProvider(authHeaders),
        ]);

        if (recipeRes.statusCode < 200 || recipeRes.statusCode >= 300 || !recipeRes.json) {
          sendJson(res, recipeRes.statusCode === 404 ? 404 : 502, {
            code: "RECIPE_NOT_FOUND",
            message: "Could not load this recipe from Mealie.",
          });
          return true;
        }

        const originalRecipe = recipeRes.json;
        const settings = aiInfo?.settings || null;
        const fullProvider = aiInfo?.provider || null;
        const publicProvider = fullProvider
          ? { name: fullProvider.name, model: fullProvider.model }
          : null;

        if (!settings || !settings.aiEnabled || !fullProvider) {
          sendJson(res, 400, {
            code: "NO_AI_PROVIDER",
            message: "No AI provider is configured for your group. Configure one in Group Settings first.",
          });
          return true;
        }

        await ensurePocketPromptsSeeded(authHeaders, user, settings);

        let tempSlug = null;
        try {
          const rawStepsJson = await callProviderJson({
            provider: fullProvider,
            apiKey: resolvedAiApiKey,
            systemPrompt: GENERATE_STEPS_SYSTEM_PROMPT,
            userMessage: buildGenerateStepsUserMessage(originalRecipe, { answers, extraNotes }),
            temperature: 0.25,
          });
          const generatedSteps = normalizeGeneratedSteps(
            rawStepsJson,
            originalRecipe.recipeIngredient
          );

          // Optionally suggest tags & categories via Mealie's organizer resolver using the generated steps too
          let tempRecipe = null;
          if (includeTags || includeCategories) {
            try {
              tempRecipe = await withEnrichNonAiEnabled(authHeaders, settings, async () => {
                const baseSchema = buildSchemaOrgForEnrichment({
                  ...originalRecipe,
                  recipeInstructions:
                    generatedSteps.length > 0
                      ? generatedSteps.map((s) => ({ text: s.text }))
                      : originalRecipe.recipeInstructions,
                });
                const createRes = await upstreamClient.requestJson(
                  "POST",
                  "/api/recipes/create/html-or-json",
                  authHeaders,
                  {
                    data: JSON.stringify(baseSchema),
                    includeTags,
                    includeCategories,
                  },
                  { timeoutMs: AI_ENRICH_TIMEOUT_MS }
                );
                if (createRes.statusCode >= 200 && createRes.statusCode < 300 && typeof createRes.json === "string") {
                  tempSlug = createRes.json.trim();
                  const getTempRes = await upstreamClient.requestJson(
                    "GET",
                    `/api/recipes/${encodeURIComponent(tempSlug)}`,
                    authHeaders
                  );
                  if (getTempRes.statusCode >= 200 && getTempRes.statusCode < 300 && getTempRes.json) {
                    return getTempRes.json;
                  }
                }
                return null;
              });
            } catch {
              tempRecipe = null;
            } finally {
              if (tempSlug) {
                const slugToDelete = tempSlug;
                tempSlug = null;
                try {
                  await upstreamClient.requestJson(
                    "DELETE",
                    `/api/recipes/${encodeURIComponent(slugToDelete)}`,
                    authHeaders
                  );
                } catch {
                  // Best-effort cleanup.
                }
              }
            }
          }

          // Optionally parse unparsed ingredients with Mealie's AI ingredient parser
          const parsedIngredientsByIndex = new Map();
          const unparsedIngredients = collectUnparsedIngredients(originalRecipe);
          if (wantParseIngredients && unparsedIngredients.length > 0) {
            try {
              const parseRes = await upstreamClient.requestJson(
                "POST",
                "/api/parser/ingredients",
                authHeaders,
                {
                  parser: "openai",
                  ingredients: unparsedIngredients.map((u) => u.text),
                },
                { timeoutMs: AI_ENRICH_TIMEOUT_MS }
              );
              if (parseRes.statusCode >= 200 && parseRes.statusCode < 300 && Array.isArray(parseRes.json)) {
                for (let i = 0; i < unparsedIngredients.length && i < parseRes.json.length; i += 1) {
                  parsedIngredientsByIndex.set(unparsedIngredients[i].index, parseRes.json[i]);
                }
              }
            } catch {
              // Best-effort ingredient parsing alongside generated steps.
            }
          }

          const durationMs = Date.now() - startedAt;
          const plan = computeEnrichmentPlan(originalRecipe, tempRecipe || {}, {
            includeTags,
            includeCategories,
            parsedIngredientsByIndex,
            generatedSteps,
          });

          const previewGeneratedSteps = (plan.generatedSteps || []).map((gs) => ({
            stepNumber: gs.stepNumber,
            text: gs.text,
            linkedIngredients: (gs.linkedIngredients || []).map((li) => li.label),
            durationSeconds: gs.durationSeconds,
            durationLabel: gs.durationLabel,
          }));
          const previewParsedIngredients = (plan.ingredientChanges || []).map((ic) => ({
            before: ic.before,
            afterSummary: ic.afterSummary,
          }));

          const feedDetails = {
            stats: plan.stats,
            steps: [],
            generatedSteps: previewGeneratedSteps,
            parsedIngredients: previewParsedIngredients,
            addedTags: plan.addedTags.map((t) => t.name || t.slug).filter(Boolean),
            addedCategories: plan.addedCategories.map((c) => c.name || c.slug).filter(Boolean),
          };

          const feedEntry = aiFeed.addEntry({
            groupId: user.groupId || originalRecipe.groupId || null,
            kind: "enrich_manual",
            status: plan.hasChanges ? "previewed" : "no_changes",
            trigger: "manual",
            recipe: {
              name: originalRecipe.name || slug,
              slug: originalRecipe.slug || slug,
              urlPath: recipeUrlPath,
            },
            provider: publicProvider,
            durationMs,
            summary: plan.summary,
            details: feedDetails,
          });

          let previewId = null;
          if (plan.hasChanges) {
            prunePreviewCache();
            previewId = crypto.randomUUID();
            previewCache.set(previewId, {
              createdAt: Date.now(),
              groupId: user.groupId || originalRecipe.groupId || null,
              slug: originalRecipe.slug || slug,
              originalRecipe,
              plan,
              provider: publicProvider,
              feedEntryId: feedEntry.id,
              recipeUrlPath,
            });
          }

          sendJson(res, 200, {
            previewId,
            feedEntryId: feedEntry.id,
            recipe: {
              name: originalRecipe.name || slug,
              slug: originalRecipe.slug || slug,
              urlPath: recipeUrlPath,
            },
            provider: publicProvider,
            durationMs,
            hasChanges: plan.hasChanges,
            summary: plan.summary,
            stats: plan.stats,
            stepChanges: [],
            generatedSteps: previewGeneratedSteps,
            parsedIngredients: previewParsedIngredients,
            addedTags: plan.addedTags.map((t) => t.name || t.slug).filter(Boolean),
            addedCategories: plan.addedCategories.map((c) => c.name || c.slug).filter(Boolean),
          });
          return true;
        } catch (err) {
          const durationMs = Date.now() - startedAt;
          aiFeed.addEntry({
            groupId: user.groupId || originalRecipe.groupId || null,
            kind: "enrich_manual",
            status: "failed",
            trigger: "manual",
            recipe: {
              name: originalRecipe.name || slug,
              slug: originalRecipe.slug || slug,
              urlPath: recipeUrlPath,
            },
            provider: publicProvider,
            durationMs,
            summary: `Step generation failed: ${err.message || "Unknown error"}`,
            details: { error: err.message || "Unknown error" },
          });
          sendJson(res, err.statusCode || 502, {
            code: err.code || "GENERATE_STEPS_FAILED",
            message: err.message || "AI step generation failed.",
          });
          return true;
        }
      }

      if (action === "preview") {
        const startedAt = Date.now();
        const includeTags = Boolean(body.includeTags);
        const includeCategories = Boolean(body.includeCategories);
        const wantParseIngredients = Boolean(body.parseIngredients);
        const recipeUrlPath =
          typeof body.recipeUrlPath === "string" && body.recipeUrlPath.startsWith("/")
            ? body.recipeUrlPath
            : buildRecipeUrlPath(user.groupSlug, slug);

        const [recipeRes, aiInfo] = await Promise.all([
          upstreamClient.requestJson("GET", `/api/recipes/${encodeURIComponent(slug)}`, authHeaders),
          upstreamClient.getAiSettingsAndProvider(authHeaders),
        ]);

        if (recipeRes.statusCode < 200 || recipeRes.statusCode >= 300 || !recipeRes.json) {
          sendJson(res, recipeRes.statusCode === 404 ? 404 : 502, {
            code: "RECIPE_NOT_FOUND",
            message: "Could not load this recipe from Mealie.",
          });
          return true;
        }

        const originalRecipe = recipeRes.json;
        const settings = aiInfo?.settings || null;
        const provider = aiInfo?.provider
          ? { name: aiInfo.provider.name, model: aiInfo.provider.model }
          : null;

        if (!settings || !settings.aiEnabled) {
          sendJson(res, 400, {
            code: "NO_AI_PROVIDER",
            message: "No AI provider is configured for your group. Configure one in Group Settings first.",
          });
          return true;
        }

        await ensurePocketPromptsSeeded(authHeaders, user, settings);

        const instructions = Array.isArray(originalRecipe.recipeInstructions)
          ? originalRecipe.recipeInstructions
          : [];
        const unparsedIngredients = collectUnparsedIngredients(originalRecipe);
        const shouldRunWorkflow = instructions.length > 0 || includeTags || includeCategories;
        const shouldParseIngredients = wantParseIngredients && unparsedIngredients.length > 0;

        if (!shouldRunWorkflow && !shouldParseIngredients) {
          sendJson(res, 400, {
            code: "NOTHING_TO_ENRICH",
            message:
              instructions.length === 0
                ? "This recipe has no instruction steps. Enable ingredient parsing or tags & categories to enrich it with AI."
                : "Select at least one enrichment option to run.",
          });
          return true;
        }

        let tempSlug = null;
        try {
          let tempRecipe = null;
          if (shouldRunWorkflow) {
            try {
              tempRecipe = await withEnrichNonAiEnabled(authHeaders, settings, async () => {
                const attemptImport = async (schemaObj) =>
                  upstreamClient.requestJson(
                    "POST",
                    "/api/recipes/create/html-or-json",
                    authHeaders,
                    {
                      data: JSON.stringify(schemaObj),
                      includeTags,
                      includeCategories,
                    },
                    { timeoutMs: AI_ENRICH_TIMEOUT_MS }
                  );

                const schemaObj = buildSchemaOrgForEnrichment(originalRecipe);
                let createRes = await attemptImport(schemaObj);
                // Fallback if Mealie's JSON-LD scraper rejects an empty recipeInstructions array on a 0-step recipe
                if (
                  (createRes.statusCode < 200 || createRes.statusCode >= 300) &&
                  instructions.length === 0
                ) {
                  const fallbackSchema = {
                    ...schemaObj,
                    recipeInstructions: [
                      {
                        "@type": "HowToStep",
                        text: originalRecipe.description || originalRecipe.name || "Combine ingredients.",
                      },
                    ],
                  };
                  createRes = await attemptImport(fallbackSchema);
                }

                if (createRes.statusCode < 200 || createRes.statusCode >= 300 || typeof createRes.json !== "string") {
                  const detail =
                    (createRes.json && (createRes.json.detail || createRes.json.message)) ||
                    "Mealie failed to run AI enrichment on this recipe.";
                  const err = new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
                  err.statusCode = 502;
                  err.code = "ENRICH_UPSTREAM_FAILED";
                  throw err;
                }
                tempSlug = createRes.json.trim();
                const getTempRes = await upstreamClient.requestJson(
                  "GET",
                  `/api/recipes/${encodeURIComponent(tempSlug)}`,
                  authHeaders
                );
                if (getTempRes.statusCode < 200 || getTempRes.statusCode >= 300 || !getTempRes.json) {
                  const err = new Error("Could not read enriched recipe result.");
                  err.statusCode = 502;
                  throw err;
                }
                return getTempRes.json;
              });
            } finally {
              if (tempSlug) {
                const slugToDelete = tempSlug;
                tempSlug = null;
                try {
                  await upstreamClient.requestJson(
                    "DELETE",
                    `/api/recipes/${encodeURIComponent(slugToDelete)}`,
                    authHeaders
                  );
                } catch {
                  // Best-effort cleanup of temporary enrichment recipe.
                }
              }
            }
          }

          const parsedIngredientsByIndex = new Map();
          if (shouldParseIngredients) {
            const parseRes = await upstreamClient.requestJson(
              "POST",
              "/api/parser/ingredients",
              authHeaders,
              {
                parser: "openai",
                ingredients: unparsedIngredients.map((u) => u.text),
              },
              { timeoutMs: AI_ENRICH_TIMEOUT_MS }
            );
            if (parseRes.statusCode < 200 || parseRes.statusCode >= 300 || !Array.isArray(parseRes.json)) {
              if (!shouldRunWorkflow) {
                const detail =
                  (parseRes.json && (parseRes.json.detail || parseRes.json.message)) ||
                  "Mealie AI ingredient parser failed.";
                const err = new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
                err.statusCode = 502;
                err.code = "ENRICH_PARSE_FAILED";
                throw err;
              }
            } else {
              for (let i = 0; i < unparsedIngredients.length && i < parseRes.json.length; i += 1) {
                parsedIngredientsByIndex.set(unparsedIngredients[i].index, parseRes.json[i]);
              }
            }
          }

          const durationMs = Date.now() - startedAt;
          const plan = computeEnrichmentPlan(originalRecipe, tempRecipe || {}, {
            includeTags,
            includeCategories,
            parsedIngredientsByIndex,
          });

          const previewParsedIngredients = (plan.ingredientChanges || []).map((ic) => ({
            before: ic.before,
            afterSummary: ic.afterSummary,
          }));

          const feedDetails = {
            stats: plan.stats,
            steps: plan.stepChanges.map((sc) => ({
              stepNumber: sc.stepNumber,
              textSnippet: sc.textSnippet,
              addedIngredients: sc.addedIngredients.map((i) => i.label),
              durationBefore: sc.durationBefore,
              durationAfter: sc.durationAfter,
              durationAfterLabel: sc.durationAfterLabel,
              summaryBefore: sc.summaryBefore,
              summaryAfter: sc.summaryAfter,
              clearDuplicateSummary: Boolean(sc.clearDuplicateSummary),
              textAfter: sc.textAfter || null,
              textChanged: Boolean(sc.textAfter),
            })),
            parsedIngredients: previewParsedIngredients,
            addedTags: plan.addedTags.map((t) => t.name || t.slug).filter(Boolean),
            addedCategories: plan.addedCategories.map((c) => c.name || c.slug).filter(Boolean),
          };

          const feedEntry = aiFeed.addEntry({
            groupId: user.groupId || originalRecipe.groupId || null,
            kind: "enrich_manual",
            status: plan.hasChanges ? "previewed" : "no_changes",
            trigger: "manual",
            recipe: {
              name: originalRecipe.name || slug,
              slug: originalRecipe.slug || slug,
              urlPath: recipeUrlPath,
            },
            provider,
            durationMs,
            summary: plan.summary,
            details: feedDetails,
          });

          let previewId = null;
          if (plan.hasChanges) {
            prunePreviewCache();
            previewId = crypto.randomUUID();
            previewCache.set(previewId, {
              createdAt: Date.now(),
              groupId: user.groupId || originalRecipe.groupId || null,
              slug: originalRecipe.slug || slug,
              originalRecipe,
              plan,
              provider,
              feedEntryId: feedEntry.id,
              recipeUrlPath,
            });
          }

          sendJson(res, 200, {
            previewId,
            feedEntryId: feedEntry.id,
            recipe: {
              name: originalRecipe.name || slug,
              slug: originalRecipe.slug || slug,
              urlPath: recipeUrlPath,
            },
            provider,
            durationMs,
            hasChanges: plan.hasChanges,
            summary: plan.summary,
            stats: plan.stats,
            stepChanges: plan.stepChanges.map((sc) => ({
              stepNumber: sc.stepNumber,
              textSnippet: sc.textSnippet,
              addedIngredients: sc.addedIngredients.map((i) => i.label),
              durationBefore: sc.durationBefore,
              durationAfter: sc.durationAfter,
              durationAfterLabel: sc.durationAfterLabel,
              summaryBefore: sc.summaryBefore,
              summaryAfter: sc.summaryAfter,
              clearDuplicateSummary: Boolean(sc.clearDuplicateSummary),
              textAfter: sc.textAfter || null,
              textChanged: Boolean(sc.textAfter),
            })),
            parsedIngredients: previewParsedIngredients,
            addedTags: plan.addedTags.map((t) => t.name || t.slug).filter(Boolean),
            addedCategories: plan.addedCategories.map((c) => c.name || c.slug).filter(Boolean),
          });
          return true;
        } catch (err) {
          const durationMs = Date.now() - startedAt;
          aiFeed.addEntry({
            groupId: user.groupId || originalRecipe.groupId || null,
            kind: "enrich_manual",
            status: "failed",
            trigger: "manual",
            recipe: {
              name: originalRecipe.name || slug,
              slug: originalRecipe.slug || slug,
              urlPath: recipeUrlPath,
            },
            provider,
            durationMs,
            summary: `Enrichment failed: ${err.message || "Unknown error"}`,
            details: { error: err.message || "Unknown error" },
          });
          sendJson(res, err.statusCode || 502, {
            code: err.code || "ENRICH_FAILED",
            message: err.message || "AI enrichment failed.",
          });
          return true;
        }
      }

      if (action === "apply") {
        prunePreviewCache();
        const previewId = typeof body.previewId === "string" ? body.previewId.trim() : "";
        const cached = previewId ? previewCache.get(previewId) : null;
        if (!cached || cached.slug !== slug || (cached.groupId && user.groupId && cached.groupId !== user.groupId)) {
          sendJson(res, 410, {
            code: "PREVIEW_EXPIRED",
            message: "Enrichment preview expired. Please run preview again.",
          });
          return true;
        }

        const selected = buildSelectedPatch(cached.originalRecipe, cached.plan, {
          applyLinks: body.applyLinks !== false,
          applyDurations: body.applyDurations !== false,
          applySummaries: body.applySummaries !== false,
          applyDuplicateClears: body.applyDuplicateClears !== false,
          applyGeneratedSteps: body.applyGeneratedSteps !== false,
          applyParsedIngredients: body.applyParsedIngredients !== false,
          applyTags: body.applyTags !== false,
          applyCategories: body.applyCategories !== false,
        });

        if (!selected.hasChanges) {
          sendJson(res, 400, {
            code: "NO_CHANGES_SELECTED",
            message: "Select at least one enrichment category to apply.",
          });
          return true;
        }

        const patchRes = await upstreamClient.requestJson(
          "PATCH",
          `/api/recipes/${encodeURIComponent(slug)}`,
          authHeaders,
          selected.patch
        );

        if (patchRes.statusCode < 200 || patchRes.statusCode >= 300) {
          const detail =
            (patchRes.json && (patchRes.json.detail || patchRes.json.message)) ||
            "Failed to save enriched recipe.";
          aiFeed.updateEntry(cached.feedEntryId, {
            status: "failed",
            summary: `Failed to apply enrichment: ${detail}`,
            details: { ...selected.details, error: String(detail) },
          });
          sendJson(res, patchRes.statusCode >= 400 && patchRes.statusCode < 500 ? patchRes.statusCode : 502, {
            code: "APPLY_FAILED",
            message: typeof detail === "string" ? detail : "Failed to save enriched recipe.",
          });
          return true;
        }

        previewCache.delete(previewId);
        const updatedEntry = aiFeed.updateEntry(cached.feedEntryId, {
          status: "applied",
          summary: selected.summary,
          details: selected.details,
          revertRecord: selected.revertRecord,
        });

        sendJson(res, 200, {
          applied: true,
          summary: selected.summary,
          stats: selected.stats,
          details: selected.details,
          feedEntry: serializeFeedEntryForClient(updatedEntry),
        });
        return true;
      }
    }

    return false;
  }

  // Timeline sentences are stored with the full name already in them, so a blank one leaves a gap.
  async function fillTimelineNames(data, authHeaders) {
    const events = listItems(data).filter(
      (event) =>
        event &&
        event.eventType !== "system" &&
        typeof event.subject === "string" &&
        TIMELINE_NAME_GAP_RE.test(event.subject)
    );
    if (events.length === 0) return false;
    const members = await upstreamClient.requestJson(
      "GET",
      "/api/groups/members?page=1&perPage=-1",
      authHeaders
    );
    if (members.statusCode !== 200 || !Array.isArray(members.json?.items)) return false;
    fillBlankFullNames(members.json);
    const names = new Map(members.json.items.map((user) => [user.id, user.fullName]));
    let changed = false;
    for (const event of events) {
      const name = names.get(event.userId);
      if (!name) continue;
      event.subject = event.subject.replace(TIMELINE_NAME_GAP_RE, (before) => before + name);
      changed = true;
    }
    return changed;
  }

  // Mealie's profile form sends back the username we filled in as the full name. Saving it
  // would leave the old name showing after a username change, so store it as blank instead.
  async function keepBlankFullName(bodyBuf, userId, authHeaders) {
    try {
      const update = JSON.parse(bodyBuf.toString("utf8"));
      if (!update || !update.fullName) return bodyBuf;
      const user = await upstreamClient.getCurrentUser(authHeaders);
      if (!user || user.id !== userId || !hasBlankFullName(user)) return bodyBuf;
      if (update.fullName !== user.username) return bodyBuf;
      return Buffer.from(JSON.stringify({ ...update, fullName: "" }), "utf8");
    } catch {
      return bodyBuf;
    }
  }

  const server = http.createServer((req, res) => {
    const parsedUrl = new URL(req.url || "/", "http://pocket.local");

    if (parsedUrl.pathname === CSS_ROUTE && (req.method === "GET" || req.method === "HEAD")) {
      if (req.headers["if-none-match"] === cssEtag) {
        res.writeHead(304, { ETag: cssEtag, "Cache-Control": "no-cache" });
        res.end();
        return;
      }
      res.writeHead(200, {
        "Content-Type": "text/css; charset=utf-8",
        "Content-Length": String(cssBuffer.length),
        ETag: cssEtag,
        "Cache-Control": "no-cache",
      });
      if (req.method === "HEAD") res.end();
      else res.end(cssBuffer);
      return;
    }

    if (uiHash && parsedUrl.pathname === UI_JS_ROUTE && (req.method === "GET" || req.method === "HEAD")) {
      if (req.headers["if-none-match"] === uiEtag) {
        res.writeHead(304, { ETag: uiEtag, "Cache-Control": "no-cache" });
        res.end();
        return;
      }
      res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Content-Length": String(uiJsBuffer.length),
        ETag: uiEtag,
        "Cache-Control": "no-cache",
      });
      if (req.method === "HEAD") res.end();
      else res.end(uiJsBuffer);
      return;
    }

    const brandAsset = brandAssets.get(parsedUrl.pathname);
    if (brandAsset && (req.method === "GET" || req.method === "HEAD")) {
      if (req.headers["if-none-match"] === brandAsset.etag) {
        res.writeHead(304, { ETag: brandAsset.etag, "Cache-Control": "no-cache" });
        res.end();
        return;
      }
      res.writeHead(200, {
        "Content-Type": brandAsset.contentType,
        "Content-Length": String(brandAsset.buffer.length),
        ETag: brandAsset.etag,
        "Cache-Control": "no-cache",
      });
      if (req.method === "HEAD") res.end();
      else res.end(brandAsset.buffer);
      return;
    }

    if (parsedUrl.pathname.startsWith("/__pocket/api/")) {
      handlePocketApi(req, res, parsedUrl)
        .then((handled) => {
          if (!handled && !res.headersSent) {
            sendJson(res, 404, { message: "Not found" });
          }
        })
        .catch((err) => {
          if (!res.headersSent) {
            sendJson(res, 500, { message: err?.message || "Internal proxy error" });
          }
        });
      return;
    }

    const requestStartedAt = Date.now();
    const isRewritable = isRewritableRequest(parsedUrl.pathname, req.headers);
    const hadTaggedIfNoneMatch =
      typeof req.headers["if-none-match"] === "string" &&
      req.headers["if-none-match"].includes(`-pocket-${assetHash}`);
    const requestHeaders = filterRequestHeaders(req.headers, assetHash, isRewritable);
    const authHeaders = extractAuthHeaders(req.headers);
    const isPost = req.method === "POST";
    const isRecipeCreateJson = isPost && RECIPE_CREATE_JSON_PATHS.has(parsedUrl.pathname);
    const isRecipeCreateStream = isPost && RECIPE_CREATE_STREAM_PATHS.has(parsedUrl.pathname);
    const isAiCreateJson = isPost && parsedUrl.pathname === RECIPE_AI_CREATE_JSON_PATH;
    const isAiCreateStream = isPost && parsedUrl.pathname === RECIPE_AI_CREATE_STREAM_PATH;
    const isParserRequest = isPost && PARSER_PATHS.has(parsedUrl.pathname);
    const providerTestMatch = isPost ? PROVIDER_TEST_RE.exec(parsedUrl.pathname) : null;
    const isTimelineRequest = req.method === "GET" && TIMELINE_ROUTE_RE.test(parsedUrl.pathname);
    const isUserNameRequest =
      isTimelineRequest ||
      (req.method === "GET" && USER_NAME_ROUTE_RE.test(parsedUrl.pathname)) ||
      (["GET", "POST", "PUT", "PATCH"].includes(req.method) &&
        COMMENT_ROUTE_RE.test(parsedUrl.pathname));
    const userUpdateMatch =
      req.method === "PUT" ? USER_UPDATE_ROUTE_RE.exec(parsedUrl.pathname) : null;

    let parserReqMeta = null;

    const forwardToUpstream = (bufferedBody) => {
      const upstreamReq = http.request(
        {
          hostname: upstream.hostname,
          port: upstreamPort,
          method: req.method,
          path: req.url || "/",
          headers: requestHeaders,
        },
        (upstreamRes) => {
          const statusCode = upstreamRes.statusCode || 502;
          const shouldRewriteHtml =
            req.method !== "HEAD" &&
            statusCode !== 204 &&
            statusCode !== 304 &&
            isHtmlContentType(upstreamRes.headers["content-type"]);

          const shouldRewriteSw =
            req.method === "GET" &&
            parsedUrl.pathname === SW_ROUTE &&
            statusCode >= 200 &&
            statusCode < 300;

          const shouldHandleCreateJson =
            isRecipeCreateJson &&
            statusCode >= 200 &&
            statusCode < 300 &&
            isJsonContentType(upstreamRes.headers["content-type"]);

          const shouldHandleCreateStream =
            isRecipeCreateStream &&
            statusCode >= 200 &&
            statusCode < 300 &&
            isEventStreamContentType(upstreamRes.headers["content-type"]);

          const shouldHandleAiCreateJson =
            isAiCreateJson && isJsonContentType(upstreamRes.headers["content-type"]);

          const shouldHandleAiCreateStream =
            isAiCreateStream &&
            statusCode >= 200 &&
            statusCode < 300 &&
            isEventStreamContentType(upstreamRes.headers["content-type"]);

          const shouldHandleParserJson =
            isParserRequest && isJsonContentType(upstreamRes.headers["content-type"]);

          const shouldHandleProviderTest =
            Boolean(providerTestMatch) && isJsonContentType(upstreamRes.headers["content-type"]);

          const shouldFillUserNames =
            isUserNameRequest &&
            statusCode >= 200 &&
            statusCode < 300 &&
            isJsonContentType(upstreamRes.headers["content-type"]);

          if (shouldHandleCreateStream || shouldHandleAiCreateStream) {
            const responseHeaders = filterResponseHeaders(upstreamRes.headers);
            delete responseHeaders["content-length"];
            res.writeHead(statusCode, responseHeaders);

            let sseBuffer = "";
            let processing = Promise.resolve();

            const enqueue = (fn) => {
              processing = processing.then(fn, fn);
            };

            const handleSseBlock = async (block) => {
              const slug = extractDoneSlugFromSseBlock(block);
              const errMsg = extractErrorFromSseBlock(block);
              if (slug) {
                if (shouldHandleCreateStream) {
                  try {
                    await upstreamClient.fixImportedRecipeIngredients(slug, authHeaders);
                  } catch {
                    // Never block recipe import on best-effort ingredient splitting.
                  }
                  void logAutoRecipeImport(slug, authHeaders, Date.now() - requestStartedAt, "enrich_auto");
                } else if (shouldHandleAiCreateStream) {
                  void logAutoRecipeImport(slug, authHeaders, Date.now() - requestStartedAt, "import_ai");
                }
                void mealTypes.suggestForImport(slug, authHeaders);
              } else if (errMsg && shouldHandleAiCreateStream) {
                void logAiImportFailure(authHeaders, Date.now() - requestStartedAt, errMsg);
              }
            };

            upstreamRes.on("data", (chunk) => {
              sseBuffer += chunk.toString("utf8");
              const boundary = /\r?\n\r?\n/g;
              let lastIndex = 0;
              let match;
              const blocks = [];
              while ((match = boundary.exec(sseBuffer)) !== null) {
                const end = match.index + match[0].length;
                blocks.push(sseBuffer.slice(lastIndex, end));
                lastIndex = end;
              }
              if (lastIndex > 0) {
                sseBuffer = sseBuffer.slice(lastIndex);
              }

              for (const block of blocks) {
                const hasSlug = Boolean(extractDoneSlugFromSseBlock(block));
                if (hasSlug && shouldHandleCreateStream) {
                  upstreamRes.pause();
                  enqueue(async () => {
                    await handleSseBlock(block);
                    if (!res.writableEnded) res.write(block);
                    upstreamRes.resume();
                  });
                } else {
                  enqueue(async () => {
                    await handleSseBlock(block);
                    if (!res.writableEnded) res.write(block);
                  });
                }
              }
            });

            upstreamRes.on("end", () => {
              enqueue(async () => {
                if (sseBuffer) {
                  await handleSseBlock(sseBuffer);
                  if (!res.writableEnded) res.write(sseBuffer);
                  sseBuffer = "";
                }
                if (!res.writableEnded) res.end();
              });
            });

            upstreamRes.on("error", () => {
              if (!res.writableEnded) res.end();
            });
            return;
          }

          if (
            shouldHandleCreateJson ||
            shouldHandleAiCreateJson ||
            shouldHandleParserJson ||
            shouldHandleProviderTest ||
            shouldFillUserNames
          ) {
            const chunks = [];
            let totalBytes = 0;
            let overflowed = false;

            upstreamRes.on("data", (chunk) => {
              if (overflowed) {
                res.write(chunk);
                return;
              }
              totalBytes += chunk.length;
              if (totalBytes > MAX_JSON_BYTES) {
                overflowed = true;
                const responseHeaders = filterResponseHeaders(upstreamRes.headers);
                res.writeHead(statusCode, responseHeaders);
                for (const buffered of chunks) res.write(buffered);
                chunks.length = 0;
                res.write(chunk);
                return;
              }
              chunks.push(chunk);
            });

            upstreamRes.on("end", async () => {
              if (overflowed) {
                res.end();
                return;
              }

              const rawBuffer = Buffer.concat(chunks);
              const responseHeaders = filterResponseHeaders(upstreamRes.headers);
              let outBuffer = rawBuffer;

              try {
                const decoded = decodeBody(rawBuffer, upstreamRes.headers["content-encoding"]);
                if (decoded) {
                  const data = JSON.parse(decoded.buffer.toString("utf8"));

                  if (shouldFillUserNames) {
                    const changed = isTimelineRequest
                      ? await fillTimelineNames(data, authHeaders)
                      : fillBlankFullNames(data);
                    if (changed) {
                      outBuffer = encodeBody(Buffer.from(JSON.stringify(data), "utf8"), decoded.codec);
                    }
                  } else if (shouldHandleCreateJson && typeof data === "string" && data.trim()) {
                    const slug = data.trim();
                    await upstreamClient.fixImportedRecipeIngredients(slug, authHeaders);
                    void logAutoRecipeImport(slug, authHeaders, Date.now() - requestStartedAt, "enrich_auto");
                    void mealTypes.suggestForImport(slug, authHeaders);
                  } else if (shouldHandleAiCreateJson) {
                    if (statusCode >= 200 && statusCode < 300 && typeof data === "string" && data.trim()) {
                      void logAutoRecipeImport(
                        data.trim(),
                        authHeaders,
                        Date.now() - requestStartedAt,
                        "import_ai"
                      );
                      void mealTypes.suggestForImport(data.trim(), authHeaders);
                    } else if (statusCode >= 400) {
                      const errText =
                        (data && (data.detail || data.message)) || `HTTP ${statusCode}`;
                      void logAiImportFailure(
                        authHeaders,
                        Date.now() - requestStartedAt,
                        typeof errText === "string" ? errText : JSON.stringify(errText)
                      );
                    }
                  } else if (shouldHandleProviderTest) {
                    void logProviderTest(
                      authHeaders,
                      providerTestMatch[1] || null,
                      Date.now() - requestStartedAt,
                      data,
                      statusCode
                    );
                  } else if (shouldHandleParserJson) {
                    if (parserReqMeta?.isOpenAi) {
                      const ok = statusCode >= 200 && statusCode < 300;
                      const errText = !ok && data ? data.detail || data.message || `HTTP ${statusCode}` : null;
                      void logAiParserRun(
                        authHeaders,
                        Date.now() - requestStartedAt,
                        parserReqMeta.count,
                        ok,
                        typeof errText === "string" ? errText : null
                      );
                    }
                    if (statusCode >= 200 && statusCode < 300) {
                      const isArray = Array.isArray(data);
                      const items = isArray ? data : [data];
                      const hasSubs = items.some(
                        (it) =>
                          it &&
                          it.ingredient &&
                          Array.isArray(it.ingredient.substitutions) &&
                          it.ingredient.substitutions.length > 0
                      );

                      if (hasSubs) {
                        const missingIds = collectMissingSubstituteFoodIds(items);
                        const resolvedFoods = await upstreamClient.resolveFoodsById(
                          missingIds,
                          authHeaders
                        );
                        let modified = false;
                        const sanitized = items.map((it) => {
                          const next = sanitizeParsedIngredient(it, resolvedFoods);
                          if (next !== it) modified = true;
                          return next;
                        });
                        if (modified) {
                          const updatedPayload = isArray ? sanitized : sanitized[0];
                          outBuffer = encodeBody(
                            Buffer.from(JSON.stringify(updatedPayload), "utf8"),
                            decoded.codec
                          );
                        }
                      }
                    }
                  }
                }
              } catch {
                outBuffer = rawBuffer;
              }

              responseHeaders["content-length"] = String(outBuffer.length);
              res.writeHead(statusCode, responseHeaders);
              res.end(outBuffer);
            });

            upstreamRes.on("error", () => {
              if (!res.headersSent) {
                res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
              }
              res.end("Upstream response error");
            });
            return;
          }

          if (!shouldRewriteHtml && !shouldRewriteSw) {
            const responseHeaders = filterResponseHeaders(upstreamRes.headers);
            if (statusCode === 304 && hadTaggedIfNoneMatch && responseHeaders.etag) {
              responseHeaders.etag = tagEtag(responseHeaders.etag, assetHash);
            }
            res.writeHead(statusCode, responseHeaders);
            upstreamRes.pipe(res);
            return;
          }

          const chunks = [];
          let totalBytes = 0;
          let overflowed = false;

          upstreamRes.on("data", (chunk) => {
            if (overflowed) {
              res.write(chunk);
              return;
            }
            totalBytes += chunk.length;
            if (totalBytes > MAX_HTML_BYTES) {
              overflowed = true;
              const responseHeaders = filterResponseHeaders(upstreamRes.headers);
              res.writeHead(statusCode, responseHeaders);
              for (const buffered of chunks) res.write(buffered);
              chunks.length = 0;
              res.write(chunk);
              return;
            }
            chunks.push(chunk);
          });

          upstreamRes.on("end", () => {
            if (overflowed) {
              res.end();
              return;
            }

            const rawBuffer = Buffer.concat(chunks);
            const responseHeaders = filterResponseHeaders(upstreamRes.headers);
            let outBuffer = rawBuffer;

            try {
              const decoded = decodeBody(rawBuffer, upstreamRes.headers["content-encoding"]);
              if (decoded) {
                const text = decoded.buffer.toString("utf8");
                const updatedText = shouldRewriteSw
                  ? patchServiceWorker(text, assetHash)
                  : injectPocketAssets(text, cssHash, uiHash, signInJs);
                outBuffer = encodeBody(Buffer.from(updatedText, "utf8"), decoded.codec);
                if (responseHeaders.etag) {
                  responseHeaders.etag = tagEtag(responseHeaders.etag, assetHash);
                }
                delete responseHeaders["last-modified"];
                responseHeaders["cache-control"] = "no-cache";
              }
            } catch {
              outBuffer = rawBuffer;
            }

            responseHeaders["content-length"] = String(outBuffer.length);
            res.writeHead(statusCode, responseHeaders);
            res.end(outBuffer);
          });

          upstreamRes.on("error", () => {
            if (!res.headersSent) {
              res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
            }
            res.end("Upstream response error");
          });
        }
      );

      upstreamReq.on("error", () => {
        if (!res.headersSent) {
          res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
        }
        res.end("Mealie upstream is unavailable");
      });

      req.on("aborted", () => {
        upstreamReq.destroy();
      });

      if (bufferedBody !== undefined) {
        if (bufferedBody.length > 0) upstreamReq.write(bufferedBody);
        upstreamReq.end();
      } else {
        req.pipe(upstreamReq);
      }
    };

    if (isParserRequest) {
      const reqChunks = [];
      let reqTotal = 0;
      req.on("data", (chunk) => {
        reqTotal += chunk.length;
        if (reqTotal <= MAX_JSON_BYTES) reqChunks.push(chunk);
      });
      req.on("end", () => {
        const bodyBuf = Buffer.concat(reqChunks);
        try {
          const parsedBody = JSON.parse(bodyBuf.toString("utf8"));
          if (parsedBody && parsedBody.parser === "openai") {
            const count = Array.isArray(parsedBody.ingredients) ? parsedBody.ingredients.length : 1;
            parserReqMeta = { isOpenAi: true, count };
          }
        } catch {
          parserReqMeta = null;
        }
        forwardToUpstream(bodyBuf);
      });
      req.on("error", () => {
        if (!res.headersSent) {
          res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        }
        res.end("Bad request");
      });
      return;
    }

    if (userUpdateMatch) {
      const reqChunks = [];
      let reqTotal = 0;
      req.on("data", (chunk) => {
        reqTotal += chunk.length;
        if (reqTotal <= MAX_POCKET_API_BODY_BYTES) reqChunks.push(chunk);
      });
      req.on("end", async () => {
        if (reqTotal > MAX_POCKET_API_BODY_BYTES) {
          sendJson(res, 413, { message: "Request body too large" });
          return;
        }
        const bodyBuf = await keepBlankFullName(
          Buffer.concat(reqChunks),
          userUpdateMatch[1],
          authHeaders
        );
        requestHeaders["content-length"] = String(bodyBuf.length);
        forwardToUpstream(bodyBuf);
      });
      return;
    }

    forwardToUpstream(undefined);
  });

  server.on("upgrade", (req, clientSocket, head) => {
    const upstreamSocket = net.connect(upstreamPort, upstream.hostname, () => {
      const headerLines = [`${req.method} ${req.url || "/"} HTTP/${req.httpVersion}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        headerLines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      }
      upstreamSocket.write(`${headerLines.join("\r\n")}\r\n\r\n`);
      if (head && head.length > 0) upstreamSocket.write(head);
      upstreamSocket.pipe(clientSocket);
      clientSocket.pipe(upstreamSocket);
    });

    upstreamSocket.on("error", () => clientSocket.destroy());
    clientSocket.on("error", () => upstreamSocket.destroy());
  });

  return server;
}

if (require.main === module) {
  const host = process.env.HOST || "0.0.0.0";
  const port = Number(process.env.PORT || "8080");
  const upstreamUrl = process.env.UPSTREAM_URL || "http://mealie:9000";
  const cssPath = process.env.CUSTOM_CSS_PATH || path.join(__dirname, "custom.css");
  const uiJsPath = process.env.POCKET_UI_JS_PATH || path.join(__dirname, "pocket-ui.js");
  const dataDir = process.env.DATA_DIR || "/data";
  const aiApiKey = process.env.AI_API_KEY || "";
  const cssContent = fs.readFileSync(cssPath, "utf8");
  const uiJsContent = fs.existsSync(uiJsPath) ? fs.readFileSync(uiJsPath, "utf8") : "";
  const signInJs =
    isEnabled(process.env.OIDC_AUTH_ENABLED) && isEnabled(process.env.OIDC_AUTO_REDIRECT)
      ? fs.readFileSync(path.join(__dirname, "sign-in.js"), "utf8")
      : "";

  const server = createProxyServer({ upstreamUrl, cssContent, uiJsContent, dataDir, aiApiKey, signInJs });
  server.listen(port, host, () => {
    console.log(`Mealie UI proxy listening on http://${host}:${port} -> ${upstreamUrl}`);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 4000).unref();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

module.exports = {
  BRAND_DARK_ROUTE,
  BRAND_LIGHT_ROUTE,
  CSS_ROUTE,
  SW_ROUTE,
  UI_JS_ROUTE,
  computeHash,
  createProxyServer,
  extractDoneSlugFromSseBlock,
  injectPocketAssets,
  injectStylesheet,
  patchServiceWorker,
  tagEtag,
  untagIfNoneMatch,
};
