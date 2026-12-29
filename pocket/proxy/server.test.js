"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { after, afterEach, before, beforeEach, describe, it } = require("node:test");
const vm = require("node:vm");
const zlib = require("node:zlib");

const {
  BRAND_DARK_ROUTE,
  BRAND_LIGHT_ROUTE,
  CSS_ROUTE,
  UI_JS_ROUTE,
  computeHash,
  createProxyServer,
  injectPocketAssets,
} = require("./server");
const { extractJsonObject, resolveChatCompletionsUrl } = require("./ai-client");
const { createAiFeedStore } = require("./ai-feed");
const {
  buildRevertPatch,
  buildSchemaOrgForEnrichment,
  buildSelectedPatch,
  computeEnrichmentPlan,
  isValidExtractedHeading,
  sanitizeStepSummaries,
  summarizeImportedRecipe,
} = require("./enrich");
const {
  buildRuleFilter,
  findFilingCategory,
  mealTypesOfRecipe,
  normalizeMealTypeSuggestions,
} = require("./meal-types");
const {
  POCKET_PROMPT_PRESETS,
  inspectPromptStatus,
} = require("./prompts");
const {
  analyzeCompoundIngredient,
  expandRecipeIngredients,
  sanitizeParsedIngredient,
} = require("./ingredients");

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve(addr.port);
    });
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

function rawRequest(port, reqPath, options = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: reqPath,
        method: options.method || "GET",
        headers: options.headers || {},
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            statusCode: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      }
    );
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

describe("Mealie UI proxy", () => {
  const cssContent = fs.readFileSync(path.join(__dirname, "custom.css"), "utf8");
  const uiJsContent = fs.readFileSync(path.join(__dirname, "pocket-ui.js"), "utf8");
  const cssHash = computeHash(cssContent);
  const uiHash = computeHash(uiJsContent);
  const assetHash = computeHash(`${cssHash}:${uiHash}`);

  let upstream;
  let proxy;
  let proxyPort;

  before(async () => {
    upstream = http.createServer((req, res) => {
      if (req.url === "/api/app/about") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ version: "v3.33.0" }));
        return;
      }

      if (req.url === "/plain") {
        if (
          req.headers["if-none-match"] === '"page-v1"' ||
          req.headers["if-modified-since"] === "Sat, 12 Dec 2026 16:54:58 GMT"
        ) {
          res.writeHead(304, { ETag: '"page-v1"' });
          res.end();
          return;
        }
        const html = "<!doctype html><html><head><title>Mealie</title></head><body>Hi</body></html>";
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          ETag: '"page-v1"',
          "Last-Modified": "Sat, 12 Dec 2026 16:54:58 GMT",
        });
        res.end(html);
        return;
      }

      if (req.url === "/gzipped") {
        const html = "<html><head><meta charset='utf-8'></head><body>Gzipped</body></html>";
        const compressed = zlib.gzipSync(Buffer.from(html, "utf8"));
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Encoding": "gzip",
          "Content-Length": String(compressed.length),
        });
        res.end(compressed);
        return;
      }

      if (req.url === "/brotli") {
        const html = "<html><head></head><body>Brotli</body></html>";
        const compressed = zlib.brotliCompressSync(Buffer.from(html, "utf8"));
        res.writeHead(200, {
          "Content-Type": "text/html",
          "Content-Encoding": "br",
          "Content-Length": String(compressed.length),
        });
        res.end(compressed);
        return;
      }

      if (req.url === "/echo" && req.method === "POST") {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          res.writeHead(201, {
            "Content-Type": "application/json",
            "Set-Cookie": ["a=1; Path=/", "b=2; Path=/"],
          });
          res.end(Buffer.concat(chunks));
        });
        return;
      }

      if (req.url === "/sw.js") {
        if (
          req.headers["if-none-match"] === '"sw-v1"' ||
          req.headers["if-modified-since"] === "Sat, 12 Dec 2026 16:54:58 GMT"
        ) {
          res.writeHead(304, { ETag: '"sw-v1"' });
          res.end();
          return;
        }
        const sw = 'precacheAndRoute([{url:"/",revision:"abc123"},{url:"/r",revision:"def456"}]);';
        res.writeHead(200, {
          "Content-Type": "application/javascript",
          ETag: '"sw-v1"',
          "Last-Modified": "Sat, 12 Dec 2026 16:54:58 GMT",
        });
        res.end(sw);
        return;
      }

      if (req.url === "/image.webp") {
        const bytes = Buffer.from([0x52, 0x49, 0x46, 0x46, 0x00, 0x01]);
        res.writeHead(200, { "Content-Type": "image/webp" });
        res.end(bytes);
        return;
      }

      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found");
    });

    const upstreamPort = await listen(upstream);
    proxy = createProxyServer({
      upstreamUrl: `http://127.0.0.1:${upstreamPort}`,
      cssContent,
    });
    proxyPort = await listen(proxy);
  });

  after(async () => {
    await close(proxy);
    await close(upstream);
  });

  it("serves custom.css with recipe uncrop rules, no-cache, and ETag support", async () => {
    const res = await rawRequest(proxyPort, `${CSS_ROUTE}?v=${cssHash}`);
    assert.equal(res.statusCode, 200);
    assert.match(res.headers["content-type"], /^text\/css/);
    assert.equal(res.headers["cache-control"], "no-cache");
    const body = res.body.toString("utf8");
    assert.match(body, /\/api\/media\/recipes\//);
    assert.match(body, /object-fit:\s*contain\s*!important/);
    assert.match(body, /\.pocket-sidebar-brand__badge/);
    assert.match(body, /\.pocket-sidebar-brand\s*\{[^}]*justify-content:\s*center/);
    assert.match(body, /\.pocket-hero-row/);
    assert.match(body, /\.pocket-hero-meta[^}]*text-align:\s*center/);
    assert.match(body, /--v-theme-primary:\s*229,\s*131,\s*37\s*!important/);
    assert.doesNotMatch(body, /\.pocket-topbar-ai-btn/);
    assert.doesNotMatch(body, /\.v-toolbar-title__placeholder::after/);
    assert.match(body, /\.v-img\.d-print-none:has\(img\[src\*="\/api\/media\/recipes\/"/);
    assert.match(body, /width:\s*auto\s*!important/);
    assert.match(body, /height:\s*auto\s*!important/);

    const cached = await rawRequest(proxyPort, `${CSS_ROUTE}?v=${cssHash}`, {
      headers: { "If-None-Match": res.headers.etag },
    });
    assert.equal(cached.statusCode, 304);
  });

  it("serves light and dark Pockets Edition SVG brand assets", async () => {
    for (const route of [BRAND_DARK_ROUTE, BRAND_LIGHT_ROUTE]) {
      const res = await rawRequest(proxyPort, route);
      assert.equal(res.statusCode, 200);
      assert.match(res.headers["content-type"], /^image\/svg\+xml/);
      assert.equal(res.headers["cache-control"], "no-cache");
      const svg = res.body.toString("utf8");
      assert.match(svg, /<svg\b/);
      assert.match(svg, /Pockets/);
      assert.match(svg, /Edition/);

      const cached = await rawRequest(proxyPort, route, {
        headers: { "If-None-Match": res.headers.etag },
      });
      assert.equal(cached.statusCode, 304);
    }
  });

  it("patches /sw.js precache revisions and prevents stale 304s from old ETag or If-Modified-Since", async () => {
    const res = await rawRequest(proxyPort, "/sw.js", {
      headers: {
        "If-None-Match": '"sw-v1"',
        "If-Modified-Since": "Sat, 12 Dec 2026 16:54:58 GMT",
      },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["cache-control"], "no-cache");
    assert.equal(res.headers["last-modified"], undefined);
    assert.equal(res.headers.etag, `"sw-v1-pocket-${assetHash}"`);
    const body = res.body.toString("utf8");
    assert.match(body, new RegExp(`revision:"abc123-${assetHash}"`));
    assert.match(body, new RegExp(`revision:"def456-${assetHash}"`));
    assert.match(body, new RegExp(`/\\* pocket-css:${assetHash} \\*/`));

    const htmlRes = await rawRequest(proxyPort, "/plain", {
      headers: {
        "If-None-Match": '"page-v1"',
        "If-Modified-Since": "Sat, 12 Dec 2026 16:54:58 GMT",
      },
    });
    assert.equal(htmlRes.statusCode, 200);
    assert.equal(htmlRes.headers["last-modified"], undefined);
    assert.match(htmlRes.body.toString("utf8"), /id="pocket-custom-css"/);
    assert.match(htmlRes.body.toString("utf8"), /id="pocket-custom-js"/);
  });

  it("serves pocket-ui.js with no-cache and ETag support", async () => {
    const res = await rawRequest(proxyPort, `${UI_JS_ROUTE}?v=${uiHash}`);
    assert.equal(res.statusCode, 200);
    assert.match(res.headers["content-type"], /^application\/javascript/);
    assert.equal(res.headers["cache-control"], "no-cache");
    const uiBody = res.body.toString("utf8");
    assert.match(uiBody, /__POCKET_UI_INITIALIZED__/);
    assert.match(uiBody, /syncSidebarBrandBadge/);
    assert.match(uiBody, /https:\/\/github\.com\/runpockets\/pockets/);
    assert.match(uiBody, /syncRecipeHeroLayout/);
    assert.doesNotMatch(uiBody, /pocket-topbar-ai-btn/);

    const cached = await rawRequest(proxyPort, `${UI_JS_ROUTE}?v=${uiHash}`, {
      headers: { "If-None-Match": res.headers.etag },
    });
    assert.equal(cached.statusCode, 304);
  });

  it("injects stylesheet and UI script into plain HTML and preserves conditional 304 handling", async () => {
    const res = await rawRequest(proxyPort, "/plain");
    assert.equal(res.statusCode, 200);
    const html = res.body.toString("utf8");
    assert.match(
      html,
      new RegExp(
        `<link id="pocket-custom-css" rel="stylesheet" href="${CSS_ROUTE}\\?v=${cssHash}"><script id="pocket-custom-js" defer src="${UI_JS_ROUTE}\\?v=${uiHash}"></script></head>`
      )
    );
    assert.equal(res.headers.etag, `"page-v1-pocket-${assetHash}"`);

    const cached = await rawRequest(proxyPort, "/plain", {
      headers: { "If-None-Match": res.headers.etag },
    });
    assert.equal(cached.statusCode, 304);
    assert.equal(cached.headers.etag, `"page-v1-pocket-${assetHash}"`);
  });

  it("injects stylesheet into gzipped HTML responses", async () => {
    const res = await rawRequest(proxyPort, "/gzipped");
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["content-encoding"], "gzip");
    const html = zlib.gunzipSync(res.body).toString("utf8");
    assert.match(html, /id="pocket-custom-css"/);
    assert.match(html, /Gzipped/);
  });

  it("injects stylesheet into brotli HTML responses", async () => {
    const res = await rawRequest(proxyPort, "/brotli");
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["content-encoding"], "br");
    const html = zlib.brotliDecompressSync(res.body).toString("utf8");
    assert.match(html, /id="pocket-custom-css"/);
    assert.match(html, /Brotli/);
  });

  it("streams non-HTML API, POST, cookies, and binary image responses untouched", async () => {
    const apiRes = await rawRequest(proxyPort, "/api/app/about");
    assert.equal(apiRes.statusCode, 200);
    assert.deepEqual(JSON.parse(apiRes.body.toString("utf8")), { version: "v3.33.0" });

    const payload = JSON.stringify({ hello: "world" });
    const postRes = await rawRequest(proxyPort, "/echo", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": String(Buffer.byteLength(payload)),
      },
      body: payload,
    });
    assert.equal(postRes.statusCode, 201);
    assert.equal(postRes.body.toString("utf8"), payload);
    assert.deepEqual(postRes.headers["set-cookie"], ["a=1; Path=/", "b=2; Path=/"]);

    const imgRes = await rawRequest(proxyPort, "/image.webp");
    assert.equal(imgRes.statusCode, 200);
    assert.equal(imgRes.headers["content-type"], "image/webp");
    assert.deepEqual(imgRes.body, Buffer.from([0x52, 0x49, 0x46, 0x46, 0x00, 0x01]));
  });

  it("returns 502 cleanly when upstream is unavailable", async () => {
    const deadProxy = createProxyServer({
      upstreamUrl: "http://127.0.0.1:1",
      cssContent,
    });
    const deadPort = await listen(deadProxy);
    try {
      const res = await rawRequest(deadPort, "/");
      assert.equal(res.statusCode, 502);
    } finally {
      await close(deadProxy);
    }
  });
});

