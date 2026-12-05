// Ask Claude to draw a new asana or adjust one, from the artifact version.
// Claude replies with a pose in the same joint-angle format the built-in
// figures use; everything it sends is checked and cleaned before it is drawn.

import { solve, poseSVG } from './figure.js';
import { ASANAS, CATEGORIES } from './asanas.js';

let samplePromise = null;
export function getSample() {
  if (!window.claude?.use) return Promise.resolve(null);
  samplePromise ??= window.claude.use('sample').catch(() => null);
  return samplePromise;
}
export async function maxImages() {
  const s = await getSample();
  if (!s) return 0;
  try { return (await s.limits())?.images?.maxCount ?? 0; } catch (e) { return 0; }
}

export const CATS = CATEGORIES.filter(([k]) => k !== 'custom').map(([k]) => k);

const FORMAT = `Figures are line stick figures defined by joint angles in degrees: 0 points right, 90 up, -90 down, 180 left. Side-view figures face RIGHT. The figure is placed so its lowest point rests on the floor.

A pose is a JSON object with these fields, all optional:
- "v": "f" for a front view (facing the viewer: wide-legged standing poses, cross-legged seats, lateral poses such as Trikonasana). Omit for a side view.
- "s": [lowerBack, upperBack] spine angles from the pelvis. [90, 90] is upright. Any angle in the pose may instead be [angle, scale] to shorten that segment (scale 0.3 to 1) for foreshortening.
- "h": neck angle from the top of the spine to the head centre (defaults to the upper-back angle).
- "l": [thigh, shin, foot] for both legs, or "lL" and "lR" for each leg. Default [-90, -90] (standing). Foot is the angle from ankle to toes; 0 points the toes right.
- "a": [upperArm, forearm] for both arms, or "aL" and "aR". An arm may instead be a target: {"to": "floor", "dx": 1.5} puts the hand on the floor 1.5 units right of the shoulder; add "dy": 1.2 to rest it on a block that high. {"to": "<joint>", "off": [dx, dy]} reaches a joint. Add "fit": 1 so the arm bends to reach exactly, and "b": 1 or -1 to choose which way the elbow bends.
- Joints: P pelvis, M waist, C top of spine and shoulders, H head centre, hipL, hipR, kneeL, kneeR, ankleL, ankleR, toeL, toeR, shL, shR. Arms can only target these, or "floor".
- "n": direction the nose points when the head is turned, in degrees ("c" for a face turned to the viewer, null for a hidden face). Omit to follow the neck.
- "sw", "hw": shoulder and hip width (front views default 0 and 0.2).
- "lift": hang the whole figure this far above the floor (rope poses).
- "props", a list drawn in a light colour:
  ["wall", joint, dx]: a vertical wall at that joint's x plus dx.
  ["chair", joint, dx, facing]: a chair centred at the joint's x plus dx, seat 2.4 high, backrest on the right when facing is 1, on the left when -1.
  ["box", joint, dx, width, height]: a block or bolster starting at the joint's x plus dx. height may be "under" to fill the gap under that joint.
  ["rope", [joint, dx, dy], [joint, dx, dy]]: a rope between two points.
Sizes: spine segments 1.45 each, neck 1.15, head radius 0.85, upper arm 1.95, forearm 2.05, thigh 2.35, shin 2.25, foot 0.8. Standing hip height is 4.6.`;

const EXAMPLE_IDS = ['tadasana', 'utthita_trikonasana', 'uttanasana', 'adho_mukha_svanasana', 'dandasana', 'janu_sirsasana',
  'sukhasana', 'savasana', 'salamba_sarvangasana', 'eka_pada_swastikasana', 'viparita_dandasana_chair', 'uttanasana_head_support'];
const examples = () => ASANAS.filter((a) => EXAMPLE_IDS.includes(a.id))
  .map((a) => `${a.name} (${a.en}): ${JSON.stringify(a.pose)}`).join('\n');

