# Apex City: build plan

## Architecture

- **Runtime:** TypeScript (strict) + Vite, Three.js r187 (WebGLRenderer, PBR, ACES), `postprocessing` for bloom/SMAA/vignette, Rapier (`@dimforge/rapier3d-compat`) for physics.
- **Loop:** fixed 60 Hz physics step with render interpolation (`src/core/loop.ts`).
- **World:** one seeded generator (`src/world/cityGen.ts`) produces a `RoadGraph` (nodes, edges with lanes and polylines) and a list of blocks/lots. Everything else (road meshes, building meshes, colliders, minimap, GPS, traffic, racers, police) reads the same graph.
- **Rendering of the city:** chunked (200 m) merged geometry for buildings and roads; one shared facade atlas texture with an emissive window map; instanced props.
- **Vehicles:** custom raycast vehicle on a Rapier dynamic rigid body (4 suspension rays, slip-based tire model, torque curve, gears, handbrake, downforce, boost). Same physics for player, racers and police. Ambient traffic uses kinematic bodies that turn dynamic when hit.
- **Cars:** parametric procedural car generator (extruded side profile + greenhouse + wheels + lights + kit parts). Every car definition has an optional `.glb` path that overrides the procedural mesh.
- **AI:** road-graph A* for routes; lane-following traffic with traffic lights; racer controller following a spline through checkpoints; police pursuit controller.
- **Gameplay:** races, Apex List, economy, heat, interactions in `src/gameplay`; all numbers in `src/data/balance.ts`.
- **UI:** HTML/CSS overlay (`src/ui`), minimap and full map drawn on 2D canvas from the road graph.
- **Audio:** Web Audio synthesis only (engine, tires, sirens, procedural radio).
- **Save:** versioned JSON in localStorage, export/import file.

## Folder layout

```
src/core      loop, input, events, rng, save, math helpers
src/world     city generator, road graph, chunks, meshes, sky, ocean, day/night, weather, props
src/vehicles  vehicle physics, car generator, upgrades
src/ai        traffic, pedestrians, racers, police, pathfinding
src/gameplay  races, apex list, economy, heat, interactions, gigs
src/ui        hud, minimap, map, phone, menus, debug
src/audio     engine synth, sfx, radio
src/data      cars.ts, rivals.ts, balance.ts, districts.ts
tests         vitest unit tests (pure logic)
scripts       e2e Playwright bot test + screenshots
```

## Milestones

- [ ] M0 Setup (Vite/TS/Three/Rapier, lint, tests, Playwright smoke, Pages workflow)
- [ ] M1 Driving
- [ ] M2 City
- [ ] M3 Looks
- [ ] M4 Traffic AI
- [ ] M5 Pedestrians + on-foot + stealing
- [ ] M6 Racing
- [ ] M7 Cars & economy
- [ ] M8 The Apex List
- [ ] M9 Police & heat
- [ ] M10 Audio + radio
- [ ] M11 UI polish
- [ ] M12 Performance + bug bash + balance
- [ ] M13 Creative extras
