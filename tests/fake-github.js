// A small in-memory imitation of the parts of GitHub's REST API the app uses, for offline testing.
// It keeps real commit history (so compaction can be checked) and enforces file versions (so conflicts happen).

function hash(s) { // deterministic stand-in for git's blob SHA
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) { h1 = Math.imul(h1 ^ s.charCodeAt(i), 16777619); h2 = Math.imul(h2 + s.charCodeAt(i), 2246822519); }
  return ((h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0')).repeat(2).slice(0, 40);
}
const b64 = s => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const unb64 = s => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, '')), c => c.charCodeAt(0)));

export function createFakeGitHub() {
  const repos = new Map();
  let counter = 0;
  const log = [];
  const api = {
    log,
    addRepo(owner, name, token, opts = {}) {
      const r = { owner, name, token, private: opts.private !== false, files: new Map(), commits: new Map(), trees: new Map(), ref: null, protected: false, failNext: null };
      repos.set(`${owner}/${name}`, r);
      return r;
    },
    repo(owner, name) { return repos.get(`${owner}/${name}`); },
    historyLength(r) { let n = 0, c = r.ref; while (c) { n++; const cm = r.commits.get(c); c = cm.parents[0]; } return n; },
    fetch: async (url, init = {}) => {
      const u = new URL(url);
      const method = init.method || 'GET';
      log.push(`${method} ${u.pathname}`);
      const m = u.pathname.match(/^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/);
      const json = (status, body, headers = {}) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: Object.assign({ 'content-type': 'application/json' }, headers) });
      if (!m) return json(404, { message: 'Not Found' });
      const r = repos.get(`${decodeURIComponent(m[1])}/${decodeURIComponent(m[2])}`);
      const auth = (init.headers || {}).Authorization || '';
      if (!r || auth !== `Bearer ${r.token}`) return json(r && auth ? 401 : 404, { message: r ? 'Bad credentials' : 'Not Found' });
      if (r.failNext) { const f = r.failNext; r.failNext = null; if (f === 'network') throw new TypeError('Failed to fetch'); return json(f, { message: 'Injected failure' }); }
      const rest = m[3] || '';
      const body = init.body ? JSON.parse(init.body) : null;
      const commit = (message) => {
        const treeSha = hash('tree' + (++counter));
        r.trees.set(treeSha, new Map([...r.files].map(([k, v]) => [k, Object.assign({}, v)])));
        const sha = hash('commit' + (++counter));
        r.commits.set(sha, { sha, tree: treeSha, parents: r.ref ? [r.ref] : [], message });
        r.ref = sha;
      };
      if (rest === '' && method === 'GET') {
        let size = 0; for (const c of r.commits.values()) for (const f of r.trees.get(c.tree).values()) size += f.content.length;
        return json(200, { default_branch: 'main', size: Math.ceil(size / 1024), private: r.private });
      }
      let mm;
      if ((mm = rest.match(/^\/contents\/(.+)$/))) {
        const path = mm[1].split('/').map(decodeURIComponent).join('/');
        const file = r.files.get(path);
        if (method === 'GET') {
          if (file) return json(200, { type: 'file', path, name: path.split('/').pop(), sha: file.sha, size: file.content.length, encoding: 'base64', content: b64(file.content) });
          const kids = [...r.files.entries()].filter(([p]) => p.startsWith(path + '/') && !p.slice(path.length + 1).includes('/'));
          if (kids.length) return json(200, kids.map(([p, f]) => ({ type: 'file', path: p, name: p.split('/').pop(), sha: f.sha, size: f.content.length })));
          return json(404, { message: 'Not Found' });
        }
        if (method === 'PUT') {
          if (file && !body.sha) return json(422, { message: 'Invalid request.\n\n"sha" wasn\'t supplied.' });
          if (file && body.sha !== file.sha) return json(409, { message: `${path} does not match ${body.sha}` });
          if (!file && body.sha) return json(409, { message: 'sha does not match' });
          const content = unb64(body.content);
          r.files.set(path, { content, sha: hash(content) });
          commit(body.message);
          return json(file ? 200 : 201, { content: { path, sha: r.files.get(path).sha } });
        }
        if (method === 'DELETE') {
          if (!file) return json(404, { message: 'Not Found' });
          if (body.sha !== file.sha) return json(409, { message: 'sha does not match' });
          r.files.delete(path); commit(body.message);
          return json(200, {});
        }
      }
      if ((mm = rest.match(/^\/git\/blobs\/(\w+)$/))) {
        for (const f of r.files.values()) if (f.sha === mm[1]) return json(200, { content: b64(f.content), encoding: 'base64' });
        return json(404, { message: 'Not Found' });
      }
      if (rest === '/git/ref/heads/main' && method === 'GET') return r.ref ? json(200, { object: { sha: r.ref } }) : json(404, { message: 'Git Repository is empty.' });
      if ((mm = rest.match(/^\/git\/commits\/(\w+)$/)) && method === 'GET') {
        const c = r.commits.get(mm[1]); return c ? json(200, { sha: c.sha, tree: { sha: c.tree } }) : json(404, { message: 'Not Found' });
      }
      if (rest === '/git/commits' && method === 'POST') {
        const sha = hash('commit' + (++counter));
        r.commits.set(sha, { sha, tree: body.tree, parents: body.parents || [], message: body.message });
        return json(201, { sha });
      }
      if (rest === '/git/refs/heads/main' && method === 'PATCH') {
        if (r.protected) return json(422, { message: 'Repository rule violations found\n\nCannot force-push to this branch' });
        r.ref = body.sha;
        r.files = new Map([...r.trees.get(r.commits.get(body.sha).tree)].map(([k, v]) => [k, Object.assign({}, v)]));
        for (const k of [...r.commits.keys()]) { let c = r.ref, keep = false; while (c) { if (c === k) { keep = true; break; } c = r.commits.get(c).parents[0]; } if (!keep) r.commits.delete(k); }
        return json(200, { object: { sha: body.sha } });
      }
      if (rest === '/rules/branches/main' && method === 'GET') return json(200, r.protected ? [{ type: 'non_fast_forward' }, { type: 'deletion' }] : []);
      return json(404, { message: 'Not Found' });
    }
  };
  return api;
}
