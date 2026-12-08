# Design System -- TMI CLUB

Recorded from shipped build v2.2.11. Ground truth is the code in `index.html`, `css/style.css`, and JS modules.

---

## 1. Platform & Delivery

| Key | Value |
|-----|-------|
| Rendering | Vanilla JS, Tailwind CSS CDN (`cdn.tailwindcss.com`), no build step |
| Dark mode | `class` strategy on `<html>`, toggled via `localStorage('theme')` |
| Font stack | Pretendard Variable, Pretendard, system sans-serif (CDN: `pretendardvariable-dynamic-subset.min.css`) |
| Layout max-width | `max-w-4xl` (56rem / 896px) centered |
| Viewport lock | `100dvh`, `overflow: hidden` on html/body; `#main-content` is the sole scroll container |

---

## 2. Color Palette

### 2.1 Surfaces (Light)

| Token | Tailwind | Hex | Usage |
|-------|----------|-----|-------|
| page-bg | `bg-gray-50` | #f9fafb | Body background |
| card-bg | `bg-white` | #ffffff | Cards, header, bottom nav, side menu, modals |
| card-border | `border-gray-200` | #e5e7eb | Card and header borders |
| divider | `border-gray-100` | #f3f4f6 | Internal dividers within cards |
| input-bg | `bg-gray-50` | #f9fafb | Form input resting background |

### 2.2 Surfaces (Dark)

| Token | CSS value | Usage |
|-------|-----------|-------|
| page-bg | #0f172a (`slate-950`) | Body, auth container |
| card-bg | #1e293b (`slate-800`) | All `bg-white` overridden |
| card-border | #334155 (`slate-700`) | All `border-gray-200` overridden |
| divider | #1e293b | Internal dividers |
| header-bg | `rgba(15,23,42,0.85)` + blur(12px) | Header gets frosted glass in dark only |
| body-gradient | `linear-gradient(to bottom right, #0f172a, #1e293b, #0f172a)` | Dark body background |

### 2.3 Text (Light)

| Token | Tailwind | Hex |
|-------|----------|-----|
| text-primary | `text-gray-900` | #111827 |
| text-body | `text-gray-800` | #1f2937 |
| text-secondary | `text-gray-600` | #4b5563 |
| text-muted | `text-gray-500` | #6b7280 |
| text-hint | `text-gray-400` | #9ca3af |

### 2.4 Text (Dark) -- overrides in `style.css`

| Light class | Dark value |
|-------------|------------|
| `text-gray-900` | #f1f5f9 |
| `text-gray-800` | #e2e8f0 |
| `text-gray-700` | #cbd5e1 |
| `text-gray-600` | #94a3b8 |
| `text-gray-500` | #94a3b8 |
| `text-gray-400` | #7d8ca0 |

### 2.5 Action Colors

| Role | Tailwind bg | Hex | Hover | Usage |
|------|------------|-----|-------|-------|
| Primary | `bg-blue-600` | #2563eb | `bg-blue-700` #1d4ed8 | Main CTA buttons, modal primary, active tab |
| Secondary | `bg-slate-700` | #334155 | `bg-slate-800` | Excel upload, secondary actions |
| Success | `bg-emerald-600` | #059669 | `bg-emerald-700` | Backup export |
| Warning | `bg-amber-600` | #d97706 | `bg-amber-700` | Backup import |
| Accent (minor) | `bg-amber-500` | #f59e0b | `bg-amber-600` | Guest add buttons |
| Danger text | `text-red-400`/`text-red-600` | #f87171/#dc2626 | -- | Delete actions (text buttons, not filled) |
| Cancel | `bg-gray-100` text `text-gray-500` | #f3f4f6 | `bg-gray-200` | Secondary/cancel buttons |

### 2.6 Semantic Badge Colors

| Meaning | Background | Text |
|---------|-----------|------|
| Male | `bg-blue-100` | `text-blue-700` |
| Female | `bg-pink-100` | `text-pink-700` |
| Admin badge | `bg-amber-100` | `text-amber-700` |
| Member badge | `bg-blue-100` | `text-blue-600` |
| Guest badge | `bg-purple-100` | `text-purple-600` |
| Registered | `bg-green-100` | `text-green-600` |
| Active tab | `bg-blue-500` | white |
| Inactive tab | `bg-gray-100` | `text-gray-600` |

### 2.7 Calendar Event Colors (8-color system)