describe("Compound ingredient analysis and sanitization", () => {
  const foodsById = new Map([
    ["food-cheddar", { id: "food-cheddar", name: "cheddar cheese" }],
    ["food-sour-cream", { id: "food-sour-cream", name: "sour cream" }],
    ["food-pepper", { id: "food-pepper", name: "black pepper" }],
    ["food-butter", { id: "food-butter", name: "butter" }],
    ["food-margarine", { id: "food-margarine", name: "margarine" }],
    ["food-blueberries", { id: "food-blueberries", name: "blueberries" }],
    ["food-sunflower-oil", { id: "food-sunflower-oil", name: "sunflower oil" }],
    ["food-green-pepper", { id: "food-green-pepper", name: "green pepper" }],
  ]);

  it("splits BBC Good Food space-joined compound serving line while matching UK/US spellings", () => {
    const raw = "cooked rice grated cheddar and soured cream, to serve";
    const parsed = {
      input: raw,
      ingredient: {
        quantity: 0,
        unit: null,
        food: { id: "food-rice", name: "rice" },
        note: "cooked, grated, to serve",
        substitutions: [
          { substituteFoodId: "food-cheddar", note: null, substituteFood: null },
          { substituteFoodId: "food-sour-cream", note: null, substituteFood: null },
        ],
      },
    };

    const result = analyzeCompoundIngredient(raw, parsed, foodsById);
    assert.equal(result.kind, "additive");
    assert.equal(result.canSplit, true);
    assert.deepEqual(result.parts, [
      "cooked rice, to serve",
      "grated cheddar, to serve",
      "soured cream, to serve",
    ]);
  });

  it("splits comma-separated compound serving line", () => {
    const raw = "cooked rice, grated cheddar and soured cream, to serve";
    const parsed = {
      input: raw,
      ingredient: {
        quantity: 0,
        unit: null,
        food: { name: "rice" },
        note: "cooked, grated, to serve",
        substitutions: [{ note: "cheddar" }, { note: "soured cream" }],
      },
    };

    const result = analyzeCompoundIngredient(raw, parsed, foodsById);
    assert.equal(result.kind, "additive");
    assert.equal(result.canSplit, true);
    assert.deepEqual(result.parts, [
      "cooked rice, to serve",
      "grated cheddar, to serve",
      "soured cream, to serve",
    ]);
  });

  it("attaches pre-separator post-modifiers to the preceding item and post-separator modifiers to the next item", () => {
    const raw1 = "rice, cooked, and cheddar, to serve";
    const res1 = analyzeCompoundIngredient(
      raw1,
      {
        input: raw1,
        ingredient: {
          quantity: 0,
          unit: null,
          food: { name: "rice" },
          substitutions: [{ note: "cheddar" }],
        },
      },
      foodsById
    );
    assert.deepEqual(res1.parts, ["rice, cooked, to serve", "cheddar, to serve"]);

    const raw2 = "salt and freshly ground black pepper, to taste";
    const res2 = analyzeCompoundIngredient(
      raw2,
      {
        input: raw2,
        ingredient: {
          quantity: 0,
          unit: null,
          food: { name: "salt" },
          substitutions: [{ substituteFoodId: "food-pepper", note: null }],
        },
      },
      foodsById
    );
    assert.deepEqual(res2.parts, ["salt, to taste", "freshly ground black pepper, to taste"]);
  });

  it("restores shared head nouns and splits items with their own explicit amounts", () => {
    const rawShared = "red and green pepper, sliced";
    const resShared = analyzeCompoundIngredient(
      rawShared,
      {
        input: rawShared,
        ingredient: {
          quantity: 0,
          unit: null,
          food: { name: "red pepper" },
          substitutions: [{ substituteFoodId: "food-green-pepper", note: null }],
        },
      },
      foodsById
    );
    assert.deepEqual(resShared.parts, ["red pepper, sliced", "green pepper, sliced"]);

    const rawAmounts = "1 red pepper and 1 green pepper, sliced";
    const resAmounts = analyzeCompoundIngredient(
      rawAmounts,
      {
        input: rawAmounts,
        ingredient: {
          quantity: 1,
          unit: null,
          food: { name: "red pepper" },
          substitutions: [{ note: "1 green pepper" }],
        },
      },
      foodsById
    );
    assert.equal(resAmounts.canSplit, true);
    assert.deepEqual(resAmounts.parts, ["1 red pepper, sliced", "1 green pepper, sliced"]);
  });

  it("preserves genuine 'or' and '/' alternatives as substitutions", () => {
    const rawOr = "2 tbsp olive or sunflower oil";
    const parsedOr = {
      input: rawOr,
      ingredient: {
        quantity: 2,
        unit: { name: "tablespoon" },
        food: { name: "olive oil" },
        substitutions: [{ substituteFoodId: "food-sunflower-oil", note: null }],
      },
    };
    const resOr = analyzeCompoundIngredient(rawOr, parsedOr, foodsById);
    assert.equal(resOr.kind, "alternative");
    assert.equal(resOr.canSplit, false);
    assert.equal(sanitizeParsedIngredient(parsedOr, foodsById), parsedOr);

    const rawSlash = "100g butter / margarine";
    const parsedSlash = {
      input: rawSlash,
      ingredient: {
        quantity: 100,
        unit: { name: "gram" },
        food: { name: "butter" },
        substitutions: [{ substituteFoodId: "food-margarine", note: null }],
      },
    };
    assert.equal(analyzeCompoundIngredient(rawSlash, parsedSlash, foodsById).kind, "alternative");
  });

  it("does not split shared-quantity additive lines and strips their bogus substitutions", () => {
    const raw = "200g strawberries and blueberries";
    const parsed = {
      input: raw,
      ingredient: {
        quantity: 200,
        unit: { name: "gram" },
        food: { name: "strawberries" },
        note: "",
        substitutions: [{ substituteFoodId: "food-blueberries", note: null }],
      },
    };

    const res = analyzeCompoundIngredient(raw, parsed, foodsById);
    assert.equal(res.kind, "additive");
    assert.equal(res.canSplit, false);

    const sanitized = sanitizeParsedIngredient(parsed, foodsById);
    assert.deepEqual(sanitized.ingredient.substitutions, []);
    assert.equal(sanitized.ingredient.food.name, "strawberries and blueberries");
    assert.equal(sanitized.ingredient.quantity, 200);
  });

  it("keeps unsplit interleaved-modifier additive lines readable on direct parse", () => {
    const raw = "cooked rice grated cheddar and soured cream, to serve";
    const parsed = {
      input: raw,
      confidence: { average: 0.9, quantity: 0, unit: 0, food: 0.95, comment: 0.9 },
      ingredient: {
        quantity: 0,
        unit: null,
        food: { name: "rice" },
        note: "cooked, grated, to serve",
        substitutions: [{ note: "cheddar" }, { note: "soured cream" }],
      },
    };

    const sanitized = sanitizeParsedIngredient(parsed, foodsById);
    assert.equal(sanitized.ingredient.food, null);
    assert.deepEqual(sanitized.ingredient.substitutions, []);
    assert.equal(sanitized.ingredient.note, raw);
  });

  it("expands multiline scraped ingredients while preserving section title only on first item", async () => {
    const { changed, ingredients } = await expandRecipeIngredients(
      [
        {
          quantity: 1,
          unit: null,
          food: null,
          note: "cooked rice\ngrated cheddar and soured cream, to serve",
          originalText: "cooked rice\ngrated cheddar and soured cream, to serve",
          display: "cooked rice\ngrated cheddar and soured cream, to serve",
          title: "To serve",
          referenceId: "11111111-1111-4111-8111-111111111111",
        },
      ],
      {
        parseIngredients: async (texts) =>
          texts.map((t) =>
            t === "grated cheddar and soured cream, to serve"
              ? {
                  input: t,
                  ingredient: {
                    quantity: 0,
                    unit: null,
                    food: { name: "cheddar" },
                    note: "grated, to serve",
                    substitutions: [{ note: "soured cream" }],
                  },
                }
              : { input: t, ingredient: { quantity: 0, unit: null, food: { name: t }, substitutions: [] } }
          ),
        getFoodById: async () => null,
      }
    );

    assert.equal(changed, true);
    assert.equal(ingredients.length, 3);
    assert.equal(ingredients[0].note, "cooked rice");
    assert.equal(ingredients[0].title, "To serve");
    assert.equal(ingredients[0].referenceId, "11111111-1111-4111-8111-111111111111");
    assert.equal(ingredients[1].note, "grated cheddar, to serve");
    assert.equal(ingredients[1].title, null);
    assert.notEqual(ingredients[1].referenceId, ingredients[0].referenceId);
    assert.equal(ingredients[2].note, "soured cream, to serve");
    assert.equal(ingredients[2].title, null);
  });
});

