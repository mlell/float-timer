# Floating Timer PWA – Implementation Plan

## Task

These are impelmentation steps of PLAN.md

You are the orchestrator and use sub-agents with cheap models to implement
step by step.

## Architecture

- **Deadline model**: running = `{deadline, baseline}`; paused = `{remaining, baseline}`. Callback timing affects smoothness only, never duration.
- **Single source of truth**: pure timer functions taking `now` as parameter; page and floating views only render its snapshot.
- **Completion once**: emitted by the state transition, not detected by renderers.
- **Flow**: actions → timer → snapshot → plain subscriber list.
- **Files**: `timer.ts` (pure core), `store.ts` (state owner, ticks before every action), `scheduler.ts` (`Ticker`: rAF visible / deadline timeout hidden), `view.ts` (face, mountable into any `Document`), `audio.ts` (`Beeper`), `wav.ts` (PCM WAV rendering of the beep), `main.ts` (wiring), `texts.ts` (shared user-facing texts/constants), `float/` (`manager.ts` owns face placement, `docpip.ts`, `videopip.ts` canvas/video fallback, `control.ts` header button), `offline.ts` + `service-worker.js` (offline shell).
- **Build**: `build.mjs` inlines CSS/JS into `dist/timer.html` by matching the literal `<link>`/`<script>` tags in `index.html` (hence `index.html` is in `.prettierignore`).

## Coding Style

- TypeScript, `strict` + `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitReturns`, `noFallthroughCasesInSwitch`. esbuild strips types; `tsc --noEmit` checks in CI.
- Timer state as discriminated union (`idle | running | paused | done`); exhaustive `switch` with `never` check.
- Branded types `Ms` (duration) vs `Epoch` (timestamp); integer ms, formatting only at view edge.
- `Readonly` snapshots; views cannot mutate.
- Validate untrusted input (localStorage, messages) at the boundary into typed values; no `as` casts beyond that.
- ESLint `typescript-eslint` type-checked: no `any`, `no-floating-promises`, `switch-exhaustiveness-check`.
- Pure functions in `timer.ts`; classes only for resource owners needing `dispose()`.
- Every acquired resource (listener, stream, window) has a paired release; teardown idempotent.
- CSS: custom properties as design tokens, reused by canvas via `getComputedStyle`. BEM-lite class names.
- No runtime dependencies. Dev: TypeScript, esbuild, Vitest, Playwright, ESLint, Prettier.
- Comments explain _why_ (browser quirks, spec constraints), link MDN/bug where relevant.
- No repetition of logic that is in the code already
- Small commits per concept; feature flags not needed—waves gate scope.

## Testing

- **Unit (Vitest, fake clock)**: reducer transitions table-driven; completion fires exactly once; add-while-running/paused; clamp; invalid restore rejection; clock-skew reconciliation.
- **Property tests** for reducer invariants: `0 ≤ remaining ≤ baseline`, monotonic progress while running.
- **Browser (Playwright, Chromium primary)**: controls, keyboard, reload restore, duplicate tabs, offline reload, update flow, Document PiP open/close/reopen via `documentPictureInPicture` (headed).
- **Visual regression**: screenshot of face at key states (0, running, <1 min, done) in page and canvas.
- **Manual matrix** per release: Chrome/Edge/Firefox/Safari desktop, Android Chrome, iOS Safari – floating, hidden-tab frames, sleep/wake, sound.
- **CI**: lint, typecheck, unit, Playwright; Lighthouse PWA/a11y budget.

## Status

Implemented the deadline-based timer core, store, page controls, Document PiP, canvas/video PiP fallback, and independent synthesized completion audio with mute. Versioned offline caching, safe-area and reduced-motion support, visual and screen-reader completion feedback, and unit/property and Playwright browser tests are also in place; implementation details are in git history.

Hidden-tab accuracy was verified only with simulated `visibilityState`.

Not verified anywhere: real iPad Safari beep in PiP, both the media element and the audio track route (needs `AudioContext.state` and `video.muted` check in Web Inspector, volume up, ringer switch off), headed Document PiP resize at ~240×300 and focus restore, sleep/wake, sound output.


## Architecture assessment of commit 5d18239

Overall Assessment The architecture is good for this app’s size: understandable, lightweight, and built around a strong separation between timer rules and browser integration. I would keep its overall shape, not introduce a framework or a more elaborate layering scheme.

The main weakness is unevenness: the timer core is disciplined and easy to reason about; floating-window and media lifecycle code is substantially harder to understand and change safely.

One terminology correction: the usual goal is high cohesion and low coupling. Related responsibilities should belong together, while unrelated modules should know little about each other.

What Works Well

