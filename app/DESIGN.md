# CanonTracker design system: paper, ink and marigold

The app speaks the writer landing's language (signed-out `/`, components in `app/components/landing/`; approved by design on 28 Nov 2026): warm paper, plum-black ink, one marigold action, the editor's red pencil for slips, Literata for headings and the story's own words, Figtree for the tool. The app is a daily tool, so it uses the same colours, type and component family **calmer and denser** than the landing: no display-size type, no 52px pills, dense tables and lists.

- **Marigold** is the one thing to press and the mark of canon. `--action` fills the primary button (ink text, one per view); `--accent` is the same meaning as text, icons and thin marks (canon, accepted, the current place). On light paper marigold itself is too pale for text, so `--accent` is a deep marigold there; dark uses marigold itself.
- **Red pencil** (`--bad`, the landing's `#c4233f`): conflicts, unverified quotes, destructive actions. A wavy red underline marks a quote that isn't in the source, as the landing marks a slip.
- **Pencil** (`--pencil`, warm graphite, dashed outlines): proposed, not yet canon. Pending candidates, future workflow steps. It is not the landing's red pencil (that one is `--bad`); the token kept its old name and meaning.
- **Rust** (`--warn`): caution, approximate times. **Green** (`--good`): verified evidence. **Plum** (`--research`): research answers from outside sources, never canon.
- **Paper surfaces.** Light: paper page, a cream sheet for panels, a warmer second surface for the sidebar and table heads. Dark: the landing's dark band `#261c30` as the page, lighter plum sheets, parchment text.
- **Two faces.** Literata (a book face made for screens) sets headings and every word that comes from the story: statements, quotes, passages, entity titles in the palette. Figtree sets everything that belongs to the tool: labels, buttons, tables, badges, body copy. JetBrains Mono only for hashes, triples and line numbers.
- Calm by default: flat bordered sheets, no gradients, no decorative shadows, no entrance animations. One bold element per page at most (on Home it is the workflow rail).

### Meaning colours: what moved (c99)

| Meaning | Before (graphite) | Now (paper) | Token |
| --- | --- | --- | --- |
| Primary action | burnt orange fill, white text | marigold fill, ink text | `--action` (`.btn.primary`, Ask button, pending counts) |
| Canon / accepted / current place | burnt orange text | deep marigold text (light), marigold (dark) | `--accent`, `--accent-strong`, `--accent-soft` |
| Conflict / unverified | crimson `#b0173f` | red pencil `#c4233f` | `--bad` |
| Proposed, not yet canon | graphite, dashed | warm graphite, dashed | `--pencil` |
| Caution | amber `#8a5a00` | rust `#a8460c` (amber now sits too close to marigold) | `--warn` |
| Verified | green | green | `--good` |
| Research (outside sources) | plum | plum | `--research` |
| Found text, selection | amber tint | marigold highlight | `--highlight` |

Which marigold to use: a **fill** that marks the primary action or progress (button, done marker, progress bar) is `--action` with `--action-ink` text; a **selection** (filter pill, segment, chip, format or scope choice) is never that fill but the soft tint `--accent-soft` with an `--action-edge` border and ink text (see "Selected state"); **text, icons and thin rules** that mean canon or "you are here" are `--accent` (`--accent-strong` for small text on `--accent-soft`). Older page styles that fill with `--accent` still work (the `--accent` / `--accent-ink` pair passes in both themes) but read as deep marigold in light; screen restyles move them to `--action`.

## Tokens (`app/assets/main.css`)

All colours are CSS variables with a light set and a dark set (`prefers-color-scheme: dark`, or `data-theme` on `<html>` when a person used the theme toggle or the palette's "Toggle theme"). One theme rule for every page, the public site and `/` included; see "Theme" under "Public site". Print and PDF always use the light set. `.paper-light` on an element re-applies the light set inside a dark page, for a picture of paper that stays paper in both themes (the print preview's page on `/export/print`): the element and everything in it read the light tokens, ink text included. Never hard-code a hex in a page; token **names** are stable, only values change. Audited 5 Dec 2026 (c149): every colour in the signed-in app is a token. Three literals stay on purpose: `#000` in `mask-image` gradients (a mask reads only alpha, never shows as a colour), the print book's `@page` margin text in `BookView.vue` (margin boxes can't read custom properties; print is light paper only), and each palette's `canvas` in `shared/utils/palettes.ts` (the browser's theme-color, = `--canvas`; the contrast check compares them).

