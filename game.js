/* =====================================================================
   ANIME SHOWDOWN  —  3D side-view fighting game (Three.js)
   Pick a fighter (Saitama or Goku); the CPU fights as the other one.
   Everything is in this one file, organised in numbered sections.
   ===================================================================== */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/* ---------------------------------------------------------------------
   1. CONFIG
   --------------------------------------------------------------------- */
// To add / swap fighters: edit this list (the GLB must have a Mixamo-style rig).
// A fighter that has no combat animations of its own (like Goku, who only ships with an Idle)
// sets  borrow: 'saitama'  and gets Saitama's clips retargeted onto his skeleton at load time.
// `fx` = the colours of that fighter's energy effects, `moves` = key into MOVESETS (section 7).
const CHARACTERS = [
  { id: 'saitama', name: 'SAITAMA', title: 'THE HERO', file: 'assets/characters/saitama.glb', height: 1.75, moves: 'saitama',
    stats: { power: 100, speed: 78, guard: 64 },
    fx: { main: 0xfff0b0, hit: 0xfff2c0, ring: 0xffe9a0, glow: [1, .88, .5] },
    kit: { light: 'NORMAL PUNCH', heavy: 'SERIOUS PUNCH', special: 'CONSECUTIVE PUNCHES', ult: 'SERIOUS SERIES', ultJp: 'マジシリーズ', heavyJp: 'マジパンチ' },
    desc: { light: 'Fast 3-hit string with a launching finisher', heavy: 'Charged, cinematic one-shot with super armor', special: 'Accelerating barrage of mixed punches · 30 EN', ult: 'Full-energy cinematic finisher · 100 EN' },
    lines: { win: 'ONE PUNCH WAS ENOUGH… ALMOST', lose: 'EVEN HEROES NEED TRAINING' } },
  { id: 'goku', name: 'GOKU', title: 'SAIYAN WARRIOR', file: 'assets/characters/goku.glb', height: 1.86, moves: 'goku', borrow: 'saitama', portraitDist: 2.2, portraitDy: .1, renameBones: true, idleYaw: -.55,
    stats: { power: 88, speed: 96, guard: 56 },
    fx: { main: 0x9fe4ff, hit: 0xd8f6ff, ring: 0x7fd0ff, beam: 0x2f9bff, glow: [.45, .82, 1] },
    kit: { light: 'SAIYAN COMBO', heavy: 'KAMEHAMEHA', special: 'KI BLAST BARRAGE', ult: 'SPIRIT BOMB', ultJp: '元気玉', heavyJp: 'かめはめ波' },
    desc: { light: 'Jab, cross, then a launching spin kick', heavy: 'Charged cinematic energy beam, travels the whole arena', special: 'Rapid-fire ki blasts from range or point blank · 30 EN', ult: 'Gather energy, hurl a giant sphere · 100 EN' },
    lines: { win: 'THE POWER OF A SAIYAN!', lose: 'TIME TO TRAIN HARDER' } },
];
const ROSTER_SLOTS = 3;           // select screen shows empty slots as OPEN SLOT until a fighter is added above
const ARENA_X = 8.6;               // half width of the arena
const ARENA_Z = 1.45;              // half depth (limited 3D depth movement)
const MAX_HP = 1000;
const SPECIAL_COST = 30;
const CD = { heavy: 2.6, special: 5.0, dodge: 1.0 };
const ROUND_TIME = 99;
const ROUNDS_TO_WIN = 2;
const DIFFICULTY = {
  easy:   { reaction: 0.42, defend: 0.22, aggro: 0.45, dmg: 0.80, ult: 0.25 },
  normal: { reaction: 0.26, defend: 0.45, aggro: 0.75, dmg: 1.00, ult: 0.55 },
  hard:   { reaction: 0.13, defend: 0.68, aggro: 1.00, dmg: 1.12, ult: 0.9 },
};

// animation clip names inside the GLB that the combat system uses
const CLIPS = {
  idle: 'Idle', walk: 'Walk', run: 'Run', jumpStart: 'Jump_Start', jumpLoop: 'Jump_Loop', jumpLand: 'Jump_Land',
  jab: 'Punch_Jab', cross: 'Punch_Cross', hook: 'Melee_Hook', hookRec: 'Melee_Hook_Rec', overhand: 'OverhandThrow',
  roll: 'Roll', hitA: 'Hit_Chest', hitB: 'Hit_Head', knock: 'Hit_Knockback', getUp: 'LayToIdle', death: 'Death01',
  win: 'Idle_FoldArms_Loop', win2: 'Yes',
};

/* ---------------------------------------------------------------------
   2. SMALL HELPERS
   --------------------------------------------------------------------- */
const $ = (s) => document.querySelector(s);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const damp = (a, b, k, dt) => lerp(a, b, 1 - Math.exp(-k * dt));
const rnd = (a, b) => a + Math.random() * (b - a);
const sgn = (v) => (v > 0 ? 1 : v < 0 ? -1 : 0);
const IS_TOUCH = (window.matchMedia && matchMedia('(pointer:coarse)').matches) || 'ontouchstart' in window;
const IS_MOBILE = IS_TOUCH && Math.min(screen.width, screen.height) < 900;
const V3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const angDiff = (a, b) => { let d = (b - a) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2; return d; };

let clockT = 0; // real (unpaused) game clock in seconds, used for input buffering

/* ---------------------------------------------------------------------
   3. AUDIO  (all sounds are synthesised – no audio files needed)
   --------------------------------------------------------------------- */
const sfx = (() => {
  let ctx = null, master = null, noiseBuf = null, on = true, chargeNode = null;
  function init() {
    if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
    try {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      master = ctx.createGain(); master.gain.value = 0.65;
      const comp = ctx.createDynamicsCompressor(); master.connect(comp); comp.connect(ctx.destination);
      noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 1.5, ctx.sampleRate);
      const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    } catch (e) { ctx = null; }
  }
  function env(g, t, a, d, v) { g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(v, t + a); g.gain.exponentialRampToValueAtTime(0.0001, t + a + d); }
  function noise({ dur = .1, type = 'lowpass', f0 = 1500, f1 = f0, q = 1, vol = .5, delay = 0 }) {
    if (!ctx || !on) return; const t = ctx.currentTime + delay;
    const s = ctx.createBufferSource(); s.buffer = noiseBuf; s.loop = true;
    const f = ctx.createBiquadFilter(); f.type = type; f.Q.value = q; f.frequency.setValueAtTime(f0, t); f.frequency.exponentialRampToValueAtTime(Math.max(30, f1), t + dur);
    const g = ctx.createGain(); env(g, t, .004, dur, vol);
    s.connect(f); f.connect(g); g.connect(master); s.start(t, Math.random()); s.stop(t + dur + .05);
  }
  function tone({ type = 'sine', f0 = 200, f1 = f0, dur = .15, vol = .5, delay = 0 }) {
    if (!ctx || !on) return; const t = ctx.currentTime + delay;
    const o = ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = ctx.createGain(); env(g, t, .004, dur, vol); o.connect(g); g.connect(master); o.start(t); o.stop(t + dur + .05);
  }
  const S = {
    swing: () => noise({ dur: .14, type: 'bandpass', f0: 500, f1: 2600, q: .9, vol: .22 }),
    hitL: () => { noise({ dur: .09, f0: 3200, f1: 500, vol: .55 }); tone({ f0: 170, f1: 55, dur: .14, vol: .6 }); },
    hitH: () => { noise({ dur: .35, f0: 2200, f1: 120, vol: .85 }); tone({ f0: 110, f1: 28, dur: .55, vol: 1 }); tone({ type: 'square', f0: 90, f1: 40, dur: .2, vol: .25 }); },
    block: () => { tone({ type: 'triangle', f0: 880, f1: 600, dur: .12, vol: .35 }); tone({ type: 'square', f0: 1320, f1: 900, dur: .06, vol: .12 }); noise({ dur: .05, f0: 4000, f1: 2000, vol: .25 }); },
    dodge: () => noise({ dur: .3, type: 'bandpass', f0: 3000, f1: 300, q: .6, vol: .3 }),
    jump: () => noise({ dur: .15, type: 'bandpass', f0: 400, f1: 1200, q: .7, vol: .12 }),
    land: () => { noise({ dur: .1, f0: 600, f1: 150, vol: .25 }); tone({ f0: 90, f1: 50, dur: .1, vol: .3 }); },
    boom: () => { noise({ dur: 1.2, f0: 1800, f1: 40, vol: 1 }); tone({ f0: 70, f1: 18, dur: 1.4, vol: 1.2 }); tone({ type: 'sawtooth', f0: 180, f1: 25, dur: .9, vol: .3 }); },
    wave: () => { noise({ dur: .5, type: 'bandpass', f0: 200, f1: 1800, q: .5, vol: .45 }); tone({ type: 'sawtooth', f0: 80, f1: 300, dur: .4, vol: .2 }); },
    ko: () => { tone({ f0: 220, f1: 40, dur: 1.2, vol: .8 }); noise({ dur: .8, f0: 2000, f1: 80, vol: .8 }); },
    ui: () => tone({ type: 'triangle', f0: 600, f1: 900, dur: .08, vol: .25 }),
    round: () => { tone({ type: 'triangle', f0: 392, f1: 392, dur: .4, vol: .35 }); tone({ type: 'triangle', f0: 523, f1: 523, dur: .5, vol: .35, delay: .12 }); tone({ type: 'sawtooth', f0: 130, f1: 100, dur: .7, vol: .2, delay: .12 }); },
    fight: () => { tone({ type: 'sawtooth', f0: 330, f1: 660, dur: .35, vol: .3 }); noise({ dur: .4, f0: 1500, f1: 200, vol: .4 }); },
    flash: () => noise({ dur: .6, type: 'highpass', f0: 6000, f1: 2000, vol: .35 }),
  };
  return {
    init, play(n) { try { S[n] && S[n](); } catch (e) { /* ignore */ } },
    charge() {
      if (!ctx || !on) return; const t = ctx.currentTime;
      const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.setValueAtTime(60, t); o.frequency.exponentialRampToValueAtTime(520, t + .95);
      const lfo = ctx.createOscillator(); lfo.frequency.value = 18; const lg = ctx.createGain(); lg.gain.value = .25;
      const g = ctx.createGain(); g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(.35, t + .8); g.gain.exponentialRampToValueAtTime(.0001, t + 1.0);
      lfo.connect(lg); lg.connect(g.gain); o.connect(g); g.connect(master); o.start(t); lfo.start(t); o.stop(t + 1.05); lfo.stop(t + 1.05);
    },
    toggle() { on = !on; return on; }, get on() { return on; },
  };
})();

/* ---------------------------------------------------------------------
   4. RENDERER, SCENE, LIGHTS
   --------------------------------------------------------------------- */
const canvas = $('#gl');
let maxPR = Math.min(window.devicePixelRatio || 1, IS_MOBILE ? 2 : 2);
let curPR = IS_MOBILE ? Math.min(maxPR, 1.75) : maxPR;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: curPR < 1.6, powerPreference: 'high-performance', alpha: false, stencil: false });
renderer.setPixelRatio(curPR);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0x4a2d58, 26, 110);
const camera = new THREE.PerspectiveCamera(32, 16 / 9, 0.1, 500);
camera.position.set(0, 1.6, 9);

// sky dome
const skyMat = new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, fog: false,
  uniforms: { top: { value: new THREE.Color(0x090c2c) }, mid: { value: new THREE.Color(0x7a2f7a) }, hor: { value: new THREE.Color(0xff9a5a) }, flash: { value: 0 } },
  vertexShader: 'varying vec3 vP; void main(){ vP=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
  fragmentShader: `uniform vec3 top,mid,hor; uniform float flash; varying vec3 vP;
    void main(){ float h=normalize(vP).y; vec3 c=mix(hor,mid,smoothstep(0.0,0.22,h)); c=mix(c,top,smoothstep(0.18,0.75,h));
      c+=vec3(flash); gl_FragColor=vec4(c,1.0);
      #include <colorspace_fragment>
    }`,
});
const sky = new THREE.Mesh(new THREE.SphereGeometry(300, 24, 14), skyMat);
sky.renderOrder = -10; scene.add(sky);

function glowTexture(inner = 0.0, size = 128) {
  const c = document.createElement('canvas'); c.width = c.height = size; const g = c.getContext('2d');
  const r = size / 2, gr = g.createRadialGradient(r, r, r * inner, r, r, r);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(.25, 'rgba(255,255,255,.55)'); gr.addColorStop(.6, 'rgba(255,255,255,.12)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const glowTex = glowTexture();

// sun
const sun = new THREE.Mesh(new THREE.CircleGeometry(26, 48), new THREE.MeshBasicMaterial({ color: 0xffd9a0, fog: false, depthWrite: false }));
sun.position.set(-55, 38, -230); scene.add(sun);
const sunGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xff8040, blending: THREE.AdditiveBlending, fog: false, depthWrite: false, transparent: true, opacity: .9 }));
sunGlow.scale.set(190, 190, 1); sunGlow.position.copy(sun.position).add(V3(0, 0, 2)); scene.add(sunGlow);

// lights (kept to 3 for mobile: hemi + key w/ shadow + rim)
const hemi = new THREE.HemisphereLight(0xa9b8ff, 0x4a2c3c, 1.15); scene.add(hemi);
const key = new THREE.DirectionalLight(0xffdcb0, 3.1);
key.castShadow = true;
const SH = IS_MOBILE ? 1024 : 2048;
key.shadow.mapSize.set(SH, SH);
Object.assign(key.shadow.camera, { left: -11, right: 11, top: 7, bottom: -5, near: 1, far: 40 });
key.shadow.bias = -0.0006; key.shadow.normalBias = 0.03;
scene.add(key, key.target);
const rim = new THREE.DirectionalLight(0x7fb4ff, 2.4); rim.position.set(-6, 5, -7); scene.add(rim);

/* ---------------- environment ---------------- */
function makeGroundTexture() {
  const S = 512, c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d');
  g.fillStyle = '#4a4650'; g.fillRect(0, 0, S, S);
  for (let i = 0; i < 5000; i++) { const v = 55 + Math.random() * 45 | 0; g.fillStyle = `rgba(${v},${v - 4},${v + 6},${Math.random() * .5})`; g.fillRect(Math.random() * S, Math.random() * S, 1 + Math.random() * 3, 1 + Math.random() * 3); }
  g.strokeStyle = 'rgba(15,12,20,.75)'; g.lineWidth = 1.5;
  for (let i = 0; i < 9; i++) { let x = Math.random() * S, y = Math.random() * S; g.beginPath(); g.moveTo(x, y); for (let k = 0; k < 9; k++) { x += rnd(-40, 40); y += rnd(-40, 40); g.lineTo(x, y); } g.stroke(); }
  g.fillStyle = 'rgba(235,205,120,.55)'; g.fillRect(0, S / 2 - 5, S * .45, 10);
  g.strokeStyle = 'rgba(255,255,255,.12)'; g.lineWidth = 3; g.strokeRect(0, 0, S, S);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(28, 8); t.anisotropy = 4; return t;
}
const ground = new THREE.Mesh(new THREE.PlaneGeometry(280, 80), new THREE.MeshStandardMaterial({ map: makeGroundTexture(), roughness: .95, metalness: 0 }));
ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; ground.position.z = -14; scene.add(ground);

// arena edge light bars
for (const s of [-1, 1]) {
  const bar = new THREE.Mesh(new THREE.BoxGeometry(.12, .12, 5.2), new THREE.MeshBasicMaterial({ color: 0x46d9ff, fog: false }));
  bar.position.set(s * (ARENA_X + 1.1), .06, 0); scene.add(bar);
  const gl2 = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0x46d9ff, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: .55 }));
  gl2.scale.set(3, 3, 1); gl2.position.set(s * (ARENA_X + 1.1), .3, 0); scene.add(gl2);
}

// ruined skyline (merged = 1 draw call)
(function buildCity() {
  const wc = document.createElement('canvas'); wc.width = 64; wc.height = 128; const g = wc.getContext('2d');
  g.fillStyle = '#1a1830'; g.fillRect(0, 0, 64, 128);
  for (let y = 4; y < 124; y += 8) for (let x = 4; x < 60; x += 8) if (Math.random() < .28) { g.fillStyle = Math.random() < .7 ? '#ffb45a' : '#7fd2ff'; g.fillRect(x, y, 4, 5); }
  const tex = new THREE.CanvasTexture(wc); tex.colorSpace = THREE.SRGBColorSpace; tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.magFilter = THREE.NearestFilter;
  const geos = [];
  for (let i = 0; i < 64; i++) {
    const w = rnd(4, 11), h = rnd(8, 34) * (Math.random() < .15 ? 1.5 : 1), d = rnd(4, 9);
    const x = rnd(-120, 120), z = -rnd(32, 95);
    const geo = new THREE.BoxGeometry(w, h, d);
    const uv = geo.attributes.uv; for (let k = 0; k < uv.count; k++) uv.setXY(k, uv.getX(k) * w / 6, uv.getY(k) * h / 10);
    geo.translate(x, h / 2 - .2, z);
    if (Math.random() < .35) { geo.rotateZ(0); }
    geos.push(geo);
  }
  const city = new THREE.Mesh(mergeGeometries(geos), new THREE.MeshBasicMaterial({ map: tex, color: 0x8a6a9a }));
  scene.add(city);
  // distant mountains
  const mg = [];
  for (let i = 0; i < 9; i++) { const g2 = new THREE.ConeGeometry(rnd(30, 60), rnd(25, 55), 5); g2.translate(-150 + i * 40 + rnd(-10, 10), 12, -150 - rnd(0, 40)); mg.push(g2); }
  scene.add(new THREE.Mesh(mergeGeometries(mg), new THREE.MeshBasicMaterial({ color: 0x2a1c44 })));
})();

// rubble + broken pillars (merged / instanced)
(function buildProps() {
  const rocks = new THREE.InstancedMesh(new THREE.DodecahedronGeometry(1, 0), new THREE.MeshStandardMaterial({ color: 0x5a4f5c, roughness: 1, flatShading: true }), 70);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
  for (let i = 0; i < 70; i++) {
    const s = rnd(.15, .8) * (Math.random() < .12 ? 2.2 : 1), x = rnd(-22, 22), z = -rnd(3.2, 14);
    e.set(rnd(0, 6), rnd(0, 6), rnd(0, 6)); q.setFromEuler(e);
    m.compose(V3(x, s * .35, z), q, V3(s * rnd(.8, 1.6), s * .7, s)); rocks.setMatrixAt(i, m);
  }
  rocks.castShadow = false; rocks.receiveShadow = true; scene.add(rocks);
  const pg = [];
  for (let i = 0; i < 8; i++) {
    const h = rnd(2.5, 7), r = rnd(.5, .9), g2 = new THREE.CylinderGeometry(r * .85, r, h, 7, 1);
    const p = g2.attributes.position; for (let k = 0; k < p.count; k++) if (p.getY(k) > 0) p.setY(k, p.getY(k) + rnd(-.45, .45));
    g2.computeVertexNormals(); g2.translate((i - 3.5) * 6.2 + rnd(-1.5, 1.5), h / 2, -rnd(6.5, 11)); pg.push(g2);
  }
  const pil = new THREE.Mesh(mergeGeometries(pg), new THREE.MeshStandardMaterial({ color: 0x6b6070, roughness: .9, flatShading: true }));
  pil.receiveShadow = true; scene.add(pil);
})();

// drifting ember dust
const dust = (() => {
  const n = IS_MOBILE ? 70 : 140, pos = new Float32Array(n * 3), spd = [];
  for (let i = 0; i < n; i++) { pos[i * 3] = rnd(-16, 16); pos[i * 3 + 1] = rnd(0, 7); pos[i * 3 + 2] = rnd(-8, 5); spd.push(rnd(.1, .5)); }
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const pts = new THREE.Points(geo, new THREE.PointsMaterial({ map: glowTex, size: .16, color: 0xffc080, transparent: true, opacity: .7, blending: THREE.AdditiveBlending, depthWrite: false }));
  pts.frustumCulled = false; scene.add(pts);
  return { update(dt, cx) { for (let i = 0; i < n; i++) { pos[i * 3 + 1] += spd[i] * dt; pos[i * 3] += Math.sin(clockT * .5 + i) * .15 * dt; if (pos[i * 3 + 1] > 7) pos[i * 3 + 1] = 0; } geo.attributes.position.needsUpdate = true; pts.position.x = cx * .5; } };
})();

/* ---------------------------------------------------------------------
   5. EFFECTS  (pooled — no allocation during gameplay)
   --------------------------------------------------------------------- */
