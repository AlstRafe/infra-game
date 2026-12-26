/* A registry of one's own (docker run -d -p 5000:5000 registry:2): the images that have been pushed to it are files in
 * its volume, as in the real one. IG.registry.at finds the registry that an image name points to. */
(function (IG) {
  "use strict";
  const U = IG.util;
  const ROOT = "/var/lib/registry/docker/registry/v2";
  const REPOS = `${ROOT}/repositories`;
  const blob = (digest) => `${ROOT}/blobs/sha256/${digest.slice(7, 9)}/${digest.slice(7)}/data`;
  const tagFile = (name, tag) => `${REPOS}/${name}/_manifests/tags/${tag}/current/link`;

  /** The names of its repositories: a folder with _manifests in it. */
  function repositories(v) {
    const out = [];
    const walk = (dir) => {
      if (!v.isDir(dir)) return;
      if (v.isDir(`${dir}/_manifests`)) out.push(dir.slice(REPOS.length + 1));
      for (const c of v.children(dir)) if (c.dir && c.name !== "_manifests") walk(`${dir}/${c.name}`);
    };
    walk(REPOS);
    return out.sort();
  }
  function tags(v, name) {
    const dir = `${REPOS}/${name}/_manifests/tags`;
    return v.isDir(dir) ? v.children(dir).map((c) => c.name) : null;
  }
  /** Its answers to a request. */
  function serve(h, req) {
    const { vfs } = h;
    const [path, query] = req.path.split("?");
    const json = (status, data) => ({
      status,
      type: "application/json; charset=utf-8",
      headers: { "Docker-Distribution-Api-Version": "registry/2.0" },
      body: JSON.stringify(data) + "\n",
    });
    const no = (status, code, message, detail) => json(status, { errors: [{ code, message, detail }] });
    if (path === "/") return { status: 200, type: "", body: "" };
    if (path === "/v2/" || path === "/v2") return Object.assign(json(200, {}), { body: "{}" });
    if (path === "/v2/_catalog") {
      const n = Number((U.query(query).find(([k]) => k === "n") || [0, 100])[1]);
      return json(200, { repositories: repositories(vfs).slice(0, n || 100) });
    }
    const [, name, what, ref] = /^\/v2\/(.+)\/(tags\/list|manifests\/(.+))$/.exec(path) || [];
    if (!name) return { status: 404, type: "text/plain; charset=utf-8", body: "404 page not found\n" };
    const list = tags(vfs, name);
    if (!list) return no(404, "NAME_UNKNOWN", "repository name not known to registry", { name });
    if (what === "tags/list") return json(200, { name, tags: list });
    const digest = ref.startsWith("sha256:") ? ref : vfs.read(tagFile(name, ref));
    const text = digest && vfs.read(blob(digest));
    if (!text) return no(404, "MANIFEST_UNKNOWN", "manifest unknown", { Tag: ref });
    if (req.method === "DELETE") return no(405, "UNSUPPORTED", "The operation is unsupported.");
    const { layers } = JSON.parse(text);
    return {
      status: 200,
      type: "application/vnd.docker.distribution.manifest.v2+json",
      headers: { "Docker-Content-Digest": digest, "Docker-Distribution-Api-Version": "registry/2.0" },
      body: JSON.stringify(
        {
          schemaVersion: 2,
          mediaType: "application/vnd.docker.distribution.manifest.v2+json",
          config: {
            mediaType: "application/vnd.docker.container.image.v1+json",
            size: 8583,
            digest: "sha256:" + U.hex("config" + digest, 64),
          },
          layers: layers.map((l) => ({
            mediaType: "application/vnd.docker.image.rootfs.diff.tar.gzip",
            size: 1000 + (U.hash(l) % 3e7),
            digest: "sha256:" + U.hex("diff" + l, 64),
          })),
        },
        null,
        3,
      ),
    };
  }

  /** The registry that answers at host:port, asked from `from`: {push, pull}, or null. */
  function at(world, host, from) {
    const [, name, port] = /^([^:]+):(\d+)$/.exec(host || "") || [];
    if (!name || !world.docker || !world.docker.enabled) return null;
    const r = world.peer(name, Number(port), from);
    if (r.why || r.sock.svc !== "registry") return null;
    const h = r.sock.at || r.h;
    return {
      /** Keeps an image under the name p (IG.images.parse). Returns its digest. */
      push(p, img) {
        const digest = "sha256:" + U.hex(`registry:${img.id}`, 64);
        const put = (file, text) => h.vfs.write(file, text, { mkdirs: true });
        put(tagFile(p.name, p.tag), digest);
        put(blob(digest), JSON.stringify({ layers: IG.docker.layers(img), id: img.id, meta: img.meta }));
        return digest;
      },
      pull(p) {
        const digest = h.vfs.read(tagFile(p.name, p.tag));
        const text = digest && h.vfs.read(blob(digest));
        if (!text)
          return {
            ok: false,
            reason: "tag",
            error: `manifest for ${p.full} not found: manifest unknown: manifest unknown`,
          };
        const { id, meta } = JSON.parse(text);
        return { ok: true, meta: Object.assign(meta, { imageId: id }), id, digest };
      },
    };
  }

  /** What it prints when it starts. */
  function startLogs(meta, port, at) {
    const tail = `go.version=go1.20.8 instance.id=${IG.util.hex("registry" + at, 32).replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-")} service=registry version=${meta.version} `;
    const line = (level, msg) =>
      `time="${new Date(at).toISOString().replace("Z", "000000Z")}" level=${level} msg="${msg}" ${tail}`;
    return [
      line(
        "warning",
        "No HTTP secret provided - generated random secret. This may cause problems with uploads if multiple registries are behind a load-balancer. To provide a shared secret, fill in http.secret in the configuration file or set the REGISTRY_HTTP_SECRET environment variable.",
      ),
      line("info", "redis not configured"),
      line("info", `Starting upload purge in ${1 + (Math.floor(at / 1000) % 59)}m0s`),
      line("info", "using inmemory blob descriptor cache"),
      line("info", `listening on [::]:${port}`),
    ];
  }

  IG.registry = { at, serve, startLogs };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
