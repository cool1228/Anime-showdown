# Saitama Showdown — 3D mobile fighting game (Three.js)

Player Saitama vs CPU Saitama. Best of 3 rounds.

## Run it
The game loads a GLB, so it must be served over HTTP (double-clicking index.html will NOT work).
- Quick local test: `python3 -m http.server 8000` in this folder, then open http://localhost:8000
  (on your iPhone use your computer's LAN IP, same Wi-Fi).
- To play on your phone anywhere: drag this folder onto Netlify Drop / Cloudflare Pages / GitHub Pages.

## Files
- index.html, style.css, game.js — the game
- vendor/ — Three.js r160 (bundled locally, no CDN needed)
- assets/characters/saitama.glb — YOUR model. Replace this file to swap the model.
  The combat system uses these clip names (see CLIPS in game.js): Idle, Walk, Run, Jump_Start,
  Jump_Loop, Jump_Land, Punch_Jab, Punch_Cross, Melee_Hook, Melee_Hook_Rec, OverhandThrow, Roll,
  Hit_Chest, Hit_Head, Hit_Knockback, LayToIdle, Death01, Idle_FoldArms_Loop.
  Missing clips fall back to Idle (warning in console). Model is auto-scaled to 1.75 units tall.

## Controls
Touch: on-screen buttons (landscape). Keyboard: A/D or arrows move, W/S depth, Space jump,
J attack (tap 3x = combo), K heavy (Serious Punch), L special (Consecutive Punches, 30 energy),
U ultimate (Serious Series, 100 energy), Shift block, Q dodge, Esc pause.

## Tweaks (top of game.js)
CPU_TINT (red-tint the CPU copy), DIFFICULTY, MAX_HP, CD (cooldowns), ROUND_TIME, ROUNDS_TO_WIN.