describe("Mealie UI proxy recipe import & parser integration", () => {
  const cssContent = fs.readFileSync(path.join(__dirname, "custom.css"), "utf8");

  let upstream;
  let proxy;
  let proxyPort;
  let recipes;
  let patchCount;

  before(async () => {
    recipes = new Map();
    patchCount = 0;

    const foods = {
      "uuid-cheddar": { id: "uuid-cheddar", name: "cheddar cheese" },
      "uuid-sour-cream": { id: "uuid-sour-cream", name: "sour cream" },
      "uuid-margarine": { id: "uuid-margarine", name: "margarine" },
    };

    const seedRecipe = (slug) => {
      recipes.set(slug, {
        slug,
        name: "Easy vegetarian chilli",
        recipeIngredient: [
          {
            quantity: 1,
            unit: null,
            food: null,
            note: "400ml vegetable stock",
            display: "400ml vegetable stock",
            originalText: "400ml vegetable stock",
            title: null,
            substitutions: [],
            referenceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          },
          {
            quantity: 1,
            unit: null,
            food: null,
            note: "cooked rice grated cheddar and soured cream, to serve",
            display: "cooked rice grated cheddar and soured cream, to serve",
            originalText: "cooked rice grated cheddar and soured cream, to serve",
            title: "To serve",
            substitutions: [],
            referenceId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          },
        ],
      });
    };

    upstream = http.createServer((req, res) => {
      const url = new URL(req.url || "/", "http://mealie.local");
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const bodyText = Buffer.concat(chunks).toString("utf8");

        if (req.method === "POST" && url.pathname === "/api/recipes/create/url") {
          seedRecipe("easy-vegetarian-chilli");
          res.writeHead(201, { "Content-Type": "application/json" });
          res.end(JSON.stringify("easy-vegetarian-chilli"));
          return;
        }

        if (req.method === "POST" && url.pathname === "/api/recipes/create/url/stream") {
          seedRecipe("easy-vegetarian-chilli-stream");
          res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
          res.write('event: progress\ndata: {"message":"Fetching webpage"}\n\n');
          setTimeout(() => {
            res.write('event: done\ndata: {"slug":"easy-vegetarian-chilli-stream"}\n\n');
            res.end();
          }, 15);
          return;
        }

        if (req.method === "GET" && url.pathname.startsWith("/api/recipes/")) {
          const slug = decodeURIComponent(url.pathname.slice("/api/recipes/".length));
          const recipe = recipes.get(slug);
          if (!recipe) {
            res.writeHead(404, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ detail: "Not found" }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(recipe));
          return;
        }

        if (req.method === "PATCH" && url.pathname.startsWith("/api/recipes/")) {
          const slug = decodeURIComponent(url.pathname.slice("/api/recipes/".length));
          const recipe = recipes.get(slug);
          const patch = JSON.parse(bodyText);
          recipes.set(slug, { ...recipe, ...patch });
          patchCount += 1;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(recipes.get(slug)));
          return;
        }

        if (req.method === "GET" && url.pathname.startsWith("/api/foods/")) {
          const id = decodeURIComponent(url.pathname.slice("/api/foods/".length));
          const food = foods[id];
          if (!food) {
            res.writeHead(404, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ detail: "Not found" }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(food));
          return;
        }

        if (req.method === "POST" && url.pathname === "/api/parser/ingredients") {
          const payload = JSON.parse(bodyText);
          const out = (payload.ingredients || []).map((text) => {
            if (text === "cooked rice grated cheddar and soured cream, to serve") {
              return {
                input: text,
                confidence: { average: 0.9, quantity: 0, unit: 0, food: 0.95, comment: 0.9 },
                ingredient: {
                  quantity: 0,
                  unit: null,
                  food: { id: "uuid-rice", name: "rice" },
                  note: "cooked, grated, to serve",
                  originalText: text,
                  substitutions: [
                    { substituteFoodId: "uuid-cheddar", note: null, substituteFood: null },
                    { substituteFoodId: "uuid-sour-cream", note: null, substituteFood: null },
                  ],
                },
              };
            }
            if (text === "100g butter or margarine") {
              return {
                input: text,
                confidence: { average: 0.95, quantity: 1, unit: 1, food: 0.95, comment: 0 },
                ingredient: {
                  quantity: 100,
                  unit: { name: "gram" },
                  food: { name: "butter" },
                  note: "",
                  originalText: text,
                  substitutions: [
                    { substituteFoodId: "uuid-margarine", note: null, substituteFood: null },
                  ],
                },
              };
            }
            return {
              input: text,
              confidence: { average: 0.9, quantity: 0, unit: 0, food: 0.9, comment: 0.9 },
              ingredient: {
                quantity: 0,
                unit: null,
                food: { name: text },
                note: "",
                originalText: text,
                substitutions: [],
              },
            };
          });
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(out));
          return;
        }

        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Not found");
      });
    });

    const upstreamPort = await listen(upstream);
    proxy = createProxyServer({
      upstreamUrl: `http://127.0.0.1:${upstreamPort}`,
      cssContent,
    });
    proxyPort = await listen(proxy);
  });

  after(async () => {
    await close(proxy);
    await close(upstream);
  });

  it("splits compound ingredients automatically after POST /api/recipes/create/url", async () => {
    const payload = JSON.stringify({ url: "https://www.bbcgoodfood.com/recipes/easy-vegetarian-chilli" });
    const res = await rawRequest(proxyPort, "/api/recipes/create/url", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": String(Buffer.byteLength(payload)),
        Authorization: "Bearer test-token",
      },
      body: payload,
    });

    assert.equal(res.statusCode, 201);
    assert.equal(JSON.parse(res.body.toString("utf8")), "easy-vegetarian-chilli");

    const saved = recipes.get("easy-vegetarian-chilli");
    assert.equal(saved.recipeIngredient.length, 4);
    assert.equal(saved.recipeIngredient[0].note, "400ml vegetable stock");
    assert.equal(saved.recipeIngredient[1].note, "cooked rice, to serve");
    assert.equal(saved.recipeIngredient[1].title, "To serve");
    assert.equal(saved.recipeIngredient[2].note, "grated cheddar, to serve");
    assert.equal(saved.recipeIngredient[2].title, null);
    assert.equal(saved.recipeIngredient[3].note, "soured cream, to serve");
    assert.equal(saved.recipeIngredient[3].title, null);
  });

  it("splits compound ingredients before emitting done on SSE /api/recipes/create/url/stream", async () => {
    const payload = JSON.stringify({ url: "https://www.bbcgoodfood.com/recipes/easy-vegetarian-chilli" });
    const res = await rawRequest(proxyPort, "/api/recipes/create/url/stream", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": String(Buffer.byteLength(payload)),
        Authorization: "Bearer test-token",
      },
      body: payload,
    });

    assert.equal(res.statusCode, 200);
    const streamText = res.body.toString("utf8");
    assert.match(streamText, /event: progress/);
    assert.match(streamText, /event: done/);
    assert.match(streamText, /easy-vegetarian-chilli-stream/);

    const saved = recipes.get("easy-vegetarian-chilli-stream");
    assert.equal(saved.recipeIngredient.length, 4);
    assert.deepEqual(
      saved.recipeIngredient.map((i) => i.note),
      [
        "400ml vegetable stock",
        "cooked rice, to serve",
        "grated cheddar, to serve",
        "soured cream, to serve",
      ]
    );
    assert.ok(patchCount >= 2);
  });

  it("sanitizes bogus additive substitutions on POST /api/parser/ingredients while keeping 'or' substitutions", async () => {
    const payload = JSON.stringify({
      parser: "nlp",
      ingredients: [
        "cooked rice grated cheddar and soured cream, to serve",
        "100g butter or margarine",
      ],
    });
    const res = await rawRequest(proxyPort, "/api/parser/ingredients", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": String(Buffer.byteLength(payload)),
        Authorization: "Bearer test-token",
      },
      body: payload,
    });

    assert.equal(res.statusCode, 200);
    const parsed = JSON.parse(res.body.toString("utf8"));
    assert.equal(parsed.length, 2);

    // Unsplit additive line stays readable without bogus rice substitutions.
    assert.equal(parsed[0].ingredient.food, null);
    assert.deepEqual(parsed[0].ingredient.substitutions, []);
    assert.equal(parsed[0].ingredient.note, "cooked rice grated cheddar and soured cream, to serve");

    // True "or" substitution stays intact.
    assert.equal(parsed[1].ingredient.food.name, "butter");
    assert.equal(parsed[1].ingredient.substitutions.length, 1);
    assert.equal(parsed[1].ingredient.substitutions[0].substituteFoodId, "uuid-margarine");
  });
});

