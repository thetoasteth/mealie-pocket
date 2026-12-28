(function () {
  "use strict";

  if (window.__POCKET_UI_INITIALIZED__) return;
  window.__POCKET_UI_INITIALIZED__ = true;

  var SVG_NS = "http://www.w3.org/2000/svg";
  var EMAIL_HELP_URL = "https://github.com/thetoasteth/mealie-pocket#inviting-people-and-sending-email";

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function createSvgIcon(paths, size) {
    var svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", String(size || 20));
    svg.setAttribute("height", String(size || 20));
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.9");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    for (var i = 0; i < paths.length; i += 1) {
      var p = document.createElementNS(SVG_NS, "path");
      p.setAttribute("d", paths[i]);
      svg.appendChild(p);
    }
    return svg;
  }

  function sparkleIcon(size) {
    return createSvgIcon(
      [
        "M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z",
        "M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z",
        "M5 3l.7 1.6L7.3 5.3 5.7 6 5 7.6 4.3 6 2.7 5.3 4.3 4.6 5 3z",
      ],
      size || 20
    );
  }

  function feedIcon(size) {
    return createSvgIcon(
      [
        "M12 3l1.6 4.2L17.8 8.8l-4.2 1.6L12 14.6l-1.6-4.2L6.2 8.8l4.2-1.6L12 3z",
        "M4 18h16",
        "M4 21h10",
      ],
      size || 20
    );
  }

  function closeIcon(size) {
    return createSvgIcon(["M18 6L6 18", "M6 6l12 12"], size || 18);
  }

  function refreshIcon(size) {
    return createSvgIcon(
      [
        "M21 12a9 9 0 1 1-2.64-6.36",
        "M21 3v6h-6",
      ],
      size || 16
    );
  }

  function trashIcon(size) {
    return createSvgIcon(
      [
        "M3 6h18",
        "M8 6V4h8v2",
        "M6 6l1 14h10l1-14",
      ],
      size || 16
    );
  }

  function chevronIcon(size) {
    return createSvgIcon(["M6 9l6 6 6-6"], size || 15);
  }

  function checkIcon(size) {
    return createSvgIcon(["M20 6L9 17l-5-5"], size || 16);
  }

  function undoIcon(size) {
    return createSvgIcon(
      [
        "M9 14L4 9l5-5",
        "M4 9h10.5a5.5 5.5 0 0 1 0 11H11",
      ],
      size || 14
    );
  }

  function getAuthToken() {
    try {
      var cookies = document.cookie ? document.cookie.split(";") : [];
      for (var i = 0; i < cookies.length; i += 1) {
        var pair = cookies[i];
        var eq = pair.indexOf("=");
        if (eq === -1) continue;
        var key = pair.slice(0, eq).trim();
        if (key === "mealie.access_token") {
          var val = pair.slice(eq + 1).trim();
          if (val) {
            try {
              return decodeURIComponent(val);
            } catch (_) {
              return val;
            }
          }
        }
      }
    } catch (_) {
      // Ignore cookie read errors.
    }
    try {
      var ls = window.localStorage && window.localStorage.getItem("mealie.access_token");
      if (ls) return ls;
    } catch (_) {
      // Ignore localStorage read errors.
    }
    return null;
  }

  function isDarkTheme() {
    var app = document.querySelector(".v-application") || document.documentElement;
    if (app && app.classList) {
      if (app.classList.contains("v-theme--dark")) return true;
      if (app.classList.contains("v-theme--light")) return false;
    }
    if (document.querySelector(".v-theme--dark")) return true;
    if (document.querySelector(".v-theme--light")) return false;
    try {
      return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    } catch (_) {
      return false;
    }
  }

  function applyThemeClass(container) {
    if (!container) return;
    var dark = isDarkTheme();
    container.classList.toggle("pocket-theme-dark", dark);
    container.classList.toggle("pocket-theme-light", !dark);
  }

  function apiFetch(url, options) {
    var opts = options || {};
    var headers = { Accept: "application/json" };
    if (opts.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    var token = getAuthToken();
    if (token) {
      headers.Authorization = "Bearer " + token;
    }
    return fetch(url, {
      method: opts.method || "GET",
      credentials: "same-origin",
      headers: headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    }).then(function (res) {
      return res
        .json()
        .catch(function () {
          return null;
        })
        .then(function (data) {
          if (!res.ok) {
            var err = new Error((data && data.message) || "Request failed (" + res.status + ")");
            err.status = res.status;
            err.code = data && data.code;
            throw err;
          }
          return data;
        });
    });
  }

  // Tag a control so focus can return to it after its panel is rebuilt.
  function keyed(node, key) {
    node.setAttribute("data-pocket-key", key);
    return node;
  }

  // Panels rebuild their contents on every state change. This keeps focus, scroll
  // position and announcements steady across those rebuilds.
  function createPanelKeeper(panel, label, bodySelector, fallbackOpener) {
    var opener = document.activeElement;
    var live = el("div", "pocket-sr-only");
    live.setAttribute("role", "status");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-label", label);
    panel.tabIndex = -1;
    panel.appendChild(live);

    var saved = null;
    var lastView = null;

    function findKey(key) {
      var nodes = panel.querySelectorAll("[data-pocket-key]");
      for (var i = 0; i < nodes.length; i += 1) {
        if (nodes[i].getAttribute("data-pocket-key") === key && !nodes[i].disabled) return nodes[i];
      }
      return null;
    }

    return {
      clear: function () {
        var active = document.activeElement;
        var body = panel.querySelector(bodySelector);
        saved = {
          hadFocus: panel.contains(active),
          key: active && active.getAttribute ? active.getAttribute("data-pocket-key") : null,
          scrollTop: body ? body.scrollTop : 0,
        };
        while (panel.lastChild && panel.lastChild !== live) panel.removeChild(panel.lastChild);
      },
      restore: function (view, focusKey) {
        var body = panel.querySelector(bodySelector);
        if (body && view === lastView) body.scrollTop = saved.scrollTop;
        lastView = view;
        if (!saved.hadFocus) return;
        var target = (focusKey && findKey(focusKey)) || (saved.key && findKey(saved.key)) || panel;
        target.focus({ preventScroll: true });
      },
      announce: function (message) {
        if (live.textContent !== message) live.textContent = message;
      },
      trapTab: function (e) {
        var nodes = panel.querySelectorAll("a[href], button:not(:disabled), input:not(:disabled)");
        if (nodes.length === 0) {
          e.preventDefault();
          panel.focus();
          return;
        }
        var first = nodes[0];
        var last = nodes[nodes.length - 1];
        var active = document.activeElement;
        var outside = !panel.contains(active);
        if (e.shiftKey && (outside || active === first || active === panel)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (outside || active === last)) {
          e.preventDefault();
          first.focus();
        }
      },
      focusPanel: function () {
        panel.focus({ preventScroll: true });
      },
      returnFocus: function () {
        var target =
          opener && opener !== document.body && opener.isConnected
            ? opener
            : document.querySelector(fallbackOpener);
        if (target) target.focus({ preventScroll: true });
      },
    };
  }

  function getRecipeRouteInfo() {
    var pathname = window.location.pathname || "/";
    // Matches /g/<group>/r/<slug> or /r/<slug>, excluding /edit, /create, /new, etc.
    var match = /^(?:\/g\/([^/]+))?\/r\/([^/]+)\/?$/.exec(pathname);
    if (!match) return null;
    var slug = decodeURIComponent(match[2]);
    if (!slug || slug === "create" || slug === "new" || slug === "all") return null;
    return {
      groupSlug: match[1] ? decodeURIComponent(match[1]) : null,
      slug: slug,
      urlPath: pathname,
    };
  }

  function getRecipeTitleFromDom(fallbackSlug) {
    var heading =
      document.querySelector(".v-main h1") ||
      document.querySelector(".v-main .v-card-title.text-h5");
    if (heading && heading.textContent && heading.textContent.trim()) {
      return heading.textContent.trim();
    }
    return fallbackSlug;
  }

  function formatRelativeTime(iso) {
    if (!iso) return "";
    var ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return "";
    var diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (diffSec < 15) return "just now";
    if (diffSec < 60) return diffSec + "s ago";
    var mins = Math.floor(diffSec / 60);
    if (mins < 60) return mins + "m ago";
    var hrs = Math.floor(mins / 60);
    if (hrs < 24) return hrs + "h ago";
    var days = Math.floor(hrs / 24);
    if (days < 7) return days + "d ago";
    try {
      return new Date(ts).toLocaleDateString();
    } catch (_) {
      return iso.slice(0, 10);
    }
  }

  function formatElapsedMs(ms) {
    if (typeof ms !== "number" || !Number.isFinite(ms)) return null;
    if (ms < 1000) return ms + "ms";
    return (ms / 1000).toFixed(1) + "s";
  }

  function formatProviderLabel(provider) {
    if (!provider) return null;
    if (provider.name && provider.model) return provider.name + " · " + provider.model;
    return provider.model || provider.name || null;
  }

  function formatDurationLabel(seconds) {
    if (typeof seconds !== "number" || seconds <= 0) return "None";
    var total = Math.round(seconds);
    if (total < 60) return total + "s";
    var hours = Math.floor(total / 3600);
    var mins = Math.floor((total % 3600) / 60);
    var secs = total % 60;
    var parts = [];
    if (hours > 0) parts.push(hours + "h");
    if (mins > 0) parts.push(mins + "m");
    if (secs > 0 && hours === 0) parts.push(secs + "s");
    return parts.join(" ");
  }

  function renderStepDiffList(steps) {
    var list = el("div", "pocket-diff-steps");
    for (var i = 0; i < steps.length; i += 1) {
      var step = steps[i];
      var card = el("div", "pocket-diff-step");

      var head = el("div", "pocket-diff-step-head");
      head.appendChild(el("span", "pocket-step-num", "Step " + step.stepNumber));
      if (step.textSnippet) {
        head.appendChild(el("span", "pocket-step-snippet", step.textSnippet));
      }
      card.appendChild(head);

      var rows = el("div", "pocket-diff-rows");

      if (Array.isArray(step.addedIngredients) && step.addedIngredients.length > 0) {
        var ingRow = el("div", "pocket-diff-row");
        ingRow.appendChild(el("span", "pocket-diff-row-label", "Link ingredients"));
        var ingPills = el("div", "pocket-diff-pills");
        for (var j = 0; j < step.addedIngredients.length; j += 1) {
          ingPills.appendChild(
            el("span", "pocket-diff-pill pocket-diff-pill--ing", "+ " + step.addedIngredients[j])
          );
        }
        ingRow.appendChild(ingPills);
        rows.appendChild(ingRow);
      }

      if (step.durationAfter) {
        var timerRow = el("div", "pocket-diff-row");
        timerRow.appendChild(el("span", "pocket-diff-row-label", "Step timer"));
        var timerText =
          (step.durationBefore ? formatDurationLabel(step.durationBefore) : "None") +
          " \u2192 " +
          (step.durationAfterLabel || formatDurationLabel(step.durationAfter));
        timerRow.appendChild(el("span", "pocket-diff-pill pocket-diff-pill--timer", timerText));
        rows.appendChild(timerRow);
      }

      if (step.summaryAfter) {
        var headingRow = el("div", "pocket-diff-row pocket-diff-row--stack");
        headingRow.appendChild(el("span", "pocket-diff-row-label", "Split step title"));
        var previewBox = el("div", "pocket-heading-preview");
        previewBox.appendChild(el("div", "pocket-heading-preview-title", step.summaryAfter));
        if (step.textAfter) {
          previewBox.appendChild(el("div", "pocket-heading-preview-body", step.textAfter));
        }
        headingRow.appendChild(previewBox);
        rows.appendChild(headingRow);
      }

      if (step.clearDuplicateSummary) {
        var dupRow = el("div", "pocket-diff-row");
        dupRow.appendChild(el("span", "pocket-diff-row-label", "Fix step title"));
        dupRow.appendChild(
          el("span", "pocket-diff-pill pocket-diff-pill--heading", "Remove duplicate step heading")
        );
        rows.appendChild(dupRow);
      }

      card.appendChild(rows);
      list.appendChild(card);
    }
    return list;
  }

  function renderParsedIngredientsList(items) {
    var box = el("div", "pocket-diff-step");
    box.appendChild(el("div", "pocket-step-num", "Parsed ingredients"));
    var rows = el("div", "pocket-parsed-list");
    for (var i = 0; i < items.length; i += 1) {
      var item = items[i];
      var row = el("div", "pocket-parsed-row");
      row.appendChild(el("span", "pocket-parsed-before", item.before || ""));
      row.appendChild(el("span", "pocket-parsed-arrow", "\u2192"));
      row.appendChild(el("span", "pocket-diff-pill pocket-diff-pill--ing", item.afterSummary || ""));
      rows.appendChild(row);
    }
    box.appendChild(rows);
    return box;
  }

  function renderGeneratedStepsList(steps) {
    var list = el("div", "pocket-diff-steps");
    for (var i = 0; i < steps.length; i += 1) {
      var step = steps[i];
      var card = el("div", "pocket-diff-step");

      var head = el("div", "pocket-diff-step-head");
      head.appendChild(el("span", "pocket-step-num", "New Step " + step.stepNumber));
      if (step.durationLabel || step.durationSeconds) {
        head.appendChild(
          el(
            "span",
            "pocket-diff-pill pocket-diff-pill--timer",
            "Timer: " + (step.durationLabel || formatDurationLabel(step.durationSeconds))
          )
        );
      }
      card.appendChild(head);

      card.appendChild(el("div", "pocket-gen-step-text", step.text || ""));

      if (Array.isArray(step.linkedIngredients) && step.linkedIngredients.length > 0) {
        var row = el("div", "pocket-diff-row");
        row.appendChild(el("span", "pocket-diff-row-label", "Link ingredients"));
        var pills = el("div", "pocket-diff-pills");
        for (var j = 0; j < step.linkedIngredients.length; j += 1) {
          pills.appendChild(
            el("span", "pocket-diff-pill pocket-diff-pill--ing", "+ " + step.linkedIngredients[j])
          );
        }
        row.appendChild(pills);
        card.appendChild(row);
      }

      list.appendChild(card);
    }
    return list;
  }

  // =========================================================================
  // 1. Enrich Recipe Modal (Preview -> Select -> Apply -> Applied Summary)
  // =========================================================================
  var activeModalBackdrop = null;
  var activeModalKeeper = null;

  function closeEnrichModal(shouldReload) {
    if (activeModalBackdrop && activeModalBackdrop.parentNode) {
      activeModalBackdrop.parentNode.removeChild(activeModalBackdrop);
    }
    activeModalBackdrop = null;
    if (activeModalKeeper) activeModalKeeper.returnFocus();
    activeModalKeeper = null;
    if (shouldReload) {
      window.location.reload();
    }
  }

  function openEnrichModal(routeInfo) {
    closeEnrichModal(false);

    var state = {
      phase: "ready", // ready | loading | asking | questions | generating | preview | applying | reverting | applied | reverted | error
      aiStatus: null,
      confirmRevertPrev: false,
      optionsInitialized: false,
      generateSteps: false,
      parseIngredients: false,
      includeOrganizers: false,
      questionsData: null,
      questionAnswers: {}, // id -> { selected: [], customText: "" }
      extraNotes: "",
      preview: null,
      selection: {
        applyLinks: true,
        applyDurations: true,
        applySummaries: true,
        applyDuplicateClears: true,
        applyGeneratedSteps: true,
        applyParsedIngredients: true,
        applyTags: true,
        applyCategories: true,
      },
      appliedResult: null,
      revertedResult: null,
      errorMessage: null,
      errorCode: null,
    };

    var recipeTitle = getRecipeTitleFromDom(routeInfo.slug);

    var backdrop = el("div", "pocket-overlay-backdrop");
    applyThemeClass(backdrop);

    var modal = el("div", "pocket-modal");
    backdrop.appendChild(modal);
    var keeper = createPanelKeeper(
      modal,
      "Enrich Recipe with AI",
      ".pocket-modal-body",
      ".pocket-enrich-btn"
    );

    function isBusyPhase() {
      return (
        state.phase === "loading" ||
        state.phase === "asking" ||
        state.phase === "generating" ||
        state.phase === "applying" ||
        state.phase === "reverting"
      );
    }

    backdrop.addEventListener("click", function (e) {
      if (e.target === backdrop && !isBusyPhase()) {
        closeEnrichModal(state.phase === "applied" || state.phase === "reverted");
      }
    });

    function onKeyDown(e) {
      if (e.key === "Tab" && activeModalBackdrop === backdrop) keeper.trapTab(e);
      if (e.key === "Escape" && activeModalBackdrop === backdrop) {
        if (!isBusyPhase()) {
          document.removeEventListener("keydown", onKeyDown);
          closeEnrichModal(state.phase === "applied" || state.phase === "reverted");
        }
      }
    }
    document.addEventListener("keydown", onKeyDown);

    function computeFilteredPreview() {
      var p = state.preview;
      if (!p) return null;
      var steps = [];
      var ingredientsLinked = 0;
      var stepsWithNewLinks = 0;
      var durationsAdded = 0;
      var summariesAdded = 0;
      var duplicateSummariesCleared = 0;

      for (var i = 0; i < (p.stepChanges || []).length; i += 1) {
        var sc = p.stepChanges[i];
        var ings = state.selection.applyLinks ? sc.addedIngredients || [] : [];
        var dur = state.selection.applyDurations ? sc.durationAfter : null;
        var sum = state.selection.applySummaries ? sc.summaryAfter : null;
        var clearDup = state.selection.applyDuplicateClears && Boolean(sc.clearDuplicateSummary);
        if (ings.length === 0 && !dur && !sum && !clearDup) continue;
        if (ings.length > 0) {
          ingredientsLinked += ings.length;
          stepsWithNewLinks += 1;
        }
        if (dur) durationsAdded += 1;
        if (sum) summariesAdded += 1;
        if (clearDup) duplicateSummariesCleared += 1;
        steps.push({
          stepNumber: sc.stepNumber,
          textSnippet: sc.textSnippet,
          addedIngredients: ings,
          durationBefore: sc.durationBefore,
          durationAfter: dur,
          durationAfterLabel: sc.durationAfterLabel,
          summaryBefore: sc.summaryBefore,
          summaryAfter: sum,
          clearDuplicateSummary: clearDup,
          textAfter: sum ? sc.textAfter : null,
        });
      }

      var generatedSteps = state.selection.applyGeneratedSteps ? p.generatedSteps || [] : [];
      var parsedIngs = state.selection.applyParsedIngredients ? p.parsedIngredients || [] : [];
      var tags = state.selection.applyTags ? p.addedTags || [] : [];
      var cats = state.selection.applyCategories ? p.addedCategories || [] : [];

      var parts = [];
      if (generatedSteps.length > 0) {
        parts.push(
          "Add " +
            generatedSteps.length +
            " " +
            (generatedSteps.length === 1 ? "instruction step" : "instruction steps")
        );
      }
      if (ingredientsLinked > 0) {
        parts.push(
          "Link " +
            ingredientsLinked +
            " " +
            (ingredientsLinked === 1 ? "ingredient" : "ingredients") +
            " across " +
            stepsWithNewLinks +
            " " +
            (stepsWithNewLinks === 1 ? "step" : "steps")
        );
      }
      if (durationsAdded > 0) {
        parts.push("Add " + durationsAdded + " " + (durationsAdded === 1 ? "step timer" : "step timers"));
      }
      if (summariesAdded > 0) {
        parts.push(
          "Split " + summariesAdded + " " + (summariesAdded === 1 ? "step title" : "step titles")
        );
      }
      if (duplicateSummariesCleared > 0) {
        parts.push(
          "Remove " +
            duplicateSummariesCleared +
            " " +
            (duplicateSummariesCleared === 1 ? "duplicate step title" : "duplicate step titles")
        );
      }
      if (parsedIngs.length > 0) {
        parts.push(
          "Parse " + parsedIngs.length + " " + (parsedIngs.length === 1 ? "ingredient" : "ingredients")
        );
      }
      if (tags.length > 0) {
        parts.push("Add " + tags.length + " " + (tags.length === 1 ? "tag" : "tags"));
      }
      if (cats.length > 0) {
        parts.push("Add " + cats.length + " " + (cats.length === 1 ? "category" : "categories"));
      }

      return {
        steps: steps,
        generatedSteps: generatedSteps,
        parsedIngs: parsedIngs,
        tags: tags,
        cats: cats,
        totalSelected:
          generatedSteps.length +
          ingredientsLinked +
          durationsAdded +
          summariesAdded +
          duplicateSummariesCleared +
          parsedIngs.length +
          tags.length +
          cats.length,
        summaryText: parts.length > 0 ? parts.join(" · ") : "No categories selected",
      };
    }

    function runClarifyingQuestions() {
      state.phase = "asking";
      state.errorMessage = null;
      state.errorCode = null;
      render();

      apiFetch("/__pocket/api/recipes/" + encodeURIComponent(routeInfo.slug) + "/enrich/questions", {
        method: "POST",
        body: {
          recipeUrlPath: routeInfo.urlPath,
        },
      })
        .then(function (data) {
          state.questionsData = data;
          state.questionAnswers = {};
          state.extraNotes = "";
          if (data && data.needsQuestions && Array.isArray(data.questions) && data.questions.length > 0) {
            for (var i = 0; i < data.questions.length; i += 1) {
              state.questionAnswers[data.questions[i].id] = { selected: [], customText: "" };
            }
            state.phase = "questions";
            render();
          } else {
            runGenerateSteps(true);
          }
        })
        .catch(function (err) {
          state.phase = "error";
          state.errorMessage = err.message || "Could not generate clarifying questions.";
          state.errorCode = err.code || null;
          render();
        });
    }

    function runGenerateSteps(skipAnswers) {
      state.phase = "generating";
      state.errorMessage = null;
      state.errorCode = null;
      render();

      var answersPayload = [];
      if (!skipAnswers && state.questionsData && Array.isArray(state.questionsData.questions)) {
        for (var i = 0; i < state.questionsData.questions.length; i += 1) {
          var q = state.questionsData.questions[i];
          var ans = state.questionAnswers[q.id] || { selected: [], customText: "" };
          if ((ans.selected && ans.selected.length > 0) || (ans.customText && ans.customText.trim())) {
            answersPayload.push({
              id: q.id,
              question: q.question,
              selectedOptions: ans.selected || [],
              customText: (ans.customText || "").trim(),
            });
          }
        }
      }

      apiFetch("/__pocket/api/recipes/" + encodeURIComponent(routeInfo.slug) + "/enrich/generate-steps", {
        method: "POST",
        body: {
          answers: answersPayload,
          extraNotes: skipAnswers ? "" : (state.extraNotes || "").trim(),
          includeTags: state.includeOrganizers,
          includeCategories: state.includeOrganizers,
          parseIngredients: state.parseIngredients,
          recipeUrlPath: routeInfo.urlPath,
        },
      })
        .then(function (data) {
          state.preview = data;
          state.selection = {
            applyLinks: true,
            applyDurations: true,
            applySummaries: true,
            applyDuplicateClears: true,
            applyGeneratedSteps: true,
            applyParsedIngredients: true,
            applyTags: true,
            applyCategories: true,
          };
          state.phase = "preview";
          render();
        })
        .catch(function (err) {
          state.phase = "error";
          state.errorMessage = err.message || "AI step generation failed.";
          state.errorCode = err.code || null;
          render();
        });
    }

    function runPreview() {
      if (state.generateSteps) {
        runClarifyingQuestions();
        return;
      }
      state.phase = "loading";
      state.errorMessage = null;
      state.errorCode = null;
      render();

      apiFetch("/__pocket/api/recipes/" + encodeURIComponent(routeInfo.slug) + "/enrich/preview", {
        method: "POST",
        body: {
          includeTags: state.includeOrganizers,
          includeCategories: state.includeOrganizers,
          parseIngredients: state.parseIngredients,
          recipeUrlPath: routeInfo.urlPath,
        },
      })
        .then(function (data) {
          state.preview = data;
          state.selection = {
            applyLinks: true,
            applyDurations: true,
            applySummaries: true,
            applyDuplicateClears: true,
            applyGeneratedSteps: true,
            applyParsedIngredients: true,
            applyTags: true,
            applyCategories: true,
          };
          state.phase = "preview";
          render();
        })
        .catch(function (err) {
          state.phase = "error";
          state.errorMessage = err.message || "AI enrichment failed.";
          state.errorCode = err.code || null;
          render();
        });
    }

    function runApply() {
      if (!state.preview || !state.preview.previewId) return;
      state.phase = "applying";
      render();

      apiFetch("/__pocket/api/recipes/" + encodeURIComponent(routeInfo.slug) + "/enrich/apply", {
        method: "POST",
        body: {
          previewId: state.preview.previewId,
          applyLinks: state.selection.applyLinks,
          applyDurations: state.selection.applyDurations,
          applySummaries: state.selection.applySummaries,
          applyDuplicateClears: state.selection.applyDuplicateClears,
          applyGeneratedSteps: state.selection.applyGeneratedSteps,
          applyParsedIngredients: state.selection.applyParsedIngredients,
          applyTags: state.selection.applyTags,
          applyCategories: state.selection.applyCategories,
        },
      })
        .then(function (data) {
          invalidateRecipeStatusCache(routeInfo.slug);
          state.appliedResult = data;
          state.phase = "applied";
          render();
        })
        .catch(function (err) {
          state.phase = "error";
          state.errorMessage = err.message || "Failed to apply enrichment.";
          state.errorCode = err.code || null;
          render();
        });
    }

    function runRevertEntry(entryId) {
      if (!entryId) return;
      state.confirmRevertPrev = false;
      state.phase = "reverting";
      render();

      apiFetch("/__pocket/api/ai-feed/" + encodeURIComponent(entryId) + "/revert", {
        method: "POST",
        body: {},
      })
        .then(function (data) {
          invalidateRecipeStatusCache(routeInfo.slug);
          state.revertedResult = data;
          state.phase = "reverted";
          render();
        })
        .catch(function (err) {
          state.phase = "error";
          state.errorMessage = err.message || "Failed to revert AI changes.";
          state.errorCode = err.code || null;
          render();
        });
    }

    function runRevertApplied() {
      var entryId = state.appliedResult && state.appliedResult.feedEntry && state.appliedResult.feedEntry.id;
      runRevertEntry(entryId);
    }

    function phaseMessage() {
      switch (state.phase) {
        case "asking":
        case "loading":
          return "Analyzing recipe\u2026";
        case "generating":
          return "Writing instruction steps\u2026";
        case "applying":
          return "Applying changes\u2026";
        case "reverting":
          return "Reverting changes\u2026";
        case "questions":
          return "A few questions before drafting steps.";
        case "preview":
          return state.preview && state.preview.hasChanges
            ? "Preview ready. " + computeFilteredPreview().summaryText
            : "No new enrichments found.";
        case "applied":
          return "Changes applied.";
        case "reverted":
          return "AI edit reverted.";
        case "error":
          return "Enrichment couldn't run. " + (state.errorMessage || "");
        default:
          return state.aiStatus && !state.aiStatus.aiEnabled ? "No AI provider configured." : "";
      }
    }

    function render(focusKey) {
      applyThemeClass(backdrop);
      keeper.clear();

      // Header
      var header = el("div", "pocket-modal-header");
      var titleGroup = el("div", "pocket-modal-title-group");
      var iconWrap = el("span", "pocket-accent-icon");
      iconWrap.appendChild(sparkleIcon(20));
      titleGroup.appendChild(iconWrap);

      var titleTextWrap = el("div", "pocket-modal-title-wrap");
      titleTextWrap.appendChild(el("h2", "pocket-modal-title", "Enrich with AI"));
      titleTextWrap.appendChild(el("div", "pocket-modal-subtitle", recipeTitle));
      titleGroup.appendChild(titleTextWrap);
      header.appendChild(titleGroup);

      if (!isBusyPhase()) {
        var closeBtn = el("button", "pocket-icon-btn");
        closeBtn.type = "button";
        closeBtn.setAttribute("aria-label", "Close");
        keyed(closeBtn, "close");
        closeBtn.appendChild(closeIcon(18));
        closeBtn.addEventListener("click", function () {
          document.removeEventListener("keydown", onKeyDown);
          closeEnrichModal(state.phase === "applied" || state.phase === "reverted");
        });
        header.appendChild(closeBtn);
      }
      modal.appendChild(header);

      // Body
      var body = el("div", "pocket-modal-body");

      if (state.phase === "ready") {
        if (state.aiStatus && !state.aiStatus.aiEnabled) {
          var warnBox = el("div", "pocket-callout pocket-callout--warn");
          warnBox.appendChild(
            el(
              "div",
              "pocket-callout-title",
              "No AI provider configured"
            )
          );
          warnBox.appendChild(
            el(
              "p",
              "pocket-callout-text",
              "Configure an AI provider in your Group Settings to manually enrich existing recipes."
            )
          );
          body.appendChild(warnBox);
        } else {
          var providerText = formatProviderLabel(state.aiStatus && state.aiStatus.provider);
          var metaRow = el("div", "pocket-meta-row");
          if (providerText) {
            metaRow.appendChild(el("span", "pocket-chip pocket-chip--accent", providerText));
          }
          if (state.aiStatus) {
            metaRow.appendChild(
              el(
                "span",
                "pocket-chip",
                state.aiStatus.enrichNonAiImportsEnabled
                  ? "Auto-enrich on import: ON"
                  : "Auto-enrich on import: OFF (manual run supported)"
              )
            );
          }
          if (metaRow.childNodes.length > 0) body.appendChild(metaRow);

          var hist = state.aiStatus && state.aiStatus.recipeHistory;
          if (hist && hist.totalRuns > 0 && hist.lastRun) {
            var histRun = hist.alreadyEnriched && hist.lastAppliedRun ? hist.lastAppliedRun : hist.lastRun;
            var histWhen = formatRelativeTime(histRun.updatedAt || histRun.timestamp);
            var histProv = formatProviderLabel(histRun.provider);
            var histCalloutCls = "pocket-callout pocket-callout--info";
            var histHeading = "Previously checked with AI";
            var histSub = histRun.summary || "";

            if (hist.alreadyEnriched) {
              histCalloutCls = "pocket-callout pocket-callout--success";
              if (histRun.kind === "import_ai") {
                histHeading = "Already imported with AI";
              } else if (histRun.kind === "enrich_auto") {
                histHeading = "Already auto-enriched on import";
              } else {
                histHeading = "Already enriched with AI";
              }
            } else if (histRun.status === "reverted") {
              histCalloutCls = "pocket-callout pocket-callout--warn";
              histHeading = "Previous AI edit was reverted";
              histSub = histRun.revertSummary || histRun.summary || "";
            } else if (histRun.status === "previewed") {
              histHeading = "Previously previewed (not applied)";
            } else if (histRun.status === "no_changes") {
              histHeading = "Previously checked — already up to date";
            } else if (histRun.status === "failed") {
              histCalloutCls = "pocket-callout pocket-callout--error";
              histHeading = "Last AI run failed";
            }

            var histBox = el("div", histCalloutCls);
            var histTop = el("div", "pocket-history-banner-top");
            var histTitleEl = el("div", "pocket-callout-title pocket-callout-title--icon");
            if (hist.alreadyEnriched) histTitleEl.appendChild(checkIcon(16));
            histTitleEl.appendChild(el("span", "", histHeading));
            histTop.appendChild(histTitleEl);

            if (histRun.canRevert) {
              if (state.confirmRevertPrev) {
                var revConfirmWrap = el("div", "pocket-history-revert-actions");
                var confirmPrevBtn = el("button", "pocket-btn pocket-btn--danger-sm", "Confirm revert");
                confirmPrevBtn.type = "button";
                confirmPrevBtn.addEventListener("click", function () {
                  runRevertEntry(histRun.id);
                });
                revConfirmWrap.appendChild(confirmPrevBtn);

                var cancelPrevBtn = el("button", "pocket-expand-btn pocket-expand-btn--muted", "Cancel");
                cancelPrevBtn.type = "button";
                keyed(cancelPrevBtn, "revert-cancel");
                cancelPrevBtn.addEventListener("click", function () {
                  state.confirmRevertPrev = false;
                  render("revert");
                });
                revConfirmWrap.appendChild(cancelPrevBtn);
                histTop.appendChild(revConfirmWrap);
              } else {
                var revertPrevBtn = el("button", "pocket-revert-btn");
                revertPrevBtn.type = "button";
                keyed(revertPrevBtn, "revert");
                revertPrevBtn.appendChild(undoIcon(13));
                revertPrevBtn.appendChild(el("span", "", "Revert"));
                revertPrevBtn.addEventListener("click", function () {
                  state.confirmRevertPrev = true;
                  render("revert-cancel");
                });
                histTop.appendChild(revertPrevBtn);
              }
            }
            histBox.appendChild(histTop);

            var histMetaParts = [];
            histMetaParts.push(kindLabel(histRun.kind));
            if (histWhen) histMetaParts.push(histWhen);
            if (histProv) histMetaParts.push(histProv);
            if (hist.totalRuns > 1) histMetaParts.push(hist.totalRuns + " AI runs");
            histBox.appendChild(el("div", "pocket-history-meta", histMetaParts.join(" · ")));

            if (histSub) {
              histBox.appendChild(el("p", "pocket-callout-text", histSub));
            }
            body.appendChild(histBox);
          }

          body.appendChild(
            el(
              "p",
              "pocket-lead",
              "Runs Mealie's AI enrichment pass on this recipe and shows you a summary of what will change before saving. Your photo, ratings, notes, and existing links stay untouched."
            )
          );

          var recipeMeta = state.aiStatus && state.aiStatus.recipeMeta;
          var hasSteps = !recipeMeta || recipeMeta.stepCount > 0;
          var unparsedCount = recipeMeta ? recipeMeta.unparsedIngredientCount || 0 : 0;

          var optsBox = el("div", "pocket-options-box");

          if (hasSteps) {
            var opt1 = el("label", "pocket-check-row pocket-check-row--static");
            var cb1 = document.createElement("input");
            cb1.type = "checkbox";
            cb1.checked = true;
            cb1.disabled = true;
            opt1.appendChild(cb1);
            var opt1Text = el("div", "pocket-check-text");
            opt1Text.appendChild(el("strong", "", "Enrich instruction steps"));
            opt1Text.appendChild(
              el(
                "span",
                "",
                "Link ingredients to each step, estimate step timers, and split valid step headings."
              )
            );
            opt1.appendChild(opt1Text);
            optsBox.appendChild(opt1);
          } else {
            var optGen = el("label", "pocket-check-row");
            var cbGen = document.createElement("input");
            cbGen.type = "checkbox";
            cbGen.checked = state.generateSteps;
            keyed(cbGen, "opt-steps");
            cbGen.addEventListener("change", function () {
              state.generateSteps = cbGen.checked;
              render();
            });
            optGen.appendChild(cbGen);
            var optGenText = el("div", "pocket-check-text");
            optGenText.appendChild(el("strong", "", "Generate cooking steps with AI"));
            optGenText.appendChild(
              el(
                "span",
                "",
                "AI reviews the ingredients, asks quick clarifying questions if anything is ambiguous (like juicing vs. blending), then drafts steps with ingredients linked."
              )
            );
            optGen.appendChild(optGenText);
            optsBox.appendChild(optGen);
          }

          if (unparsedCount > 0) {
            var optParse = el("label", "pocket-check-row");
            var cbParse = document.createElement("input");
            cbParse.type = "checkbox";
            cbParse.checked = state.parseIngredients;
            keyed(cbParse, "opt-parse");
            cbParse.addEventListener("change", function () {
              state.parseIngredients = cbParse.checked;
              render();
            });
            optParse.appendChild(cbParse);
            var optParseText = el("div", "pocket-check-text");
            optParseText.appendChild(
              el(
                "strong",
                "",
                "Parse " +
                  unparsedCount +
                  " unparsed " +
                  (unparsedCount === 1 ? "ingredient" : "ingredients") +
                  " with AI"
              )
            );
            optParseText.appendChild(
              el("span", "", "Extract structured quantities, units, foods, and notes using your AI provider.")
            );
            optParse.appendChild(optParseText);
            optsBox.appendChild(optParse);
          }

          var opt2 = el("label", "pocket-check-row");
          var cb2 = document.createElement("input");
          cb2.type = "checkbox";
          cb2.checked = state.includeOrganizers;
          keyed(cb2, "opt-organizers");
          cb2.addEventListener("change", function () {
            state.includeOrganizers = cb2.checked;
            render();
          });
          opt2.appendChild(cb2);
          var opt2Text = el("div", "pocket-check-text");
          opt2Text.appendChild(
            el("strong", "", hasSteps ? "Also suggest tags & categories" : "Suggest tags & categories")
          );
          opt2Text.appendChild(
            el("span", "", "Ask AI for matching tags and categories (only new ones are proposed; existing ones are kept).")
          );
          opt2.appendChild(opt2Text);
          optsBox.appendChild(opt2);

          body.appendChild(optsBox);
        }
      } else if (state.phase === "questions" && state.questionsData) {
        var qData = state.questionsData;
        var qMeta = el("div", "pocket-meta-row");
        var qProv = formatProviderLabel(qData.provider);
        if (qProv) qMeta.appendChild(el("span", "pocket-chip pocket-chip--accent", qProv));
        var qElapsed = formatElapsedMs(qData.durationMs);
        if (qElapsed) qMeta.appendChild(el("span", "pocket-chip", "Analyzed in " + qElapsed));
        if (qMeta.childNodes.length > 0) body.appendChild(qMeta);

        if (qData.intro) {
          body.appendChild(el("p", "pocket-lead", qData.intro));
        }

        var qList = el("div", "pocket-questions-list");
        for (var qi = 0; qi < (qData.questions || []).length; qi += 1) {
          (function (q, index) {
            var ans = state.questionAnswers[q.id] || { selected: [], customText: "" };
            state.questionAnswers[q.id] = ans;

            var qCard = el("div", "pocket-question-card");
            var qHead = el("div", "pocket-question-head");
            qHead.appendChild(el("span", "pocket-step-num", "Q" + (index + 1)));
            qHead.appendChild(el("span", "pocket-question-title", q.question));
            qCard.appendChild(qHead);

            if (q.hint) {
              qCard.appendChild(el("div", "pocket-question-hint", q.hint));
            }

            if (Array.isArray(q.options) && q.options.length > 0) {
              var optWrap = el("div", "pocket-question-options");
              optWrap.setAttribute("role", "group");
              optWrap.setAttribute("aria-label", q.question);
              for (var oi = 0; oi < q.options.length; oi += 1) {
                (function (optLabel) {
                  var isSel = ans.selected.indexOf(optLabel) !== -1;
                  var pill = el(
                    "button",
                    "pocket-q-option" + (isSel ? " is-selected" : ""),
                    optLabel
                  );
                  pill.type = "button";
                  pill.setAttribute("aria-pressed", String(isSel));
                  keyed(pill, "q-" + index + "-" + optLabel);
                  pill.addEventListener("click", function () {
                    if (q.multiSelect) {
                      var idx = ans.selected.indexOf(optLabel);
                      if (idx === -1) ans.selected.push(optLabel);
                      else ans.selected.splice(idx, 1);
                    } else {
                      ans.selected = ans.selected[0] === optLabel ? [] : [optLabel];
                    }
                    render();
                  });
                  optWrap.appendChild(pill);
                })(q.options[oi]);
              }
              qCard.appendChild(optWrap);
            }

            var customInput = document.createElement("input");
            customInput.type = "text";
            customInput.className = "pocket-text-input";
            customInput.placeholder = "Or type your own detail\u2026";
            customInput.setAttribute("aria-label", "Your own answer: " + q.question);
            customInput.value = ans.customText || "";
            customInput.addEventListener("input", function () {
              ans.customText = customInput.value;
            });
            qCard.appendChild(customInput);

            qList.appendChild(qCard);
          })(qData.questions[qi], qi);
        }
        body.appendChild(qList);

        var extraWrap = el("div", "pocket-extra-notes-wrap");
        extraWrap.appendChild(el("label", "pocket-extra-notes-label", "Anything else to mention? (optional)"));
        var extraInput = document.createElement("input");
        extraInput.type = "text";
        extraInput.className = "pocket-text-input";
        extraInput.placeholder = "e.g. peel the ginger first, serve chilled over ice\u2026";
        extraInput.setAttribute("aria-label", "Anything else to mention? (optional)");
        extraInput.value = state.extraNotes || "";
        extraInput.addEventListener("input", function () {
          state.extraNotes = extraInput.value;
        });
        extraWrap.appendChild(extraInput);
        body.appendChild(extraWrap);
      } else if (isBusyPhase()) {
        var loadBox = el("div", "pocket-loading-box");
        loadBox.appendChild(el("div", "pocket-spinner"));
        var providerLabel = formatProviderLabel(
          (state.preview && state.preview.provider) ||
            (state.questionsData && state.questionsData.provider) ||
            (state.aiStatus && state.aiStatus.provider)
        );
        var busyTitle = "Analyzing recipe" + (providerLabel ? " with " + providerLabel : "") + "\u2026";
        var busySub = "Previewing changes safely — nothing has been modified yet.";
        if (state.phase === "asking") {
          busyTitle = "Reviewing recipe" + (providerLabel ? " with " + providerLabel : "") + "\u2026";
          busySub = "Checking if any clarifying questions are needed before drafting steps.";
        } else if (state.phase === "generating") {
          busyTitle = "Writing instruction steps" + (providerLabel ? " with " + providerLabel : "") + "\u2026";
          busySub = "Drafting steps from your method and linking ingredients — nothing saved yet.";
        } else if (state.phase === "applying") {
          busyTitle = "Applying changes to recipe\u2026";
          busySub = "Updating recipe and recording this run in the AI Feed.";
        } else if (state.phase === "reverting") {
          busyTitle = "Reverting AI changes\u2026";
          busySub = "Restoring previous step links, timers, headings, ingredients, and organizers.";
        }
        loadBox.appendChild(el("div", "pocket-loading-title", busyTitle));
        loadBox.appendChild(el("div", "pocket-loading-sub", busySub));
        body.appendChild(loadBox);
      } else if (state.phase === "error") {
        var errBox = el("div", "pocket-callout pocket-callout--error");
        errBox.appendChild(el("div", "pocket-callout-title", "Enrichment couldn't run"));
        errBox.appendChild(el("p", "pocket-callout-text", state.errorMessage || "An error occurred."));
        body.appendChild(errBox);
      } else if (state.phase === "preview" && state.preview) {
        var p = state.preview;
        var meta = el("div", "pocket-meta-row");
        var prov = formatProviderLabel(p.provider);
        if (prov) meta.appendChild(el("span", "pocket-chip pocket-chip--accent", prov));
        var elapsed = formatElapsedMs(p.durationMs);
        if (elapsed) meta.appendChild(el("span", "pocket-chip", "Previewed in " + elapsed));
        body.appendChild(meta);

        if (!p.hasChanges) {
          var noChangeBox = el("div", "pocket-callout pocket-callout--info");
          noChangeBox.appendChild(el("div", "pocket-callout-title", "No new enrichments found"));
          noChangeBox.appendChild(
            el(
              "p",
              "pocket-callout-text",
              "Your instruction steps already have their ingredient links and timers, or AI did not detect additional details to add."
            )
          );
          body.appendChild(noChangeBox);
        } else {
          var filtered = computeFilteredPreview();

          var sumBanner = el("div", "pocket-summary-banner");
          sumBanner.appendChild(el("div", "pocket-summary-label", "What will change"));
          sumBanner.appendChild(el("div", "pocket-summary-text", filtered.summaryText));
          body.appendChild(sumBanner);

          // Category selection toggles
          var togglesWrap = el("div", "pocket-toggle-chips");
          var toggleDefs = [
            {
              key: "applyGeneratedSteps",
              show: Array.isArray(p.generatedSteps) && p.generatedSteps.length > 0,
              label:
                "Generated steps (+" + (p.generatedSteps ? p.generatedSteps.length : 0) + ")",
            },
            {
              key: "applyLinks",
              show: p.stats && p.stats.ingredientsLinked > 0,
              label:
                "Ingredient links (+" +
                ((p.stats && p.stats.ingredientsLinked) || 0) +
                ")",
            },
            {
              key: "applyDurations",
              show: p.stats && p.stats.durationsAdded > 0,
              label: "Step timers (+" + ((p.stats && p.stats.durationsAdded) || 0) + ")",
            },
            {
              key: "applySummaries",
              show: p.stats && p.stats.summariesAdded > 0,
              label: "Split step titles (+" + ((p.stats && p.stats.summariesAdded) || 0) + ")",
            },
            {
              key: "applyDuplicateClears",
              show: p.stats && p.stats.duplicateSummariesCleared > 0,
              label:
                "Remove duplicate titles (" +
                ((p.stats && p.stats.duplicateSummariesCleared) || 0) +
                ")",
            },
            {
              key: "applyParsedIngredients",
              show: Array.isArray(p.parsedIngredients) && p.parsedIngredients.length > 0,
              label:
                "Parsed ingredients (+" + (p.parsedIngredients ? p.parsedIngredients.length : 0) + ")",
            },
            {
              key: "applyTags",
              show: Array.isArray(p.addedTags) && p.addedTags.length > 0,
              label: "Tags (+" + (p.addedTags ? p.addedTags.length : 0) + ")",
            },
            {
              key: "applyCategories",
              show: Array.isArray(p.addedCategories) && p.addedCategories.length > 0,
              label: "Categories (+" + (p.addedCategories ? p.addedCategories.length : 0) + ")",
            },
          ];

          for (var t = 0; t < toggleDefs.length; t += 1) {
            (function (def) {
              if (!def.show) return;
              var pill = el(
                "label",
                "pocket-toggle-chip" + (state.selection[def.key] ? " is-active" : "")
              );
              var input = document.createElement("input");
              input.type = "checkbox";
              input.checked = Boolean(state.selection[def.key]);
              keyed(input, "sel-" + def.key);
              input.addEventListener("change", function () {
                state.selection[def.key] = input.checked;
                render();
              });
              pill.appendChild(input);
              pill.appendChild(el("span", "", def.label));
              togglesWrap.appendChild(pill);
            })(toggleDefs[t]);
          }
          if (togglesWrap.childNodes.length > 0) body.appendChild(togglesWrap);

          if (filtered.generatedSteps.length > 0) {
            body.appendChild(renderGeneratedStepsList(filtered.generatedSteps));
          }

          if (filtered.steps.length > 0) {
            body.appendChild(renderStepDiffList(filtered.steps));
          }

          if (filtered.parsedIngs.length > 0) {
            body.appendChild(renderParsedIngredientsList(filtered.parsedIngs));
          }

          if (filtered.tags.length > 0 || filtered.cats.length > 0) {
            var orgBox = el("div", "pocket-diff-step");
            orgBox.appendChild(el("div", "pocket-step-num", "Organizers"));
            var orgPills = el("div", "pocket-diff-pills");
            for (var tg = 0; tg < filtered.tags.length; tg += 1) {
              orgPills.appendChild(
                el("span", "pocket-diff-pill pocket-diff-pill--ing", "+ Tag: " + filtered.tags[tg])
              );
            }
            for (var ct = 0; ct < filtered.cats.length; ct += 1) {
              orgPills.appendChild(
                el(
                  "span",
                  "pocket-diff-pill pocket-diff-pill--heading",
                  "+ Category: " + filtered.cats[ct]
                )
              );
            }
            orgBox.appendChild(orgPills);
            body.appendChild(orgBox);
          }
        }
      } else if (state.phase === "applied" && state.appliedResult) {
        var appliedBanner = el("div", "pocket-callout pocket-callout--success");
        var okTitle = el("div", "pocket-callout-title pocket-callout-title--icon");
        okTitle.appendChild(checkIcon(18));
        okTitle.appendChild(el("span", "", "Changes applied"));
        appliedBanner.appendChild(okTitle);
        appliedBanner.appendChild(
          el("p", "pocket-callout-text", state.appliedResult.summary || "Recipe updated.")
        );
        body.appendChild(appliedBanner);

        var appliedGenerated =
          state.appliedResult.details && Array.isArray(state.appliedResult.details.generatedSteps)
            ? state.appliedResult.details.generatedSteps
            : [];
        if (appliedGenerated.length > 0) {
          body.appendChild(renderGeneratedStepsList(appliedGenerated));
        }
        var appliedSteps =
          state.appliedResult.details && Array.isArray(state.appliedResult.details.steps)
            ? state.appliedResult.details.steps
            : [];
        if (appliedSteps.length > 0) {
          body.appendChild(renderStepDiffList(appliedSteps));
        }
        var appliedParsed =
          state.appliedResult.details && Array.isArray(state.appliedResult.details.parsedIngredients)
            ? state.appliedResult.details.parsedIngredients
            : [];
        if (appliedParsed.length > 0) {
          body.appendChild(renderParsedIngredientsList(appliedParsed));
        }
      } else if (state.phase === "reverted" && state.revertedResult) {
        var revBanner = el("div", "pocket-callout pocket-callout--warn");
        var revTitle = el("div", "pocket-callout-title pocket-callout-title--icon");
        revTitle.appendChild(undoIcon(16));
        revTitle.appendChild(el("span", "", "AI edit reverted"));
        revBanner.appendChild(revTitle);
        revBanner.appendChild(
          el("p", "pocket-callout-text", state.revertedResult.summary || "Recipe restored.")
        );
        body.appendChild(revBanner);
      }

      modal.appendChild(body);

      // Footer
      var footer = el("div", "pocket-modal-footer");

      if (state.phase === "ready") {
        var feedLinkBtn = el("button", "pocket-btn pocket-btn--ghost", "AI Feed");
        feedLinkBtn.type = "button";
        keyed(feedLinkBtn, "feed");
        feedLinkBtn.addEventListener("click", function () {
          document.removeEventListener("keydown", onKeyDown);
          closeEnrichModal(false);
          openAiFeedDrawer();
        });
        footer.appendChild(feedLinkBtn);

        var rightReady = el("div", "pocket-footer-right");
        var cancelBtn = el("button", "pocket-btn pocket-btn--secondary", "Cancel");
        cancelBtn.type = "button";
        keyed(cancelBtn, "cancel");
        cancelBtn.addEventListener("click", function () {
          document.removeEventListener("keydown", onKeyDown);
          closeEnrichModal(false);
        });
        rightReady.appendChild(cancelBtn);

        if (state.aiStatus && !state.aiStatus.aiEnabled) {
          var settingsLink = el("a", "pocket-btn pocket-btn--primary", "Open Group Settings");
          settingsLink.href = "/group";
          rightReady.appendChild(settingsLink);
        } else {
          var metaReady = state.aiStatus && state.aiStatus.recipeMeta;
          var hasStepsReady = !metaReady || metaReady.stepCount > 0;
          var canRunReady =
            hasStepsReady || state.generateSteps || state.includeOrganizers || state.parseIngredients;
          var alreadyDone = Boolean(
            state.aiStatus &&
              state.aiStatus.recipeHistory &&
              state.aiStatus.recipeHistory.alreadyEnriched
          );
          var primaryLabel = state.generateSteps
            ? "Ask AI & Preview"
            : alreadyDone
              ? "Check for more changes"
              : "Preview changes";
          var previewBtn = el("button", "pocket-btn pocket-btn--primary", primaryLabel);
          previewBtn.type = "button";
          keyed(previewBtn, "run");
          previewBtn.disabled = !canRunReady;
          previewBtn.addEventListener("click", runPreview);
          rightReady.appendChild(previewBtn);
        }
        footer.appendChild(rightReady);
      } else if (state.phase === "questions") {
        var backQBtn = el("button", "pocket-btn pocket-btn--ghost", "\u2190 Back");
        backQBtn.type = "button";
        backQBtn.addEventListener("click", function () {
          state.phase = "ready";
          render();
        });
        footer.appendChild(backQBtn);

        var rightQ = el("div", "pocket-footer-right");
        var skipQBtn = el("button", "pocket-btn pocket-btn--secondary", "Skip & generate");
        skipQBtn.type = "button";
        skipQBtn.addEventListener("click", function () {
          runGenerateSteps(true);
        });
        rightQ.appendChild(skipQBtn);

        var genBtn = el("button", "pocket-btn pocket-btn--primary", "Generate steps & Preview");
        genBtn.type = "button";
        genBtn.addEventListener("click", function () {
          runGenerateSteps(false);
        });
        rightQ.appendChild(genBtn);
        footer.appendChild(rightQ);
      } else if (state.phase === "error") {
        var errFeedBtn = el("button", "pocket-btn pocket-btn--ghost", "View AI Feed");
        errFeedBtn.type = "button";
        errFeedBtn.addEventListener("click", function () {
          document.removeEventListener("keydown", onKeyDown);
          closeEnrichModal(false);
          openAiFeedDrawer();
        });
        footer.appendChild(errFeedBtn);

        var rightErr = el("div", "pocket-footer-right");
        if (state.errorCode === "NO_AI_PROVIDER" || state.errorCode === "ENRICH_DISABLED") {
          var gsLink = el("a", "pocket-btn pocket-btn--secondary", "Group Settings");
          gsLink.href = "/group";
          rightErr.appendChild(gsLink);
        }
        var retryBtn = el("button", "pocket-btn pocket-btn--primary", "Try again");
        retryBtn.type = "button";
        retryBtn.addEventListener("click", runPreview);
        rightErr.appendChild(retryBtn);
        footer.appendChild(rightErr);
      } else if (state.phase === "preview" && state.preview) {
        var viewFeedBtn = el("button", "pocket-btn pocket-btn--ghost", "AI Feed");
        viewFeedBtn.type = "button";
        viewFeedBtn.addEventListener("click", function () {
          document.removeEventListener("keydown", onKeyDown);
          closeEnrichModal(false);
          openAiFeedDrawer();
        });
        footer.appendChild(viewFeedBtn);

        var rightPrev = el("div", "pocket-footer-right");
        var rerunBtn = el("button", "pocket-btn pocket-btn--secondary", "Re-run");
        rerunBtn.type = "button";
        rerunBtn.addEventListener("click", runPreview);
        rightPrev.appendChild(rerunBtn);

        if (state.preview.hasChanges) {
          var filteredNow = computeFilteredPreview();
          var applyBtn = el("button", "pocket-btn pocket-btn--primary", "Apply changes");
          applyBtn.type = "button";
          applyBtn.disabled = !filteredNow || filteredNow.totalSelected === 0;
          applyBtn.addEventListener("click", runApply);
          rightPrev.appendChild(applyBtn);
        } else {
          var doneNoChange = el("button", "pocket-btn pocket-btn--primary", "Close");
          doneNoChange.type = "button";
          doneNoChange.addEventListener("click", function () {
            document.removeEventListener("keydown", onKeyDown);
            closeEnrichModal(false);
          });
          rightPrev.appendChild(doneNoChange);
        }
        footer.appendChild(rightPrev);
      } else if (state.phase === "applied") {
        var appliedFeedBtn = el("button", "pocket-btn pocket-btn--ghost", "View AI Feed");
        appliedFeedBtn.type = "button";
        appliedFeedBtn.addEventListener("click", function () {
          document.removeEventListener("keydown", onKeyDown);
          closeEnrichModal(false);
          openAiFeedDrawer();
        });
        footer.appendChild(appliedFeedBtn);

        var rightDone = el("div", "pocket-footer-right");
        if (state.appliedResult && state.appliedResult.feedEntry && state.appliedResult.feedEntry.canRevert) {
          var undoBtn = el("button", "pocket-btn pocket-btn--secondary");
          undoBtn.type = "button";
          undoBtn.appendChild(undoIcon(15));
          undoBtn.appendChild(el("span", "", "Revert"));
          undoBtn.addEventListener("click", runRevertApplied);
          rightDone.appendChild(undoBtn);
        }
        var doneBtn = el("button", "pocket-btn pocket-btn--primary", "Done & Refresh");
        doneBtn.type = "button";
        doneBtn.addEventListener("click", function () {
          document.removeEventListener("keydown", onKeyDown);
          closeEnrichModal(true);
        });
        rightDone.appendChild(doneBtn);
        footer.appendChild(rightDone);
      } else if (state.phase === "reverted") {
        var revFeedBtn = el("button", "pocket-btn pocket-btn--ghost", "View AI Feed");
        revFeedBtn.type = "button";
        revFeedBtn.addEventListener("click", function () {
          document.removeEventListener("keydown", onKeyDown);
          closeEnrichModal(false);
          openAiFeedDrawer();
        });
        footer.appendChild(revFeedBtn);

        var rightRev = el("div", "pocket-footer-right");
        var doneRevBtn = el("button", "pocket-btn pocket-btn--primary", "Done & Refresh");
        doneRevBtn.type = "button";
        doneRevBtn.addEventListener("click", function () {
          document.removeEventListener("keydown", onKeyDown);
          closeEnrichModal(true);
        });
        rightRev.appendChild(doneRevBtn);
        footer.appendChild(rightRev);
      }

      if (footer.childNodes.length > 0) modal.appendChild(footer);
      keeper.restore(state.phase, focusKey);
      keeper.announce(phaseMessage());
    }

    activeModalBackdrop = backdrop;
    activeModalKeeper = keeper;
    document.body.appendChild(backdrop);
    render();
    keeper.focusPanel();

    apiFetch("/__pocket/api/ai-status?slug=" + encodeURIComponent(routeInfo.slug))
      .then(function (status) {
        state.aiStatus = status;
        if (!state.optionsInitialized && status && status.recipeMeta) {
          state.optionsInitialized = true;
          if (status.recipeMeta.stepCount === 0) {
            state.generateSteps = true;
            state.includeOrganizers = true;
            state.parseIngredients = (status.recipeMeta.unparsedIngredientCount || 0) > 0;
          }
        }
        recipeStatusCache[routeInfo.slug] = { status: status, fetchedAt: Date.now() };
        applyRecipeButtonStatus(routeInfo.slug, status);
        if (state.phase === "ready") render();
      })
      .catch(function () {
        // Ignore status prefetch errors; preview endpoint reports actionable errors.
      });
  }

  // =========================================================================
  // 2. AI Feed Slide-Over Drawer
  // =========================================================================
  var activeFeedBackdrop = null;
  var activeFeedKeeper = null;

  function closeAiFeedDrawer() {
    if (activeFeedBackdrop && activeFeedBackdrop.parentNode) {
      activeFeedBackdrop.parentNode.removeChild(activeFeedBackdrop);
    }
    activeFeedBackdrop = null;
    if (activeFeedKeeper) activeFeedKeeper.returnFocus();
    activeFeedKeeper = null;
  }

  function kindLabel(kind) {
    switch (kind) {
      case "enrich_manual":
        return "Manual Enrich";
      case "enrich_auto":
        return "Auto Enrich";
      case "import_ai":
        return "AI Import";
      case "parse_ai":
        return "AI Parser";
      case "provider_test":
        return "Provider Test";
      case "prompt_defaults":
        return "AI Prompts";
      case "meal_types":
        return "Meal Types";
      case "clarify_ai":
        return "AI Questions";
      default:
        return "AI Run";
    }
  }

  function statusMeta(status) {
    switch (status) {
      case "applied":
        return { label: "Applied", cls: "pocket-badge--success" };
      case "completed":
        return { label: "Completed", cls: "pocket-badge--success" };
      case "previewed":
        return { label: "Previewed", cls: "pocket-badge--info" };
      case "no_changes":
        return { label: "Up to date", cls: "pocket-badge--muted" };
      case "reverted":
        return { label: "Reverted", cls: "pocket-badge--warn" };
      case "failed":
        return { label: "Failed", cls: "pocket-badge--error" };
      default:
        return { label: status || "Done", cls: "pocket-badge--muted" };
    }
  }

  function matchesFilter(entry, filterKey) {
    if (filterKey === "all") return true;
    if (filterKey === "enrich") {
      return entry.kind === "enrich_manual" || entry.kind === "enrich_auto";
    }
    if (filterKey === "import") return entry.kind === "import_ai";
    if (filterKey === "parse") return entry.kind === "parse_ai";
    if (filterKey === "error") return entry.status === "failed";
    return true;
  }

  function openAiFeedDrawer() {
    closeAiFeedDrawer();

    var state = {
      loading: true,
      error: null,
      entries: [],
      aiSettings: null,
      promptStatus: null,
      canManage: false,
      promptBusy: false,
      filter: "all",
      confirmClear: false,
      notice: "",
      confirmRevertId: null,
      revertingId: null,
      revertErrorById: {},
      needsPageReload: false,
      expandedIds: {},
    };

    var backdrop = el("div", "pocket-drawer-backdrop");
    applyThemeClass(backdrop);

    var drawer = el("aside", "pocket-drawer");
    backdrop.appendChild(drawer);
    var keeper = createPanelKeeper(
      drawer,
      "AI Feed",
      ".pocket-drawer-body",
      "#pocket-ai-feed-nav-item"
    );

    function closeDrawerClean() {
      document.removeEventListener("keydown", onKeyDown);
      var shouldReload = state.needsPageReload;
      closeAiFeedDrawer();
      if (shouldReload) window.location.reload();
    }

    function onKeyDown(e) {
      if (e.key === "Tab" && activeFeedBackdrop === backdrop) keeper.trapTab(e);
      if (e.key === "Escape" && activeFeedBackdrop === backdrop) {
        closeDrawerClean();
      }
    }
    document.addEventListener("keydown", onKeyDown);

    backdrop.addEventListener("click", function (e) {
      if (e.target === backdrop) {
        closeDrawerClean();
      }
    });

    function revertFeedEntry(entry) {
      state.confirmRevertId = null;
      state.revertingId = entry.id;
      delete state.revertErrorById[entry.id];
      render();

      apiFetch("/__pocket/api/ai-feed/" + encodeURIComponent(entry.id) + "/revert", {
        method: "POST",
        body: {},
      })
        .then(function (data) {
          state.revertingId = null;
          if (data && data.slug) invalidateRecipeStatusCache(data.slug);
          if (data && data.feedEntry) {
            for (var k = 0; k < state.entries.length; k += 1) {
              if (state.entries[k].id === entry.id) {
                state.entries[k] = data.feedEntry;
                break;
              }
            }
          }
          var currentRoute = getRecipeRouteInfo();
          if (currentRoute && data && data.slug && currentRoute.slug === data.slug) {
            state.needsPageReload = true;
          }
          state.notice = "Edit reverted.";
          render("expand-" + entry.id);
        })
        .catch(function (err) {
          state.revertingId = null;
          state.revertErrorById[entry.id] = err.message || "Could not revert this edit.";
          state.notice = state.revertErrorById[entry.id];
          render("revert-" + entry.id);
        });
    }

    function loadFeed() {
      state.loading = true;
      state.error = null;
      state.confirmClear = false;
      state.notice = "";
      render();

      apiFetch("/__pocket/api/ai-feed?limit=150")
        .then(function (data) {
          state.entries = Array.isArray(data && data.entries) ? data.entries : [];
          state.aiSettings = (data && data.aiSettings) || null;
          state.promptStatus = (data && data.promptStatus) || null;
          state.canManage = Boolean(data && data.canManage);
          state.loading = false;
          render();
        })
        .catch(function (err) {
          state.loading = false;
          state.error = err.message || "Could not load AI feed.";
          render();
        });
    }

    function updatePromptsPreset(action) {
      state.promptBusy = true;
      state.error = null;
      render();
      apiFetch("/__pocket/api/ai-prompts/" + action, {
        method: "POST",
        body: {},
      })
        .then(function (data) {
          state.promptBusy = false;
          if (data && data.promptStatus) state.promptStatus = data.promptStatus;
          loadFeed();
        })
        .catch(function (err) {
          state.promptBusy = false;
          state.error = err.message || "Could not update AI prompts.";
          render();
        });
    }

    function clearFeed() {
      apiFetch("/__pocket/api/ai-feed", { method: "DELETE" })
        .then(function () {
          state.entries = [];
          state.confirmClear = false;
          state.notice = "AI Feed cleared.";
          render();
        })
        .catch(function (err) {
          state.error = err.message || "Could not clear AI feed.";
          state.confirmClear = false;
          render();
        });
    }

    function runRevertEntry(entryId) {
      if (!entryId) return;
      state.confirmRevertPrev = false;
      state.phase = "reverting";
      render();

      apiFetch("/__pocket/api/ai-feed/" + encodeURIComponent(entryId) + "/revert", {
        method: "POST",
        body: {},
      })
        .then(function (data) {
          invalidateRecipeStatusCache(routeInfo.slug);
          state.revertedResult = data;
          state.phase = "reverted";
          render();
        })
        .catch(function (err) {
          state.phase = "error";
          state.errorMessage = err.message || "Failed to revert AI changes.";
          state.errorCode = err.code || null;
          render();
        });
    }

    function runRevertApplied() {
      var entryId = state.appliedResult && state.appliedResult.feedEntry && state.appliedResult.feedEntry.id;
      runRevertEntry(entryId);
    }

    function feedMessage() {
      if (state.loading) return "Loading AI activity\u2026";
      if (state.error) return "Could not load feed. " + state.error;
      if (state.confirmClear) return "Clear all AI Feed entries?";
      if (state.confirmRevertId) return "Revert this edit?";
      if (state.revertingId) return "Reverting\u2026";
      if (state.notice) return state.notice;
      var count = state.entries.filter(function (item) {
        return matchesFilter(item, state.filter);
      }).length;
      return count + (count === 1 ? " entry" : " entries");
    }

    function render(focusKey) {
      applyThemeClass(backdrop);
      keeper.clear();

      // Drawer header
      var header = el("div", "pocket-drawer-header");
      var left = el("div", "pocket-modal-title-group");
      var iconBox = el("span", "pocket-accent-icon");
      iconBox.appendChild(feedIcon(19));
      left.appendChild(iconBox);

      var titleWrap = el("div", "pocket-modal-title-wrap");
      titleWrap.appendChild(el("h2", "pocket-modal-title", "AI Feed"));
      var statusSub = "Activity & enrichment log";
      if (state.aiSettings) {
        if (!state.aiSettings.aiEnabled) {
          statusSub = "No AI provider configured";
        } else {
          var prov = formatProviderLabel(state.aiSettings.provider);
          statusSub =
            (prov ? prov + " · " : "") +
            "Auto-enrich " +
            (state.aiSettings.enrichNonAiImportsEnabled ? "ON" : "OFF");
        }
      }
      titleWrap.appendChild(el("div", "pocket-modal-subtitle", statusSub));
      left.appendChild(titleWrap);
      header.appendChild(left);

      var actions = el("div", "pocket-drawer-actions");

      var refreshBtn = el("button", "pocket-icon-btn");
      refreshBtn.type = "button";
      refreshBtn.title = "Refresh";
      refreshBtn.setAttribute("aria-label", "Refresh AI Feed");
      refreshBtn.appendChild(refreshIcon(16));
      keyed(refreshBtn, "refresh");
      refreshBtn.addEventListener("click", loadFeed);
      actions.appendChild(refreshBtn);

      if (state.entries.length > 0) {
        if (state.confirmClear) {
          var confirmBtn = el("button", "pocket-btn pocket-btn--danger-sm", "Clear all?");
          confirmBtn.type = "button";
          confirmBtn.addEventListener("click", clearFeed);
          actions.appendChild(confirmBtn);

          // Sits where the trash icon was, so a double-click cancels instead of clearing.
          var cancelClearBtn = el("button", "pocket-expand-btn pocket-expand-btn--muted", "Cancel");
          cancelClearBtn.type = "button";
          keyed(cancelClearBtn, "clear-cancel");
          cancelClearBtn.addEventListener("click", function () {
            state.confirmClear = false;
            render("clear");
          });
          actions.appendChild(cancelClearBtn);
        } else {
          var clearBtn = el("button", "pocket-icon-btn");
          clearBtn.type = "button";
          keyed(clearBtn, "clear");
          clearBtn.title = "Clear AI Feed";
          clearBtn.setAttribute("aria-label", "Clear AI Feed");
          clearBtn.appendChild(trashIcon(16));
          clearBtn.addEventListener("click", function () {
            state.confirmClear = true;
            render("clear-cancel");
          });
          actions.appendChild(clearBtn);
        }
      }

      var closeBtn = el("button", "pocket-icon-btn");
      closeBtn.type = "button";
      keyed(closeBtn, "close");
      closeBtn.title = "Close";
      closeBtn.setAttribute("aria-label", "Close AI Feed");
      closeBtn.appendChild(closeIcon(18));
      closeBtn.addEventListener("click", closeDrawerClean);
      actions.appendChild(closeBtn);

      header.appendChild(actions);
      drawer.appendChild(header);

      // Filter pills
      var filters = el("div", "pocket-feed-filters");
      var filterDefs = [
        { key: "all", label: "All" },
        { key: "enrich", label: "Enrichments" },
        { key: "import", label: "AI Imports" },
        { key: "parse", label: "Parsing" },
        { key: "error", label: "Errors" },
      ];
      for (var f = 0; f < filterDefs.length; f += 1) {
        (function (def) {
          var count = 0;
          for (var c = 0; c < state.entries.length; c += 1) {
            if (matchesFilter(state.entries[c], def.key)) count += 1;
          }
          var btn = el(
            "button",
            "pocket-filter-pill" + (state.filter === def.key ? " is-active" : "")
          );
          btn.type = "button";
          btn.setAttribute("aria-pressed", String(state.filter === def.key));
          keyed(btn, "filter-" + def.key);
          btn.textContent = def.label + (count > 0 ? " (" + count + ")" : "");
          btn.addEventListener("click", function () {
            state.filter = def.key;
            state.notice = "";
            render();
          });
          filters.appendChild(btn);
        })(filterDefs[f]);
      }
      drawer.appendChild(filters);

      // Content area
      var content = el("div", "pocket-drawer-body");

      if (state.loading) {
        var loading = el("div", "pocket-loading-box");
        loading.appendChild(el("div", "pocket-spinner"));
        loading.appendChild(el("div", "pocket-loading-sub", "Loading AI activity\u2026"));
        content.appendChild(loading);
      } else if (state.error) {
        var err = el("div", "pocket-callout pocket-callout--error");
        err.appendChild(el("div", "pocket-callout-title", "Could not load feed"));
        err.appendChild(el("p", "pocket-callout-text", state.error));
        content.appendChild(err);
      } else {
        var visible = state.entries.filter(function (item) {
          return matchesFilter(item, state.filter);
        });

        if (visible.length === 0) {
          var empty = el("div", "pocket-empty-state");
          var emptyIcon = el("div", "pocket-empty-icon");
          emptyIcon.appendChild(sparkleIcon(28));
          empty.appendChild(emptyIcon);
          empty.appendChild(
            el(
              "div",
              "pocket-empty-title",
              state.entries.length === 0 ? "No AI activity yet" : "No matching entries"
            )
          );
          empty.appendChild(
            el(
              "p",
              "pocket-empty-sub",
              state.entries.length === 0
                ? "Manual recipe enrichments, automatic import enrichments, AI imports, and AI ingredient parses will appear here with a summary of what changed."
                : "Try selecting another filter above."
            )
          );
          content.appendChild(empty);
        } else {
          var list = el("div", "pocket-feed-list");
          for (var i = 0; i < visible.length; i += 1) {
            (function (entry) {
              var card = el("article", "pocket-feed-card");

              var top = el("div", "pocket-feed-card-top");
              var badges = el("div", "pocket-feed-badges");
              badges.appendChild(el("span", "pocket-badge pocket-badge--kind", kindLabel(entry.kind)));
              var sm = statusMeta(entry.status);
              badges.appendChild(el("span", "pocket-badge " + sm.cls, sm.label));
              top.appendChild(badges);

              var timeEl = el("span", "pocket-feed-time", formatRelativeTime(entry.updatedAt || entry.timestamp));
              if (entry.timestamp) {
                try {
                  timeEl.title = new Date(entry.timestamp).toLocaleString();
                } catch (_) {
                  timeEl.title = entry.timestamp;
                }
              }
              top.appendChild(timeEl);
              card.appendChild(top);

              if (entry.recipe && entry.recipe.name) {
                var recRow = el("div", "pocket-feed-recipe-row");
                if (entry.recipe.urlPath) {
                  var link = el("a", "pocket-feed-recipe-link", entry.recipe.name);
                  link.href = entry.recipe.urlPath;
                  link.addEventListener("click", function () {
                    document.removeEventListener("keydown", onKeyDown);
                    closeAiFeedDrawer();
                  });
                  recRow.appendChild(link);
                } else {
                  recRow.appendChild(el("span", "pocket-feed-recipe-name", entry.recipe.name));
                }
                card.appendChild(recRow);
              }

              if (entry.summary) {
                card.appendChild(el("div", "pocket-feed-summary", entry.summary));
              }

              if (entry.status === "reverted" && entry.revertSummary) {
                var revNote = el("div", "pocket-feed-revert-note");
                revNote.appendChild(undoIcon(13));
                revNote.appendChild(el("span", "", "Reverted: " + entry.revertSummary));
                card.appendChild(revNote);
              }

              if (state.revertErrorById[entry.id]) {
                card.appendChild(
                  el("div", "pocket-feed-error-text", state.revertErrorById[entry.id])
                );
              }

              var metaLine = el("div", "pocket-feed-meta");
              var provStr = formatProviderLabel(entry.provider);
              if (provStr) metaLine.appendChild(el("span", "pocket-feed-meta-item", provStr));
              var durStr = formatElapsedMs(entry.durationMs);
              if (durStr) metaLine.appendChild(el("span", "pocket-feed-meta-item", durStr));

              var metaActions = el("div", "pocket-feed-meta-actions");

              if (entry.canRevert) {
                if (state.revertingId === entry.id) {
                  metaActions.appendChild(el("span", "pocket-feed-meta-item", "Reverting\u2026"));
                } else if (state.confirmRevertId === entry.id) {
                  var confirmRevBtn = el("button", "pocket-btn pocket-btn--danger-sm", "Confirm revert");
                  confirmRevBtn.type = "button";
                  confirmRevBtn.addEventListener("click", function () {
                    revertFeedEntry(entry);
                  });
                  metaActions.appendChild(confirmRevBtn);

                  var cancelRevBtn = el("button", "pocket-expand-btn pocket-expand-btn--muted", "Cancel");
                  cancelRevBtn.type = "button";
                  keyed(cancelRevBtn, "revert-cancel-" + entry.id);
                  cancelRevBtn.addEventListener("click", function () {
                    state.confirmRevertId = null;
                    render("revert-" + entry.id);
                  });
                  metaActions.appendChild(cancelRevBtn);
                } else {
                  var revBtn = el("button", "pocket-revert-btn");
                  revBtn.type = "button";
                  keyed(revBtn, "revert-" + entry.id);
                  revBtn.appendChild(undoIcon(13));
                  revBtn.appendChild(el("span", "", "Revert"));
                  revBtn.addEventListener("click", function () {
                    state.confirmRevertId = entry.id;
                    render("revert-cancel-" + entry.id);
                  });
                  metaActions.appendChild(revBtn);
                }
              }

              var details = entry.details || {};
              var hasGenSteps =
                Array.isArray(details.generatedSteps) && details.generatedSteps.length > 0;
              var hasSteps = Array.isArray(details.steps) && details.steps.length > 0;
              var hasParsed =
                Array.isArray(details.parsedIngredients) && details.parsedIngredients.length > 0;
              var hasTags = Array.isArray(details.addedTags) && details.addedTags.length > 0;
              var hasCats = Array.isArray(details.addedCategories) && details.addedCategories.length > 0;
              var hasError = typeof details.error === "string" && details.error.length > 0;
              var hasMeals = Array.isArray(details.mealTypes) && details.mealTypes.length > 0;
              var hasDetails = hasMeals || hasGenSteps || hasSteps || hasParsed || hasTags || hasCats || hasError;

              if (hasDetails) {
                var expanded = Boolean(state.expandedIds[entry.id]);
                var expandBtn = el(
                  "button",
                  "pocket-expand-btn" + (expanded ? " is-open" : "")
                );
                expandBtn.type = "button";
                expandBtn.setAttribute("aria-expanded", String(expanded));
                keyed(expandBtn, "expand-" + entry.id);
                expandBtn.appendChild(
                  el("span", "", expanded ? "Hide details" : hasError ? "View error" : "What changed")
                );
                expandBtn.appendChild(chevronIcon(14));
                expandBtn.addEventListener("click", function () {
                  state.expandedIds[entry.id] = !state.expandedIds[entry.id];
                  render();
                });
                metaActions.appendChild(expandBtn);
              }

              if (metaActions.childNodes.length > 0) metaLine.appendChild(metaActions);

              if (metaLine.childNodes.length > 0) card.appendChild(metaLine);

              if (hasDetails && state.expandedIds[entry.id]) {
                var detailBox = el("div", "pocket-feed-details");
                if (hasError) {
                  detailBox.appendChild(el("div", "pocket-feed-error-text", details.error));
                }
                if (hasMeals) {
                  details.mealTypes.forEach(function (line) {
                    detailBox.appendChild(el("div", "pocket-meal-note", line));
                  });
                }
                if (hasGenSteps) {
                  detailBox.appendChild(renderGeneratedStepsList(details.generatedSteps));
                }
                if (hasSteps) {
                  detailBox.appendChild(renderStepDiffList(details.steps));
                }
                if (hasParsed) {
                  detailBox.appendChild(renderParsedIngredientsList(details.parsedIngredients));
                }
                if (hasTags || hasCats) {
                  var orgPills = el("div", "pocket-diff-pills pocket-feed-org-pills");
                  for (var t = 0; t < (details.addedTags || []).length; t += 1) {
                    orgPills.appendChild(
                      el("span", "pocket-diff-pill pocket-diff-pill--ing", "+ Tag: " + details.addedTags[t])
                    );
                  }
                  for (var c = 0; c < (details.addedCategories || []).length; c += 1) {
                    orgPills.appendChild(
                      el(
                        "span",
                        "pocket-diff-pill pocket-diff-pill--heading",
                        "+ Category: " + details.addedCategories[c]
                      )
                    );
                  }
                  detailBox.appendChild(orgPills);
                }
                card.appendChild(detailBox);
              }

              list.appendChild(card);
            })(visible[i]);
          }
          content.appendChild(list);
        }
      }

      drawer.appendChild(content);

      // Drawer footer
      var foot = el("div", "pocket-drawer-footer");
      if (state.needsPageReload) {
        var reloadBanner = el("button", "pocket-btn pocket-btn--primary pocket-reload-banner", "Refresh page to see reverted recipe");
        reloadBanner.type = "button";
        reloadBanner.addEventListener("click", function () {
          window.location.reload();
        });
        foot.appendChild(reloadBanner);
      }

      if (state.canManage && state.promptStatus && state.promptStatus.state !== "pockets") {
        var promptBar = el("div", "pocket-prompt-bar");
        var pState = state.promptStatus.state;
        var statusText =
          pState === "partial"
            ? "Pockets Edition prompts (partial)"
            : pState === "custom"
              ? "Custom AI prompts active"
              : "Pockets Edition prompts available";
        promptBar.appendChild(el("span", "pocket-prompt-status", statusText));

        if (state.promptBusy) {
          promptBar.appendChild(el("span", "pocket-prompt-status", "Updating\u2026"));
        } else {
          var applyPromptsBtn = el("button", "pocket-prompt-action-btn pocket-prompt-action-btn--accent", "Apply Pockets prompts");
          applyPromptsBtn.type = "button";
          applyPromptsBtn.addEventListener("click", function () {
            updatePromptsPreset("apply");
          });
          promptBar.appendChild(applyPromptsBtn);
        }
        foot.appendChild(promptBar);
      }

      var settingsAnchor = el("a", "pocket-drawer-settings-link", "AI Settings & Prompts in Group Settings \u2192");
      settingsAnchor.href = "/group";
      settingsAnchor.addEventListener("click", function () {
        document.removeEventListener("keydown", onKeyDown);
        closeAiFeedDrawer();
      });
      foot.appendChild(settingsAnchor);
      drawer.appendChild(foot);
      keeper.restore((state.loading ? "loading" : "feed") + ":" + state.filter, focusKey);
      keeper.announce(feedMessage());
    }

    activeFeedBackdrop = backdrop;
    activeFeedKeeper = keeper;
    document.body.appendChild(backdrop);
    loadFeed();
    keeper.focusPanel();
  }

  // =========================================================================
  // 3. Meal types (sort recipes by meal, so random meals fit the slot)
  // =========================================================================
  var MEAL_SUGGEST_BATCH = 10;
  var MEAL_SAVE_BATCH = 25;
  var MEAL_OVERVIEW_TTL_MS = 60 * 1000;
  var activeMealDialog = null;
  var mealOverview = null;
  var mealOverviewFetchedAt = 0;
  var mealOverviewInFlight = false;

  function plural(count, word) {
    return count + " " + word + (count === 1 ? "" : "s");
  }

  function button(className, text, onClick, key) {
    var btn = el("button", className, text);
    btn.type = "button";
    if (key) keyed(btn, key);
    btn.addEventListener("click", onClick);
    return btn;
  }

  function callout(kind, title, text) {
    var box = el("div", "pocket-callout" + (kind ? " pocket-callout--" + kind : ""));
    box.appendChild(el("div", "pocket-callout-title", title));
    if (text) box.appendChild(el("p", "pocket-callout-text", text));
    return box;
  }

  function loadingBox(title, sub) {
    var box = el("div", "pocket-loading-box");
    box.appendChild(el("div", "pocket-spinner"));
    box.appendChild(el("div", "pocket-loading-title", title));
    if (sub) box.appendChild(el("div", "pocket-loading-sub", sub));
    return box;
  }

  // Runs tasks one after another, so progress is honest and Mealie is not flooded.
  function eachInOrder(items, task) {
    return items.reduce(function (chain, item, index) {
      return chain.then(function () {
        return task(item, index);
      });
    }, Promise.resolve());
  }

  function inBatches(items, size) {
    var out = [];
    for (var i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
    return out;
  }

  function createMealTypePills(types, selected, onChange, keyPrefix) {
    var row = el("div", "pocket-question-options");
    row.setAttribute("role", "group");
    types.forEach(function (type) {
      var isOn = selected.indexOf(type.key) !== -1;
      var pill = button("pocket-q-option" + (isOn ? " is-selected" : ""), type.label, function () {
        var at = selected.indexOf(type.key);
        if (at === -1) selected.push(type.key);
        else selected.splice(at, 1);
        pill.classList.toggle("is-selected", at === -1);
        pill.setAttribute("aria-pressed", String(at === -1));
        onChange();
      }, keyPrefix + "-" + type.key);
      pill.setAttribute("aria-pressed", String(isOn));
      row.appendChild(pill);
    });
    return row;
  }

  // `build` fills the body and footer, and returns the message to announce.
  function openMealDialog(options) {
    if (activeMealDialog) activeMealDialog.close();
    var backdrop = el("div", "pocket-overlay-backdrop");
    var modal = el("div", "pocket-modal");
    backdrop.appendChild(modal);
    var keeper = createPanelKeeper(modal, options.title, ".pocket-modal-body", ".pocket-meal-types-btn");

    var dialog = {
      backdrop: backdrop,
      isOpen: function () {
        return activeMealDialog === dialog;
      },
      close: function () {
        if (!dialog.isOpen()) return;
        activeMealDialog = null;
        document.removeEventListener("keydown", onKeyDown);
        backdrop.parentNode.removeChild(backdrop);
        keeper.returnFocus();
        if (options.onClose) options.onClose();
      },
      render: function (focusKey) {
        if (!dialog.isOpen()) return;
        applyThemeClass(backdrop);
        keeper.clear();
        var header = el("div", "pocket-modal-header");
        var group = el("div", "pocket-modal-title-group");
        var icon = el("span", "pocket-accent-icon");
        icon.appendChild(sparkleIcon(20));
        group.appendChild(icon);
        var wrap = el("div", "pocket-modal-title-wrap");
        wrap.appendChild(el("h2", "pocket-modal-title", options.title));
        wrap.appendChild(el("div", "pocket-modal-subtitle", options.subtitle));
        group.appendChild(wrap);
        header.appendChild(group);
        if (!options.isBusy()) {
          var closeBtn = button("pocket-icon-btn", null, dialog.close, "close");
          closeBtn.setAttribute("aria-label", "Close");
          closeBtn.appendChild(closeIcon(18));
          header.appendChild(closeBtn);
        }
        modal.appendChild(header);

        var body = el("div", "pocket-modal-body");
        var footer = el("div", "pocket-modal-footer");
        var result = options.build(body, footer);
        modal.appendChild(body);
        if (footer.childNodes.length > 0) modal.appendChild(footer);
        keeper.restore(result.view, focusKey);
        keeper.announce(result.message);
      },
    };

    function onKeyDown(e) {
      if (!dialog.isOpen()) return;
      if (e.key === "Tab") keeper.trapTab(e);
      if (e.key === "Escape" && !options.isBusy()) dialog.close();
    }
    document.addEventListener("keydown", onKeyDown);
    backdrop.addEventListener("click", function (e) {
      if (e.target === backdrop && !options.isBusy()) dialog.close();
    });

    activeMealDialog = dialog;
    document.body.appendChild(backdrop);
    dialog.render();
    keeper.focusPanel();
    return dialog;
  }

  function fetchMealOverview() {
    return apiFetch("/__pocket/api/meal-types").then(function (data) {
      mealOverview = data;
      mealOverviewFetchedAt = Date.now();
      return data;
    });
  }

  function forgetMealOverview() {
    mealOverviewFetchedAt = 0;
    scheduleSync();
  }

  function openMealTypesDialog() {
    var state = {
      phase: "loading", // loading | review | suggesting | saving | done | error
      overview: null,
      picks: {}, // slug -> meal types ticked in the review
      suggested: {}, // slug -> true when AI filled the row
      rules: [],
      progress: "",
      notice: null,
      error: "",
      result: null,
    };

    function isBusy() {
      return state.phase === "suggesting" || state.phase === "saving";
    }

    function unsorted() {
      return state.overview.recipes.filter(function (r) {
        return r.mealTypes.length === 0;
      });
    }

    function changedRecipes() {
      return state.overview.recipes.filter(function (r) {
        return state.picks[r.slug].slice().sort().join() !== r.mealTypes.slice().sort().join();
      });
    }

    function load() {
      state.phase = "loading";
      dialog.render();
      fetchMealOverview()
        .then(function (data) {
          state.overview = data;
          data.recipes.forEach(function (r) {
            state.picks[r.slug] = r.mealTypes.slice();
          });
          state.rules = data.types
            .filter(function (t) {
              return !t.hasRule;
            })
            .map(function (t) {
              return t.key;
            });
          state.phase = "review";
          dialog.render();
        })
        .catch(function (err) {
          state.phase = "error";
          state.error = err.message;
          dialog.render();
        });
    }

    function runSuggest() {
      var targets = unsorted().filter(function (r) {
        return state.picks[r.slug].length === 0;
      });
      var done = 0;
      var filled = 0;
      state.phase = "suggesting";
      state.notice = null;
      state.progress = "0 of " + targets.length + " recipes checked";
      dialog.render();
      eachInOrder(inBatches(targets, MEAL_SUGGEST_BATCH), function (batch) {
        var slugs = batch.map(function (r) {
          return r.slug;
        });
        return apiFetch("/__pocket/api/meal-types/suggest", {
          method: "POST",
          body: { slugs: slugs },
        }).then(function (data) {
          slugs.forEach(function (slug) {
            var types = data.suggestions[slug];
            if (!types || types.length === 0) return;
            state.picks[slug] = types.slice();
            state.suggested[slug] = true;
            filled += 1;
          });
          done += batch.length;
          state.progress = done + " of " + targets.length + " recipes checked";
          dialog.render();
        });
      })
        .then(function () {
          var missed = targets.length - filled;
          state.notice = {
            kind: missed > 0 ? "warn" : "success",
            title: "AI suggested meals for " + plural(filled, "recipe"),
            text:
              (missed > 0 ? "It wasn't sure about " + plural(missed, "recipe") + ". " : "") +
              "Check them below. Nothing is saved yet.",
          };
        })
        .catch(function (err) {
          state.notice = { kind: "warn", title: "AI couldn't finish", text: err.message + " You can still pick meals yourself." };
        })
        .then(function () {
          state.phase = "review";
          dialog.render();
        });
    }

    function save() {
      var changes = changedRecipes().map(function (r) {
        return { slug: r.slug, mealTypes: state.picks[r.slug] };
      });
      // Rules go with the last batch, once the recipes they look for are sorted.
      var batches = inBatches(changes, MEAL_SAVE_BATCH);
      if (batches.length === 0) batches.push([]);
      var result = { updated: [], failed: [], rulesAdded: [], ruleError: null };
      var done = 0;
      state.phase = "saving";
      state.progress = "";
      dialog.render();
      eachInOrder(batches, function (batch, index) {
        return apiFetch("/__pocket/api/meal-types/apply", {
          method: "POST",
          body: { changes: batch, rules: index === batches.length - 1 ? state.rules : [] },
        }).then(function (data) {
          result.updated = result.updated.concat(data.updated);
          result.failed = result.failed.concat(data.failed);
          result.rulesAdded = result.rulesAdded.concat(data.rulesAdded);
          result.ruleError = data.ruleError || result.ruleError;
          done += batch.length;
          state.progress = done + " of " + changes.length + " recipes saved";
          dialog.render();
        });
      })
        .catch(function (err) {
          result.ruleError = err.message;
        })
        .then(function () {
          state.result = result;
          state.phase = "done";
          result.updated.forEach(function (r) {
            invalidateRecipeStatusCache(r.slug);
          });
          forgetMealOverview();
          dialog.render();
        });
    }

    function labelsOf(keys) {
      return state.overview.types
        .filter(function (t) {
          return keys.indexOf(t.key) !== -1;
        })
        .map(function (t) {
          return t.label;
        })
        .join(", ");
    }

    function recipeRow(recipe, onChange) {
      var row = el("div", "pocket-meal-row");
      var head = el("div", "pocket-meal-row-head");
      head.appendChild(el("strong", "", recipe.name));
      if (state.suggested[recipe.slug]) {
        head.appendChild(el("span", "pocket-badge pocket-badge--info", "AI suggestion"));
      }
      row.appendChild(head);
      var note = el("div", "pocket-meal-note");
      function syncNote() {
        var removed = recipe.categories
          .filter(function (c) {
            return c.mealType && state.picks[recipe.slug].indexOf(c.mealType) === -1;
          })
          .map(function (c) {
            return c.name;
          });
        note.textContent = removed.length > 0 ? "Removes category: " + removed.join(", ") : "";
      }
      var pills = createMealTypePills(
        state.overview.types,
        state.picks[recipe.slug],
        function () {
          syncNote();
          onChange();
        },
        "meal-" + recipe.slug
      );
      pills.setAttribute("aria-label", "Meals for " + recipe.name);
      row.appendChild(pills);
      row.appendChild(note);
      syncNote();
      return row;
    }

    function buildReview(body, footer) {
      var todo = unsorted();
      var sorted = state.overview.recipes.filter(function (r) {
        return r.mealTypes.length > 0;
      });
      var saveBtn = button("pocket-btn pocket-btn--primary", "Save", save, "save");
      var emptyNote = el("div", "pocket-meal-note");

      function onChange() {
        var count = changedRecipes().length;
        saveBtn.disabled = count === 0 && state.rules.length === 0;
        // The rules can be scrolled out of view, so the button says what it will save.
        var parts = [];
        if (count > 0) parts.push(plural(count, "recipe"));
        if (state.rules.length > 0) parts.push(plural(state.rules.length, "rule"));
        saveBtn.textContent = "Save " + parts.join(", ");
        var empty = state.rules.filter(function (key) {
          return !state.overview.recipes.some(function (r) {
            return state.picks[r.slug].indexOf(key) !== -1;
          });
        });
        emptyNote.textContent =
          empty.length > 0
            ? "No recipes yet for " + labelsOf(empty) + ". Random picks there will ask you to choose instead."
            : "";
      }

      if (state.notice) body.appendChild(callout(state.notice.kind, state.notice.title, state.notice.text));

      if (todo.length > 0) {
        var todoHead = el("div", "pocket-meal-section-head");
        todoHead.appendChild(el("h3", "pocket-meal-section", "Needs sorting (" + todo.length + ")"));
        var canSuggest = todo.some(function (r) {
          return state.picks[r.slug].length === 0;
        });
        if (state.overview.aiEnabled && canSuggest) {
          var aiBtn = button("pocket-btn pocket-btn--secondary", null, runSuggest, "suggest");
          aiBtn.appendChild(sparkleIcon(16));
          aiBtn.appendChild(el("span", "", "Suggest with AI"));
          todoHead.appendChild(aiBtn);
        }
        body.appendChild(todoHead);
        if (!state.overview.aiEnabled) {
          body.appendChild(
            el("p", "pocket-meal-note", "Set up an AI provider in Group Settings to get suggestions, or pick meals yourself.")
          );
        }
        todo.forEach(function (r) {
          body.appendChild(recipeRow(r, onChange));
        });
      }
      if (sorted.length > 0) {
        body.appendChild(el("h3", "pocket-meal-section", "Already sorted (" + sorted.length + ")"));
        sorted.forEach(function (r) {
          body.appendChild(recipeRow(r, onChange));
        });
      }
      if (state.overview.recipes.length === 0) {
        body.appendChild(callout("", "No recipes yet", "Add some recipes, then sort them here."));
      }

      body.appendChild(el("h3", "pocket-meal-section", "Random meals"));
      var ruled = state.overview.types.filter(function (t) {
        return t.hasRule;
      });
      var open = state.overview.types.filter(function (t) {
        return !t.hasRule;
      });
      if (open.length > 0) {
        body.appendChild(el("p", "pocket-meal-note", "Add a rule so random picks only use recipes sorted for that meal:"));
        var rulePills = createMealTypePills(open, state.rules, onChange, "rule");
        rulePills.setAttribute("aria-label", "Add random meal rules for");
        body.appendChild(rulePills);
        body.appendChild(emptyNote);
      }
      if (ruled.length > 0) {
        body.appendChild(
          el("p", "pocket-meal-note", "Rules already in place: " + labelsOf(ruled.map(function (t) {
            return t.key;
          })) + ".")
        );
      }

      var rulesLink = el("a", "pocket-btn pocket-btn--ghost", "Edit rules");
      rulesLink.href = "/household/mealplan/settings";
      footer.appendChild(rulesLink);
      var right = el("div", "pocket-footer-right");
      right.appendChild(button("pocket-btn pocket-btn--secondary", "Cancel", dialog.close, "cancel"));
      right.appendChild(saveBtn);
      footer.appendChild(right);
      onChange();
      return state.notice
        ? state.notice.title + ". " + state.notice.text
        : plural(todo.length, "recipe") + " to sort";
    }

    function buildDone(body, footer) {
      var r = state.result;
      var ok = r.failed.length === 0 && !r.ruleError;
      var parts = [];
      if (r.updated.length > 0) parts.push("Sorted " + plural(r.updated.length, "recipe") + ".");
      if (r.rulesAdded.length > 0) parts.push("Added random meal rules for " + labelsOf(r.rulesAdded) + ".");
      var title = ok ? "Meal types saved" : "Some changes weren't saved";
      body.appendChild(callout(ok ? "success" : "warn", title, parts.join(" ")));
      r.failed.forEach(function (f) {
        var recipe = state.overview.recipes.filter(function (item) {
          return item.slug === f.slug;
        })[0];
        body.appendChild(el("p", "pocket-feed-error-text", recipe.name + ": " + f.message));
      });
      if (r.ruleError) body.appendChild(el("p", "pocket-feed-error-text", r.ruleError));
      var right = el("div", "pocket-footer-right");
      if (!ok) right.appendChild(button("pocket-btn pocket-btn--secondary", "Review again", load, "again"));
      right.appendChild(button("pocket-btn pocket-btn--primary", "Done", dialog.close, "done"));
      footer.appendChild(right);
      return title + ". " + parts.join(" ");
    }

    var dialog = openMealDialog({
      title: "Meal types",
      subtitle: "Pick meals for each recipe",
      isBusy: isBusy,
      onClose: function () {
        // The planner keeps the rules it loaded with, so new ones need a fresh page.
        if (state.result && state.result.rulesAdded.length > 0) window.location.reload();
      },
      build: function (body, footer) {
        var message = "";
        if (state.phase === "loading") {
          message = "Loading your recipes\u2026";
          body.appendChild(loadingBox(message));
        } else if (state.phase === "suggesting" || state.phase === "saving") {
          message = state.phase === "saving" ? "Saving\u2026" : "Sorting recipes with AI\u2026";
          body.appendChild(loadingBox(message, state.progress));
        } else if (state.phase === "error") {
          message = "Couldn't load your recipes. " + state.error;
          body.appendChild(callout("warn", "Couldn't load your recipes", state.error));
          var right = el("div", "pocket-footer-right");
          right.appendChild(button("pocket-btn pocket-btn--primary", "Try again", load, "retry"));
          footer.appendChild(right);
        } else if (state.phase === "done") {
          message = buildDone(body, footer);
        } else {
          message = buildReview(body, footer);
        }
        return { view: state.phase, message: message };
      },
    });
    load();
  }

  // Shown when a random pick finds nothing. Mealie's own toast offers no way forward.
  function openNoRandomMealDialog(request) {
    var state = { phase: "loading", overview: null, search: "", error: "" };

    function typeInfo() {
      return state.overview.types.filter(function (t) {
        return t.key === request.entryType;
      })[0];
    }

    function add(recipe) {
      state.phase = "saving";
      state.error = "";
      dialog.render();
      apiFetch("/api/households/mealplans", {
        method: "POST",
        body: {
          date: request.date,
          endDate: request.endDate || null,
          entryType: request.entryType,
          recipeId: recipe.id,
        },
      })
        .then(function () {
          window.location.reload();
        })
        .catch(function () {
          state.phase = "choose";
          state.error = "Mealie couldn't add " + recipe.name + " to the plan.";
          dialog.render();
        });
    }

    function buildChoose(body) {
      if (state.error) body.appendChild(callout("warn", "Not added", state.error));
      var input = el("input", "pocket-text-input");
      input.type = "search";
      input.placeholder = "Search your recipes";
      input.setAttribute("aria-label", "Search your recipes");
      input.value = state.search;
      keyed(input, "search");
      body.appendChild(input);
      var list = el("div", "pocket-meal-choices");
      body.appendChild(list);
      function fill() {
        while (list.firstChild) list.removeChild(list.firstChild);
        var needle = state.search.trim().toLowerCase();
        var matches = state.overview.recipes.filter(function (r) {
          return r.name.toLowerCase().indexOf(needle) !== -1;
        });
        matches.forEach(function (r) {
          list.appendChild(
            button("pocket-meal-choice", r.name, function () {
              add(r);
            })
          );
        });
        if (matches.length === 0) list.appendChild(el("p", "pocket-meal-note", "No recipes match."));
      }
      input.addEventListener("input", function () {
        state.search = input.value;
        fill();
      });
      fill();
    }

    var dialog = openMealDialog({
      title: "Random meal",
      subtitle: "Nothing was added to your plan",
      isBusy: function () {
        return state.phase === "saving";
      },
      build: function (body, footer) {
        var message = "Loading\u2026";
        if (state.phase === "loading") {
          body.appendChild(loadingBox(message));
        } else if (state.phase === "saving") {
          message = "Adding to your plan\u2026";
          body.appendChild(loadingBox(message));
        } else if (state.phase === "error") {
          message = "No recipes match your rules";
          body.appendChild(callout("warn", message, "Check your meal plan rules, then try again."));
        } else if (state.phase === "choose") {
          message = "Choose a recipe";
          buildChoose(body);
        } else {
          var type = typeInfo();
          var name = type.label.toLowerCase();
          var none = type.recipeCount === 0;
          message = none ? "No " + name + " recipes yet" : "No recipes match your " + name + " rules";
          body.appendChild(
            callout(
              "",
              message,
              none
                ? "Mark some recipes as " + name + " so they can be picked, or choose one yourself this time."
                : "You have " + plural(type.recipeCount, name + " recipe") + ", but your meal plan rules rule them out."
            )
          );
          var right = el("div", "pocket-footer-right");
          if (none) {
            right.appendChild(button("pocket-btn pocket-btn--secondary", "Sort recipes", openMealTypesDialog, "sort"));
          } else {
            var link = el("a", "pocket-btn pocket-btn--secondary", "Edit rules");
            link.href = "/household/mealplan/settings";
            right.appendChild(link);
          }
          right.appendChild(
            button("pocket-btn pocket-btn--primary", "Choose a recipe", function () {
              state.phase = "choose";
              dialog.render("search");
            }, "choose")
          );
          footer.appendChild(right);
        }
        return { view: state.phase, message: message };
      },
    });

    fetchMealOverview()
      .then(function (data) {
        state.overview = data;
        state.phase = "empty";
        dialog.render("choose");
      })
      .catch(function () {
        state.phase = "error";
        dialog.render();
      });
  }

  // Mealie's planner uses XMLHttpRequest, and gets a 404 when no recipe matches the rules.
  function watchRandomMealRequests() {
    if (!window.XMLHttpRequest) return;
    var proto = window.XMLHttpRequest.prototype;
    var origOpen = proto.open;
    var origSend = proto.send;
    proto.open = function (method, url) {
      this.__pocketRandomMeal =
        String(method).toUpperCase() === "POST" &&
        /\/api\/households\/mealplans\/random(?:\?|$)/.test(String(url));
      return origOpen.apply(this, arguments);
    };
    proto.send = function (body) {
      if (this.__pocketRandomMeal) {
        this.addEventListener("load", function () {
          if (this.status !== 404) return;
          try {
            openNoRandomMealDialog(JSON.parse(body));
          } catch (_) {
            // Leave Mealie's own behaviour in place.
          }
        });
      }
      return origSend.apply(this, arguments);
    };
  }

  // Shown when an invitation email fails. Mealie only says "Error Sending Email", then
  // closes its dialog and takes the invite link with it.
  function openInviteNotSentDialog(invite, reason) {
    var link = window.location.origin + "/register?token=" + encodeURIComponent(invite.token);
    var title = reason ? "Mealie couldn't send the email" : "Email isn't set up yet";
    var copied = false;

    function copyLink() {
      var input = dialog.backdrop.querySelector(".pocket-text-input");
      function done() {
        copied = true;
        dialog.render("copy");
      }
      function copySelection() {
        input.select();
        if (document.execCommand("copy")) done();
      }
      // The clipboard API is missing on plain http addresses.
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(link).then(done, copySelection);
      } else {
        copySelection();
      }
    }

    var dialog = openMealDialog({
      title: "Invitation not sent",
      subtitle: "You can still share the link yourself",
      isBusy: function () {
        return false;
      },
      build: function (body, footer) {
        body.appendChild(
          callout(
            "warn",
            title,
            reason
              ? "Check the SMTP settings in this Pocket's runtime variables. The error was: " + reason
              : "To send invitations from Mealie, set SMTP_HOST and SMTP_FROM_EMAIL in this Pocket's runtime " +
                  "variables, plus SMTP_USER and SMTP_PASSWORD if your email provider needs a login. " +
                  "Then restart the Pocket."
          )
        );
        body.appendChild(el("p", "pocket-meal-note", "Or send this link to " + invite.email + " yourself:"));
        var input = el("input", "pocket-text-input");
        input.type = "text";
        input.readOnly = true;
        input.value = link;
        input.setAttribute("aria-label", "Invite link");
        input.addEventListener("focus", function () {
          input.select();
        });
        body.appendChild(keyed(input, "link"));

        var right = el("div", "pocket-footer-right");
        var help = el("a", "pocket-btn pocket-btn--secondary", "Email setup help");
        help.href = EMAIL_HELP_URL;
        help.target = "_blank";
        help.rel = "noopener noreferrer";
        right.appendChild(keyed(help, "help"));
        right.appendChild(
          button("pocket-btn pocket-btn--primary", copied ? "Copied" : "Copy link", copyLink, "copy")
        );
        footer.appendChild(right);
        return { view: "link", message: copied ? "Link copied" : title };
      },
    });
  }

  // Mealie answers 200 even when the email fails. It gives no reason if SMTP isn't set up.
  function watchInviteEmailRequests() {
    if (!window.XMLHttpRequest) return;
    var proto = window.XMLHttpRequest.prototype;
    var origOpen = proto.open;
    var origSend = proto.send;
    proto.open = function (method, url) {
      this.__pocketInviteEmail =
        String(method).toUpperCase() === "POST" &&
        /\/api\/households\/invitations\/email(?:\?|$)/.test(String(url));
      return origOpen.apply(this, arguments);
    };
    proto.send = function (body) {
      if (this.__pocketInviteEmail) {
        this.addEventListener("load", function () {
          if (this.status !== 200) return;
          try {
            var result = typeof this.response === "string" ? JSON.parse(this.response) : this.response;
            var invite = JSON.parse(body);
            if (result.success !== false || !invite.token) return;
            // Let Mealie close its own dialog first, so it doesn't take the focus back.
            setTimeout(function () {
              openInviteNotSentDialog(invite, result.error);
            }, 350);
          } catch (_) {
            // Leave Mealie's own behaviour in place.
          }
        });
      }
      return origSend.apply(this, arguments);
    };
  }

  function isSameText(a, b) {
    return String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
  }

  // OIDC accounts start with the person's email address as their username, which everyone in
  // the group would see on recipes and comments. Ask for something better on the first visit.
  function openChooseUsernameDialog(user) {
    var hasRealName = Boolean(user.fullName) && !isSameText(user.fullName, user.email);
    var state = { phase: "edit", name: hasRealName ? user.fullName : "", error: "" };

    function save() {
      var name = state.name.trim();
      state.error = "";
      if (!name) state.error = "Enter a username.";
      else if (name.indexOf("@") !== -1) state.error = "Choose a username that isn't an email address.";
      if (state.error) {
        dialog.render("username");
        return;
      }
      state.phase = "saving";
      dialog.render();
      var update = Object.assign({}, user, { username: name, fullName: hasRealName ? user.fullName : "" });
      apiFetch("/api/users/" + user.id, { method: "PUT", body: update })
        .then(function () {
          window.location.reload();
        })
        .catch(function () {
          state.phase = "edit";
          state.error = "Mealie couldn't save that username. Someone may already be using it, so try another.";
          dialog.render("username");
        });
    }

    var dialog = openMealDialog({
      title: "Welcome to Mealie",
      subtitle: "Choose a username",
      isBusy: function () {
        return state.phase === "saving";
      },
      build: function (body, footer) {
        if (state.phase === "saving") {
          body.appendChild(loadingBox("Saving\u2026"));
          return { view: "saving", message: "Saving\u2026" };
        }
        if (state.error) body.appendChild(callout("warn", "Not saved", state.error));
        body.appendChild(
          el(
            "p",
            "pocket-meal-note",
            "Other people see it on your recipes and comments. You can change it later in your profile."
          )
        );
        var input = el("input", "pocket-text-input");
        input.type = "text";
        input.maxLength = 50;
        input.autocomplete = "nickname";
        input.placeholder = "For example, Sam";
        input.setAttribute("aria-label", "Username");
        input.value = state.name;
        input.addEventListener("input", function () {
          state.name = input.value;
        });
        input.addEventListener("keydown", function (e) {
          if (e.key === "Enter" && !e.isComposing) save();
        });
        body.appendChild(keyed(input, "username"));
        var right = el("div", "pocket-footer-right");
        right.appendChild(button("pocket-btn pocket-btn--primary", "Save", save, "save"));
        footer.appendChild(right);
        return { view: "edit", message: state.error || "Choose a username" };
      },
    });
    dialog.render("username");
  }

  var usernameCheckedFor = null;

  function syncChooseUsername() {
    var token = getAuthToken();
    if (!token || usernameCheckedFor === token || activeMealDialog) return;
    if (/^\/(?:login|register)(?:\/|$)/.test(window.location.pathname)) return;
    // Set before the request, so a failure is not retried in a loop.
    usernameCheckedFor = token;
    apiFetch("/api/users/self")
      .then(function (user) {
        if (user.authMethod !== "OIDC" || !isSameText(user.username, user.email)) return;
        if (activeMealDialog) usernameCheckedFor = null;
        else openChooseUsernameDialog(user);
      })
      .catch(function () {});
  }

  function syncMealTypesButton() {
    var onPlanner = /^\/household\/mealplan\/planner(?:\/|$)/.test(window.location.pathname);
    var btn = document.querySelector(".pocket-meal-types-btn");
    var nav = onPlanner && getAuthToken() && document.querySelector(".v-main .range-nav");
    var toolbar = nav ? nav.parentElement : null;
    if (btn && btn.parentElement !== toolbar) {
      btn.parentNode.removeChild(btn);
      btn = null;
    }
    if (!toolbar) return;

    if (!btn) {
      btn = button("pocket-btn pocket-btn--secondary pocket-meal-types-btn d-print-none", null, openMealTypesDialog);
      btn.appendChild(sparkleIcon(16));
      btn.appendChild(el("span", "", "Meal types"));
      toolbar.appendChild(btn);
    }
    applyThemeClass(btn);

    if (mealOverview) {
      var todo = mealOverview.recipes.filter(function (r) {
        return r.mealTypes.length === 0;
      }).length;
      var isSetUp = mealOverview.types.some(function (t) {
        return t.hasRule;
      });
      var label = !isSetUp ? "Set up meal types" : todo > 0 ? "Meal types: " + todo + " to sort" : "Meal types";
      if (btn.lastChild.textContent !== label) btn.lastChild.textContent = label;
    }
    if (!mealOverviewInFlight && Date.now() - mealOverviewFetchedAt > MEAL_OVERVIEW_TTL_MS) {
      mealOverviewInFlight = true;
      // Counts as fetched even if it fails, so a broken connection is not retried in a loop.
      mealOverviewFetchedAt = Date.now();
      fetchMealOverview()
        .catch(function () {})
        .then(function () {
          mealOverviewInFlight = false;
          scheduleSync();
        });
    }
  }

  var mealSuggestionPolls = {};

  // After an import, offers the meals AI thinks the recipe suits. Nothing is saved until asked.
  function syncMealSuggestion() {
    var route = getRecipeRouteInfo();
    var existing = document.querySelector(".pocket-meal-suggestion");
    var cached = route && recipeStatusCache[route.slug];
    var suggestion = cached && cached.status && cached.status.mealTypeSuggestion;
    var title = route && document.querySelector(".v-main .v-card-title.text-h5");
    var head = title && title.closest(".v-card-text");
    var show = Boolean(head && findRecipeEditButton() && suggestion && suggestion.state === "ready");

    if (suggestion && suggestion.state === "pending") {
      var polls = mealSuggestionPolls[route.slug] || 0;
      if (polls < 40 && !cached.repoll) {
        cached.repoll = true;
        mealSuggestionPolls[route.slug] = polls + 1;
        setTimeout(function () {
          invalidateRecipeStatusCache(route.slug);
          ensureRecipeStatus(route.slug);
        }, 3000);
      }
    }
    if (existing && (!show || existing.dataset.recipeSlug !== route.slug)) {
      existing.parentNode.removeChild(existing);
      existing = null;
    }
    if (!show) return;
    if (existing) {
      applyThemeClass(existing);
      return;
    }

    var picks = suggestion.mealTypes.slice();
    var box = el("section", "pocket-meal-suggestion d-print-none");
    box.dataset.recipeSlug = route.slug;
    box.setAttribute("aria-label", "Suggested meals");
    applyThemeClass(box);
    var text = el("div", "pocket-meal-suggestion-title");
    text.appendChild(sparkleIcon(16));
    text.appendChild(el("span", "", "Which meals does this suit?"));
    box.appendChild(text);
    var status = el("div", "pocket-meal-note", "AI picked these. Save them so random meals can use this recipe.");
    status.setAttribute("role", "status");
    box.appendChild(status);

    var actions = el("div", "pocket-meal-suggestion-actions");
    function send(action, body, failure) {
      actions.querySelectorAll("button").forEach(function (b) {
        b.disabled = true;
      });
      apiFetch("/__pocket/api/meal-types/" + action, { method: "POST", body: body })
        .then(function (data) {
          if (data.failed && data.failed.length > 0) throw new Error(data.failed[0].message);
          cached.status.mealTypeSuggestion = null;
          forgetMealOverview();
          // Shows the new categories on the page.
          if (action === "apply") window.location.reload();
        })
        .catch(function (err) {
          status.textContent = failure + " " + err.message;
          saveBtn.disabled = picks.length === 0;
          skipBtn.disabled = false;
        });
    }
    var saveBtn = button("pocket-btn pocket-btn--primary", "Save", function () {
      send("apply", { changes: [{ slug: route.slug, mealTypes: picks }] }, "Couldn't save.");
    });
    var skipBtn = button("pocket-btn pocket-btn--secondary", "Not now", function () {
      send("dismiss", { slug: route.slug }, "Couldn't dismiss this.");
    });
    var pills = createMealTypePills(suggestionTypes(), picks, function () {
      saveBtn.disabled = picks.length === 0;
    }, "suggestion");
    pills.setAttribute("aria-label", "Meals for this recipe");
    box.appendChild(pills);
    actions.appendChild(saveBtn);
    actions.appendChild(skipBtn);
    box.appendChild(actions);

    var anchor = head.closest(".pocket-hero-row") || head;
    anchor.parentNode.insertBefore(box, anchor.nextSibling);
  }

  function suggestionTypes() {
    return ["Breakfast", "Lunch", "Dinner", "Side", "Snack", "Drink", "Dessert"].map(function (label) {
      return { key: label.toLowerCase(), label: label };
    });
  }

  // =========================================================================
  // 4. Native DOM Injection (Recipe Toolbar Button + Sidebar & Topbar AI Feed)
  // =========================================================================
  var recipeStatusCache = {};
  var recipeStatusInFlight = {};
  var RECIPE_STATUS_TTL_MS = 60 * 1000;

  function invalidateRecipeStatusCache(slug) {
    if (slug) {
      delete recipeStatusCache[slug];
    } else {
      recipeStatusCache = {};
    }
  }

  function applyRecipeButtonStatus(slug, status) {
    var btns = document.querySelectorAll(".pocket-enrich-btn");
    var hist = status && status.recipeHistory;
    var enriched = Boolean(hist && hist.alreadyEnriched);
    var refRun = (hist && (hist.lastAppliedRun || hist.lastRun)) || null;
    var when = refRun ? formatRelativeTime(refRun.updatedAt || refRun.timestamp) : "";
    for (var i = 0; i < btns.length; i += 1) {
      var b = btns[i];
      if (b.dataset.recipeSlug !== slug) continue;
      b.classList.toggle("pocket-enrich-btn--done", enriched);
      if (enriched) {
        b.title =
          "Already enriched with AI" +
          (when ? " (" + when + ")" : "") +
          " — click to review or check for more changes";
        b.setAttribute("aria-label", "Already enriched with AI");
      } else {
        b.title = "Enrich with AI";
        b.setAttribute("aria-label", "Enrich with AI");
      }
    }
  }

  function ensureRecipeStatus(slug) {
    if (!slug || !getAuthToken()) return;
    var cached = recipeStatusCache[slug];
    if (cached && Date.now() - cached.fetchedAt < RECIPE_STATUS_TTL_MS) {
      applyRecipeButtonStatus(slug, cached.status);
      return;
    }
    if (recipeStatusInFlight[slug]) return;
    recipeStatusInFlight[slug] = true;
    apiFetch("/__pocket/api/ai-status?slug=" + encodeURIComponent(slug))
      .then(function (status) {
        delete recipeStatusInFlight[slug];
        recipeStatusCache[slug] = { status: status, fetchedAt: Date.now() };
        applyRecipeButtonStatus(slug, status);
        syncMealSuggestion();
      })
      .catch(function () {
        delete recipeStatusInFlight[slug];
      });
  }

  function syncRecipeEnrichButton() {
    var route = getRecipeRouteInfo();
    var existing = document.querySelectorAll(".pocket-enrich-btn");

    if (!route || !getAuthToken()) {
      for (var r = 0; r < existing.length; r += 1) {
        if (existing[r].parentNode) existing[r].parentNode.removeChild(existing[r]);
      }
      return;
    }

    var toolbar = document.querySelector(".custom-btn-group");
    if (!toolbar) return;

    var currentBtn = toolbar.querySelector(".pocket-enrich-btn");
    if (currentBtn) {
      var changedSlug = currentBtn.dataset.recipeSlug !== route.slug;
      currentBtn.dataset.recipeSlug = route.slug;
      currentBtn.dataset.recipeUrlPath = route.urlPath;
      if (changedSlug) {
        currentBtn.classList.remove("pocket-enrich-btn--done");
      }
      ensureRecipeStatus(route.slug);
      return;
    }

    // Remove any stale buttons mounted elsewhere
    for (var s = 0; s < existing.length; s += 1) {
      if (existing[s].parentNode) existing[s].parentNode.removeChild(existing[s]);
    }

    var btn = el(
      "button",
      "v-btn v-btn--icon v-btn--density-default v-btn--size-default v-btn--variant-text pocket-enrich-btn"
    );
    btn.type = "button";
    btn.title = "Enrich with AI";
    btn.setAttribute("aria-label", "Enrich with AI");
    btn.dataset.recipeSlug = route.slug;
    btn.dataset.recipeUrlPath = route.urlPath;

    var content = el("span", "v-btn__content");
    content.appendChild(sparkleIcon(20));
    btn.appendChild(content);

    btn.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      var latestRoute = getRecipeRouteInfo() || route;
      openEnrichModal(latestRoute);
    });

    toolbar.appendChild(btn);
    ensureRecipeStatus(route.slug);
  }

  function syncAiFeedEntryPoints() {
    var authed = Boolean(getAuthToken());

    // 1. Sidebar nav item (mirror native Vuetify nav-item markup & modifier classes)
    var navList = document.querySelector(".v-navigation-drawer .v-list--nav");
    var existingNav = document.getElementById("pocket-ai-feed-nav-item");
    if (!authed) {
      if (existingNav && existingNav.parentNode) existingNav.parentNode.removeChild(existingNav);
    } else if (navList && !existingNav) {
      var sibling = navList.querySelector(".v-list-item:not(.pocket-nav-ai-feed)");
      var baseClasses = [
        "v-list-item",
        "v-list-item--link",
        "v-list-item--nav",
        "v-list-item--one-line",
        "v-list-item--rounded",
        "v-list-item--variant-text",
        "pocket-nav-ai-feed",
      ];
      if (sibling && sibling.classList) {
        for (var c = 0; c < sibling.classList.length; c += 1) {
          var cls = sibling.classList[c];
          if (cls.indexOf("v-list-item--density-") === 0) {
            baseClasses.push(cls);
          }
        }
      }
      if (
        !baseClasses.some(function (k) {
          return k.indexOf("v-list-item--density-") === 0;
        })
      ) {
        baseClasses.push("v-list-item--density-default");
      }

      var item = el("div", baseClasses.join(" "));
      item.id = "pocket-ai-feed-nav-item";
      item.setAttribute("role", "button");
      item.setAttribute("tabindex", "0");

      item.appendChild(el("span", "v-list-item__overlay"));
      item.appendChild(el("span", "v-list-item__underlay"));

      var prepend = el("div", "v-list-item__prepend");
      var iconEl = el("i", "v-icon notranslate v-icon--size-default");
      iconEl.setAttribute("aria-hidden", "true");
      iconEl.appendChild(feedIcon(24));
      prepend.appendChild(iconEl);
      prepend.appendChild(el("div", "v-list-item__spacer"));
      item.appendChild(prepend);

      var content = el("div", "v-list-item__content");
      content.appendChild(el("div", "v-list-item-title", "AI Feed"));
      item.appendChild(content);

      item.addEventListener("click", function (e) {
        e.preventDefault();
        openAiFeedDrawer();
      });
      item.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openAiFeedDrawer();
        }
      });

      navList.appendChild(item);
    }

    // Ensure no legacy top-bar AI Feed button remains
    var existingTopBtn = document.getElementById("pocket-ai-feed-topbar-btn");
    if (existingTopBtn && existingTopBtn.parentNode) {
      existingTopBtn.parentNode.removeChild(existingTopBtn);
    }
  }

  function findSidebarBrandPlacement(drawer) {
    if (!drawer) return null;

    // 1. Primary: very bottom of Vuetify's <template #append> slot (below Announcements & Settings)
    var appendSlot = drawer.querySelector(".v-navigation-drawer__append");
    if (appendSlot) {
      return { parent: appendSlot, before: null };
    }

    // 2. Fallback: very bottom of the last .v-list in the drawer
    var lists = drawer.querySelectorAll(".v-list");
    if (lists.length > 0) {
      return { parent: lists[lists.length - 1], before: null };
    }

    // 3. Final fallback: end of drawer content
    var content = drawer.querySelector(".v-navigation-drawer__content") || drawer;
    return { parent: content, before: null };
  }

  function syncSidebarBrandBadge() {
    var drawer = document.querySelector(".v-navigation-drawer");
    if (!drawer) return;

    var placement = findSidebarBrandPlacement(drawer);
    if (!placement || !placement.parent) return;

    var existing = document.getElementById("pocket-sidebar-brand");
    if (
      existing &&
      existing.parentNode === placement.parent &&
      existing.nextElementSibling === placement.before
    ) {
      return;
    }

    var brand = existing || el("a", "pocket-sidebar-brand");
    if (!existing) {
      brand.id = "pocket-sidebar-brand";
      brand.href = "https://github.com/runpockets/pockets";
      brand.target = "_blank";
      brand.rel = "noopener noreferrer";
      brand.setAttribute("aria-label", "Pockets Edition — Open Pockets on GitHub");
      brand.title = "Pockets Edition — github.com/runpockets/pockets";
      var badge = el("span", "pocket-sidebar-brand__badge");
      badge.setAttribute("aria-hidden", "true");
      brand.appendChild(badge);
    }

    if (placement.before) {
      placement.parent.insertBefore(brand, placement.before);
    } else {
      placement.parent.appendChild(brand);
    }
  }

  function applyHeroMediaFittedWidth(mediaChild, imgEl) {
    if (!mediaChild || !imgEl) return;
    var natW = imgEl.naturalWidth || 0;
    var natH = imgEl.naturalHeight || 0;
    if (natW > 0 && natH > 0) {
      var ratio = natW / natH;
      var fittedW = Math.round(Math.min(500, natW, 380 * ratio));
      if (fittedW > 0) {
        mediaChild.style.setProperty("--pocket-hero-img-w", fittedW + "px");
      }
    }
  }

  function syncRecipeHeroLayout() {
    if (!getRecipeRouteInfo()) return;

    var main = document.querySelector(".v-main");
    if (!main) return;

    var heading =
      main.querySelector("h1") || main.querySelector(".v-card-title.text-h5");
    if (!heading) return;

    var heroImg = null;
    var heroImgEl = null;
    var candidates = main.querySelectorAll(".v-img.d-print-none");
    for (var i = 0; i < candidates.length; i += 1) {
      var img = candidates[i].querySelector(
        'img.v-img__img:not(.v-img__img--preload)[src*="/api/media/recipes/"], img.v-img__img:not(.v-img__img--preload)[srcset*="/api/media/recipes/"]'
      );
      if (img) {
        heroImg = candidates[i];
        heroImgEl = img;
        break;
      }
    }
    if (!heroImg || !heroImgEl) return;

    // Find lowest common ancestor of recipe title and hero image inside .v-main
    var ancestors = [];
    var cur = heroImg.parentElement;
    while (cur && cur !== main && ancestors.length < 6) {
      ancestors.push(cur);
      cur = cur.parentElement;
    }

    var heroRow = null;
    for (var a = 0; a < ancestors.length; a += 1) {
      if (ancestors[a].contains(heading)) {
        heroRow = ancestors[a];
        break;
      }
    }
    if (!heroRow) return;

    var metaChild = heading;
    while (metaChild && metaChild.parentElement !== heroRow) {
      metaChild = metaChild.parentElement;
    }
    var mediaChild = heroImg;
    while (mediaChild && mediaChild.parentElement !== heroRow) {
      mediaChild = mediaChild.parentElement;
    }
    if (!metaChild || !mediaChild || metaChild === mediaChild) return;

    var rowStyle = window.getComputedStyle ? window.getComputedStyle(heroRow) : null;
    var isHorizontalContainer =
      heroRow.classList.contains("v-row") ||
      heroRow.classList.contains("d-flex") ||
      heroRow.classList.contains("d-md-flex") ||
      (rowStyle && (rowStyle.display === "flex" || rowStyle.display === "grid"));
    if (!isHorizontalContainer) return;

    var otherVisibleSiblings = 0;
    for (var s = 0; s < heroRow.children.length; s += 1) {
      var child = heroRow.children[s];
      if (child === metaChild || child === mediaChild) continue;
      if (child.classList && child.classList.contains("d-none")) continue;
      var tag = child.tagName;
      if (tag === "STYLE" || tag === "SCRIPT" || tag === "TEMPLATE") continue;
      otherVisibleSiblings += 1;
    }

    heroRow.classList.add("pocket-hero-row");
    heroRow.classList.toggle("pocket-hero-row--pair", otherVisibleSiblings === 0);
    metaChild.classList.add("pocket-hero-meta");
    // An attribute, because Mealie rewrites this element's classes once the photo loads.
    mediaChild.setAttribute("data-pocket-hero-media", "");

    var srcKey = heroImgEl.currentSrc || heroImgEl.src || "";
    if (heroImgEl.complete && heroImgEl.naturalWidth > 0) {
      applyHeroMediaFittedWidth(mediaChild, heroImgEl);
      heroImgEl.dataset.pocketSizedSrc = srcKey;
    } else if (heroImgEl.dataset.pocketLoadBound !== srcKey) {
      heroImgEl.dataset.pocketLoadBound = srcKey;
      heroImgEl.addEventListener(
        "load",
        function () {
          applyHeroMediaFittedWidth(mediaChild, heroImgEl);
          heroImgEl.dataset.pocketSizedSrc = heroImgEl.currentSrc || heroImgEl.src || "";
        },
        { once: true }
      );
    }
  }

  // Mealie leaves many icon-only buttons without an accessible name. Prefer its own
  // (translated) tooltip text and fall back to a name based on the icon.
  var ICON_LABELS = [
    ["M3,6H21V8H3V6", "Toggle sidebar"],
    ["M8.1,13.34L3.91,9.16", "Mealie home"],
    ["M12,16A2,2 0 0,1 14,18", "More options"],
    ["M9.5,3A6.5,6.5", "Search"],
    ["M17 7L15.59 8.41", "Log out"],
    ["M19,21H8V7H19", "Copy"],
  ];

  function iconButtonLabel(btn) {
    var tip = document.getElementById(btn.getAttribute("aria-describedby") || "");
    var tipText = tip ? tip.textContent.trim() : "";
    if (tipText) return tipText;
    var path = btn.querySelector("path");
    var d = path ? path.getAttribute("d") || "" : "";
    for (var i = 0; i < ICON_LABELS.length; i += 1) {
      if (d.indexOf(ICON_LABELS[i][0]) === 0) return ICON_LABELS[i][1];
    }
    return "";
  }

  function syncIconButtonLabels() {
    var btns = document.querySelectorAll(
      ".v-app-bar .v-btn, .v-main .v-btn--icon"
    );
    for (var i = 0; i < btns.length; i += 1) {
      var btn = btns[i];
      var ours = btn.hasAttribute("data-pocket-label");
      if (!ours && (btn.hasAttribute("aria-label") || btn.title || btn.textContent.trim())) continue;
      var label = iconButtonLabel(btn);
      if (label && btn.getAttribute("aria-label") !== label) {
        btn.setAttribute("aria-label", label);
        btn.setAttribute("data-pocket-label", "");
      }
    }
  }

  // Mealie's English heading reads "Step. 1"; custom step titles are left alone.
  function syncStepHeadings() {
    var spans = document.querySelectorAll(".v-main .recipe-step-title .summary-wrapper > span");
    for (var i = 0; i < spans.length; i += 1) {
      var match = /^\s*Step\. (\d+)\s*$/.exec(spans[i].textContent);
      if (match) spans[i].textContent = "Step " + match[1];
    }
  }

  // Mealie shows this pencil only to people who can edit, and only outside edit mode.
  function findRecipeEditButton() {
    var path = document.querySelector('.custom-btn-group .v-btn path[d^="M5,3C3.89,3"]');
    return path ? path.closest(".v-btn") : null;
  }

  function findInstructionsSection() {
    var sections = document.querySelectorAll(".v-main .v-form > section");
    for (var i = 0; i < sections.length; i += 1) {
      if (sections[i].getClientRects().length > 0 && sections[i].querySelector("h2")) return sections[i];
    }
    return null;
  }

  function startEditingSteps() {
    var editBtn = findRecipeEditButton();
    if (!editBtn) return;
    editBtn.click();

    // The edit form renders a moment later; then go straight to its Instructions part.
    var tries = 0;
    var timer = setInterval(function () {
      tries += 1;
      var ready = !findRecipeEditButton();
      if (!ready && tries < 40) return;
      clearInterval(timer);
      if (!ready) return;
      var headings = document.querySelectorAll(".v-main section > div > h2");
      for (var i = 0; i < headings.length; i += 1) {
        if (headings[i].getClientRects().length === 0) continue;
        headings[i].tabIndex = -1;
        headings[i].style.outline = "none";
        headings[i].focus({ preventScroll: true });
        // Leave room for the top bar and the floating recipe toolbar.
        window.scrollTo(0, headings[i].getBoundingClientRect().top + window.scrollY - 128);
        return;
      }
    }, 100);
  }

  function syncEmptyStepsPrompt() {
    var existing = document.querySelector(".pocket-empty-steps");
    var section = getRecipeRouteInfo() && findRecipeEditButton() && findInstructionsSection();
    var header = section && section.querySelector("h2").parentElement;
    var list = header && header.nextElementSibling;
    var isEmpty = Boolean(list) && list.children.length === 0;

    if (!isEmpty) {
      if (existing) existing.parentNode.removeChild(existing);
      return;
    }
    if (existing && existing.parentNode === section) {
      applyThemeClass(existing);
      return;
    }
    if (existing) existing.parentNode.removeChild(existing);

    var box = el("div", "pocket-empty-steps d-print-none");
    applyThemeClass(box);
    box.appendChild(el("p", "pocket-empty-title", "No steps yet"));
    box.appendChild(
      el("p", "pocket-empty-sub", "Write them yourself, or let AI draft them from the ingredients.")
    );

    var actions = el("div", "pocket-empty-steps-actions");
    var addBtn = el("button", "pocket-btn pocket-btn--primary", "Add steps");
    addBtn.type = "button";
    addBtn.addEventListener("click", startEditingSteps);
    actions.appendChild(addBtn);

    var aiBtn = el("button", "pocket-btn pocket-btn--secondary");
    aiBtn.type = "button";
    aiBtn.appendChild(sparkleIcon(16));
    aiBtn.appendChild(el("span", "", "Generate with AI"));
    aiBtn.addEventListener("click", function () {
      var route = getRecipeRouteInfo();
      if (route) openEnrichModal(route);
    });
    actions.appendChild(aiBtn);
    box.appendChild(actions);

    section.insertBefore(box, list.nextSibling);
  }

  function findIngredientsHeading() {
    var items = document.querySelectorAll(".v-main .ingredient-list-item");
    for (var i = 0; i < items.length; i += 1) {
      if (items[i].getClientRects().length === 0) continue;
      var box = items[i].parentElement;
      while (box && !box.classList.contains("v-main")) {
        var heading = box.querySelector("h2");
        if (heading) return heading;
        box = box.parentElement;
      }
    }
    return null;
  }

  // Phones only (see custom.css): the author is a small picture on the photo; tapping
  // it shows the name for a moment.
  var authorTimer = null;

  function setAuthorOpen(btn, open) {
    clearTimeout(authorTimer);
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) {
      authorTimer = setTimeout(function () {
        setAuthorOpen(btn, false);
      }, 4000);
    }
  }

  function syncRecipeAuthor() {
    var existing = document.querySelector(".pocket-author");
    var title = getRecipeRouteInfo() && document.querySelector(".v-main .v-card-title.text-h5");
    var box = title && title.closest(".v-card-text") ? title.parentNode : null;
    var source = null;
    for (var i = 0; box && i < box.children.length; i += 1) {
      var child = box.children[i];
      if (child !== existing && child.querySelector(".v-avatar")) source = child;
    }
    var name = source ? source.textContent.trim() : "";
    if (existing && (!name || existing.parentNode !== box)) {
      existing.parentNode.removeChild(existing);
      existing = null;
    }
    if (!name) return;
    source.setAttribute("data-pocket-author-source", "");

    var btn = existing;
    if (!btn) {
      btn = el("button", "pocket-author d-print-none");
      btn.type = "button";
      btn.setAttribute("aria-expanded", "false");
      btn.appendChild(el("span", "pocket-author-pic"));
      btn.appendChild(el("span", "pocket-author-name"));
      btn.addEventListener("click", function () {
        setAuthorOpen(btn, btn.getAttribute("aria-expanded") !== "true");
      });
      box.appendChild(btn);
    }

    var photo = source.querySelector(".v-avatar img:not(.v-img__img--preload)");
    var src = photo ? photo.currentSrc || photo.src : "";
    if (btn.dataset.name === name && btn.dataset.src === src) return;
    btn.dataset.name = name;
    btn.dataset.src = src;
    btn.setAttribute("aria-label", "Added by " + name);
    btn.lastChild.textContent = name;
    // The initial stays underneath in case the picture cannot load.
    btn.firstChild.textContent = name.charAt(0).toUpperCase();
    if (src) {
      var pic = el("img");
      pic.alt = "";
      pic.addEventListener("error", function () {
        if (pic.parentNode) pic.parentNode.removeChild(pic);
      });
      pic.src = src;
      btn.firstChild.appendChild(pic);
    }
  }

  // Phones only: lets custom.css draw dividers between the times and "Last made",
  // which only works while there are few enough to stay on one line.
  function syncRecipeFacts() {
    var title = getRecipeRouteInfo() && document.querySelector(".v-main .v-card-title.text-h5");
    var head = title && title.closest(".v-card-text");
    if (!head) return;
    head.classList.add("pocket-recipe-head");
    var nodes = head.querySelectorAll(
      ":scope > .v-container .mb-4:not(.time-card-container), :scope > .v-container .time-card-item-stacked"
    );
    var count = 0;
    for (var i = 0; i < nodes.length; i += 1) {
      if (!nodes[i].textContent.trim()) {
        nodes[i].removeAttribute("data-pocket-fact");
        continue;
      }
      // "Last made" is the only button, and custom.css moves it to the end.
      var isFirst = count === 0 && !nodes[i].querySelector(".v-btn");
      nodes[i].setAttribute("data-pocket-fact", isFirst ? "first" : "rest");
      if (!nodes[i].querySelector(".v-btn")) count += 1;
    }
    var total = head.querySelectorAll("[data-pocket-fact]").length;
    if (count === 0 && total === 1) head.querySelector("[data-pocket-fact]").setAttribute("data-pocket-fact", "first");
    head.setAttribute("data-pocket-facts", total <= 3 ? "few" : "many");
  }

  // The jump button earns its space only if the first ingredient starts off screen.
  function syncJumpLinkNeeded(link, heading) {
    var probe = document.querySelector(".pocket-screen-probe");
    if (!probe) {
      probe = el("div", "pocket-screen-probe d-print-none");
      probe.setAttribute("aria-hidden", "true");
      document.body.appendChild(probe);
    }
    var screenHeight = probe.offsetHeight || window.innerHeight;
    var bottom = heading.getBoundingClientRect().bottom + window.scrollY;
    // Measure as if the button were not there (52 = its height and margins).
    if (link.offsetHeight > 0) bottom -= 52;
    link.toggleAttribute("data-pocket-needed", bottom + 48 > screenHeight);
  }

  // Phones only (see custom.css): jump past the photo and details to the ingredients.
  function syncIngredientsJumpLink() {
    var existing = document.querySelector(".pocket-jump-link");
    var title = getRecipeRouteInfo() && document.querySelector(".v-main .v-card-title.text-h5");
    var head = title && title.closest(".v-card-text");
    var heading = head && findIngredientsHeading();
    if (!heading) {
      if (existing) existing.parentNode.removeChild(existing);
      return;
    }
    var label = heading.textContent.trim() + " \u2193";
    if (existing && existing.parentNode === title.parentNode) {
      if (existing.textContent !== label) existing.textContent = label;
      syncJumpLinkNeeded(existing, heading);
      return;
    }
    if (existing) existing.parentNode.removeChild(existing);

    var link = el("button", "pocket-jump-link", label);
    link.type = "button";
    link.addEventListener("click", function () {
      var target = findIngredientsHeading();
      if (!target) return;
      var reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      // Leave room for the top bar and the floating recipe toolbar.
      var top = target.getBoundingClientRect().top + window.scrollY - 128;
      target.tabIndex = -1;
      target.style.outline = "none";
      target.focus({ preventScroll: true });
      window.scrollTo({ top: top, behavior: reduce ? "auto" : "smooth" });
    });
    title.parentNode.appendChild(link);
    syncJumpLinkNeeded(link, heading);
  }

  var syncScheduled = false;
  function scheduleSync() {
    if (syncScheduled) return;
    syncScheduled = true;
    var run = function () {
      syncScheduled = false;
      try {
        syncRecipeEnrichButton();
        syncAiFeedEntryPoints();
        syncSidebarBrandBadge();
        syncRecipeHeroLayout();
        syncRecipeAuthor();
        syncRecipeFacts();
        syncIngredientsJumpLink();
        syncIconButtonLabels();
        syncStepHeadings();
        syncEmptyStepsPrompt();
        syncMealTypesButton();
        syncMealSuggestion();
        syncChooseUsername();
        if (activeMealDialog) applyThemeClass(activeMealDialog.backdrop);
        if (activeModalBackdrop) applyThemeClass(activeModalBackdrop);
        if (activeFeedBackdrop) applyThemeClass(activeFeedBackdrop);
      } catch (_) {
        // Never break host page rendering.
      }
    };
    if (typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(run);
    } else {
      setTimeout(run, 50);
    }
  }

  function installNavigationHooks() {
    try {
      var origPush = history.pushState;
      var origReplace = history.replaceState;
      if (typeof origPush === "function") {
        history.pushState = function () {
          var res = origPush.apply(this, arguments);
          scheduleSync();
          return res;
        };
      }
      if (typeof origReplace === "function") {
        history.replaceState = function () {
          var res = origReplace.apply(this, arguments);
          scheduleSync();
          return res;
        };
      }
      window.addEventListener("popstate", scheduleSync);
    } catch (_) {
      // Ignore history hook failures.
    }
  }

  function boot() {
    try {
      installNavigationHooks();
      watchRandomMealRequests();
      watchInviteEmailRequests();
      scheduleSync();
      // Turning the phone changes whether the jump button is needed. Ignore height-only
      // changes, which happen whenever the browser's bars slide away.
      var lastWidth = window.innerWidth;
      window.addEventListener("resize", function () {
        if (window.innerWidth === lastWidth) return;
        lastWidth = window.innerWidth;
        scheduleSync();
      });
      // Toggles such as favourites swap their tooltip text without adding nodes.
      document.addEventListener("click", function () {
        setTimeout(scheduleSync, 500);
      });
      if (typeof MutationObserver === "function" && document.body) {
        var observer = new MutationObserver(scheduleSync);
        observer.observe(document.body, { childList: true, subtree: true });
      }
    } catch (_) {
      // Never crash host app on boot.
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