| Group | Tokens |
| --- | --- |
| Surfaces | `--canvas` (page), `--surface` (sidebar, table heads, sunk panels), `--raised` (sheets: panels, inputs, dialogs), `--sunken` (hover, neutral badge, disabled fill), `--quote-bg` |
| Text | `--ink`, `--muted` (secondary), `--faint` (meta, counts). All three meet 4.5:1 on all five surfaces and on `--accent-soft` (the current nav row, info notices, a selected chip) in both themes; keep it that way when tuning. |
| Lines | `--line`, `--line-strong` (buttons, dashed pencil, dividers that must show), `--field-edge` (the resting border of inputs, selects and textareas only: ≥ 3:1 on the sheets fields sit on, WCAG 1.4.11) |
| Action | `--action` (marigold fill), `--action-hover`, `--action-ink` (text on it), `--action-edge` (its border, quote rules, link underlines) |
| Meaning | `--accent` / `--accent-strong` / `--accent-soft` / `--accent-ink`, `--pencil` / `--pencil-soft`, `--good`, `--warn`, `--bad`, `--research` (each with `-soft`), `--brand-dot` (the mark's middle point), `--slate` / `--slate-soft` and `--teal` / `--teal-soft` (entity-type colours only; they mean nothing) |
| Focus and find | `--focus` (ring colour, = ink), `--highlight` (found text, selection; ink on it) |
| Type | `--font-ui` Figtree, `--font-heading` and `--font-story` Literata, `--font-code` JetBrains Mono. Sizes `--text-xs` 12 · `sm` 13 · `base` 14 (UI body) · `md` 16 (story text, panel titles 17) · `lg` 19 (dialog titles) · `xl` 22 (page title on phones) · `2xl` 28 (page title) |
| Space | 4px grid: `--s-1` 4, `--s-2` 8, `--s-3` 12, `--s-4` 16, `--s-5` 24, `--s-6` 32, `--s-7` 48 |
| Radius | `--r-sm` 6 (badges), `--r-md` 8 (inputs, nav rows, notices), `--r-lg` 12 (panels, dialogs, menus), `--r-pill` (buttons only) |
| Elevation | `--elev-panel`: a hair of warm shadow under sheets in light (none in dark). `--elev-overlay` only for things that float (menus, dialogs, drawer, Ask button). `--scrim` behind modal sheets and the drawer. |
| Motion | `--dur-1` 120ms (hover), `--dur-2` 220ms (drawer), `--ease`. Motion only answers a user action; `prefers-reduced-motion` turns it off. |

Fonts are self-hosted as variable WOFF2 files in `public/fonts/` and declared with `font-display: swap` in `app/assets/fonts.css` (Figtree 400–700 with italics, Literata 400–800 upright and 400–700 italic with optical sizes `7..72`, JetBrains Mono 400–500; SIL Open Font License 1.1 in `public/fonts/OFL.txt`), with metric-adjusted system fallbacks in `main.css`. No font request leaves for Google Fonts.

### Colour palettes (c149)

A person can pick a palette in Settings → Profile → **Colours** (`users.palette`, `shared/utils/palettes.ts`): **Paper** (the default: the values in this file, and what every Help screenshot shows), **Classic** (graphite and burnt orange, the tokens from before c99 with the later tokens filled in; accent, green and teal a shade darker than they were so every pair passes), **Harbour** (cool grey-blue, sea-blue marks) and **High contrast** (white/black sheets, black/white ink). Each sets every colour token in `app/assets/palettes.css` as `light-dark(light, dark)`, so the theme switch works with every palette. Only the signed-in app layout puts `data-palette` on `<html>`; the public site, help, share links, print, exports and e-mails always use Paper. Shadows, radii and type are the same in every palette. `node scripts/palette-contrast-check.ts` computes every pair below for every palette in both themes (text 4.5:1, field edges, focus ring and the select arrow 3:1); the colour-token list is read from `main.css` (every custom property in its first `:root` block whose value is a hex, a colour function or a named colour, minus `--select-chevron`, `--elev-*`, `--shadow-pinned`), so a new colour token must be added to every palette or the check fails. It also guards: `--action` against every sheet at 3:1 (graphics: progress bars, timeline marks, button edges), the highlight against the quote box (1.2:1, Harbour 1.4:1; ink on it 4.5:1) and High contrast text at 7:1; a colour value it can't compute (anything but `#hex` / `rgb()`) fails with a message. Paper keeps its known weak pairs (marigold `--action` on paper 1.5-1.8:1, the cream highlight on the cream quote box), listed by the check as accepted Paper exceptions. Palette-only rules in `palettes.css` (all inside `@supports (light-dark())`, so an old browser keeps Paper): `accent-color` for check boxes and radios (not Paper), and High contrast's selection cue (a 5px bar and 2px ring in `--ink` on the active sidebar item and the selected Review queue row), a ring on every chip, a 3px ink bar on the active phone bottom-bar item, `--approx` stripes for the fuzzy band and swatch, a selected timeline item ringed by box-shadow so the 2px focus outline stays distinct, Classic's neutral selected Review row, and a solid chip behind the timeline's "… N d" gap label. `--approx` / `--approx-soft` colour the timeline's approximate (fuzzy) band and its legend swatch: rust like `--warn` in Paper, the palette's own accent in Harbour and High contrast. In the signed-in app the browser's `theme-color` follows the palette's canvas.

### Palettes and measured contrast

WCAG 2.x contrast ratios, computed from the values in `main.css` (sRGB relative luminance). "Min" is the lowest ratio over the five surfaces (`--canvas`, `--surface`, `--raised`, `--sunken`, `--quote-bg`); "soft" is the ratio on `--accent-soft`, the marigold tint that text also sits on (current nav row with its count, info notice, selected chip). Text needs 4.5:1, status and entity-type colours as graphics 3:1, field edges 3:1.

| Token | Light | Min on surfaces / soft | Dark | Min on surfaces / soft |
| --- | --- | --- | --- | --- |
| `--canvas` | `#fff8ef` | | `#261c30` | |
| `--surface` | `#fbefdf` | | `#2c2137` | |
| `--raised` | `#fffdf9` | | `#33273f` | |
| `--sunken` | `#f5e6d3` | | `#1e1626` | |
| `--quote-bg` | `#fdf3e5` | | `#2f2439` | |
| `--accent-soft` | `#fdedc8` | | `#4b3818` (an amber tint; the earlier `#4a3826` read as brown on plum) | |
| `--line` / `--line-strong` | `#ead8c1` / `#d3bb9c` | | `#42344d` / `#5a4a64` | |
| `--field-edge` (graphic) | `#a08566` | 3.42 on `--raised`, 3.30 `--canvas`, 3.06 `--surface` | `#8a7896` | 3.47 / 4.03 / 3.77 |
| `--ink` | `#261c30` | 13.28 / 14.04 | `#ece2d4` | 10.91 / 8.73 |
| `--muted` | `#594d66` | 6.40 / 6.77 | `#c7b9aa` | 7.29 / 5.83 |
| `--faint` | `#6b5f75` | 4.87 / 5.15 | `#b5a79a` | 5.96 / 4.77 |
| `--accent` | `#865500` | 5.17 / 5.47 | `#f7b52c` | 7.72 / 6.18 |
| `--accent-strong` | `#6e4500` | 6.82 / 7.21 | `#ffd27a` | 9.82 / 7.85 |
| `--pencil` | `#6a5f72` | 4.91 / 5.19 | `#b8abc2` | 6.42 / 5.13 |
| `--good` (text: 94% good + 6% ink) | `#2b7148` (`#2b6c47`) | 4.82 (5.13) | `#74cf98` (`#7bd09c`) | 7.40 (7.55) |
| `--warn` | `#a8460c` | 4.83 / 5.11 | `#f6a06a` | 6.76 / 5.41 |
| `--bad` | `#c4233f` | 4.68 | `#ff7a90` | 5.62 |
| `--research` | `#7b3a7c` | 6.26 | `#e0aee3` | 7.54 |
| `--slate` (entity types only) | `#36598a` | 5.81 (5.74 on `--slate-soft` `#e3e7ef`) | `#93b4e6` | 6.60 (6.01 on `#2e3148`) |
| `--teal` (entity types only) | `#0e6f7e` | 4.77 (4.85 on `--teal-soft` `#dcedf0`) | `#5fd0d6` | 7.64 (7.05 on `#203538`) |
| `--action` / `--action-hover` (fills) | `#f7b52c` / `#ffd77a` | | same | |
| `--action-edge` | `#d9980f` | | `#f7b52c` | |
| `--brand-dot` | `#c4233f` | | `#ff7a90` | |
| `--highlight` | `#ffe39a` | | `#6e5424` | |

Pairs that carry text:

| Pair | Light | Dark |
| --- | --- | --- |
| `--action-ink` on `--action` (primary button) | 8.98 | 8.98 |
| `--action-ink` on `--action-hover` | 11.81 | 11.81 |
| `--accent-ink` on `--accent` (pages that fill with accent) | 6.24 | 8.98 |
| `--accent-strong` on `--accent-soft` (canon badge, info notice) | 7.21 | 7.85 |
| `--accent` on `--accent-soft` | 5.47 | 6.18 |
| `--faint` on `--accent-soft` (count in the current nav row) | 5.15 | 4.77 |
| `--warn` on `--warn-soft` | 4.89 | 5.90 |
| `--bad` on `--bad-soft` | 4.71 | 5.36 |
| good text on `--good-soft` | 5.27 | 6.64 |
| `--research` on `--research-soft` | 6.25 | 6.88 |
| `--pencil` on `--pencil-soft` | 4.80 | 5.82 |
| `--muted` on `--sunken` (neutral badge) | 6.40 | 9.14 |
| `--raised` on `--bad` (conflict count) | 5.65 | 5.62 |
| `--ink` on `--highlight` (found text) | 12.94 | 5.55 |
| `--focus` ring on `--canvas` / `--raised` | 15.43 / 16.01 | 12.70 / 10.91 |

Status and entity-type colours (badges, Settings → Entity types, graph nodes) are apart from each other by at least ΔE76 20 in both themes. The closest pairs: light `--accent`/`--warn` 23.3 (deep marigold vs rust) and `--pencil`/`--slate` 23.0, dark `--pencil`/`--slate` 20.3 and `--research`/`--pencil` 21.2; `--good`/`--teal` 34.3 light, 33.1 dark, `--slate`/`--teal` 28.4 light. The exceptions are the three colourless ones: Plain (`--muted`) sits only 8.3 from Pencil in light and 20.9 in dark (two grey dots, so the default types never use both), and Ink 14.5 from Plain in dark (a light dot against a grey one, told apart by lightness).

**Entity-type colours** (`TYPE_COLORS` in `shared/utils/entities.ts`, `.kt-*` here) carry the palette's names: Plain, Marigold, Rust, Red pencil, Green, Teal, Slate, Plum, Pencil, Ink. A new project's default types each get their own (Character marigold, NPC plum, Location green, Item rust, Ability slate, Quest teal, Faction red pencil, Event ink, Other plain), so no two legend dots or graph nodes match; existing projects keep the colours they have.

**Field edges.** Inputs, selects and textareas rest on `--field-edge` (3.4:1 on `--raised` in both themes), so a field reads as a field without its label; hover darkens it to `--muted`, focus adds the ink edge and marigold halo. A select's arrow is the token `--select-chevron` (a data-URI icon can't read a variable, so it holds `--muted`'s value for each theme, 6.4:1 light and 7.3:1 dark on `--raised`); date inputs take the same field look and follow the theme's `color-scheme`. Buttons keep the quieter `--line-strong`: they are identified by their label and pill shape.

## Component rules

Decided once here so every screen agrees.

- **Buttons** (`.btn`, `<UiButton>`): the landing's pill at a tool's size. Heights `sm` 28 · `md` 34 · `lg` 40, all 44 on phones (≤ 720px). Figtree 600; primary 700. **Primary** = marigold fill, a darker marigold edge, ink text: one per view, the thing the page is for. **Secondary** (default) = a quiet `--line-strong` outline on the sheet that turns ink on hover: dense screens have many of them, and an ink outline on each would shout. **Ghost** = text only. **Danger** = red-pencil text, red tint on hover. **Good** = green text. **Disabled** = the plain secondary look (sheet fill, `--line-strong` edge, ink label) at 50% opacity with a not-allowed cursor, for every variant except ghost (text only, faded): a disabled primary must not read as the thing to press, and a fill darker than the page reads as a hole on plum. A busy (loading) button keeps its own look with a spinner. Why pills: on the landing the pill is the thing you press; keeping it for buttons only (badges, inputs and panels are rectangles) means a pill always means "press me".
- **Panels** (`.panel`, `.card`, `<UiPanel>`): a cream sheet on paper, 1px `--line`, radius 12, a hair of warm shadow in light (none in dark). Padding 16/24 (16 on phones). Panel titles are Literata 17px; page titles Literata 28px (22 on phones). `sunk` panels sit on `--surface` with no shadow. The landing's rotated, deep-shadow "torn page" is for the marketing site only.
- **Badges** (`.chip`, `<UiBadge>`): rounded rectangles (radius 6), 20px, Figtree 600 12px, soft tint with the tone's text colour; `pencil` is a dashed outline with no fill. Not pills, so a badge never looks pressable. At most three in a row.
- **Notices** (`.notice`): the soft tint of their tone with a 3px rule down the left edge, the landing's margin-note mark (marigold for info, rust, red pencil, green). Their buttons are outlines (one primary per view). AI paused or used up is rust caution (`AiBlockedNotice`, the sidebar `AiMeter`'s blocked state), never red pencil: red means a conflict or a destructive action.
- **Quotes** (`.quote`): Literata italic on `--quote-bg` with a marigold rule; `.unverified` swaps the rule for red pencil and adds a wavy red underline; `.prior` is a dashed pencil rule.
- **Tabs** (`.tabs`, `<UiTabs>`, the Settings tabs): Figtree 600, muted until selected; the selected tab is ink with a 3px `--accent` underline. When the row is wider than the screen it scrolls sideways: the cut edge fades out (left, right or both) and the selected tab is scrolled into view on load and on every change (`useOverflowMore`), so a tab is never left cut mid-word with no cue.
- **Selected state** (filter pills, segments, chip groups: Export format and scope, Entities and Audit filters, Write's kind, the timeline's axis): one look, Write's kind picker: `--accent-soft` fill, `--action-edge` border, ink text, counts in `--faint`. Never the solid `--action` fill: that is the one button to press, and a selection must not look like a button. The global `.choice` class draws it; mark the state with `aria-pressed`, `aria-checked`, `aria-selected` (or `.on` on a label around a radio).
- **One primary per view.** Exactly one marigold fill on a screen: the thing the page is for. Everything beside it is an outline. Examples: Library = Upload files (the AI notice's buttons are outlines); Export = Download Markdown (Create link is an outline); Home = Start review (Take the tour is an outline); Plans = the Team plan's button (Individual is an outline); an empty state's one action. Notices never carry a primary.
- **Empty states** (`<UiEmptyState>`): one look everywhere: a centred note on a sheet, a 44px marigold-tinted icon, a Literata 16px title, one or two muted sentences (≤ 46ch), then its action. On its own on a page it is the sheet (panel look, 48px above and below); inside a panel, card or dialog it sits flat in that sheet with the same distance to the sheet's edge. Never a floating note on the bare page.
- **E-mail confirmation**: one notice (`EmailBanner`, the info tint with a mail icon) with the same two actions everywhere: **Resend e-mail** (a small outline button) and **Change address** (an inline link to Profile, always there), wherever the confirmation is what unlocks the free AI trial: under the page header in the app, and inline where an AI feature is paused (`AiBlockedNotice` renders the same component, adding what is paused there). On phones it is one row, the text beside a small Resend button (44px tap area) instead of a stacked block.
- **Navigation**: the current place is a marigold-tinted row (`--accent-soft`) with ink text, like a highlighted line. Pending count: marigold pill with ink; open conflicts: red-pencil pill.
- **Links**: ink with a marigold underline (`--action-edge`), ink underline on hover, as on the landing.
- **Focus**: 2px `--focus` (ink) outline, 2px offset, on everything focusable. Fields: an ink edge inside a 3px marigold halo, so focus reads on paper and on dark without a heavy black box.
- **Spacing**: the 4px grid above. Page rhythm 24 between blocks, 12 inside stacks, 8 between controls in a row. Tables keep 10/12 cell padding and 14px text; lists stay one line per item where they were.

### Landing vs app

| | Landing (marketing) | App (daily tool) |
| --- | --- | --- |
| Headings | Literata 800, up to 100px | Literata 600–650, 28px page title, 17px panel title |
| Body | 17–19px Figtree | 14px Figtree UI, 16px Literata story text |
| Buttons | 52px pills, 2px ink outline for the second action | 28/34/40px pills, quiet outline for the second action |
| Surfaces | full-bleed bands, rotated sheets with deep shadows | flat sheets with a 1px rule |
| Art | large painted scenes | painted spot art on marketing and help pages only; app screens use line icons |
| Themes | light and dark (light by default; dark designed on plum, see "Public site") | light and dark |

## Brand

The mark is a canon track on a 32×32 grid: a short horizontal ink line joins three points. The outer two are small hollow ink circles; the middle is a filled red-pencil circle (`--brand-dot`, the landing's `#c4233f`; `#ff7a90` on dark), the accepted fact. Keep at least one quarter of the mark’s width clear around it. Minimum size: 16px for the mark, 140px for the horizontal lockup. Do not stretch, rotate, add shadows or place it on a busy image.

The wordmark is live text "CanonTracker" in Literata 700. The lockup is `BrandMark.vue` (drawn with `--ink` and `--brand-dot`, so it follows the theme: a red-pencil point on paper, `#ff7a90` on plum) beside the wordmark, and it is the same pair everywhere: the site header and footer (30px mark, 1.3rem wordmark; the header keeps the mark at every width, phones included) and the app's sidebar and top bar (26px mark, 1.125rem), the app's own header, and the e-mail layout (the same three points drawn in HTML, so it shows with images off). Never a second, hand-drawn copy of the mark. Standalone vectors live in `public/brand/`: `mark.svg`, `story-bible.svg` and `public/favicon.svg` adapt to the system theme; `story-bible-mono.svg` uses `currentColor` when inlined. The legacy asset paths stay stable; standalone SVGs need Literata on the consuming system (Georgia fallback). The raster icons (`icon-*.png`, `apple-touch-icon.png`, `favicon.ico`, from `scripts/brand/render-icons.mjs`) and the social cards (`og-*.png`) carry the same mark in the red-pencil palette.

Illustrations live in `public/art/` as transparent square WebP spots (400px; `story-world` 960px), painted in the landing's warm gouache style and generated with Codex (`scripts/brand/app-art-prompts.json`, `scripts/brand/README.md`). They show on the marketing and help pages through `LandingArt.vue`, on paper and on dark alike. They are editorial artwork, never canon or screenshots, with no lettering, people or brands. Product screenshots for the public site live in `public/shots/` (light and dark, re-taken by `scripts/shots/run.mjs` from `scripts/shots/manifest.json`).

## Components (`app/components/ui/`, auto-imported as `Ui*`)

| Component | Use |
| --- | --- |
| `<UiPageHeader title description>` | Top of every page. `#actions` slot for the page's main button. Default slot replaces the description. |
| `<UiPanel title description flush sunk as>` | One block of content. `flush` for edge-to-edge tables/lists, `sunk` for nested panels. `#actions` slot in the header. |
| `<UiButton variant size to icon loading disabled>` | `variant`: `secondary` (default), `primary` (one per view), `ghost`, `danger`, `good`. `size`: `sm`, `md`, `lg`. With `to` it renders a link. |
| `<UiBadge tone dot>` | Status. `tone`: `neutral`, `pencil` (proposed), `accent` (canon), `good` (verified), `warn` (caution), `bad` (conflict). `dot` for live states. Never fill a row with more than three. |
| `<UiField label hint error>` | Wraps one input/select/textarea. |
| `<UiTabs v-model :items="[{ value, label, count }]">` | In-page views (Canon: facts, graph, …). One row that scrolls sideways when narrow, with a fade on each cut edge; the selected tab scrolls into view. |
| `<UiEmptyState title icon>` | Say what is missing, then `#actions` with the button that fills it. A sheet on its own; flat inside a panel. |
| `<UiDialog v-model:open title wide>` | Modal sheet on the native `<dialog>` (focus trap, Esc, backdrop), a bottom sheet on phones. `#actions` slot for the footer buttons. |
| `askConfirm({ title, body, confirm, danger })` | Await it instead of the browser's `confirm()`; `<UiConfirm>` in `app.vue` shows it. Never use `confirm()`/`alert()`. |
| `<UiIcon name size label>` | Inline SVG stroke icons. Add new paths to the map in `Icon.vue`. |

Domain components restyled to this language: `SourceRef` (quote + source link + verification badge) and `FactSummary` (kind/time badges, statement, triple, optional sources).

The components render the same global classes old pages use, so both stay consistent: `.btn` (`.primary .ghost .danger .good .sm .lg`), `.choice` (a selectable pill in a filter or segment group), `.chip` (= badge tones), `.card` (= panel), `.page-head`, `.tabs`, `.notice` (`.info .warn .bad`), `.empty`, `.stack`, `.row`, `.spread`, `.grid-2`, `.statement`, `.triple`, `.quote` (`.unverified .prior`), `.passage`, `.table-wrap`, `.muted`, `.faint`, `.small`, `.mono`, `.hide-sm`. New pages should prefer the components; don't invent new global classes for one page (use scoped styles).

## Command palette

`<CommandPalette>` (in the default layout) opens with Ctrl/⌘ K or the Search button (sidebar; top bar on mobile). It searches canon facts, entities (any alias or merged name), documents (text, with the exact passage) and notes through `GET /api/search`, and runs commands (viewers only get read commands). Fixed height so results never shift the sheet; full screen on phones. Roles: combobox on the input, listbox/option for results.

## Layout

- **Shell** (`app/app.vue`): sidebar 240px on desktop with nav grouped as Home / Workflow (Review, Canon, Conflicts, Changes) / Tools (Ask, Metrics, Audit). Live counts: pending review (marigold), open conflicts (red pencil), canon and changes (quiet). The shell shows no model status; the UI says "AI", provenance lives in the Metrics trace.
- **Mobile (≤ 900px)**: a 52px top bar with menu, the mark and project name, help and search; the sidebar becomes a drawer that closes on navigation, scrim tap or Esc.
- **Phones (≤ 720px)**: a bottom nav with Home, Review, Canon, Entities and More (opens the drawer). Review carries the pending count; More shows a red-pencil dot for open conflicts. It respects the safe-area inset; anything fixed or sticky at the bottom sits at `bottom: var(--bottom-nav-h)`. Focus mode and modal dialogs cover it.
- **Empty pages**: `UiEmptyState` (it is its own sheet on a bare page) with one sentence of why and one primary action. When the fix is "add or review something", use `useFillAction()` so every page sends people to the same next step.
- **Content**: max 1100px, left-aligned, 40px side padding (16px on phones). Text blocks stay under ~70ch.
- **Page rhythm**: `UiPageHeader`, then optional notice, then panels separated by `--s-5`. Two-column layouts collapse to one column at 720px (`.grid-2`) or 1100px (Home).
- **Phones (390px)**: no horizontal page scroll. Wide tables live in `.table-wrap` and hide secondary columns with `.hide-sm`. Touch targets are at least 44px: `.btn` of every size, `.icon-btn`, inputs and selects grow on phones; custom controls (pills, toggles, checkbox rows) set their own 44px.
- **Disabled buttons** (`.btn:disabled`) look the same for every variant: the secondary outline at 50% opacity, `cursor: not-allowed` (ghost stays text only). WCAG exempts disabled controls from the contrast minimum; the fade is what says "not now". Never a fill darker than `--canvas`.
- **Dates**: `shortDate` ("30 Oct 2026"), `dateTime` ("30 Oct 2026, 22:36") and `clock` ("22:36:05") from `app/utils/date.ts`, 24-hour, everywhere.
- **Copy**: sentence case, plain verbs, button says what happens ("Start review", "Scan canon"). No all-caps labels.

## Public site

Every page a visitor sees outside the app shell has **one header and one footer**: `components/site/Header.vue` (`<SiteHeader>`) and `components/site/Footer.vue` (`<SiteFooter>`). Their links come from one list, `app/utils/site-nav.ts` (`SITE_MENUS` + `SITE_LINKS` for the top bar, `SITE_NAV` for the phone menu sheet and the footer columns), so they can't drift. `scripts/site-shell-probe.mjs <url>` checks it on the server-rendered HTML of every public route (part of `pnpm check`).

| Where | Shell | Header |
| --- | --- | --- |
| `/` signed out (`LandingPage`), `/features`, `/features/<pillar>`, `/use-cases/<kind>`, `/agents`, `/security`, `/pricing`, `/help`, `/help/<slug>`, `/changelog`, `/roadmap`, `/about`, the 404/error page | `layouts/marketing.vue` (`LandingPage` renders inside it) | full |
| `/login`, `/forgot-password`, `/reset-password/<token>`, `/signup`, `/waitlist`, `/verify-email`, `/invite/<token>`, `/join/<token>` | `layouts/auth.vue` | full; signed in: Log out (Leave demo for a guest) instead of Open the app; the page's `?` help button in the header's tools |
| `/onboarding` | `layouts/auth.vue` | **reduced**: the same component and look without the page links and the menu sheet (an account without a project has one step left; every page link would lead away from it). The footer still lists every page. |
| `/share/<token>` | its own page, `SiteHeader` + `SiteFooter` around the read-only bar and the bible | full (the middleware loads no session there, so it shows the signed-out links) |
| the signed-in app | `layouts/default.vue`: the sidebar (desktop) or the top bar (≤ 900px) **is** the app's header. No site header inside the app. | — |
| `/preview/*` | their own look, as approved (`/preview/landing` is `LandingPage`, so it shows the site shell) | — |

**The header.** The lockup; then Product and Use cases (native `<details>` dropdowns sharing one name) and AI agents, Security, Pricing, Help; then the theme switch and Log in + Start free (signed out; Join the waitlist while sign-up is closed) or Open the app (signed in). On the waitlist form itself (`/waitlist`, and `/signup` while closed) the bar drops that primary button, which would link to the page you're on, and keeps Log in, on phones too. Sticky, on paper (or plum) glass with one hairline under it. The current page's link (and the dropdown it belongs to) carries a marigold underline. Under 1081px (the bar needs 1072px) the page links and Log in move into a menu sheet that lists every page in groups, with Log in / Start free at its foot; the bar keeps the lockup (mark included), the theme switch, Start free and the menu button. On phone widths the theme switch moves into the menu sheet as a **Theme** row, so the bar keeps the mark; a header without the menu sheet (the reduced one on `/onboarding`) keeps the switch in the bar. Every control is at least 44px on phones; nothing scrolls sideways at 360px. Esc closes the dropdowns and the sheet; navigation closes both.

**The footer.** The lockup, one line about the product, Source on GitHub / License / contact, then every public page in three columns (Product, Use cases, CanonTracker) on the warm band (`--mk-band`); two columns on phones; the samples note under a hairline.

**Section rules.** A hairline that divides sections (`--mk-rule`, defined in `layouts/marketing.vue`) and the footer's bottom rule span the content column only (`--site-max` inside `--site-gutter`), never the full window width, so every rule lines up with the text above and below it.

**Content.** Lives in `app/utils/marketing.ts` (pillars, use cases, agents), so nav, footer and pages agree; every claim must be true of the product today, and roadmap items are labelled as planned. Building blocks in `components/marketing/`: `Hero` (the page's one h1), `Feature` (copy beside a screenshot), `Shot`, `Cta`. Width `--site-max` (1280px), gutter `--site-gutter` (16–64px); the header, footer, landing and marketing pages all read these two. Help pages (`/help`, `/help/<slug>`) use the marketing layout with a topic list beside the text; their content is `app/help/*.ts`. The middleware lets these paths through for everyone, signed in or not, with or without a project (`isMarketingPath`).

### Theme

- **One rule for every page**, the homepage included: no saved choice → follow the system (`prefers-color-scheme`); no system preference → light. Light is the default design (the approved landing).
- The switch (`ThemeToggle.vue`: the site header and the app sidebar) and the palette's "Toggle theme" call `toggleTheme()` (`app/composables/theme.ts`): `data-theme` on `<html>` and `sb-theme` in `localStorage`, so the choice holds on every page of the site and the app.
- No flash: `THEME_SCRIPT` (`shared/utils/theme-script.ts`) runs in `<head>` before first paint (`nuxt.config.ts`) and sets the saved `data-theme`; with no saved choice the CSS media query alone decides, on the server-rendered HTML. Components never decide the theme in script, so SSR and hydration agree (the switch renders both icons; CSS shows one).
- `theme-color`: two tags, paper `#fff8ef` for `(prefers-color-scheme: light)` and plum `#261c30` for dark; a saved choice rewrites both (head script and `toggleTheme()`). In the signed-in app both tags follow the person's palette (`paletteCanvas`, `app/layouts/default.vue`); Paper's values are the two above.
- Screenshots (`MarketingShot`) render the light and the dark image and CSS shows the one for the page's theme (`data-theme` first, then the media query); the dark one is lazy, so a light page never downloads it.

### Public-site tokens and the dark homepage

The landing's surfaces are tokens in `main.css` with a light set (the approved values) and a designed dark set; landing components and marketing pages use them and the global tokens, never a private palette or a hex. Dark is the landing re-set on plum, not an inversion:

| Token | Light | Dark | Used for |
| --- | --- | --- | --- |
| `--canvas` / `--raised` / `--ink` / `--muted` | paper `#fff8ef` / sheet `#fffdf9` / `#261c30` / `#594d66` | plum `#261c30` / `#33273f` / parchment `#ece2d4` / `#c7b9aa` | page, sheets (pinned note, torn page, product slice, plan cards, closing card), text |
| `--mk-band` | `#fbecd9` | `#1e1626` (a deeper plum ground) | the slips band, the open-source card, the footer |
| `--mk-night` (+ `-ink`, `-head`, `-muted`, light text in both) | `#261c30` | `#150e1b` (one step deeper than the page, so the band still reads as night) | "The AI suggests. You decide.", the cover tags |
| `--mk-hi` | `#ffd8704d` | `#f7b52c47` (translucent marigold; parchment on it ≥ 6:1) | the highlighter on a quoted line |
| `--mk-edge` | `#c98a07` | `#a8740a` | the 2px underside of a marigold pill |
| `--mk-lift-art/-note/-sheet/-card/-book` | warm brown shadows | black shadows plus a hairline rim (`--line-strong` or `--mk-art-rim`): a warm shadow vanishes on plum | painted art, the pinned note, sheets, the closing card, book covers |
| `--mk-art-filter` | none | `brightness(.84) saturate(.92)` | the full-bleed writer's desk, so it sits in the page instead of glaring out of it |
| `--mk-shot-frame` | none | a 10px plum mat with a rim | the light review-screen crop on the night band (a picture of the app keeps its own colours; the mat frames it instead of a white box floating on plum) |

Red pencil is `--bad` (`#c4233f` light, `#ff7a90` dark: ≥ 5.6:1 on plum sheets), marigold fills are `--action` with `--action-ink` text in both themes. Painted art (`public/landing/`, `public/art/`) is the same file in both themes: the hero painting and covers get the dark lifts and rim; the transparent spots sit straight on plum; cover titles stay white on their own dark shade. Text on the night band and over art is the same in both themes. Light check: the light homepage body is pixel-identical to the approved landing apart from the shared header and footer (c111 evidence, PSNR ≈ 60 dB at 1440).
