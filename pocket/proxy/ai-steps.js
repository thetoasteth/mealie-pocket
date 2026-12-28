"use strict";

const crypto = require("node:crypto");
const { getIngredientLabel } = require("./enrich");

const CLARIFY_SYSTEM_PROMPT = [
  "You are a practical, experienced culinary assistant helping write accurate step-by-step instructions for a recipe that has no instructions yet.",
  "Inspect the recipe's title, description, and numbered ingredients. Identify ONLY the genuine method ambiguities that would change how the cook actually makes it (for example: whether some ingredients are juiced first vs. blended whole, which appliance or cooking method is used, soaking or pre-cooking steps, order of assembly, or serving style).",
  "",
  "Return ONLY a JSON object with this exact shape:",
  "{",
  '  "needsQuestions": true,',
  '  "intro": "Short 1-sentence reason for asking.",',
  '  "questions": [',
  "    {",
  '      "id": "q1",',
  '      "question": "Clear, concise question for the cook",',
  '      "hint": "Optional brief helper hint (or empty string)",',
  '      "multiSelect": false,',
  '      "options": ["Short option 1", "Short option 2", "Short option 3"]',
  "    }",
  "  ]",
  "}",
  "",
  "Rules:",
  "- Ask between 0 and 4 short, high-impact questions. Do NOT ask obvious fluff or things already stated in the ingredients.",
  "- If the method is completely straightforward with no real ambiguity, set needsQuestions to false and questions to [].",
  "- Keep option labels short and tap-friendly (2 to 6 words each). The UI automatically offers a custom text box under each question, so do not include an 'Other' option.",
  "- When a question asks which specific ingredients get a particular treatment (like juicing vs. blending, or garnishing vs. cooking), set multiSelect to true and list the relevant ingredient names as options.",
  "- Match the language of the recipe.",
].join("\n");

const GENERATE_STEPS_SYSTEM_PROMPT = [
  "You are a practical culinary assistant writing clear, authentic step-by-step cooking instructions for a recipe.",
  "The user message contains the recipe title, description, numbered ingredients (1-based), notes, and any method answers or instructions provided by the cook.",
  "",
  "Return ONLY a JSON object with this exact shape:",
  "{",
  '  "steps": [',
  "    {",
  '      "text": "Clear, natural instruction step prose.",',
  '      "ingredients": [1, 2],',
  '      "durationSeconds": 60',
  "    }",
  "  ]",
  "}",
  "",
  "Rules:",
  "- Follow every answer and preference supplied by the cook faithfully. Never contradict their method.",
  "- Write concise, natural, practical steps in chronological order (typically 2 to 8 steps depending on the recipe).",
  "- Do not invent extra ingredients that are not in the ingredient list (except basic water/ice only if explicitly needed or mentioned by the cook).",
  "- Do not prefix step text with numbers like '1.' or 'Step 1:'.",
  "- For each step, set `ingredients` to the 1-based numbers of the ingredients actually used in that step.",
  "- Set `durationSeconds` to an integer number of seconds ONLY when the step includes a clear duration/timer (use the lower bound for ranges like '10-12 mins' -> 600); otherwise set `durationSeconds` to null.",
  "- Match the language of the recipe.",
].join("\n");

function singleLine(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .trim();
}

function buildRecipePromptContext(recipe) {
  const parts = [];
  const name = singleLine(recipe?.name || "");
  if (name) parts.push(`Recipe: ${name}`);

  const desc = singleLine(recipe?.description || "");
  if (desc) parts.push(`Description: ${desc}`);

  if (recipe?.recipeYield) {
    parts.push(`Yield: ${singleLine(recipe.recipeYield)}`);
  } else if (typeof recipe?.recipeServings === "number" && recipe.recipeServings > 0) {
    parts.push(`Servings: ${recipe.recipeServings}`);
  }

  const ingredients = Array.isArray(recipe?.recipeIngredient) ? recipe.recipeIngredient : [];
  if (ingredients.length > 0) {
    const lines = [];
    for (let i = 0; i < ingredients.length; i += 1) {
      const ing = ingredients[i];
      if (ing?.title) lines.push(`[${singleLine(ing.title)}]`);
      const label = getIngredientLabel(ing);
      if (label) lines.push(`${i + 1}. ${label}`);
    }
    if (lines.length > 0) {
      parts.push(`Ingredients:\n${lines.join("\n")}`);
    }
  }

  const notes = Array.isArray(recipe?.notes) ? recipe.notes : [];
  if (notes.length > 0) {
    const noteLines = notes
      .map((n) => singleLine(n?.title ? `${n.title}: ${n.text || ""}` : n?.text || ""))
      .filter(Boolean);
    if (noteLines.length > 0) {
      parts.push(`Notes:\n${noteLines.join("\n")}`);
    }
  }

  return parts.join("\n\n");
}

