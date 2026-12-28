"use strict";

const crypto = require("node:crypto");

const TEMP_NAME_PREFIX = "__pocket_enrich_tmp_";

function singleLine(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeMatchKey(text) {
  return singleLine(text).toLowerCase();
}

function truncateText(text, maxLen = 110) {
  const clean = singleLine(text);
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function formatDurationSeconds(seconds) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }
  const total = Math.round(seconds);
  if (total < 60) return `${total}s`;
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const parts = [];
  if (hours > 0) parts.push(`${hours}h`);
  if (mins > 0) parts.push(`${mins}m`);
  if (secs > 0 && hours === 0) parts.push(`${secs}s`);
  return parts.join(" ") || `${total}s`;
}

function getIngredientLabel(ing) {
  if (!ing || typeof ing !== "object") return "";
  const raw = ing.display || ing.originalText || ing.note || (ing.food && ing.food.name) || "";
  return singleLine(raw);
}

function isUnparsedIngredient(ing) {
  if (!ing || typeof ing !== "object") return false;
  if (ing.food && ing.food.name) return false;
  if (ing.unit && ing.unit.name) return false;
  return Boolean(getIngredientLabel(ing));
}

function collectUnparsedIngredients(recipe) {
  const list = Array.isArray(recipe?.recipeIngredient) ? recipe.recipeIngredient : [];
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    if (isUnparsedIngredient(list[i])) {
      out.push({ index: i, text: getIngredientLabel(list[i]), ingredient: list[i] });
    }
  }
  return out;
}

function formatParsedIngredientPreview(parsedIng) {
  if (!parsedIng || typeof parsedIng !== "object") return "";
  const parts = [];
  if (typeof parsedIng.quantity === "number" && parsedIng.quantity > 0) {
    parts.push(String(parsedIng.quantity));
  }
  if (parsedIng.unit && parsedIng.unit.name) {
    parts.push(singleLine(parsedIng.unit.name));
  }
  if (parsedIng.food && parsedIng.food.name) {
    parts.push(singleLine(parsedIng.food.name));
  }
  const note = singleLine(parsedIng.note || "");
  if (note) parts.push(`(${note})`);
  return parts.join(" · ");
}

function buildSchemaOrgForEnrichment(recipe, tempName) {
  const safeName =
    tempName ||
    singleLine(recipe?.name || "") ||
    `${TEMP_NAME_PREFIX}${crypto.randomBytes(6).toString("hex")}`;
  const ingredients = Array.isArray(recipe?.recipeIngredient) ? recipe.recipeIngredient : [];
  const instructions = Array.isArray(recipe?.recipeInstructions) ? recipe.recipeInstructions : [];

  const schemaObj = {
    "@context": "https://schema.org",
    "@type": "Recipe",
    name: safeName,
    description: singleLine(recipe?.description || ""),
    recipeIngredient: ingredients.map((ing, idx) => getIngredientLabel(ing) || `Ingredient ${idx + 1}`),
    recipeInstructions: instructions.map((step, idx) => ({
      "@type": "HowToStep",
      text: singleLine(step?.text) || `Step ${idx + 1}`,
    })),
  };

  if (recipe?.recipeYield) {
    schemaObj.recipeYield = String(recipe.recipeYield);
  } else if (typeof recipe?.recipeServings === "number" && recipe.recipeServings > 0) {
    schemaObj.recipeYield = String(recipe.recipeServings);
  }

  return schemaObj;
}

function buildReferenceIdMap(origIngredients, tempIngredients) {
  const refMap = new Map();
  if (origIngredients.length === tempIngredients.length) {
    for (let i = 0; i < tempIngredients.length; i += 1) {
      const tempId = tempIngredients[i]?.referenceId;
      const origId = origIngredients[i]?.referenceId;
      if (tempId && origId) {
        refMap.set(tempId, origId);
      }
    }
    return refMap;
  }

  // Fallback: match by normalized ingredient label if Mealie altered list length.
  const unusedByKey = new Map();
  for (const ing of origIngredients) {
    if (!ing?.referenceId) continue;
    const key = normalizeMatchKey(getIngredientLabel(ing));
    if (!key) continue;
    if (!unusedByKey.has(key)) unusedByKey.set(key, []);
    unusedByKey.get(key).push(ing.referenceId);
  }

  for (const tempIng of tempIngredients) {
    const tempId = tempIng?.referenceId;
    if (!tempId) continue;
    const key = normalizeMatchKey(getIngredientLabel(tempIng));
    const bucket = key ? unusedByKey.get(key) : null;
    if (bucket && bucket.length > 0) {
      refMap.set(tempId, bucket.shift());
    }
  }

  return refMap;
}

function matchTempStep(origStep, index, origLen, tempSteps) {
  if (tempSteps.length === origLen) {
    return tempSteps[index] || null;
  }
  const origKey = normalizeMatchKey(origStep?.text);
  if (!origKey) return null;
  return (
    tempSteps.find((s) => {
      const candidate = normalizeMatchKey(s?.text);
      return candidate === origKey || (candidate && origKey.endsWith(candidate));
    }) || null
  );
}