// ---- checking what comes back
const JOINTS = new Set(['P', 'M', 'C', 'H', 'shL', 'shR', 'hipL', 'hipR', 'kneeL', 'kneeR', 'ankleL', 'ankleR', 'toeL', 'toeR']);
const PROP_JOINTS = new Set([...JOINTS, 'elbowL', 'elbowR', 'handL', 'handR']);
const isNum = (x, lo = -720, hi = 720) => typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi;
function seg(x) {
  if (isNum(x)) return x;
  if (Array.isArray(x) && x.length === 2 && isNum(x[0]) && isNum(x[1], 0.05, 3)) return [x[0], x[1]];
  throw new Error('a joint angle is not a number or [angle, scale]');
}
function limb(x, n) {
  if (!Array.isArray(x) || x.length < 2 || x.length > n) throw new Error('a limb must list ' + n + ' angles');
  return x.map(seg);
}
function arm(x) {
  if (Array.isArray(x)) return limb(x, 2);
  if (!x || typeof x !== 'object') throw new Error('an arm must be angles or a target');
  const to = String(x.to);
  if (to !== 'floor' && !JOINTS.has(to)) throw new Error(`an arm targets "${to}", which is not a joint it can reach`);
  const out = { to };
  for (const k of ['dx', 'dy']) if (x[k] !== undefined) { if (!isNum(x[k], -20, 20)) throw new Error(k + ' must be a number'); out[k] = x[k]; }
  if (x.off !== undefined) { if (!Array.isArray(x.off) || !isNum(x.off[0], -20, 20) || !isNum(x.off[1], -20, 20)) throw new Error('off must be [dx, dy]'); out.off = [x.off[0], x.off[1]]; }
  if (x.b !== undefined) out.b = x.b < 0 ? -1 : 1;
  if (x.fit) out.fit = 1;
  if (x.k !== undefined && isNum(x.k, 0.3, 1)) out.k = x.k;
  return out;
}
function point(x) {
  if (!Array.isArray(x) || !PROP_JOINTS.has(String(x[0]))) throw new Error('a rope end must be [joint, dx, dy]');
  return [String(x[0]), isNum(x[1], -20, 20) ? x[1] : 0, isNum(x[2], -20, 20) ? x[2] : 0];
}
function prop(x) {
  if (!Array.isArray(x)) throw new Error('a prop must be a list');
  const kind = String(x[0]);
  const j = (v) => { if (!PROP_JOINTS.has(String(v))) throw new Error(`a ${kind} names "${v}", which is not a joint`); return String(v); };
  const n = (v, lo, hi, d) => (v === undefined ? d : isNum(v, lo, hi) ? v : (() => { throw new Error(`a ${kind} has a bad number`); })());
  if (kind === 'wall') return ['wall', j(x[1]), n(x[2], -20, 20, 0)];
  if (kind === 'chair') return ['chair', j(x[1]), n(x[2], -20, 20, 0), x[3] < 0 ? -1 : 1];
  if (kind === 'rope') return ['rope', point(x[1]), point(x[2])];
  if (kind === 'box') {
    const out = ['box', j(x[1]), n(x[2], -20, 20, 0), n(x[3], 0.2, 8, 1), x[4] === 'under' ? 'under' : n(x[4], 0.2, 8, 1)];
    if (x[4] === 'under' && x[5] !== undefined) out.push(j(x[5]));
    return out;
  }
  throw new Error(`unknown prop "${kind}"`);
}
export function cleanPose(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('the pose is not an object');
  const out = {};
  if (p.v === 'f') out.v = 'f';
  if (p.s !== undefined) out.s = limb(p.s, 2);
  if (p.h !== undefined) out.h = seg(p.h);
  for (const k of ['l', 'lL', 'lR']) if (p[k] !== undefined) out[k] = limb(p[k], 3);
  for (const k of ['a', 'aL', 'aR']) if (p[k] !== undefined) out[k] = arm(p[k]);
  if (p.n === null || p.n === 'c') out.n = p.n;
  else if (p.n !== undefined) { if (!isNum(p.n)) throw new Error('n must be an angle, "c" or null'); out.n = p.n; }
  for (const k of ['sw', 'hw', 'pt']) if (p[k] !== undefined) { if (!isNum(p[k], -3, 3)) throw new Error(k + ' is out of range'); out[k] = p[k]; }
  if (p.lift !== undefined) { if (!isNum(p.lift, 0, 6)) throw new Error('lift is out of range'); out.lift = p.lift; }
  if (p.top) out.top = 1;
  if (p.props !== undefined) {
    if (!Array.isArray(p.props) || p.props.length > 6) throw new Error('props must be a short list');
    out.props = p.props.map(prop);
  }
  // It has to draw.
  const J = solve(out);
  for (const [k, v] of Object.entries(J)) if (!Number.isFinite(v[0]) || !Number.isFinite(v[1])) throw new Error('joint ' + k + ' did not resolve');
  const xs = Object.values(J).map((v) => v[0]);
  const ys = Object.values(J).map((v) => v[1]);
  if (Math.max(...xs) - Math.min(...xs) > 24 || Math.max(...ys) > 24) throw new Error('the figure is far too large');
  poseSVG(out);
  return out;
}

