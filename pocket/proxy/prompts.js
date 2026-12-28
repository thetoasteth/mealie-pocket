"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const PROMPT_STATE_FILENAME = "ai-prompts-state.json";
const POCKET_PROMPTS_VERSION = 1;

const POCKET_PROMPT_PRESETS = [
  {
    name: "recipes.enrich-instructions",
    label: "Enrich instructions",
    mode: "append",
    content: [
      "Pockets Edition rules:",
      "- NEVER copy a full instruction sentence or paragraph into the heading/summary field.",
      '- Leave heading/summary and text completely empty unless the original step literally begins with a short title (at most 8 words) followed by a colon or dash (for example "Make the sauce: ...").',
      '- Focus on accurate ingredient linking and explicit step durations (using the lower bound for ranges like "10-12 mins" -> 10 minutes).',
    ].join("\n"),
  },
  {
    name: "recipes.resolve-organizers",
    label: "Tags & categories",
    mode: "override",
    content: [
      "You assign concise tags, categories, and tools to a recipe so it is easy to filter and browse in the user's collection.",
      "",
      "The user message contains the recipe (name, description, ingredients, and any instruction steps). You may also be given the tags, categories, and tools that already exist in the user's collection.",
      "",
      "Rules:",
      "- Strongly prefer matching names that already exist in the user's collection, using their exact spelling and capitalization.",
      "- You may infer clear, high-confidence categories (course, meal, or recipe type such as Breakfast, Lunch, Dinner, Dessert, Drinks, Smoothie, Side Dish, Snack) and helpful tags (such as dietary traits like Vegetarian or Vegan when clearly true from the ingredients, cuisine, or style like Quick or Healthy) from the recipe's name, description, ingredients, and steps — even when the recipe has no instruction steps.",
      "- Keep organizers concise and selective: typically 1-2 categories and 2-5 high-value tags. Do not pad with generic or redundant tags.",
      "- Only assign a tool when the recipe clearly requires it (either explicitly named or unmistakable, such as a blender for a smoothie).",
      "- Never repeat the same name across tags, categories, and tools.",
    ].join("\n"),
  },
  {
    name: "recipes.parse-recipe-ingredients",
    label: "Parse ingredients",
    mode: "append",
    content: [
      "Pockets Edition rules:",
      '- Never record additive "and" ingredients (such as "salt and pepper" or "strawberries and blueberries") as substitutes. Only use substitutes for genuine alternatives joined by "or" or "/".',
      "- Keep food names clean and natural, placing preparation or state details (like finely chopped, frozen, drained) in the note field when appropriate.",
    ].join("\n"),
  },
];

function normalizePromptText(text) {
  return String(text || "")
    .replace(/\r\n/g, "\n")
    .trim();
}

function inspectPromptStatus(promptsPayload) {
  const list = Array.isArray(promptsPayload?.prompts) ? promptsPayload.prompts : [];
  const byName = new Map();
  for (const item of list) {
    if (item && typeof item.name === "string") {
      byName.set(item.name, item);
    }
  }

  let matchedPockets = 0;
  let stockCount = 0;
  let customCount = 0;

  for (const preset of POCKET_PROMPT_PRESETS) {
    const current = byName.get(preset.name);
    if (!current || !current.mode) {
      stockCount += 1;
      continue;
    }
    if (
      current.mode === preset.mode &&
      normalizePromptText(current.content) === normalizePromptText(preset.content)
    ) {
      matchedPockets += 1;
    } else {
      customCount += 1;
    }
  }

  const total = POCKET_PROMPT_PRESETS.length;
  let state = "custom";
  if (matchedPockets === total) state = "pockets";
  else if (stockCount === total) state = "stock";
  else if (matchedPockets > 0 && customCount === 0) state = "partial";

  return {
    state,
    matchedPockets,
    stockCount,
    customCount,
    total,
  };
}

function createPromptStateStore({ dataDir } = {}) {
  const resolvedDir = typeof dataDir === "string" && dataDir.trim() ? dataDir.trim() : null;
  const filePath = resolvedDir ? path.join(resolvedDir, PROMPT_STATE_FILENAME) : null;
  let groups = {};
  let loaded = false;

  function load() {
    if (loaded) return;
    loaded = true;
    if (!filePath) return;
    try {
      if (!fs.existsSync(filePath)) return;
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
      if (parsed && parsed.groups && typeof parsed.groups === "object") {
        groups = parsed.groups;
      }
    } catch {
      groups = {};
    }
  }

  function persist() {
    if (!filePath || !resolvedDir) return;
    try {
      fs.mkdirSync(resolvedDir, { recursive: true });
      const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
      fs.writeFileSync(
        tmpPath,
        JSON.stringify({ version: 1, groups }, null, 2),
        "utf8"
      );
      fs.renameSync(tmpPath, filePath);
    } catch {
      // Keep running in memory if disk persistence is unavailable.
    }
  }

  function getGroupState(groupId) {
    load();
    const key = groupId || "default";
    return groups[key] || { seededVersion: 0, optedOut: false };
  }

  function setGroupState(groupId, patch) {
    load();
    const key = groupId || "default";
    groups[key] = {
      ...getGroupState(key),
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    persist();
    return groups[key];
  }

  return {
    getGroupState,
    setGroupState,
  };
}

module.exports = {
  POCKET_PROMPTS_VERSION,
  POCKET_PROMPT_PRESETS,
  PROMPT_STATE_FILENAME,
  createPromptStateStore,
  inspectPromptStatus,
};