Calendar labels use direct Tailwind color classes as backgrounds. Text color overrides in `style.css`:

| Class | Label text color |
|-------|-----------------|
| `bg-yellow-500` | #713f12 (dark brown) |
| `bg-orange-400` | #7c2d12 |
| `bg-pink-400` | #fff |
| `bg-teal-500` | #fff |

Remaining colors (blue, red, green, purple) use white text by default.

---

## 3. Typography

| Level | Tailwind | Shipped size | Weight | Usage |
|-------|----------|-------------|--------|-------|
| Logo | `text-lg` | 18px | 800 (`font-extrabold`) | Header logo "TMI CLUB" |
| Section heading | `text-base` / `text-lg` | 16-18px | 700 (`font-bold`) | Card headers, modal titles |
| Body | `text-sm` | 14px | 400-500 | General content, menu items |
| Label | `text-xs` (overridden to 13px) | 13px | 600 (`font-semibold`) | Form labels, badges |
| Caption | `text-[10px]`/`text-[11px]` (overridden to 12px) | 12px | 500-600 | Sub-header links, micro-badges |
| Nav label | -- | 11px | 500 | Bottom navigation labels |
| Calendar label | -- | 10px (overridden from 9px) | 600 | Event labels on calendar grid |
| Calendar holiday | -- | 9px | 600 | Holiday names on calendar |

**Global override rule**: `text-xs` is bumped from 12px to 13px. `text-[10px]` and `text-[11px]` are bumped to 12px. This applies site-wide via `style.css`.

Form inputs are forced to `font-size: 16px !important` to prevent iOS zoom.

---

## 4. Spacing & Layout

| Pattern | Value | Evidence |
|---------|-------|----------|
| Main content padding | `px-4 sm:px-6 py-4 sm:py-6` | `#main-content` |
| Card internal padding | `p-4` to `p-6` | Settings cards, create forms |
| Card gap (vertical) | `mb-4` | Settings sections stacking |
| Section heading margin | `mb-6` | Side menu header |
| Button padding | `px-4 py-2.5` (standard), `px-3 py-1.5` (small) | CTA and inline buttons |
| Menu item padding | `px-3 py-2.5` | Side menu, gap-3 for icon+text |
| Bottom nav item padding | `10px 4px 8px` | Custom CSS, min-height 48px |

### Desktop breakpoints

| Breakpoint | Behavior |
|-----------|----------|
| `min-width: 768px` | Bottom nav becomes left sidebar (180px), grid layout |
| `min-width: 1200px` | Sidebar widens to 220px |
| `max-width: 640px` | Mobile: single-column schedule grid, button active scale |
| `max-width: 380px` | Extra-small: further font/padding reduction |

---

## 5. Border Radius

| Element | Value | Tailwind |
|---------|-------|----------|
| Cards, inputs, buttons (primary) | 12px | `rounded-xl` |
| Small buttons, inline controls | 8px | `rounded-lg` |
| Badges (pill) | 9999px | `rounded-full` |
| Calendar day cells | 10px | Custom CSS |
| Modal dialog box | 16px | Custom CSS `.custom-modal-box` |
| Auth logo | 24px | `rounded-3xl` |
| Toast items | 10px | Custom CSS |

---

## 6. Shadows

| Element | Value |
|---------|-------|
| Cards (`.card-base`) | `0 1px 3px rgba(0,0,0,0.06), 0 1px 2px rgba(0,0,0,0.04)` |
| Header | `shadow-sm` (Tailwind default) |
| Bottom nav | `0 -1px 3px rgba(0,0,0,0.05)` |
| Side menu | `shadow-xl` |
| Toast | `0 4px 12px rgba(0,0,0,0.15)` |
| Modal | `0 20px 60px rgba(0,0,0,0.15), 0 4px 16px rgba(0,0,0,0.1)` |
| Login card | `shadow-xl` |
| My-match highlight | `0 0 0 2px rgba(59,130,246,0.3), 0 2px 8px rgba(59,130,246,0.15)` |

All hover shadows are neutral (no colored shadows).

---

## 7. Motion & Transitions

| Trigger | Property | Duration |
|---------|----------|----------|
| Page content enter | `fadeIn` keyframe (opacity + translateY 8px) | 0.2s ease-out |
| Modal open/close | opacity + scale(0.97) + translateY(8px) | 0.2s ease |
| Toast enter/exit | opacity + translateY(12px) | 0.3s |
| Side menu slide | transform translateX | 0.3s ease |
| Tab color change | color | 0.15s |
| Button hover | background-color | 0.15s |
| Mobile button press | `scale(0.97)` on `:active` | 0.1s |
| Modal button press | `scale(0.97)` on `:active` | 0.1s |
| Calendar event highlight | `event-highlight-pulse` ring animation | 1s, 3 iterations |