function isDuplicateStepSummary(step) {
  const sum = singleLine(step?.summary || "");
  const text = singleLine(step?.text || "");
  if (!sum || !text) return false;
  const sumKey = sum.toLowerCase();
  const textKey = text.toLowerCase();
  if (sumKey === textKey) return true;
  if (sum.length > 80 && textKey.startsWith(sumKey.slice(0, 60))) return true;
  return false;
}

function isValidExtractedHeading(origText, candidateSummary, candidateText) {
  const orig = singleLine(origText || "");
  const sum = singleLine(candidateSummary || "");
  const body = singleLine(candidateText || "");
  if (!orig || !sum || !body) return false;
  if (sum.length > 80) return false;
  const wordCount = sum.split(/\s+/).filter(Boolean).length;
  if (wordCount > 10) return false;
  if (sum.toLowerCase() === orig.toLowerCase() || sum.toLowerCase() === body.toLowerCase()) {
    return false;
  }
  if (body.length >= orig.length) return false;
  if (!orig.toLowerCase().startsWith(sum.toLowerCase())) return false;
  const remainder = orig.slice(sum.length);
  const match = /^\s*[:\-–—.]\s+([\s\S]+)$/.exec(remainder);
  if (!match) return false;
  return singleLine(match[1]).toLowerCase() === body.toLowerCase();
}

function sanitizeStepSummaries(recipeInstructions) {
  if (!Array.isArray(recipeInstructions) || recipeInstructions.length === 0) {
    return { changed: false, instructions: recipeInstructions };
  }
  let changed = false;
  const next = recipeInstructions.map((step) => {
    if (isDuplicateStepSummary(step)) {
      changed = true;
      return { ...step, summary: "" };
    }
    return step;
  });
  return { changed, instructions: next };
}

function formatSummaryLine(stats, { tense = "future" } = {}) {
  const parts = [];
  const linkVerb = tense === "past" ? "Linked" : "Link";
  const addVerb = tense === "past" ? "Added" : "Add";
  const removeVerb = tense === "past" ? "Removed" : "Remove";

  if (stats.stepsGenerated > 0) {
    const stepVerb = tense === "past" ? "Added" : "Add";
    const stepWord = stats.stepsGenerated === 1 ? "instruction step" : "instruction steps";
    parts.push(`${stepVerb} ${stats.stepsGenerated} ${stepWord}`);
  }
  if (stats.ingredientsLinked > 0) {
    const ingWord = stats.ingredientsLinked === 1 ? "ingredient" : "ingredients";
    const stepWord = stats.stepsWithNewLinks === 1 ? "step" : "steps";
    parts.push(`${linkVerb} ${stats.ingredientsLinked} ${ingWord} across ${stats.stepsWithNewLinks} ${stepWord}`);
  }
  if (stats.durationsAdded > 0) {
    const timerWord = stats.durationsAdded === 1 ? "step timer" : "step timers";
    parts.push(`${addVerb} ${stats.durationsAdded} ${timerWord}`);
  }
  if (stats.summariesAdded > 0) {
    const headingWord = stats.summariesAdded === 1 ? "step heading" : "step headings";
    parts.push(`${addVerb} ${stats.summariesAdded} ${headingWord}`);
  }
  if (stats.duplicateSummariesCleared > 0) {
    const dupWord = stats.duplicateSummariesCleared === 1 ? "duplicate step title" : "duplicate step titles";
    parts.push(`${removeVerb} ${stats.duplicateSummariesCleared} ${dupWord}`);
  }
  if (stats.ingredientsParsed > 0) {
    const parseVerb = tense === "past" ? "Parsed" : "Parse";
    const ingWord = stats.ingredientsParsed === 1 ? "ingredient" : "ingredients";
    parts.push(`${parseVerb} ${stats.ingredientsParsed} ${ingWord}`);
  }
  if (stats.tagsAdded > 0) {
    const tagWord = stats.tagsAdded === 1 ? "tag" : "tags";
    parts.push(`${addVerb} ${stats.tagsAdded} ${tagWord}`);
  }
  if (stats.categoriesAdded > 0) {
    const catWord = stats.categoriesAdded === 1 ? "category" : "categories";
    parts.push(`${addVerb} ${stats.categoriesAdded} ${catWord}`);
  }

  if (parts.length === 0) {
    return "No new enrichments found — recipe is already up to date";
  }
  return parts.join(" · ");
}