describe("Enrichment planning and AI feed store", () => {
  it("serializes Schema.org JSON-LD without external image/url and computes selective diff patches", () => {
    const original = {
      slug: "tomato-pasta",
      name: "Tomato Pasta",
      description: "Simple weeknight pasta.",
      recipeYield: "4 servings",
      tags: [{ id: "t-1", name: "Dinner", slug: "dinner" }],
      recipeCategory: [],
      recipeIngredient: [
        { referenceId: "orig-ing-1", display: "400g pasta", note: "400g pasta" },
        { referenceId: "orig-ing-2", display: "2 tbsp olive oil", note: "2 tbsp olive oil" },
        { referenceId: "orig-ing-3", display: "400g chopped tomatoes", note: "400g chopped tomatoes" },
      ],
      recipeInstructions: [
        {
          id: "step-1",
          title: "",
          summary: "",
          text: "Boil the pasta in salted water for 10 minutes.",
          ingredientReferences: [{ referenceId: "orig-ing-1" }],
          durationSeconds: null,
        },
        {
          id: "step-2",
          title: "",
          summary: "",
          text: "Make the sauce: Heat olive oil and simmer chopped tomatoes for 15 minutes.",
          ingredientReferences: [],
          durationSeconds: null,
        },
      ],
    };

    const schema = buildSchemaOrgForEnrichment(original, "__pocket_enrich_tmp_test");
    assert.equal(schema["@type"], "Recipe");
    assert.equal(schema.image, undefined);
    assert.equal(schema.url, undefined);
    assert.deepEqual(schema.recipeIngredient, [
      "400g pasta",
      "2 tbsp olive oil",
      "400g chopped tomatoes",
    ]);
    assert.equal(schema.recipeInstructions.length, 2);

    const enrichedTemp = {
      recipeIngredient: [
        { referenceId: "tmp-1", display: "400g pasta" },
        { referenceId: "tmp-2", display: "2 tbsp olive oil" },
        { referenceId: "tmp-3", display: "400g chopped tomatoes" },
      ],
      recipeInstructions: [
        {
          text: "Boil the pasta in salted water for 10 minutes.",
          summary: "",
          ingredientReferences: [{ referenceId: "tmp-1" }],
          durationSeconds: 600,
        },
        {
          text: "Heat olive oil and simmer chopped tomatoes for 15 minutes.",
          summary: "Make the sauce",
          ingredientReferences: [{ referenceId: "tmp-2" }, { referenceId: "tmp-3" }],
          durationSeconds: 900,
        },
      ],
      tags: [
        { id: "t-1", name: "Dinner", slug: "dinner" },
        { id: "t-2", name: "Vegetarian", slug: "vegetarian" },
      ],
      recipeCategory: [{ id: "c-1", name: "Pasta", slug: "pasta" }],
    };

    const plan = computeEnrichmentPlan(original, enrichedTemp, {
      includeTags: true,
      includeCategories: true,
    });
    assert.equal(plan.hasChanges, true);
    assert.equal(plan.stats.ingredientsLinked, 2);
    assert.equal(plan.stats.stepsWithNewLinks, 1);
    assert.equal(plan.stats.durationsAdded, 2);
    assert.equal(plan.stats.summariesAdded, 1);
    assert.equal(plan.stats.tagsAdded, 1);
    assert.equal(plan.stats.categoriesAdded, 1);
    assert.match(plan.summary, /Link 2 ingredients across 1 step/);
    assert.match(plan.summary, /Add 2 step timers/);

    // Apply only links + durations (uncheck summaries and tags)
    const selected = buildSelectedPatch(original, plan, {
      applyLinks: true,
      applyDurations: true,
      applySummaries: false,
      applyTags: false,
      applyCategories: true,
    });
    assert.equal(selected.hasChanges, true);
    assert.equal(selected.patch.tags, undefined);
    assert.equal(selected.patch.recipeCategory.length, 1);
    assert.equal(selected.patch.recipeInstructions[0].durationSeconds, 600);
    assert.deepEqual(selected.patch.recipeInstructions[0].ingredientReferences, [
      { referenceId: "orig-ing-1" },
    ]);
    assert.deepEqual(selected.patch.recipeInstructions[1].ingredientReferences, [
      { referenceId: "orig-ing-2" },
      { referenceId: "orig-ing-3" },
    ]);
    assert.equal(selected.patch.recipeInstructions[1].durationSeconds, 900);
    assert.equal(selected.patch.recipeInstructions[1].summary, "");
    assert.match(selected.summary, /Linked 2 ingredients across 1 step/);

    const importedSummary = summarizeImportedRecipe(
      { ...original, recipeInstructions: selected.patch.recipeInstructions },
      { kind: "enrich_auto" }
    );
    assert.equal(importedSummary.stats.ingredientsLinked, 3);
    assert.equal(importedSummary.stats.durationsAdded, 2);

    // Full apply including heading/text + tag, then simulate a later manual edit & surgical revert
    const fullApply = buildSelectedPatch(original, plan, {
      applyLinks: true,
      applyDurations: true,
      applySummaries: true,
      applyTags: true,
      applyCategories: true,
    });
    assert.ok(fullApply.revertRecord);

    const recipeAfterLaterManualEdit = {
      ...original,
      recipeInstructions: fullApply.patch.recipeInstructions.map((st, idx) =>
        idx === 0
          ? {
              ...st,
              ingredientReferences: [...st.ingredientReferences, { referenceId: "manual-extra-ing" }],
            }
          : st
      ),
      tags: [...fullApply.patch.tags, { id: "t-manual", name: "Family Favorite", slug: "family-favorite" }],
      recipeCategory: [...fullApply.patch.recipeCategory],
    };

    const reverted = buildRevertPatch(recipeAfterLaterManualEdit, fullApply.revertRecord);
    assert.equal(reverted.hasChanges, true);
    // Step 1 keeps its original link AND the user's later manual link, while AI timer is removed
    assert.deepEqual(reverted.patch.recipeInstructions[0].ingredientReferences, [
      { referenceId: "orig-ing-1" },
      { referenceId: "manual-extra-ing" },
    ]);
    assert.equal(reverted.patch.recipeInstructions[0].durationSeconds, null);
    // Step 2 AI links, timer, heading, and trimmed text are all cleanly restored
    assert.deepEqual(reverted.patch.recipeInstructions[1].ingredientReferences, []);
    assert.equal(reverted.patch.recipeInstructions[1].durationSeconds, null);
    assert.equal(reverted.patch.recipeInstructions[1].summary, "");
    assert.equal(
      reverted.patch.recipeInstructions[1].text,
      "Make the sauce: Heat olive oil and simmer chopped tomatoes for 15 minutes."
    );
    // AI tag/category removed while original + later manual tags are preserved
    assert.deepEqual(
      reverted.patch.tags.map((t) => t.name),
      ["Dinner", "Family Favorite"]
    );
    assert.deepEqual(reverted.patch.recipeCategory, []);
    assert.match(reverted.summary, /Unlinked 2 ingredients/);
    assert.match(reverted.summary, /Removed 2 step timers/);
    assert.match(reverted.summary, /Removed 1 step heading/);
    assert.match(reverted.summary, /Removed 1 tag/);
  });

  it("rejects hallucinated or full-text duplicate step headings and repairs existing duplicate step titles", () => {
    const fullStep =
      "Heat the oil in a large saucepan over a low-medium heat and fry the carrots, celery, onions and mixed herbs for 10-12 mins.";

    // Rejects full-text copy and invented headings
    assert.equal(isValidExtractedHeading(fullStep, fullStep, fullStep), false);
    assert.equal(isValidExtractedHeading(fullStep, "Cook the vegetables", fullStep), false);

    // Accepts genuine split opening heading
    assert.equal(
      isValidExtractedHeading(
        "Make the sauce: Heat olive oil and simmer tomatoes.",
        "Make the sauce",
        "Heat olive oil and simmer tomatoes."
      ),
      true
    );

    // Enrichment plan ignores bogus duplicate summary from AI
    const cleanRecipe = {
      slug: "veg-chilli",
      recipeIngredient: [{ referenceId: "i1", display: "1 tbsp oil" }],
      recipeInstructions: [{ id: "s1", summary: "", text: fullStep, ingredientReferences: [], durationSeconds: null }],
    };
    const badAiTemp = {
      recipeIngredient: [{ referenceId: "t1", display: "1 tbsp oil" }],
      recipeInstructions: [
        {
          summary: fullStep,
          text: fullStep,
          ingredientReferences: [{ referenceId: "t1" }],
          durationSeconds: 600,
        },
      ],
    };
    const plan = computeEnrichmentPlan(cleanRecipe, badAiTemp);
    assert.equal(plan.stats.summariesAdded, 0);
    assert.equal(plan.stats.ingredientsLinked, 1);
    assert.equal(plan.stats.durationsAdded, 1);

    // Existing recipe already hit by duplicate summary gets a repair proposal
    const brokenRecipe = {
      slug: "veg-chilli",
      recipeIngredient: [{ referenceId: "i1", display: "1 tbsp oil" }],
      recipeInstructions: [
        { id: "s1", summary: fullStep, text: fullStep, ingredientReferences: [{ referenceId: "i1" }], durationSeconds: 600 },
      ],
    };
    const repairPlan = computeEnrichmentPlan(brokenRecipe, badAiTemp);
    assert.equal(repairPlan.hasChanges, true);
    assert.equal(repairPlan.stats.duplicateSummariesCleared, 1);
    assert.match(repairPlan.summary, /Remove 1 duplicate step title/);

    const appliedRepair = buildSelectedPatch(brokenRecipe, repairPlan);
    assert.equal(appliedRepair.patch.recipeInstructions[0].summary, "");

    // Auto-import sanitizer also clears duplicate step titles
    const sanitized = sanitizeStepSummaries(brokenRecipe.recipeInstructions);
    assert.equal(sanitized.changed, true);
    assert.equal(sanitized.instructions[0].summary, "");
  });

  it("persists, updates, filters by group, and clears AI feed entries on disk", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mealie-ai-feed-test-"));
    try {
      const store1 = createAiFeedStore({ dataDir: tmpDir, maxEntries: 10 });
      const e1 = store1.addEntry({
        groupId: "group-a",
        kind: "enrich_manual",
        status: "previewed",
        summary: "Link 3 ingredients",
      });
      store1.addEntry({
        groupId: "group-b",
        kind: "import_ai",
        status: "completed",
        summary: "Imported recipe",
      });
      store1.updateEntry(e1.id, { status: "applied", summary: "Linked 3 ingredients" });

      // Reload from disk in a fresh store instance
      const store2 = createAiFeedStore({ dataDir: tmpDir, maxEntries: 10 });
      const groupA = store2.listEntries({ groupId: "group-a" });
      assert.equal(groupA.length, 1);
      assert.equal(groupA[0].status, "applied");
      assert.equal(groupA[0].summary, "Linked 3 ingredients");

      const cleared = store2.clearEntries({ groupId: "group-a" });
      assert.equal(cleared, 1);
      assert.equal(store2.listEntries({ groupId: "group-a" }).length, 0);
      assert.equal(store2.listEntries({ groupId: "group-b" }).length, 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("Manual enrichment workflow and AI Feed API integration", () => {
  const cssContent = fs.readFileSync(path.join(__dirname, "custom.css"), "utf8");
  const uiJsContent = fs.readFileSync(path.join(__dirname, "pocket-ui.js"), "utf8");

  let tmpDir;
  let upstream;
  let proxy;
  let proxyPort;
  let recipes;
  let deletedSlugs;
  let aiSettings;
  let settingsUpdates;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mealie-proxy-enrich-test-"));
    recipes = new Map();
    deletedSlugs = [];
    settingsUpdates = [];
    aiSettings = {
      defaultProviderId: "prov-1",
      audioProviderId: null,
      imageProviderId: null,
      enrichNonAiImports: false,
      providers: [{ id: "prov-1", name: "OpenAI" }],
      aiEnabled: true,
      audioProviderEnabled: false,
      imageProviderEnabled: false,
      enrichNonAiImportsEnabled: false,
    };

    recipes.set("garlic-pasta", {
      id: "rec-1",
      groupId: "group-1",
      slug: "garlic-pasta",
      name: "Garlic Pasta",
      description: "Quick pasta",
      tags: [{ id: "tag-1", name: "Quick", slug: "quick" }],
      recipeCategory: [],
      recipeIngredient: [
        { referenceId: "ing-pasta", display: "200g spaghetti", note: "200g spaghetti" },
        { referenceId: "ing-garlic", display: "3 cloves garlic", note: "3 cloves garlic" },
      ],
      recipeInstructions: [
        {
          id: "st-1",
          title: "",
          summary: "",
          text: "Boil spaghetti for 9 minutes.",
          ingredientReferences: [],
          durationSeconds: null,
        },
        {
          id: "st-2",
          title: "",
          summary: "",
          text: "Saute garlic for 2 minutes and toss with spaghetti.",
          ingredientReferences: [],
          durationSeconds: null,
        },
      ],
    });

    recipes.set("dreamy-greeny", {
      id: "rec-2",
      groupId: "group-1",
      slug: "dreamy-greeny",
      name: "Dreamy Greeny",
      description: "Green smoothie",
      tags: [],
      recipeCategory: [],
      recipeIngredient: [
        {
          referenceId: "ing-spinach",
          quantity: 1,
          unit: null,
          food: null,
          note: "1 cup fresh spinach",
          display: "1 cup fresh spinach",
          originalText: "1 cup fresh spinach",
          substitutions: [],
        },
        {
          referenceId: "ing-mango",
          quantity: 1,
          unit: null,
          food: null,
          note: "1 cup frozen mango",
          display: "1 cup frozen mango",
          originalText: "1 cup frozen mango",
          substitutions: [],
        },
      ],
      recipeInstructions: [],
    });

    upstream = http.createServer((req, res) => {
      const url = new URL(req.url || "/", "http://mealie.local");
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const bodyText = Buffer.concat(chunks).toString("utf8");

        if (req.method === "GET" && url.pathname === "/api/users/self") {
          if (!req.headers.authorization) {
            res.writeHead(401, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ detail: "Unauthorized" }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              id: "user-1",
              groupId: "group-1",
              groupSlug: "home",
              canManage: true,
              admin: true,
            })
          );
          return;
        }

        if (req.method === "GET" && url.pathname === "/api/groups/ai-providers/settings") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              ...aiSettings,
              enrichNonAiImportsEnabled: Boolean(aiSettings.aiEnabled && aiSettings.enrichNonAiImports),
            })
          );
          return;
        }

        if (req.method === "PUT" && url.pathname === "/api/groups/ai-providers/settings") {
          const update = JSON.parse(bodyText);
          aiSettings.enrichNonAiImports = Boolean(update.enrichNonAiImports);
          aiSettings.enrichNonAiImportsEnabled = Boolean(
            aiSettings.aiEnabled && aiSettings.enrichNonAiImports
          );
          settingsUpdates.push(aiSettings.enrichNonAiImports);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(aiSettings));
          return;
        }

        if (req.method === "GET" && url.pathname === "/api/groups/ai-providers/providers/prov-1") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ id: "prov-1", name: "OpenAI", model: "gpt-4o-mini" }));
          return;
        }

        if (req.method === "POST" && url.pathname === "/api/recipes/create/html-or-json") {
          const body = JSON.parse(bodyText);
          const parsed = JSON.parse(body.data);
          const slug = "pocket-enrich-tmp-1";
          const enrichActive = aiSettings.aiEnabled && aiSettings.enrichNonAiImports;
          const isSmoothie = parsed.name === "Dreamy Greeny";
          recipes.set(slug, {
            id: "tmp-rec-1",
            groupId: "group-1",
            slug,
            name: parsed.name,
            recipeIngredient: (parsed.recipeIngredient || []).map((txt, i) => ({
              referenceId: `tmp-ing-${i + 1}`,
              display: txt,
            })),
            recipeInstructions: isSmoothie
              ? []
              : [
                  {
                    text: parsed.recipeInstructions[0].text,
                    summary: "",
                    ingredientReferences: enrichActive ? [{ referenceId: "tmp-ing-1" }] : [],
                    durationSeconds: enrichActive ? 540 : null,
                  },
                  {
                    text: parsed.recipeInstructions[1].text,
                    summary: "",
                    ingredientReferences: enrichActive
                      ? [{ referenceId: "tmp-ing-2" }, { referenceId: "tmp-ing-1" }]
                      : [],
                    durationSeconds: enrichActive ? 120 : null,
                  },
                ],
            tags: body.includeTags
              ? isSmoothie
                ? [{ id: "tag-smoothie", name: "Smoothie", slug: "smoothie" }]
                : [
                    { id: "tag-1", name: "Quick", slug: "quick" },
                    { id: "tag-2", name: "Italian", slug: "italian" },
                  ]
              : [],
            recipeCategory: body.includeCategories
              ? isSmoothie
                ? [{ id: "cat-drinks", name: "Drinks", slug: "drinks" }]
                : [{ id: "cat-1", name: "Dinner", slug: "dinner" }]
              : [],
          });
          res.writeHead(201, { "Content-Type": "application/json" });
          res.end(JSON.stringify(slug));
          return;
        }

        if (req.method === "POST" && url.pathname === "/api/recipes/create/ai/stream") {
          recipes.set("ai-risotto", {
            id: "rec-ai-1",
            groupId: "group-1",
            slug: "ai-risotto",
            name: "Mushroom Risotto",
            recipeIngredient: [{ referenceId: "ai-i1", display: "300g arborio rice" }],
            recipeInstructions: [
              {
                text: "Toast rice for 2 minutes.",
                ingredientReferences: [{ referenceId: "ai-i1" }],
                durationSeconds: 120,
              },
            ],
            tags: [],
            recipeCategory: [],
          });
          res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
          res.write('event: done\ndata: {"slug":"ai-risotto"}\n\n');
          res.end();
          return;
        }

        if (req.method === "POST" && url.pathname === "/api/parser/ingredients") {
          const body = JSON.parse(bodyText);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify(
              (body.ingredients || []).map((t) => {
                if (t === "1 cup fresh spinach") {
                  return {
                    input: t,
                    ingredient: {
                      quantity: 1,
                      unit: { id: "u-cup", name: "cup" },
                      food: { id: "f-spinach", name: "spinach" },
                      note: "fresh",
                      display: "1 cup spinach, fresh",
                      originalText: t,
                      substitutions: [],
                    },
                  };
                }
                if (t === "1 cup frozen mango") {
                  return {
                    input: t,
                    ingredient: {
                      quantity: 1,
                      unit: { id: "u-cup", name: "cup" },
                      food: { id: "f-mango", name: "mango" },
                      note: "frozen",
                      display: "1 cup mango, frozen",
                      originalText: t,
                      substitutions: [],
                    },
                  };
                }
                return {
                  input: t,
                  ingredient: { quantity: 1, unit: null, food: { name: t }, note: "", substitutions: [] },
                };
              })
            )
          );
          return;
        }

        if (req.method === "GET" && url.pathname.startsWith("/api/recipes/")) {
          const slug = decodeURIComponent(url.pathname.slice("/api/recipes/".length));
          const recipe = recipes.get(slug);
          if (!recipe) {
            res.writeHead(404, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ detail: "Not found" }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(recipe));
          return;
        }

        if (req.method === "PATCH" && url.pathname.startsWith("/api/recipes/")) {
          const slug = decodeURIComponent(url.pathname.slice("/api/recipes/".length));
          const current = recipes.get(slug);
          const patch = JSON.parse(bodyText);
          recipes.set(slug, { ...current, ...patch });
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(recipes.get(slug)));
          return;
        }

        if (req.method === "DELETE" && url.pathname.startsWith("/api/recipes/")) {
          const slug = decodeURIComponent(url.pathname.slice("/api/recipes/".length));
          deletedSlugs.push(slug);
          recipes.delete(slug);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ deleted: slug }));
          return;
        }

        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ detail: "Not found" }));
      });
    });

    const upstreamPort = await listen(upstream);
    proxy = createProxyServer({
      upstreamUrl: `http://127.0.0.1:${upstreamPort}`,
      cssContent,
      uiJsContent,
      dataDir: tmpDir,
    });
    proxyPort = await listen(proxy);
  });

  after(async () => {
    await close(proxy);
    await close(upstream);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("blocks cross-origin writes on Pocket API endpoints", async () => {
    const res = await rawRequest(proxyPort, "/__pocket/api/recipes/garlic-pasta/enrich/preview", {
      method: "POST",
      headers: {
        Host: `127.0.0.1:${proxyPort}`,
        Origin: "https://evil.example",
        Authorization: "Bearer tok",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    });
    assert.equal(res.statusCode, 403);
  });

  it("previews enrichment (toggling setting safely and cleaning up temp recipe), applies selected changes, and records AI Feed", async () => {
    // Cookie-based mealie.access_token auth works seamlessly
    const authCookie = "mealie.access_token=cookie-jwt-token";

    const statusRes = await rawRequest(proxyPort, "/__pocket/api/ai-status?slug=garlic-pasta", {
      headers: { Cookie: authCookie },
    });
    assert.equal(statusRes.statusCode, 200);
    const statusJson = JSON.parse(statusRes.body.toString("utf8"));
    assert.equal(statusJson.aiEnabled, true);
    assert.equal(statusJson.provider.model, "gpt-4o-mini");
    assert.equal(statusJson.recipeHistory.alreadyEnriched, false);
    assert.equal(statusJson.recipeHistory.totalRuns, 0);

    // 1. Preview
    const previewBody = JSON.stringify({ includeTags: true, includeCategories: true });
    const prevRes = await rawRequest(proxyPort, "/__pocket/api/recipes/garlic-pasta/enrich/preview", {
      method: "POST",
      headers: {
        Cookie: authCookie,
        "Content-Type": "application/json",
        "Content-Length": String(Buffer.byteLength(previewBody)),
      },
      body: previewBody,
    });
    assert.equal(prevRes.statusCode, 200);
    const preview = JSON.parse(prevRes.body.toString("utf8"));
    assert.equal(preview.hasChanges, true);
    assert.ok(preview.previewId);
    assert.equal(preview.stats.ingredientsLinked, 3);
    assert.equal(preview.stats.durationsAdded, 2);
    assert.deepEqual(preview.addedTags, ["Italian"]);
    assert.deepEqual(preview.addedCategories, ["Dinner"]);

    // Verify enrichNonAiImports was temporarily enabled then restored to false, and temp recipe was deleted
    assert.deepEqual(settingsUpdates, [true, false]);
    assert.equal(aiSettings.enrichNonAiImports, false);
    assert.deepEqual(deletedSlugs, ["pocket-enrich-tmp-1"]);

    // Original recipe must NOT be mutated during preview
    assert.deepEqual(recipes.get("garlic-pasta").recipeInstructions[0].ingredientReferences, []);
    assert.equal(recipes.get("garlic-pasta").recipeInstructions[0].durationSeconds, null);

    // 2. Apply
    const applyBody = JSON.stringify({
      previewId: preview.previewId,
      applyLinks: true,
      applyDurations: true,
      applyTags: true,
      applyCategories: false,
    });
    const applyRes = await rawRequest(proxyPort, "/__pocket/api/recipes/garlic-pasta/enrich/apply", {
      method: "POST",
      headers: {
        Cookie: authCookie,
        "Content-Type": "application/json",
        "Content-Length": String(Buffer.byteLength(applyBody)),
      },
      body: applyBody,
    });
    assert.equal(applyRes.statusCode, 200);
    const applied = JSON.parse(applyRes.body.toString("utf8"));
    assert.equal(applied.applied, true);
    assert.match(applied.summary, /Linked 3 ingredients across 2 steps/);

    const updatedRecipe = recipes.get("garlic-pasta");
    assert.deepEqual(updatedRecipe.recipeInstructions[0].ingredientReferences, [
      { referenceId: "ing-pasta" },
    ]);
    assert.equal(updatedRecipe.recipeInstructions[0].durationSeconds, 540);
    assert.equal(updatedRecipe.recipeInstructions[1].durationSeconds, 120);
    assert.equal(updatedRecipe.tags.length, 2);
    assert.equal(updatedRecipe.recipeCategory.length, 0);

    // 3. Also exercise automatic logging of AI stream import and OpenAI parser (ignoring NLP parser)
    const aiStreamRes = await rawRequest(proxyPort, "/api/recipes/create/ai/stream", {
      method: "POST",
      headers: { Authorization: "Bearer tok", "Content-Type": "application/json" },
      body: JSON.stringify({ content: "Mushroom risotto" }),
    });
    assert.equal(aiStreamRes.statusCode, 200);

    const openAiParseBody = JSON.stringify({ parser: "openai", ingredients: ["1 cup flour", "2 eggs"] });
    const openAiParseRes = await rawRequest(proxyPort, "/api/parser/ingredients", {
      method: "POST",
      headers: {
        Authorization: "Bearer tok",
        "Content-Type": "application/json",
        "Content-Length": String(Buffer.byteLength(openAiParseBody)),
      },
      body: openAiParseBody,
    });
    assert.equal(openAiParseRes.statusCode, 200);

    const nlpParseBody = JSON.stringify({ parser: "nlp", ingredients: ["1 cup water"] });
    await rawRequest(proxyPort, "/api/parser/ingredients", {
      method: "POST",
      headers: {
        Authorization: "Bearer tok",
        "Content-Type": "application/json",
        "Content-Length": String(Buffer.byteLength(nlpParseBody)),
      },
      body: nlpParseBody,
    });

    // Wait briefly for fire-and-forget feed logging
    await new Promise((r) => setTimeout(r, 80));

    // 4. Verify AI Feed contains the applied manual enrich, AI import, and OpenAI parser (but NOT NLP)
    const feedRes = await rawRequest(proxyPort, "/__pocket/api/ai-feed", {
      headers: { Cookie: authCookie },
    });
    assert.equal(feedRes.statusCode, 200);
    const feed = JSON.parse(feedRes.body.toString("utf8"));
    const kinds = feed.entries.map((e) => `${e.kind}:${e.status}`);
    assert.ok(kinds.includes("enrich_manual:applied"), `Missing manual enrich in ${kinds}`);
    assert.ok(kinds.includes("import_ai:completed"), `Missing AI import in ${kinds}`);
    assert.ok(kinds.includes("parse_ai:completed"), `Missing AI parser in ${kinds}`);
    assert.equal(feed.entries.length, 3);

    const enrichEntry = feed.entries.find((e) => e.kind === "enrich_manual");
    assert.equal(enrichEntry.canRevert, true);
    assert.equal(enrichEntry.revertRecord, undefined);

    const statusAfterApplyRes = await rawRequest(
      proxyPort,
      "/__pocket/api/ai-status?slug=garlic-pasta",
      { headers: { Cookie: authCookie } }
    );
    const statusAfterApply = JSON.parse(statusAfterApplyRes.body.toString("utf8"));
    assert.equal(statusAfterApply.recipeHistory.alreadyEnriched, true);
    assert.equal(statusAfterApply.recipeHistory.totalRuns, 1);
    assert.equal(statusAfterApply.recipeHistory.lastAppliedRun.canRevert, true);
    assert.equal(statusAfterApply.recipeHistory.lastAppliedRun.revertRecord, undefined);

    // 4b. Revert the applied manual AI edit and verify surgical restoration
    const revertRes = await rawRequest(
      proxyPort,
      `/__pocket/api/ai-feed/${encodeURIComponent(enrichEntry.id)}/revert`,
      {
        method: "POST",
        headers: {
          Cookie: authCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      }
    );
    assert.equal(revertRes.statusCode, 200);
    const revertedJson = JSON.parse(revertRes.body.toString("utf8"));
    assert.equal(revertedJson.reverted, true);
    assert.equal(revertedJson.feedEntry.status, "reverted");
    assert.equal(revertedJson.feedEntry.canRevert, false);
    assert.match(revertedJson.summary, /Unlinked 3 ingredients/);
    assert.match(revertedJson.summary, /Removed 2 step timers/);
    assert.match(revertedJson.summary, /Removed 1 tag/);

    const restoredRecipe = recipes.get("garlic-pasta");
    assert.deepEqual(restoredRecipe.recipeInstructions[0].ingredientReferences, []);
    assert.equal(restoredRecipe.recipeInstructions[0].durationSeconds, null);
    assert.deepEqual(restoredRecipe.recipeInstructions[1].ingredientReferences, []);
    assert.equal(restoredRecipe.recipeInstructions[1].durationSeconds, null);
    assert.deepEqual(
      restoredRecipe.tags.map((t) => t.name),
      ["Quick"]
    );

    // Second revert attempt returns 409
    const revertAgainRes = await rawRequest(
      proxyPort,
      `/__pocket/api/ai-feed/${encodeURIComponent(enrichEntry.id)}/revert`,
      {
        method: "POST",
        headers: {
          Cookie: authCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      }
    );
    assert.equal(revertAgainRes.statusCode, 409);

    const statusAfterRevertRes = await rawRequest(
      proxyPort,
      "/__pocket/api/ai-status?slug=garlic-pasta",
      { headers: { Cookie: authCookie } }
    );
    const statusAfterRevert = JSON.parse(statusAfterRevertRes.body.toString("utf8"));
    assert.equal(statusAfterRevert.recipeHistory.alreadyEnriched, false);
    assert.equal(statusAfterRevert.recipeHistory.lastRun.status, "reverted");

    // 5. Clear AI Feed
    const delRes = await rawRequest(proxyPort, "/__pocket/api/ai-feed", {
      method: "DELETE",
      headers: { Cookie: authCookie },
    });
    assert.equal(delRes.statusCode, 200);
    assert.equal(JSON.parse(delRes.body.toString("utf8")).cleared, 3);
  });

  it("enriches a 0-step recipe with AI ingredient parsing and tags/categories, and reverts cleanly", async () => {
    const authCookie = "mealie.access_token=cookie-jwt-token";

    const statusRes = await rawRequest(proxyPort, "/__pocket/api/ai-status?slug=dreamy-greeny", {
      headers: { Cookie: authCookie },
    });
    assert.equal(statusRes.statusCode, 200);
    const status = JSON.parse(statusRes.body.toString("utf8"));
    assert.deepEqual(status.recipeMeta, {
      stepCount: 0,
      ingredientCount: 2,
      unparsedIngredientCount: 2,
    });

    const previewBody = JSON.stringify({
      parseIngredients: true,
      includeTags: true,
      includeCategories: true,
    });
    const prevRes = await rawRequest(proxyPort, "/__pocket/api/recipes/dreamy-greeny/enrich/preview", {
      method: "POST",
      headers: {
        Cookie: authCookie,
        "Content-Type": "application/json",
        "Content-Length": String(Buffer.byteLength(previewBody)),
      },
      body: previewBody,
    });
    assert.equal(prevRes.statusCode, 200);
    const preview = JSON.parse(prevRes.body.toString("utf8"));
    assert.equal(preview.hasChanges, true);
    assert.equal(preview.stats.ingredientsParsed, 2);
    assert.equal(preview.parsedIngredients.length, 2);
    assert.deepEqual(preview.addedTags, ["Smoothie"]);
    assert.deepEqual(preview.addedCategories, ["Drinks"]);
    assert.match(preview.summary, /Parse 2 ingredients/);

    const applyBody = JSON.stringify({ previewId: preview.previewId });
    const applyRes = await rawRequest(proxyPort, "/__pocket/api/recipes/dreamy-greeny/enrich/apply", {
      method: "POST",
      headers: {
        Cookie: authCookie,
        "Content-Type": "application/json",
        "Content-Length": String(Buffer.byteLength(applyBody)),
      },
      body: applyBody,
    });
    assert.equal(applyRes.statusCode, 200);
    const applied = JSON.parse(applyRes.body.toString("utf8"));
    assert.equal(applied.applied, true);
    assert.equal(applied.feedEntry.canRevert, true);

    const updated = recipes.get("dreamy-greeny");
    assert.equal(updated.recipeIngredient[0].food.name, "spinach");
    assert.equal(updated.recipeIngredient[0].referenceId, "ing-spinach");
    assert.equal(updated.recipeIngredient[1].food.name, "mango");
    assert.deepEqual(updated.tags.map((t) => t.name), ["Smoothie"]);
    assert.deepEqual(updated.recipeCategory.map((c) => c.name), ["Drinks"]);

    // Revert restores unparsed ingredients and removes AI tags/categories
    const revertRes = await rawRequest(
      proxyPort,
      `/__pocket/api/ai-feed/${encodeURIComponent(applied.feedEntry.id)}/revert`,
      {
        method: "POST",
        headers: { Cookie: authCookie, "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }
    );
    assert.equal(revertRes.statusCode, 200);
    const reverted = JSON.parse(revertRes.body.toString("utf8"));
    assert.match(reverted.summary, /Restored 2 parsed ingredients/);
    assert.match(reverted.summary, /Removed 1 tag/);
    assert.match(reverted.summary, /Removed 1 category/);

    const restored = recipes.get("dreamy-greeny");
    assert.equal(restored.recipeIngredient[0].food, null);
    assert.equal(restored.recipeIngredient[0].note, "1 cup fresh spinach");
    assert.deepEqual(restored.tags, []);
    assert.deepEqual(restored.recipeCategory, []);
  });
});

describe("Pockets Edition AI prompt defaults", () => {
  const cssContent = fs.readFileSync(path.join(__dirname, "custom.css"), "utf8");
  const uiJsContent = fs.readFileSync(path.join(__dirname, "pocket-ui.js"), "utf8");

  let tmpDir;
  let upstream;
  let proxy;
  let proxyPort;
  let promptsByName;
  let putCalls;
  let deleteCalls;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mealie-prompts-test-"));
    putCalls = [];
    deleteCalls = [];
    promptsByName = new Map([
      [
        "recipes.enrich-instructions",
        { name: "recipes.enrich-instructions", isSystem: false, defaultContent: "stock1", mode: null, content: null },
      ],
      [
        "recipes.resolve-organizers",
        { name: "recipes.resolve-organizers", isSystem: false, defaultContent: "stock2", mode: "append", content: "My custom rule" },
      ],
      [
        "recipes.parse-recipe-ingredients",
        { name: "recipes.parse-recipe-ingredients", isSystem: false, defaultContent: "stock3", mode: null, content: null },
      ],
    ]);

    const promptsResponse = () => ({
      globalInstructions: null,
      prompts: [...promptsByName.values()],
    });

    upstream = http.createServer((req, res) => {
      const url = new URL(req.url || "/", "http://mealie.local");
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const bodyText = Buffer.concat(chunks).toString("utf8");

        if (req.method === "GET" && url.pathname === "/api/users/self") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({ id: "u-1", groupId: "g-1", groupSlug: "home", canManage: true, admin: true })
          );
          return;
        }

        if (req.method === "GET" && url.pathname === "/api/groups/ai-providers/settings") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              defaultProviderId: "p-1",
              audioProviderId: null,
              imageProviderId: null,
              enrichNonAiImports: true,
              providers: [{ id: "p-1", name: "OpenAI" }],
              aiEnabled: true,
              audioProviderEnabled: false,
              imageProviderEnabled: false,
              enrichNonAiImportsEnabled: true,
            })
          );
          return;
        }

        if (req.method === "GET" && url.pathname === "/api/groups/ai-providers/providers/p-1") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ id: "p-1", name: "OpenAI", model: "gpt-4o-mini" }));
          return;
        }

        if (req.method === "GET" && url.pathname === "/api/groups/ai-providers/prompts") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(promptsResponse()));
          return;
        }

        if (req.method === "PUT" && url.pathname.startsWith("/api/groups/ai-providers/prompts/")) {
          const name = decodeURIComponent(url.pathname.slice("/api/groups/ai-providers/prompts/".length));
          const body = JSON.parse(bodyText);
          putCalls.push(name);
          const current = promptsByName.get(name);
          promptsByName.set(name, { ...current, mode: body.mode, content: body.content });
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(promptsResponse()));
          return;
        }

        if (req.method === "DELETE" && url.pathname.startsWith("/api/groups/ai-providers/prompts/")) {
          const name = decodeURIComponent(url.pathname.slice("/api/groups/ai-providers/prompts/".length));
          deleteCalls.push(name);
          const current = promptsByName.get(name);
          promptsByName.set(name, { ...current, mode: null, content: null });
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(promptsResponse()));
          return;
        }

        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ detail: "Not found" }));
      });
    });

    const upstreamPort = await listen(upstream);
    proxy = createProxyServer({
      upstreamUrl: `http://127.0.0.1:${upstreamPort}`,
      cssContent,
      uiJsContent,
      dataDir: tmpDir,
    });
    proxyPort = await listen(proxy);
  });

  after(async () => {
    await close(proxy);
    await close(upstream);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("auto-seeds untouched prompts without overwriting custom user edits, and supports explicit Pockets prompt apply", async () => {
    const headers = { Authorization: "Bearer tok" };

    // 1. First /ai-feed triggers auto-seed ONLY on the 2 untouched prompts; custom resolve-organizers stays intact
    const feed1Res = await rawRequest(proxyPort, "/__pocket/api/ai-feed", { headers });
    assert.equal(feed1Res.statusCode, 200);
    const feed1 = JSON.parse(feed1Res.body.toString("utf8"));
    assert.deepEqual(putCalls, [
      "recipes.enrich-instructions",
      "recipes.parse-recipe-ingredients",
    ]);
    assert.equal(promptsByName.get("recipes.resolve-organizers").content, "My custom rule");
    assert.equal(feed1.promptStatus.state, "custom");
    assert.equal(feed1.promptStatus.matchedPockets, 2);
    assert.equal(feed1.promptStatus.customCount, 1);
    assert.equal(feed1.entries.length, 1);
    assert.equal(feed1.entries[0].kind, "prompt_defaults");

    // 2. Explicit apply updates all 3 prompts to Pockets Edition defaults
    const applyRes = await rawRequest(proxyPort, "/__pocket/api/ai-prompts/apply", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(applyRes.statusCode, 200);
    const applied = JSON.parse(applyRes.body.toString("utf8"));
    assert.equal(applied.promptStatus.state, "pockets");
    assert.equal(applied.promptStatus.matchedPockets, POCKET_PROMPT_PRESETS.length);
    assert.equal(inspectPromptStatus({ prompts: [...promptsByName.values()] }).state, "pockets");
    assert.equal(deleteCalls.length, 0);

    // 3. Subsequent /ai-status does not re-seed once seeded
    const putCountBefore = putCalls.length;
    await rawRequest(proxyPort, "/__pocket/api/ai-status", { headers });
    assert.equal(putCalls.length, putCountBefore);
  });
});

describe("AI clarifying questions and step generation flow", () => {
  const cssContent = fs.readFileSync(path.join(__dirname, "custom.css"), "utf8");
  const uiJsContent = fs.readFileSync(path.join(__dirname, "pocket-ui.js"), "utf8");

  let tmpDir;
  let aiServer;
  let aiPort;
  let upstream;
  let proxy;
  let proxyPort;
  let recipes;
  let receivedAiPrompts;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mealie-ai-steps-test-"));
    receivedAiPrompts = [];
    recipes = new Map([
      [
        "dreamy-greeny",
        {
          id: "rec-smoothie",
          groupId: "g-1",
          slug: "dreamy-greeny",
          name: "Dreamy Greeny",
          description: "Fresh green smoothie",
          tags: [],
          recipeCategory: [],
          recipeIngredient: [
            { referenceId: "ing-apple", display: "1 green apple", note: "1 green apple" },
            { referenceId: "ing-celery", display: "2 stalks celery", note: "2 stalks celery" },
            { referenceId: "ing-spinach", display: "1 cup spinach", note: "1 cup spinach" },
            { referenceId: "ing-mango", display: "1 cup frozen mango", note: "1 cup frozen mango" },
          ],
          recipeInstructions: [],
        },
      ],
    ]);

    // Mock OpenAI-compatible server returning Qwen-style <think> blocks + JSON
    aiServer = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        receivedAiPrompts.push({
          auth: req.headers.authorization || null,
          body,
        });

        const sys = body.messages?.[0]?.content || "";
        if (sys.includes("needsQuestions")) {
          const content =
            '<think>Apples and celery can be juiced or blended.</think>\n```json\n' +
            JSON.stringify({
              needsQuestions: true,
              intro: "A couple quick questions so the steps match how you make this smoothie.",
              questions: [
                {
                  id: "q1",
                  question: "Do you juice any ingredients before blending?",
                  hint: "Apples and celery are often juiced first.",
                  multiSelect: false,
                  options: ["Blend everything", "Juice some, then blend", "Juice everything"],
                },
              ],
            }) +
            "\n```";
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ choices: [{ message: { content } }] }));
          return;
        }

        const content =
          "<think>User juices apple and celery, then blends spinach and mango.</think>\n" +
          JSON.stringify({
            steps: [
              {
                text: "Run the green apple and celery through a juicer.",
                ingredients: [1, 2],
                durationSeconds: null,
              },
              {
                text: "Pour the fresh juice into a blender with the spinach and frozen mango, and blend on high for 1 minute until smooth.",
                ingredients: [3, 4],
                durationSeconds: 60,
              },
            ],
          });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content } }] }));
      });
    });
    aiPort = await listen(aiServer);

    upstream = http.createServer((req, res) => {
      const url = new URL(req.url || "/", "http://mealie.local");
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const bodyText = Buffer.concat(chunks).toString("utf8");

        if (req.method === "GET" && url.pathname === "/api/users/self") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ id: "u-1", groupId: "g-1", groupSlug: "home", canManage: true }));
          return;
        }
        if (req.method === "GET" && url.pathname === "/api/groups/ai-providers/settings") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              defaultProviderId: "prov-qwen",
              audioProviderId: null,
              imageProviderId: null,
              enrichNonAiImports: true,
              providers: [{ id: "prov-qwen", name: "Qwen Local" }],
              aiEnabled: true,
              audioProviderEnabled: false,
              imageProviderEnabled: false,
              enrichNonAiImportsEnabled: true,
            })
          );
          return;
        }
        if (req.method === "GET" && url.pathname === "/api/groups/ai-providers/providers/prov-qwen") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              id: "prov-qwen",
              name: "Qwen Local",
              model: "qwen3.8-flash-next",
              baseUrl: `http://127.0.0.1:${aiPort}/v1`,
              timeout: 120,
              requestHeaders: {},
              requestParams: {},
            })
          );
          return;
        }
        if (req.method === "GET" && url.pathname === "/api/recipes/dreamy-greeny") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(recipes.get("dreamy-greeny")));
          return;
        }
        if (req.method === "PATCH" && url.pathname === "/api/recipes/dreamy-greeny") {
          const patch = JSON.parse(bodyText);
          recipes.set("dreamy-greeny", { ...recipes.get("dreamy-greeny"), ...patch });
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(recipes.get("dreamy-greeny")));
          return;
        }
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ detail: "Not found" }));
      });
    });

    const upstreamPort = await listen(upstream);
    proxy = createProxyServer({
      upstreamUrl: `http://127.0.0.1:${upstreamPort}`,
      cssContent,
      uiJsContent,
      dataDir: tmpDir,
      aiApiKey: "test-secret-key",
    });
    proxyPort = await listen(proxy);
  });

  after(async () => {
    await close(proxy);
    await close(upstream);
    await close(aiServer);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("extracts JSON cleanly from Qwen <think> blocks and resolves chat/completions URLs", () => {
    const parsed = extractJsonObject('<think>reasoning {not json}</think>\n{"ok":true}');
    assert.deepEqual(parsed, { ok: true });
    assert.equal(
      resolveChatCompletionsUrl("http://localhost:11434/v1/").toString(),
      "http://localhost:11434/v1/chat/completions"
    );
  });

  it("asks AI clarifying questions, generates linked steps from answers, applies them, and reverts cleanly", async () => {
    const headers = { Authorization: "Bearer mealie-tok", "Content-Type": "application/json" };

    // 1. Ask clarifying questions
    const qRes = await rawRequest(proxyPort, "/__pocket/api/recipes/dreamy-greeny/enrich/questions", {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    });
    assert.equal(qRes.statusCode, 200);
    const qData = JSON.parse(qRes.body.toString("utf8"));
    assert.equal(qData.needsQuestions, true);
    assert.equal(qData.questions.length, 1);
    assert.equal(qData.questions[0].question, "Do you juice any ingredients before blending?");
    assert.equal(receivedAiPrompts[0].auth, "Bearer test-secret-key");

    // 2. Generate steps using the cook's answer
    const genRes = await rawRequest(
      proxyPort,
      "/__pocket/api/recipes/dreamy-greeny/enrich/generate-steps",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          answers: [
            {
              question: qData.questions[0].question,
              selectedOptions: ["Juice some, then blend"],
              customText: "Juice apple and celery, blend spinach and mango",
            },
          ],
          extraNotes: "Serve cold",
          includeTags: false,
          includeCategories: false,
          parseIngredients: false,
        }),
      }
    );
    assert.equal(genRes.statusCode, 200);
    const preview = JSON.parse(genRes.body.toString("utf8"));
    assert.equal(preview.hasChanges, true);
    assert.equal(preview.stats.stepsGenerated, 2);
    assert.equal(preview.generatedSteps.length, 2);
    assert.deepEqual(preview.generatedSteps[0].linkedIngredients, ["1 green apple", "2 stalks celery"]);
    assert.equal(preview.generatedSteps[1].durationSeconds, 60);
    assert.match(receivedAiPrompts[1].body.messages[1].content, /Juice apple and celery/);

    // 3. Apply generated steps
    const applyRes = await rawRequest(proxyPort, "/__pocket/api/recipes/dreamy-greeny/enrich/apply", {
      method: "POST",
      headers,
      body: JSON.stringify({ previewId: preview.previewId }),
    });
    assert.equal(applyRes.statusCode, 200);
    const applied = JSON.parse(applyRes.body.toString("utf8"));
    assert.equal(applied.applied, true);
    assert.equal(applied.feedEntry.canRevert, true);

    const saved = recipes.get("dreamy-greeny");
    assert.equal(saved.recipeInstructions.length, 2);
    assert.deepEqual(saved.recipeInstructions[0].ingredientReferences, [
      { referenceId: "ing-apple" },
      { referenceId: "ing-celery" },
    ]);
    assert.equal(saved.recipeInstructions[1].durationSeconds, 60);

    // 4. Revert removes the AI-generated steps cleanly
    const revRes = await rawRequest(
      proxyPort,
      `/__pocket/api/ai-feed/${encodeURIComponent(applied.feedEntry.id)}/revert`,
      { method: "POST", headers, body: JSON.stringify({}) }
    );
    assert.equal(revRes.statusCode, 200);
    const reverted = JSON.parse(revRes.body.toString("utf8"));
    assert.match(reverted.summary, /Removed 2 generated steps/);
    assert.equal(recipes.get("dreamy-greeny").recipeInstructions.length, 0);
  });
});