class Particles {
  constructor(max, additive) {
    this.max = max; this.i = 0;
    const m = max; this.pos = new Float32Array(m * 3); this.col = new Float32Array(m * 3); this.size = new Float32Array(m); this.alpha = new Float32Array(m);
    this.vel = new Float32Array(m * 3); this.life = new Float32Array(m); this.maxLife = new Float32Array(m).fill(1);
    this.s0 = new Float32Array(m); this.s1 = new Float32Array(m); this.grav = new Float32Array(m); this.drag = new Float32Array(m);
    this.additive = additive;
    const geo = new THREE.BufferGeometry();
    this.aPos = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.aCol = new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage);
    this.aSize = new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage);
    this.aAlpha = new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.aPos); geo.setAttribute('color', this.aCol); geo.setAttribute('size', this.aSize); geo.setAttribute('alpha', this.aAlpha);
    this.mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      uniforms: { scale: { value: 800 } },
      vertexShader: `attribute float size; attribute float alpha; attribute vec3 color; uniform float scale; varying vec3 vC; varying float vA;
        void main(){ vC=color; vA=alpha; vec4 mv=modelViewMatrix*vec4(position,1.0); gl_PointSize=min(size*scale/max(0.1,-mv.z),300.0); gl_Position=projectionMatrix*mv; }`,
      fragmentShader: `varying vec3 vC; varying float vA; void main(){ float d=length(gl_PointCoord-0.5)*2.0; float a=smoothstep(1.0,0.0,d); a*=a; gl_FragColor=vec4(vC,a*vA); }`,
    });
    this.points = new THREE.Points(geo, this.mat); this.points.frustumCulled = false; scene.add(this.points);
  }
  emit(x, y, z, vx, vy, vz, life, s0, s1, r, g, b, grav = 0, drag = 0) {
    const k = this.i; this.i = (this.i + 1) % this.max;
    this.pos[k * 3] = x; this.pos[k * 3 + 1] = y; this.pos[k * 3 + 2] = z;
    this.vel[k * 3] = vx; this.vel[k * 3 + 1] = vy; this.vel[k * 3 + 2] = vz;
    this.life[k] = life; this.maxLife[k] = life; this.s0[k] = s0; this.s1[k] = s1; this.grav[k] = grav; this.drag[k] = drag;
    this.col[k * 3] = r; this.col[k * 3 + 1] = g; this.col[k * 3 + 2] = b; this.size[k] = s0; this.alpha[k] = 1;
  }
  update(dt) {
    const { pos, vel, life, maxLife, s0, s1, grav, drag, size, alpha } = this;
    for (let k = 0; k < this.max; k++) {
      if (life[k] <= 0) continue;
      life[k] -= dt;
      if (life[k] <= 0) { alpha[k] = 0; size[k] = 0; continue; }
      const t = 1 - life[k] / maxLife[k], dr = 1 - Math.min(1, drag[k] * dt), k3 = k * 3;
      vel[k3] *= dr; vel[k3 + 1] = vel[k3 + 1] * dr - grav[k] * dt; vel[k3 + 2] *= dr;
      pos[k3] += vel[k3] * dt; pos[k3 + 1] += vel[k3 + 1] * dt; pos[k3 + 2] += vel[k3 + 2] * dt;
      if (pos[k3 + 1] < 0.02 && grav[k] > 0) { pos[k3 + 1] = .02; vel[k3 + 1] *= -.35; }
      size[k] = lerp(s0[k], s1[k], t);
      alpha[k] = this.additive ? (1 - t) : Math.min(1, t * 6) * (1 - t) * .75;
    }
    this.aPos.needsUpdate = this.aAlpha.needsUpdate = this.aSize.needsUpdate = this.aCol.needsUpdate = true;
  }
}
const glowP = new Particles(IS_MOBILE ? 700 : 1100, true);
const smokeP = new Particles(IS_MOBILE ? 240 : 400, false);

class SpritePool {
  constructor(n) {
    this.items = [];
    for (let i = 0; i < n; i++) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false }));
      s.visible = false; scene.add(s); this.items.push({ s, life: 0, max: 1, a: 1, b: 1, op: 1 });
    }
    this.k = 0;
  }
  spawn(p, s0, s1, life, color = 0xffffff, op = 1) {
    const it = this.items[this.k]; this.k = (this.k + 1) % this.items.length;
    it.s.position.copy(p); it.s.material.color.set(color); it.life = it.max = life; it.a = s0; it.b = s1; it.op = op; it.s.visible = true; it.s.scale.set(s0, s0, 1); it.s.material.opacity = op;
  }
  update(dt) { for (const it of this.items) { if (it.life <= 0) continue; it.life -= dt; if (it.life <= 0) { it.s.visible = false; continue; } const t = 1 - it.life / it.max, s = lerp(it.a, it.b, 1 - (1 - t) * (1 - t)); it.s.scale.set(s, s, 1); it.s.material.opacity = it.op * (1 - t); } }
}
class RingPool {
  constructor(n) {
    this.items = []; const geo = new THREE.RingGeometry(.9, 1, 56);
    for (let i = 0; i < n; i++) {
      const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false }));
      m.visible = false; scene.add(m); this.items.push({ m, life: 0, max: 1, a: 1, b: 2, thick: 1 });
    }
    this.k = 0;
  }
  spawn(p, flat, r0, r1, life, color = 0xffffff, op = 1) {
    const it = this.items[this.k]; this.k = (this.k + 1) % this.items.length;
    it.m.position.copy(p); it.m.rotation.set(flat ? -Math.PI / 2 : 0, 0, 0); it.m.material.color.set(color); it.life = it.max = life; it.a = r0; it.b = r1; it.op = op; it.m.visible = true; it.m.scale.setScalar(r0);
  }
  update(dt) { for (const it of this.items) { if (it.life <= 0) continue; it.life -= dt; if (it.life <= 0) { it.m.visible = false; continue; } const t = 1 - it.life / it.max, e = 1 - (1 - t) * (1 - t) * (1 - t); it.m.scale.setScalar(lerp(it.a, it.b, e)); it.m.material.opacity = it.op * (1 - t); } }
}
const flashes = new SpritePool(14);
const rings = new RingPool(12);

// streak textures for air-blast waves and speed trails
function streakTexture() {
  const c = document.createElement('canvas'); c.width = 256; c.height = 64; const g = c.getContext('2d');
  const gr = g.createLinearGradient(0, 0, 256, 0); gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(.7, 'rgba(255,255,255,.5)'); gr.addColorStop(1, 'rgba(255,255,255,1)');
  g.fillStyle = gr; g.fillRect(0, 0, 256, 64);
  g.globalCompositeOperation = 'destination-in';
  const v = g.createLinearGradient(0, 0, 0, 64); v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(.5, 'rgba(0,0,0,1)'); v.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = v; g.fillRect(0, 0, 256, 64);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const streakTex = streakTexture();

// ground cracks
function crackTexture(seed) {
  const S = 256, c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d');
  g.translate(S / 2, S / 2); g.lineCap = 'round';
  const n = 11;
  for (let i = 0; i < n; i++) {
    let a = (i / n) * Math.PI * 2 + rnd(-.2, .2), x = 0, y = 0, len = rnd(70, 120);
    g.beginPath(); g.moveTo(0, 0);
    for (let k = 0; k < 8; k++) { a += rnd(-.35, .35); const l = len / 8 * rnd(.7, 1.3); x += Math.cos(a) * l; y += Math.sin(a) * l; g.lineTo(x, y); }
    g.strokeStyle = 'rgba(255,150,40,.55)'; g.lineWidth = 7; g.stroke();
    g.strokeStyle = 'rgba(10,6,12,.95)'; g.lineWidth = 3.2; g.stroke();
  }
  const gr = g.createRadialGradient(0, 0, 0, 0, 0, 30); gr.addColorStop(0, 'rgba(10,6,12,.9)'); gr.addColorStop(1, 'rgba(10,6,12,0)'); g.fillStyle = gr; g.fillRect(-30, -30, 60, 60);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const crackTexes = [crackTexture(1), crackTexture(2), crackTexture(3)];

const fx = {
  shake: 0, zoom: 0, fovKick: 0, hitStopReq: 0,
  cracks: [], waves: [], debris: null, dd: [], rubbleK: 0,
  init() {
    for (let i = 0; i < 6; i++) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: crackTexes[i % 3], transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
      m.rotation.x = -Math.PI / 2; m.position.y = .015; m.visible = false; scene.add(m); this.cracks.push({ m, t: 0, size: 3, life: 0 });
    }
    for (let i = 0; i < 8; i++) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: streakTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false }));
      m.visible = false; scene.add(m); this.waves.push({ m, life: 0, max: 1, len: 5, h: 2 });
    }
    const N = IS_MOBILE ? 70 : 120;
    this.debris = new THREE.InstancedMesh(new THREE.DodecahedronGeometry(.13, 0), new THREE.MeshStandardMaterial({ color: 0x6d6070, roughness: 1, flatShading: true }), N);
    this.debris.frustumCulled = false; this.debris.castShadow = false; scene.add(this.debris);
    for (let i = 0; i < N; i++) this.dd.push({ p: V3(), v: V3(), r: V3(), w: V3(), life: 0, s: 1 });
    this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion(); this._e = new THREE.Euler(); this._s = V3();
    this.update(0);
  },
  addShake(a) { this.shake = Math.max(this.shake, a); },
  hitStop(t) { this.hitStopReq = Math.max(this.hitStopReq, t); },
  crack(x, z, size) {
    const c = this.cracks.find((k) => k.life <= 0) || this.cracks[0];
    c.m.position.set(x, .015 + Math.random() * .002, z); c.m.rotation.z = rnd(0, 6.28); c.size = size; c.t = 0; c.life = 14; c.m.visible = true; c.m.material.map = crackTexes[Math.random() * 3 | 0]; c.m.material.needsUpdate = true; c.m.scale.setScalar(.1);
  },
  debrisBurst(x, z, n, power) {
    let c = 0;
    for (const d of this.dd) { if (d.life > 0) continue; d.life = rnd(1.8, 3.2); d.p.set(x + rnd(-.5, .5), .1, z + rnd(-.5, .5)); const a = rnd(0, 6.28), sp = rnd(.3, 1) * power; d.v.set(Math.cos(a) * sp * 1.2, rnd(.5, 1) * power * .9, Math.sin(a) * sp * .5); d.r.set(rnd(0, 6), rnd(0, 6), rnd(0, 6)); d.w.set(rnd(-9, 9), rnd(-9, 9), rnd(-9, 9)); d.s = rnd(.5, 2.2); if (++c >= n) break; }
  },
  dust(x, y, z, n, spread = 1.5, up = 1.5, size = .9) {
    for (let i = 0; i < n; i++) smokeP.emit(x + rnd(-.3, .3), y, z + rnd(-.3, .3), rnd(-spread, spread), rnd(.2, up), rnd(-.5, .5), rnd(.6, 1.3), size * .5, size * 1.6, .62, .55, .5, -.4, 1.5);
  },
  wave(x, y, z, dir, len, h, life = .5, color = 0xfff2c0) {
    const w = this.waves.find((k) => k.life <= 0) || this.waves[0];
    w.len = len; w.h = h; w.life = w.max = life; w.dir = dir; w.m.visible = true; w.m.position.set(x, y, z); w.m.scale.set(len * dir, h, 1); w.m.material.color.set(color);
    return w;
  },
  impact(p, pow, dir, color = 0xffe9a0) {
    // pow: 1 light, 2 heavy, 3 massive
    const c = new THREE.Color(color), r = c.r, g = c.g, b = c.b;
    flashes.spawn(p, .5 * pow, 2.1 * pow, .16 + .05 * pow, color, 1);
    rings.spawn(p, false, .2, .9 + pow * .8, .22 + .06 * pow, color, .9);
    const n = [0, 10, 22, 42][pow];
    for (let i = 0; i < n; i++) { const a = rnd(0, 6.28), sp = rnd(2, 6 + pow * 3); glowP.emit(p.x, p.y, p.z, Math.cos(a) * sp + dir * pow, Math.sin(a) * sp, rnd(-1, 1), rnd(.15, .35 + .08 * pow), .12 + .04 * pow, .02, r, g, b, 6, 2); }
    if (pow >= 2) this.dust(p.x, Math.max(.2, p.y - .8), p.z, 6 * pow, 2, 1.2, .8);
  },
  update(dt) {
    glowP.update(dt); smokeP.update(dt); flashes.update(dt); rings.update(dt);
    for (const c of this.cracks) { if (c.life <= 0) continue; c.life -= dt; c.t += dt; const g = Math.min(1, c.t / .18); c.m.scale.setScalar(c.size * (1 - (1 - g) * (1 - g))); c.m.material.opacity = Math.min(1, c.life / 2); if (c.life <= 0) c.m.visible = false; }
    for (const w of this.waves) { if (w.life <= 0) continue; w.life -= dt; if (w.life <= 0) { w.m.visible = false; continue; } w.m.material.opacity = Math.min(1, w.life / w.max * 1.6); w.m.scale.y = w.h * (1 + (1 - w.life / w.max) * .6); }
    let i = 0; const m = this._m, q = this._q, e = this._e, s = this._s;
    for (const d of this.dd) {
      if (d.life > 0) {
        d.life -= dt; d.v.y -= 20 * dt; d.p.addScaledVector(d.v, dt); d.r.addScaledVector(d.w, dt);
        if (d.p.y < .1) { d.p.y = .1; d.v.y *= -.35; d.v.x *= .7; d.v.z *= .7; d.w.multiplyScalar(.7); }
        const sc = d.s * Math.min(1, d.life * 2); e.set(d.r.x, d.r.y, d.r.z); q.setFromEuler(e); s.set(sc, sc, sc); m.compose(d.p, q, s);
      } else { s.set(0, 0, 0); m.compose(d.p, q, s); }
      this.debris.setMatrixAt(i++, m);
    }
    this.debris.instanceMatrix.needsUpdate = true;
    this.shake *= Math.exp(-7 * dt); this.zoom *= Math.exp(-5 * dt); this.fovKick *= Math.exp(-6 * dt);
  },
};
fx.init();

/* ki energy visuals: projectiles ("shots"), the Kamehameha beam and the Spirit Bomb sphere */
function beamTexture() {
  const c = document.createElement('canvas'); c.width = 256; c.height = 64; const g = c.getContext('2d');
  const h = g.createLinearGradient(0, 0, 256, 0); h.addColorStop(0, 'rgba(255,255,255,.55)'); h.addColorStop(.85, 'rgba(255,255,255,.9)'); h.addColorStop(1, 'rgba(255,255,255,1)');
  g.fillStyle = h; g.fillRect(0, 0, 256, 64); g.globalCompositeOperation = 'destination-in';
  const v = g.createLinearGradient(0, 0, 0, 64); v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(.28, 'rgba(0,0,0,.75)'); v.addColorStop(.5, 'rgba(0,0,0,1)'); v.addColorStop(.72, 'rgba(0,0,0,.75)'); v.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = v; g.fillRect(0, 0, 256, 64);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const beamTex = beamTexture();
const glowSprite = (color, op = 1) => { const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: op, fog: false })); sp.visible = false; scene.add(sp); return sp; };
const kiShots = { items: [], k: 0 };
for (let i = 0; i < 16; i++) kiShots.items.push({ o: glowSprite(0xffffff, .85), i: glowSprite(0xffffff, 1), on: false });
const kiBeams = [];
for (let i = 0; i < 2; i++) {
  const plane = (op) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: beamTex, transparent: true, opacity: op, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false })); m.visible = false; scene.add(m); return m; };
  kiBeams.push({ o: plane(.8), i: plane(1), head: glowSprite(0xffffff, 1), tail: glowSprite(0xffffff, .9), on: false });
}
const bombVis = { o: glowSprite(0x7fd0ff, .9), i: glowSprite(0xffffff, 1), halo: glowSprite(0x4fa8ff, .45) };

// screen-space CSS effects
const cssFx = {
  flash(op = .85, ms = 120) { const e = $('#fx-flash'); e.style.transition = 'none'; e.style.opacity = op; requestAnimationFrame(() => { e.style.transition = `opacity ${ms}ms ease-out`; e.style.opacity = 0; }); },
  invert(ms = 90) { const e = $('#fx-invert'); e.style.transition = 'none'; e.style.opacity = 1; setTimeout(() => { e.style.transition = 'opacity .12s'; e.style.opacity = 0; }, ms); },
  vignette(on) { $('#fx-vignette').classList.toggle('on', on); },
  bars(on) { const e = $('#fx-bars'); if (e) e.classList.toggle('on', on); },
  speed(on) { $('#fx-speed').classList.toggle('on', on); },
};

/* ---------------------------------------------------------------------
   6. ASSET LOADING
   --------------------------------------------------------------------- */
const loadedAssets = {};
const loadUI = {
  bar: $('#load-bar'), text: $('#load-text'), err: $('#load-error'), msg: $('#load-error-msg'),
  progress(p, label) { this.bar.style.width = (p * 100).toFixed(0) + '%'; this.text.textContent = label || `Loading… ${(p * 100) | 0}%`; },
  fail(m) { this.err.hidden = false; this.msg.textContent = m; this.text.textContent = 'Could not load the fighter'; },
};
function prepClip(clip) {
  // remove horizontal root-motion from the hips (the game drives movement itself), keep vertical motion
  const c = clip.clone();
  for (const t of c.tracks) if (/Hips\.position$/.test(t.name)) { const v = t.values, x0 = v[0], z0 = v[2]; for (let i = 0; i < v.length; i += 3) { v[i] -= x0; v[i + 2] -= z0; } }
  return c;
}
const stripNum = (n) => (n.startsWith('mixamorig') ? n.replace(/_\d+$/, '') : n);
function loadCharacter(def) {
  return new Promise((resolve, reject) => {
    new GLTFLoader().load(def.file, (gltf) => {
      const root = gltf.scene;
      // some exports number their bones (mixamorigHips_01) – strip that so every rig uses the same bone names
      if (def.renameBones) {
        root.traverse((o) => { o.name = stripNum(o.name); });
        for (const a of gltf.animations) for (const t of a.tracks) { const i = t.name.indexOf('.'); t.name = stripNum(t.name.slice(0, i)) + t.name.slice(i); }
      }
      root.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(root), size = box.getSize(new THREE.Vector3());
      const scale = def.height / (size.y || 1);
      const raw = {}; for (const a of gltf.animations) raw[a.name] = a;
      const clips = {}; for (const a of gltf.animations) clips[a.name] = prepClip(a);
      const meshes = []; root.traverse((o) => { if (o.isMesh || o.isSkinnedMesh) meshes.push(o); });
      const info = { names: gltf.animations.map((a) => a.name), meshes: meshes.length, height: size.y, scale };
      console.info('[Anime Showdown] model loaded', def.file, info);
      resolve({ def, scene: root, clips, raw, scale, info });
    }, (e) => { if (e.lengthComputable) loadUI.progress(e.loaded / e.total, `Loading ${def.name}… ${(e.loaded / 1048576).toFixed(1)} / ${(e.total / 1048576).toFixed(1)} MB`); else loadUI.progress(0.5, `Loading ${def.name}… ${(e.loaded / 1048576).toFixed(1)} MB`); },
    (err) => reject(new Error(`Failed to load "${def.file}".\n${err && err.message ? err.message : err}\n\nMake sure the file exists at ${def.file} and that you are opening the game through a web server (not by double-clicking index.html).`)));
  });
}

/* Animation retargeting: copies a clip from one Mixamo-style skeleton onto another whose bones point
   in different directions at rest (e.g. an A-pose rig -> a T-pose rig). It works in world space:
   delta = (animated world rotation) * (source rest world rotation)^-1, applied on top of the
   target's rest world rotation, then converted back to the target's local bone rotations. */
const RT_BONES = ['Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head', 'LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand', 'RightShoulder', 'RightArm', 'RightForeArm', 'RightHand',
  'LeftUpLeg', 'LeftLeg', 'LeftFoot', 'LeftToeBase', 'RightUpLeg', 'RightLeg', 'RightFoot', 'RightToeBase'].map((n) => 'mixamorig' + n);