function buildGenerateStepsUserMessage(recipe, { answers = [], extraNotes = "" } = {}) {
  const sections = [buildRecipePromptContext(recipe)];
  const answerLines = [];
  for (const ans of Array.isArray(answers) ? answers : []) {
    if (!ans || typeof ans !== "object") continue;
    const q = singleLine(ans.question || "");
    const selected = Array.isArray(ans.selectedOptions)
      ? ans.selectedOptions.map(singleLine).filter(Boolean)
      : [];
    const custom = singleLine(ans.customText || "");
    const combined = [...selected, ...(custom ? [custom] : [])].join("; ");
    if (!combined) continue;
    answerLines.push(q ? `- ${q}\n  Answer: ${combined}` : `- ${combined}`);
  }
  const extra = singleLine(extraNotes || "");
  if (extra) {
    answerLines.push(`- Additional cook notes: ${extra}`);
  }

  if (answerLines.length > 0) {
    sections.push(`Cook's method answers:\n${answerLines.join("\n")}`);
  } else {
    sections.push(
      "Cook's method answers:\nNo specific preferences given — use the most standard, practical preparation method for these ingredients."
    );
  }

  return sections.filter(Boolean).join("\n\n");
}

function normalizeClarifyingQuestions(rawJson) {
  const rawQuestions = Array.isArray(rawJson?.questions) ? rawJson.questions : [];
  const questions = [];
  for (let i = 0; i < rawQuestions.length && questions.length < 4; i += 1) {
    const q = rawQuestions[i];
    if (!q || typeof q !== "object") continue;
    const text = singleLine(q.question || q.text || "");
    if (!text) continue;
    const rawOpts = Array.isArray(q.options) ? q.options : [];
    const seen = new Set();
    const options = [];
    for (const opt of rawOpts) {
      const label = singleLine(opt);
      if (!label) continue;
      const key = label.toLowerCase();
      if (key === "other" || seen.has(key)) continue;
      seen.add(key);
      options.push(label);
      if (options.length >= 10) break;
    }
    questions.push({
      id: singleLine(q.id) || `q${questions.length + 1}`,
      question: text,
      hint: singleLine(q.hint || ""),
      multiSelect: Boolean(q.multiSelect),
      options,
    });
  }

  const needsQuestions = questions.length > 0 && rawJson?.needsQuestions !== false;
  return {
    needsQuestions,
    intro: singleLine(rawJson?.intro || ""),
    questions: needsQuestions ? questions : [],
  };
}

function normalizeGeneratedSteps(rawJson, recipeIngredients) {
  const rawSteps = Array.isArray(rawJson?.steps) ? rawJson.steps : [];
  const ingredients = Array.isArray(recipeIngredients) ? recipeIngredients : [];
  const steps = [];

  for (const item of rawSteps) {
    if (!item || typeof item !== "object") continue;
    let text = singleLine(item.text || item.instruction || "");
    if (!text) continue;
    text = text.replace(/^(?:step\s+\d+\s*[:.)\-]\s*|\d+\s*[.)]\s+)/i, "").trim();
    if (!text) continue;

    const rawNums = Array.isArray(item.ingredients) ? item.ingredients : [];
    const ingredientIndices = [];
    const seenIdx = new Set();
    for (const num of rawNums) {
      const n = Number(num);
      if (Number.isInteger(n) && n >= 1 && n <= ingredients.length && !seenIdx.has(n - 1)) {
        seenIdx.add(n - 1);
        ingredientIndices.push(n - 1);
      }
    }

    const rawDur = Number(item.durationSeconds);
    const durationSeconds =
      Number.isFinite(rawDur) && rawDur >= 1 && rawDur <= 86400 * 7 ? Math.round(rawDur) : null;

    steps.push({
      id: crypto.randomUUID(),
      text,
      ingredientIndices,
      durationSeconds,
    });
  }

  return steps;
}

module.exports = {
  CLARIFY_SYSTEM_PROMPT,
  GENERATE_STEPS_SYSTEM_PROMPT,
  buildGenerateStepsUserMessage,
  buildRecipePromptContext,
  normalizeClarifyingQuestions,
  normalizeGeneratedSteps,
};