describe("Meal types for random meals", () => {
  const auth = { Authorization: "Bearer t", "Content-Type": "application/json" };
  let tmpDir;
  let upstream;
  let ai;
  let aiCalls;
  let aiReply;
  let proxy;
  let port;
  let db;

  function addRecipe(slug, name, categoryNames = []) {
    db.recipes.set(slug, {
      id: `id-${slug}`,
      slug,
      name,
      recipeIngredient: [{ note: "1 mango", display: "1 mango" }],
      recipeInstructions: [],
      recipeCategory: db.categories.filter((c) => categoryNames.includes(c.name)),
    });
  }

  async function call(method, route, body, headers = {}) {
    const res = await rawRequest(port, `/__pocket/api/meal-types${route}`, {
      method,
      headers: { ...auth, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { statusCode: res.statusCode, json: JSON.parse(res.body.toString("utf8")) };
  }

  async function suggestionFor(slug) {
    const res = await rawRequest(port, `/__pocket/api/ai-status?slug=${slug}`, { headers: auth });
    return JSON.parse(res.body.toString("utf8")).mealTypeSuggestion;
  }

  async function importRecipe() {
    const res = await rawRequest(port, "/api/recipes/create/url", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ url: "https://example.com/r" }),
    });
    assert.equal(res.statusCode, 201);
    for (let i = 0; i < 100; i += 1) {
      const suggestion = await suggestionFor("imported");
      if (suggestion?.state !== "pending") return suggestion;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("The import suggestion never settled");
  }

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mealie-meal-types-test-"));
    aiCalls = [];
    aiReply = { recipes: [{ number: 1, mealTypes: ["drink"] }] };
    db = {
      nextId: 1,
      aiEnabled: true,
      canOrganize: true,
      lockedSlug: null,
      rules: [],
      recipes: new Map(),
      categories: [
        { id: "c-supper", name: "Supper", slug: "supper" },
        { id: "c-smoothie", name: "Smoothie", slug: "smoothie" },
        { id: "c-quick", name: "Quick", slug: "quick" },
      ],
    };
    addRecipe("chilli", "Chilli", ["Supper"]);
    addRecipe("greeny", "Dreamy Greeny", ["Smoothie", "Quick"]);
    addRecipe("soup", "Leek soup", ["Quick"]);

    ai = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        aiCalls.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(aiReply) } }] }));
      });
    });
    const aiPort = await listen(ai);

    upstream = http.createServer((req, res) => {
      const { pathname } = new URL(req.url, "http://mealie.local");
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        const body = text ? JSON.parse(text) : null;
        const send = (status, json) => {
          res.writeHead(status, { "Content-Type": "application/json" });
          res.end(JSON.stringify(json));
        };
        const list = (items) => send(200, { items, totalPages: 1 });
        const route = `${req.method} ${pathname}`;
        if (route === "GET /api/users/self") {
          return req.headers.authorization ? send(200, { id: "u", groupId: "g" }) : send(401, {});
        }
        if (route === "GET /api/groups/ai-providers/settings") {
          return send(200, { aiEnabled: db.aiEnabled, defaultProviderId: "p" });
        }
        if (route === "GET /api/groups/ai-providers/providers/p") {
          return send(200, { id: "p", name: "AI", model: "m", baseUrl: `http://127.0.0.1:${aiPort}/v1` });
        }
        if (route === "GET /api/recipes") return list([...db.recipes.values()]);
        if (route === "POST /api/recipes/create/url") {
          if (!db.recipes.has("imported")) addRecipe("imported", "Mango smoothie");
          return send(201, "imported");
        }
        if (route === "GET /api/organizers/categories") return list(db.categories);
        if (route === "POST /api/organizers/categories") {
          if (!db.canOrganize) return send(403, {});
          const category = { id: `c-new-${db.nextId++}`, name: body.name, slug: body.name.toLowerCase() };
          db.categories.push(category);
          return send(201, category);
        }
        if (route === "GET /api/households/mealplans/rules") return list(db.rules);
        if (route === "POST /api/households/mealplans/rules") {
          const rule = { id: `r-${db.nextId++}`, ...body };
          db.rules.push(rule);
          return send(201, rule);
        }
        if (pathname.startsWith("/api/households/mealplans/rules/") && req.method === "PUT") {
          const rule = db.rules.find((r) => pathname.endsWith(`/${r.id}`));
          return send(200, Object.assign(rule, body));
        }
        const recipe = db.recipes.get(pathname.replace("/api/recipes/", ""));
        if (!recipe) return send(404, {});
        if (req.method === "PATCH") {
          if (recipe.slug === db.lockedSlug) return send(403, {});
          Object.assign(recipe, body);
        }
        return send(200, recipe);
      });
    });
    const upstreamPort = await listen(upstream);
    proxy = createProxyServer({
      upstreamUrl: `http://127.0.0.1:${upstreamPort}`,
      cssContent: "",
      uiJsContent: "",
      dataDir: tmpDir,
    });
    port = await listen(proxy);
  });

  afterEach(async () => {
    await close(proxy);
    await close(upstream);
    await close(ai);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("reads meal types from category names without filing new recipes under narrower ones", () => {
    const categories = [
      { id: "1", name: "Smoothie" },
      { id: "2", name: "SUPPER" },
      { id: "3", name: "Entr\u00e9e" },
      { id: "4", name: "Quick" },
    ];
    assert.deepEqual(mealTypesOfRecipe({ recipeCategory: categories }), ["dinner", "drink"]);
    assert.equal(findFilingCategory("dinner", categories).id, "2");
    assert.equal(findFilingCategory("drink", categories), null);
    assert.equal(buildRuleFilter("dinner", categories), 'recipe_category.id IN ["2", "3"]');
  });

  it("drops invented meal types and unknown recipes from AI answers", () => {
    const recipes = [{ slug: "a" }, { slug: "b" }];
    const raw = {
      recipes: [
        { number: 1, mealTypes: ["Dinner", "elevenses", "lunch"] },
        { number: 9, mealTypes: ["lunch"] },
      ],
    };
    assert.deepEqual(normalizeMealTypeSuggestions(raw, recipes), { a: ["lunch", "dinner"] });
    assert.deepEqual(normalizeMealTypeSuggestions(null, recipes), {});
  });

  it("suggests without saving, then sorts recipes and adds only the missing rules", async () => {
    db.rules.push({ id: "mine", day: "unset", entryType: "lunch", queryFilterString: "rating > 3" });
    db.rules.push({ id: "monday", day: "monday", entryType: "dinner", queryFilterString: "rating > 4" });
    aiReply = { recipes: [{ number: 1, mealTypes: ["lunch", "dinner"] }] };

    const suggested = await call("POST", "/suggest", { slugs: ["soup"] });
    assert.deepEqual(suggested.json.suggestions, { soup: ["lunch", "dinner"] });
    assert.match(aiCalls[0].messages[1].content, /Leek soup[\s\S]*1 mango/);
    assert.deepEqual(mealTypesOfRecipe(db.recipes.get("soup")), []);

    const applied = await call("POST", "/apply", {
      changes: [{ slug: "soup", mealTypes: ["lunch", "dinner"] }],
      rules: ["lunch", "dinner"],
    });
    assert.equal(applied.statusCode, 200);
    assert.deepEqual(applied.json.rulesAdded, ["dinner"]);
    // Unrelated categories stay, and Supper is reused rather than adding a second dinner category.
    assert.deepEqual(
      db.recipes.get("soup").recipeCategory.map((c) => c.name),
      ["Quick", "Lunch", "Supper"]
    );
    assert.equal(db.rules.find((r) => r.id === "mine").queryFilterString, "rating > 3");
    assert.equal(db.rules.at(-1).queryFilterString, 'recipe_category.id IN ["c-supper"]');

    const overview = await call("GET", "");
    const dinner = overview.json.types.find((t) => t.key === "dinner");
    assert.deepEqual([dinner.recipeCount, dinner.hasRule], [2, true]);
  });

  it("keeps its own rules in step with new categories but never edits a rule the user changed", async () => {
    await call("POST", "/apply", { rules: ["dinner"] });
    db.categories.push({ id: "c-main", name: "Main course", slug: "main-course" });
    await call("POST", "/apply", { changes: [{ slug: "soup", mealTypes: ["dinner"] }] });
    assert.equal(db.rules.length, 1);
    assert.equal(db.rules[0].queryFilterString, 'recipe_category.id IN ["c-supper", "c-main"]');

    db.rules[0].queryFilterString = "rating > 3";
    await call("POST", "/apply", { changes: [{ slug: "soup", mealTypes: ["lunch"] }], rules: ["dinner"] });
    assert.equal(db.rules[0].queryFilterString, "rating > 3");
  });

  it("removes only the categories behind an unticked meal", async () => {
    await call("POST", "/apply", { changes: [{ slug: "greeny", mealTypes: [] }] });
    assert.deepEqual(
      db.recipes.get("greeny").recipeCategory.map((c) => c.name),
      ["Quick"]
    );
  });

  it("reports what could not be saved and still saves the rest", async () => {
    db.lockedSlug = "chilli";
    db.canOrganize = false;
    const { json } = await call("POST", "/apply", {
      changes: [
        { slug: "chilli", mealTypes: [] },
        { slug: "soup", mealTypes: ["dinner"] },
      ],
      rules: ["snack"],
    });
    assert.deepEqual(json.updated.map((u) => u.slug), ["soup"]);
    assert.deepEqual(json.failed.map((f) => f.slug), ["chilli"]);
    assert.match(json.ruleError, /Snack/);
  });

  it("rejects bad input, signed-out users and other sites", async () => {
    assert.equal((await call("POST", "/apply", { rules: ["elevenses"] })).statusCode, 400);
    assert.equal((await call("POST", "/apply", { changes: [{ slug: 5, mealTypes: [] }] })).statusCode, 400);
    assert.equal((await call("POST", "/suggest", { slugs: [] })).statusCode, 400);
    assert.equal((await call("GET", "", undefined, { Authorization: "" })).statusCode, 401);
    const cross = await call("POST", "/apply", { rules: ["dinner"] }, { Origin: "https://evil.example" });
    assert.equal(cross.statusCode, 403);
    db.aiEnabled = false;
    assert.equal((await call("POST", "/suggest", { slugs: ["soup"] })).json.code, "NO_AI_PROVIDER");
    assert.equal(db.rules.length, 0);
  });

  it("offers a suggestion after an import once rules exist, and forgets it when saved or dismissed", async () => {
    assert.equal(await importRecipe(), null);
    assert.equal(aiCalls.length, 0, "no AI call before random meal rules exist");

    await call("POST", "/apply", { rules: ["dinner"] });
    assert.deepEqual(await importRecipe(), { state: "ready", mealTypes: ["drink"] });
    assert.deepEqual(db.recipes.get("imported").recipeCategory, [], "nothing is saved until asked");

    await call("POST", "/dismiss", { slug: "imported" });
    assert.equal(await suggestionFor("imported"), null);

    await importRecipe();
    await call("POST", "/apply", { changes: [{ slug: "imported", mealTypes: ["drink"] }] });
    assert.equal(await suggestionFor("imported"), null);
    assert.deepEqual(mealTypesOfRecipe(db.recipes.get("imported")), ["drink"]);
  });
});