function computeEnrichmentPlan(originalRecipe, enrichedRecipe, options = {}) {
  const rawOrigIngredients = Array.isArray(originalRecipe?.recipeIngredient)
    ? originalRecipe.recipeIngredient
    : [];
  const origInstructions = Array.isArray(originalRecipe?.recipeInstructions)
    ? originalRecipe.recipeInstructions
    : [];
  const tempIngredients = Array.isArray(enrichedRecipe?.recipeIngredient)
    ? enrichedRecipe.recipeIngredient
    : [];
  const tempInstructions = Array.isArray(enrichedRecipe?.recipeInstructions)
    ? enrichedRecipe.recipeInstructions
    : [];

  let ingredientsNeedPatch = false;
  const origIngredients = rawOrigIngredients.map((ing) => {
    if (ing && ing.referenceId) return ing;
    ingredientsNeedPatch = true;
    return {
      ...ing,
      referenceId: crypto.randomUUID(),
    };
  });

  const labelByRefId = new Map();
  for (const ing of origIngredients) {
    if (ing?.referenceId) {
      labelByRefId.set(ing.referenceId, getIngredientLabel(ing));
    }
  }

  const refMap = buildReferenceIdMap(origIngredients, tempIngredients);

  const stepProposals = [];
  let ingredientsLinked = 0;
  let stepsWithNewLinks = 0;
  let durationsAdded = 0;
  let summariesAdded = 0;
  let duplicateSummariesCleared = 0;

  for (let i = 0; i < origInstructions.length; i += 1) {
    const origStep = origInstructions[i] || {};
    const tempStep = matchTempStep(origStep, i, origInstructions.length, tempInstructions);
    const hasDuplicateSummary = isDuplicateStepSummary(origStep);
    if (!tempStep && !hasDuplicateSummary) continue;

    const existingRefIds = new Set(
      (Array.isArray(origStep.ingredientReferences) ? origStep.ingredientReferences : [])
        .map((r) => r?.referenceId)
        .filter(Boolean)
    );

    const addedRefIds = [];
    const seenAdded = new Set();
    const tempRefs = Array.isArray(tempStep?.ingredientReferences) ? tempStep.ingredientReferences : [];
    for (const ref of tempRefs) {
      const mapped = ref?.referenceId ? refMap.get(ref.referenceId) : null;
      if (mapped && !existingRefIds.has(mapped) && !seenAdded.has(mapped)) {
        seenAdded.add(mapped);
        addedRefIds.push(mapped);
      }
    }

    const addedIngredients = addedRefIds.map((id) => ({
      referenceId: id,
      label: labelByRefId.get(id) || "Ingredient",
    }));

    const origDuration =
      typeof origStep.durationSeconds === "number" && origStep.durationSeconds > 0
        ? origStep.durationSeconds
        : null;
    const tempDuration =
      typeof tempStep?.durationSeconds === "number" && tempStep.durationSeconds > 0
        ? tempStep.durationSeconds
        : null;
    const proposedDuration = origDuration === null && tempDuration !== null ? tempDuration : null;

    const origSummary = singleLine(origStep.summary || "");
    const tempSummary = singleLine(tempStep?.summary || "");
    const tempText = singleLine(tempStep?.text || "");
    const validHeading =
      !origSummary && isValidExtractedHeading(origStep.text || "", tempSummary, tempText);
    const proposedSummary = validHeading ? tempSummary : null;
    const proposedText = validHeading ? tempText : null;
    const clearDuplicateSummary = hasDuplicateSummary;

    if (
      addedIngredients.length === 0 &&
      proposedDuration === null &&
      proposedSummary === null &&
      !clearDuplicateSummary
    ) {
      continue;
    }

    if (addedIngredients.length > 0) {
      ingredientsLinked += addedIngredients.length;
      stepsWithNewLinks += 1;
    }
    if (proposedDuration !== null) durationsAdded += 1;
    if (proposedSummary !== null) summariesAdded += 1;
    if (clearDuplicateSummary) duplicateSummariesCleared += 1;

    stepProposals.push({
      stepIndex: i,
      stepNumber: i + 1,
      textSnippet: truncateText(origStep.text || "", 120),
      addedIngredients,
      durationBefore: origDuration,
      durationAfter: proposedDuration,
      durationAfterLabel: proposedDuration ? formatDurationSeconds(proposedDuration) : null,
      summaryBefore: origSummary || null,
      summaryAfter: proposedSummary,
      clearDuplicateSummary,
      textBefore: proposedText ? singleLine(origStep.text || "") : null,
      textAfter: proposedText,
    });
  }

  // Optional tags & categories (merge only new ones, never drop existing)
  const existingTagKeys = new Set(
    (Array.isArray(originalRecipe?.tags) ? originalRecipe.tags : [])
      .flatMap((t) => [normalizeMatchKey(t?.slug), normalizeMatchKey(t?.name)])
      .filter(Boolean)
  );
  const addedTags = [];
  if (options.includeTags && Array.isArray(enrichedRecipe?.tags)) {
    for (const tag of enrichedRecipe.tags) {
      const nameKey = normalizeMatchKey(tag?.name);
      const slugKey = normalizeMatchKey(tag?.slug);
      if (!nameKey && !slugKey) continue;
      if (existingTagKeys.has(nameKey) || (slugKey && existingTagKeys.has(slugKey))) continue;
      if (nameKey) existingTagKeys.add(nameKey);
      if (slugKey) existingTagKeys.add(slugKey);
      addedTags.push(tag);
    }
  }

  const existingCatKeys = new Set(
    (Array.isArray(originalRecipe?.recipeCategory) ? originalRecipe.recipeCategory : [])
      .flatMap((c) => [normalizeMatchKey(c?.slug), normalizeMatchKey(c?.name)])
      .filter(Boolean)
  );
  const addedCategories = [];
  if (options.includeCategories && Array.isArray(enrichedRecipe?.recipeCategory)) {
    for (const cat of enrichedRecipe.recipeCategory) {
      const nameKey = normalizeMatchKey(cat?.name);
      const slugKey = normalizeMatchKey(cat?.slug);
      if (!nameKey && !slugKey) continue;
      if (existingCatKeys.has(nameKey) || (slugKey && existingCatKeys.has(slugKey))) continue;
      if (nameKey) existingCatKeys.add(nameKey);
      if (slugKey) existingCatKeys.add(slugKey);
      addedCategories.push(cat);
    }
  }

  // Optional AI-parsed unparsed ingredients
  const parsedIngredientChanges = [];
  const parsedByIndex = options.parsedIngredientsByIndex instanceof Map
    ? options.parsedIngredientsByIndex
    : null;
  if (parsedByIndex && parsedByIndex.size > 0) {
    for (const [idx, parsedItem] of parsedByIndex.entries()) {
      const orig = origIngredients[idx];
      const parsedIng = parsedItem && parsedItem.ingredient ? parsedItem.ingredient : null;
      if (!orig || !parsedIng) continue;
      const hasStructure = Boolean(
        (parsedIng.food && parsedIng.food.name) ||
          (parsedIng.unit && parsedIng.unit.name) ||
          (typeof parsedIng.quantity === "number" && parsedIng.quantity > 0)
      );
      if (!hasStructure) continue;
      const beforeText = getIngredientLabel(orig);
      const afterPreview = formatParsedIngredientPreview(parsedIng);
      if (!afterPreview) continue;
      parsedIngredientChanges.push({
        index: idx,
        referenceId: orig.referenceId,
        before: beforeText,
        afterSummary: afterPreview,
        quantity: parsedIng.quantity ?? null,
        unit: parsedIng.unit?.name || null,
        food: parsedIng.food?.name || null,
        note: singleLine(parsedIng.note || ""),
        parsedIngredient: parsedIng,
      });
    }
  }

  // Optional newly generated steps (e.g. from clarifying Q&A on a 0-step recipe)
  const rawGeneratedSteps = Array.isArray(options.generatedSteps) ? options.generatedSteps : [];
  const generatedStepProposals = [];
  for (let g = 0; g < rawGeneratedSteps.length; g += 1) {
    const gs = rawGeneratedSteps[g];
    const cleanText = singleLine(gs?.text || "");
    if (!cleanText) continue;
    const linked = [];
    const seenRef = new Set();
    for (const ingIdx of Array.isArray(gs.ingredientIndices) ? gs.ingredientIndices : []) {
      const origIng = origIngredients[ingIdx];
      if (origIng?.referenceId && !seenRef.has(origIng.referenceId)) {
        seenRef.add(origIng.referenceId);
        linked.push({
          referenceId: origIng.referenceId,
          label: labelByRefId.get(origIng.referenceId) || "Ingredient",
        });
      }
    }
    const dur =
      typeof gs.durationSeconds === "number" && gs.durationSeconds > 0
        ? Math.round(gs.durationSeconds)
        : null;
    generatedStepProposals.push({
      id: gs.id || crypto.randomUUID(),
      stepNumber: origInstructions.length + generatedStepProposals.length + 1,
      text: cleanText,
      linkedIngredients: linked,
      durationSeconds: dur,
      durationLabel: dur ? formatDurationSeconds(dur) : null,
    });
  }

  const stats = {
    stepsGenerated: generatedStepProposals.length,
    ingredientsLinked,
    stepsWithNewLinks,
    durationsAdded,
    summariesAdded,
    duplicateSummariesCleared,
    ingredientsParsed: parsedIngredientChanges.length,
    tagsAdded: addedTags.length,
    categoriesAdded: addedCategories.length,
  };

  const hasChanges =
    stats.stepsGenerated > 0 ||
    stats.ingredientsLinked > 0 ||
    stats.durationsAdded > 0 ||
    stats.summariesAdded > 0 ||
    stats.duplicateSummariesCleared > 0 ||
    stats.ingredientsParsed > 0 ||
    stats.tagsAdded > 0 ||
    stats.categoriesAdded > 0;

  return {
    hasChanges,
    summary: formatSummaryLine(stats, { tense: "future" }),
    stats,
    stepChanges: stepProposals,
    generatedSteps: generatedStepProposals,
    ingredientChanges: parsedIngredientChanges,
    addedTags,
    addedCategories,
    ingredientsNeedPatch,
    normalizedOrigIngredients: origIngredients,
  };
}

