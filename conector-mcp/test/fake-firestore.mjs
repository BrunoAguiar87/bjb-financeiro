// Firestore falso em memória, só com o que o conector usa.
export function criarFakeDb(inicial = {}) {
  const docs = new Map(Object.entries(inicial));
  let gravacoes = 0;
  const snap = (id) => ({ exists: docs.has(id), data: () => structuredClone(docs.get(id)) });
  const ref = (col, id) => ({ path: col + "/" + id, get: async () => snap(col + "/" + id) });
  const setPath = (obj, k, v) => {
    const p = k.split(".");
    let o = obj;
    for (let i = 0; i < p.length - 1; i++) o = o[p[i]] = o[p[i]] || {};
    o[p[p.length - 1]] = v;
  };
  const db = {
    docs,
    get gravacoes() { return gravacoes; },
    collection: (col) => ({ doc: (id) => ref(col, id) }),
    getAll: async (...refs) => refs.map((r) => snap(r.path)),
    runTransaction: async (fn) => {
      const ops = [];
      const t = {
        get: async (r) => snap(r.path),
        getAll: async (...refs) => refs.map((r) => snap(r.path)),
        set: (r, v) => ops.push(() => docs.set(r.path, structuredClone(v))),
        delete: (r) => ops.push(() => docs.delete(r.path)),
        update: (r, v) => ops.push(() => {
          const atual = structuredClone(docs.get(r.path));
          for (const [k, val] of Object.entries(v)) setPath(atual, k, val);
          docs.set(r.path, atual);
        }),
      };
      const res = await fn(t);
      ops.forEach((o) => o());
      gravacoes += ops.length;
      return res;
    },
  };
  return db;
}