// ---- pictures for Claude to look at
const RASTER_STYLE = '<style>.fk{fill:none;stroke:#111;stroke-linecap:round;stroke-linejoin:round}.fh{fill:#fff;stroke:#111}.fd{fill:#111}.fw,.fp,.fr{fill:none;stroke:#8a7a60;stroke-linecap:round}</style>';
function toPng(draw) {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, 512, 512);
  return Promise.resolve(draw(g)).then(() => new Promise((ok) => c.toBlob(ok, 'image/png')));
}
export function poseImage(pose) {
  const svg = poseSVG(pose).replace('<svg class="fig"', '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"').replace('aria-hidden="true">', 'aria-hidden="true">' + RASTER_STYLE);
  return toPng((g) => new Promise((ok, no) => {
    const img = new Image();
    img.onload = () => { g.drawImage(img, 0, 0, 512, 512); ok(); };
    img.onerror = no;
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }));
}
export function scribbleImage(strokes) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const st of strokes) for (const [x, y] of st) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const k = 420 / Math.max(x1 - x0, y1 - y0, 1);
  return toPng((g) => {
    g.strokeStyle = '#111'; g.lineWidth = 6; g.lineCap = 'round'; g.lineJoin = 'round';
    for (const st of strokes) {
      g.beginPath();
      st.forEach(([x, y], i) => g[i ? 'lineTo' : 'moveTo'](46 + (x - x0) * k, 46 + (y - y0) * k));
      if (st.length === 1) g.lineTo(46 + (st[0][0] - x0) * k + 0.1, 46 + (st[0][1] - y0) * k);
      g.stroke();
    }
  });
}

// ---- the requests
async function ask(prompt, { images, signal, onText }) {
  const sample = await getSample();
  if (!sample) throw { code: 'not_granted', message: 'Claude is not available here' };
  const opts = { signal, onText, modelTier: 'complex', cache: false };
  if (images.length) opts.images = images.slice(0, await maxImages());
  let last = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const text = attempt === 0 ? prompt
      : prompt + `\n\nYour previous reply could not be drawn (${last}). Fix that and reply again with only the JSON.`;
    const reply = await sample.json(text, opts);
    try {
      return { ...reply, pose: cleanPose(reply?.pose) };
    } catch (e) {
      last = e.message;
    }
  }
  throw { code: 'bad_pose', message: last };
}

export function requestNew({ name, details, scribble }, { signal, onText } = {}) {
  const prompt = `You draw stick figures of yoga asanas (Iyengar style) for a practice journal app.

${FORMAT}

Built-in examples, to match their style and proportions:
${examples()}

Draw a new asana: "${name}".${details ? `\nThe person describes it as: ${details}` : ''}${scribble ? '\nThe attached image is the person\'s own quick scribble of it: follow its shape, direction and any props in it.' : ''}
Use a side view unless the pose reads better from the front. Draw props (wall, chair, block, bolster, ropes) when the description or scribble uses them.

Reply with only this JSON:
{"name": "the Sanskrit name in standard English spelling, e.g. Utthita Trikonasana", "en": "a short English description, under 60 characters", "cat": one of ${JSON.stringify(CATS)}, "sided": true if it is practised on each side, "pose": {the pose}, "note": "one short sentence on what you drew"}`;
  return ask(prompt, { images: scribble ? [scribble] : [], signal, onText });
}

export function requestAdjust({ name, en, pose, change, current, scribble }, { signal, onText } = {}) {
  const imgs = [current, scribble].filter(Boolean);
  const prompt = `You draw stick figures of yoga asanas (Iyengar style) for a practice journal app.

${FORMAT}

Built-in examples, to match their style and proportions:
${examples()}

This is the current figure for ${name} (${en}):
${JSON.stringify(pose)}
${current ? 'The first attached image shows how it is drawn now.' : ''}${scribble ? ` The ${current ? 'second' : 'attached'} image is the person's own scribble of how it should look.` : ''}

The person asks for this change: ${change || 'match the scribble'}
Change only what is needed and keep the rest of the figure as it is.

Reply with only this JSON:
{"pose": {the corrected pose}, "note": "one short sentence on what you changed"}`;
  return ask(prompt, { images: imgs, signal, onText });
}

export function errorText(e) {
  switch (e?.code) {
    case 'cancelled': return '';
    case 'not_granted': case 'sampling_disabled': case 'not_declared': case 'capability_disabled': case 'capability_removed':
      return 'Claude isn’t available to this page. Allow it from the artifact’s permissions, then try again.';
    case 'rate_limited': return e.reason === 'usage_limit' ? 'You’ve reached your Claude usage limit. Try again later.' : 'Too many requests at once. Wait a moment and try again.';
    case 'session_expired': return 'Your Claude session expired. Sign in again, then try again.';
    case 'refused': return 'Claude declined this request. Try describing it differently.';
    case 'invalid_json': case 'empty_completion': case 'bad_pose': return 'Claude’s drawing didn’t come out right. Try again, or describe it a little differently.';
    case 'image_rejected': return 'The sketch couldn’t be sent. Clear it and try again.';
    default: return 'Something went wrong reaching Claude. Try again.';
  }
}
