// Storage for the Claude artifact version: the same data the installed app
// keeps in localStorage, saved instead to the viewer's own private space in
// the artifact's store (data/users/<id>/), which nobody else can read.
// Each top-level key is one document, split into parts when it is large.

const PART = 80000; // characters per document part, well under the 256 KiB cap
const prefix = (key) => 'ypj.' + key + '.';

export async function connect({ onError } = {}) {
  const use = window.claude?.use;
  if (!use) return null;
  const [db, user] = await Promise.all([use('db').catch(() => null), use('user').catch(() => null)]);
  if (!db || !user) return null;
  const uid = await user.id().catch(() => null);
  if (!uid) return null;
  const col = db.collection('data/users/' + uid);

  const written = new Map(); // key -> { json, parts } as last saved
  let queue = Promise.resolve();
  let timer = null;
  let pending = null;

  async function read() {
    const snap = await Promise.race([
      col.get(),
      new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 12000)),
    ]);
    const parts = new Map();
    for (const doc of snap.docs) {
      const m = /^ypj\.([A-Za-z]+)\.(\d+)$/.exec(doc.id);
      const body = doc.data();
      if (!m || typeof body?.part !== 'string') continue;
      if (!parts.has(m[1])) parts.set(m[1], { of: body.of, list: [] });
      parts.get(m[1]).list[Number(m[2])] = body.part;
    }
    if (!parts.size) return null;
    const out = {};
    for (const [key, { of, list }] of parts) {
      const pieces = list.slice(0, of);
      if (pieces.length !== of || pieces.some((x) => typeof x !== 'string')) continue; // half-written: skip
      try {
        out[key] = JSON.parse(pieces.join(''));
        written.set(key, { json: pieces.join(''), parts: of });
      } catch (e) { /* unreadable key: leave it out */ }
    }
    return out;
  }

  async function flush() {
    timer = null;
    const d = pending;
    pending = null;
    if (!d) return;
    for (const [key, value] of Object.entries(d)) {
      const json = JSON.stringify(value);
      const before = written.get(key);
      if (before?.json === json) continue;
      const count = Math.max(1, Math.ceil(json.length / PART));
      for (let i = 0; i < count; i++) {
        await col.doc(prefix(key) + i).set({ part: json.slice(i * PART, (i + 1) * PART), of: count });
      }
      for (let i = count; i < (before?.parts ?? 0); i++) await col.doc(prefix(key) + i).delete();
      written.set(key, { json, parts: count });
    }
  }

  function write(d) {
    pending = d;
    clearTimeout(timer);
    timer = setTimeout(() => {
      queue = queue.then(flush).catch((e) => {
        onError?.(e);
        // keep what failed so the next change retries it
        if (!pending) pending = d;
      });
    }, 700);
  }

  // Save straight away when the page is being left.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && timer) {
      clearTimeout(timer);
      queue = queue.then(flush).catch((e) => onError?.(e));
    }
  });

  return { name: 'cloud', read, write };
}