A clear mental model. Actions update one store, pure timer functions determine state, and snapshots feed the presentations. This is easy to explain without first explaining infrastructure. See `store.ts:29` and `store.ts:95`.
A well-isolated domain core. Explicit time parameters, deadline-based timing, discriminated states, and distinct duration/timestamp types make the timer understandable and deterministically testable. Browser quirks do not leak into its rules. See `timer.ts`.
Single ownership of important decisions. Completion belongs to the state transition, not individual renderers. This prevents the page, canvas, and sound system from independently deciding when the timer finished.
Mostly useful abstractions. Contracts such as Clock, Store, TickerHost, and VideoPipController represent genuine substitution boundaries. They provide testability without a dependency-injection framework.
Appropriate restraint. Plain DOM code and no runtime dependencies are reasonable choices here. The app does not need repositories, generic services, or an interface for every function.
Main Concerns

Floating-view setup needs stronger failure boundaries.
Resource ownership is generally explicit, but partial initialization is less robust. `openDocPip()` can acquire a window and then return failure if styling throws, without closing that window. `FloatManager.attach()` disposes the page face before mounting its replacement; a mounting failure can leave the manager in "opening" without a working face. These are source-level failure paths, not browser-reproduced defects. Acquisition should either finish successfully or roll back.
Scheduling mixes mechanism with product policy.
`scheduler.ts:168` handles both browser callback selection and the rule that a completed timer resets after 15 seconds. Meanwhile, `videopip.ts:321` supplies another reconciliation interval. Neither is inherently incorrect, but understanding timing now requires following multiple owners. I would separate completion-retention policy from frame scheduling and make video refresh requirements explicit.
The video fallback has too many reasons to change.
`VideoPip` handles canvas drawing, stream acquisition, browser compatibility, playback controls, refresh scheduling, and cleanup. This is the clearest cohesion problem. A small canvas renderer would isolate visual changes from delicate media lifecycle changes. I would not split every helper into its own module.
Programming to interfaces is good, but inconsistent.
`mountFace()` requires concrete Beeper, and `bindFloatControl()` requires concrete FloatManager. Because these classes contain private members, simple structural substitutes cannot satisfy those types. Narrow consumer contracts would make these boundaries easier to test. This warrants a couple of small interfaces, not a generalized abstraction layer.
Shared presentation logic has an awkward home.
Video PiP imports formatting and ring calculations from the DOM view at `videopip.ts:13`. Reusing them is good; making one renderer depend on another renderer’s module is less clear. Shared presentation helpers and ring constants deserve a neutral home, also reducing SVG/canvas drift.
Improvement Priorities I would prioritize transactional PiP setup first, then clarify scheduling ownership, then extract shared presentation logic and canvas drawing. Narrower consumer interfaces would follow naturally.

For clean code and DRY, I would focus on shared rules and responsibility boundaries, not eliminating every repeated line. Small, explicit duplication can be clearer than a generic helper with no meaningful domain concept.

One process gap also matters: the deployment workflow currently runs the build but not typechecking, linting, or tests (`pages.yml:29`). Since esbuild does not typecheck, the project’s coding guarantees are not enforced before deployment.

Verification Typechecking, linting, and unit tests passed. Browser E2E tests and real-device PiP/audio behavior were not verified during this assessment. No source files were changed.

Bottom line: the foundations are sound. Targeted improvements around browser-resource lifecycles and presentation boundaries would deliver more value than a broad architectural rewrite.

## Open waves

### Wave 3 – Persistence & Instances

- Versioned localStorage record, validation, in-memory fallback + warning.
- Restore running/paused/expired (no stale alarm).
- `parseTimerState(unknown)` next to `ms()`/`epoch()` as the only cast boundary.
- Mute becomes persisted preference state instead of living only on `Beeper`.
- Single-owner via Web Locks; followers read-only, explicit takeover.
- **Exit**: reload/duplicate-tab matrix green.

### Wave 4 – remainder

- Capability probes independent: add a play probe; `isVideoPipSupported` currently merges capture and PiP into one boolean.
- Documented per-browser support table in `README.md` from the manual matrix; no claims without verification.

### Wave 5 – remainder

- Manifest (relative scope/start URL), PNG + maskable + Apple icons.
- Update notice beside the build number; activation is deferred until the user selects "Update now".
- **Exit**: offline reload + installed launch; subdirectory deployment on HTTPS.

### Wave 6 – remainder

- Play/pause: stable accessible name with `aria-pressed` only (currently the name switches Start/Pause as well).
- Accessibility: live-region announcements for float open/close (not only failures), focus restore after PiP.
- High contrast (`forced-colors` / `prefers-contrast`).
- Optional: seconds display, opt-in notifications.
- Attribution/licenses (Tomodoro MIT, Classtimer notice check; `README.md` has no attribution yet).
- Visual regression screenshots of the face at key states (0, running, <1 min, done) in page and canvas.
- **Exit**: acceptance table in `PLAN.md` §10 fully checked.

