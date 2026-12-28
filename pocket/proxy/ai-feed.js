"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_MAX_ENTRIES = 200;
const FEED_FILENAME = "ai-feed.json";

function safeParseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function createAiFeedStore({ dataDir, maxEntries = DEFAULT_MAX_ENTRIES } = {}) {
  const limit = Number.isInteger(maxEntries) && maxEntries > 0 ? maxEntries : DEFAULT_MAX_ENTRIES;
  const resolvedDir = typeof dataDir === "string" && dataDir.trim() ? dataDir.trim() : null;
  const filePath = resolvedDir ? path.join(resolvedDir, FEED_FILENAME) : null;

  let entries = [];
  let loaded = false;

  function loadFromDisk() {
    if (loaded) return;
    loaded = true;
    if (!filePath) return;
    try {
      if (!fs.existsSync(filePath)) return;
      const raw = fs.readFileSync(filePath, "utf8");
      const parsed = safeParseJson(raw);
      if (parsed && Array.isArray(parsed.entries)) {
        entries = parsed.entries
          .filter((item) => item && typeof item === "object" && typeof item.id === "string")
          .slice(0, limit);
      }
    } catch {
      entries = [];
    }
  }

  function persistToDisk() {
    if (!filePath || !resolvedDir) return;
    try {
      fs.mkdirSync(resolvedDir, { recursive: true });
      const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
      const payload = JSON.stringify({ version: 1, entries }, null, 2);
      fs.writeFileSync(tmpPath, payload, "utf8");
      fs.renameSync(tmpPath, filePath);
    } catch {
      // Keep running in memory if disk persistence is unavailable.
    }
  }

  function addEntry(entryInput) {
    loadFromDisk();
    const now = new Date().toISOString();
    const entry = {
      id: entryInput.id || crypto.randomUUID(),
      timestamp: entryInput.timestamp || now,
      updatedAt: entryInput.updatedAt || now,
      groupId: entryInput.groupId || null,
      kind: entryInput.kind || "enrich_manual",
      status: entryInput.status || "completed",
      trigger: entryInput.trigger || "manual",
      recipe: entryInput.recipe || null,
      provider: entryInput.provider || null,
      durationMs: typeof entryInput.durationMs === "number" ? Math.max(0, Math.round(entryInput.durationMs)) : null,
      summary: typeof entryInput.summary === "string" ? entryInput.summary : "",
      details: entryInput.details || null,
    };

    entries.unshift(entry);
    if (entries.length > limit) {
      entries = entries.slice(0, limit);
    }
    persistToDisk();
    return entry;
  }

  function updateEntry(id, patch) {
    loadFromDisk();
    if (!id) return null;
    const idx = entries.findIndex((item) => item.id === id);
    if (idx === -1) return null;
    const current = entries[idx];
    const updated = {
      ...current,
      ...patch,
      id: current.id,
      groupId: current.groupId,
      updatedAt: new Date().toISOString(),
    };
    entries[idx] = updated;
    persistToDisk();
    return updated;
  }

  function getEntry(id, { groupId = null } = {}) {
    loadFromDisk();
    if (!id) return null;
    const found = entries.find((item) => item.id === id) || null;
    if (!found) return null;
    if (groupId && found.groupId && found.groupId !== groupId) return null;
    return found;
  }

  function getRecipeHistory(slug, { groupId = null } = {}) {
    loadFromDisk();
    if (!slug) {
      return { totalRuns: 0, alreadyEnriched: false, lastRun: null, lastAppliedRun: null };
    }
    const matching = entries.filter(
      (item) =>
        item &&
        item.recipe &&
        item.recipe.slug === slug &&
        (!groupId || !item.groupId || item.groupId === groupId)
    );
    if (matching.length === 0) {
      return { totalRuns: 0, alreadyEnriched: false, lastRun: null, lastAppliedRun: null };
    }
    const lastRun = matching[0];
    const stateEntry = matching.find(
      (item) =>
        (item.kind === "enrich_manual" || item.kind === "enrich_auto" || item.kind === "import_ai") &&
        (item.status === "applied" || item.status === "completed" || item.status === "reverted")
    );
    const alreadyEnriched = Boolean(
      stateEntry && (stateEntry.status === "applied" || stateEntry.status === "completed")
    );
    const lastAppliedRun = alreadyEnriched ? stateEntry : null;
    return {
      totalRuns: matching.length,
      alreadyEnriched,
      lastRun,
      lastAppliedRun,
    };
  }

  function listEntries({ groupId = null, limit: maxCount = 100 } = {}) {
    loadFromDisk();
    const cap = Number.isInteger(maxCount) && maxCount > 0 ? maxCount : 100;
    const filtered = groupId
      ? entries.filter((item) => !item.groupId || item.groupId === groupId)
      : entries;
    return filtered.slice(0, cap);
  }

  function clearEntries({ groupId = null } = {}) {
    loadFromDisk();
    const before = entries.length;
    if (groupId) {
      entries = entries.filter((item) => item.groupId && item.groupId !== groupId);
    } else {
      entries = [];
    }
    persistToDisk();
    return before - entries.length;
  }

  return {
    addEntry,
    clearEntries,
    getEntry,
    getRecipeHistory,
    listEntries,
    updateEntry,
  };
}

module.exports = {
  FEED_FILENAME,
  createAiFeedStore,
};
