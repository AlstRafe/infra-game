/* Docker Engine on the bastion host: images, containers, networks, volumes. What is inside a container is in
 * sim/inside.js, building images in sim/dockerfile.js, the commands in cmd/docker.js and cmd/compose.js.
 * A container's program runs when the container starts (IG.processOf): what it prints is kept with its time and the
 * moment it ends is known, so the state of a container is worked out whenever somebody looks (settle). */
(function (IG) {
  "use strict";
  const U = IG.util;
  const { VFS } = IG;
  const DATA = "/var/lib/docker/volumes";
  // the two halves of an automatic name (a part of moby's list)
  const LEFT =
    "admiring adoring amazing awesome blissful bold brave charming clever compassionate cool dazzling determined dreamy eager ecstatic elegant epic exciting festive focused friendly funny gallant gifted goofy gracious happy hopeful hungry inspiring jolly keen kind laughing loving lucid magical modest musing mystifying nice nifty nostalgic objective optimistic peaceful pensive practical priceless quirky quizzical recursing relaxed reverent romantic serene sharp silly sleepy stoic strange sweet tender thirsty trusting unruffled upbeat vibrant vigilant wizardly wonderful xenodochial youthful zealous zen".split(
      " ",
    );
  const RIGHT =
    "agnesi albattani allen almeida archimedes babbage banach bartik bell benz bhabha blackwell bohr booth boyd brown carson cerf chandrasekhar chatelet clarke cohen colden curie curran darwin davinci dewdney dijkstra easley edison einstein elion engelbart euclid euler faraday fermat fermi feynman franklin galileo gates goldberg goodall hamilton hawking heisenberg hermann hodgkin hoover hopper hypatia jackson jang jemison johnson joliot jones kalam kapitsa kare keller kepler khorana kirch knuth lalande lamarr lamport leakey leavitt lederberg lichterman liskov lovelace lumiere mahavira margulis matsumoto maxwell mayer mccarthy mcclintock meitner mendel mendeleev mestorf mirzakhani moore morse murdock napier nash neumann newton nightingale nobel noether northcutt noyce panini pare pascal pasteur payne perlman pike poincare poitras ptolemy raman ramanujan rhodes ride ritchie roentgen rosalind rubin saha sammet sanderson satoshi shannon shaw shirley shockley shtern sinoussi snyder solomon spence stonebraker swanson swartz swirles tereshkova tesla tharp thompson torvalds tu turing varahamihira vaughan visvesvaraya volhard villani wescoff wilbur wiles williams williamson wilson wing wozniak wright wu yalow yonath zhukovsky".split(
      " ",
    );

  /* ------------------------------------------------------------ how the engine writes times and sizes */
  // go-units HumanDuration
  function duration(ms) {
    const s = Math.floor(ms / 1000);
    if (s < 1) return "Less than a second";
    if (s === 1) return "1 second";
    if (s < 60) return `${s} seconds`;
    const min = Math.floor(s / 60);
    if (min === 1) return "About a minute";
    if (min < 60) return `${min} minutes`;
    const h = Math.floor(s / 3600 + 0.5);
    if (h === 1) return "About an hour";
    if (h < 48) return `${h} hours`;
    if (h < 24 * 14) return `${Math.floor(h / 24)} days`;
    if (h < 24 * 60) return `${Math.floor(h / 24 / 7)} weeks`;
    if (h < 24 * 730) return `${Math.floor(h / 24 / 30)} months`;
    return `${Math.floor(h / 24 / 365)} years`;
  }
  const UNITS = ["B", "kB", "MB", "GB", "TB"];
  function size(bytes, digits = 3) {
    let i = 0;
    let n = bytes;
    while (n >= 1000 && i < UNITS.length - 1) {
      n /= 1000;
      i++;
    }
    return Number(n.toPrecision(digits)) + UNITS[i];
  }
  function bytes(text) {
    const m = /^([\d.]+)\s*([kMGT]?)i?B?$/i.exec(String(text || 0));
    return m ? Math.round(Number(m[1]) * 1000 ** " kmgt".indexOf((m[2] || " ").toLowerCase())) : 0;
  }
  /** The layers of an image as short IDs, the lowest first: system images are one layer, the others a few. */
  function layers(img) {
    const { meta } = img;
    const one = meta.kind === "tool" && bytes(meta.size) < 200e6 && !meta.history;
    const n = one ? 1 : 2 + (U.hash("layers" + img.id) % 6) + (bytes(meta.size) > 300e6 ? 2 : 0);
    return Array.from({ length: n }, (_, i) => U.hex(`layer:${i}:${img.id}`, 12));
  }
  /** The digest by which a registry knows an image; "" for a name that has never been pushed or pulled. */
  const digestOf = (img) => img.digest || (img.tagged || img.meta.pulled === false ? "" : IG.images.digest(img.ref));
  /** What a container runs, as `docker ps` puts it: an argument with a space gets quotes. */
  const commandText = (argv) => argv.map((x, i) => (i && /\s/.test(x) ? `'${x}'` : x)).join(" ");

  class Docker {
    constructor(world) {
      this.world = world;
      this.images = []; // {ref, id, meta, created}: every name of an image is an entry
      this.list = []; // the containers, in the order they were made
      this.nets = {}; // name → {name, id, driver, net (172.N), created, internal, labels}
      this.volumes = {}; // name → {name, created, labels, anonymous}: the files are in DATA on the host
      this.logins = {};
      this.cache = new Set(); // the steps of builds
      this.events = [];
      this.seq = 1;
      for (const [name, driver] of [
        ["bridge", "bridge"],
        ["host", "host"],
        ["none", "null"],
      ])
        this.addNetwork(name, { driver });
    }
    get enabled() {
      return this.world.features.has("docker");
    }
    get host() {
      return this.world.hosts.bastion;
    }
    event(type, action, name, o = {}) {
      this.events.push(Object.assign({ at: this.world.now(), type, action, name }, o));
      if (this.events.length > 300) this.events.shift();
    }

    /* ------------------------------------------------------------ images */
    norm(ref) {
      const p = IG.images.parse(ref);
      return p.host ? p.full : p.short;
    }
    findImage(ref) {
      if (!ref) return null;
      const key = this.norm(ref);
      const id = ref.replace(/^sha256:/, "");
      return (
        this.images.find((i) => i.ref === key) ||
        (/^[0-9a-f]{4,}$/.test(id) &&
          this.images.find((i) => this.imageHash(i).startsWith(id) || i.id.startsWith(id))) ||
        null
      );
    }
    /** The whole sha256 of an image; its ID is the beginning. */
    imageHash(img) {
      return img.id + U.hex("sha" + img.id, 64 - img.id.length);
    }
    addLocal(ref, meta, created) {
      const key = this.norm(ref);
      const id = meta.imageId || IG.images.id(key + (meta.buildSeed || ""));
      const old = this.images.find((i) => i.ref === key);
      this.images = this.images.filter((i) => i !== old);
      // the image that had this name stays without one
      if (old && old.id !== id && !this.images.some((i) => i.id === old.id))
        this.images.push(Object.assign({}, old, { ref: "<none>:<none>" }));
      const img = { ref: key, id, meta, created: created || this.world.stamp() };
      this.images.push(img);
      return img;
    }
    /** An image without a name (docker build without -t). had: the same image, where it is there already. */
    addDangling(meta, had) {
      if (had) return had;
      const img = { ref: "<none>:<none>", id: meta.imageId, meta, created: this.world.stamp() };
      this.images.push(img);
      return img;
    }
    pull(ref) {
      const r = this.world.pullImage(ref, this.logins);
      if (!r.ok) return r;
      const meta = U.clone(r.meta);
      meta.imageId = r.id || IG.images.id(this.norm(ref));
      const had = this.images.find((i) => i.ref === this.norm(ref));
      if (had && had.id === meta.imageId) return { ok: true, image: had, known: true };
      this.event("image", "pull", this.norm(ref));
      const image = this.addLocal(ref, meta, this.world.now() - 12 * 86400e3);
      image.digest = r.digest;
      return { ok: true, image };
    }
    usersOf(img) {
      return this.containers.filter((c) => c.imageId === img.id);
    }
    /** Takes a name off an image; with the last one the image goes too. Returns what `docker rmi` prints. */
    removeImage(img, one = true) {
      const out = [];
      const all = one ? [img] : this.images.filter((i) => i.id === img.id);
      for (const i of all) {
        if (i.ref !== "<none>:<none>") out.push(`Untagged: ${i.ref}`);
        this.images = this.images.filter((x) => x !== i);
      }
      if (!this.images.some((i) => i.id === img.id)) {
        if (digestOf(img) && img.ref !== "<none>:<none>")
          out.push(`Untagged: ${img.ref.replace(/:[^:/]*$/, "")}@${digestOf(img)}`);
        out.push(`Deleted: sha256:${this.imageHash(img)}`);
        this.event("image", "delete", "sha256:" + this.imageHash(img));
      }
      return out;
    }
    dangling() {
      return this.images.filter((i) => i.ref === "<none>:<none>");
    }

    /* ------------------------------------------------------------ networks */
    get networks() {
      return Object.keys(this.nets);
    }
    addNetwork(name, o = {}) {
      const used = Object.values(this.nets).map((n) => n.net);
      let net = 17;
      while (used.includes(net)) net++;
      this.nets[name] = {
        name,
        id: U.hex("netfull" + name + (name in this.nets ? this.seq : ""), 64),
        driver: o.driver || "bridge",
        net: /^(host|null)$/.test(o.driver) ? null : net,
        subnet: o.subnet || null,
        created: this.world.stamp ? this.world.stamp() : 0,
        internal: !!o.internal,
        labels: o.labels || {},
      };
      return this.nets[name];
    }
    findNetwork(n) {
      return this.nets[n] || Object.values(this.nets).find((x) => n.length >= 3 && x.id.startsWith(n)) || null;
    }
    subnetOf(net) {
      const n = this.nets[net];
      if (!n || !n.net) return null;
      const base = n.subnet ? n.subnet.replace(/\.\d+\/\d+$/, "") : `172.${n.net}.0`;
      return {
        subnet: n.subnet || `172.${n.net}.0.0/16`,
        gateway: `${base}.1`,
        base,
        bits: n.subnet ? Number(n.subnet.split("/")[1]) : 16,
      };
    }
    // the networks a container is attached to: the one it was started on, plus any added by `docker network connect`
    netsOf(c) {
      return [c.network].concat(c.extraNets || []).filter(Boolean);
    }
    membersOf(net) {
      return this.containers.filter((c) => this.netsOf(c).includes(net));
    }
    ipOf(c, net) {
      return (c.ips && c.ips[net]) || "";
    }
    // the first free address of a network
    giveIp(c, net) {
      const s = this.subnetOf(net);
      if (!s) return;
      if (c.fixedIps && c.fixedIps[net]) return void (c.ips[net] = c.fixedIps[net]);
      const taken = this.list.filter((x) => x !== c).map((x) => this.ipOf(x, net));
      let n = 2;
      while (taken.includes(`${s.base}.${n}`)) n++;
      c.ips[net] = `${s.base}.${n}`;
    }
    connect(net, c, /** @type {any} */ { aliases = [], ip } = {}) {
      c.extraNets = c.extraNets.concat(net);
      (c.aliases = c.aliases || {})[net] = aliases;
      if (ip) (c.fixedIps = c.fixedIps || {})[net] = ip;
      if (c.status === "running") {
        this.giveIp(c, net);
        const v = c.inside.vfs;
        v.write("/etc/hosts", `${v.read("/etc/hosts") || ""}${this.ipOf(c, net)}\t${c.hostname}\n`);
      }
      this.event("network", "connect", net, { container: c.id });
    }
    disconnect(net, c) {
      if (c.network === net) {
        c.network = c.extraNets[0] || "none";
        c.extraNets = c.extraNets.slice(1);
      } else c.extraNets = c.extraNets.filter((n) => n !== net);
      delete c.ips[net];
      this.event("network", "disconnect", net, { container: c.id });
    }
    removeNetwork(name) {
      for (const c of this.list) if (this.netsOf(c).includes(name)) this.disconnect(name, c);
      delete this.nets[name];
      this.event("network", "destroy", name);
    }
    aliasesOf(c, net) {
      return (net && c.aliases && c.aliases[net]) || [];
    }
    // a name resolves only on user-defined networks (the default bridge has no DNS, as in the real Engine)
    resolveInNet(host, network) {
      const nets = [].concat(network).filter((n) => n && n !== "bridge");
      if (!nets.length) return null;
      return (
        this.containers.find((c) => {
          if (c.status !== "running" && c.status !== "paused") return false;
          const shared = this.netsOf(c).filter((n) => nets.includes(n));
          return shared.some(
            (n) =>
              [c.service, c.name, c.hostname, c.id.slice(0, 12)].includes(host) || this.aliasesOf(c, n).includes(host),
          );
        }) || null
      );
    }
    /** The address that a name has for a container. */
    addressFor(c, name) {
      const nets = this.netsOf(c);
      const t = this.resolveInNet(name, nets);
      if (!t) return null;
      const net = this.netsOf(t).find((n) => n !== "bridge" && nets.includes(n));
      return this.ipOf(t, net);
    }
    /** The host as a container sees it. */
    gatewayFor(c) {
      const net = this.subnetOf(this.netsOf(c).find((n) => this.subnetOf(n)));
      return net ? net.gateway : "172.17.0.1";
    }
    byIp(ip) {
      return this.containers.find((c) => Object.values(c.ips || {}).includes(ip)) || null;
    }

    /* ------------------------------------------------------------ volumes: folders of the host */
    addVolume(name, o = {}) {
      const v = (this.volumes[name] = Object.assign(
        { name, created: this.world.stamp(), labels: {}, anonymous: false },
        o,
      ));
      this.host.vfs.mkdirp(`${DATA}/${name}/_data`, { ownParents: true, owner: "root" });
      const top = this.host.vfs.node("/var/lib/docker");
      if (top) top.mode = 0o710;
      return v;
    }
    volumePath(name) {
      return `${DATA}/${name}/_data`;
    }
    volumeUsers(name) {
      return this.containers.filter((c) => c.mounts.some((m) => m.type === "volume" && m.name === name));
    }
    removeVolume(name) {
      delete this.volumes[name];
      const p = `${DATA}/${name}`;
      if (this.host.vfs.exists(p)) this.host.vfs.remove(p, true);
    }

    /* ------------------------------------------------------------ containers */
    get containers() {
      this.settle();
      return this.list;
    }
    // what has happened since the last look: programs that have ended, restarts
    settle() {
      if (this.busy) return;
      this.busy = true;
      try {
        for (const c of this.list.slice()) this.catchUp(c, this.world.now());
      } finally {
        this.busy = false;
      }
    }
    catchUp(c, now) {
      for (let turn = 0; ; turn++) {
        if (c.status === "restarting") {
          if (now < c.restartAt) return;
          if (turn > 12) {
            // it has been failing for long: the same again and again until now
            const round = Math.max(1000, c.delay + (c.run ? c.run.ms : 0));
            const n = Math.floor((now - c.restartAt) / round);
            c.restarts += n;
            c.restartAt += n * round;
            if (now < c.restartAt) return;
          }
          this.launch(c, c.restartAt);
          continue;
        }
        if (c.status !== "running" || !c.run) return;
        const end = c.startedAt + c.run.ms;
        if (!(now >= end)) return;
        this.ended(c, end, c.run.code);
      }
    }
    // the program of a container has ended by itself
    ended(c, at, code) {
      const { name, max } = c.restart;
      const long = at - c.startedAt >= 10000;
      this.close(c, at, code);
      const again =
        name === "always" ||
        name === "unless-stopped" ||
        (name === "on-failure" && code !== 0 && !(max && c.restarts >= max));
      if (again) {
        c.delay = long || !c.delay ? 100 : Math.min(60000, c.delay * 2);
        c.status = "restarting";
        c.restartAt = at + c.delay;
        c.restarts++;
      } else if (c.autoRemove && !c.held) this.remove(c);
    }
    close(c, at, code) {
      c.status = "exited";
      c.exitCode = code;
      c.finishedAt = at;
      c.ips = {};
      c.log = c.log.filter((l) => l.at <= at); // what a loop would have printed later
      if (c.inside) c.inside.listen = [];
      if (c.run && c.run.signal) c.run.signal("KILL");
      this.event("container", "die", c.name, { image: c.imageRef, exitCode: code });
    }
    byName(name) {
      if (!name) return null;
      const n = name.replace(/^\//, "");
      const all = this.containers;
      return all.find((c) => c.name === n) || all.find((c) => c.id.startsWith(n)) || null;
    }
    freeName() {
      for (let k = 0; ; k++) {
        const h = U.hash(`name${this.seq}:${k}:${this.world.now()}`);
        const name = `${LEFT[h % LEFT.length]}_${RIGHT[Math.floor(h / 97) % RIGHT.length]}`;
        if (!this.list.some((c) => c.name === name) && name !== "boring_wozniak") return name;
      }
    }
    /** A new container. o: {name, image, env, ports, network, cmd, entry, user, workdir, mounts, …} */
    create(o) {
      const id = U.hex("ctr:" + o.name + this.seq++ + this.world.now(), 64);
      const conf = IG.inside.config(o.image.meta);
      const c = Object.assign(
        {
          id,
          status: "created",
          log: [], // {at, text, err}: what the program printed
          ports: [],
          network: "bridge",
          extraNets: [],
          ips: {},
          created: this.world.stamp(),
          restart: { name: "no", max: 0 },
          restarts: 0,
          labels: {},
          mounts: [],
          hosts: [],
          exitCode: 0,
        },
        o,
      );
      if (!c.name) c.name = this.freeName();
      c.hostname = o.hostname || (o.network === "host" ? this.host.name : id.slice(0, 12));
      c.entry = o.entry || conf.entry;
      // --entrypoint takes the image's CMD away too
      c.cmd = o.cmd && o.cmd.length ? o.cmd : o.entry ? [] : conf.cmd;
      c.env = Object.assign({}, conf.env, o.env || {});
      c.user = o.user || (conf.user === "root" ? "" : conf.user);
      c.workdir = o.workdir || conf.workdir;
      c.labels = Object.assign({}, o.image.meta.labels, o.labels);
      c.imageRef = o.imageRef || o.image.ref;
      c.imageId = o.image.id;
      c.meta = o.image.meta;
      c.health = o.health === undefined ? c.meta.health || null : o.health;
      for (const at of conf.volumes)
        if (!c.mounts.some((m) => m.target === at)) {
          const name = U.hex(`vol:${id}:${at}`, 64);
          this.addVolume(name, { anonymous: true });
          c.mounts.push({ type: "volume", name, source: this.volumePath(name), target: at, ro: false });
        }
      this.list.push(c);
      this.event("container", "create", c.name, { image: c.imageRef });
      return c;
    }
    /** The container's own small host; made at the first start, its files stay until the container is removed. */
    open(c, at) {
      const nets = this.netsOf(c);
      c.ips = {};
      for (const n of nets) this.giveIp(c, n);
      const ip = this.ipOf(c, c.network) || (c.network === "host" ? this.host.ip : "127.0.0.1");
      const hosts = c.network === "host" ? [] : [[ip, c.hostname]];
      const resolv = nets.some((n) => !/^(bridge|host|none)$/.test(n))
        ? "nameserver 127.0.0.11\noptions ndots:0\n"
        : this.host.vfs.read("/run/systemd/resolve/resolv.conf") || "nameserver 10.0.0.2\nsearch lab.local\n";
      if (!c.inside) {
        const main = () => {
          const p = c.run || {};
          if (p.server) return p.server.procs;
          return [
            [
              c.inside ? c.inside.account(c.user || "root") || "root" : "root",
              commandText(c.argv || c.entry.concat(c.cmd)),
            ],
          ];
        };
        c.inside = new IG.Inside(this.world, {
          name: c.hostname,
          container: c.id,
          ip,
          image: { ref: c.imageRef, meta: c.meta },
          env: c.env,
          user: c.user,
          workdir: c.workdir,
          mounts: c.mounts.map((m) => this.mountOf(c, m)),
          hosts: hosts.concat(c.hosts),
          resolv,
          readOnly: c.readOnly,
          created: at,
          built: (this.images.find((i) => i.id === c.imageId) || {}).created,
          on: this.host,
          procs: main,
          job: () => c.run,
          end: (code) => this.ended(c, this.world.now(), code),
          room: () => c.memory || 0,
          full: () => {
            c.oomKilled = true;
            this.event("container", "oom", c.name, { image: c.imageRef });
          },
          since: () => c.startedAt,
        });
        if (c.workdir && !c.inside.vfs.exists(c.workdir)) c.inside.vfs.mkdirp(c.workdir);
      } else {
        c.inside.ip = ip;
        c.inside.readdress(hosts.concat(c.hosts), resolv);
      }
      const inner = (n) => n === "none" || !!(this.nets[n] || {}).internal;
      c.inside.isolated = [c.network].concat(c.extraNets).every(inner);
      const peer = this.peerOf(c);
      c.inside.net = c.network === "host" ? this.host : peer && peer.inside;
      return c.inside;
    }
    /** The files of a container, running or not. */
    filesOf(c) {
      if (c.inside) return c.inside;
      const box = this.open(c, this.world.stamp());
      c.ips = {};
      return box;
    }
    // --network container:web: the container whose network this one uses
    peerOf(c) {
      const [, of] = /^container:(.*)/.exec(c.network) || [];
      return of ? this.list.find((x) => x.name === of || x.id.startsWith(of)) || null : null;
    }
    // where the files of a mount are: {at, nodes, src, ro, from}
    mountOf(c, m) {
      if (m.type === "tmpfs")
        return { at: m.target, nodes: new VFS({ clock: () => this.world.now() }).nodes, src: "/", type: "tmpfs" };
      const v = this.host.vfs;
      if (m.type === "volume" && !this.volumes[m.name]) this.addVolume(m.name);
      if (!v.exists(m.source)) v.mkdirp(m.source, { owner: "root" }); // docker makes the folder, as root
      const src = v.real(m.source) || m.source;
      return { at: m.target, nodes: v.nodes, src, ro: m.ro, from: this.host, fill: m.type === "volume", type: m.type };
    }
    /** `docker start`. Returns why the container cannot start, in the words of the daemon, or null. */
    begin(c) {
      if (c.status === "running" || c.status === "restarting") return null;
      if (c.status === "paused") return "cannot start a paused container, try unpause instead";
      for (const n of this.netsOf(c)) {
        const [, of] = /^container:(.*)/.exec(n) || [];
        if (of === undefined) {
          if (!this.nets[n]) return `network ${n} not found`;
          continue;
        }
        const peer = this.peerOf(c);
        if (!peer) return `No such container: ${of}`;
        if (peer.status !== "running") return `cannot join network of a non running container: ${peer.id}`;
      }
      const port = this.portProblem(c);
      if (port) return port;
      const no = this.start(c);
      return (
        no &&
        (no.text.startsWith("exec: ")
          ? `failed to create task for container: failed to create shim task: OCI runtime create failed: runc create failed: unable to start container process: ${no.text}: unknown`
          : no.text)
      );
    }
    /** systemctl stop docker, systemctl start docker: the containers stop with the engine, some start with it again. */
    power(on) {
      if (!on)
        for (const c of this.containers.filter((x) => /^(running|paused|restarting)$/.test(x.status))) {
          this.stop(c);
          c.stopped = false;
        }
      else
        for (const c of this.list.slice())
          if (c.restart.name === "always" || (c.restart.name === "unless-stopped" && !c.stopped)) this.begin(c);
    }
    /** Starts the program of a container. Returns why it cannot start: {code, text}, or null. */
    start(c, at = this.world.stamp()) {
      c.restarts = 0;
      c.delay = 0;
      c.stopped = false;
      return this.launch(c, at);
    }
    launch(c, at) {
      const again = !!c.startedAt;
      const h = this.open(c, at);
      c.oomKilled = false;
      const argv = IG.inside.commandLine(c.meta, h, c.entry, c.cmd);
      c.argv = argv;
      const user = c.user ? h.account(c.user) : "root";
      const no = !user
        ? { code: 126, text: `unable to find user ${c.user.split(":")[0]}: no matching entries in passwd file` }
        : !argv.length
          ? { code: 125, text: "no command specified" }
          : h.refuses(argv[0], user, c.workdir, c.env.PATH);
      if (no) {
        c.exitCode = no.code;
        c.ips = {};
        c.problem = no;
        return no;
      }
      Object.assign(c, {
        status: "running",
        exitCode: 0,
        startedAt: at,
        finishedAt: null,
        problem: null,
        checked: null,
        run: null,
      });
      this.event("container", "start", c.name, { image: c.imageRef });
      // docker run -it … sh: the terminal reads what is typed, the program goes on until then
      if (c.tty && IG.inside.reads(argv)) {
        c.run = { ms: Infinity, code: 0, typed: true };
        return null;
      }
      c.run = IG.processOf(this.world, h, argv, {
        at,
        user: c.user,
        cwd: c.workdir,
        tty: c.tty,
        stdin: c.input || "",
        log: c.log,
        again,
      });
      if (c.log.length > 6000) c.log.splice(0, c.log.length - 6000);
      return null;
    }
    /* `docker stop` asks the program to end (SIGTERM). As process 1 it only does if it is made for that: a shell or
     * sleep is killed after the ten seconds. Returns how long it took. */
    stop(c, seconds = 10) {
      if (!/^(running|paused|restarting)$/.test(c.status)) return 0;
      c.stopped = true;
      if (c.status === "restarting") {
        c.status = "exited";
        return 0;
      }
      const server = c.run && c.run.server;
      const own = server && server.ask ? server.ask("TERM") : ((server && server.stops) ?? undefined);
      const code = own === undefined ? (c.init ? 143 : null) : own;
      if (server && server.bye) server.bye();
      const ms = code === null ? seconds * 1000 : 200;
      this.close(c, this.world.now() + ms, code === null ? 137 : code);
      this.event("container", "stop", c.name, { image: c.imageRef });
      return ms;
    }
    kill(c, signal = "KILL") {
      const sig = signal.replace(/^SIG/, "").toUpperCase();
      this.event("container", "kill", c.name, { image: c.imageRef });
      if (/^(9|KILL)$/.test(sig)) {
        c.stopped = true;
        this.close(c, this.world.now(), 137);
      } else if (/^(HUP|1|USR1|USR2|WINCH|CONT|0)$/.test(sig)) return;
      else this.stop(c, Infinity);
    }
    remove(c, volumes = c.autoRemove) {
      if (c.run && c.run.signal) c.run.signal("KILL");
      this.list = this.list.filter((x) => x !== c);
      if (volumes)
        for (const m of c.mounts)
          if (
            m.type === "volume" &&
            (this.volumes[m.name] || {}).anonymous &&
            !this.list.some((x) => x.mounts.some((y) => y.name === m.name))
          )
            this.removeVolume(m.name);
      this.event("container", "destroy", c.name, { image: c.imageRef });
    }
    /** The log of a container up to now, line by line: {at, text, err}. */
    linesOf(c) {
      this.settle();
      return IG.inside.linesOf(c.log, this.world.now());
    }
    portInUse(port, except) {
      return this.containers.find(
        (c) => c !== except && /^(running|paused|restarting)$/.test(c.status) && c.ports.some((p) => p.host === port),
      );
    }
    /** Why a published port is not free, in the words of the engine. */
    portProblem(c, ports = c.ports) {
      for (const p of ports) {
        const head = `driver failed programming external connectivity on endpoint ${c.name} (${U.hex(c.name, 64)}): `;
        if (this.portInUse(p.host, c))
          return `${head}Bind for ${p.ip || "0.0.0.0"}:${p.host} failed: port is already allocated`;
        const other = this.host
          .sockets()
          .find((s) => s.port === p.host && s.svc !== "docker" && s.proto.startsWith("tcp") && !/^127\./.test(s.addr));
        if (other)
          return `${head}failed to bind port ${p.ip || "0.0.0.0"}:${p.host}/tcp: Error starting userland proxy: listen tcp4 ${p.ip || "0.0.0.0"}:${p.host}: bind: address already in use`;
      }
      return null;
    }
    freePort() {
      let p = 32768;
      while (this.list.some((c) => c.ports.some((x) => x.host === p))) p++;
      return p;
    }

    /* ------------------------------------------------------------ health */
    /* HEALTHCHECK runs in the container every `interval`: healthy after the first success, unhealthy after
     * `retries` failures in a row. {status, failing, log} or null. */
    healthOf(c) {
      if (!c.health || c.health.none || c.status !== "running") return null;
      const { interval = 30000, retries = 3, startPeriod = 0, test } = c.health;
      const past = this.world.now() - c.startedAt;
      const n = Math.floor(past / interval);
      if (!c.checked || c.checked.n !== n) {
        const at = c.startedAt + n * interval;
        const job = n ? IG.processOf(this.world, c.inside, test, { at, user: c.user, cwd: c.workdir }) : null;
        const fails = !!job && job.code !== 0;
        const before = Math.max(0, Math.floor((startPeriod - 1) / interval));
        const was = c.checked && !c.checked.fails ? c.checked.n : 0;
        const failing = fails ? Math.max(1, n - Math.max(was, before)) : 0;
        c.checked = {
          n,
          fails,
          failing,
          status: !n
            ? "starting"
            : !fails
              ? "healthy"
              : failing >= retries
                ? "unhealthy"
                : was
                  ? "healthy"
                  : "starting",
          log: job ? [{ at, code: job.code, text: job.log.map((l) => l.text).join("") }] : [],
        };
      }
      return c.checked;
    }

    /* ------------------------------------------------------------ what `docker ps` shows */
    statusText(c) {
      const now = this.world.now();
      if (c.status === "running" || c.status === "paused") {
        const h = this.healthOf(c);
        const more =
          c.status === "paused"
            ? " (Paused)"
            : h
              ? ` (${h.status === "starting" ? "health: starting" : h.status})`
              : "";
        return `Up ${duration(now - c.startedAt)}${more}`;
      }
      const ago = `${duration(Math.max(0, now - (c.finishedAt || c.startedAt || c.created)))} ago`;
      if (c.status === "restarting") return `Restarting (${c.exitCode}) ${ago}`;
      return c.status === "exited" ? `Exited (${c.exitCode}) ${ago}` : "Created";
    }
    portsText(c) {
      if (c.status !== "running" && c.status !== "paused") return "";
      const own = [c.meta.expose || c.meta.port].concat(c.expose || []).filter(Boolean);
      const out = c.ports.map((p) => `${p.ip || "0.0.0.0"}:${p.host}->${p.container}/${p.proto || "tcp"}`);
      for (const p of new Set(own)) if (!c.ports.some((x) => x.container === p)) out.push(`${p}/tcp`);
      return out.join(", ");
    }
    /** What runs in it, as `docker ps` shows it. */
    commandOf(c, whole = false) {
      const text = commandText(c.entry.concat(c.cmd));
      return whole || text.length <= 20 ? text : text.slice(0, 19) + "…";
    }

    /* ------------------------------------------------------------ requests */
    // to a port of a container: whatever listens there answers
    reach(c, port, req, src) {
      const target = { kind: "container", name: c.name };
      const no = (text) => ({ error: text, target });
      if (c.status !== "running")
        return no(`curl: (28) Failed to connect to ${req.host} port ${req.port} after 10002 ms: Timeout was reached`);
      const sock = c.inside && c.inside.net ? null : this.socketOf(c, port, src);
      if (!sock) return null;
      const r = sock.serve ? sock.serve(Object.assign({}, req, { inner: port }), src) : null;
      return r ? Object.assign({ target }, r) : no("curl: (52) Empty reply from server");
    }
    /** What listens on a port of a container; a program on 127.0.0.1 answers only in the container itself. */
    socketOf(c, port, src) {
      if (!c.inside || c.status !== "running") return null;
      return (
        (c.inside.net || c.inside)
          .sockets()
          .find(
            (s) => s.port === port && s.proto.startsWith("tcp") && (src === "127.0.0.1" || !/^127\./.test(s.addr)),
          ) || null
      );
    }
    /** A container by the port that it has published: {c, port}, or null. */
    published(port) {
      const c = this.enabled && this.portInUse(port);
      return c ? { c, port: c.ports.find((p) => p.host === port).container } : null;
    }
    hostHttp(req) {
      const none = {
        error: `curl: (7) Failed to connect to ${req.host} port ${req.port} after 0 ms: Couldn't connect to server`,
      };
      const c = this.enabled && this.portInUse(req.port);
      if (!c) return none;
      const map = c.ports.find((p) => p.host === req.port);
      return (
        this.reach(c, map.container, req, this.gatewayFor(c)) || {
          error: "curl: (56) Recv failure: Connection reset by peer",
          target: { kind: "container", name: c.name },
        }
      );
    }
    /** From one container: itself, the others by name or address, the host by its address on the network. */
    containerNetHttp(req, name) {
      const me = this.byName(name);
      if (!me) return null;
      const refused = {
        error: `curl: (7) Failed to connect to ${req.host} port ${req.port} after 0 ms: Couldn't connect to server`,
      };
      const from = this.peerOf(me) || me;
      if (from.network === "host") return this.world.route(req, { kind: "host", host: this.host.name });
      if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0)$/.test(req.host))
        return this.reach(from, req.port, req, "127.0.0.1") || refused;
      const nets = this.netsOf(from);
      const known = from.inside && this.world.hostsFile(from.inside, req.host);
      const gate = nets.map((n) => this.subnetOf(n)).find((s) => s && s.gateway === (known || req.host));
      if (gate)
        return this.world.route(Object.assign({}, req, { host: "localhost" }), { kind: "host", host: this.host.name });
      const byIp = this.byIp(known || req.host);
      const target =
        (byIp && this.netsOf(byIp).some((n) => nets.includes(n)) && byIp) || this.resolveInNet(req.host, nets);
      if (!target) return null;
      const net = this.netsOf(target).find((n) => nets.includes(n));
      return this.reach(target, req.port, req, this.ipOf(from, net) || "172.17.0.1") || refused;
    }
  }

  IG.Docker = Docker;
  IG.docker = { duration, size, bytes, layers, digestOf, commandText, DATA };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
