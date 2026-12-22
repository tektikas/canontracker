# CanonTracker brand assets

Logo, icons, illustrations, product screenshots and social cards in the writer landing's palette (`app/assets/main.css`, `app/DESIGN.md`): paper `#fff8ef`, ink `#261c30`, marigold `#f7b52c`, red pencil `#c4233f`; dark `#261c30` with parchment text. The mark is hand-authored SVG: a canon track with two hollow points and one red-pencil point. No generation model drew the logo or lettering.

## Logo and icons

- `public/brand/mark.svg`, `story-bible.svg` and `public/favicon.svg`: ink, parchment under `prefers-color-scheme: dark`, and the red-pencil middle point. `story-bible-mono.svg` uses `currentColor`. Legacy filenames stay stable. The wordmark is live Literata bold text (Georgia fallback); the font must be present when using standalone SVGs. The app loads Literata itself.
- `node scripts/brand/render-icons.mjs` (headless `playwright-cli`, or `PLAYWRIGHT_CLI=pwc`; ffmpeg; no ImageMagick) draws the mark on a paper `#fff8ef` square with safe padding and writes `icon-512.png`, `icon-192.png`, `apple-touch-icon.png` and the 32/16px `favicon.ico`. `site.webmanifest` and the `theme-color` meta use the paper colour (re-rendered 28 Nov 2026, c104).

## Illustrations (`public/art/*.webp`)

New art uses aiproxy (`POST https://gateway.example/v1/images/generations`). Override the base URL with `AIPROXY_BASE_URL` (default `https://gateway.example/v1`). The default Codex chat model is `codex/gpt-5.6-terra` for quality. Set `ART_MODEL=codex/gpt-5.6-luna` for a cheaper option. The original art used `codex/gpt-image-2` via OmniRoute. That model does not work on aiproxy.

The `canontracker-brand-art` key is Codex-only with a $10 monthly cap. the secret store also stores it at `<secret-entry>` in `AIPROXY_BRAND_ART_KEY`.

**Painted set (c99, 28 Nov 2026).** The spots the app shows (`LandingArt.vue`: marketing heroes, features, use cases, help, CTA) were repainted in the writer landing's warm gouache style with `codex/gpt-image-2`, transparent background, same file names and sizes. Prompts: [app-art-prompts.json](./app-art-prompts.json). Run `ART_PROMPTS=scripts/brand/app-art-prompts.json AIPROXY_KEY="$(pass show <secret-entry> | head -1)" node scripts/brand/generate-art.mjs <source dir> [name…]`, then square-pad, resize and encode with ffmpeg (no ImageMagick on the build machine): `ffmpeg -i <src>.png -vf "pad='max(iw,ih)':'max(iw,ih)':(ow-iw)/2:(oh-ih)/2:color=0x00000000,scale=400:400:flags=lanczos,format=yuva420p" -c:v libwebp -quality 82 -compression_level 6 public/art/<name>.webp` (`story-world`: 960px, quality 70). The model returns real alpha, so no cut-out step is needed. Not repainted: `pitch-*`, `impact` (only the old signed-out home) and `voice` (unused); they stay graphite until that page goes. `novelists` is still graphite: the gateway timed out on every attempt (28 Nov 2026); its prompt is ready in the file.

The graphite history below describes the set this replaced.

Pencil-and-ink spots and one hero, generated with **OmniRoute images** (`POST https://gateway.example/v1/images/generations`, model `codex/gpt-image-2`). The original prompt and size of every image is archived in [prompts.json](./prompts.json), keyed by file name; these historical prompts preserve the product's old name and warm colours before the graphite conversion. All subjects are original objects; no people, characters, brands or lettering.

The original sources used a warm ground. BiRefNet removed it before optimisation; `LandingArt.vue` displays the transparent cutouts directly in both themes. The rebrand converts their RGB to neutral graphite and keeps alpha and dimensions.

1. Generate: `AIPROXY_KEY="$(pass show <secret-entry> | head -1)" node scripts/brand/generate-art.mjs <source dir> [name…]`. Sources are PNG, 1254×1254; keep them outside `public/`. The script makes up to three attempts per image. Long, busy prompts time out more often (the hero prompt was shortened for that reason).
2. Cut out: send each source to BiRefNet (`POST https://models.example/v1/images/edits`, multipart `model=birefnet`, `image=@<file>`, `response_format=b64_json`; homelab, no key) and save the transparent PNGs in their own folder. The drawings then sit on the page in both themes with no paper plate.
3. Optimise: `node scripts/brand/optimise-art.mjs <cut-out dir>`. Keeps alpha (a source without alpha falls back to flood-filling its original ground), keeps the colours (graphite with one signal-orange accent, drawn that way by the prompts), resizes (hero 960px, pitch 800px, spots 400px) and writes WebP quality 82 with alpha quality 90.
4. Rebrand existing shipped artwork: `node scripts/brand/optimise-art.mjs --graphite`. Uses ImageMagick `-colorspace Gray -colorspace sRGB` and lossless WebP encoding in place; preserves dimensions and the alpha channel. This was applied to all 19 shipped cutouts on 3 Nov 2026. No image-generation service is needed.

## Product screenshots (`public/shots/*.webp` and the crops)

Real screens of the app with the bundled samples, regenerated by one script from one declarative list: [`scripts/shots/manifest.json`](../shots/manifest.json) (shots, routes, projects, setup states, viewports, themes, page steps, outputs and who embeds each) run by [`scripts/shots/run.mjs`](../shots/run.mjs), with the named setup states in [`scripts/shots/states.mjs`](../shots/states.mjs). Nothing is hand-taken or hand-edited: the states are the app's own API calls, in mock AI mode, so each sample replays its own recorded output.