describe("username shown when there is no full name", () => {
  const ID = "11111111-2222-3333-4444-555555555555";
  let upstream;
  let proxy;
  let proxyPort;
  let dataDir;
  let user;
  let saved;
  let events;
  let memberReads;

  const comments = () => [
    { id: "c1", text: "Tasty", user },
    { id: "c2", text: "Too salty", user: { id: "u2", username: "ann", fullName: "Ann Lee" } },
  ];

  before(async () => {
    upstream = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const route = `${req.method} ${new URL(req.url, "http://mealie.local").pathname}`;
        let body = { detail: "Not found" };
        if (route === "GET /api/users/self") body = user;
        else if (route === "GET /api/groups/members" || route === "GET /api/households/members") {
          if (route.includes("groups")) memberReads += 1;
          body = { page: 1, items: [user, { id: "u2", username: "ann", fullName: "Ann Lee" }] };
        } else if (route === "GET /api/recipes/soup" || route === "PUT /api/recipes/soup") {
          body = { slug: "soup", name: "Soup", comments: comments() };
        } else if (route === "GET /api/recipes/soup/comments") {
          body = comments();
        } else if (route === "POST /api/comments") {
          body = comments()[0];
        } else if (route === "GET /api/recipes/timeline/events") {
          body = { page: 1, items: events };
        } else if (route === "GET /api/recipes/timeline/events/e1") {
          body = events[0];
        } else if (route === `PUT /api/users/${ID}`) {
          saved = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          body = { message: "User updated" };
        }
        const gzip = /gzip/.test(req.headers["accept-encoding"] || "");
        const out = Buffer.from(JSON.stringify(body));
        res.writeHead(200, {
          "Content-Type": "application/json",
          ...(gzip ? { "Content-Encoding": "gzip" } : {}),
        });
        res.end(gzip ? zlib.gzipSync(out) : out);
      });
    });
    const upstreamPort = await listen(upstream);
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "pocket-names-"));
    proxy = createProxyServer({
      upstreamUrl: `http://127.0.0.1:${upstreamPort}`,
      cssContent: "/* css */",
      dataDir,
    });
    proxyPort = await listen(proxy);
  });

  after(async () => {
    await close(proxy);
    await close(upstream);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    user = { id: ID, username: "bob", fullName: "", email: "bob@example.com" };
    saved = null;
    events = [];
    memberReads = 0;
  });

  async function getJson(reqPath, headers) {
    const res = await fetch(`http://127.0.0.1:${proxyPort}${reqPath}`, { headers });
    return res.json();
  }

  async function saveProfile(update) {
    const res = await fetch(`http://127.0.0.1:${proxyPort}/api/users/${ID}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: "Bearer t" },
      body: JSON.stringify({ ...user, ...update }),
    });
    assert.equal(res.status, 200);
    return saved;
  }

  it("fills in the username when the full name is empty, blank or missing", async () => {
    for (const fullName of ["", "  ", null, undefined]) {
      user.fullName = fullName;
      assert.equal((await getJson("/api/users/self")).fullName, "bob");
    }
    const plain = await getJson("/api/users/self", { "Accept-Encoding": "identity" });
    assert.equal(plain.fullName, "bob");
  });

  it("keeps a full name that is set", async () => {
    user.fullName = "Bob Ray";
    assert.equal((await getJson("/api/users/self")).fullName, "Bob Ray");
  });

  it("fills in group members but not the member list with a username column", async () => {
    const names = async (reqPath) => (await getJson(reqPath)).items.map((u) => u.fullName);
    assert.deepEqual(await names("/api/groups/members?perPage=-1"), ["bob", "Ann Lee"]);
    assert.deepEqual(await names("/api/households/members"), ["", "Ann Lee"]);
  });

  it("does not save the filled-in username as the full name", async () => {
    const update = await saveProfile({ username: "robert", fullName: "bob" });
    assert.equal(update.username, "robert");
    assert.equal(update.fullName, "");
    assert.equal(update.email, "bob@example.com");
  });

  it("saves a full name the user typed", async () => {
    assert.equal((await saveProfile({ fullName: "Bob Ray" })).fullName, "Bob Ray");
    user.fullName = "Bob Ray";
    assert.equal((await saveProfile({ fullName: "bob" })).fullName, "bob");
  });

  it("names comment authors in recipes, saved recipes, comment lists and new comments", async () => {
    const authors = (list) => list.map((c) => c.user.fullName);
    assert.deepEqual(authors((await getJson("/api/recipes/soup")).comments), ["bob", "Ann Lee"]);
    assert.deepEqual(authors(await getJson("/api/recipes/soup/comments")), ["bob", "Ann Lee"]);
    const send = async (method, reqPath) => {
      const res = await fetch(`http://127.0.0.1:${proxyPort}${reqPath}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      return res.json();
    };
    assert.deepEqual(authors((await send("PUT", "/api/recipes/soup")).comments), ["bob", "Ann Lee"]);
    assert.equal((await send("POST", "/api/comments")).user.fullName, "bob");
  });

  it("fills the gap in timeline sentences, wherever the language puts the name", async () => {
    const event = (subject, eventType = "info", userId = ID) => ({ subject, eventType, userId });
    events = [
      event(" made this for dinner"),
      event(" made this", "comment"),
      event("Ο/η  έφτιαξε αυτό για βραδινό"),
      event("הוכן לארוחת ערב על ידי "),
      event("ezt  készítette el", "comment"),
      event(" made this for lunch", "info", "u2"),
    ];
    const { items } = await getJson("/api/recipes/timeline/events?page=1");
    assert.deepEqual(
      items.map((e) => e.subject),
      [
        "bob made this for dinner",
        "bob made this",
        "Ο/η bob έφτιαξε αυτό για βραδινό",
        "הוכן לארוחת ערב על ידי bob",
        "ezt bob készítette el",
        "Ann Lee made this for lunch",
      ]
    );
    assert.equal(memberReads, 1);
    const one = await getJson("/api/recipes/timeline/events/e1");
    assert.equal(one.subject, "bob made this for dinner");
  });

  it("leaves other timeline text alone", async () => {
    const texts = ["Ann Lee made this for dinner", "Made  this twice ", "Ο/η Ann έφτιαξε αυτό"];
    events = texts.map((subject) => ({ subject, eventType: "comment", userId: ID }));
    events.push({ subject: " Recipe Created", eventType: "system", userId: ID });
    events.push({ subject: "", eventType: "comment", userId: ID });
    const { items } = await getJson("/api/recipes/timeline/events");
    assert.deepEqual(items.map((e) => e.subject), [...texts, " Recipe Created", ""]);
    assert.equal(memberReads, 0);

    events = [{ subject: " made this", eventType: "comment", userId: "gone" }];
    assert.equal((await getJson("/api/recipes/timeline/events")).items[0].subject, " made this");
  });
});