const RT_PARENT = (b) => ({ Spine: 'Hips', Spine1: 'Spine', Spine2: 'Spine1', Neck: 'Spine2', Head: 'Neck', LeftShoulder: 'Spine2', LeftArm: 'LeftShoulder', LeftForeArm: 'LeftArm', LeftHand: 'LeftForeArm',
  RightShoulder: 'Spine2', RightArm: 'RightShoulder', RightForeArm: 'RightArm', RightHand: 'RightForeArm', LeftUpLeg: 'Hips', LeftLeg: 'LeftUpLeg', LeftFoot: 'LeftLeg', LeftToeBase: 'LeftFoot',
  RightUpLeg: 'Hips', RightLeg: 'RightUpLeg', RightFoot: 'RightLeg', RightToeBase: 'RightFoot' }[b.slice(9)]);
const RT_PARENT_NAME = (b) => { const p = RT_PARENT(b); return p ? 'mixamorig' + p : null; };
function restPose(scene) {
  scene.updateMatrixWorld(true); const r = { q: {}, parentQ: {}, hips: null };
  scene.traverse((o) => { if (!o.isBone || !RT_BONES.includes(o.name)) return; r.q[o.name] = o.getWorldQuaternion(new THREE.Quaternion()); r.parentQ[o.name] = o.parent.getWorldQuaternion(new THREE.Quaternion()); if (o.name === 'mixamorigHips') r.hips = o.position.clone(); });
  return r;
}
function retargetClip(src, dst, name, fps = 30) {
  const raw = src.raw[name]; if (!raw) return null;
  const root = SkeletonUtils.clone(src.scene), sb = {}; root.traverse((o) => { if (o.isBone) sb[o.name] = o; });
  const sRest = src.rest, dRest = dst.rest, k = dRest.hips.y / sRest.hips.y;
  const mixer = new THREE.AnimationMixer(root), act = mixer.clipAction(raw); act.setLoop(THREE.LoopOnce, 1); act.clampWhenFinished = true; act.play();
  const n = Math.max(2, Math.ceil(raw.duration * fps) + 1), times = [], qv = {}, pv = []; for (const b of RT_BONES) qv[b] = [];
  const inv = new THREE.Quaternion();
  for (let i = 0; i < n; i++) {
    const t = Math.min(raw.duration, i / fps); times.push(t); mixer.setTime(t); root.updateMatrixWorld(true);
    const W = {};
    for (const b of RT_BONES) {
      const w = sb[b].getWorldQuaternion(new THREE.Quaternion());
      W[b] = w.multiply(inv.copy(sRest.q[b]).invert()).multiply(dRest.q[b]);              // target world rotation
      const par = RT_PARENT_NAME(b), pq = par ? W[par] : dRest.parentQ[b];
      const l = new THREE.Quaternion().copy(pq).invert().multiply(W[b]); qv[b].push(l.x, l.y, l.z, l.w);
    }
    const hp = sb.mixamorigHips.position; pv.push(dRest.hips.x + (hp.x - sRest.hips.x) * k, dRest.hips.y + (hp.y - sRest.hips.y) * k, dRest.hips.z + (hp.z - sRest.hips.z) * k);
  }
  const tracks = RT_BONES.map((b) => new THREE.QuaternionKeyframeTrack(b + '.quaternion', times, qv[b]));
  tracks.push(new THREE.VectorKeyframeTrack('mixamorigHips.position', times, pv));
  // fingers are not animated by the source clip: hold the target's own relaxed idle hand pose
  const idle = dst.raw.Idle;
  if (idle) for (const t of idle.tracks) if (/Hand(Thumb|Index|Middle|Ring|Pinky)\d\.quaternion$/.test(t.name)) tracks.push(new THREE.QuaternionKeyframeTrack(t.name, [0, raw.duration], [...t.values.slice(0, 4), ...t.values.slice(0, 4)]));
  return new THREE.AnimationClip(name, raw.duration, tracks);
}
// turn the borrowed-skeleton fighters' own Idle so the stance faces the camera-side of the arena nicely
function faceIdle(asset, yaw) {
  const idle = asset.raw.Idle; if (!idle || yaw == null) return;
  const tr = idle.tracks.find((t) => t.name === 'mixamorigHips.quaternion'); if (!tr) return;
  const q0 = new THREE.Quaternion().fromArray(tr.values, 0), f = new THREE.Vector3(0, 0, 1).applyQuaternion(q0), cur = Math.atan2(f.x, f.z);
  const d = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw - cur), q = new THREE.Quaternion();
  for (let i = 0; i < tr.values.length; i += 4) { q.fromArray(tr.values, i).premultiply(d).toArray(tr.values, i); }
  const pt = idle.tracks.find((t) => t.name === 'mixamorigHips.position');
  if (pt) for (let i = 0; i < pt.values.length; i += 3) { const v = new THREE.Vector3().fromArray(pt.values, i).applyQuaternion(d); v.toArray(pt.values, i); }
  asset.clips.Idle = prepClip(idle);
}
function buildBorrowedClips(assets) {
  for (const c of CHARACTERS) {
    if (!c.borrow) continue;
    const dst = assets[c.id], src = assets[c.borrow];
    for (const a of [src, dst]) if (!a.rest) a.rest = restPose(a.scene);
    if (c.idleYaw != null) faceIdle(dst, c.idleYaw);
    for (const n of new Set(Object.values(CLIPS))) {
      if (n === CLIPS.idle || dst.raw[n]) continue;
      const clip = retargetClip(src, dst, n); if (clip) { dst.raw[n] = clip; dst.clips[n] = prepClip(clip); }
    }
    dst.info.names = Object.keys(dst.clips);
  }
}

/* ---------------------------------------------------------------------
   7. MOVES  (timings are in seconds of game time; hit times were measured
      from the clip data: the moment the fist reaches full extension)
   --------------------------------------------------------------------- */
const MOVES = {
  // NORMAL PUNCH string: jab -> cross -> launching hook. Each hit has its own torso pose + camera nudge.
  light1: { clip: CLIPS.jab, speed: 1.8, fade: .05, dur: .46, chainFrom: .2, next: 'light2', lunge: { v: 3.6, d: .14 }, swing: .02,
    pose: [[0, { S1: [.04, -.3, 0], H: [0, -.1, 0], Hd: [.04, .1, 0] }], [.11, { S1: [.1, .34, 0], S2: [0, .16, 0], H: [0, .14, 0], Hd: [-.02, -.1, 0] }], [.46, {}]],
    hits: [{ t: .12, dmg: 36, reach: 1.55, push: 1.4, stun: .36, pow: 1, en: 4, nudge: .3 }] },
  light2: { clip: CLIPS.cross, speed: 1.8, fade: .05, dur: .54, chainFrom: .26, next: 'light3', lunge: { v: 4.0, d: .16 }, swing: .08,
    pose: [[0, { S1: [.04, .3, 0], H: [0, .1, 0] }], [.15, { S1: [.14, -.4, 0], S2: [0, -.2, 0], H: [0, -.16, 0], Hd: [-.03, .12, 0] }], [.54, {}]],
    hits: [{ t: .17, dmg: 44, reach: 1.65, push: 1.8, stun: .4, pow: 1, en: 4, nudge: .45 }] },
  light3: { clip: CLIPS.hook, speed: 1.15, fade: .05, dur: .78, lunge: { v: 6.4, d: .26 }, after: CLIPS.hookRec, afterAt: .4, swing: .06,
    pose: [[0, { S1: [.18, -.55, 0], S: [.1, -.3, 0], H: [0, -.25, 0], Hd: [.1, .1, 0] }], [.12, { S1: [.28, -.7, 0], S: [.12, -.4, 0], H: [0, -.32, 0] }], [.26, { S1: [.12, .6, 0], S: [0, .35, 0], H: [0, .3, 0], Hd: [-.06, -.18, 0] }], [.78, {}]],
    hits: [{ t: .25, dmg: 70, reach: 2.0, launch: true, kb: 6.8, pow: 2, en: 6, cam: 'fin', nudge: .8 }] },

  // SERIOUS PUNCH: cinematic wind-up (slow-mo, close-up, super armor) -> release -> impact pause -> return
  heavy: { clip: CLIPS.overhand, hold: true, fade: .2, dur: 1.4, cinematic: true, armor: .56, lunge: { v: 3.2, d: .12 }, swing: .44, cam: true,
    anims: [{ t: 0, clip: CLIPS.overhand, speed: 0, time: .22, fade: .22 }, { t: .5, clip: CLIPS.overhand, speed: 1.7, time: .22, fade: .03 }],
    pose: [[0, {}], [.16, { S: [.22, -.35, 0], S1: [.3, -.6, 0], S2: [.08, -.25, 0], H: [.16, -.28, 0], Hd: [.16, .15, 0] }], [.5, { S: [.26, -.4, 0], S1: [.34, -.68, 0], S2: [.08, -.3, 0], H: [.2, -.32, 0], Hd: [.18, .15, 0] }],
      [.6, { S: [.05, .45, 0], S1: [.12, .85, 0], S2: [0, .3, 0], H: [.04, .38, 0], Hd: [-.06, -.2, 0] }], [1.35, {}]],
    ev: [{ t: 0, e: 'spStart' }, { t: .5, e: 'spRelease' }, { t: 1.12, e: 'spEnd' }],
    hits: [{ t: .64, dmg: 175, reach: 2.25, launch: true, kb: 13, pow: 3, en: 10, wave: true, heavy: true, cin: 'spHit' }] },

  // CONSECUTIVE PUNCHES: accelerating barrage — mixed jab / cross / hook, torso alternates, camera tightens every hit
  special: { clip: CLIPS.jab, hold: true, fade: .08, dur: 2.2, chase: { from: .18, to: 1.6, v: 7.8 }, swing: .1, barrage: true, hits: [], anims: [], ev: [] },
};
(() => {
  const m = MOVES.special, seq = [CLIPS.jab, CLIPS.cross, CLIPS.hook, CLIPS.jab, CLIPS.cross, CLIPS.hook, CLIPS.cross, CLIPS.jab, CLIPS.hook, CLIPS.cross];
  let t = .24;
  seq.forEach((clip, i) => {
    const side = i % 2 ? -1 : 1, hook = clip === CLIPS.hook, sp = hook ? 3.0 + i * .1 : 3.4 + i * .17, off = hook ? .09 : .055;
    m.anims.push({ t, clip, speed: sp, time: hook ? .02 : (clip === CLIPS.jab ? .06 : .1), fade: .025,
      o: { S: [.04 + i * .012, side * .18, 0], S1: [.1 + i * .02, side * (.34 + i * .02), 0], S2: [0, side * .2, 0], H: [0, side * .14, 0], Hd: [.05, -side * .12, 0] } });
    m.hits.push({ t: t + off, dmg: 18 + Math.round(i * 1.6), reach: 1.75, push: .5, stun: .3, pow: i >= 7 ? 2 : 1, en: 2, rapid: true, cam: i, nudge: .15 + i * .03 });
    t += Math.max(.088, .138 - i * .006);
  });
  m.anims.push({ t: t + .02, clip: CLIPS.overhand, speed: 2.3, time: .12, fade: .05, o: { S: [.12, .4, 0], S1: [.2, .8, 0], S2: [0, .3, 0], H: [0, .35, 0], Hd: [-.08, -.2, 0] } });
  m.hits.push({ t: t + .02 + .15, dmg: 72, reach: 1.95, launch: true, kb: 11, pow: 3, en: 8, heavy: true, cam: 'fin', nudge: 1 });
  m.chase.to = t; m.dur = t + .02 + .15 + .6;
})();

/* GOKU's move set. Same data format as above, plus:
     aim:  [[time, { RUA:[x,y,z], ... }], ...]  – limb direction keys (see "aim layer" in the Fighter)
     shot / beam hit types: energy attacks that are spawned as projectiles instead of being resolved at once */
const GOKU = {
  light1: { ...MOVES.light1 },
  light2: { ...MOVES.light2, next: 'light3' },
  // SPIN KICK finisher: knee chamber -> extended roundhouse -> launch
  light3: { clip: CLIPS.jab, hold: true, fade: .06, dur: .86, lunge: { v: 6.0, d: .24 }, swing: .16,
    aim: [[0, {}], [.07, { RUL: [-.05, .55, .85], RLL: [0, -.95, -.3] }], [.19, { RUL: [-.1, .32, .94], RLL: [-.1, .36, .93] }], [.44, { RUL: [-.1, .3, .95], RLL: [-.1, .3, .95] }], [.62, { RUL: [0, -.6, .6], RLL: [0, -.95, -.1] }], [.86, {}]],
    pose: [[0, { S1: [-.1, .3, 0] }], [.07, { S: [-.12, .35, .06], S1: [-.12, .5, 0], H: [-.06, .3, 0], Hd: [.1, -.2, 0] }], [.2, { S: [-.2, -.2, .1], S1: [-.2, -.45, 0], H: [-.1, -.25, 0], Hd: [.18, .2, 0] }], [.5, { S: [-.12, -.1, 0], S1: [-.12, -.2, 0] }], [.86, {}]],
    hits: [{ t: .22, dmg: 74, reach: 2.2, launch: true, kb: 7.2, pow: 2, en: 6, cam: 'fin', nudge: .8 }] },

  // KAMEHAMEHA: cinematic wind-up (slow-mo, close-up, super armor) -> beam that crosses the arena
  heavy: { clip: CLIPS.jab, hold: true, fade: .16, dur: 2.0, cinematic: true, armor: .7, swing: -1, cam: true, ball: { from: .12, to: .62, until: .66 },
    aim: [[0, {}], [.2, KAME_CHARGE()], [.62, KAME_CHARGE()], [.72, KAME_FIRE()], [1.6, KAME_FIRE()], [1.85, {}]],
    pose: [[0, {}], [.2, { S: [.08, -.45, 0], S1: [.1, -.55, 0], S2: [0, -.25, 0], H: [.08, -.3, 0], Hd: [0, .45, 0] }], [.62, { S: [.1, -.5, 0], S1: [.12, -.6, 0], S2: [0, -.3, 0], H: [.1, -.35, 0], Hd: [0, .5, 0] }],
      [.74, { S: [.12, .15, 0], S1: [.2, .2, 0], S2: [.04, .1, 0], H: [.06, .1, 0], Hd: [-.05, -.1, 0] }], [1.6, { S: [.12, .15, 0], S1: [.2, .2, 0], S2: [.04, .1, 0], H: [.06, .1, 0] }], [1.95, {}]],
    ev: [{ t: 0, e: 'kameStart' }, { t: .62, e: 'kameFire' }, { t: 1.7, e: 'kameEnd' }],
    hits: [{ t: .66, beam: true, dmg: 175, launch: true, kb: 13, pow: 3, en: 10, heavy: true, cin: 'spHit' }] },

  // KI BLAST BARRAGE: alternating jabs that each throw a blast, finished with a two-handed power blast
  special: { clip: CLIPS.jab, hold: true, fade: .08, dur: 2.0, swing: .1, barrage: true, hits: [], anims: [], ev: [] },
};
function KAME_CHARGE() { return { RUA: [-.38, -.72, -.55], RFA: [.1, -.15, .98], LUA: [-.62, -.7, -.35], LFA: [-.3, -.1, .95] }; }
function KAME_FIRE() { return { RUA: [-.1, -.04, 1], RFA: [-.02, -.02, 1], LUA: [.1, -.04, 1], LFA: [.02, -.02, 1] }; }
(() => {
  const m = GOKU.special, seq = [CLIPS.jab, CLIPS.cross, CLIPS.jab, CLIPS.cross, CLIPS.jab, CLIPS.cross, CLIPS.jab, CLIPS.cross];
  let t = .26;
  seq.forEach((clip, i) => {
    const side = i % 2 ? -1 : 1, sp = 3.2 + i * .12;
    m.anims.push({ t, clip, speed: sp, time: clip === CLIPS.jab ? .06 : .1, fade: .025, o: { S: [.04, side * .16, 0], S1: [.08 + i * .015, side * .3, 0], S2: [0, side * .15, 0], H: [0, side * .12, 0], Hd: [.04, -side * .1, 0] } });
    m.hits.push({ t: t + .06, shot: true, dmg: 21 + i, push: .5, stun: .3, pow: 1, en: 2, rapid: true, cam: i, nudge: .12 + i * .02 });
    t += Math.max(.1, .15 - i * .005);
  });
  m.anims.push({ t: t + .02, clip: CLIPS.cross, speed: .01, time: .12, fade: .06, o: { S: [.1, .1, 0], S1: [.16, .2, 0], H: [.04, .1, 0], Hd: [-.04, -.1, 0] } });
  m.hits.push({ t: t + .2, shot: true, big: true, dmg: 66, launch: true, kb: 11, pow: 2, en: 8, heavy: true, cam: 'fin', nudge: 1 });
  m.dur = t + .2 + .55;
  m.aim = [[0, {}], [t + .02, {}], [t + .08, KAME_FIRE()], [t + .5, KAME_FIRE()], [t + .75, {}]];
})();
const MOVESETS = { saitama: MOVES, goku: GOKU };

/* ---------------------------------------------------------------------
   8. FIGHTER
   --------------------------------------------------------------------- */