```
pnpm build && node scripts/shots/local.mjs                    # the default: throwaway local server + shots admin + every shot, then cleanup
node scripts/shots/local.mjs --only review,conflicts --theme light
node scripts/shots/local.mjs --viewport mobile --out /tmp/mobile    # 390×844 into a scratch dir (an absolute --out is used as given)
node scripts/shots/run.mjs http://localhost:<port> [same options]   # the runner alone, against a server you started
node scripts/shots/run.mjs --list                             # shots × viewports × themes, outputs, consumers (no server)
node scripts/shots/run.mjs --check                            # every screenshot reference in app/, README, docs is a manifest output (no server)
node scripts/shots/run.mjs http://localhost:<port> --prepare-admin   # by hand only: prints NUXT_SITE_ADMINS=<id> for the server you started
```

`local.mjs` starts the built app (`.output`) on a free localhost port with its own empty `.data` in a temp directory, the default AI mode and none of your `NUXT_*`/`STRIPE_*` environment, signs up the shots admin, restarts the server with it as site admin, runs the runner, and removes everything. **The runner refuses any host but `localhost`, `127.0.0.1` or `::1`** before its first request (it creates accounts, loads samples and changes a site setting), so it cannot be pointed at staging or production. Run by hand against your own server, it needs a prod build with an **empty** `.data` and the default AI mode. It signs up a throwaway account ("Ada Marlow", "Northlight Studio"), loads Lantern Row, Broken Tide, Sherlock Holmes (verified candidates accepted, conflicts scanned) and The Ashbell Pass, walks the Ashbell Pass through review (figurative candidate rejected, verified candidates accepted), a conflict scan with two decisions, the Salt Gate → Saltgate merge, a proposed change to the bell rule, the sample voice take linked to its script and one Ask question, then captures each page with the headless Playwright CLI (`PLAYWRIGHT_CLI`, default `playwright-cli`; `PLAYWRIGHT_SESSION`, default `shots`) and writes WebP with ffmpeg (no ImageMagick). Only the states the selected shots need are set up. The session cookie carries the current project, so a project switch re-sets the browser cookie.

- **Theme and width:** each page shot is 1280×800 in light and dark, written at 1280 and 720 wide (`MarketingShot.vue` picks the theme with `prefers-color-scheme` and the width with `srcset`; lazy below the fold). Viewports (`desktop`, `mobile`) are defined at the top of the manifest; no consumer shows a mobile shot today, so `--viewport mobile --out <dir>` is for checking a design.
- **Crops:** an output with an `element` (css + `hasText` filters, optional `maxHeight`) is that card cut out of the live page at native size: `public/landing/review-blocked.webp` (the landing's blocked candidate) and `public/preview/landing-3/shot-{review,graph,conflicts,impact,library,team}.webp` (the `/preview/landing-3` artefacts). A crop's size follows the design: after a restyle, update the `width`/`height` of its consumer (`app/components/landing/Author.vue`, `app/pages/preview/landing-3.vue`).
- **Team page:** a Free studio is one person, so the Team page would show an upgrade notice instead of the invite form. `local.mjs` makes the shots admin a site admin so the runner can raise `plan.free.seats` through the settings API, as an operator would (the shot then shows the form). On a server you started yourself, do the same by hand: `--prepare-admin` once on the fresh server, restart it with `NUXT_SITE_ADMINS=<id>`; without it the runner says so and the shot shows the notice. The runner never reaches this on a non-local host.
- `watson-card` (Sherlock Holmes: the Watson's wound conflict card alone at 2× zoom, light) has no live consumer: the pitch deck PDF was built from it. Its `-1920` file is the card at its native 2× width when that is smaller.
- **Not here:** the Codex illustrations (`public/art`, `public/landing` covers/scenes, `public/preview/*` paintings) and the `og-*.png` social cards, which carry no app screen. `public/video-poster.webp` (a YouTube thumbnail composed around an older conflict screenshot) is referenced nowhere in the repo and is not regenerated.
- A new embed of a shot: add it to the manifest (`consumers` says who shows it), then `--check` confirms nothing in the repo points at a file the script does not write.

## Social cards (`public/og-*.png`)

`node scripts/brand/render-og.mjs http://localhost:<port>` renders [og.html](./og.html) at 1200×630 for each variant (`landing`, `default`, `agents`, `security`) with the installed `playwright-cli` (session `og`); the running app serves the illustration and self-hosted fonts from `public/fonts/`. It waits for Literata, Figtree and the art and fails if any is missing. Copy and composition live in `og.html`. Pages set their card through `useMarketingSeo()` (`app/utils/marketing.ts`); absolute URLs use `https://canontracker.trythis.work`.

## Sizes

| Group | Files | Bytes |
| --- | ---: | ---: |
| Illustrations `public/art/*.webp` | 19 | 519,602 |
| Screenshots `public/shots/*.webp` (including the watson-card crop) | 118 | 3,792,936 |
| Social cards `public/og-*.png` | 4 | 469,643 |
| Icons, favicons, manifest, logo SVGs | 9 | 42,780 |

A page downloads only what it shows. The home hero is a live card with both verified Watson quotes, so it needs no hero image. Illustrations and screenshots below the fold load lazily, one theme and width per screenshot. The grayscale art uses lossless WebP to preserve the existing alpha exactly; the one-off conversion increased its total size from about 619 KB to 1.1 MB.

## Pitch deck (`docs/pitch-deck.pdf`)

The hackathon deck, kept as a PDF. Its source page `/pitch` and `render-pitch.mjs` were removed after the community vote (2026-11-16); the `pitch-*` drawings in `prompts.json` stay because the home page uses them.