function buildSelectedPatch(originalRecipe, plan, selection = {}) {
  const applyLinks = selection.applyLinks !== false;
  const applyDurations = selection.applyDurations !== false;
  const applySummaries = selection.applySummaries !== false;
  const applyDuplicateClears = selection.applyDuplicateClears !== false;
  const applyGeneratedSteps = selection.applyGeneratedSteps !== false;
  const applyParsedIngredients = selection.applyParsedIngredients !== false;
  const applyTags = selection.applyTags !== false;
  const applyCategories = selection.applyCategories !== false;

  const origInstructions = Array.isArray(originalRecipe?.recipeInstructions)
    ? originalRecipe.recipeInstructions
    : [];
  const nextInstructions = origInstructions.map((step) => ({
    ...step,
    ingredientReferences: Array.isArray(step?.ingredientReferences)
      ? step.ingredientReferences.map((r) => ({ ...r }))
      : [],
  }));

  const appliedStepChanges = [];
  const revertSteps = [];
  let ingredientsLinked = 0;
  let stepsWithNewLinks = 0;
  let durationsAdded = 0;
  let summariesAdded = 0;
  let duplicateSummariesCleared = 0;
  let instructionsModified = false;

  for (const change of plan.stepChanges) {
    const origStep = origInstructions[change.stepIndex];
    const step = nextInstructions[change.stepIndex];
    if (!step) continue;

    const chosenIngredients = applyLinks ? change.addedIngredients : [];
    const chosenDuration = applyDurations ? change.durationAfter : null;
    const chosenSummary = applySummaries ? change.summaryAfter : null;
    const chosenText = applySummaries ? change.textAfter : null;
    const chosenClearDup = applyDuplicateClears && Boolean(change.clearDuplicateSummary);

    if (
      chosenIngredients.length === 0 &&
      chosenDuration === null &&
      chosenSummary === null &&
      !chosenClearDup
    ) {
      continue;
    }

    instructionsModified = true;
    const actuallyAddedRefIds = [];
    if (chosenIngredients.length > 0) {
      const existingIds = new Set(step.ingredientReferences.map((r) => r.referenceId).filter(Boolean));
      for (const item of chosenIngredients) {
        if (!existingIds.has(item.referenceId)) {
          step.ingredientReferences.push({ referenceId: item.referenceId });
          existingIds.add(item.referenceId);
          actuallyAddedRefIds.push(item.referenceId);
        }
      }
      ingredientsLinked += chosenIngredients.length;
      stepsWithNewLinks += 1;
    }

    if (chosenDuration !== null) {
      step.durationSeconds = chosenDuration;
      durationsAdded += 1;
    }

    if (chosenSummary !== null) {
      step.summary = chosenSummary;
      if (chosenText) {
        step.text = chosenText;
      }
      summariesAdded += 1;
    } else if (chosenClearDup) {
      step.summary = "";
      duplicateSummariesCleared += 1;
    }

    revertSteps.push({
      stepId: origStep?.id || null,
      stepIndex: change.stepIndex,
      addedReferenceIds: actuallyAddedRefIds,
      durationBefore: change.durationBefore ?? null,
      durationAfter: chosenDuration,
      summaryBefore: origStep?.summary ?? "",
      summaryAfter: chosenSummary !== null ? chosenSummary : chosenClearDup ? "" : null,
      summaryCleared: chosenClearDup,
      textBefore: chosenText ? (origStep?.text ?? "") : null,
      textAfter: chosenText,
    });

    appliedStepChanges.push({
      stepNumber: change.stepNumber,
      textSnippet: change.textSnippet,
      addedIngredients: chosenIngredients.map((i) => i.label),
      durationBefore: change.durationBefore,
      durationAfter: chosenDuration,
      durationAfterLabel: chosenDuration ? formatDurationSeconds(chosenDuration) : null,
      summaryBefore: change.summaryBefore,
      summaryAfter: chosenSummary,
      clearDuplicateSummary: chosenClearDup,
      textAfter: chosenText,
      textChanged: Boolean(chosenText),
    });
  }

  const appliedGeneratedSteps = applyGeneratedSteps
    ? Array.isArray(plan.generatedSteps)
      ? plan.generatedSteps
      : []
    : [];
  const revertGeneratedStepIds = [];
  if (appliedGeneratedSteps.length > 0) {
    instructionsModified = true;
    for (const gs of appliedGeneratedSteps) {
      revertGeneratedStepIds.push(gs.id);
      nextInstructions.push({
        id: gs.id,
        title: "",
        summary: "",
        text: gs.text,
        ingredientReferences: (gs.linkedIngredients || []).map((li) => ({
          referenceId: li.referenceId,
        })),
        noteReferences: [],
        durationSeconds: gs.durationSeconds ?? null,
      });
    }
  }

  const appliedIngredientChanges = applyParsedIngredients
    ? Array.isArray(plan.ingredientChanges)
      ? plan.ingredientChanges
      : []
    : [];
  const revertIngredients = [];

  const appliedTags = applyTags ? plan.addedTags : [];
  const appliedCategories = applyCategories ? plan.addedCategories : [];

  const patch = {};
  if (instructionsModified) {
    patch.recipeInstructions = nextInstructions;
    if (
      plan.ingredientsNeedPatch &&
      (ingredientsLinked > 0 || appliedGeneratedSteps.some((s) => (s.linkedIngredients || []).length > 0))
    ) {
      patch.recipeIngredient = plan.normalizedOrigIngredients;
    }
  }
  if (appliedIngredientChanges.length > 0) {
    const nextIngredients = plan.normalizedOrigIngredients.map((ing) => ({ ...ing }));
    for (const ic of appliedIngredientChanges) {
      const orig = nextIngredients[ic.index];
      if (!orig) continue;
      revertIngredients.push({
        index: ic.index,
        referenceId: orig.referenceId || null,
        before: {
          quantity: orig.quantity ?? 1,
          unit: orig.unit ?? null,
          food: orig.food ?? null,
          note: orig.note ?? "",
          display: orig.display ?? ic.before,
          originalText: orig.originalText ?? ic.before,
          substitutions: Array.isArray(orig.substitutions) ? orig.substitutions : [],
        },
      });
      nextIngredients[ic.index] = {
        ...orig,
        ...ic.parsedIngredient,
        title: orig.title ?? null,
        referenceId: orig.referenceId,
        originalText: orig.originalText || ic.before,
      };
    }
    patch.recipeIngredient = nextIngredients;
  }
  if (appliedTags.length > 0) {
    const existingTags = Array.isArray(originalRecipe?.tags) ? originalRecipe.tags : [];
    patch.tags = [...existingTags, ...appliedTags];
  }
  if (appliedCategories.length > 0) {
    const existingCats = Array.isArray(originalRecipe?.recipeCategory) ? originalRecipe.recipeCategory : [];
    patch.recipeCategory = [...existingCats, ...appliedCategories];
  }

  const stats = {
    stepsGenerated: appliedGeneratedSteps.length,
    ingredientsLinked,
    stepsWithNewLinks,
    durationsAdded,
    summariesAdded,
    duplicateSummariesCleared,
    ingredientsParsed: appliedIngredientChanges.length,
    tagsAdded: appliedTags.length,
    categoriesAdded: appliedCategories.length,
  };

  const hasChanges = Object.keys(patch).length > 0;

  return {
    hasChanges,
    patch,
    stats,
    summary: formatSummaryLine(stats, { tense: "past" }),
    details: {
      stats,
      steps: appliedStepChanges,
      generatedSteps: appliedGeneratedSteps.map((gs) => ({
        stepNumber: gs.stepNumber,
        text: gs.text,
        linkedIngredients: (gs.linkedIngredients || []).map((li) => li.label),
        durationSeconds: gs.durationSeconds,
        durationLabel: gs.durationLabel,
      })),
      parsedIngredients: appliedIngredientChanges.map((ic) => ({
        before: ic.before,
        afterSummary: ic.afterSummary,
      })),
      addedTags: appliedTags.map((t) => t.name || t.slug).filter(Boolean),
      addedCategories: appliedCategories.map((c) => c.name || c.slug).filter(Boolean),
    },
    revertRecord: hasChanges
      ? {
          recipeSlug: originalRecipe?.slug || null,
          steps: revertSteps,
          generatedStepIds: revertGeneratedStepIds,
          ingredients: revertIngredients,
          addedTags: appliedTags.map((t) => ({
            id: t?.id || null,
            slug: t?.slug || null,
            name: t?.name || null,
          })),
          addedCategories: appliedCategories.map((c) => ({
            id: c?.id || null,
            slug: c?.slug || null,
            name: c?.name || null,
          })),
        }
      : null,
  };
}