describe("Skipping Mealie's login page", () => {
  const signInJs = fs.readFileSync(path.join(__dirname, "sign-in.js"), "utf8");

  async function openPage(url, { cookie = "", about = {}, onLine = true } = {}) {
    const location = new URL(url, "https://mealie.example.com");
    const classes = new Set();
    const page = { wentTo: null, stoppedLoading: false, fetches: [], timers: new Map() };
    let timerId = 0;
    const navigate = (state, title, next) => {
      location.href = new URL(next, location).href;
    };
    const window = {
      location: {
        get pathname() {
          return location.pathname;
        },
        get search() {
          return location.search;
        },
        replace: (next) => {
          page.wentTo = next;
        },
      },
      history: { pushState: navigate, replaceState: navigate },
      addEventListener() {},
      matchMedia: () => ({ matches: false }),
      fetch: async (path, options) => {
        page.fetches.push({ path, options });
        if (about === "redirect") return { type: "opaqueredirect", ok: false };
        if (about === "unreachable") throw new TypeError("Failed to fetch");
        return { type: "basic", ok: true, json: async () => about };
      },
    };
    vm.runInNewContext(signInJs, {
      window,
      navigator: { onLine },
      localStorage: { getItem: () => null },
      URLSearchParams,
      setTimeout: (fn) => {
        page.timers.set(++timerId, fn);
        return timerId;
      },
      clearTimeout: (id) => page.timers.delete(id),
      document: {
        cookie,
        documentElement: {
          classList: {
            add: (name) => classes.add(name),
            remove: (name) => classes.delete(name),
            contains: (name) => classes.has(name),
          },
        },
        head: { appendChild() {} },
        createElement: () => ({}),
        write: () => {
          page.stoppedLoading = true;
        },
      },
    });
    await new Promise((resolve) => setImmediate(resolve));
    page.isCovered = () => classes.has("pocket-signing-in");
    page.push = (next) => window.history.pushState({}, "", next);
    page.runTimers = () => {
      const due = [...page.timers.values()];
      page.timers.clear();
      due.forEach((fn) => fn());
    };
    return page;
  }

  const SESSION = "other=1; mealie.access_token=abc";

  it("goes straight to sign-in without loading Mealie", async () => {
    for (const url of ["/", "/login"]) {
      const page = await openPage(url, { about: { defaultGroupSlug: null } });
      assert.equal(page.wentTo, "/api/auth/oauth", url);
      assert.equal(page.stoppedLoading, true, url);
      assert.equal(page.isCovered(), true, url);
    }
  });

  it("still shows public recipes to people who are signed out", async () => {
    const home = await openPage("/", { about: { defaultGroupSlug: "home" } });
    assert.equal(home.wentTo, "/g/home");
    const recipe = await openPage("/g/home/r/soup");
    assert.equal(recipe.wentTo, null);
    assert.equal(recipe.isCovered(), false);
  });

  it("covers the login page until the next page is drawn", async () => {
    const page = await openPage("/login?code=abc&state=def");
    assert.equal(page.wentTo, null);
    assert.equal(page.stoppedLoading, false);
    assert.equal(page.isCovered(), true);
    page.push("/");
    page.push("/g/home");
    assert.equal(page.isCovered(), true);
    page.runTimers();
    assert.equal(page.isCovered(), false);
  });

  it("keeps the cover on through Mealie's blank start page", async () => {
    const page = await openPage("/login?code=abc&state=def");
    page.push("/");
    assert.equal(page.timers.size, 1, "only the safety limit is waiting");
    assert.equal(page.isCovered(), true);
  });

  it("leaves the password page and sign-in errors visible", async () => {
    const direct = await openPage("/login?direct=1");
    assert.equal(direct.wentTo, null);
    assert.equal(direct.isCovered(), false);

    const refused = await openPage("/login?code=abc&state=def");
    refused.push("/login?direct=1");
    refused.runTimers();
    assert.equal(refused.isCovered(), false);
  });

  it("uncovers the page if sign-in stalls", async () => {
    const page = await openPage("/login?code=abc&state=def");
    page.runTimers();
    assert.equal(page.isCovered(), false);
  });

  it("leaves ?redirect to Mealie, which remembers where to go next", async () => {
    const page = await openPage("/login?redirect=/g/home/r/soup");
    assert.equal(page.wentTo, null);
    assert.equal(page.isCovered(), true);
  });

  it("signs in again when the service in front of Mealie asks for it", async () => {
    const expired = await openPage("/g/home", { cookie: SESSION, about: "redirect" });
    assert.equal(expired.wentTo, "/api/auth/oauth");
    assert.deepEqual({ ...expired.fetches[0].options }, { redirect: "manual", cache: "no-store" });

    for (const about of [{ defaultGroupSlug: null }, "unreachable"]) {
      const page = await openPage("/", { cookie: SESSION, about });
      assert.equal(page.wentTo, null);
      assert.equal(page.isCovered(), false);
    }
  });

  it("stays put when offline", async () => {
    const page = await openPage("/", { onLine: false });
    assert.equal(page.wentTo, null);
    assert.equal(page.fetches.length, 0);
  });

  it("is added first in <head>, and only when turned on", () => {
    const html = "<!DOCTYPE html><html><head><title>Mealie</title></head><body></body></html>";
    assert.doesNotMatch(injectPocketAssets(html, "css", "ui"), /pocket-sign-in/);
    const out = injectPocketAssets(html, "css", "ui", signInJs);
    assert.ok(out.includes(`<head><script id="pocket-sign-in">${signInJs}</script><title>`));
    assert.equal(injectPocketAssets(out, "css", "ui", signInJs), out);
    assert.doesNotMatch(signInJs, /<\/script/i);
  });

  it("gives installed apps a new version when it is turned on", async () => {
    const upstream = http.createServer((req, res) => {
      const isSw = req.url === "/sw.js";
      res.writeHead(200, { "Content-Type": isSw ? "application/javascript" : "text/html" });
      res.end(isSw ? 'precache([{url:"/",revision:"abc123"}])' : "<html><head></head><body></body></html>");
    });
    const upstreamUrl = `http://127.0.0.1:${await listen(upstream)}`;
    const read = async (options) => {
      const proxy = createProxyServer({ upstreamUrl, cssContent: "a{}", uiJsContent: "1", ...options });
      const port = await listen(proxy);
      const sw = (await rawRequest(port, "/sw.js")).body.toString("utf8");
      const html = (await rawRequest(port, "/", { headers: { accept: "text/html" } })).body.toString("utf8");
      await close(proxy);
      return { sw, html };
    };
    try {
      const off = await read({});
      const on = await read({ signInJs });
      assert.notEqual(off.sw, on.sw);
      assert.doesNotMatch(off.html, /pocket-sign-in/);
      assert.match(on.html, /<head><script id="pocket-sign-in">/);
    } finally {
      await close(upstream);
    }
  });
});
