# Apex City

An original open-world city driving and street-racing game that runs in the browser.
Built with TypeScript, Three.js and Rapier physics. Everything (cars, city, sound, music) is generated in code.

## Play
- Online: GitHub Pages (see MORNING_REPORT.md for the link and setup).
- Locally: `npm install` then `npm run dev` and open the printed URL (Chrome or Edge).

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

## Scripts
- `npm run dev` development server
- `npm run build` typecheck + production build
- `npm test` unit tests (economy, upgrades, physics, AI, city generator, save/load)
- `npm run e2e -- --seconds 60 --shots` headless bot playtest with screenshots
- `npm run lint`

## Project layout
See PLAN.md. Decisions are logged in DECISIONS.md, progress in PROGRESS.md.

## Replacing procedural models
See "Real 3D models" in MORNING_REPORT.md.
