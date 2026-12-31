/* AWS simulation: an account with EC2 instances + security groups, S3 buckets with Block Public Access and EKS
 * clusters. The aws command that looks at it is cmd/aws.js. */
(function (IG) {
  "use strict";
  const U = IG.util;

  function ipToInt(ip) {
    return ip.split(".").reduce((n, o) => (n << 8) + Number(o), 0) >>> 0;
  }
  function inCidr(ip, cidr) {
    const [net, bits] = cidr.split("/");
    const b = Number(bits);
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip) || !/^\d+\.\d+\.\d+\.\d+$/.test(net)) return false;
    const mask = b === 0 ? 0 : (~0 << (32 - b)) >>> 0;
    return (ipToInt(ip) & mask) === (ipToInt(net) & mask);
  }

  class AWS {
    constructor(world, o = {}) {
      this.world = world;
      this.account = o.account || "123456789012";
      this.region = o.region || "ap-northeast-1";
      this.userName = o.userName || "operator";
      this.instances = [];
      this.sgs = {};
      this.buckets = {};
      this.eks = {};
      // the access key of ~/.aws/credentials: the one of AWS's own documentation, so nobody takes it for a real one
      this.keys = { AKIAIOSFODNN7EXAMPLE: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" };
      const { bastion } = world.hosts;
      if (bastion) this.configure(bastion);
    }
    /** What `aws configure` has written on a machine. */
    configure(host) {
      const own = { owner: host.user, group: host.primaryGroup(host.user) };
      const dir = `${host.home}/.aws`;
      const [[id, secret]] = Object.entries(this.keys);
      host.vfs.mkdirp(dir, { ...own, mode: 0o775 });
      host.vfs.write(`${dir}/config`, `[default]\nregion = ${this.region}\noutput = json\n`, { ...own, mode: 0o600 });
      const keys = `[default]\naws_access_key_id = ${id}\naws_secret_access_key = ${secret}\n`;
      host.vfs.write(`${dir}/credentials`, keys, { ...own, mode: 0o600 });
    }
    get enabled() {
      return this.world.features.has("aws");
    }
    arn(kind, rest) {
      return `arn:aws:${kind}:${this.region}:${this.account}:${rest}`;
    }
    addSG(sg) {
      this.sgs[sg.id] = Object.assign({ vpc: "vpc-0a1b2c3d4e5f60718", ingress: [], description: sg.name }, sg);
      return this.sgs[sg.id];
    }
    addInstance(i) {
      const inst = Object.assign(
        {
          type: "t3.small",
          state: "running",
          az: this.region + "a",
          ami: "ami-0d52744d6551d851e",
          listen: [],
          sgIds: [],
          launched: this.world.now() - 21 * 86400e3,
        },
        i,
      );
      inst.publicDns = inst.publicIp
        ? `ec2-${inst.publicIp.replace(/\./g, "-")}.${this.region}.compute.amazonaws.com`
        : "";
      this.instances.push(inst);
      return inst;
    }
    addBucket(b) {
      this.buckets[b.name] = Object.assign(
        {
          region: this.region,
          objects: {},
          pab: {
            BlockPublicAcls: false,
            IgnorePublicAcls: false,
            BlockPublicPolicy: false,
            RestrictPublicBuckets: false,
          },
          policyPublic: false,
          created: this.world.now() - 90 * 86400e3,
        },
        b,
      );
      return this.buckets[b.name];
    }
    bucketPublic(b) {
      return b.policyPublic && !b.pab.RestrictPublicBuckets;
    }
    dns(name) {
      const i = this.instances.find((x) => x.publicDns === name);
      if (i) return i.publicIp;
      if (/\.amazonaws\.com$/.test(name)) return "52.219." + (U.hash(name) % 200) + "." + (U.hash(name + 1) % 200);
      return null;
    }
    http(req, from) {
      const srcIp =
        from.kind === "host" && this.world.hosts[from.host]
          ? this.world.hosts[from.host].publicIp || this.world.hosts[from.host].ip
          : "10.0.1.20";
      const inst = this.instances.find((x) => x.publicIp === req.host || x.publicDns === req.host);
      if (inst) {
        const timeout = {
          error: `curl: (28) Failed to connect to ${req.host} port ${req.port} after 10002 ms: Timeout was reached`,
          target: { kind: "ec2", id: inst.id },
        };
        if (inst.state !== "running") return timeout;
        const allowed = inst.sgIds.some((id) =>
          (this.sgs[id] ? this.sgs[id].ingress : []).some(
            (r) =>
              (r.proto === "-1" || r.proto === "tcp") &&
              req.port >= r.from &&
              req.port <= r.to &&
              r.cidrs.some((c) => inCidr(srcIp, c)),
          ),
        );
        if (!allowed) return timeout;
        if (!inst.listen.includes(req.port))
          return {
            error: `curl: (7) Failed to connect to ${req.host} port ${req.port} after 4 ms: Couldn't connect to server`,
            target: { kind: "ec2", id: inst.id },
          };
        if (req.port === 22)
          return {
            error: IG.t("curl: (1) Received HTTP/0.9 when not allowed\nℹ 22番は SSH です（SSH-2.0-OpenSSH_9.6）。"),
            target: { kind: "ec2", id: inst.id },
          };
        const r = IG.runtime.respond({ kind: "web", server: "nginx/1.26.2", body: inst.body }, req.path);
        return Object.assign({ target: { kind: "ec2", id: inst.id } }, r);
      }
      const m = req.host.match(/^([a-z0-9.-]+)\.s3(?:[.-]([a-z0-9-]+))?\.amazonaws\.com$/);
      let bucket, key;
      if (m && m[1] !== "s3") {
        bucket = m[1];
        key = req.path.replace(/^\//, "").split("?")[0];
      } else if (/^s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/.test(req.host)) {
        const parts = req.path.replace(/^\//, "").split("/");
        bucket = parts.shift();
        key = parts.join("/");
      }
      if (bucket !== undefined) {
        const b = this.buckets[bucket];
        const xml = (code, msg) =>
          `<?xml version="1.0" encoding="UTF-8"?>\n<Error><Code>${code}</Code><Message>${msg}</Message><RequestId>${U.hex(req.path, 16).toUpperCase()}</RequestId></Error>`;
        if (!b)
          return {
            status: 404,
            body: xml("NoSuchBucket", "The specified bucket does not exist"),
            target: { kind: "s3", bucket },
          };
        if (!this.bucketPublic(b))
          return { status: 403, body: xml("AccessDenied", "Access Denied"), target: { kind: "s3", bucket } };
        if (!key)
          return {
            status: 200,
            body: `<?xml version="1.0" encoding="UTF-8"?>\n<ListBucketResult><Name>${bucket}</Name>${Object.keys(
              b.objects,
            )
              .map((k) => `<Contents><Key>${k}</Key></Contents>`)
              .join("")}</ListBucketResult>`,
            target: { kind: "s3", bucket },
          };
        if (!(key in b.objects))
          return {
            status: 404,
            body: xml("NoSuchKey", "The specified key does not exist."),
            target: { kind: "s3", bucket },
          };
        return { status: 200, body: b.objects[key], target: { kind: "s3", bucket } };
      }
      return null;
    }
  }

  IG.AWS = AWS;
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