---

## 8. Touch & Accessibility

| Rule | Value | Mechanism |
|------|-------|-----------|
| Checkbox/radio min size | 18x18px | `style.css` global rule |
| Label with checkbox min height | 36px | `:has()` selector in `style.css` |
| Button min height (touch) | 36px | `@media (pointer: coarse)` |
| Bottom nav item min height | 48px | Custom CSS |
| Touch active feedback | scale(0.97) | `@media (hover: none)` for nav, calendar, menu; `@media (max-width: 640px)` for all buttons |
| Tap highlight | transparent | `-webkit-tap-highlight-color: transparent` on `*` |
| iOS zoom prevention | `font-size: 16px !important` on inputs | `style.css` |
| Safe area | `env(safe-area-inset-*)` on header, bottom nav, side menu top | CSS + inline style |

---

## 9. Component Patterns

### Card
```
bg-white dark:bg-slate-800 rounded-xl shadow-sm border border-gray-200 dark:border-slate-700
```

### Primary button
```
bg-blue-600 text-white rounded-xl hover:bg-blue-700 active:scale-[0.98] transition-all font-medium shadow-sm
```

### Secondary button (cancel/reset)
```
bg-gray-100 text-gray-500 rounded-xl hover:bg-gray-200 active:scale-[0.98] transition-all font-medium
```

### Form input
```
w-full px-4 py-3 bg-gray-50 border border-gray-200 rounded-xl focus:ring-2 focus:ring-blue-700 focus:border-blue-700 focus:bg-white transition
```

### Side menu item
```
w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-gray-600 hover:bg-blue-50 hover:text-blue-800 transition
```

### Bottom nav item (active)
```
color: #2563eb, font-weight: 600 (tab-active class)
```

### Badge (pill)
```
text-xs px-2 py-0.5 rounded-full bg-{color}-100 text-{color}-600
```

### Sub-tab toggle
```
bg-blue-500 text-white (active) | bg-gray-100 text-gray-600 hover:bg-gray-200 (inactive)
```

---

## 10. Icon System

All icons are inline SVG, stroke-based, 2px or 1.8px stroke width. No icon font or glyph library.

| Context | Size |
|---------|------|
| Menu / header icons | `w-5 h-5` (20px) |
| Bottom nav icons | `w-5 h-5` (20px, set via CSS) |
| Sub-header link icons | `w-4 h-4` (16px) |
| Header hamburger | `w-[18px] h-[18px]` |
| Close buttons | `w-5 h-5` or `w-4 h-4` |

---

## 11. Z-Index Stack

| Layer | z-index |
|-------|---------|
| Toast container | 9999 |
| Custom modal overlay | 9990 |
| Offline banner | 9998 |
| Side menu + overlay | 50 |
| Auth container | 50 |

---

## 12. Scrollbar

| Property | Value |
|----------|-------|
| Width/height | 4px |
| Thumb color (light) | `rgba(0,0,0,0.15)` |
| Thumb color (dark) | `rgba(255,255,255,0.15)` |
| Track | transparent |
| Firefox | `scrollbar-width: thin` on `*` |
| Utility | `.scrollbar-hide` removes scrollbar visually |

---

## 13. Not Canonized

The following items are present in the build but are NOT design-system rules for future surfaces:

- **Dark body gradient background** (`linear-gradient(to bottom right, #0f172a, #1e293b, #0f172a)`): a decorative treatment on `body` and auth container in dark mode. Future surfaces should use a flat dark background unless the gradient is a deliberate brand choice.
- **Dark header frosted glass** (`backdrop-filter: blur(12px)` on header in dark mode only): asymmetric -- light mode header has no blur. This is an incidental holdover, not a system rule.
- **PWA install banner gradient** (`linear-gradient(135deg, #eff6ff, #eef2ff)`): the only remaining gradient in light mode, isolated to one transient banner.
- **`bg-blue-400`** used for slot-add button (`add-slot-btn`): inconsistent with the `bg-blue-600` primary. Minor one-off.
- **`bg-blue-500`** used for PWA install action and sub-tab active state: slightly off from the `bg-blue-600` primary.
