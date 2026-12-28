<p>
  <a href="https://github.com/runpockets/pockets">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="pocket/proxy/pockets-edition-dark.svg">
      <source media="(prefers-color-scheme: light)" srcset="pocket/proxy/pockets-edition-light.svg">
      <img alt="Pockets Edition" src="pocket/proxy/pockets-edition-dark.svg" height="28">
    </picture>
  </a>
</p>

# Mealie - Pockets Edition

A [Pockets](https://github.com/runpockets/pockets) version of [Mealie](https://github.com/mealie-recipes/mealie), the self-hosted recipe manager, meal planner, and shopping list created by [Hayden (hay-kot)](https://github.com/hay-kot) and the Mealie contributors.

This Pocket runs the official, unmodified Mealie v3.33.0 container image. A small companion proxy sits in front of it and adds a refreshed design, better ingredient imports, and optional AI recipe tools. Mealie's own source code is not copied or forked here.

![Recipes page on desktop in Mealie Pockets Edition](docs/recipes-desktop.jpg)

<p align="center">
  <img src="docs/recipes-mobile.jpg" alt="Recipes page on a phone in Mealie Pockets Edition" width="320">
</p>

## What comes from Mealie

Recipe import from a URL, the recipe editor, meal planner, shopping lists, cookbooks, households, user accounts, translations, and the REST API are all Mealie. See the [Mealie documentation](https://docs.mealie.io/) for how to use them.

## What Pockets Edition changes and adds

### Design

- **New themes:** a dark editorial theme with Mealie orange accents and a crisp light theme, with restyled buttons, filters, recipe cards, and sidebar.
- **Reworked recipe page:** on desktop, the title sits beside the whole, uncropped photo. Phones get a full-width photo and compact details.

### Ingredient imports

- **Combined lines are split:** `cooked rice grated cheddar and soured cream, to serve` becomes separate ingredients.
- **Fewer false substitutions:** ingredients joined by "and" are no longer recorded as substitutes for each other.

### Random meals that fit

Mealie picks random meals from every recipe unless you add rules. **Meal types** in the meal planner sorts your recipes and adds those rules for you, so a random dinner is a dinner.

- AI can suggest meals for unsorted recipes. You review the suggestions before anything is saved, or pick meals yourself without AI.
- Meal types are ordinary Mealie categories, and existing ones such as `Supper` or `Smoothie` are recognized (English names only).
- Rules you wrote or edited are never changed.

### Optional AI tools

These need an AI provider configured in Mealie. Everything else works without one.

- **Enrich a recipe:** link ingredients to steps, add step timers, parse ingredients, and suggest tags and categories. You preview the changes and choose which to apply.
- **Write missing steps:** for recipes with no instructions, AI asks a few clarifying questions and drafts the steps for you to review.
- **AI Feed:** a log of AI activity, with one-click revert for changes you applied.
- **Tuned prompts:** Pockets Edition defaults are added to Mealie's AI prompt settings when those prompts have not been customized.

## Run in Pockets

1. Install [Pockets](https://github.com/runpockets/pockets).
2. Add this Pocket:
   - **From GitHub:** open **New pocket → GitHub** in Pockets, or run `pockets add thetoasteth/mealie-pocket`.
   - **From a local clone:** run `pockets link .` (or choose **New pocket → Local folder → Link folder** in Pockets).
3. Click **Build & start**. No variables are required.
4. Sign in with Mealie's default admin account, then **change the email and password straight away**:
   - Email: `changeme@example.com`
   - Password: `MyPassword`

## Setting up AI

Add a provider in Mealie's AI provider settings. Hosted OpenAI-compatible services and local servers such as Ollama or LM Studio both work.

If your provider needs an API key, also set `AI_API_KEY` in Pockets **Runtime variables**. The proxy contacts the provider directly for clarifying questions, step generation, and meal type suggestions, and it cannot read the key saved in Mealie. Leave it blank for local servers that need no key.

AI features send recipe text to the provider you choose.

## Runtime variables

All variables are optional.

| Variable | Kind | Default | Purpose |
| --- | --- | --- | --- |
| `TZ` | `plain` | `UTC` | Server timezone (IANA name, e.g. `America/New_York`) for scheduled tasks and meal planning |
| `BASE_URL` | `plain` | `http://localhost:9000` | Address used in invitation links, password resets, and notifications. Set it to your Pocket's own address if you use these |
| `ALLOW_SIGNUP` | `plain` | `false` | Allow registration without an invitation |
| `DEFAULT_GROUP` | `plain` | `Home` | Default group for new users |
| `DEFAULT_HOUSEHOLD` | `plain` | `Family` | Default household for new users |
| `AI_API_KEY` | `secret` | *(empty)* | API key for the AI tools that contact your provider directly |
| `SMTP_HOST` | `plain` | *(empty)* | SMTP server for invitations and password resets |
| `SMTP_PORT` | `plain` | `587` | SMTP port |
| `SMTP_FROM_NAME` | `plain` | `Mealie` | Sender display name |
| `SMTP_FROM_EMAIL` | `plain` | *(empty)* | Sender email address |
| `SMTP_AUTH_STRATEGY` | `plain` | `TLS` | `TLS`, `SSL`, or `NONE` |
| `SMTP_USER` | `plain` | *(empty)* | SMTP username |
| `SMTP_PASSWORD` | `secret` | *(empty)* | SMTP password |

## What's included

- **`mealie` (`hkotel/mealie:v3.33.0`):** the official image using SQLite, with a 1 GB memory limit. It starts with the narrow Linux capabilities its entrypoint needs, then drops to a non-root user.
- **`ui-proxy` (`pocket/proxy/`):** a dependency-free, non-root Node.js proxy with a 128 MB memory limit that adds everything listed above.
- **Storage:** recipes, images, and the database live in the `mealie-data` volume. The AI Feed and meal type state live in `proxy-data`. Pockets backs up both automatically.

Runs on ARM64 and AMD64.

## Pocket and Mealie versions

This Pocket has its own version number so its fixes can ship independently of Mealie. Pocket v1.0.0 runs Mealie v3.33.0.

## Local verification

```sh
pockets validate
node --test pocket/proxy/server.test.js
```

## License and credits

Mealie is developed by the [Mealie project](https://github.com/mealie-recipes/mealie) and licensed under AGPL-3.0. This Pocket is an independent adaptation and is also licensed under [AGPL-3.0](LICENSE). Please report problems with the Pockets Edition features here, not to the Mealie project.
