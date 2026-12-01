# DESIGN.md: Ads Talk

> Visual direction and design system for **Ads Talk** (`ads.gabe.social` and self-hosted instances).
> Every choice below includes its one-line purpose (R-31).

---

## 1. Identity & Design Read

- **Product:** Ads Talk (Cross-channel paid + organic marketing intelligence, visual creative studio, dynamic dashboards, and approval-gated campaign builder over Remote MCP + Web App).
- **Audience:** Agency media buyers, creative strategists, founders, and client stakeholders reviewing performance at 8am.
- **Visual Personality:** **Warm Agency Creative Studio driven by sharp analytics.** It should feel like a sunlit agency proofing table paired with a precision financial ledger: ad creatives and videos sit cleanly on warm matte surfaces while numbers align with tabular clarity.
- **Dial:** `ENERGY 2 / RHYTHM 2 / MOTION 1`
  - **ENERGY 2 (Balanced):** Confident editorial headlines and crisp data contrast without loud startup gimmicks.
  - **RHYTHM 2 (Consistent with purposeful breaks):** Distinct layout density between high-level KPI strips, visual creative proofing grids, and dense channel breakdown tables.
  - **MOTION 1 (Calm):** Fast state transitions (120-180ms), hover/focus feedback, and clean drawer slides only. Zero bounce, float, or parallax. Honored under `prefers-reduced-motion: reduce`.
- **Theme Strategy:** **Device default** (`prefers-color-scheme`) on first visit, with a persistent 3-way user toggle (`System` / `Light` / `Dark`). Both modes are first-class citizens: Light feels like warm gallery paper for daytime tables and client reports; Dark feels like an editorial darkroom that makes colorful video/image ad creatives pop.

---

## 2. Color System (WCAG AA Verified)

Active brand palette stays strictly within **2 brand colors (1 calm analytical core + 1 decisive action accent)** over warm neutral surfaces. Orange and teal serve separate jobs so they never compete in the same widget: **Studio Teal** anchors data, navigation, and healthy state; **Signal Orange** is reserved strictly for the single primary action, pending approval emphasis, or urgent spend/fatigue signals.

### Light Mode (Warm Studio Paper)

| Token | Hex | Verified Contrast | Purpose |
|---|---|---|---|
| `--bg-canvas` | `#F8F5F0` | Base | Warm studio paper ground plane; removes sterile `#FFFFFF` glare during long agency sessions. |
| `--bg-surface` | `#FFFDF9` | Base | Elevated card, table, and creative proofing surface. |
| `--bg-sunken` | `#EFEAE1` | Base | Table headers, code/UTM wells, and secondary filter trays. |
| `--ink-primary` | `#1C1917` | 16.08:1 on canvas, 17.21:1 on surface | Primary warm charcoal ink for headlines, numbers, and body copy. |
| `--ink-secondary` | `#57534E` | 7.02:1 on canvas, 6.37:1 on sunken | Secondary labels, dates, attribution metadata, and captions. |
| `--border-subtle` | `#E5DFD5` | Structural divider | Hairline separation between flat sections and table rows. |
| `--border-control` | `#7D756B` | 4.47:1 on surface | Interactive input, select, and checkbox borders (exceeds 3:1 WCAG 1.4.11). |
| `--brand-teal` | `#0F625E` | 6.59:1 on canvas, 7.17:1 with `#FFFFFF` text | Core analytical color: primary chart series, active nav state, connected badges, secondary actions. |
| `--accent-orange` | `#C2410C` | 4.76:1 on canvas, 5.18:1 with `#FFFFFF` text | Single deliberate accent: primary CTA ("Approve & Create PAUSED", "Connect Account"), pending approval indicator, high-signal alerts. |
| `--status-positive` | `#0F625E` | 6.59:1 on canvas | Positive efficiency delta (paired with `+` / up-arrow + text, never color alone). |
| `--status-warning` | `#92400E` | 6.52:1 on canvas | Creative fatigue / approaching cap warning (paired with icon + text). |
| `--status-danger` | `#B91C1C` | 5.95:1 on canvas | Spend overrun / Kill Switch / sync failure (paired with icon + text). |

### Dark Mode (Warm Editorial Darkroom)

| Token | Hex | Verified Contrast | Purpose |
|---|---|---|---|
| `--bg-canvas` | `#141210` | Base | Warm espresso-charcoal ground plane so ad creatives pop without cold blue-black fatigue. |
| `--bg-surface` | `#1E1B18` | Base | Elevated cards, drawers, and creative tiles. |
| `--bg-sunken` | `#100E0C` | Base | Filter bars, table headers, and query inspection wells. |
| `--ink-primary` | `#F5F2EC` | 16.72:1 on canvas, 15.34:1 on surface | High-legibility warm alabaster ink. |
| `--ink-secondary` | `#B8B0A4` | 8.71:1 on canvas, 7.99:1 on surface | Secondary metadata and axis labels. |
| `--border-subtle` | `#2E2A25` | Structural divider | Quiet structural lines separating dense data blocks. |
| `--border-control` | `#7A7268` | 3.62:1 on surface | Interactive control borders (exceeds 3:1 non-text contrast). |
| `--brand-teal` | `#38BDB2` | 8.09:1 on canvas, 8.09:1 with `#141210` text | Dark-adjusted analytical teal for charts, active nav, and connected states. |
| `--accent-orange` | `#FB923C` (text) / `#F97316` (button fill) | 8.26:1 text on canvas; 6.67:1 `#141210` ink on `#F97316` button | Dark-adjusted action orange for primary CTAs and pending approval callouts. |
| `--status-warning` | `#FBBF24` | 10.27:1 on surface | Warning state paired with text + icon. |
| `--status-danger` | `#F87171` | 6.20:1 on surface | Error / Kill Switch state paired with text + icon. |

