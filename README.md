# Apex City

An original open-world city driving and street-racing game that runs in the browser.
Built with TypeScript, Three.js and Rapier physics. Everything (cars, city, sound, music) is generated in code.

## Play
- Online: GitHub Pages (see MORNING_REPORT.md for the link and setup).
- Locally: `npm install` then `npm run dev` and open the printed URL (Chrome or Edge).

## What's in it
- A seeded 2.6 x 2.6 km coastal city with 7 districts, a ring expressway, a mountain canyon road, traffic lights, day/night and weather.
- Realistic raycast car physics (combined-slip tyres, gears, clutch, LSD, ABS/TC presets) and 28 fictional cars from D to X class.
- Traffic and pedestrians that react to you; get out and walk, carjack or break into cars.
- 14 race events (sprint, circuit, drag, drift, touge, highway, time trial), street challenges (flash your lights with H), night meetups.
- The Apex List: 10 rivals with crews, phone messages, pink slips and a three-stage GHOST finale.
- Dealership, garages, tuning shop with physics-changing upgrades, spray shop, chop shop, autosave and save export/import.
- Police with heat stars, pursuits, roadblocks, spike strips, a helicopter, busted and impound.
- Synthesised engine/tyre/siren audio and a procedural three-station radio.
- Near-miss combos, 30 hidden Apex Tokens, speed cameras, stunt jumps, breakable street lights, tyre smoke and skid marks.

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
| Pause | Esc | Start |
| Debug menu | F3 or ` | - |

On phones and tablets on-screen controls appear by themselves (force them with `?touch=1`): drag on the left half to steer, GAS / BRAKE / DRIFT / NITRO on the right, and a top row for get in/out, action, camera, horn, phone, map and pause.

## Scripts
- `npm run dev` development server
- `npm run build` typecheck + production build
- `npm test` unit tests (economy, upgrades, physics, AI, city generator, save/load)
- `npm run e2e -- --seconds 60 --shots` headless bot playtest with screenshots
- `npm run lint`

## Project layout
See PLAN.md. Decisions are logged in DECISIONS.md, progress in PROGRESS.md.

## Replacing procedural models
Drop a `.glb` in `public/assets/cars/` and list it in `public/assets/manifest.json`:
`{ "cars": { "rapace-moineau": "cars/rapace-moineau.glb" } }`. Models face +Z, Y up, metres, no wheels;
materials named `paint` take the player's colour. Car ids are in `src/data/cars.ts`.