// Procedural pose layer: bone offsets (radians) laid over the clip so every move gets its own
// anticipation / strike / recovery instead of just replaying one clip faster.
const PB = { H: 'mixamorigHips', S: 'mixamorigSpine', S1: 'mixamorigSpine1', S2: 'mixamorigSpine2', Hd: 'mixamorigHead', RA: 'mixamorigRightArm', LA: 'mixamorigLeftArm' };
const POSE_KEYS = Object.keys(PB);
const ease = (t) => t * t * (3 - 2 * t);
function samplePose(keys, t) { // keys: [[time, { S1:[x,y,z], ... }], ...]
  if (t <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    if (t > keys[i][0]) continue;
    const a = keys[i - 1], b = keys[i], k = ease(clamp((t - a[0]) / ((b[0] - a[0]) || 1), 0, 1)), o = {};
    for (const n of POSE_KEYS) { const p = a[1][n], q = b[1][n]; if (!p && !q) continue; const P = p || [0, 0, 0], Q = q || [0, 0, 0]; o[n] = [lerp(P[0], Q[0], k), lerp(P[1], Q[1], k), lerp(P[2], Q[2], k)]; }
    return o;
  }
  return keys[keys.length - 1][1];
}
// Aim layer: points a limb bone along a direction given in the fighter's own space (x = left, y = up, z = forward).
// It works on any Mixamo rig no matter how the bones are oriented, so poses can be authored without clips.
const AIM_CHAIN = {
  RUA: ['mixamorigRightArm', 'mixamorigRightForeArm'], RFA: ['mixamorigRightForeArm', 'mixamorigRightHand'],
  LUA: ['mixamorigLeftArm', 'mixamorigLeftForeArm'], LFA: ['mixamorigLeftForeArm', 'mixamorigLeftHand'],
  RUL: ['mixamorigRightUpLeg', 'mixamorigRightLeg'], RLL: ['mixamorigRightLeg', 'mixamorigRightFoot'],
  LUL: ['mixamorigLeftUpLeg', 'mixamorigLeftLeg'], LLL: ['mixamorigLeftLeg', 'mixamorigLeftFoot'],
};
const AIM_KEYS = Object.keys(AIM_CHAIN);
function sampleAim(keys, t) { // same key format as samplePose; a limb that is absent from a key is released
  if (t <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    if (t > keys[i][0]) continue;
    const a = keys[i - 1], b = keys[i], k = ease(clamp((t - a[0]) / ((b[0] - a[0]) || 1), 0, 1)), o = {};
    for (const n of AIM_KEYS) { const p = a[1][n], q = b[1][n]; if (p && q) o[n] = [lerp(p[0], q[0], k), lerp(p[1], q[1], k), lerp(p[2], q[2], k)]; else if (p || q) o[n] = p || q; }
    return o;
  }
  return keys[keys.length - 1][1];
}
const _aq1 = new THREE.Quaternion(), _aq2 = new THREE.Quaternion(), _aq3 = new THREE.Quaternion(), _aqI = new THREE.Quaternion(), _av1 = new THREE.Vector3(), _av2 = new THREE.Vector3(), _av3 = new THREE.Vector3();
const CONTROL_STATES = new Set(['idle', 'run', 'jump', 'block']);
class Fighter {
  constructor(asset, side, isCPU) {
    this.asset = asset; this.def = asset.def; this.moves = MOVESETS[asset.def.moves] || MOVES; this.side = side; this.isCPU = isCPU; this.name = asset.def.name + (isCPU ? ' · CPU' : '');
    this.holder = new THREE.Group(); this.model = SkeletonUtils.clone(asset.scene); this.model.scale.setScalar(asset.scale);
    this.holder.add(this.model); scene.add(this.holder);
    this.bones = {}; this.model.traverse((o) => { if (o.isBone) this.bones[o.name] = o; });
    this.materials = [];
    this.model.traverse((o) => {
      if (!(o.isMesh || o.isSkinnedMesh)) return;
      o.frustumCulled = false;
      o.material = o.material.clone(); this.materials.push(o.material);
      const isOutline = (o.material.name || '').toLowerCase().includes('outline');
      o.castShadow = !isOutline; o.receiveShadow = !isOutline;
      if (o.material.map) o.material.map.anisotropy = 4;
    });
    this.mixer = new THREE.AnimationMixer(this.model);
    this.actions = {}; this.cur = null; this.curName = '';
    this.ballK = 0; this.ballS = [glowSprite(this.def.fx.main, .9), glowSprite(0xffffff, 1)];
    this.saved = new Map(); // bones the procedural layers touched this frame -> their clip rotation (restored before the mixer runs)
    this.aimW = {}; this.aimD = {}; for (const k of AIM_KEYS) { this.aimW[k] = 0; this.aimD[k] = V3(0, -1, 0); } this.curA = null;
    this.po = {}; for (const n of POSE_KEYS) this.po[n] = V3(); this.curO = null; this.dbg = null; this.armorT = 0; this.evIdx = 0;
    this.buf = {}; this.intent = { move: 0, depth: 0, block: false };
    this.visAngle = side * (Math.PI / 2 - .2);
    this.reset(side * -3);
  }
  reset(x) {
    this.x = x; this.y = 0; this.z = 0; this.vx = 0; this.vy = 0; this.facing = this.side;
    this.hp = MAX_HP; this.hpTrail = MAX_HP; this.energy = 0; this.cd = { heavy: 0, special: 0, dodge: 0 };
    this.state = 'idle'; this.stateT = 0; this.invuln = 0; this.move = null; this.moveT = 0; this.hitIdx = 0; this.animIdx = 0; this.afterPlayed = false;
    this.animLock = 0; this.flinch = 0; this.blockStun = 0; this.hitT = 0; this.combo = 0; this.lastHit = -9; this.comboTarget = null; this.dodgeDir = 0; this.visDir = null;
    this.charge = false; this.curO = null; this.armorT = 0; this.evIdx = 0; this.floatTarget = 0; this.dash = null; this.hitFlip = 0; this.lastDodgeFx = -9; this.buf = {};
    this.play(CLIPS.idle, { fade: .01 }); this.syncTransform(1);
  }
  get grounded() { return this.y <= 0.001; }
  canAct() { return CONTROL_STATES.has(this.state); }
  clip(name) { return this.asset.clips[name] || this.asset.clips[CLIPS.idle] || Object.values(this.asset.clips)[0]; }
  action(name) { let a = this.actions[name]; if (!a) { const c = this.clip(name); if (!c) return null; a = this.actions[name] = this.mixer.clipAction(c); } return a; }
  play(name, o = {}) {
    const { speed = 1, fade = .12, loop = true, time = 0, restart = false } = o;
    const a = this.action(name); if (!a) return null;
    if (this.cur === a && loop && !restart) { a.timeScale = speed; return a; }
    a.reset(); a.enabled = true; a.setEffectiveWeight(1); a.setEffectiveTimeScale(speed);
    a.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity); a.clampWhenFinished = true;
    a.time = speed < 0 ? a.getClip().duration : time;
    if (this.cur && this.cur !== a) a.crossFadeFrom(this.cur, fade, false); else a.fadeIn(fade);
    a.play(); this.cur = a; this.curName = name; return a;
  }
  consume(k, win = .2) { const t = this.buf[k]; if (t && clockT - t < win) { this.buf[k] = 0; return true; } return false; }

  /* ----- state transitions ----- */
  setState(s) { this.state = s; this.stateT = 0; }
  startMove(name) {
    const m = this.moves[name]; this.move = m; this.moveName = name; this.moveT = 0; this.hitIdx = 0; this.animIdx = 0; this.afterPlayed = false;
    this.setState('attack'); this.evIdx = 0; this.curO = null; this.curA = null; this.armorT = m.armor || 0;
    if (m.hold) this.play(m.clip, { loop: false, speed: 0, time: 0, fade: m.fade });
    else this.play(m.clip, { loop: false, speed: m.speed, fade: m.fade, restart: true });
    if (m.cam) { fx.zoom = .5; }
    const sw = m.swing || 0; if (sw >= 0) setTimeout(() => game.state === 'fight' && sfx.play('swing'), sw * 1000);
    if (name === 'special') { sfx.play('wave'); }
  }
  endMove() {
    if (this.move && this.move.cinematic) game.cineReset(); this.charge = false; this.curO = null; this.curA = null; this.ballK = 0;
    this.move = null;
    if (this.grounded) { this.setState('idle'); this.play(CLIPS.idle, { fade: .15 }); } else { this.setState('jump'); this.play(CLIPS.jumpLoop, { fade: .1 }); }
  }
  startDodge() {
    const I = this.intent; const dir = I.move !== 0 ? sgn(I.move) : -this.facing;
    this.dodgeDir = dir; this.setState('dodge'); this.invuln = .5; this.cd.dodge = CD.dodge; this.visDir = dir;
    this.play(CLIPS.roll, { loop: false, speed: 1.75, fade: .05 }); sfx.play('dodge');
    fx.dust(this.x, .1, this.z, 6, 2, .8, .7);
  }
  jump() {
    this.vy = 9.4; this.y = .02; this.setState('jump'); this.play(CLIPS.jumpStart, { loop: false, speed: 2.6, fade: .06 }); sfx.play('jump'); fx.dust(this.x, .1, this.z, 4, 1.4, .6, .6);
  }
  stun(t, push, dir) {
    if (this.move && this.move.cinematic) game.cineReset(); this.charge = false; this.curO = null; this.curA = null;
    this.setState('hit'); this.hitT = t; this.vx = dir * push * 3.2; this.move = null; this.flinch = 1; this.hitFlip ^= 1;
    this.play(this.hitFlip ? CLIPS.hitA : CLIPS.hitB, { loop: false, speed: 1.4, fade: .03, restart: true });
  }
  launch(vx, lift = 0) {
    if (this.move && this.move.cinematic) game.cineReset(); this.charge = false; this.curO = null; this.curA = null;
    this.setState('launched'); this.vx = vx; this.move = null; this.invuln = 0; if (lift > 0 || !this.grounded) this.vy = Math.max(this.vy, lift);
    this.play(CLIPS.knock, { loop: false, speed: .95, fade: .04, restart: true });
  }

  /* ----- per-frame update ----- */
  update(dt) {
    const foe = this.foe; this.stateT += dt;
    for (const k in this.cd) this.cd[k] = Math.max(0, this.cd[k] - dt);
    if (this.invuln > 0) this.invuln -= dt; if (this.animLock > 0) this.animLock -= dt; if (this.armorT > 0) this.armorT -= dt;
    if (game.state === 'fight') this.energy = Math.min(100, this.energy + dt * 1.6);
    this.flinch = Math.max(0, this.flinch - dt * 4);
    const I = this.intent;
    let gravity = true;

    switch (this.state) {
      case 'idle': case 'run': case 'jump': case 'block': this.control(dt); break;
      case 'attack': this.updateAttack(dt); break;
      case 'dodge': {
        const t = this.stateT, sp = 10.5 * Math.max(0, 1 - t / .52);
        this.vx = this.dodgeDir * sp; if (t > .5) this.invuln = Math.max(this.invuln, 0);
        if (t >= .8) { this.visDir = null; this.setState('idle'); this.play(CLIPS.idle, { fade: .15 }); }
        break;
      }
      case 'hit':
        this.vx *= Math.exp(-9 * dt);
        if (this.stateT >= this.hitT) { this.setState('idle'); this.play(CLIPS.idle, { fade: .12 }); }
        break;
      case 'blockstun':
        this.vx *= Math.exp(-10 * dt);
        if (this.stateT >= this.blockStun) { this.setState('idle'); }
        break;
      case 'launched':
        this.vx *= Math.exp(-1.6 * dt);
        if (this.stateT >= .8 && this.grounded) {
          if (this.hp <= 0) { this.setState('dead'); this.vx = 0; } else { this.setState('down'); this.vx = 0; fx.dust(this.x, .1, this.z, 5, 1.6, .6, .6); sfx.play('land'); }
        }
        break;
      case 'down': this.vx *= Math.exp(-8 * dt); this.invuln = Math.max(this.invuln, .1); if (this.stateT >= .38) { this.setState('getup'); this.play(CLIPS.getUp, { loop: false, speed: 1.65, fade: .05 }); } break;
      case 'getup': if (this.stateT < .5) this.invuln = Math.max(this.invuln, .1); if (this.stateT >= .86) { this.setState('idle'); this.play(CLIPS.idle, { fade: .15 }); } break;
      case 'dead': this.vx *= Math.exp(-8 * dt); break;
      case 'win': this.vx *= Math.exp(-8 * dt); break;
      case 'ult': this.updateUlt(dt); gravity = false; break;
      case 'ultVictim': this.vx = 0; this.y = damp(this.y, this.floatTarget, 12, dt); gravity = false; break;
    }

    // physics
    if (gravity && (!this.grounded || this.vy > 0)) { this.vy -= 24 * dt; this.y += this.vy * dt; if (this.y <= 0) { this.y = 0; if (this.vy < -2) { sfx.play('land'); fx.dust(this.x, .1, this.z, 3, 1.2, .5, .6); } this.vy = 0; this.onLand(); } }
    this.x += this.vx * dt;
    this.x = clamp(this.x, -ARENA_X, ARENA_X); this.z = clamp(this.z, -ARENA_Z, ARENA_Z);
    // fighters can't overlap on the ground (except while dodging through)
    if (foe && this.grounded && foe.grounded && this.state !== 'dodge' && foe.state !== 'dodge' && this.state !== 'ult' && this.state !== 'ultVictim' && !['launched', 'down', 'getup', 'dead'].includes(this.state)) {
      const dx = this.x - foe.x, dz = this.z - foe.z;
      if (Math.abs(dz) < .7 && Math.abs(dx) < .85) { const push = (.85 - Math.abs(dx)) * .5 * (dx >= 0 ? 1 : -1) * Math.min(1, dt * 14); this.x += push; if (['idle', 'run', 'block', 'attack', 'hit', 'blockstun'].includes(foe.state)) foe.x -= push; }
    }
  }
  onLand() {
    if (this.state === 'jump') { this.setState('idle'); this.play(CLIPS.jumpLand, { loop: false, speed: 3, fade: .05 }); this.animLock = .12; }
    else if (this.state === 'attack') { /* finish the move on the ground */ }
  }
  control(dt) {
    const I = this.intent, foe = this.foe;
    if (this.grounded) this.facing = sgn(foe.x - this.x) || this.facing;
    // action buttons
    if (this.consume('ult', .3)) { if (this.energy >= 100 && game.canUlt(this, foe)) { game.startUltimate(this, foe); return; } else if (this === game.P1 && this.energy < 100) game.say('NEED FULL ENERGY'); }
    if (this.consume('special')) { if (this.cd.special <= 0 && this.energy >= SPECIAL_COST && this.grounded) { this.energy -= SPECIAL_COST; this.cd.special = CD.special; this.startMove('special'); return; } else if (this === game.P1) game.say(this.energy < SPECIAL_COST ? 'NEED ENERGY' : 'COOLING DOWN'); }
    if (this.consume('heavy')) { if (this.cd.heavy <= 0) { this.cd.heavy = CD.heavy; this.startMove('heavy'); return; } }
    if (this.consume('light')) { this.startMove('light1'); return; }
    if (this.grounded) {
      if (this.consume('dodge')) { if (this.cd.dodge <= 0) { this.startDodge(); return; } }
      if (this.consume('jump')) { this.jump(); return; }
    }
    // block
    if (this.grounded && I.block) {
      if (this.state !== 'block') { this.setState('block'); this.play(CLIPS.jab, { loop: false, speed: 0, time: 0, fade: .07 }); }
      this.vx = damp(this.vx, 0, 14, dt);
      return;
    } else if (this.state === 'block') { this.setState('idle'); this.play(CLIPS.idle, { fade: .1 }); }
    // movement
    const air = !this.grounded, mv = I.move;
    const fwd = mv * this.facing > 0, speed = (fwd ? 5.6 : 4.0) * (air ? .8 : 1);
    if (air) this.vx = damp(this.vx, mv * speed, 4, dt); else this.vx = mv * speed;
    this.z = clamp(this.z + I.depth * 3.3 * dt, -ARENA_Z, ARENA_Z);
    if (this.state === 'jump') {
      if (this.animLock <= 0 && this.vy < 3 && this.curName === CLIPS.jumpStart) this.play(CLIPS.jumpLoop, { fade: .12 });
      return;
    }
    if (this.animLock > 0) return;
    if (Math.abs(mv) > .1) {
      if (this.state !== 'run') this.setState('run');
      if (fwd) this.play(CLIPS.run, { speed: 1.05, fade: .1 }); else this.play(CLIPS.walk, { speed: -1.45, fade: .1 });
    } else { if (this.state !== 'idle') this.setState('idle'); this.play(CLIPS.idle, { fade: .15 }); }
  }
  updateAttack(dt) {
    const m = this.move, foe = this.foe; this.moveT += dt;
    if (this.charge) this.chargeFx();
    if (m.ball) { const bl = m.ball; this.ballK = this.moveT < bl.until ? clamp((this.moveT - bl.from) / (bl.to - bl.from), 0, 1) : 0; }
    if (m.ev) while (this.evIdx < m.ev.length && this.moveT >= m.ev[this.evIdx].t) game.moveEvent(this, m.ev[this.evIdx++].e);
    // soft homing on depth so attacks connect in 2.5D
    if (Math.abs(foe.z - this.z) > .04) this.z = damp(this.z, foe.z, 7, dt);
    // horizontal movement: lunge / chase
    const dx = foe.x - this.x, dist = Math.abs(dx);
    let vx = 0;
    if (m.lunge && this.moveT < m.lunge.d) vx = this.facing * m.lunge.v;
    if (m.chase && this.moveT > m.chase.from && this.moveT < m.chase.to && dist > 1.05) vx = this.facing * m.chase.v;
    if (dist < .8 && vx * dx > 0) vx = 0;
    this.vx = vx !== 0 ? vx : damp(this.vx, 0, 12, dt);
    // scripted animation events (barrage)
    if (m.anims) while (this.animIdx < m.anims.length && this.moveT >= m.anims[this.animIdx].t) { const a = m.anims[this.animIdx++]; if (a.o !== undefined) this.curO = a.o; this.play(a.clip, { loop: false, speed: a.speed, time: a.time, fade: a.fade, restart: true }); if (a.clip === CLIPS.overhand) sfx.play('swing'); else if (this.animIdx % 2 === 0) sfx.play('swing'); }
    // hit events
    while (this.hitIdx < m.hits.length && this.moveT >= m.hits[this.hitIdx].t) { const h = m.hits[this.hitIdx++]; game.tryHit(this, foe, h, m); if (this.state !== 'attack') return; }
    // chain into the next hit of the normal-punch string
    if (m.next && this.moveT >= m.chainFrom && this.consume('light', .3)) { this.startMove(m.next); return; }
    if (m.after && !this.afterPlayed && this.moveT >= m.afterAt) { this.afterPlayed = true; this.play(m.after, { loop: false, speed: 1.6, fade: .06 }); }
    if (this.moveT >= m.dur) this.endMove();
  }

  /* ----- scripted ultimate (driven by game.ult) ----- */
  updateUlt(dt) {
    if (this.dash) {
      const d = this.dash; d.t += dt; const k = clamp(d.t / d.d, 0, 1), e = k * k * (3 - 2 * k);
      const px = this.x; this.x = lerp(d.x0, d.x1, e);
      for (let i = 0; i < 3; i++) glowP.emit(lerp(px, this.x, i / 3), rnd(.3, 1.6), this.z + rnd(-.2, .2), 0, rnd(-.3, .3), 0, .28, .55, .1, 1, .95, .7, 0, 0);
      if (k >= 1) this.dash = null;
    }
    if (this.charge) this.chargeFx();
  }
  chargeFx() {
    const c = V3(this.x, 1.0, this.z + .2);
    for (let i = 0; i < 3; i++) { const a = rnd(0, 6.28), r = rnd(1.1, 1.8); glowP.emit(c.x + Math.cos(a) * r, c.y + Math.sin(a) * r * .9, c.z + rnd(-.3, .3), -Math.cos(a) * r * 2.6, -Math.sin(a) * r * 2.3, 0, .55, .18, .03, ...this.def.fx.glow, 0, 0); }
    glowP.emit(this.x + rnd(-.4, .4), .05, this.z + rnd(-.3, .3), rnd(-.3, .3), rnd(3, 6), 0, .7, .22, .04, ...this.def.fx.glow, 0, .5);
    fx.addShake(.045);
  }
  hitEffectsBones() { return this.bones['mixamorigRightHand'] || this.bones['mixamorigLeftHand'] || null; }

  /* ----- visuals ----- */
  syncTransform(snap = 0) {
    this.holder.position.set(this.x, this.y, this.z);
    let target;
    if (this.visDir != null) target = this.visDir * (Math.PI / 2);
    else target = this.facing * (Math.PI / 2 - .2);
    this.visAngle = snap ? target : this.visAngle + angDiff(this.visAngle, target) * Math.min(1, this.lastDt * 16 || .3);
    this.holder.rotation.y = this.visAngle;
  }
  preAnim() { for (const [b, v] of this.saved) { b.quaternion.copy(v.q); if (v.p) b.position.copy(v.p); } this.saved.clear(); }
  touch(b) { if (!this.saved.has(b)) this.saved.set(b, { q: b.quaternion.clone() }); }
  postAnim() {
    const add = (name, ax, ay, az) => { const b = this.bones[name]; if (!b) return; this.touch(b); b.quaternion.multiply(_aq1.setFromEuler(new THREE.Euler(ax, ay, az))); };
    if (this.flinch > 0.01) { const f = this.flinch; add('mixamorigSpine1', -.45 * f, .15 * f * (this.hitFlip ? 1 : -1), 0); add('mixamorigHead', -.35 * f, 0, 0); }
    if (this.charge) { const s = Math.sin(clockT * 70) * .02; add('mixamorigSpine1', .05 + s, 0, s); add('mixamorigHead', -.08, 0, 0); }
    // move pose layer (smoothed so it never pops)
    const scripted = (this.state === 'attack' && this.move) || this.state === 'ult';
    let tgt = this.dbg;
    if (!tgt && scripted) tgt = this.curO || (this.move && this.move.pose ? samplePose(this.move.pose, this.moveT) : null);
    const k = Math.min(1, (this.lastDt || .016) * 22);
    for (const n of POSE_KEYS) {
      const c = this.po[n], t = tgt && tgt[n];
      if (t) { c.x += (t[0] - c.x) * k; c.y += (t[1] - c.y) * k; c.z += (t[2] - c.z) * k; } else c.multiplyScalar(1 - k);
      if (c.lengthSq() > 1e-6) add(PB[n], c.x, c.y, c.z);
    }
    // aim layer: limb directions (arms / legs), blended in and out smoothly
    let tA = this.dbgA || null;
    if (!tA && scripted) tA = this.curA || (this.move && this.move.aim ? sampleAim(this.move.aim, this.moveT) : null);
    let any = false;
    for (const n of AIM_KEYS) {
      const t = tA && tA[n], d = this.aimD[n];
      if (t) { if (this.aimW[n] < .03) d.set(t[0], t[1], t[2]); else d.lerp(_av1.set(t[0], t[1], t[2]), k); this.aimW[n] += (1 - this.aimW[n]) * k; } else this.aimW[n] *= (1 - k);
      if (this.aimW[n] > .02) any = true;
    }
    if (any) this.applyAim();
    this.updateBall();
  }
  updateBall() {
    const [o, i] = this.ballS, k = this.ballK;
    if (k <= .01) { o.visible = i.visible = false; return; }
    this.holder.updateMatrixWorld(true);
    const hr = this.bones.mixamorigRightHand, hl = this.bones.mixamorigLeftHand; if (!hr || !hl) return;
    _av1.setFromMatrixPosition(hr.matrixWorld); _av2.setFromMatrixPosition(hl.matrixWorld); _av1.add(_av2).multiplyScalar(.5);
    const pulse = 1 + Math.sin(clockT * 40) * .06;
    o.position.copy(_av1); i.position.copy(_av1); o.visible = i.visible = true;
    o.scale.setScalar((.25 + 1.5 * k) * pulse); i.scale.setScalar((.12 + .8 * k) * pulse);
    if (Math.random() < .6) glowP.emit(_av1.x + rnd(-.4, .4), _av1.y + rnd(-.4, .4), _av1.z + rnd(-.3, .3), rnd(-1, 1), rnd(-1, 1), 0, .3, .1, .02, ...this.def.fx.glow, 0, 0);
  }
  applyAim() {
    this.holder.updateMatrixWorld(true);
    const yaw = this.holder.quaternion;
    for (const n of AIM_KEYS) {
      const w = this.aimW[n]; if (w <= .02) continue;
      const [bn, cn] = AIM_CHAIN[n], b = this.bones[bn], c = this.bones[cn]; if (!b || !c) continue;
      _av1.setFromMatrixPosition(b.matrixWorld); _av2.setFromMatrixPosition(c.matrixWorld);
      const cur = _av2.sub(_av1).normalize(), tgt = _av3.copy(this.aimD[n]).normalize().applyQuaternion(yaw);
      _aq1.setFromUnitVectors(cur, tgt);                                    // world-space rotation that turns the limb onto the target
      _aq2.copy(_aqI).slerp(_aq1, Math.min(1, w));
      b.parent.getWorldQuaternion(_aq3);                                   // local = P^-1 * D * P * local
      _aq1.copy(_aq3).invert().multiply(_aq2).multiply(_aq3);
      this.touch(b); b.quaternion.premultiply(_aq1); b.updateMatrixWorld(true);
    }
  }
  dispose() { for (const sp of this.ballS) { scene.remove(sp); sp.material.dispose(); } scene.remove(this.holder); this.mixer.stopAllAction(); this.materials.forEach((m) => m.dispose()); }
}

