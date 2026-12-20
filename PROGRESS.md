# Progress log

- 2026-12-20 22:15 Verified GitHub access (clone, push to main, workflow file push all work).
- 2026-12-20 22:40 M0: Vite + TS + Three + Rapier set up, ESLint/Prettier/Vitest, Pages workflow, headless Chromium for e2e found via npm.
- 2026-12-20 22:55 M1 (in progress): realistic raycast vehicle (combined-slip tires, gearbox, clutch, LSD, ABS/TC), 28 fictional cars, procedural car generator, chase/hood/bumper/cinematic cameras, tachometer HUD, test track with ramps. Physics unit tests: 0-100 times 2.5 s (hypercar) to 12.6 s (city hatch), 100-0 braking 38 m.
- 2026-12-20 23:10 M2 city done: seeded road graph (56 km of road), 7 districts, terrain with canyon road, ~4900 procedural buildings with lit windows at night, props, landmarks (The Spire, pier + Ferris wheel, APEX CITY sign, stadium, docks + cranes, airstrip), sky + day/night + rain/fog, post-processing, minimap, F3 debug menu.
- 2026-12-20 23:25 M4 traffic: lane-following traffic with IDM car-following, traffic lights, junction yielding, wrecks when hit hard, honking; 3-minute headless sim with no deadlocks.
- 2026-12-20 23:45 M5: pedestrians (instanced procedural humans: walk, cross, dodge, tumble and limp off, film drifts, cheer), on-foot mode with character controller, exit/enter cars, carjacking, breaking into parked cars. e2e bot test drives, exits, walks and carjacks.
- Note: GitHub Actions "deploy" job fails only because Pages is not enabled yet; build + tests pass.
- 2026-12-21 00:35 M6 racing: 14 race events (sprint, circuit, drag with shift light, drift scoring, touge, highway battle, time trial), AI racers with skill levels 1-10 (cornering, reaction, mistakes, boost, mild low-level rubber banding), overtaking/avoidance steering around traffic, start crowds that cheer, checkpoint gates, GPS line on the road, results screen with cash/rep payouts and autosave. Headless 4-bot race test finishes; e2e bot races.