### Chart Series Discipline
When multi-channel charts compare up to 5 channels, use a restrained studio data ramp derived from the core palette (`Studio Teal`, `Signal Orange`, `Warm Ochre #B45309 / #FBBF24`, `Slate Plum #6D4C6E / #C49BC6`, `Warm Stone #57534E / #A8A29E`) plus distinct line styles/patterns on hover/legend so series stay distinguishable for color-blind users.

---

## 3. Typography

Chosen for warm agency editorial authority + effortless numeric scanning (avoiding unreasoned Inter/Space Grotesk defaults):

- **Display & Section Headings:** **`Fraunces`** (variable optical serif, weights 500-600)
  - *Reason (R-06):* Gives workspace titles, page H1s, and the landing hero an unmistakable warm creative-studio signature that separates Ads Talk from sterile SaaS dashboards.
- **UI, Controls & Body Copy:** **`Plus Jakarta Sans`** (weights 400, 500, 600, 700)
  - *Reason (R-06):* Warm humanist geometry with wide open counters that stays crisp at 13-14px inside dense agency tables and filter controls.
- **Metrics, Currency, UTMs & Semantic Queries:** **`IBM Plex Mono`** (weights 400, 500) with `font-variant-numeric: tabular-nums`
  - *Reason (R-06):* Used strictly for numeric KPI cells, currency amounts, percentages, UTM strings, and SQL/semantic query inspection so columns align vertically. Never used for decorative large headings or wide-tracked uppercase labels.
- **Fluid Scale:** Use `clamp()` for page headings (`clamp(1.5rem, 1.2rem + 1.2vw, 2.25rem)`) and KPI hero figures (`clamp(1.5rem, 1.1rem + 1.4vw, 2.5rem)`), keeping body text at `0.9375rem` (15px) on desktop and `0.875rem` (14px) in dense table cells, scaling cleanly at 200% browser zoom.

---

## 4. Identity Motif, Surfaces & Shape Language

- **Identity Motif ("Proofing Sheet & Margin Rule"):** Hairline architectural dividers (`1px solid var(--border-subtle)`), clean 4px-8px structural corners (never uniform pill-everything), and visual creative cards styled like physical agency proof prints (crisp media frame with a dark bottom gradient scrim only behind overlaid duration/format chips, and a clean matte metadata footer underneath).
- **Border Radius System (R-11):**
  - `6px`: Inputs, buttons, table wrappers, dropdowns.
  - `10px`: Content panels, creative cards, modals, approval diff cards.
  - `9999px` (pill): Reserved strictly for compact **Workspace Labels** (`Client`, `Retainer`, `JP Market`) and live status indicators.
- **Elevation & Shadow (R-12):**
  - Default cards and tables sit **flat** with a 1px `--border-subtle` edge (no floating shadow fog).
  - Shadows are used solely on **true overlays**: `Cmd+K` Workspace Switcher, slide-over Creative/Copilot Drawers, popovers, and modal dialogs.
- **Glassmorphism & Glow (R-10, R-13):** Zero glow anywhere. Optional subtle backdrop blur on modal/drawer scrims only.
- **Icons (R-04):** Use **`Phosphor Icons`** (regular/duotone weight matching our warm studio strokes) rather than default thin Lucide glyphs. Every icon is chosen for concrete meaning (e.g., funnel, film strip, shield check, pause, arrows clockwise); zero sparkles, magic wands, robots, or emojis in UI copy.

---

## 5. Layout, Composition & Component Rules

- **One Focal Point Per Screen:**
  - *Overview:* Top blended KPI strip + budget pacing bar.
  - *Creatives:* Visual proofing grid of actual R2-cached thumbnails/video frames.
  - *Approvals:* The active campaign diff card with explicit 7-day max spend exposure.
- **Active Workspace Guard Banner:** The active workspace name and colored **Label** badge sit permanently in the top-left switcher (and inside every Approval Diff header) so agency buyers always know which client account they are inspecting or editing.
- **Accessibility & Tap Targets (R-03, R-32, R-39):**
  - Base CSS sets `cursor: pointer` on all enabled interactive elements (`button`, `a[href]`, `select`, `label[for]`, `[role="button"]`) and `cursor: not-allowed` on disabled controls.
  - Every interactive element carries a `2px solid var(--brand-teal)` (or high-contrast `--accent-orange` on teal fills) `:focus-visible` ring with `2px` offset.
  - Minimum `44 x 44px` hit box on all touch controls with clear gaps between adjacent buttons.
  - Three explicit layout states: Phone (`< 640px`, labeled bottom bar + safe-area padding), Tablet/Small Laptop (`640px-1024px`, collapsible rail + 2-column grids), Desktop (`> 1024px`, persistent sidebar + fluid multi-column canvas).
  - Every data view ships real **Empty**, **Loading**, and **Error** states (never fabricated demo metrics).
