# Apex City

An original open-world city driving and street-racing game that runs in the browser.
Built with TypeScript, Three.js and Rapier physics. Everything (cars, city, sound, music) is generated in code.

## Play
- Online: GitHub Pages (see MORNING_REPORT.md for the link and setup).
- Locally: `npm install` then `npm run dev` and open the printed URL (Chrome or Edge).

## What's in it
- A seeded 2.6 x 2.6 km coastal city with 7 districts, a ring expressway, a mountain canyon road with a tunnel and a bridge, a roundabout, traffic lights, a harbor with ships, an ocean with swell and surf, day/night and weather.
- Varied procedural architecture: setback towers with cornices, crowns and chamfered corners; Old Town row houses with striped shop awnings, balconies and chimneys; a seaside neighbourhood of detached houses with gardens and hedges; beach hotels with wrap-around balconies; factories with sawtooth roofs and roller doors; real pavements with street trees, planters, kerbs and manhole covers.
- Realistic raycast car physics (combined-slip tyres, gears, clutch, LSD, ABS/TC presets) and 32 fictional cars from D to X class.
- Traffic and pedestrians that react to you; get out and walk, carjack or break into cars.
- 16 race events (sprint, circuit, drag, drift, touge, highway, time trial), street challenges (flash your lights with H), night meetups.
- The Apex List: 10 rivals with crews who cruise the city, phone messages, pink slips, a trophy list, APEX tags painted at beaten rivals' start lines and a three-stage GHOST finale.
- Dealership, garages, tuning shop with physics-changing upgrades, spray shop, chop shop, autosave and save export/import.
- Police with heat stars, pursuits, roadblocks, spike strips, a helicopter, busted and impound.
- Synthesised engine/tyre/siren audio and a procedural three-station radio.
- Side jobs texted to your phone: courier runs, hot cars for the chop shop, checkpoint rushes, taxi fares (rushed and nervous passengers tip differently) and valet deliveries of a client's car (dents cost you), each rated 1 to 3 stars.
- Near-miss combos, 30 hidden Apex Tokens, speed cameras, stunt jumps, breakable street lights and billboards, slipstream, ghost cars in time trials, tyre smoke and skid marks.
- Graphics presets Low to Ultra (bloom, SMAA, SSAO on Ultra, gentle speed blur you can switch off), with dynamic resolution on Auto.

## Controls
| Action | Keyboard | Gamepad |
|---|---|---|
| Throttle / brake-reverse | W / S (or arrows) | RT / LT |
| Steer | A / D | Left stick |
| Handbrake | Space | A |
| Nitro | Shift | B |
| Camera | C | D-pad right |
| Look back | B | D-pad left |
| Enter / exit car | F | Y |
| Interact / steal / talk | E | X |
| Horn / flash lights | H | L3 |
| Reset car | R | R3 |
| Radio | Q | D-pad up |
| Map | M | Back |
| Phone | Tab | D-pad down |
| Shift up / down (manual) | X / Z | RB / LB |
| Accept a texted job | E (when offered) | X |
| Pause | Esc | Start |
| Debug menu | F3 or ` | - |

On phones and tablets on-screen controls appear by themselves (force them with `?touch=1`): drag on the left half to steer, GAS / BRAKE / DRIFT / NITRO on the right, and a top row for get in/out, action, camera, horn, phone, map and pause.

## Scripts
- `npm run dev` development server
- `npm run build` typecheck + production build
- `npm test` unit tests (economy, upgrades, physics, AI, city generator, save/load)
- `npm run e2e -- --seconds 60 --shots` headless bot playtest with screenshots (add `--url-params "fx=0.8"` for full effects)
- URL parameters: `?quality=low|medium|high|ultra`, `?touch=1`, `?hour=22`, `?fx=0.8` (full effects at a resolution scale)
- `npm run lint`

## Project layout
See PLAN.md. Decisions are logged in DECISIONS.md, progress in PROGRESS.md.

## Replacing procedural models
Drop a `.glb` in `public/assets/cars/` and list it in `public/assets/manifest.json`:
`{ "cars": { "rapace-moineau": "cars/rapace-moineau.glb" } }`. Models face +Z, Y up, metres, no wheels;
materials named `paint` take the player's colour. Car ids are in `src/data/cars.ts`.