/* ---------------------------------------------------------------------
   9. CPU BRAIN  (produces the same inputs a player would)
   --------------------------------------------------------------------- */
class Brain {
  constructor(f, diff) { this.f = f; this.d = DIFFICULTY[diff]; this.t = .6; this.queue = []; this.blockT = 0; this.moveDir = 0; this.retreatT = 0; this.seenAtk = 0; }
  press(a) { this.f.buf[a] = clockT; }
  update(dt) {
    const f = this.f, foe = f.foe, d = this.d, I = f.intent;
    I.block = this.blockT > 0; this.blockT -= dt;
    const dz = foe.z - f.z; I.depth = Math.abs(dz) > .25 ? clamp(dz * 2, -1, 1) : 0;
    I.move = this.moveDir;
    for (const q of this.queue) q.t -= dt;
    while (this.queue.length && this.queue[0].t <= 0) { const q = this.queue.shift(); if (f.state === 'attack' || f.canAct()) this.press(q.a); }
    if (game.state !== 'fight') { I.move = 0; I.block = false; return; }
    this.t -= dt; if (this.t > 0) return;
    this.t = d.reaction * rnd(.55, 1.25);
    if (!f.canAct() && f.state !== 'attack') return;
    const dx = foe.x - f.x, dist = Math.abs(dx), toward = sgn(dx);
    const foeAtk = foe.state === 'attack' && dist < 2.6;
    const lowHp = f.hp < MAX_HP * .28;
    if (f.state === 'attack') return;
    // defend
    if (foeAtk && Math.random() < d.defend) {
      if (f.cd.dodge <= 0 && Math.random() < .3) { I.move = -toward; this.moveDir = 0; this.press('dodge'); return; }
      this.blockT = rnd(.35, .7); this.moveDir = 0; return;
    }
    if (['launched', 'down', 'getup'].includes(foe.state) && dist > 2.2) { this.moveDir = toward; return; }
    if (f.energy >= 100 && dist < 3.4 && Math.random() < d.ult && game.canUlt(f, foe)) { this.press('ult'); return; }
    if (this.retreatT > 0) { this.retreatT -= this.t; this.moveDir = -toward; if (Math.random() < .2) this.retreatT = 0; return; }
    if (dist > 4.2) {
      this.moveDir = toward;
      if (f.energy >= SPECIAL_COST && f.cd.special <= 0 && dist < 6 && Math.random() < .12 * d.aggro) this.press('special');
      else if (f.cd.heavy <= 0 && dist < 5.5 && Math.random() < .12) this.press('heavy');
      return;
    }
    if (dist > 1.6) { this.moveDir = toward; if (Math.random() < .05) this.press('jump'); return; }
    // in striking range
    this.moveDir = 0;
    const r = Math.random();
    if (r < .6 * d.aggro + .1) {
      this.press('light'); const n = Math.random();
      if (n < .75) this.queue.push({ t: .27, a: 'light' }); if (n < .5) this.queue.push({ t: .6, a: 'light' });
      if (Math.random() < .35) this.retreatT = rnd(.4, 1);
    } else if (r < .72 && f.cd.heavy <= 0) this.press('heavy');
    else if (r < .85 && f.energy >= SPECIAL_COST && f.cd.special <= 0) this.press('special');
    else if (r < .93) { this.blockT = rnd(.3, .6); }
    else if (lowHp || r < .97) this.retreatT = rnd(.5, 1.2);
    else this.press('jump');
  }
}

/* ---------------------------------------------------------------------
   10. UI / HUD
   --------------------------------------------------------------------- */
const ICONS = {
  fist: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M5.5 9.5A2.5 2.5 0 0 1 8 7h8.5A3.5 3.5 0 0 1 20 10.5V15a4.5 4.5 0 0 1-4.5 4.5H9A3.5 3.5 0 0 1 5.5 16z"/><path fill="none" stroke="rgba(0,0,0,.45)" stroke-width="1.3" stroke-linecap="round" d="M9.3 7.2v4.3M12.6 7v4.5M15.9 7.4v4"/></svg>',
  strike: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M12 1.5l2.7 6.3 6.8.6-5.2 4.5 1.6 6.7L12 15.9 6.1 19.6l1.6-6.7L2.5 8.4l6.8-.6z"/></svg>',
  flurry: '<svg viewBox="0 0 24 24"><g fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M3 6.5h11M6 12h15M3 17.5h11"/></g><circle cx="19.5" cy="6.5" r="2" fill="currentColor"/><circle cx="19" cy="17.5" r="2" fill="currentColor"/></svg>',
  burst: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M12 .8l2.2 6 5.6-3-2.8 5.7 6 1.9-6 1.9 2.8 5.7-5.6-3-2.2 6-2.2-6-5.6 3 2.8-5.7-6-1.9 6-1.9L4.2 3.8l5.6 3z"/></svg>',
  dash: '<svg viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" d="M5 5l7 7-7 7M13 5l7 7-7 7"/></svg>',
  jump: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M12 3.5l7.5 8.5h-4.5v8h-6v-8H4.5z"/></svg>',
  guard: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M12 2l8 3v6c0 5-3.4 8.7-8 11-4.6-2.3-8-6-8-11V5z"/></svg>',
};
const ui = {
  el: {
    hp1: $('#hp1'), hp2: $('#hp2'), hp1t: $('#hp1t'), hp2t: $('#hp2t'), en1: $('#en1'), en2: $('#en2'), timer: $('#timer'), combo: $('#combo'), comboN: $('#combo-n'), comboD: $('#combo-d'),
    banner: $('#banner'), sub: $('#banner-sub'), hud: $('#hud'), touch: $('#touch'), floaters: $('#floaters'), pips1: $('#pips1'), pips2: $('#pips2'),
  },
  floaterPool: [], fk: 0, lastTimer: -1, comboHide: 0, comboOwner: null,
  init() {
    for (let i = 0; i < 14; i++) { const e = document.createElement('div'); e.className = 'floater'; this.el.floaters.appendChild(e); this.floaterPool.push({ e, t: 0, p: V3(), dur: 1 }); }
    this.btns = { heavy: $('[data-press=heavy]'), special: $('[data-press=special]'), dodge: $('[data-press=dodge]'), ult: $('[data-press=ult]') };
    this.ab = {}; document.querySelectorAll('#abil .ab').forEach((e) => { this.ab[e.dataset.slot] = { e, u: e.querySelector('u') }; });
    this.cu = { heavy: this.btns.heavy.querySelector('u'), special: this.btns.special.querySelector('u'), dodge: this.btns.dodge.querySelector('u') };
  },
  screen(id, on) { const e = $('#' + id); if (on) { e.classList.add('fade'); requestAnimationFrame(() => e.classList.add('show')); } else { e.classList.remove('show'); setTimeout(() => !e.classList.contains('show') && e.classList.remove('fade'), 380); } },
  banner(text, cls = '', sub = '', long = false) {
    const b = this.el.banner, s = this.el.sub; b.className = ''; s.className = ''; void b.offsetWidth;
    b.textContent = text; s.textContent = sub; b.className = 'go ' + cls + (long ? ' long' : ''); if (sub) s.className = 'go ' + cls;
  },
  floater(text, wp, cls = '') {
    const f = this.floaterPool[this.fk]; this.fk = (this.fk + 1) % this.floaterPool.length;
    f.e.textContent = text; f.e.className = 'floater ' + cls; f.t = 0; f.dur = 1; f.p.copy(wp);
  },
  pips() { for (const [el, w] of [[this.el.pips1, game.wins[0]], [this.el.pips2, game.wins[1]]]) { el.innerHTML = ''; for (let i = 0; i < ROUNDS_TO_WIN; i++) { const p = document.createElement('i'); p.className = 'pip' + (i < w ? ' on' : ''); el.appendChild(p); } } },
  showCombo(att, n, dmg) {
    const c = this.el.combo; this.comboOwner = att;
    c.classList.toggle('right', att.side === -1);
    if (n < 2) return;
    this.el.comboN.textContent = n; this.el.comboD.textContent = dmg + ' DAMAGE';
    c.classList.add('show'); c.classList.remove('pop'); void c.offsetWidth; c.classList.add('pop'); this.comboHide = 99;
  },
  endCombo() { this.comboHide = .9; },
  update(dt) {
    const g = game, a = g.P1, b = g.P2; if (!a || !b) return;
    for (const f of [a, b]) f.hpTrail = Math.max(f.hp, f.hpTrail - MAX_HP * .35 * dt);
    this.el.hp1.style.transform = `scaleX(${clamp(a.hp / MAX_HP, 0, 1)})`; this.el.hp1t.style.transform = `scaleX(${clamp(a.hpTrail / MAX_HP, 0, 1)})`;
    this.el.hp2.style.transform = `scaleX(${clamp(b.hp / MAX_HP, 0, 1)})`; this.el.hp2t.style.transform = `scaleX(${clamp(b.hpTrail / MAX_HP, 0, 1)})`;
    this.el.hp1.parentElement.classList.toggle('low', a.hp < MAX_HP * .25 && a.hp > 0); this.el.hp2.parentElement.classList.toggle('low', b.hp < MAX_HP * .25 && b.hp > 0);
    this.el.en1.style.transform = `scaleX(${a.energy / 100})`; this.el.en2.style.transform = `scaleX(${b.energy / 100})`;
    this.el.en1.parentElement.classList.toggle('full', a.energy >= 100); this.el.en2.parentElement.classList.toggle('full', b.energy >= 100);
    const tm = Math.ceil(g.timer); if (tm !== this.lastTimer) { this.lastTimer = tm; this.el.timer.textContent = tm; this.el.timer.classList.toggle('low', tm <= 10); }
    // ability cooldown overlays
    const set = (u, v) => u.style.setProperty('--cd', (clamp(v, 0, 1) * 100).toFixed(0) + '%');
    set(this.cu.heavy, a.cd.heavy / CD.heavy); set(this.cu.special, a.cd.special / CD.special); set(this.cu.dodge, a.cd.dodge / CD.dodge);
    this.btns.special.classList.toggle('off', a.energy < SPECIAL_COST); this.btns.ult.classList.toggle('ready', a.energy >= 100);
    this.btns.ult.style.setProperty('--en', a.energy.toFixed(0) + '%');
    this.btns.heavy.classList.toggle('ready', a.cd.heavy <= 0); this.btns.special.classList.toggle('ready', a.energy >= SPECIAL_COST && a.cd.special <= 0);
    const A = this.ab; // desktop ability bar
    if (A.heavy) {
      set(A.heavy.u, a.cd.heavy / CD.heavy); set(A.special.u, a.cd.special / CD.special); set(A.dodge.u, a.cd.dodge / CD.dodge);
      A.heavy.e.classList.toggle('ready', a.cd.heavy <= 0); A.special.e.classList.toggle('off', a.energy < SPECIAL_COST); A.special.e.classList.toggle('ready', a.energy >= SPECIAL_COST && a.cd.special <= 0);
      A.ult.e.classList.toggle('ready', a.energy >= 100); A.ult.e.style.setProperty('--en', a.energy.toFixed(0) + '%');
      A.light.e.classList.toggle('on', a.state === 'attack' && a.moveName && a.moveName.startsWith('light'));
    }
    // combo auto-hide
    if (this.comboHide > 0 && this.comboHide < 90) { this.comboHide -= dt; if (this.comboHide <= 0) this.el.combo.classList.remove('show'); }
    // floaters
    const w = innerWidth, h = innerHeight, v = V3();
    for (const f of this.floaterPool) {
      if (f.t >= f.dur) { if (f.e.style.opacity !== '0') f.e.style.opacity = 0; continue; }
      f.t += dt; const k = f.t / f.dur; v.copy(f.p); v.y += k * 1.1; v.project(camera);
      const x = (v.x * .5 + .5) * w, y = (-v.y * .5 + .5) * h;
      f.e.style.transform = `translate(${x}px,${y}px) translate(-50%,-50%) scale(${k < .12 ? .5 + k * 4 : 1})`; f.e.style.opacity = k > .7 ? (1 - k) / .3 : 1;
    }
  },
};

/* ---------------------------------------------------------------------
   11. GAME DIRECTOR  (rounds, combat resolution, ultimate sequence, camera)
   --------------------------------------------------------------------- */