## Clean-up backlog (prioritized)

Merged from the Wave 1/2 reviews, the current code survey and the review of the beep change. Priority reflects risk of bugs and cost of the next feature, not size.

| Prio       | Item                                                                                                                                                                                   | Why                                                                                                                                 |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| **High**   | `VideoPip.prepare()` (~110 lines): extract `renderer()`, `buildStream()` and listener wiring                                                                                           | Mixes rendering, stream assembly and events; audio work just grew it again                                                          |
| **High**   | `Session` flags `ready` / `entered` as an explicit state enum                                                                                                                          | The failed-activation retry lifecycle is subtle and bug-prone                                                                       |
| **High**   | Native PiP play/pause (`videopip.ts` `onPlay`/`onPause`) does not call `unlock()`; `open()` covers only the Float click                                                                | A context that went stale during a long PiP session is not resumed by the native control; check on the iPad first                   |
| **Medium** | `view.ts` imports used by `videopip.ts` (`formatMinutes`, `litSegments`): move to a neutral face-model module                                                                          | Dependency points from a float module back into the DOM view                                                                        |
| **Medium** | Shared ring geometry (12 segments, radius, dash) for SVG and canvas instead of hardcoded 320/160/112/26/23/50 in `videopip.ts`                                                         | Drift risk between the two renderers; also removes magic numbers (4 fps, 250 ms, 1500 ms, 30×100 ms retries become named constants) |
| **Medium** | `view.ts`: split `mountFace` (~215 lines) into `buildFace` + `bindControls`                                                                                                            | Largest function; Wave 6 accessibility work lands here                                                                              |
| **Medium** | Remaining face labels (Start/Pause/Reset/Mute sound/Timer, `describeRemaining`) to `texts.ts`                                                                                          | Needed by the canvas renderer and any later localisation                                                                            |
| **Medium** | `FloatManager.open()`/`close()`: unify the two near-identical video/document branches; replace the narrowing getters (`isDisposed`, `cancelledWhileOpening`) with a generation counter | Divergent bookkeeping per mode                                                                                                      |
| **Medium** | `Snapshot.progress` (0 for idle) to `fractionLeft`; drop the idle workaround in `view.ts`                                                                                              | Ambiguous domain value                                                                                                              |
| **Medium** | Expose the next wake delay from store/timer; `getState()` is not re-ticked and can report `running` past the deadline                                                                  | Scheduler reads `getSnapshot().remaining` instead                                                                                   |
| **Medium** | Neutral `FloatFailure` type used by `FloatState`, `VideoPipResult` and `floatFailureText` (which still repeats the union literally)                                                    | Video code borrows `DocPipFailure` from `docpip.ts`                                                                                 |
| **Medium** | Merge the 250 ms video-PiP interval into the `Ticker` as a registered frame consumer                                                                                                   | Two tick sources; interval also reconciles while idle/paused                                                                        |
| **Medium** | Native PiP play/pause and the timer-driven beep rely on one gesture-primed element; re-prime after `dispose`/`error` events                                                            | Priming happens once; a failed or evicted element stays silent                                                                      |
| **Low**    | `store.ts`: one `Listeners<T>` helper for `subscribe`/`onComplete` (two parallel arrays remain)                                                                                        | Small duplication                                                                                                                   |
| **Low**    | `timer.ts`: single `toDone(baseline)` helper (inline at two places)                                                                                                                    | Small duplication                                                                                                                   |
| **Low**    | Scheduler: reuse `Listenable` in `VisibilityDocument` and `TickerHost`                                                                                                                 | Repeated signatures                                                                                                                 |
| **Low**    | `build.mjs`: single build function with output mode; derive inlining from parsed `index.html` (drops the `.prettierignore` entry)                                                      | Exact tag-string matching is brittle                                                                                                |
| **Low**    | Tests: shared `tests/helpers.ts` for fake clock/store; per-test factory for the canvas stream stub instead of hand-reset shared state                                                  | Repetition in test setup                                                                                                            |
| **Low**    | CSS: replace magic `96px` in `--ring-size` with header/quick-row tokens                                                                                                                | Magic number                                                                                                                        |
| **Low**    | Drop static `aria-pressed` on `#float-toggle` in `index.html` (set by `control.ts`)                                                                                                    | Duplicate source of truth                                                                                                           |
| **Low**    | Shared dev-server port constant (4173 in `playwright.config.ts` and `README.md`); `engines` field for Node                                                                             | Config duplication                                                                                                                  |
| **Low**    | `service-worker.js` is plain JS outside the strict TypeScript gate; `offline.ts` types its globals separately                                                                          | Mixed ownership                                                                                                                     |