function matchesOrganizerItem(candidate, targets) {
  if (!candidate || typeof candidate !== "object") return false;
  const candId = candidate.id || null;
  const candSlug = normalizeMatchKey(candidate.slug);
  const candName = normalizeMatchKey(candidate.name);
  return targets.some((t) => {
    if (!t) return false;
    if (t.id && candId && t.id === candId) return true;
    const tSlug = normalizeMatchKey(t.slug);
    if (tSlug && candSlug && tSlug === candSlug) return true;
    const tName = normalizeMatchKey(t.name);
    if (tName && candName && tName === candName) return true;
    return false;
  });
}

function buildRevertPatch(currentRecipe, revertRecord) {
  if (!currentRecipe || !revertRecord || typeof revertRecord !== "object") {
    return {
      hasChanges: false,
      patch: {},
      stats: {
        ingredientsUnlinked: 0,
        stepsReverted: 0,
        durationsRemoved: 0,
        summariesRemoved: 0,
        tagsRemoved: 0,
        categoriesRemoved: 0,
      },
      summary: "Nothing to revert",
    };
  }

  const currentInstructions = Array.isArray(currentRecipe.recipeInstructions)
    ? currentRecipe.recipeInstructions
    : [];
  const nextInstructions = currentInstructions.map((step) => ({
    ...step,
    ingredientReferences: Array.isArray(step?.ingredientReferences)
      ? step.ingredientReferences.map((r) => ({ ...r }))
      : [],
  }));

  let ingredientsUnlinked = 0;
  let stepsReverted = 0;
  let durationsRemoved = 0;
  let summariesRemoved = 0;
  let instructionsModified = false;

  const recSteps = Array.isArray(revertRecord.steps) ? revertRecord.steps : [];
  for (const recStep of recSteps) {
    let targetIdx = -1;
    if (recStep.stepId) {
      targetIdx = nextInstructions.findIndex((s) => s && s.id === recStep.stepId);
    }
    if (targetIdx === -1 && Number.isInteger(recStep.stepIndex) && nextInstructions[recStep.stepIndex]) {
      targetIdx = recStep.stepIndex;
    }
    if (targetIdx === -1) continue;

    const step = nextInstructions[targetIdx];
    let stepTouched = false;

    if (Array.isArray(recStep.addedReferenceIds) && recStep.addedReferenceIds.length > 0) {
      const toRemove = new Set(recStep.addedReferenceIds);
      const beforeLen = step.ingredientReferences.length;
      step.ingredientReferences = step.ingredientReferences.filter(
        (ref) => !ref?.referenceId || !toRemove.has(ref.referenceId)
      );
      const removed = beforeLen - step.ingredientReferences.length;
      if (removed > 0) {
        ingredientsUnlinked += removed;
        stepTouched = true;
      }
    }

    if (
      recStep.durationAfter !== null &&
      recStep.durationAfter !== undefined &&
      step.durationSeconds === recStep.durationAfter
    ) {
      step.durationSeconds = recStep.durationBefore ?? null;
      durationsRemoved += 1;
      stepTouched = true;
    }

    if (
      recStep.summaryAfter &&
      singleLine(step.summary || "") === singleLine(recStep.summaryAfter)
    ) {
      step.summary = recStep.summaryBefore ?? "";
      if (
        recStep.textBefore !== null &&
        recStep.textBefore !== undefined &&
        recStep.textAfter &&
        singleLine(step.text || "") === singleLine(recStep.textAfter)
      ) {
        step.text = recStep.textBefore;
      }
      summariesRemoved += 1;
      stepTouched = true;
    } else if (recStep.summaryCleared && !singleLine(step.summary || "") && recStep.summaryBefore) {
      step.summary = recStep.summaryBefore;
      summariesRemoved += 1;
      stepTouched = true;
    }

    if (stepTouched) {
      instructionsModified = true;
      stepsReverted += 1;
    }
  }

  let generatedStepsRemoved = 0;
  if (Array.isArray(revertRecord.generatedStepIds) && revertRecord.generatedStepIds.length > 0) {
    const idSet = new Set(revertRecord.generatedStepIds);
    const beforeCount = nextInstructions.length;
    const remaining = nextInstructions.filter((s) => !s?.id || !idSet.has(s.id));
    generatedStepsRemoved = beforeCount - remaining.length;
    if (generatedStepsRemoved > 0) {
      nextInstructions.length = 0;
      nextInstructions.push(...remaining);
      instructionsModified = true;
    }
  }

  const patch = {};
  if (instructionsModified) {
    patch.recipeInstructions = nextInstructions;
  }

  let ingredientsRestored = 0;
  if (Array.isArray(revertRecord.ingredients) && revertRecord.ingredients.length > 0) {
    const curIngs = Array.isArray(currentRecipe.recipeIngredient)
      ? currentRecipe.recipeIngredient.map((ing) => ({ ...ing }))
      : [];
    for (const recIng of revertRecord.ingredients) {
      let targetIdx = -1;
      if (recIng.referenceId) {
        targetIdx = curIngs.findIndex((ing) => ing && ing.referenceId === recIng.referenceId);
      }
      if (targetIdx === -1 && Number.isInteger(recIng.index) && curIngs[recIng.index]) {
        targetIdx = recIng.index;
      }
      if (targetIdx === -1 || !recIng.before) continue;
      curIngs[targetIdx] = {
        ...curIngs[targetIdx],
        ...recIng.before,
      };
      ingredientsRestored += 1;
    }
    if (ingredientsRestored > 0) {
      patch.recipeIngredient = curIngs;
    }
  }

  let tagsRemoved = 0;
  if (Array.isArray(revertRecord.addedTags) && revertRecord.addedTags.length > 0) {
    const curTags = Array.isArray(currentRecipe.tags) ? currentRecipe.tags : [];
    const nextTags = curTags.filter((t) => !matchesOrganizerItem(t, revertRecord.addedTags));
    tagsRemoved = curTags.length - nextTags.length;
    if (tagsRemoved > 0) {
      patch.tags = nextTags;
    }
  }

  let categoriesRemoved = 0;
  if (Array.isArray(revertRecord.addedCategories) && revertRecord.addedCategories.length > 0) {
    const curCats = Array.isArray(currentRecipe.recipeCategory) ? currentRecipe.recipeCategory : [];
    const nextCats = curCats.filter((c) => !matchesOrganizerItem(c, revertRecord.addedCategories));
    categoriesRemoved = curCats.length - nextCats.length;
    if (categoriesRemoved > 0) {
      patch.recipeCategory = nextCats;
    }
  }

  const parts = [];
  if (generatedStepsRemoved > 0) {
    parts.push(
      `Removed ${generatedStepsRemoved} generated ${generatedStepsRemoved === 1 ? "step" : "steps"}`
    );
  }
  if (ingredientsUnlinked > 0) {
    parts.push(
      `Unlinked ${ingredientsUnlinked} ${ingredientsUnlinked === 1 ? "ingredient" : "ingredients"}`
    );
  }
  if (durationsRemoved > 0) {
    parts.push(
      `Removed ${durationsRemoved} ${durationsRemoved === 1 ? "step timer" : "step timers"}`
    );
  }
  if (summariesRemoved > 0) {
    parts.push(
      `Removed ${summariesRemoved} ${summariesRemoved === 1 ? "step heading" : "step headings"}`
    );
  }
  if (ingredientsRestored > 0) {
    parts.push(
      `Restored ${ingredientsRestored} parsed ${ingredientsRestored === 1 ? "ingredient" : "ingredients"}`
    );
  }
  if (tagsRemoved > 0) {
    parts.push(`Removed ${tagsRemoved} ${tagsRemoved === 1 ? "tag" : "tags"}`);
  }
  if (categoriesRemoved > 0) {
    parts.push(
      `Removed ${categoriesRemoved} ${categoriesRemoved === 1 ? "category" : "categories"}`
    );
  }

  const stats = {
    generatedStepsRemoved,
    ingredientsUnlinked,
    stepsReverted,
    durationsRemoved,
    summariesRemoved,
    ingredientsRestored,
    tagsRemoved,
    categoriesRemoved,
  };

  return {
    hasChanges: Object.keys(patch).length > 0,
    patch,
    stats,
    summary:
      parts.length > 0
        ? parts.join(" · ")
        : "Already reverted — those AI changes were no longer present on the recipe",
  };
}