// the CPU always fights as a different character than the player
const cpuIndex = () => (game.charIdx + 1) % CHARACTERS.length;
const camState = { cine: null, lookAt: V3(0, 1, 0), pos: V3(0, 1.8, 9), fov: 32, orbit: 0 };
const game = {
  state: 'loading', timeScale: 1, hitStop: 0, timer: ROUND_TIME, round: 1, wins: [0, 0], difficulty: 'normal',
  P1: null, P2: null, brain: null, ult: null, ultFx: null, endT: 0, slowT: 0, stats: { maxCombo: 0, dmg: 0, time: 0 }, sayT: 0, charIdx: 0, floatText: null,

  say(t) { if (clockT - this.sayT < .8) return; this.sayT = clockT; ui.floater(t, V3(this.P1.x, 2.4, this.P1.z), 'blk'); },
  /* ---- scripted move events (cinematic Serious Punch) ---- */
  moveEvent(f, e) {
    const foe = f.foe;
    if (e === 'spStart') {
      this.timeScale = .5; this.slowT = 0; f.charge = true; cssFx.bars(true); cssFx.vignette(true); sfx.charge();
      camState.cine = { kind: 'spWind', att: f, vic: foe, age: 0 };
      ui.banner(f.def.kit.heavy, 'ult', '', false);
      fx.crack(f.x, f.z, 2.8); rings.spawn(V3(f.x, .05, f.z), true, .3, 2.6, .55, f.def.fx.main, .7); fx.addShake(.12);
    } else if (e === 'spRelease') {
      this.timeScale = 1; this.slowT = 0; f.charge = false; cssFx.speed(true); cssFx.flash(.35, 140); sfx.play('wave');
      camState.cine = { kind: 'spSwing', att: f, vic: foe, age: 0 }; fx.dust(f.x, .1, f.z, 8, 3, .8, 1); fx.addShake(.25); fx.fovKick = 4;
    } else if (e === 'spEnd') { this.cineReset(); }
    // ---- Goku: Kamehameha ----
    else if (e === 'kameStart') {
      this.timeScale = .5; this.slowT = 0; f.charge = true; cssFx.bars(true); cssFx.vignette(true); sfx.charge();
      camState.cine = { kind: 'spWind', att: f, vic: foe, age: 0 };
      ui.banner(f.def.kit.heavy, 'ult', f.def.kit.heavyJp, false);
      fx.crack(f.x, f.z, 3); rings.spawn(V3(f.x, .05, f.z), true, .3, 2.8, .6, f.def.fx.ring, .7); fx.addShake(.12);
    } else if (e === 'kameFire') {
      this.timeScale = 1; this.slowT = 0; f.charge = false; f.ballK = 0; cssFx.speed(true); cssFx.flash(.4, 160); sfx.play('wave'); sfx.play('hitH');
      camState.cine = { kind: 'spSwing', att: f, vic: foe, age: 0 }; fx.dust(f.x, .1, f.z, 8, 3, .8, 1); fx.addShake(.3); fx.fovKick = 4;
    } else if (e === 'kameEnd') { this.cineReset(); }
  },
  spImpact(att, vic, p, dir) {
    fx.hitStop(.24); this.timeScale = .22; this.slowT = .55; cssFx.speed(false); cssFx.invert(110); cssFx.flash(1, 480);
    camState.cine = { kind: 'spImpact', att, vic, ttl: 1.05, age: 0 };
    rings.spawn(p, false, .5, 9, .6, att.def.fx.hit, 1); rings.spawn(p, false, .3, 5, .45, 0xffffff, 1);
    rings.spawn(V3(vic.x, .05, vic.z), true, .5, 10, .8, att.def.fx.ring, .9);
    fx.crack(vic.x, vic.z, 6.5); fx.debrisBurst(vic.x, vic.z, 46, 9); fx.dust(vic.x, .2, vic.z, 24, 6, 2.4, 1.5);
    for (let i = 0; i < 40; i++) { const an = rnd(0, 6.28), sp = rnd(5, 14); glowP.emit(p.x, p.y, p.z, Math.cos(an) * sp, Math.sin(an) * sp, rnd(-3, 3), rnd(.3, .7), .22, .02, ...att.def.fx.glow, 5, 1.5); }
    sfx.play('boom'); sfx.play('flash'); fx.addShake(1.1); fx.fovKick = 7; fx.zoom = 1.3; skyMat.uniforms.flash.value = .8;
  },
  cineReset() {
    if (!this.ult) { this.timeScale = 1; this.slowT = 0; cssFx.bars(false); cssFx.vignette(false); cssFx.speed(false); if (camState.cine && camState.cine.kind !== 'ko') camState.cine = null; }
  },
  canUlt(a, v) { return !['dead', 'ult', 'ultVictim', 'launched', 'down', 'getup', 'win'].includes(v.state) && Math.abs(a.x - v.x) < 14 && this.state === 'fight'; },

  /* ---- hit resolution ---- */
  tryHit(att, vic, h, move) {
    if (h.shot) { this.fireShot(att, h); return false; }
    if (h.beam) { this.fireBeam(att, h); return false; }
    const dx = (vic.x - att.x) * att.facing, dz = Math.abs(vic.z - att.z), dy = Math.abs(vic.y - att.y);
    const inRange = dx > -.4 && dx < h.reach && dz < .85 && dy < 1.7;
    if (h.wave) this.spawnWave(att, inRange && vic.invuln <= 0 && !['launched', 'down', 'getup', 'dead'].includes(vic.state) ? vic : null);
    if (!inRange) return false;
    if (vic.state === 'dodge' || (vic.invuln > 0 && vic.state !== 'idle')) {
      if (clockT - vic.lastDodgeFx > .5) { vic.lastDodgeFx = clockT; ui.floater('DODGE!', V3(vic.x, 2.2, vic.z), 'blk'); vic.energy = Math.min(100, vic.energy + 8); }
      return false;
    }
    if (['launched', 'down', 'getup', 'dead', 'ult', 'ultVictim'].includes(vic.state) || vic.invuln > .001) return false;
    return this.applyHit(att, vic, h);
  },
  applyHit(att, vic, h, o = {}) {
    const dir = att.facing;
    const blocked = !o.unblockable && vic.state === 'block' && vic.facing === -dir && !h.unblockable;
    const diff = att.isCPU ? DIFFICULTY[this.difficulty].dmg : 1;
    // combo bookkeeping
    if (att.comboTarget === vic && clockT - att.lastHit < 1.1 && !blocked) att.combo++; else if (!blocked) att.combo = 1;
    if (!blocked) { att.comboTarget = vic; att.lastHit = clockT; }
    const scale = o.noScale ? 1 : Math.max(.45, 1 - .07 * (att.combo - 1));
    let dmg = h.dmg * diff * scale;
    const p = V3(vic.x - dir * .15, vic.y + 1.15 + rnd(-.15, .2), vic.z + .45);
    if (blocked) {
      dmg *= h.heavy ? .3 : .08; vic.hp = Math.max(1, vic.hp - dmg);
      vic.blockStun = h.heavy ? .32 : .16; vic.setState('blockstun'); vic.vx = dir * (h.heavy ? 6 : 2.4);
      fx.impact(p, 1, dir, 0x9fe8ff); rings.spawn(p, false, .3, 1.5, .25, 0x6fb8ff, .9); sfx.play('block'); fx.addShake(.08); fx.hitStop(.04);
      ui.floater(Math.round(dmg), V3(p.x, p.y + .4, p.z), 'blk'); att.energy = Math.min(100, att.energy + 2); vic.energy = Math.min(100, vic.energy + 3);
      return true;
    }
    const armored = vic.armorT > 0 && !h.heavy && vic.hp - dmg * .5 > 0; if (armored) dmg *= .5;
    dmg = Math.round(dmg); vic.hp = Math.max(0, vic.hp - dmg);
    att.energy = Math.min(100, att.energy + (h.en || 4)); vic.energy = Math.min(100, vic.energy + dmg * .045 + 1);
    if (att === this.P1) { this.stats.dmg += dmg; this.stats.maxCombo = Math.max(this.stats.maxCombo, att.combo); }
    ui.showCombo(att, att.combo, att.combo > 1 ? Math.round((att.comboDmg = (att.combo > 1 ? (att.comboDmg || 0) : 0) + dmg)) : (att.comboDmg = dmg));
    ui.floater(dmg, V3(p.x, p.y + .5, p.z), h.pow >= 3 ? 'crit' : '');
    const pow = h.pow || 1;
    fx.impact(p, pow, dir, pow >= 3 ? 0xfff0b0 : 0xffe9a0);
    sfx.play(pow >= 2 ? 'hitH' : 'hitL');
    fx.addShake(.05 + pow * .09); fx.hitStop(h.rapid ? .03 : .04 + pow * .035);
    if (h.nudge) fx.zoom = Math.max(fx.zoom, h.nudge);
    if (pow >= 3) { fx.zoom = Math.max(fx.zoom, .9); fx.fovKick = 3; cssFx.flash(.35, 160); }
    if (h.cam != null && !this.ult) camState.cine = h.cam === 'fin' ? { kind: 'fin', att, vic, ttl: h.heavy ? .7 : .42, age: 0 } : { kind: 'bar', j: h.cam, att, vic, ttl: .45, age: 0 };
    if (h.cam === 'fin' && h.heavy) { this.slowT = .45; this.timeScale = .3; fx.hitStop(.12); }
    if (h.cin === 'spHit') this.spImpact(att, vic, p, dir);
    // reaction
    const forceLaunch = h.launch || !vic.grounded || att.combo >= 7 || vic.hp <= 0;
    if (armored) { vic.flinch = 1; vic.vx = dir * 1.2; }
    else if (forceLaunch) { vic.launch(dir * (h.kb || 6), h.lift || (vic.grounded ? 0 : 2)); if (pow >= 3) { fx.rings = null; rings.spawn(V3(vic.x, .05, vic.z), true, .5, 4, .45, 0xfff0c0, .8); fx.dust(vic.x, .15, vic.z, 12, 3, 1, 1.1); } }
    else vic.stun(h.stun || .35, h.push || 1, dir);
    if (vic.hp <= 0 && this.state === 'fight') this.onKO(att, vic);
    return true;
  },
  spawnWave(att, skip) {
    const dir = att.facing; const x = att.x + dir * 1.3, y = 1.15, z = att.z + .1;
    const w = fx.wave(x + dir * 2.2, y, z + .2, dir, 5.5, 2.4, .6);
    this.waves = this.waves || []; this.waves.push({ x, y, z, dir, v: 17, life: .75, att, skip, vis: w, hit: false });
    rings.spawn(V3(x, y, z + .3), false, .3, 2.6, .3, 0xfff2c0, .8); fx.dust(x, .1, z, 8, 3, .8, 1); fx.addShake(.2); sfx.play('wave');
    cssFx.flash(.18, 120);
  },
  updateWaves(dt) {
    if (!this.waves || !this.waves.length) return;
    for (let i = this.waves.length - 1; i >= 0; i--) {
      const w = this.waves[i]; w.life -= dt; w.x += w.dir * w.v * dt;
      if (w.vis.life > 0) w.vis.m.position.set(w.x + w.dir * 2.2, w.y, w.z + .2);
      for (let k = 0; k < 2; k++) glowP.emit(w.x + w.dir * rnd(0, 2.5), rnd(.1, 2.3), w.z + rnd(-.4, .4), -w.dir * rnd(2, 5), rnd(-.5, 1), 0, rnd(.2, .4), .22, .02, 1, .92, .6, 0, 1);
      if (Math.random() < .5) fx.dust(w.x - w.dir * .5, .1, w.z, 1, 1, .3, .6);
      const foe = w.att.foe;
      if (!w.hit && foe !== w.skip && Math.abs(foe.x - w.x) < 1.0 && Math.abs(foe.z - w.z) < .9 && foe.y < 2.0 && this.state === 'fight') {
        w.hit = true; w.att.facing = w.dir;
        if (!['launched', 'down', 'getup', 'dead', 'ult', 'ultVictim'].includes(foe.state) && foe.invuln <= 0) this.applyHit(w.att, foe, { dmg: 70, pow: 2, stun: .5, push: 3, reach: 99, en: 4, heavy: true }); else if (foe.state === 'dodge') ui.floater('DODGE!', V3(foe.x, 2.2, foe.z), 'blk');
      }
      if (w.life <= 0 || Math.abs(w.x) > ARENA_X + 6) this.waves.splice(i, 1);
    }
  },

  /* ---- ki projectiles ---- */
  handOrigin(att) { // the hand that is furthest forward = where a blast leaves from
    att.holder.updateMatrixWorld(true); let best = null, bf = -1e9;
    for (const n of ['mixamorigRightHand', 'mixamorigLeftHand']) { const b = att.bones[n]; if (!b) continue; const p = V3().setFromMatrixPosition(b.matrixWorld), f = (p.x - att.x) * att.facing; if (f > bf) { bf = f; best = p; } }
    return best || V3(att.x + att.facing * .8, 1.3, att.z);
  },
  fireShot(att, h) {
    const dir = att.facing, o = this.handOrigin(att), it = kiShots.items[kiShots.k]; kiShots.k = (kiShots.k + 1) % kiShots.items.length;
    const big = !!h.big, col = att.def.fx;
    it.o.material.color.set(col.main); it.i.material.color.set(0xffffff); it.on = true; it.o.visible = it.i.visible = true;
    this.shots = this.shots || []; this.shots = this.shots.filter((s) => s.it !== it);
    this.shots.push({ it, x: o.x + dir * .25, y: clamp(o.y, .9, 1.75), z: att.z, dir, v: big ? 21 : 27, life: 1.3, att, h, big, hit: false, skip: null });
    flashes.spawn(V3(o.x + dir * .2, o.y, o.z + .1), big ? 1 : .4, big ? 3.4 : 1.5, big ? .22 : .12, col.main, .95); sfx.play(big ? 'wave' : 'swing');
    if (big) { fx.addShake(.25); cssFx.flash(.25, 140); fx.dust(att.x, .1, att.z, 6, 2.5, .8, .9); }
  },
  updateShots(dt) {
    if (!this.shots || !this.shots.length) return;
    for (let i = this.shots.length - 1; i >= 0; i--) {
      const s = this.shots[i], it = s.it, col = s.att.def.fx; s.life -= dt; s.x += s.dir * s.v * dt;
      const sz = s.big ? 2.0 : .75, pulse = 1 + Math.sin(clockT * 50 + i) * .1;
      it.o.position.set(s.x, s.y, s.z + .15); it.i.position.copy(it.o.position); it.o.scale.setScalar(sz * pulse); it.i.scale.setScalar(sz * .5);
      for (let k = 0; k < (s.big ? 3 : 1); k++) glowP.emit(s.x - s.dir * rnd(0, .8), s.y + rnd(-.15, .15) * (s.big ? 3 : 1), s.z + rnd(-.1, .2), -s.dir * rnd(1, 3), rnd(-.4, .4), 0, rnd(.15, .3), s.big ? .5 : .25, .02, ...col.glow, 0, 1);
      let done = s.life <= 0 || Math.abs(s.x) > ARENA_X + 5;
      const foe = s.att.foe;
      if (!done && !s.hit && this.state === 'fight' && Math.abs(foe.x - s.x) < (s.big ? 1.0 : .7) && Math.abs(foe.z - s.z) < .85 && foe.y < 2.1 && ((foe.x - s.x) * s.dir > -.8)) {
        if (foe.state === 'dodge') { if (clockT - foe.lastDodgeFx > .5) { foe.lastDodgeFx = clockT; ui.floater('DODGE!', V3(foe.x, 2.2, foe.z), 'blk'); foe.energy = Math.min(100, foe.energy + 8); } }
        else if (!['launched', 'down', 'getup', 'dead', 'ult', 'ultVictim'].includes(foe.state) && foe.invuln <= 0.001) {
          s.hit = true; done = true; s.att.facing = s.dir; this.applyHit(s.att, foe, s.h);
          const p = V3(s.x, s.y, s.z + .3); rings.spawn(p, false, .2, s.big ? 3.4 : 1.4, .3, col.ring, .9); flashes.spawn(p, .6, s.big ? 4 : 2, .18, 0xffffff, .9);
        }
      }
      if (done) { it.on = false; it.o.visible = it.i.visible = false; this.shots.splice(i, 1); }
    }
  },
  /* ---- Kamehameha beam: a column of energy that grows out of the hands and stops at its target ---- */
  fireBeam(att, h) {
    const bm = kiBeams.find((b) => !b.on) || kiBeams[0], dir = att.facing, col = att.def.fx;
    att.charge = false; att.ballK = 0;
    const B = { bm, att, h, dir, x0: att.x + dir * .75, head: att.x + dir * .75, y: 1.3, z: att.z, v: 34, t: 0, hold: .45, stopped: false, hit: false, life: 1.4 };
    bm.on = true; bm.o.material.color.set(col.beam || col.main); bm.i.material.color.set(0xdff6ff); bm.head.material.color.set(col.main); bm.tail.material.color.set(col.main);
    this.beams = (this.beams || []).filter((b) => b.bm !== bm); this.beams.push(B);
    rings.spawn(V3(B.x0, B.y, B.z + .3), false, .3, 3.2, .35, col.hit, .9); fx.addShake(.35); fx.fovKick = 5; fx.dust(att.x, .1, att.z, 10, 3.5, .8, 1.1);
  },
  updateBeams(dt) {
    if (!this.beams || !this.beams.length) return;
    for (let i = this.beams.length - 1; i >= 0; i--) {
      const B = this.beams[i], bm = B.bm, att = B.att, foe = att.foe, col = att.def.fx; B.t += dt; B.life -= dt;
      B.x0 = att.x + B.dir * .75;
      if (!B.stopped) {
        B.head += B.dir * B.v * dt;
        const vuln = this.state === 'fight' || this.state === 'roundEnd';
        if (!B.hit && vuln && Math.abs(foe.z - B.z) < .9 && foe.y < 2.1 && (foe.x - B.head) * B.dir < .45 && (foe.x - B.x0) * B.dir > 0) {
          if (foe.state === 'dodge') { if (clockT - foe.lastDodgeFx > .5) { foe.lastDodgeFx = clockT; ui.floater('DODGE!', V3(foe.x, 2.2, foe.z), 'blk'); foe.energy = Math.min(100, foe.energy + 8); } }
          else if (!['launched', 'down', 'getup', 'dead', 'ult', 'ultVictim'].includes(foe.state) && foe.invuln <= 0.001) { B.hit = true; B.stopped = true; B.head = foe.x - B.dir * .2; att.facing = B.dir; this.applyHit(att, foe, B.h); }
        }
        if (Math.abs(B.head) > ARENA_X + 6) B.stopped = true;
      } else B.hold -= dt;
      const fade = B.stopped ? clamp(B.hold / .35, 0, 1) : 1;
      if (B.life <= 0 || (B.stopped && B.hold <= 0)) { bm.on = false; for (const m of [bm.o, bm.i, bm.head, bm.tail]) m.visible = false; this.beams.splice(i, 1); continue; }
      const len = Math.max(.8, Math.abs(B.head - B.x0)), cx = (B.head + B.x0) / 2, pulse = 1 + Math.sin(B.t * 55) * .07, grow = Math.min(1, B.t / .12);
      bm.o.visible = bm.i.visible = bm.head.visible = bm.tail.visible = true;
      bm.o.position.set(cx, B.y, B.z + .2); bm.o.scale.set(len * B.dir, 2.6 * pulse * grow * (.6 + .4 * fade), 1); bm.o.material.opacity = fade;
      bm.i.position.set(cx, B.y, B.z + .22); bm.i.scale.set(len * B.dir, .75 * pulse * grow * (.6 + .4 * fade), 1); bm.i.material.opacity = .85 * fade;
      bm.head.position.set(B.head, B.y, B.z + .3); bm.head.scale.setScalar(3.4 * pulse * fade); bm.head.material.opacity = fade;
      bm.tail.position.set(B.x0, B.y, B.z + .3); bm.tail.scale.setScalar(2.2 * pulse * fade); bm.tail.material.opacity = .9 * fade;
      for (let k = 0; k < 3; k++) glowP.emit(lerp(B.x0, B.head, Math.random()), B.y + rnd(-.7, .7), B.z + rnd(-.2, .3), rnd(-1, 1), rnd(-.5, .5), 0, rnd(.2, .4), .3, .02, ...col.glow, 0, 1);
      if (!B.stopped || B.hit) { fx.addShake(.05); if (Math.random() < .5) fx.dust(B.head, .1, B.z, 1, 2, .6, .7); }
      if (B.hit && Math.random() < .7) glowP.emit(B.head + rnd(-.3, .3), B.y + rnd(-1, 1), B.z + rnd(-.3, .4), rnd(-2, 2) + B.dir * 2, rnd(-1, 3), 0, rnd(.2, .4), .4, .03, 1, 1, 1, 4, 1);
    }
  },

  /* ---- rounds ---- */
  onKO(winner, loser) {
    if (this.state !== 'fight') return;
    this.state = 'roundEnd'; this.wins[winner === this.P1 ? 0 : 1]++; ui.pips();
    this.timeScale = .28; this.slowT = 1.25; this.endT = 3.1;
    ui.banner('K.O.!', '', '', true); sfx.play('ko'); cssFx.flash(.7, 400); fx.addShake(.6);
    camState.cine = { kind: 'ko', target: loser };
    ui.endCombo();
  },
  onTimeUp() {
    if (this.state !== 'fight') return;
    const a = this.P1, b = this.P2; let w = a.hp >= b.hp ? a : b, l = w === a ? b : a;
    this.state = 'roundEnd'; this.wins[w === a ? 0 : 1]++; ui.pips(); this.endT = 2.8; ui.banner('TIME UP', '', w === a ? 'YOU HAVE MORE HEALTH' : 'CPU HAS MORE HEALTH', true); sfx.play('ko');
    camState.cine = null; this.timeoutWinner = w;
  },
  winPoseT: 0,
  finishRound() {
    const [w1, w2] = this.wins;
    if (w1 >= ROUNDS_TO_WIN || w2 >= ROUNDS_TO_WIN) this.showResult(w1 >= ROUNDS_TO_WIN); else { this.round++; this.startRound(); }
  },
  startRound() {
    const a = this.P1, b = this.P2;
    a.reset(-2.6); b.reset(2.6); a.energy = b.energy = 30; a.foe = b; b.foe = a; this.timer = ROUND_TIME; this.timeScale = 1; this.waves = []; this.ult = null; this.timeoutWinner = null;
    camState.cine = null; cssFx.vignette(false); cssFx.speed(false); cssFx.bars(false);
    this.state = 'intro'; this.introT = 0; this.introStage = 0; ui.pips(); ui.el.hud.classList.add('show');
    ui.el.combo.classList.remove('show');
    ui.banner(`ROUND ${this.round}`, '', this.round === 1 && this.wins[0] + this.wins[1] === 0 ? 'FIRST TO ' + ROUNDS_TO_WIN + ' WINS' : '', false); sfx.play('round');
    camState.snap = true;
  },
  showResult(win) {
    this.state = 'result'; ui.el.hud.classList.remove('show'); ui.el.touch.classList.remove('on');
    $('#res-title').textContent = win ? 'VICTORY' : 'DEFEAT'; $('#res-title').classList.toggle('lose', !win);
    $('#res-sub').textContent = win ? CHARACTERS[this.charIdx].lines.win : CHARACTERS[this.charIdx].lines.lose;
    $('#res-stats').innerHTML = `<div>MAX COMBO<b>${this.stats.maxCombo}</b></div><div>DAMAGE<b>${this.stats.dmg}</b></div><div>ROUNDS<b>${this.wins[0]}–${this.wins[1]}</b></div>`;
    ui.screen('result', true);
  },
  newMatch() {
    this.wins = [0, 0]; this.round = 1; this.stats = { maxCombo: 0, dmg: 0, time: 0 };
    if (this.P2) this.P2.dispose(); if (this.P1) this.P1.dispose();
    this.cpuIdx = cpuIndex();
    this.P1 = new Fighter(loadedAssets[CHARACTERS[this.charIdx].id], 1, false); this.P2 = new Fighter(loadedAssets[CHARACTERS[this.cpuIdx].id], -1, true); this.P1.foe = this.P2; this.P2.foe = this.P1;
    this.brain = new Brain(this.P2, this.difficulty);
  },

  /* ---- ultimate: "Serious Series" ---- */
  startUltimate(a, v) { return a.def.moves === 'goku' ? this.startSpiritBomb(a, v) : this.startUltimateSaitama(a, v); },
  startUltimateSaitama(a, v) {
    a.energy = 0; a.setState('ult'); v.setState('ultVictim'); a.vx = v.vx = 0; a.move = null; v.move = null;
    a.facing = sgn(v.x - a.x) || 1; v.facing = -a.facing; v.z = a.z; v.y = 0; v.floatTarget = 0; a.invuln = 99;
    const f = a.facing;
    const U = { a, v, t: 0, ev: [], f };
    const ev = (t, fn) => U.ev.push({ t, fn, done: false });
    const cx = () => (a.x + v.x) / 2;
    ev(0, () => {
      a.play(CLIPS.overhand, { loop: false, speed: 0, time: .22, fade: .25 }); v.play(CLIPS.idle, { speed: .15, fade: .2 });
      ui.banner(a.def.kit.ult, 'ult', a.def.kit.ultJp, true); cssFx.vignette(true); cssFx.bars(true); a.charge = true; sfx.charge(); this.timeScale = 1;
      a.curO = { S: [.2, -.25, 0], S1: [.26, -.45, 0], H: [.12, -.2, 0], Hd: [.14, .1, 0] };
      camState.cine = { kind: 'charge' }; fx.crack(a.x, a.z, 3.2);
    });
    ev(.45, () => { fx.crack(a.x, a.z, 4.6); fx.debrisBurst(a.x, a.z, 14, 5); rings.spawn(V3(a.x, .05, a.z), true, .4, 3.6, .6, 0xfff0b0, .7); });
    ev(.95, () => {
      a.charge = false; cssFx.speed(true); sfx.play('dodge'); cssFx.flash(.5, 200);
      a.dash = { x0: a.x, x1: v.x - f * 1.2, t: 0, d: .13 }; a.play(CLIPS.run, { speed: 2, fade: .03 });
      camState.cine = { kind: 'dash' }; fx.addShake(.3);
    });
    for (let i = 0; i < 6; i++) {
      const T = 1.13 + i * .165;
      const UC = [CLIPS.jab, CLIPS.cross, CLIPS.hook, CLIPS.cross, CLIPS.jab, CLIPS.hook][i], side = i % 2 ? -1 : 1;
      ev(T, () => {
        a.curO = { S: [.06, side * .2, 0], S1: [.12 + i * .02, side * .4, 0], S2: [0, side * .2, 0], H: [0, side * .15, 0], Hd: [.04, -side * .12, 0] };
        a.play(UC, { loop: false, speed: UC === CLIPS.hook ? 2.6 : 3.0, time: UC === CLIPS.hook ? .02 : (UC === CLIPS.jab ? .06 : .12), fade: .02, restart: true }); sfx.play('swing');
      });
      ev(T + .05, () => {
        const p = V3(v.x - f * .1, v.y + 1.1 + rnd(-.2, .25), v.z + .5);
        const dmg = 38 + i * 2; v.hp = Math.max(1, v.hp - dmg); this.stats.dmg += a === this.P1 ? dmg : 0;
        v.floatTarget = .2 * (i + 1);
        v.play(CLIPS.knock, { loop: false, speed: 0, time: .16 + (i % 2) * .08, fade: .02, restart: i < 2 });
        fx.impact(p, 2, f); fx.addShake(.4); fx.hitStop(.04); sfx.play('hitH'); ui.floater(dmg, V3(p.x, p.y + .5, p.z));
        a.combo = i + 1; ui.showCombo(a, a.combo, (i + 1) * 40);
        flashes.spawn(V3(p.x, p.y, p.z + .2), 1.2, 4.5, .18, 0xffffff, .9);
        camState.cine = { kind: 'barrage', j: i };
        if (i === 2) cssFx.speed(false);
      });
    }
    ev(2.2, () => {
      a.play(CLIPS.overhand, { loop: false, speed: 1, time: 0, fade: .08, restart: true }); this.timeScale = .45; cssFx.vignette(true);
      camState.cine = { kind: 'face', att: a, vic: v, age: 0 }; glowP.emit(a.x, 1.3, a.z + .3, 0, 0, 0, .6, 3, .1, 1, .9, .5, 0, 0);
      a.curO = { S: [.26, -.4, 0], S1: [.34, -.72, 0], S2: [.08, -.3, 0], H: [.2, -.34, 0], Hd: [.18, .15, 0] };
    });
    ev(2.38, () => { camState.cine = { kind: 'windup' }; });
    ev(2.2 + .4, () => {
      // THE PUNCH
      this.timeScale = .2; this.hitStop = .14; const px = v.x, pz = v.z;
      a.curO = { S: [.05, .45, 0], S1: [.12, .9, 0], S2: [0, .3, 0], H: [.04, .4, 0], Hd: [-.06, -.2, 0] };
      ui.banner(a.def.kit.heavy, 'ult', a.def.kit.heavyJp, true);
      const dmg = 300; v.hp = Math.max(0, v.hp - dmg); this.stats.dmg += a === this.P1 ? dmg : 0;
      v.floatTarget = 0; v.setState('launched'); v.vx = f * 30; v.y = Math.max(v.y, .4); v.vy = 3; v.invuln = 0;
      v.play(CLIPS.knock, { loop: false, speed: .9, fade: .03, restart: true });
      const p = V3(px - f * .2, 1.2, pz + .5);
      fx.impact(p, 3, f, 0xffffff); flashes.spawn(p, 3, 16, .5, 0xffffff, 1); rings.spawn(p, false, .5, 9, .6, 0xfff2c0, 1); rings.spawn(p, false, .3, 5, .45, 0xffffff, 1);
      rings.spawn(V3(px, .05, pz), true, .5, 12, .8, 0xffe9a0, .9); rings.spawn(V3(px, .05, pz), true, .3, 7, .6, 0xffffff, .9);
      fx.crack(px, pz, 8); fx.crack(px - f * 1.5, pz, 6); fx.debrisBurst(px, pz, 80, 11); fx.dust(px, .2, pz, 40, 7, 3, 1.6);
      for (let i = 0; i < 60; i++) { const an = rnd(0, 6.28), sp = rnd(5, 16); glowP.emit(p.x, p.y, p.z, Math.cos(an) * sp, Math.sin(an) * sp, rnd(-3, 3), rnd(.3, .8), .25, .02, 1, .95, .7, 5, 1.5); }
      const wv = fx.wave(px + f * 5, 1.3, pz + .3, f, 14, 5, .5); this.ultWave = { vis: wv, dir: f };
      sfx.play('boom'); sfx.play('flash'); cssFx.invert(110); cssFx.flash(1, 600); fx.addShake(1.4); fx.fovKick = 8; fx.zoom = 1.5; skyMat.uniforms.flash.value = 1;
      ui.floater(dmg, V3(px, 2.6, pz), 'crit'); a.combo = 7; ui.showCombo(a, 7, 300 + 40 * 6); cssFx.speed(false);
      camState.cine = { kind: 'impact' };
    });
    ev(2.75, () => { this.timeScale = 1; });
    ev(3.2, () => { camState.cine = { kind: 'crane', att: a, vic: v, age: 0 }; a.curO = null; });
    ev(4.5, () => {
      a.invuln = 0; a.combo = 0; this.ult = null; a.curO = null; if (a.state === 'ult') { a.setState('idle'); a.play(CLIPS.idle, { fade: .2 }); }
      cssFx.vignette(false); cssFx.speed(false); cssFx.bars(false); camState.cine = null; ui.endCombo();
      if (v.hp <= 0) this.onKO(a, v);
    });
    this.ult = U;
  },
  /* ---- Goku's ultimate: "Spirit Bomb" – raise both arms, gather a giant sphere of energy, hurl it ---- */
  startSpiritBomb(a, v) {
    a.energy = 0; a.setState('ult'); v.setState('ultVictim'); a.vx = v.vx = 0; a.move = null; v.move = null;
    a.facing = sgn(v.x - a.x) || 1; v.facing = -a.facing; v.z = a.z; v.y = 0; v.floatTarget = 0; a.invuln = 99;
    const f = a.facing, col = a.def.fx, U = { a, v, t: 0, ev: [], f };
    const ev = (t, fn) => U.ev.push({ t, fn, done: false });
    const B = this.bomb = { x: a.x, y: 3.2, z: a.z, r: 0, state: 'gather', t: 0, from: V3(), to: V3(), T: 1.0 };
    const UP = { RUA: [-.1, 1, .02], RFA: [-.04, 1, 0], LUA: [.1, 1, .02], LFA: [.04, 1, 0] };
    const THROW = { RUA: [.12, -.35, .93], RFA: [.1, -.3, .95], LUA: [-.12, -.35, .93], LFA: [-.1, -.3, .95] };
    ev(0, () => {
      a.play(CLIPS.jab, { loop: false, speed: 0, time: 0, fade: .25 }); v.play(CLIPS.idle, { speed: .15, fade: .2 });
      ui.banner(a.def.kit.ult, 'ult', a.def.kit.ultJp, true); cssFx.vignette(true); cssFx.bars(true); a.charge = true; sfx.charge(); this.timeScale = 1;
      a.curA = UP; a.curO = { S: [-.1, 0, 0], S1: [-.14, 0, 0], S2: [-.08, 0, 0], H: [0, 0, 0], Hd: [-.32, 0, 0] };
      camState.cine = { kind: 'bomb', att: a, vic: v, age: 0 }; fx.crack(a.x, a.z, 3.4);
    });
    for (const [t, r] of [[.75, 4.2], [1.5, 5.2], [2.25, 6.2]]) ev(t, () => { sfx.charge(); fx.crack(a.x + rnd(-.8, .8), a.z, r); fx.debrisBurst(a.x, a.z, 10, 4); rings.spawn(V3(a.x, .05, a.z), true, .4, r, .7, col.ring, .7); fx.addShake(.2); cssFx.flash(.18, 160); skyMat.uniforms.flash.value = .35; });
    ev(2.95, () => { // THROW
      a.charge = false; a.curA = THROW; a.curO = { S: [.14, .25, 0], S1: [.26, .5, 0], S2: [.05, .2, 0], H: [.06, .3, 0], Hd: [.1, -.1, 0] };
      a.play(CLIPS.overhand, { loop: false, speed: 1.4, time: .12, fade: .05, restart: true }); sfx.play('wave'); sfx.play('hitH'); cssFx.flash(.6, 220); cssFx.speed(true);
      B.state = 'fly'; B.t = 0; B.from.set(B.x, B.y, B.z); B.to.set(v.x - f * .2, 1.25, v.z); this.timeScale = .6; camState.cine = { kind: 'bombFly', att: a, vic: v, age: 0 };
    });
    ev(3.95, () => { // IMPACT
      B.state = 'gone'; this.timeScale = .2; this.hitStop = .16; const px = v.x, pz = v.z; a.curA = null; a.curO = null;
      const dmg = 320; v.hp = Math.max(0, v.hp - dmg); this.stats.dmg += a === this.P1 ? dmg : 0;
      v.floatTarget = 0; v.setState('launched'); v.vx = f * 26; v.y = Math.max(v.y, .4); v.vy = 6; v.invuln = 0; v.play(CLIPS.knock, { loop: false, speed: .8, fade: .03, restart: true });
      const p = V3(px - f * .1, 1.25, pz + .5);
      fx.impact(p, 3, f, col.hit); flashes.spawn(p, 4, 24, .7, 0xffffff, 1); flashes.spawn(p, 2.5, 14, .9, col.main, .9);
      for (const [r0, r1, l, c] of [[.5, 11, .7, col.hit], [.3, 6, .5, 0xffffff], [.6, 15, 1.0, col.ring]]) { rings.spawn(p, false, r0, r1, l, c, 1); rings.spawn(V3(px, .05, pz), true, r0, r1 * 1.1, l, c, .9); }
      fx.crack(px, pz, 9); fx.crack(px - f * 1.8, pz, 7); fx.crack(px + f * 1.8, pz, 7); fx.debrisBurst(px, pz, 90, 12); fx.dust(px, .2, pz, 44, 8, 3.4, 1.8);
      for (let i = 0; i < 80; i++) { const an = rnd(0, 6.28), sp = rnd(5, 18); glowP.emit(p.x, p.y, p.z, Math.cos(an) * sp, Math.sin(an) * sp, rnd(-3, 3), rnd(.3, .9), .28, .02, ...col.glow, 5, 1.5); }
      const wv = fx.wave(px + f * 5, 1.4, pz + .3, f, 15, 5.5, .55, col.main); this.ultWave = { vis: wv, dir: f };
      sfx.play('boom'); sfx.play('flash'); cssFx.invert(110); cssFx.flash(1, 700); fx.addShake(1.5); fx.fovKick = 9; fx.zoom = 1.6; skyMat.uniforms.flash.value = 1; cssFx.speed(false);
      ui.floater(dmg, V3(px, 2.6, pz), 'crit'); a.combo = 7; ui.showCombo(a, 7, dmg + 120);
      camState.cine = { kind: 'impact' };
    });
    ev(4.55, () => { this.timeScale = 1; });
    ev(5.0, () => { camState.cine = { kind: 'crane', att: a, vic: v, age: 0 }; a.play(CLIPS.idle, { fade: .3 }); });
    ev(6.1, () => {
      a.invuln = 0; a.combo = 0; this.ult = null; this.bomb = null; a.curO = null; a.curA = null; if (a.state === 'ult') { a.setState('idle'); a.play(CLIPS.idle, { fade: .2 }); }
      cssFx.vignette(false); cssFx.speed(false); cssFx.bars(false); camState.cine = null; ui.endCombo();
      if (v.hp <= 0) this.onKO(a, v);
    });
    this.ult = U;
  },
  updateBomb(dt) {
    const B = this.bomb, vis = bombVis; if (!B || !this.ult) { for (const m of [vis.o, vis.i, vis.halo]) m.visible = false; return; }
    const a = this.ult.a, col = a.def.fx; B.t += dt;
    if (B.state === 'gather') {
      const k = clamp(this.ult.t / 2.9, 0, 1), e = 1 - Math.pow(1 - k, 2); B.r = .15 + 3.1 * e; B.x = a.x; B.y = 2.55 + B.r * .55; B.z = a.z;
      for (let i = 0; i < 6; i++) { const an = rnd(0, 6.28), d = rnd(5, 11), y = B.y + rnd(-4, 5); glowP.emit(B.x + Math.cos(an) * d, Math.max(.2, y), B.z + rnd(-1.5, 1.5), 0, 0, 0, .55, .22, .05, ...col.glow, 0, 0); const q = glowP; const k3 = (q.i - 1 + q.max) % q.max * 3; const dx = B.x - q.pos[k3], dy = B.y - q.pos[k3 + 1], dz = B.z - q.pos[k3 + 2]; q.vel[k3] = dx / .55; q.vel[k3 + 1] = dy / .55; q.vel[k3 + 2] = dz / .55; }
      if (Math.random() < .5) fx.addShake(.03 + k * .05);
    } else if (B.state === 'fly') {
      const k = clamp(B.t / B.T, 0, 1), e = Math.pow(k, 1.5); B.x = lerp(B.from.x, B.to.x, e); B.y = lerp(B.from.y, B.to.y, e); B.z = lerp(B.from.z, B.to.z, e);
      for (let i = 0; i < 6; i++) glowP.emit(B.x - a.facing * rnd(0, 3), B.y + rnd(-1.5, 1.5), B.z + rnd(-.6, .6), -a.facing * rnd(2, 7), rnd(-1, 1), 0, rnd(.2, .45), .6, .05, ...col.glow, 0, 1);
      fx.addShake(.08);
    }
    const on = B.state !== 'gone', pulse = 1 + Math.sin(clockT * 18) * .05;
    for (const m of [vis.o, vis.i, vis.halo]) { m.visible = on; m.position.set(B.x, B.y, B.z + .3); }
    vis.o.material.color.set(col.main); vis.halo.material.color.set(col.ring);
    vis.o.scale.setScalar(B.r * 2.3 * pulse); vis.i.scale.setScalar(B.r * 1.25 * pulse); vis.halo.scale.setScalar(B.r * 4.6 * pulse);
  },
  updateUlt(dt) {
    this.updateBomb(dt);
    const U = this.ult; if (!U) return; U.t += dt;
    for (const e of U.ev) if (!e.done && U.t >= e.t) { e.done = true; e.fn(); if (!this.ult) break; }
    if (skyMat.uniforms.flash.value > 0) skyMat.uniforms.flash.value = Math.max(0, skyMat.uniforms.flash.value - dt * 1.5);
  },

  /* ---- camera ---- */
  updateCamera(dt, real) {
    const a = this.P1, b = this.P2, c = camera;
    let tp, tl, tf = 32;
    if (camState.cine && camState.cine.ttl != null) { camState.cine.ttl -= real; if (camState.cine.ttl <= 0) camState.cine = null; }
    if (camState.cine) camState.cine.age = (camState.cine.age || 0) + real;
    const cine = camState.cine; let roll = 0;
    const aspect = c.aspect;
    if (this.state === 'select') {
      camState.orbit += real * .22; const o = Math.sin(camState.orbit) * .5;
      tp = V3(-.1 + Math.sin(o) * 1.4, 1.3 + Math.sin(camState.orbit * .7) * .08, 6.4); tl = V3(.28, 1.0, 0); tf = 30;
      if (selStage) { selStage.rotation.y += real * .6; selStage.children[0].material.opacity = .6 + Math.sin(clockT * 3) * .25; }
    } else if (a && b) {
      const spread = Math.abs(a.x - b.x), mid = (a.x + b.x) / 2, mz = (a.z + b.z) / 2;
      const tanH = Math.tan(THREE.MathUtils.degToRad(tf) / 2);
      const hy = Math.max(a.y, b.y);
      const tOn = ui.el.touch.classList.contains('on');
      let dist = Math.max((spread + 6.4) / (2 * tanH * aspect), (tOn ? 7.0 : 6.3) + hy * .35);
      dist = Math.min(dist, 24);
      tp = V3(mid + Math.sin(clockT * .25) * .35, 1.55 + hy * .22 + dist * .012, mz + dist - fx.zoom * 1.3);
      tl = V3(mid, (tOn ? .5 : 1.0) + hy * .3, mz);
      if (cine) {
        const A = cine.att || (this.ult ? this.ult.a : a), V = cine.vic || (this.ult ? this.ult.v : b), f = cine.att ? cine.att.facing : (this.ult ? this.ult.f : 1), age = cine.age || 0;
        switch (cine.kind) {
          // --- Serious Punch: slow push-in on the fighter, side dolly on the release, low dutch angle on the impact ---
          case 'spWind': tp = V3(A.x + f * (2.4 - age * .45), 1.25, A.z + 5.0 - age * .55); tl = V3(A.x - f * .05, 1.2, A.z); tf = 27 - age * 2.5; roll = -f * .03; break;
          case 'spSwing': tp = V3(A.x - f * 2.2, 1.0, A.z + 4.3); tl = V3(A.x + f * 2.4, 1.2, A.z); tf = 31; roll = f * .02; break;
          case 'spImpact': tp = V3(V.x - f * 2.4 + age * f * .5, .8 + age * .35, V.z + 3.0 + age * .5); tl = V3(V.x + f * .6, 1.2, V.z); tf = 23 + age * 3; roll = f * .07; break;
          // --- punch finishers + barrage tracking ---
          case 'fin': tp = V3(V.x - f * 2.6, 1.15, V.z + 3.7); tl = V3(V.x + f * .4, 1.2, V.z); tf = 24; roll = -f * .045; break;
          case 'bar': { const j = cine.j, M = (A.x + V.x) / 2, side = j % 2 ? 1 : -1; tp = V3(M - f * (1.9 - Math.min(j, 7) * .12) + side * .35, 1.15 + (j % 3) * .12, A.z + 5.3 - Math.min(j, 8) * .22); tl = V3(M + f * .5, 1.2, A.z); tf = 30 - Math.min(j, 8) * .8; roll = side * .022; break; }
          case 'face': tp = V3(A.x + f * 1.2, 1.62, A.z + 1.95); tl = V3(A.x + f * .02, 1.6, A.z); tf = 17; roll = -f * .03; break;
          case 'crane': tp = V3(V.x - f * 5.2 - age * f * .4, 3.6 + age * .3, V.z + 9.8); tl = V3(V.x + f * 5, .9, V.z); tf = 34; break;
          case 'charge': tp = V3(A.x + f * .5, 1.35, A.z + 4.1); tl = V3(A.x + f * .3, 1.2, A.z); tf = 24; break;
          case 'dash': tp = V3((A.x + V.x) / 2 - f * 1.5, 1.3, A.z + 6.5); tl = V3((A.x + V.x) / 2, 1.1, A.z); tf = 34; break;
          case 'barrage': { const j = cine.j; tp = V3(V.x - f * (1.2 + (j % 3) * .4), 1.0 + (j % 2) * .45, V.z + 3.8 - (j % 2) * .6); tl = V3(V.x, 1.2 + V.y * .5, V.z); tf = 26 + (j % 3) * 3; break; }
          case 'windup': tp = V3((A.x + V.x) / 2 - f * .8, 1.1, A.z + 5.6); tl = V3((A.x + V.x) / 2 + f * .2, 1.2, A.z); tf = 30; break;
          case 'impact': tp = V3(V.x - f * 3.2, 1.4, V.z + 4.2); tl = V3(V.x + f * 3, 1.2, V.z); tf = 28; break;
          case 'bomb': tp = V3(A.x - f * 3.0, .55, A.z + 6.6); tl = V3(A.x + f * .2, 2.5 + Math.min(age, 2.5) * .2, A.z); tf = 40 - Math.min(age, 3) * 2; break;
          case 'bombFly': { const B = this.bomb, bx = B ? B.x : V.x; tp = V3(bx - f * 5.0, 1.9, V.z + 7.4); tl = V3(bx + f * 2.2, 1.4, V.z); tf = 30; break; }
          case 'ko': { const t = cine.target; tp = V3(t.x, 1.2, t.z + 4.6); tl = V3(t.x, .9, t.z); tf = 26; break; }
        }
      }
    }
    tf += fx.fovKick * -1;
    if (camState.snap) { camState.pos.copy(tp); camState.lookAt.copy(tl); camState.fov = tf; camState.snap = false; }
    const FAST = { barrage: 1, dash: 1, fin: 1, bar: 1, spImpact: 1, spSwing: 1, face: 1, bombFly: 1 };
    const rate = cine ? (FAST[cine.kind] ? 15 : cine.kind === 'spWind' ? 3.2 : 6) : 5.5;
    camState.roll = damp(camState.roll || 0, roll, 9, real);
    camState.pos.x = damp(camState.pos.x, tp.x, rate, real); camState.pos.y = damp(camState.pos.y, tp.y, rate, real); camState.pos.z = damp(camState.pos.z, tp.z, rate, real);
    camState.lookAt.x = damp(camState.lookAt.x, tl.x, rate + 2, real); camState.lookAt.y = damp(camState.lookAt.y, tl.y, rate + 2, real); camState.lookAt.z = damp(camState.lookAt.z, tl.z, rate + 2, real);
    camState.fov = damp(camState.fov, tf, rate, real);
    c.position.copy(camState.pos);
    const s = fx.shake; if (s > .002) c.position.add(V3(rnd(-1, 1) * s, rnd(-1, 1) * s * .7, rnd(-1, 1) * s * .4));
    c.lookAt(camState.lookAt); if (Math.abs(camState.roll) > .0005) c.rotateZ(camState.roll);
    if (Math.abs(c.fov - camState.fov) > .01) { c.fov = camState.fov; c.updateProjectionMatrix(); }
    glowP.mat.uniforms.scale.value = smokeP.mat.uniforms.scale.value = renderer.domElement.height / (2 * Math.tan(THREE.MathUtils.degToRad(c.fov) / 2));
    sky.position.copy(c.position);
    // shadow light follows the action
    const m = a && b ? (a.x + b.x) / 2 : 0; key.position.set(m + 6, 11, 8); key.target.position.set(m, 0, 0); key.target.updateMatrixWorld();
  },

  /* ---- main update ---- */
  update(real) {
    const a = this.P1, b = this.P2;
    // time scale / hit-stop
    if (this.slowT > 0) { this.slowT -= real; if (this.slowT <= 0 && this.state !== 'roundEnd') this.timeScale = 1; else if (this.slowT <= 0) this.timeScale = 1; }
    if (fx.hitStopReq > 0) { this.hitStop = Math.max(this.hitStop, fx.hitStopReq); fx.hitStopReq = 0; }
    let dt = real * this.timeScale; const fxDt = dt;
    if (this.hitStop > 0) { this.hitStop -= real; dt = 0; }

    if (this.state === 'select') {
      for (const f of [a, b]) if (f) { f.preAnim(); f.mixer.update(real); f.postAnim(); f.lastDt = real; f.syncTransform(); }
      fx.update(real); this.updateCamera(real, real); return;
    }
    if (!a || !b) return;

    if (this.state === 'intro') {
      this.introT += real;
      if (this.introStage === 0 && this.introT > 1.5) { this.introStage = 1; ui.banner('FIGHT!', '', ''); sfx.play('fight'); }
      if (this.introT > 2.1) { this.state = 'fight'; }
    }
    if (this.state === 'fight') {
      this.timer -= dt; ui.update; if (this.timer <= 0) { this.timer = 0; this.onTimeUp(); }
      this.stats.time += dt;
      // player intent
      const I = a.intent; I.move = (held.right ? 1 : 0) - (held.left ? 1 : 0); I.depth = (held.down ? 1 : 0) - (held.up ? 1 : 0); I.block = held.block;
    } else if (this.state !== 'roundEnd') { a.intent.move = a.intent.depth = 0; a.intent.block = false; }
    if (this.state === 'intro') { a.intent.move = a.intent.depth = 0; a.intent.block = false; }
    this.brain.update(dt);
    if (this.state !== 'fight' && this.state !== 'roundEnd') { b.intent.move = 0; b.intent.depth = 0; b.intent.block = false; }
    if (this.state === 'roundEnd') { for (const f of [a, b]) { f.intent.move = 0; f.intent.depth = 0; f.intent.block = false; } }

    this.updateUlt(dt);
    a.update(dt); b.update(dt); this.updateWaves(dt); this.updateShots(dt); this.updateBeams(dt);
    if (this.ultWave && this.ultWave.vis.life > 0) { this.ultWave.vis.m.position.x += this.ultWave.dir * 40 * dt; }
    // combo reset when the victim recovers
    for (const [att, vic] of [[a, b], [b, a]]) if (att.combo > 0 && clockT - att.lastHit > 1.0 && (vic.canAct() || vic.state === 'dead') && this.state === 'fight') { att.combo = 0; att.comboDmg = 0; if (ui.comboOwner === att) ui.endCombo(); }

    // round end flow
    if (this.state === 'roundEnd') {
      this.endT -= real; this.winPoseT += real;
      if (this.endT < 2.0 && !this.posed) { this.posed = true; const w = this.timeoutWinner || (a.hp > 0 ? a : b); if (w.canAct() || w.state === 'idle') { w.setState('win'); w.play(CLIPS.win, { fade: .3 }); w.facing = w.facing; } camState.cine = null; }
      if (this.endT <= 0) { this.posed = false; this.finishRound(); }
    }
    // mixers
    for (const f of [a, b]) { f.preAnim(); f.mixer.update(dt); f.postAnim(); f.lastDt = real; f.syncTransform(); }
    // ambient effect — trailing dust when running
    for (const f of [a, b]) if (f.state === 'run' && f.grounded && Math.random() < .25) fx.dust(f.x - f.facing * .3, .05, f.z, 1, .6, .4, .45);
    fx.update(fxDt);
    dust.update(real, (a.x + b.x) / 2);
    this.updateCamera(dt, real);
  },
};
ui.init();
const held = { left: false, right: false, up: false, down: false, block: false };
window.__game = { game, held, CHARACTERS, THREE, scene, camera, renderer, fx, ui, MOVES, GOKU, MOVESETS, camState, cssFx, Fighter, loadedAssets, kiBeams, kiShots };
// test hook: window.__manual = true stops the real-time loop so a script can advance the game with __game.step(dt)
window.__game.step = (dt = 1 / 60, render = true) => { clockT += dt; game.update(dt); ui.update(dt); if (!render) return; if (window.__camOverride) window.__camOverride(camera); renderer.render(scene, camera); };

