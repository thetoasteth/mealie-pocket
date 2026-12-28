"use strict";

const http = require("node:http");
const https = require("node:https");

const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";
const MAX_AI_RESPONSE_BYTES = 4 * 1024 * 1024;
const MIN_TIMEOUT_MS = 30 * 1000;
const MAX_TIMEOUT_MS = 300 * 1000;
const DEFAULT_TIMEOUT_MS = 180 * 1000;

function resolveChatCompletionsUrl(baseUrl) {
  const raw = typeof baseUrl === "string" && baseUrl.trim() ? baseUrl.trim() : DEFAULT_OPENAI_BASE_URL;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    const err = new Error("Mealie AI provider has an invalid base URL.");
    err.statusCode = 400;
    err.code = "INVALID_AI_BASE_URL";
    throw err;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    const err = new Error("Mealie AI provider base URL must use http or https.");
    err.statusCode = 400;
    err.code = "INVALID_AI_BASE_URL";
    throw err;
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  if (!cleanPath.endsWith("/chat/completions")) {
    parsed.pathname = `${cleanPath}/chat/completions`;
  }
  return parsed;
}

function parseExtraRequestParams(requestParams) {
  const out = {};
  if (!requestParams || typeof requestParams !== "object") return out;
  const blocked = new Set(["model", "messages", "stream"]);
  for (const [key, rawVal] of Object.entries(requestParams)) {
    if (!key || blocked.has(key)) continue;
    if (typeof rawVal !== "string") {
      out[key] = rawVal;
      continue;
    }
    const trimmed = rawVal.trim();
    if (trimmed === "true") out[key] = true;
    else if (trimmed === "false") out[key] = false;
    else if (trimmed !== "" && !Number.isNaN(Number(trimmed))) out[key] = Number(trimmed);
    else {
      try {
        out[key] = JSON.parse(trimmed);
      } catch {
        out[key] = rawVal;
      }
    }
  }
  return out;
}

function stripReasoningAndFences(text) {
  let cleaned = String(text || "");
  // Strip <think>...</think> reasoning blocks emitted by Qwen / DeepSeek reasoning models
  cleaned = cleaned.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  // Unwrap markdown code fences if present
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(cleaned);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }
  return cleaned;
}

function extractJsonObject(text) {
  const cleaned = stripReasoningAndFences(text);
  if (!cleaned) return null;
  try {
    const direct = JSON.parse(cleaned);
    if (direct && typeof direct === "object") return direct;
  } catch {
    // Try extracting the outermost JSON object block
  }
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start !== -1 && end > start) {
    try {
      const sliced = JSON.parse(cleaned.slice(start, end + 1));
      if (sliced && typeof sliced === "object") return sliced;
    } catch {
      return null;
    }
  }
  return null;
}

function postJsonRequest(urlObj, headers, bodyObj, timeoutMs) {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(bodyObj), "utf8");
    const transport = urlObj.protocol === "https:" ? https : http;
    const req = transport.request(
      {
        protocol: urlObj.protocol,
        hostname: urlObj.hostname,
        port: urlObj.port || (urlObj.protocol === "https:" ? 443 : 80),
        path: `${urlObj.pathname}${urlObj.search}`,
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "Content-Length": String(payload.length),
          ...headers,
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        let total = 0;
        res.on("data", (chunk) => {
          total += chunk.length;
          if (total <= MAX_AI_RESPONSE_BYTES) chunks.push(chunk);
        });
        res.on("end", () => {
          if (total > MAX_AI_RESPONSE_BYTES) {
            reject(new Error("AI provider response exceeded size limit"));
            return;
          }
          const rawText = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try {
            json = rawText ? JSON.parse(rawText) : null;
          } catch {
            json = null;
          }
          resolve({ statusCode: res.statusCode || 502, json, rawText });
        });
      }
    );

    req.on("timeout", () => {
      req.destroy(new Error("AI provider request timed out"));
    });
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

function extractMessageContent(responseJson) {
  const choice = Array.isArray(responseJson?.choices) ? responseJson.choices[0] : null;
  const content = choice?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : part?.text || ""))
      .join("\n");
  }
  return "";
}

async function callProviderJson({ provider, apiKey, systemPrompt, userMessage, temperature = 0.2 }) {
  if (!provider || !provider.model) {
    const err = new Error("No AI provider model is configured in Mealie Group Settings.");
    err.statusCode = 400;
    err.code = "NO_AI_PROVIDER";
    throw err;
  }

  const endpointUrl = resolveChatCompletionsUrl(provider.baseUrl);
  const timeoutRaw =
    typeof provider.timeout === "number" && provider.timeout > 0
      ? provider.timeout * 1000
      : DEFAULT_TIMEOUT_MS;
  const timeoutMs = Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, timeoutRaw));

  const headers = {};
  if (provider.requestHeaders && typeof provider.requestHeaders === "object") {
    for (const [k, v] of Object.entries(provider.requestHeaders)) {
      if (k && typeof v === "string" && k.toLowerCase() !== "content-type" && k.toLowerCase() !== "content-length") {
        headers[k] = v;
      }
    }
  }
  const hasAuthHeader = Object.keys(headers).some((k) => k.toLowerCase() === "authorization");
  if (!hasAuthHeader && typeof apiKey === "string" && apiKey.trim()) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }

  const extraParams = parseExtraRequestParams(provider.requestParams);
  const baseBody = {
    temperature,
    ...extraParams,
    model: provider.model,
    stream: false,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userMessage },
    ],
  };

  let res = await postJsonRequest(
    endpointUrl,
    headers,
    { ...baseBody, response_format: { type: "json_object" } },
    timeoutMs
  );

  // Some local OpenAI-compatible servers reject response_format: json_object with HTTP 400/422; retry cleanly without it.
  if ((res.statusCode === 400 || res.statusCode === 422) && !res.json?.choices) {
    res = await postJsonRequest(endpointUrl, headers, baseBody, timeoutMs);
  }

  if (res.statusCode === 401 || res.statusCode === 403) {
    const err = new Error(
      "Your AI provider requires an API key for direct AI calls. Set AI_API_KEY in Pockets Runtime variables and restart, or use a keyless local provider."
    );
    err.statusCode = 401;
    err.code = "AI_KEY_REQUIRED";
    throw err;
  }

  if (res.statusCode < 200 || res.statusCode >= 300) {
    const providerMsg =
      res.json?.error?.message ||
      (typeof res.json?.detail === "string" ? res.json.detail : null) ||
      `AI provider returned HTTP ${res.statusCode}`;
    const err = new Error(providerMsg);
    err.statusCode = 502;
    err.code = "AI_PROVIDER_ERROR";
    throw err;
  }

  const content = extractMessageContent(res.json);
  const parsed = extractJsonObject(content);
  if (!parsed) {
    const err = new Error("AI provider did not return valid JSON.");
    err.statusCode = 502;
    err.code = "AI_INVALID_JSON";
    throw err;
  }

  return parsed;
}

module.exports = {
  callProviderJson,
  extractJsonObject,
  parseExtraRequestParams,
  resolveChatCompletionsUrl,
  stripReasoningAndFences,
};
