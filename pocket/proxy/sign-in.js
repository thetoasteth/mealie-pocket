// Added to the top of every page when OIDC_AUTO_REDIRECT is on, so people never see Mealie's
// login page flash by. It has to run in the page, not in the proxy: Mealie's service worker serves
// some pages, including the login page, from the browser's cache, so the proxy never sees them.
(function () {
  var SIGN_IN_URL = "/api/auth/oauth";
  var COVER_CLASS = "pocket-signing-in";
  // Long enough for the next page to be drawn before the cover comes off.
  var UNCOVER_DELAY_MS = 250;
  // Never leave someone stuck behind the cover if sign-in stalls.
  var COVER_LIMIT_MS = 20000;
  var root = document.documentElement;
  var uncoverTimer = null;
  var limitTimer = null;

  function hasSession() {
    return /(?:^|;\s*)mealie\.access_token=[^;\s]/.test(document.cookie);
  }

  // True while Mealie's login page is signing someone in by itself. ?direct=1 is the password page,
  // which is also where Mealie shows any sign-in error.
  function isSigningIn() {
    return (
      /^\/login\/?$/.test(window.location.pathname) &&
      new URLSearchParams(window.location.search).get("direct") !== "1"
    );
  }

  function addStyle() {
    var dark = false;
    try {
      var scheme = localStorage.getItem("vueuse-color-scheme");
      dark =
        scheme === "dark" ||
        (scheme !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    } catch (e) {
      // Private browsing can block storage. Light is fine.
    }
    var on = "html." + COVER_CLASS;
    var style = document.createElement("style");
    style.textContent =
      on + "{background:" + (dark ? "#1E1E1E" : "#FFFFFF") + "!important}" +
      on + " body{visibility:hidden!important}" +
      on + "::before{content:'';position:fixed;z-index:9999;top:50%;left:50%;width:40px;height:40px;" +
      "margin:-44px 0 0 -20px;box-sizing:border-box;border-radius:50%;border:3px solid rgba(229,131,37,.25);" +
      "border-top-color:#E58325;animation:pocket-signing-in 1s linear infinite}" +
      on + "::after{content:'Signing you in\\2026';position:fixed;z-index:9999;top:50%;left:0;right:0;" +
      "margin-top:12px;text-align:center;font:500 15px/1.5 system-ui,sans-serif;color:" +
      (dark ? "#E0E0E0" : "#424242") + "}" +
      "@keyframes pocket-signing-in{to{transform:rotate(360deg)}}" +
      "@media (prefers-reduced-motion:reduce){" + on + "::before{animation-duration:4s}}";
    document.head.appendChild(style);
  }

  function uncover() {
    clearTimeout(limitTimer);
    limitTimer = null;
    root.classList.remove(COVER_CLASS);
  }

  function update() {
    clearTimeout(uncoverTimer);
    if (isSigningIn()) {
      root.classList.add(COVER_CLASS);
      if (!limitTimer) limitTimer = setTimeout(uncover, COVER_LIMIT_MS);
    } else if (root.classList.contains(COVER_CLASS) && window.location.pathname !== "/") {
      // Mealie passes through a blank "/" on its way from the login page.
      uncoverTimer = setTimeout(uncover, UNCOVER_DELAY_MS);
    }
  }

  function goTo(url) {
    root.classList.add(COVER_CLASS);
    window.location.replace(url);
  }

  // Resolves with Mealie's public details, or null when it can't be reached. A redirect means a
  // service in front of Mealie, such as Cloudflare Access, wants people to sign in to it again.
  function readAbout() {
    return window
      .fetch("/api/app/about", { redirect: "manual", cache: "no-store" })
      .then(function (response) {
        if (response.type === "opaqueredirect") return { signInFirst: true };
        return response.ok ? response.json() : null;
      })
      .catch(function () {
        return null;
      });
  }

  addStyle();

  var params = new URLSearchParams(window.location.search);
  var online = navigator.onLine !== false;
  var atHome = window.location.pathname === "/";
  // Mealie remembers ?redirect itself, so let it handle those.
  var atLogin =
    isSigningIn() && !params.has("code") && !params.has("error") && !params.has("redirect");

  if ((atHome || atLogin) && !hasSession() && online) {
    if (atHome) {
      root.classList.add(COVER_CLASS);
      readAbout().then(function (about) {
        // Mealie names a default group only when its recipes are public.
        var slug = about && about.defaultGroupSlug;
        goTo(slug ? "/g/" + encodeURIComponent(slug) : SIGN_IN_URL);
      });
    } else {
      goTo(SIGN_IN_URL);
    }
    // Turn the rest of the page into hidden text, so Mealie can't load and start a second sign-in.
    document.write('<plaintext style="display:none">');
    return;
  }

  ["pushState", "replaceState"].forEach(function (name) {
    var original = window.history[name];
    window.history[name] = function () {
      var result = original.apply(this, arguments);
      update();
      return result;
    };
  });
  window.addEventListener("popstate", update);
  update();

  // Mealie's own session can outlast the one in front of it. A cached page would then open
  // blank, because every request it makes is sent off to sign in.
  if (hasSession() && online && !params.has("code")) {
    readAbout().then(function (about) {
      if (about && about.signInFirst) goTo(SIGN_IN_URL);
    });
  }
})();