/* ---------------------------------------------------------------------
   12. INPUT  (keyboard + multi-touch buttons)
   --------------------------------------------------------------------- */
function pressAction(a) { sfx.init(); if (game.P1 && (game.state === 'fight')) game.P1.buf[a] = clockT; }
const KEYS = {
  held: { KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right', KeyW: 'up', ArrowUp: 'up', KeyS: 'down', ArrowDown: 'down', ShiftLeft: 'block', ShiftRight: 'block', KeyB: 'block' },
  press: { Space: 'jump', KeyJ: 'light', KeyK: 'heavy', KeyL: 'special', KeyU: 'ult', KeyQ: 'dodge', KeyZ: 'light', KeyX: 'heavy', KeyC: 'special', KeyV: 'ult' },
};
addEventListener('keydown', (e) => {
  sfx.init();
  if (e.code === 'Escape' || e.code === 'KeyP') { togglePause(); e.preventDefault(); return; }
  if (KEYS.held[e.code]) { held[KEYS.held[e.code]] = true; e.preventDefault(); }
  if (KEYS.press[e.code]) { if (!e.repeat) pressAction(KEYS.press[e.code]); e.preventDefault(); }
  if (e.code === 'Enter' && game.state === 'select') startFromSelect();
});
addEventListener('keyup', (e) => { if (KEYS.held[e.code]) { held[KEYS.held[e.code]] = false; e.preventDefault(); } });
addEventListener('blur', () => { for (const k in held) held[k] = false; if (game.state === 'fight') togglePause(true); });
document.addEventListener('visibilitychange', () => { if (document.hidden && game.state === 'fight') togglePause(true); });

// touch buttons (pointer events → works with multi-touch on iOS Safari)
const touchCounts = {};
for (const btn of document.querySelectorAll('.tbtn')) {
  const hold = btn.dataset.hold, press = btn.dataset.press, ids = new Set();
  const down = (e) => { e.preventDefault(); sfx.init(); ids.add(e.pointerId); btn.classList.add('down'); try { btn.setPointerCapture(e.pointerId); } catch (_) { /* */ } if (hold) held[hold] = true; if (press) pressAction(press); if (navigator.vibrate && press) navigator.vibrate(8); };
  const up = (e) => { ids.delete(e.pointerId); if (!ids.size) { btn.classList.remove('down'); if (hold) held[hold] = false; } };
  btn.addEventListener('pointerdown', down); btn.addEventListener('pointerup', up); btn.addEventListener('pointercancel', up); btn.addEventListener('lostpointercapture', up);
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
}
// stop page scrolling / zooming / pull-to-refresh on iOS
for (const t of ['touchmove', 'gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(t, (e) => e.preventDefault(), { passive: false });
let lastTap = 0; document.addEventListener('touchend', (e) => { const n = Date.now(); if (n - lastTap < 350) e.preventDefault(); lastTap = n; }, { passive: false });

/* ---------------------------------------------------------------------
   13. MENUS / FLOW
   --------------------------------------------------------------------- */
let touchMode = 'auto'; // auto | on | off
function applyTouchUI() { const show = touchMode === 'on' || (touchMode === 'auto' && IS_TOUCH); const playing = ['intro', 'fight', 'roundEnd', 'paused'].includes(game.state) || (game.state === 'paused'); ui.el.touch.classList.toggle('on', show && playing); ui.el.hud.classList.toggle('desk', !(show && playing)); $('#btn-touch').textContent = 'TOUCH CONTROLS: ' + touchMode.toUpperCase(); }
const LBL = { light: 'ATTACK', heavy: 'HEAVY', special: 'SPECIAL', ult: 'ULTIMATE' }, ICK = { light: 'fist', heavy: 'strike', special: 'flurry', ult: 'burst' };
function injectIcons() { document.querySelectorAll('[data-ic]').forEach((e) => { e.innerHTML = ICONS[e.dataset.ic] || ''; }); }
function applyKit(c) { document.querySelectorAll('[data-kit]').forEach((e) => { e.textContent = c.kit[e.dataset.kit]; }); }
function buildCards() {
  const cards = $('#cards'); cards.innerHTML = '';
  for (let i = 0; i < ROSTER_SLOTS; i++) {
    const c = CHARACTERS[i], b = document.createElement('button');
    if (!c) { b.className = 'ccard empty'; b.disabled = true; b.innerHTML = '<div class="pt"><span>+</span></div><div class="nm">OPEN SLOT</div>'; }
    else { b.className = 'ccard' + (i === game.charIdx ? ' on' : ''); b.innerHTML = `<div class="pt">${c.portrait ? `<img src="${c.portrait}" alt="">` : `<span>${c.name[0]}</span>`}</div><div class="nm">${c.name}</div>`; b.onclick = () => selectChar(i); }
    cards.appendChild(b);
  }
}
function showCharInfo(c) {
  $('#ci-name').textContent = c.name; $('#ci-sub').textContent = c.title;
  $('#cpu-tag').textContent = 'CPU · ' + CHARACTERS[cpuIndex()].name;
  $('#st-p').style.setProperty('--v', c.stats.power + '%'); $('#st-s').style.setProperty('--v', c.stats.speed + '%'); $('#st-g').style.setProperty('--v', c.stats.guard + '%');
  $('#ci-moves').innerHTML = ['light', 'heavy', 'special', 'ult'].map((k) => `<div class="mv ${k}"><span class="ic">${ICONS[ICK[k]]}</span><div><em>${LBL[k]}</em><b>${c.kit[k]}</b><small>${c.desc[k]}</small></div></div>`).join('');
}
function selectChar(i) {
  if (!CHARACTERS[i] || game.state !== 'select') return;
  const changed = game.charIdx !== i; game.charIdx = i; sfx.play('ui'); cssFx.flash(.45, 260); fx.addShake(.12);
  buildCards(); showCharInfo(CHARACTERS[i]); if (changed) buildPreview(); camState.snap = true;
}
// face close-up from the live model → used for roster cards and HUD chips
function makePortrait(f, def) {
  try {
    f.mixer.update(.4); f.model.updateMatrixWorld(true);
    const head = f.bones['mixamorigHead']; if (!head) return;
    const hp = head.getWorldPosition(V3()), r = f.holder.rotation.y, fov = camera.fov;
    f.holder.rotation.y = .3; f.holder.updateMatrixWorld(true);
    camera.fov = 18; camera.updateProjectionMatrix(); const pd = def.portraitDist || 1.6, py = def.portraitDy || 0; camera.position.set(hp.x + .18, hp.y + .04 + py, hp.z + pd); camera.lookAt(hp.x, hp.y - .01 + py, hp.z);
    renderer.render(scene, camera);
    const W = renderer.domElement.width, H = renderer.domElement.height, c2 = document.createElement('canvas'); c2.width = c2.height = 192;
    c2.getContext('2d').drawImage(renderer.domElement, (W - H) / 2, 0, H, H, 0, 0, 192, 192);
    def.portrait = c2.toDataURL('image/jpeg', .85);
    f.holder.rotation.y = r; camera.fov = fov; camera.updateProjectionMatrix();
  } catch (e) { console.warn('portrait failed', e); }
}
let selStage = null;
function buildPreview() {
  game.newMatch(); const a = game.P1, b = game.P2, def = CHARACTERS[game.charIdx];
  a.reset(.8); a.facing = 1; a.visDir = .4; a.play(CLIPS.win, { fade: .01 }); a.syncTransform(1);
  b.holder.visible = false;
  let made = false;
  for (const c of CHARACTERS) if (!c.portrait) { const t = c === def ? a : new Fighter(loadedAssets[c.id], 1, false); if (t !== a) t.reset(.8); makePortrait(t, c); if (t !== a) t.dispose(); made = true; }
  if (made) buildCards();
  if (!selStage) {
    selStage = new THREE.Group();
    const ring = new THREE.Mesh(new THREE.RingGeometry(1.15, 1.3, 64), new THREE.MeshBasicMaterial({ color: 0xffd23f, transparent: true, opacity: .85, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
    ring.rotation.x = -Math.PI / 2; ring.position.y = .02; selStage.add(ring);
    const ring2 = new THREE.Mesh(new THREE.RingGeometry(1.6, 1.64, 64), new THREE.MeshBasicMaterial({ color: 0x46d9ff, transparent: true, opacity: .6, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
    ring2.rotation.x = -Math.PI / 2; ring2.position.y = .025; selStage.add(ring2);
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xffa040, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: .75, fog: false }));
    glow.scale.set(7.5, 7.5, 1); glow.position.set(0, 1.4, -1.4); selStage.add(glow);
    scene.add(selStage);
  }
  selStage.position.set(a.x, 0, a.z); selStage.visible = true; selStage.userData.pulse = 0;
}
function setSelectScene() {
  game.state = 'select'; game.timeScale = 1; ui.el.hud.classList.remove('show'); applyTouchUI(); cssFx.vignette(false); cssFx.speed(false); cssFx.bars(false);
  buildPreview(); buildCards(); showCharInfo(CHARACTERS[game.charIdx]);
  camState.snap = true; ui.screen('select', true); ui.screen('result', false); ui.screen('pause', false);
}
function startFromSelect() {
  if (game.state !== 'select') return; sfx.init(); sfx.play('ui');
  ui.screen('select', false); if (selStage) selStage.visible = false; cssFx.flash(.9, 380); fx.addShake(.3);
  const me = CHARACTERS[game.charIdx], cpu = CHARACTERS[cpuIndex()];
  applyKit(me); if (me.portrait) $('#face1').src = me.portrait; if (cpu.portrait) $('#face2').src = cpu.portrait;
  const v = $('#versus'); $('#vs-n1').textContent = me.name; $('#vs-n2').textContent = cpu.name;
  $('#vs-tag2').textContent = 'CPU · ' + game.difficulty.toUpperCase(); $('#hud-n2').textContent = cpu.name + ' · CPU'; $('#hud-n1').textContent = me.name;
  v.classList.add('show'); void v.offsetWidth; v.classList.add('in'); sfx.play('round');
  game.state = 'versus'; game.newMatch(); const a = game.P1, b = game.P2; a.reset(-2.6); b.reset(2.6);
  setTimeout(() => { v.classList.remove('in'); setTimeout(() => v.classList.remove('show'), 450); applyTouchUI(); game.startRound(); applyTouchUI(); }, 2300);
}
function hideStage() { if (selStage) selStage.visible = false; }
function togglePause(force) {
  if (game.state === 'paused') { if (force === true) return; game.state = game.prevState; ui.screen('pause', false); applyTouchUI(); return; }
  if (!['fight', 'intro'].includes(game.state)) return;
  for (const k in held) held[k] = false; game.prevState = game.state; game.state = 'paused'; ui.screen('pause', true);
}
function bindUI() {
  const click = (sel, fn) => { const e = $(sel); const h = (ev) => { ev.preventDefault(); sfx.init(); sfx.play('ui'); fn(ev); }; e.addEventListener('click', h); };
  click('#btn-fight', startFromSelect);
  for (const b of document.querySelectorAll('#diff button')) b.addEventListener('click', (e) => { e.preventDefault(); sfx.init(); sfx.play('ui'); document.querySelectorAll('#diff button').forEach((x) => x.classList.remove('on')); b.classList.add('on'); game.difficulty = b.dataset.d; });
  click('#btn-pause', () => togglePause());
  click('#btn-resume', () => togglePause());
  click('#btn-restart', () => { ui.screen('pause', false); game.state = 'versus'; game.timeScale = 1; game.newMatch(); game.startRound(); applyTouchUI(); });
  click('#btn-quit', () => { ui.screen('pause', false); setSelectScene(); });
  click('#btn-mute', () => { const on = sfx.toggle(); $('#btn-mute').textContent = 'SOUND: ' + (on ? 'ON' : 'OFF'); $('#btn-mute-sel').textContent = on ? '🔊' : '🔇'; });
  click('#btn-mute-sel', () => { const on = sfx.toggle(); $('#btn-mute').textContent = 'SOUND: ' + (on ? 'ON' : 'OFF'); $('#btn-mute-sel').textContent = on ? '🔊' : '🔇'; });
  click('#btn-touch', () => { touchMode = touchMode === 'auto' ? 'on' : touchMode === 'on' ? 'off' : 'auto'; applyTouchUI(); });
  click('#btn-rematch', () => { ui.screen('result', false); game.timeScale = 1; game.newMatch(); game.startRound(); applyTouchUI(); });
  click('#btn-select', () => { ui.screen('result', false); setSelectScene(); });
  injectIcons(); applyKit(CHARACTERS[game.charIdx]);
  $('#sel-hint').textContent = IS_TOUCH ? 'TAP FIGHT TO BEGIN' : 'PRESS ENTER OR CLICK FIGHT';
}

/* ---------------------------------------------------------------------
   14. RESIZE + MAIN LOOP
   --------------------------------------------------------------------- */
function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setPixelRatio(curPR); renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
  const portrait = h > w * 1.05; $('#rotate').classList.toggle('show', portrait && IS_MOBILE);
}
addEventListener('resize', resize); addEventListener('orientationchange', () => setTimeout(resize, 250));
if (window.visualViewport) visualViewport.addEventListener('resize', resize);

let last = performance.now(), fpsAcc = 0, fpsN = 0, lowT = 0, highT = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const real = Math.min(.05, (now - last) / 1000); last = now;
  if (game.state === 'loading') return;
  if (game.state !== 'paused' && !window.__manual) { clockT += real; game.update(real); ui.update(real); }
  renderer.render(scene, camera);
  // adaptive resolution (keeps mobile smooth)
  fpsAcc += real; fpsN++;
  if (fpsAcc >= 1) {
    const fps = fpsN / fpsAcc; fpsAcc = 0; fpsN = 0;
    if (fps < 40 && curPR > .8) { lowT++; highT = 0; if (lowT >= 2) { curPR = Math.max(.8, curPR - .25); resize(); lowT = 0; if (curPR <= 1.0) { renderer.shadowMap.enabled = true; key.shadow.mapSize.set(768, 768); key.shadow.map && key.shadow.map.dispose(); key.shadow.map = null; } } }
    else if (fps > 58) { highT++; lowT = 0; if (highT >= 8 && curPR < maxPR) { curPR = Math.min(maxPR, curPR + .25); resize(); highT = 0; } } else { lowT = 0; }
  }
}

async function boot() {
  bindUI(); resize(); applyTouchUI();
  $('#load-error').hidden = true; loadUI.progress(0, 'Loading fighters…');
  try {
    for (const c of CHARACTERS) loadedAssets[c.id] = await loadCharacter(c);
    buildBorrowedClips(loadedAssets);
    for (const c of CHARACTERS) {
      const a = loadedAssets[c.id], have = new Set(Object.keys(a.clips)), missing = Object.values(CLIPS).filter((n) => !have.has(n));
      if (!a.info.names.length) console.warn(`[Anime Showdown] ${c.name} has no animations – the fighter will use a static pose.`);
      if (missing.length) console.warn(`[Anime Showdown] ${c.name}: missing clips (fallback to Idle):`, missing);
    }
    loadUI.progress(1, 'Ready!');
    setSelectScene();
    renderer.compile(scene, camera);
    setTimeout(() => { $('#loading').classList.remove('show'); }, 250);
    // warm up one frame so first render isn't heavy
  } catch (err) { console.error(err); loadUI.fail(String(err.message || err)); }
}
$('#load-retry').addEventListener('click', () => location.reload());
requestAnimationFrame(frame);
boot();
