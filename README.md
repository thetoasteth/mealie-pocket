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

## Inviting people and sending email

Create an invite link from your Mealie profile page, then either copy it and send it yourself, or have Mealie email it.

If people will open Mealie at an address other than `localhost`, set `BASE_URL` to that address first. Otherwise the links in Mealie's emails won't work for them.

Email is off until you set it up. Without it, Mealie can't send invitations or password resets, and its **Forgot password** page says an email was sent even though none was.

To turn it on, add these in Pockets **Runtime variables**, then restart the Pocket. This example is for Gmail:

| Variable | Value |
| --- | --- |
| `SMTP_HOST` | `smtp.gmail.com` |
| `SMTP_PORT` | `587` |
| `SMTP_AUTH_STRATEGY` | `TLS` |
| `SMTP_FROM_EMAIL` | Your Gmail address |
| `SMTP_USER` | Your Gmail address |
| `SMTP_PASSWORD` | A Google [app password](https://support.google.com/accounts/answer/185833), not your normal password |

For other providers, use the SMTP details they give you. To check that it works, send a test email from Mealie's **Site Settings** page as an admin.

## Signing in with Google or another OIDC service

This is optional and off by default. It adds a sign-in button for any OpenID Connect (OIDC) service, such as Google, Authentik, or Keycloak. Password sign-in keeps working.

1. Decide which address people will use to open Mealie, for example `https://my-mac.example.ts.net:18805`. Google only accepts `https` addresses, except for `localhost`.
2. In your OIDC service, register Mealie as a confidential web application. Set the redirect URI to that address followed by `/login`. For Google, create an **OAuth client ID** of type **Web application** in the [Google Cloud Console](https://console.cloud.google.com/).
3. Add these in Pockets **Runtime variables**, then restart the Pocket:

| Variable | Value for Google |
| --- | --- |
| `BASE_URL` | The address from step 1, without `/login` |
| `OIDC_AUTH_ENABLED` | `true` |
| `OIDC_CONFIGURATION_URL` | `https://accounts.google.com/.well-known/openid-configuration` |
| `OIDC_CLIENT_ID` | The client ID from step 2 |
| `OIDC_CLIENT_SECRET` | The client secret from step 2 |
| `OIDC_PROVIDER_NAME` | `Google` |

The button only works when Mealie is opened at the `BASE_URL` address, because that is where the service sends people back to.

People need a Mealie account with the same email address, and the service must mark that email as verified. To create accounts automatically instead, set `OIDC_SIGNUP_ENABLED` to `true`. Anyone your service lets in can then join, so only do this with a service where you choose who gets in. Google on its own lets in anyone with a Google account.

New accounts go into a separate household called `Guests`, so people can see your recipes but not your meal plans or shopping lists. Everyone in `Guests` shares one meal plan and set of shopping lists. To use a different household, set `NEW_USER_HOUSEHOLD`. As an admin, you can move people to another household later. New people whose username is their email address are asked to choose a username on their first visit.

To skip Mealie's login page, set `OIDC_AUTO_REDIRECT` to `true`. People then see a short "Signing you in…" screen instead. You can still sign in with a password at `/login?direct=1`.

### One sign-in with Cloudflare Access

If you share Mealie through [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/), it can also sign people in to Mealie, so they don't need a Mealie password.

1. In Cloudflare, open **Zero Trust > Access controls > Applications** and create a **SaaS application**. Enter `Mealie` as the name and choose **OIDC**.
2. Set the redirect URL to your Mealie address followed by `/login`, for example `https://mealie.example.com/login`, and turn on **Proof Key for Code Exchange (PKCE)**.
3. Add the same **Allow** policy that protects your Mealie address, so both have the same guest list.
4. Add these in Pockets **Runtime variables**, then restart the Pocket:

| Variable | Value |
| --- | --- |
| `BASE_URL` | Your Mealie address, for example `https://mealie.example.com` |
| `OIDC_AUTH_ENABLED` | `true` |
| `OIDC_CONFIGURATION_URL` | The **Configuration endpoint** from Cloudflare |
| `OIDC_CLIENT_ID` | The **Client ID** from Cloudflare |
| `OIDC_CLIENT_SECRET` | The **Client secret** from Cloudflare |
| `OIDC_PROVIDER_NAME` | `Cloudflare` |
| `OIDC_NAME_CLAIM` | `email`, because people who sign in with an emailed code have no name in Cloudflare |
| `OIDC_REQUIRES_EMAIL_VERIFICATION` | `false`, because Cloudflare may not tell Mealie that an email is verified |
| `OIDC_SIGNUP_ENABLED` | `true` |
| `OIDC_AUTO_REDIRECT` | `true`, so people skip Mealie's login page |

Turning off `OIDC_REQUIRES_EMAIL_VERIFICATION` is safe when everyone signs in to Cloudflare with an emailed code or Google, because both prove that the person owns the address. Leave it on if you use a sign-in service that doesn't check email addresses. If Mealie says "Invalid Credentials" after someone signs in through Cloudflare, check this setting and `OIDC_NAME_CLAIM` first.

LDAP and reverse proxy sign-in are turned off in this Pocket.

## Runtime variables

All variables are optional.

| Variable | Kind | Default | Purpose |
| --- | --- | --- | --- |
| `TZ` | `plain` | `UTC` | Server timezone (IANA name, e.g. `America/New_York`) for scheduled tasks and meal planning |
| `BASE_URL` | `plain` | `http://localhost:9000` | Address used in invitation links, password resets, notifications, and OIDC sign-in. Set it to your Pocket's own address if you use these |
| `ALLOW_SIGNUP` | `plain` | `false` | Allow registration without an invitation |
| `DEFAULT_GROUP` | `plain` | `Home` | Default group for new users |
| `DEFAULT_HOUSEHOLD` | `plain` | `Family` | Household for the first admin account |
| `NEW_USER_HOUSEHOLD` | `plain` | `Guests` | Household for accounts created by OIDC sign-in. Made if it doesn't exist |
| `TOKEN_TIME` | `plain` | `720` | Hours people stay signed in to Mealie without using it |
| `AI_API_KEY` | `secret` | *(empty)* | API key for the AI tools that contact your provider directly |
| `SMTP_HOST` | `plain` | *(empty)* | SMTP server for invitations and password resets. See [Inviting people and sending email](#inviting-people-and-sending-email) |
| `SMTP_PORT` | `plain` | `587` | SMTP port |
| `SMTP_FROM_NAME` | `plain` | `Mealie` | Sender display name |
| `SMTP_FROM_EMAIL` | `plain` | *(empty)* | Sender email address |
| `SMTP_AUTH_STRATEGY` | `plain` | `TLS` | `TLS`, `SSL`, or `NONE` |
| `SMTP_USER` | `plain` | *(empty)* | SMTP username |
| `SMTP_PASSWORD` | `secret` | *(empty)* | SMTP password |
| `OIDC_AUTH_ENABLED` | `plain` | `false` | Turn on OIDC sign-in. See [Signing in with Google or another OIDC service](#signing-in-with-google-or-another-oidc-service) |
| `OIDC_CONFIGURATION_URL` | `plain` | *(empty)* | Your OIDC service's discovery URL |
| `OIDC_CLIENT_ID` | `plain` | *(empty)* | OIDC client ID |
| `OIDC_CLIENT_SECRET` | `secret` | *(empty)* | OIDC client secret |
| `OIDC_PROVIDER_NAME` | `plain` | `OAuth` | Name shown on the sign-in button |
| `OIDC_SIGNUP_ENABLED` | `plain` | `false` | Create accounts for new people who sign in through OIDC |
| `OIDC_AUTO_REDIRECT` | `plain` | `false` | Skip Mealie's login page and go straight to your OIDC service |
| `OIDC_NAME_CLAIM` | `plain` | `name` | Where to find a person's name in what the service sends |
| `OIDC_REQUIRES_EMAIL_VERIFICATION` | `plain` | `true` | Only accept emails the service marks as verified |

## Storage

Recipes, images, and settings are stored in volumes that Pockets backs up automatically.

## Local verification

```sh
pockets validate
node --test pocket/proxy/server.test.js
```

## License and credits

Mealie is developed by the [Mealie project](https://github.com/mealie-recipes/mealie) and licensed under AGPL-3.0. This Pocket is an independent adaptation and is also licensed under [AGPL-3.0](LICENSE). Please report problems with the Pockets Edition features here, not to the Mealie project.
