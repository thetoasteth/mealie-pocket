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

It runs the official Mealie v3.33.0 image, with a small proxy in front that adds the Pockets Edition features.

<p align="center">
  <img src="docs/recipes-desktop.jpg" alt="Recipes page on desktop in Mealie Pockets Edition" width="74%"> <img src="docs/recipes-mobile.jpg" alt="Recipes page on a phone in Mealie Pockets Edition" width="24.2%">
</p>

## What Pockets Edition adds

- **Enhanced UI:** improved for desktop and mobile, with new dark and light themes.
- **Meal types:** sort recipes into breakfast, lunch, dinner and so on, so the meal planner's random picks suit the meal.
- **AI tools (optional):** add ingredient links, timers, tags and categories to recipes, or write missing steps. You approve changes first and can undo them from the AI Feed.

Everything else is standard Mealie. See the [Mealie documentation](https://docs.mealie.io/).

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

If your provider needs an API key, also set `AI_API_KEY` in Pockets **Runtime variables**, because Pockets Edition cannot read the key saved in Mealie.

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

## Storage

Recipes, images, and settings are stored in volumes that Pockets backs up automatically.

## Local verification

```sh
pockets validate
node --test pocket/proxy/server.test.js
```

## License and credits

Mealie is developed by the [Mealie project](https://github.com/mealie-recipes/mealie) and licensed under AGPL-3.0. This Pocket is an independent adaptation and is also licensed under [AGPL-3.0](LICENSE). Please report problems with the Pockets Edition features here, not to the Mealie project.