function summarizeImportedRecipe(recipe, { kind = "enrich_auto" } = {}) {
  const ingredients = Array.isArray(recipe?.recipeIngredient) ? recipe.recipeIngredient : [];
  const instructions = Array.isArray(recipe?.recipeInstructions) ? recipe.recipeInstructions : [];

  const labelByRefId = new Map();
  for (const ing of ingredients) {
    if (ing?.referenceId) {
      labelByRefId.set(ing.referenceId, getIngredientLabel(ing));
    }
  }

  let ingredientsLinked = 0;
  let stepsWithNewLinks = 0;
  let durationsAdded = 0;
  let summariesAdded = 0;
  const steps = [];

  for (let i = 0; i < instructions.length; i += 1) {
    const step = instructions[i] || {};
    const refs = Array.isArray(step.ingredientReferences) ? step.ingredientReferences : [];
    const linkedLabels = refs
      .map((r) => (r?.referenceId ? labelByRefId.get(r.referenceId) : null))
      .filter(Boolean);
    const dur =
      typeof step.durationSeconds === "number" && step.durationSeconds > 0
        ? step.durationSeconds
        : null;
    const summary = singleLine(step.summary || "") || null;

    if (linkedLabels.length > 0) {
      ingredientsLinked += linkedLabels.length;
      stepsWithNewLinks += 1;
    }
    if (dur !== null) durationsAdded += 1;
    if (summary !== null) summariesAdded += 1;

    if (linkedLabels.length > 0 || dur !== null || summary !== null) {
      steps.push({
        stepNumber: i + 1,
        textSnippet: truncateText(step.text || "", 120),
        addedIngredients: linkedLabels,
        durationBefore: null,
        durationAfter: dur,
        durationAfterLabel: dur ? formatDurationSeconds(dur) : null,
        summaryBefore: null,
        summaryAfter: summary,
        textChanged: false,
      });
    }
  }

  const stats = {
    ingredientsLinked,
    stepsWithNewLinks,
    durationsAdded,
    summariesAdded,
    tagsAdded: Array.isArray(recipe?.tags) ? recipe.tags.length : 0,
    categoriesAdded: Array.isArray(recipe?.recipeCategory) ? recipe.recipeCategory.length : 0,
    ingredientCount: ingredients.length,
    stepCount: instructions.length,
  };

  let summaryText;
  if (kind === "import_ai") {
    const base = `Imported ${ingredients.length} ingredients and ${instructions.length} steps`;
    const extras = [];
    if (ingredientsLinked > 0) extras.push(`${ingredientsLinked} ingredient links`);
    if (durationsAdded > 0) extras.push(`${durationsAdded} step timers`);
    summaryText = extras.length > 0 ? `${base} (${extras.join(", ")})` : base;
  } else {
    const enrichStats = {
      ingredientsLinked,
      stepsWithNewLinks,
      durationsAdded,
      summariesAdded,
      tagsAdded: 0,
      categoriesAdded: 0,
    };
    summaryText =
      ingredientsLinked > 0 || durationsAdded > 0 || summariesAdded > 0
        ? formatSummaryLine(enrichStats, { tense: "past" })
        : `Imported (${ingredients.length} ingredients, ${instructions.length} steps) — no extra step enrichments added`;
  }

  return {
    stats,
    summary: summaryText,
    details: {
      stats,
      steps,
      addedTags: kind === "import_ai" ? (recipe?.tags || []).map((t) => t.name).filter(Boolean) : [],
      addedCategories:
        kind === "import_ai" ? (recipe?.recipeCategory || []).map((c) => c.name).filter(Boolean) : [],
    },
  };
}

module.exports = {
  TEMP_NAME_PREFIX,
  buildRevertPatch,
  buildSchemaOrgForEnrichment,
  buildSelectedPatch,
  collectUnparsedIngredients,
  computeEnrichmentPlan,
  formatDurationSeconds,
  formatSummaryLine,
  getIngredientLabel,
  isDuplicateStepSummary,
  isUnparsedIngredient,
  isValidExtractedHeading,
  sanitizeStepSummaries,
  summarizeImportedRecipe,
};
