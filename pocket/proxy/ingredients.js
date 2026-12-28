"use strict";

const crypto = require("node:crypto");

const CANDIDATE_PATTERN = /\band\b|&|\+|,.*,|\n/i;
const ALTERNATIVE_WORDS = new Set(["or", "/", "alternatively", "instead"]);
const ADDITIVE_WORDS = new Set(["and", "&", "+"]);
const SEPARATOR_WORDS = new Set(["and", "&", "+", ",", ";"]);
const SHARED_TRAILING_PREFIXES = /^[,;(\[\-–—]/;
const SHARED_PURPOSE_PATTERN =
  /^(?:to\s+(?:serve|taste|garnish|finish|top|drizzle)|for\s+(?:serving|garnish|garnishing|topping|drizzling)|optional\b)/i;
const LEADING_NUMBER_PATTERN = /^(?:\d+(?:[.,/]\d+)?|[¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞])/;

function isCompoundCandidate(text) {
  return typeof text === "string" && CANDIDATE_PATTERN.test(text);
}

function normalizeWord(word) {
  return String(word || "")
    .toLowerCase()
    .replace(/^['’"“”()[\]]+|['’"“”()[\]]+$/g, "");
}

function tokenizeText(text) {
  const tokens = [];
  const regex = /[A-Za-z0-9À-ÖØ-öø-ÿ¼½¾⅐-⅞]+(?:['’\-][A-Za-z0-9À-ÖØ-öø-ÿ]+)*|[^\sA-Za-z0-9À-ÖØ-öø-ÿ]/g;
  let match;
  while ((match = regex.exec(text)) !== null) {
    const raw = match[0];
    const isWord = /[A-Za-z0-9À-ÖØ-öø-ÿ¼½¾⅐-⅞]/.test(raw);
    tokens.push({
      text: raw,
      lower: isWord ? normalizeWord(raw) : raw.toLowerCase(),
      start: match.index,
      end: match.index + raw.length,
      isWord,
    });
  }
  return tokens;
}

function stemWord(word) {
  if (word.length <= 3) return word;
  if (word.endsWith("ies") && word.length > 4) return `${word.slice(0, -3)}y`;
  if (word.endsWith("es") && word.length > 4) return word.slice(0, -2);
  if (word.endsWith("ed") && word.length > 4) return word.slice(0, -2);
  if (word.endsWith("ing") && word.length > 5) return word.slice(0, -3);
  if (word.endsWith("s") && !word.endsWith("ss") && word.length > 3) return word.slice(0, -1);
  return word;
}

function wordsMatchFuzzily(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  if (stemWord(a) === stemWord(b)) return true;
  const minLen = Math.min(a.length, b.length);
  const maxLen = Math.max(a.length, b.length);
  if (minLen >= 3 && maxLen - minLen <= 2 && (a.startsWith(b) || b.startsWith(a))) {
    return true;
  }
  return false;
}

function candidateWordLists(foodEntry) {
  const rawNames = [];
  if (typeof foodEntry === "string") {
    rawNames.push(foodEntry);
  } else if (foodEntry && typeof foodEntry === "object") {
    if (foodEntry.name) rawNames.push(foodEntry.name);
    if (foodEntry.pluralName) rawNames.push(foodEntry.pluralName);
    if (Array.isArray(foodEntry.aliases)) {
      for (const alias of foodEntry.aliases) {
        if (alias && alias.name) rawNames.push(alias.name);
      }
    }
  }

  const seen = new Set();
  const lists = [];
  for (const name of rawNames) {
    const words = tokenizeText(String(name))
      .filter((t) => t.isWord)
      .map((t) => t.lower)
      .filter(Boolean);
    if (words.length === 0) continue;
    const key = words.join(" ");
    if (seen.has(key)) continue;
    seen.add(key);
    lists.push({ words, raw: String(name).trim() });
  }

  lists.sort((a, b) => b.words.length - a.words.length || b.raw.length - a.raw.length);
  return lists;
}

function findSequenceMatch(tokens, startIdx, candidateWords, fuzzy) {
  const wordIndices = [];
  for (let i = startIdx; i < tokens.length; i += 1) {
    if (tokens[i].isWord) wordIndices.push(i);
  }

  const len = candidateWords.length;
  if (len === 0 || wordIndices.length < len) return null;

  for (let w = 0; w <= wordIndices.length - len; w += 1) {
    let ok = true;
    for (let j = 0; j < len; j += 1) {
      const tokIdx = wordIndices[w + j];
      // Do not jump across a punctuation separator inside a single food match.
      if (j > 0) {
        const prevTokIdx = wordIndices[w + j - 1];
        for (let mid = prevTokIdx + 1; mid < tokIdx; mid += 1) {
          if (SEPARATOR_WORDS.has(tokens[mid].lower) || ALTERNATIVE_WORDS.has(tokens[mid].lower)) {
            ok = false;
            break;
          }
        }
        if (!ok) break;
      }
      const tokWord = tokens[tokIdx].lower;
      const candWord = candidateWords[j];
      if (fuzzy ? !wordsMatchFuzzily(tokWord, candWord) : tokWord !== candWord) {
        ok = false;
        break;
      }
    }
    if (ok) {
      const firstIdx = wordIndices[w];
      const lastIdx = wordIndices[w + len - 1];
      return {
        startTokenIdx: firstIdx,
        endTokenIdx: lastIdx,
        start: tokens[firstIdx].start,
        end: tokens[lastIdx].end,
        partial: false,
      };
    }
  }
  return null;
}

function locateFoodSpans(rawText, foodEntries) {
  const tokens = tokenizeText(rawText);
  const spans = [];
  let cursor = 0;

  for (let k = 0; k < foodEntries.length; k += 1) {
    const candidates = candidateWordLists(foodEntries[k]);
    if (candidates.length === 0) return null;

    let found = null;
    let matchedCandidate = null;

    // Pass 1: exact token sequence match
    for (const cand of candidates) {
      const m = findSequenceMatch(tokens, cursor, cand.words, false);
      if (m) {
        found = m;
        matchedCandidate = cand;
        break;
      }
    }

    // Pass 2: fuzzy/stem token sequence match (e.g. "sour cream" <-> "soured cream")
    if (!found) {
      for (const cand of candidates) {
        const m = findSequenceMatch(tokens, cursor, cand.words, true);
        if (m) {
          found = m;
          matchedCandidate = cand;
          break;
        }
      }
    }

    // Pass 3: partial match for multi-word candidates (e.g. DB "cheddar cheese" vs
    // text "cheddar", or shared-head "red pepper" vs "red and green pepper").
    if (!found) {
      for (const cand of candidates) {
        if (cand.words.length < 2) continue;
        for (let subLen = cand.words.length - 1; subLen >= 1 && !found; subLen -= 1) {
          for (let offset = 0; offset <= cand.words.length - subLen && !found; offset += 1) {
            const sub = cand.words.slice(offset, offset + subLen);
            const m = findSequenceMatch(tokens, cursor, sub, true);
            if (m) {
              found = { ...m, partial: true, matchedWords: sub };
              matchedCandidate = cand;
            }
          }
        }
        if (found) break;
      }
    }

    if (!found) return null;

    const rawSlice = rawText.slice(found.start, found.end).trim();
    spans.push({
      ...found,
      rawSlice,
      candidateRaw: matchedCandidate.raw,
      candidateWords: matchedCandidate.words,
    });
    cursor = found.endTokenIdx + 1;
  }

  return { tokens, spans };
}

function getFoodEntriesFromParsed(parsedIngredient, resolvedFoodsById) {
  const ing = parsedIngredient && parsedIngredient.ingredient ? parsedIngredient.ingredient : parsedIngredient;
  if (!ing || !ing.food || !Array.isArray(ing.substitutions) || ing.substitutions.length === 0) {
    return null;
  }

  const entries = [ing.food];
  for (const sub of ing.substitutions) {
    if (!sub || typeof sub !== "object") return null;
    if (sub.substituteFood && sub.substituteFood.name) {
      entries.push(sub.substituteFood);
    } else if (sub.substituteFoodId && resolvedFoodsById && resolvedFoodsById.has(sub.substituteFoodId)) {
      entries.push(resolvedFoodsById.get(sub.substituteFoodId));
    } else if (typeof sub.note === "string" && sub.note.trim()) {
      entries.push(sub.note.trim());
    } else {
      return null;
    }
  }

  return entries.length >= 2 ? entries : null;
}

function cleanGapFragment(text) {
  return String(text || "")
    .replace(/^[\s,;]+|[\s,;]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function formatTrailing(trailingRaw) {
  const trimmed = String(trailingRaw || "").trim();
  if (!trimmed) return { text: "", shared: false };

  const startsWithBreak = SHARED_TRAILING_PREFIXES.test(trimmed);
  const body = trimmed.replace(/^[,;\-–—]+\s*/, "").replace(/[,;]+\s*$/, "").trim();
  if (!body) return { text: "", shared: false };

  if (body.startsWith("(") || body.startsWith("[")) {
    return { text: ` ${body}`, shared: true };
  }

  if (startsWithBreak || SHARED_PURPOSE_PATTERN.test(body)) {
    return { text: `, ${body}`, shared: true };
  }

  return { text: ` ${body}`, shared: false };
}

function resolveDisplayFoodText(span, allSpans) {
  if (!span.partial) return span.rawSlice;

  // If this partial match shares a trailing head noun with a later span
  // (e.g. "red and green pepper" where span 0 matched "red" from "red pepper"
  // and span 1 ends with "pepper"), restore the full food name ("red pepper").
  const lastSpan = allSpans[allSpans.length - 1];
  const lastWords = tokenizeText(lastSpan.rawSlice)
    .filter((t) => t.isWord)
    .map((t) => t.lower);
  const tailWord = span.candidateWords[span.candidateWords.length - 1];
  if (
    lastSpan !== span &&
    tailWord &&
    lastWords.length > 0 &&
    wordsMatchFuzzily(lastWords[lastWords.length - 1], tailWord) &&
    !wordsMatchFuzzily(span.matchedWords[span.matchedWords.length - 1], tailWord)
  ) {
    return span.candidateRaw;
  }

  // Otherwise keep the original recipe wording (e.g. "cheddar" even if DB matched "cheddar cheese").
  return span.rawSlice;
}

function analyzeCompoundIngredient(rawText, parsedItem, resolvedFoodsById) {
  const ing = parsedItem && parsedItem.ingredient ? parsedItem.ingredient : parsedItem;
  if (typeof rawText !== "string" || !rawText.trim() || !ing) {
    return { kind: "none", canSplit: false, parts: null };
  }

  const foodEntries = getFoodEntriesFromParsed(parsedItem, resolvedFoodsById);
  if (!foodEntries) {
    return { kind: "none", canSplit: false, parts: null };
  }

  const located = locateFoodSpans(rawText, foodEntries);
  if (!located) {
    return { kind: "none", canSplit: false, parts: null };
  }

  const { tokens, spans } = located;

  let hasAlternative = false;
  let hasAdditive = false;
  let commaGapCount = 0;
  let hasInterleavedModifiers = false;

  for (let k = 1; k < spans.length; k += 1) {
    const gapTokens = tokens.slice(spans[k - 1].endTokenIdx + 1, spans[k].startTokenIdx);
    let gapHasComma = false;
    for (const tok of gapTokens) {
      if (ALTERNATIVE_WORDS.has(tok.lower)) {
        hasAlternative = true;
      }
      if (ADDITIVE_WORDS.has(tok.lower)) {
        hasAdditive = true;
      }
      if (tok.lower === "," || tok.lower === ";") {
        gapHasComma = true;
      }
      if (tok.isWord && !ADDITIVE_WORDS.has(tok.lower) && !ALTERNATIVE_WORDS.has(tok.lower)) {
        hasInterleavedModifiers = true;
      }
    }
    if (gapHasComma) commaGapCount += 1;
  }

  if (hasAlternative) {
    return { kind: "alternative", canSplit: false, parts: null };
  }

  const isAdditive = hasAdditive || (spans.length >= 3 && commaGapCount >= spans.length - 1);
  if (!isAdditive) {
    return { kind: "none", canSplit: false, parts: null };
  }

  const hasPrimaryAmount = Boolean(
    (typeof ing.quantity === "number" && ing.quantity > 0) || (ing.unit && ing.unit.name)
  );

  // Check if each substitution carries its own explicit leading number/quantity.
  const subsHaveOwnAmounts =
    hasPrimaryAmount &&
    ing.substitutions.every((sub, idx) => {
      const subText = typeof sub.note === "string" ? sub.note.trim() : "";
      if (LEADING_NUMBER_PATTERN.test(subText)) return true;
      // Also allow numeric amount sitting immediately before span[idx + 1] in the gap.
      const prevEnd = spans[idx].end;
      const curStart = spans[idx + 1].start;
      const gapStr = rawText.slice(prevEnd, curStart);
      const sepMatch = [...gapStr.matchAll(/(?:\band\b|[&+,;])/gi)];
      const afterSep = sepMatch.length
        ? gapStr.slice(sepMatch[sepMatch.length - 1].index + sepMatch[sepMatch.length - 1][0].length)
        : gapStr;
      return LEADING_NUMBER_PATTERN.test(afterSep.trim());
    });

  const combinedFoodName = rawText
    .slice(spans[0].start, spans[spans.length - 1].end)
    .replace(/\s+/g, " ")
    .trim();

  const canSplit = !hasPrimaryAmount || subsHaveOwnAmounts;
  if (!canSplit) {
    return {
      kind: "additive",
      canSplit: false,
      parts: null,
      hasInterleavedModifiers,
      combinedFoodName,
      spans,
    };
  }

  const n = spans.length;
  const prefixes = Array(n).fill("");
  const suffixes = Array(n).fill("");

  prefixes[0] = cleanGapFragment(rawText.slice(0, spans[0].start));

  for (let k = 1; k < n; k += 1) {
    const gapRaw = rawText.slice(spans[k - 1].end, spans[k].start);
    const sepMatches = [...gapRaw.matchAll(/(?:\band\b|[&+,;])/gi)];
    if (sepMatches.length > 0) {
      const last = sepMatches[sepMatches.length - 1];
      const beforeSep = gapRaw.slice(0, last.index);
      const afterSep = gapRaw.slice(last.index + last[0].length);
      suffixes[k - 1] = cleanGapFragment(beforeSep);
      prefixes[k] = cleanGapFragment(afterSep);
    } else {
      // No separator (e.g. BBC Good Food's "cooked rice grated cheddar"):
      // pre-nominal modifiers attach to the following food.
      prefixes[k] = cleanGapFragment(gapRaw);
    }
  }

  const trailing = formatTrailing(rawText.slice(spans[n - 1].end));
  const parts = [];
  for (let k = 0; k < n; k += 1) {
    const foodText = resolveDisplayFoodText(spans[k], spans);
    if (!foodText) {
      return {
        kind: "additive",
        canSplit: false,
        parts: null,
        hasInterleavedModifiers,
        combinedFoodName,
        spans,
      };
    }
    let line = [prefixes[k], foodText].filter(Boolean).join(" ");
    if (suffixes[k]) {
      line = `${line}, ${suffixes[k]}`;
    }
    if (trailing.text && (trailing.shared || k === n - 1)) {
      line = `${line}${trailing.text}`;
    }
    line = line.replace(/\s+/g, " ").trim();
    parts.push(line);
  }

  return {
    kind: "additive",
    canSplit: parts.length >= 2,
    parts: parts.length >= 2 ? parts : null,
    hasInterleavedModifiers,
    combinedFoodName,
    spans,
  };
}

function collectMissingSubstituteFoodIds(parsedItems) {
  const ids = new Set();
  for (const item of parsedItems) {
    const ing = item && item.ingredient ? item.ingredient : item;
    if (!ing || !Array.isArray(ing.substitutions)) continue;
    for (const sub of ing.substitutions) {
      if (sub && sub.substituteFoodId && (!sub.substituteFood || !sub.substituteFood.name)) {
        ids.add(sub.substituteFoodId);
      }
    }
  }
  return [...ids];
}

function sanitizeParsedIngredient(parsedItem, resolvedFoodsById) {
  if (!parsedItem || typeof parsedItem !== "object" || !parsedItem.ingredient) {
    return parsedItem;
  }

  const rawText = parsedItem.input || parsedItem.ingredient.originalText || "";
  if (!isCompoundCandidate(rawText)) return parsedItem;

  const analysis = analyzeCompoundIngredient(rawText, parsedItem, resolvedFoodsById);
  if (analysis.kind !== "additive") return parsedItem;

  const ing = parsedItem.ingredient;

  // If this is an unsplit multi-food line with interleaved modifiers (e.g.
  // "cooked rice grated cheddar and soured cream, to serve" parsed directly in
  // the editor without re-importing), keep the readable text intact as a note
  // instead of turning cheddar & soured cream into bogus rice substitutions.
  if (analysis.canSplit && analysis.hasInterleavedModifiers) {
    return {
      ...parsedItem,
      confidence: {
        average: 0,
        quantity: 0,
        unit: 0,
        food: 0,
        comment: 1,
      },
      ingredient: {
        ...ing,
        quantity: 0,
        unit: null,
        food: null,
        note: rawText,
        display: rawText,
        originalText: rawText,
        substitutions: [],
      },
    };
  }

  // Shared-quantity additive line (e.g. "200g strawberries and blueberries"):
  // clear bogus substitutions and keep the combined food phrase.
  if (analysis.combinedFoodName) {
    return {
      ...parsedItem,
      ingredient: {
        ...ing,
        food: { name: analysis.combinedFoodName },
        substitutions: [],
      },
    };
  }

  return parsedItem;
}

async function expandRecipeIngredients(recipeIngredients, { parseIngredients, getFoodById }) {
  if (!Array.isArray(recipeIngredients) || recipeIngredients.length === 0) {
    return { changed: false, ingredients: recipeIngredients };
  }

  const candidateIndices = [];
  const candidateTexts = [];

  for (let i = 0; i < recipeIngredients.length; i += 1) {
    const item = recipeIngredients[i];
    if (!item || typeof item !== "object") continue;
    const rawText = String(item.originalText || item.note || item.display || "").trim();
    if (!rawText || !isCompoundCandidate(rawText)) continue;
    candidateIndices.push(i);
    candidateTexts.push(rawText);
  }

  if (candidateIndices.length === 0) {
    return { changed: false, ingredients: recipeIngredients };
  }

  // First handle multiline entries cleanly; only invoke Mealie's parser for
  // single-line additive candidates.
  const singleLineCandidates = [];
  for (let c = 0; c < candidateIndices.length; c += 1) {
    const idx = candidateIndices[c];
    const rawText = candidateTexts[c];
    const lines = rawText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (lines.length === 1) {
      singleLineCandidates.push({ idx, rawText: lines[0] });
    } else {
      for (const line of lines) {
        if (isCompoundCandidate(line)) {
          singleLineCandidates.push({ idx, rawText: line, fromMultiline: true });
        }
      }
    }
  }

  const parsedByText = new Map();
  const resolvedFoodsById = new Map();

  if (singleLineCandidates.length > 0 && typeof parseIngredients === "function") {
    const uniqueTexts = [...new Set(singleLineCandidates.map((c) => c.rawText))];
    const parsedList = await parseIngredients(uniqueTexts);
    if (Array.isArray(parsedList) && parsedList.length === uniqueTexts.length) {
      const missingIds = collectMissingSubstituteFoodIds(parsedList);
      if (missingIds.length > 0 && typeof getFoodById === "function") {
        await Promise.all(
          missingIds.map(async (id) => {
            try {
              const food = await getFoodById(id);
              if (food && food.name) resolvedFoodsById.set(id, food);
            } catch {
              // Ignore lookup failure; fallback will skip splitting this item.
            }
          })
        );
      }
      for (let i = 0; i < uniqueTexts.length; i += 1) {
        parsedByText.set(uniqueTexts[i], parsedList[i]);
      }
    }
  }

  const splitMap = new Map();
  let changed = false;

  for (let c = 0; c < candidateIndices.length; c += 1) {
    const idx = candidateIndices[c];
    const rawText = candidateTexts[c];
    const lines = rawText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);

    const expandedLines = [];
    for (const line of lines) {
      const parsedItem = parsedByText.get(line);
      if (parsedItem) {
        const analysis = analyzeCompoundIngredient(line, parsedItem, resolvedFoodsById);
        if (analysis.kind === "additive" && analysis.canSplit && analysis.parts) {
          expandedLines.push(...analysis.parts);
          continue;
        }
      }
      expandedLines.push(line);
    }

    if (expandedLines.length > 1) {
      splitMap.set(idx, expandedLines);
      changed = true;
    }
  }

  if (!changed) {
    return { changed: false, ingredients: recipeIngredients };
  }

  // If any split ingredient was already parsed (has food or unit), re-parse its
  // expanded lines so the recipe stays consistently structured.
  const reparseTexts = [];
  for (const [idx, parts] of splitMap.entries()) {
    const orig = recipeIngredients[idx];
    if (orig && (orig.food || orig.unit)) {
      reparseTexts.push(...parts);
    }
  }

  const reparsedByText = new Map();
  if (reparseTexts.length > 0 && typeof parseIngredients === "function") {
    const uniqueReparse = [...new Set(reparseTexts)];
    const reparsedList = await parseIngredients(uniqueReparse);
    if (Array.isArray(reparsedList) && reparsedList.length === uniqueReparse.length) {
      for (let i = 0; i < uniqueReparse.length; i += 1) {
        reparsedByText.set(uniqueReparse[i], reparsedList[i]);
      }
    }
  }

  const out = [];
  for (let i = 0; i < recipeIngredients.length; i += 1) {
    const orig = recipeIngredients[i];
    const parts = splitMap.get(i);
    if (!parts) {
      out.push(orig);
      continue;
    }

    const wasParsed = Boolean(orig && (orig.food || orig.unit));
    for (let p = 0; p < parts.length; p += 1) {
      const partText = parts[p];
      const title = p === 0 ? orig.title ?? null : null;
      const referenceId = p === 0 && orig.referenceId ? orig.referenceId : crypto.randomUUID();

      if (wasParsed && reparsedByText.has(partText) && reparsedByText.get(partText)?.ingredient) {
        const reparsedIng = reparsedByText.get(partText).ingredient;
        out.push({
          ...reparsedIng,
          title,
          originalText: partText,
          referenceId,
        });
      } else {
        out.push({
          ...orig,
          quantity: orig.quantity ?? 1,
          unit: null,
          food: null,
          note: partText,
          display: partText,
          originalText: partText,
          substitutions: [],
          title,
          referenceId,
        });
      }
    }
  }

  return { changed: true, ingredients: out };
}

module.exports = {
  analyzeCompoundIngredient,
  collectMissingSubstituteFoodIds,
  expandRecipeIngredients,
  isCompoundCandidate,
  locateFoodSpans,
  sanitizeParsedIngredient,
};
