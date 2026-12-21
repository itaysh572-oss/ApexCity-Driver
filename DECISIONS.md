# Decisions log

One line per decision: what was decided and why.

- 2026-12-20 Stack: TypeScript strict + Vite + Three.js r187 + Rapier 0.21 (compat build) + `postprocessing`, exactly as requested.
- 2026-12-20 Development branch `claude/apex-city-overnight-9n6gn3` is mirrored to `main` after every green build, because GitHub Pages deploys from `main`.
- 2026-12-20 External asset sites (Kenney, Poly Haven, ambientCG) are blocked from the build machine, so every model, texture and sound is generated procedurally in code. The asset manifest still supports dropping in `.glb` files later.
- 2026-12-20 Playwright's own browser download is blocked; headless tests use the Chromium bundled in the `@sparticuz/chromium` npm package (SwiftShader WebGL2 works).
- 2026-12-20 Custom raycast vehicle instead of Rapier's built-in controller: needed per-wheel spin, slip-ratio/slip-angle tire forces and assists for the "very realistic" handling Itay asked for.
- 2026-12-20 Tire model: combined-slip magic-formula curve (slip normalised by peak slip ratio 0.12 and peak slip angle 8°). A locked or spinning wheel loses lateral grip, which gives realistic handbrake turns and power oversteer.
- 2026-12-20 Handling presets: Simulation (no assists), Realistic (default: ABS + traction control, like a modern road car), Sport (+ light counter-steer help), Arcade (+ stability control and strong steering help). Realistic is the default because Itay asked for very realistic driving, and real modern cars have ABS/TC; without TC a 900 N·m RWD car is undriveable on a keyboard.
- 2026-12-20 Physics: real gravity (9.81), SI units, fixed 60 Hz step with 4 wheel sub-steps; Rapier linear damping disabled (it acted like a huge invisible drag), drag and rolling resistance are modelled explicitly.
- 2026-12-20 Car class letters are derived from the computed Performance Index at load time, so classes can never drift from the stats.
- 2026-12-20 Vite `base: './'` so the same build works on GitHub Pages and from any folder.
- 2026-12-21 Git tags (v0.x-mN) are created locally but pushing tags is refused by the environment's git proxy (HTTP 403), so milestones are marked in PROGRESS.md and commit messages instead.
- 2026-12-21 Pink slips: beating an Apex rival wins their car (if a garage slot is free) or 35% of its price in cash. Losing a rival race costs nothing; the player can retry. Betting the player's own car was left out so a bad race can't wipe out hours of progress.
- 2026-12-21 Rebalanced REP so the whole Apex List is reachable in a normal play session: rep per race base 60 to 100, level curve exponent 1.35 to 1.2, dealership class gates D1 C2 B4 A7 S11 X15 (was up to 28). Rival n needs REP 11-rank (GHOST: REP 10).
- 2026-12-21 Police: a fresh wanted level gives dispatch the player's position for 12 s (otherwise driving away at once lost every pursuit). After that the police only know what a unit or the helicopter can see. Reinforcements during a search arrive around the last known position. Busted = within 11 m of a pursuit car at under 4 m/s for 4 s.
- 2026-12-21 No police during races: starting a race needs zero stars, and AI patrols leave while a race runs. Keeps races fair and the race tests deterministic.
- 2026-12-21 Race payouts doubled (base 450 to 900, per PI point 1.1 to 2.2). With the old numbers the first C-class car took about 25 wins and A-class cars 50 or more; now a win in the starter pays about $1,450 and side jobs (courier, tokens, billboards) are in the same range, so the next class takes 10 to 25 races.
- 2026-12-21 Hot car jobs pay a 6% bonus on top of the normal chop shop value and pick cheaper cars at low REP; the first version paid 25% and handed out $50k+ in one job.
- 2026-12-21 Car meets happen only at night, parked at a meetup or viewpoint, once every 4 minutes per spot, so they reward showing off a build without becoming a cash farm.
- 2026-12-21 Dynamic resolution only when graphics quality is Auto: under 42 FPS for 2 s the render resolution drops 10% (down to 60%), and creeps back up after 6 s above 57 FPS. A fixed preset chosen by hand is never changed behind the player's back.
- 2026-12-21 No GitHub release: creating releases is refused for this session (HTTP 403, not permitted for this session type), the same way tag pushes are. The built game is attached to every CI run as the apex-city-game artifact (a zip) instead, and the morning report explains where to download it.
- 2026-12-21 Speed blur is on by default but subtle (nothing under 110 km/h, at most a small radial smear at the screen edges, a little more on nitro), with a checkbox in Settings > Graphics. It only runs when the full effects chain is on, so Low quality pays nothing for it.
- 2026-12-21 Report screenshots are taken with ?fx=0.8 (full effects at 80% resolution) because the server has no GPU: full resolution with effects is too slow for a screenshot on software rendering. Before this night's fix nobody had looked at the full-effects path at all, which is how the black screen on Medium and up went unnoticed.
- 2026-12-21 Taxi fares are judged on scares (a fresh dent, half a second in the air, 2.5 s above 135 km/h) rather than a hard speed limit, so a fast but clean driver still earns the tip.
- 2026-12-21 Pavement strip: building blocks are shrunk by 3.6 (about 2.5 m from each kerb) before lots are laid out, rather than moving the pedestrian loop inward, because Old Town row houses stood on the slab edge and the awnings, balconies and planters all need that strip anyway.
