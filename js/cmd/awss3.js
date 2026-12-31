/* aws s3 (ls, cp, mv, rm, sync, mb, rb) and aws s3api. What they say, and when, is that of the real CLI. */
(function (IG) {
  "use strict";
  const U = IG.util;
  const { VFS } = IG;
  const { PAGES, Stop, choice, options, refused, spec, stamp, struct, unknown, unsupported, usage } = IG.awsKit;

  /* ================================================================ S3 */
  const uri = (text) => {
    const m = /^s3:\/\/([^/]*)\/?([\s\S]*)$/.exec(String(text));
    return m && { bucket: m[1], key: m[2] };
  };
  const missing = (op) => refused("NoSuchBucket", op, "The specified bucket does not exist");
  const bucketOf = (x, name, op, wrap = (e) => e) => {
    const b = x.A.buckets[name];
    if (!b) throw wrap(missing(op));
    return b;
  };
  const SIZES = ["KiB", "MiB", "GiB", "TiB"];
  const human = (n) => {
    if (n < 1024) return `${n} Byte${n === 1 ? "" : "s"}`;
    let k = 0;
    let v = n / 1024;
    while (Math.round(v) >= 1024 && k < SIZES.length - 1) {
      v /= 1024;
      k++;
    }
    return `${v.toFixed(1)} ${SIZES[k]}`;
  };
  const bytes = (text) => new TextEncoder().encode(text).length;
  const day = (t) => new Date(t).toISOString().replace("T", " ").slice(0, 19);
  const changed = (b, key) => (b.times && b.times[key]) || b.created + 86400e3;
  const put = (x, b, key, text) => {
    b.objects[key] = text;
    (b.times = b.times || {})[key] = x.w.now();
  };
  /** ./notes.txt, ../../tmp/a: a file as seen from here */
  function seen(x, path) {
    const from = x.ctx.cwd.split("/").filter(Boolean);
    const to = VFS.parent(path).split("/").filter(Boolean);
    let same = 0;
    while (same < from.length && same < to.length && from[same] === to[same]) same++;
    const dir = [...from.slice(same).map(() => ".."), ...to.slice(same)].join("/") || ".";
    return `${dir}/${VFS.base(path)}`;
  }
  /** --exclude "*" --include "*.log": the last one that fits decides */
  function chosen(argv, base) {
    const rules = [];
    argv.forEach((a, i) => {
      const [, kind, value] = /^--(exclude|include)(?:=(.*))?$/s.exec(a) || [];
      if (kind) rules.push([kind === "include", value ?? argv[i + 1] ?? ""]);
    });
    const res = rules.map(([on, p]) => [on, new RegExp(`^${p.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*/g, "[\\s\\S]*").replace(/\?/g, ".")}$`)]); // prettier-ignore
    return (key) => {
      const name = key.startsWith(base) ? key.slice(base.length) : key;
      return res.reduce((on, [to, re]) => (re.test(name) ? to : on), true);
    };
  }
  const COPY = "recursive dryrun quiet only-show-errors no-progress follow-symlinks no-follow-symlinks exclude: include: acl: sse: sse-kms-key-id: storage-class: content-type: cache-control: metadata: grants+ size-only exact-timestamps delete force-glacier-transfer ignore-glacier-warnings request-payer: no-guess-mime-type expected-size:"; // prettier-ignore
  const PATHS = {
    cp: "<LocalPath> <S3Uri> or <S3Uri> <LocalPath> or <S3Uri> <S3Uri>",
    mv: "<LocalPath> <S3Uri> or <S3Uri> <LocalPath> or <S3Uri> <S3Uri>",
    sync: "<LocalPath> <S3Uri> or <S3Uri> <LocalPath> or <S3Uri> <S3Uri>",
    rm: "<S3Uri>",
  };
  function s3(x, argv) {
    const [cmd, ...rest] = argv;
    const OPS = {
      ls: "recursive human-readable summarize page-size: request-payer: bucket-name-prefix: bucket-region:",
      cp: COPY,
      mv: COPY,
      rm: COPY,
      sync: COPY,
      mb: "",
      rb: "force",
    };
    if (cmd === undefined) throw usage("the following arguments are required: subcommand");
    if (cmd === "presign" || cmd === "website") return unsupported(`aws s3 ${cmd}`, Object.keys(OPS));
    if (!(cmd in OPS))
      throw choice("subcommand", cmd, ["ls", "cp", "mv", "rm", "sync", "mb", "rb", "presign", "website"]);
    const two = ["cp", "mv", "sync"].includes(cmd);
    const { f, pos, rest: odd } = options(rest, spec(OPS[cmd]), { all: true, places: two ? 2 : 1 });
    if (pos.length < (two ? 2 : 1) && cmd !== "ls") throw usage(`the following arguments are required: ${cmd === "mb" || cmd === "rb" ? "path" : "paths"}`); // prettier-ignore
    if (odd.length) throw unknown(odd);
    if (cmd === "ls") return listed(x, f, pos[0]);
    if (cmd === "mb" || cmd === "rb") return bucket(x, cmd, f, pos[0]);
    const [src, dst] = [uri(pos[0]), two && pos[1] !== undefined ? uri(pos[1]) : null];
    if ((two && (pos.length < 2 || (!src && !dst))) || (cmd === "rm" && !src))
      throw new Stop(`\nusage: aws s3 ${cmd} ${PATHS[cmd]}\nError: Invalid argument type`, 252);
    return transfer(x, cmd, f, rest, pos, src, dst);
  }
  function listed(x, f, path) {
    const out = [];
    const all = { n: 0, size: 0 };
    const size = (n) => (f["human-readable"] ? human(n) : String(n)).padStart(10);
    let code = 0;
    const at = uri(path && !path.startsWith("s3://") ? `s3://${path}` : path || "s3://");
    if (!at.bucket) {
      for (const b of Object.values(x.A.buckets).sort((a, b) => (a.name < b.name ? -1 : 1)))
        out.push(`${day(b.created)} ${b.name}`);
    } else {
      const b = bucketOf(x, at.bucket, "ListObjectsV2");
      const keys = Object.keys(b.objects).filter((k) => k.startsWith(at.key)).sort(); // prettier-ignore
      const deep = (k) => !f.recursive && k.slice(at.key.length).includes("/");
      const dirs = new Set(keys.filter(deep).map((k) => k.slice(0, k.indexOf("/", at.key.length))));
      for (const d of dirs) out.push(`${"PRE".padStart(30)} ${d.split("/").pop()}/`);
      for (const k of keys.filter((n) => !deep(n))) {
        const n = bytes(b.objects[k]);
        all.n++;
        all.size += n;
        out.push(`${day(changed(b, k))} ${size(n)} ${f.recursive ? k : k.split("/").pop()}`);
      }
      if (at.key && !keys.length) code = 1;
    }
    if (f.summarize) out.push("", `Total Objects: ${all.n}`, `   Total Size: ${f["human-readable"] ? human(all.size) : all.size}`); // prettier-ignore
    return { stdout: out.length ? out.join("\n") + "\n" : "", code };
  }
  const OWNED = "Your previous request to create the named bucket succeeded and you already own it.";
  const TAKEN = "The requested bucket name is not available. The bucket namespace is shared by all users of the system. Please select a different name and try again."; // prettier-ignore
  const FULL = "The bucket you tried to delete is not empty";
  // somebody else in the world has these: a bucket's name is one of all accounts
  const ELSEWHERE = /^(my-?|test-?)?(assets|backups?|bucket|data|demo|dev|example|files|images|logs?|prod|sample|site|static|test|tmp|website)$/; // prettier-ignore
  function named(A, name, op, wrap) {
    if (!/^[a-zA-Z0-9.\-_]{1,255}$/.test(name))
      throw wrap(new Stop(`\nParameter validation failed:\nInvalid bucket name "${name}": Bucket name must match the regex "^[a-zA-Z0-9.\\-_]{1,255}$" or be an ARN matching the regex "^arn:(aws).*:(s3|s3-object-lambda):[a-z\\-0-9]*:[0-9]{12}:accesspoint[/:][a-zA-Z0-9\\-.]{1,63}$|^arn:(aws).*:s3-outposts:[a-z\\-0-9]+:[0-9]{12}:outpost[/:][a-zA-Z0-9\\-]{1,63}[/:]accesspoint[/:][a-zA-Z0-9\\-]{1,63}$"`, 252)); // prettier-ignore
    const good = /^(?!.*\.\.)(?!\d+(\.\d+){3}$)[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(name);
    if (!good) throw wrap(refused("InvalidBucketName", op, "The specified bucket is not valid."));
    if (A.buckets[name]) throw wrap(refused("BucketAlreadyOwnedByYou", op, OWNED));
    if (ELSEWHERE.test(name)) throw wrap(refused("BucketAlreadyExists", op, TAKEN));
  }
  function made(x, name) {
    const b = x.A.addBucket({ name, created: x.w.now() });
    b.pab = { BlockPublicAcls: true, IgnorePublicAcls: true, BlockPublicPolicy: true, RestrictPublicBuckets: true };
    x.w.emit(`S3 ${name}: bucket created`);
  }
  function bucket(x, cmd, f, path) {
    const at = uri(path);
    if (!at) throw new Stop("\n<S3Uri>\nError: Invalid argument type", 252);
    const { A, w } = x;
    if (cmd === "mb") {
      named(A, at.bucket, "CreateBucket", (e) => new Stop(`make_bucket failed: ${path} ${e.message.trim()}`, 1));
      made(x, at.bucket);
      return `make_bucket: ${at.bucket}`;
    }
    if (at.key) throw new Stop(`\nPlease specify a valid bucket name only. E.g. s3://${at.bucket}`, 252);
    const failed = (e) => new Stop(`remove_bucket failed: ${path} ${e.message.trim()}`, 1);
    const b = bucketOf(x, at.bucket, "DeleteBucket", failed);
    const keys = Object.keys(b.objects);
    if (keys.length && !f.force) throw failed(refused("BucketNotEmpty", "DeleteBucket", FULL));
    delete A.buckets[at.bucket];
    w.emit(`S3 ${at.bucket}: bucket deleted`);
    return [...keys.map((k) => `delete: s3://${at.bucket}/${k}`), `remove_bucket: ${at.bucket}`].join("\n");
  }
  /** cp, mv, rm and sync: the files one by one, with a line for each. */
  function transfer(x, cmd, f, argv, pos, src, dst) {
    const { ctx, A } = x;
    const { vfs } = ctx;
    const out = [];
    const err = [];
    let code = 0;
    const many = !!f.recursive || cmd === "sync";
    const says = cmd === "mv" ? "move" : src && dst ? "copy" : src ? "download" : "upload";
    if (cmd === "mv" && pos[0] === pos[1]) throw new Stop(`\nCannot mv a file onto itself: ${pos[0]} - ${pos[1]}`, 252);
    const dry = f.dryrun ? "(dryrun) " : "";
    const say = (t) => {
      if (!f.quiet && !f["only-show-errors"]) out.push(dry + t);
    };
    const warn = (t) => {
      if (!f.quiet) err.push(t);
    };
    const end = () => ({ stdout: out.length ? out.join("\n") + "\n" : "", stderr: err.length ? err.join("\n") + "\n" : "", code }); // prettier-ignore
    const fatal = (e) => new Stop(`fatal error: ${e.message.trim()}`, 1);
    const slash = (k) => (k && !k.endsWith("/") ? k + "/" : k);
    const base = src ? (many ? src.key : src.key.slice(0, src.key.lastIndexOf("/") + 1)) : "";
    /** What is to be copied: {name: as it goes on at the target, key or path, text, size, time} */
    const from = (what, path, prefix) => {
      if (what) {
        if (!many && !prefix) return []; // a bucket alone, without --recursive
        const b = many ? bucketOf(x, what.bucket, "ListObjectsV2", fatal) : A.buckets[what.bucket];
        const under = many ? slash(prefix) : prefix;
        const keys = many ? Object.keys(b.objects).filter((k) => k.startsWith(under) && !k.endsWith("/")).sort() : [prefix]; // prettier-ignore
        if (!many && cmd !== "rm" && !(b && prefix in b.objects))
          throw fatal(refused("404", "HeadObject", `Key "${prefix}" does not exist`));
        return keys.map((k) => ({ name: many ? k.slice(under.length) : k.split("/").pop(), at: `s3://${what.bucket}/${k}`, key: k, b, text: b && b.objects[k], time: b && changed(b, k) })); // prettier-ignore
      }
      const p = ctx.resolve(path);
      if (!vfs.exists(p)) throw new Stop(`\nThe user-provided path ${path} does not exist.`);
      if (vfs.isDir(p) && !many)
        throw new Stop(
          `${says} failed: ${seen(x, `${p}/x`).slice(0, -1)} to ${pos[1]} [Errno 21] Is a directory: '${p}/'`,
          1,
        );
      const files = many ? vfs.walk(p).filter((k) => vfs.isFile(k)) : [vfs.real(p)];
      return files.flatMap((k) => {
        if (!ctx.shell.canRead(k)) {
          warn(`warning: Skipping file ${k}. File/Directory is not readable.`);
          code = 2;
          return [];
        }
        return [{ name: many ? k.slice((vfs.real(p) === "/" ? "" : vfs.real(p)).length + 1) : VFS.base(p), at: seen(x, k), path: k, text: vfs.read(k), time: vfs.node(k).mtime }]; // prettier-ignore
      });
    };
    const drop = (o) => {
      if (!dry && o.b) {
        delete o.b.objects[o.key];
        if (o.b.times) delete o.b.times[o.key];
      } else if (!dry) vfs.remove(o.path);
    };
    const may = chosen(argv, src && many ? slash(base) : base);
    const b = dst && A.buckets[dst.bucket];
    if (cmd === "sync" && dst && !b) throw fatal(missing("ListObjectsV2"));
    if (pos.includes("-")) {
      if (many || cmd !== "cp")
        throw new Stop("\nStreaming currently is only compatible with non-recursive cp commands", 252);
      return streamed(x, pos, dst, () => from(src, pos[0], src.key)[0]);
    }
    const list = from(src, pos[0], src ? src.key : "").filter((o) => may(src ? o.key : o.name));
    if (cmd === "rm") {
      for (const o of list)
        if (o.b) {
          drop(o);
          say(`delete: ${o.at}`);
        } else {
          warn(`delete failed: ${o.at} ${missing("DeleteObject").message.trim()}`);
          code = 1;
        }
      return end();
    }
    const local = dst ? "" : ctx.resolve(pos[1]);
    const into = !dst && !many && (vfs.isDir(local) || pos[1].endsWith("/"));
    const goal = (o) => {
      if (dst) {
        const key = many ? slash(dst.key) + o.name : !dst.key || dst.key.endsWith("/") ? dst.key + o.name : dst.key;
        return { at: `s3://${dst.bucket}/${key}`, key };
      }
      const path = many || into ? `${local === "/" ? "" : local}/${o.name}` : local;
      return { at: seen(x, path), path };
    };
    for (const o of list) {
      const to = goal(o);
      if (cmd === "sync") {
        const old = dst ? b && to.key in b.objects && { text: b.objects[to.key], time: changed(b, to.key) } : vfs.isFile(to.path) && { text: vfs.read(to.path), time: vfs.node(to.path).mtime }; // prettier-ignore
        // up: when the file here is newer than the object; down: when the file that is already here is newer
        const other = old && (f["exact-timestamps"] && !dst ? o.time !== old.time : dst ? o.time > old.time : old.time > o.time); // prettier-ignore
        if (old && bytes(old.text) === bytes(o.text) && (f["size-only"] || !other)) continue;
      }
      const failed = (why) => {
        warn(`${says} failed: ${o.at} to ${to.at} ${why}`);
        code = 1;
      };
      if (dst && !b) {
        failed(missing(src ? "CopyObject" : "PutObject").message.trim());
        continue;
      }
      if (!dst) {
        const no = vfs.exists(VFS.parent(to.path)) ? IG.cannotWrite(ctx, to.path) : null;
        if (no) {
          failed(`[Errno 13] Permission denied: '${to.path}'`);
          continue;
        }
      }
      if (!dry) {
        if (dst) put(x, b, to.key, o.text);
        else vfs.write(to.path, o.text, { mkdirs: true, mtime: o.time, owner: ctx.user, group: ctx.host.primaryGroup(ctx.user) }); // prettier-ignore
        if (cmd === "mv") drop(o);
      }
      say(`${says}: ${o.at} to ${to.at}`);
    }
    if (cmd === "sync" && f.delete) {
      const names = new Set(list.map((o) => goal(o).at));
      const there = dst ? from(dst, "", dst.key) : vfs.isDir(local) ? from(null, pos[1], "") : [];
      for (const o of there)
        if (!names.has(o.at) && may(o.name)) {
          drop(o);
          say(`delete: ${o.at}`);
        }
    }
    return end();
  }

  /** aws s3 cp s3://b/key - and … | aws s3 cp - s3://b/key */
  function streamed(x, pos, dst, object) {
    if (!dst) return { stdout: object().text };
    const b = x.A.buckets[dst.bucket];
    if (!b) throw new Stop(`upload failed: - to ${pos[1]} ${missing("PutObject").message.trim()}`, 1);
    put(x, b, dst.key, x.ctx.stdin || "");
    return "";
  }

  const BLOCK = ["BlockPublicAcls", "IgnorePublicAcls", "BlockPublicPolicy", "RestrictPublicBuckets"];
  /** What a policy lets everybody do: is it a policy at all, and does it make the bucket public? */
  function policyOf(x, b) {
    const { op, f } = x;
    const bad = (text) => refused("MalformedPolicy", op, text);
    let p;
    try {
      p = JSON.parse(f.policy);
    } catch (e) {
      throw bad("Policies must be valid JSON and the first byte must be '{'");
    }
    if (!p || typeof p !== "object" || Array.isArray(p)) throw bad("Policies must be valid JSON and the first byte must be '{'"); // prettier-ignore
    const all = [].concat(p.Statement || []);
    if (!all.length) throw bad("Missing required field Statement");
    let open = false;
    for (const s of all) {
      for (const k of ["Effect", "Principal", "Action", "Resource"])
        if (s[k] === undefined && s[`Not${k}`] === undefined) throw bad(`Missing required field ${k}`);
      if (!["Allow", "Deny"].includes(s.Effect)) throw bad(`Invalid effect: ${s.Effect}`);
      const actions = [].concat(s.Action || []);
      if (actions.some((a) => a !== "*" && !/^s3:[\w*?]+$/.test(a))) throw bad("Policy has invalid action");
      const mine = `arn:aws:s3:::${b.name}`;
      if ([].concat(s.Resource || []).some((r) => r !== "*" && r !== mine && !String(r).startsWith(`${mine}/`)))
        throw bad("Policy has invalid resource");
      const who = s.Principal && s.Principal.AWS !== undefined ? s.Principal.AWS : s.Principal;
      if (s.Effect === "Allow" && [].concat(who).includes("*") && !s.Condition)
        open = open || actions.some((a) => ["*", "s3:*", "s3:Get*", "s3:GetObject"].includes(a));
    }
    if (open && b.pab.BlockPublicPolicy)
      throw refused("AccessDenied", op, `User: arn:aws:iam::${x.A.account}:user/${x.A.userName} is not authorized to perform: s3:PutBucketPolicy on resource: "arn:aws:s3:::${b.name}" because public policies are prevented by the BlockPublicPolicy setting in S3 Block Public Access.`); // prettier-ignore
    return { policy: p, open };
  }
  const TYPES = { css: "text/css", csv: "text/csv", gz: "application/gzip", html: "text/html", js: "text/javascript", json: "application/json", log: "text/plain", md: "text/markdown", png: "image/png", svg: "image/svg+xml", txt: "text/plain", yaml: "application/yaml" }; // prettier-ignore
  const about = (b, key) => ({
    AcceptRanges: "bytes",
    LastModified: stamp(changed(b, key)),
    ContentLength: bytes(b.objects[key]),
    ETag: `"${IG.hash.md5(b.objects[key])}"`,
    ContentType: TYPES[key.split(".").pop()] || "binary/octet-stream",
    ServerSideEncryption: "AES256",
    Metadata: {},
  });
  const OWNER = "expected-bucket-owner:";
  const S3API = {
    "create-bucket": [
      `bucket: acl: create-bucket-configuration: object-ownership: ${PAGES}`,
      (x) => {
        const { A, f } = x;
        const given = f["create-bucket-configuration"] ? struct(f["create-bucket-configuration"], "create-bucket-configuration") : {}; // prettier-ignore
        const wrong = Object.keys(given).find((k) => !["LocationConstraint", "Location", "Bucket", "Tags"].includes(k));
        if (wrong) throw new Stop(`\nParameter validation failed:\nUnknown parameter in CreateBucketConfiguration: "${wrong}", must be one of: LocationConstraint, Location, Bucket, Tags`, 252); // prettier-ignore
        const at = given.LocationConstraint;
        const home = x.region === "us-east-1";
        if (home ? at !== undefined : at !== x.region)
          throw home ? refused("InvalidLocationConstraint", x.op, "The specified location-constraint is not valid") : refused("IllegalLocationConstraintException", x.op, `The ${at || "unspecified"} location constraint is incompatible for the region specific endpoint this request was sent to.`); // prettier-ignore
        named(A, f.bucket, x.op, (e) => e);
        made(x, f.bucket);
        return { Location: home ? `/${f.bucket}` : `http://${f.bucket}.s3.amazonaws.com/` };
      },
      ["bucket"],
    ],
    "delete-bucket": [
      `bucket: ${OWNER} ${PAGES}`,
      (x) => {
        const b = bucketOf(x, x.f.bucket, x.op);
        if (Object.keys(b.objects).length) throw refused("BucketNotEmpty", x.op, FULL);
        delete x.A.buckets[b.name];
        x.w.emit(`S3 ${b.name}: bucket deleted`);
        return {};
      },
      ["bucket"],
    ],
    "head-bucket": [
      `bucket: ${OWNER} ${PAGES}`,
      (x) => {
        const b = x.A.buckets[x.f.bucket];
        if (!b) throw refused("404", x.op, "Not Found");
        return { BucketRegion: b.region, AccessPointAlias: false };
      },
      ["bucket"],
    ],
    "get-bucket-location": [
      `bucket: ${OWNER} ${PAGES}`,
      (x) => ({ LocationConstraint: bucketOf(x, x.f.bucket, x.op).region }),
      ["bucket"],
    ],
    "get-bucket-encryption": [
      `bucket: ${OWNER} ${PAGES}`,
      (x) => {
        bucketOf(x, x.f.bucket, x.op);
        const rule = { ApplyServerSideEncryptionByDefault: { SSEAlgorithm: "AES256" }, BucketKeyEnabled: false };
        return { ServerSideEncryptionConfiguration: { Rules: [rule] } };
      },
      ["bucket"],
    ],
    "get-bucket-tagging": [
      `bucket: ${OWNER} ${PAGES}`,
      (x) => {
        const { tags } = bucketOf(x, x.f.bucket, x.op);
        if (!tags) throw refused("NoSuchTagSet", x.op, "The TagSet does not exist");
        return { TagSet: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })) };
      },
      ["bucket"],
    ],
    "put-object": [
      `bucket: key: body: content-type: acl: metadata: storage-class: ${OWNER} ${PAGES}`,
      (x) => {
        const { ctx, f } = x;
        const p = f.body === undefined ? null : ctx.resolve(f.body);
        if (p && !(ctx.vfs.isFile(p) && ctx.shell.canRead(p)))
          throw new Stop("\nError parsing parameter '--body': Blob values must be a path to a file.", 252);
        const b = bucketOf(x, f.bucket, x.op);
        put(x, b, f.key, p ? ctx.vfs.read(p) : "");
        return { ETag: about(b, f.key).ETag, ServerSideEncryption: "AES256" };
      },
      ["bucket", "key"],
    ],
    "get-object": [
      `bucket: key: range: version-id: ${OWNER} ${PAGES}`,
      (x) => {
        const { ctx, f } = x;
        const b = bucketOf(x, f.bucket, x.op);
        if (!(f.key in b.objects)) throw refused("NoSuchKey", x.op, "The specified key does not exist.");
        const p = ctx.resolve(f.outfile);
        const no = IG.cannotWrite(ctx, p);
        if (no) throw new Stop(`\n[Errno ${no === "Permission denied" ? 13 : 2}] ${no}: '${f.outfile}'`);
        ctx.vfs.write(p, b.objects[f.key], { owner: ctx.user, group: ctx.host.primaryGroup(ctx.user) });
        return about(b, f.key);
      },
      ["bucket", "key"],
      ["outfile"],
    ],
    "head-object": [
      `bucket: key: version-id: ${OWNER} ${PAGES}`,
      (x) => {
        const b = x.A.buckets[x.f.bucket];
        if (!b || !(x.f.key in b.objects)) throw refused("404", x.op, "Not Found");
        return about(b, x.f.key);
      },
      ["bucket", "key"],
    ],
    "delete-object": [
      `bucket: key: version-id: ${OWNER} ${PAGES}`,
      (x) => {
        const b = bucketOf(x, x.f.bucket, x.op);
        delete b.objects[x.f.key];
        if (b.times) delete b.times[x.f.key];
        return {};
      },
      ["bucket", "key"],
    ],
    "put-bucket-policy": [
      `bucket: policy: confirm-remove-self-bucket-access ${OWNER} ${PAGES}`,
      (x) => {
        const b = bucketOf(x, x.f.bucket, x.op);
        const { policy, open } = policyOf(x, b);
        Object.assign(b, { policy, policyPublic: open });
        x.w.emit(`S3 ${b.name}: bucket policy changed`, open ? "WARN" : "INFO");
        return {};
      },
      ["bucket", "policy"],
    ],
    "get-public-access-block": [
      `bucket: expected-bucket-owner: ${PAGES}`,
      (x) => {
        const b = bucketOf(x, x.f.bucket, x.op);
        if (!Object.values(b.pab).some(Boolean))
          throw refused("NoSuchPublicAccessBlockConfiguration", x.op, "The public access block configuration was not found"); // prettier-ignore
        return { PublicAccessBlockConfiguration: { ...b.pab } };
      },
      ["bucket"],
    ],
    "put-public-access-block": [
      `bucket: public-access-block-configuration: expected-bucket-owner: ${PAGES}`,
      (x) => {
        const b = bucketOf(x, x.f.bucket, x.op);
        const given = struct(x.f["public-access-block-configuration"], "public-access-block-configuration");
        const bad = Object.keys(given).find((k) => !BLOCK.includes(k));
        if (bad)
          throw new Stop(`\nParameter validation failed:\nUnknown parameter in PublicAccessBlockConfiguration: "${bad}", must be one of: ${BLOCK.join(", ")}`, 252); // prettier-ignore
        for (const k of BLOCK) b.pab[k] = String(given[k]).toLowerCase() === "true";
        x.w.emit(`S3 ${b.name}: Block Public Access = ${BLOCK.map((k) => (b.pab[k] ? "✓" : "✗")).join("")}`, BLOCK.every((k) => b.pab[k]) ? "INFO" : "WARN"); // prettier-ignore
        return {};
      },
      ["bucket", "public-access-block-configuration"],
    ],
    "delete-public-access-block": [
      `bucket: expected-bucket-owner: ${PAGES}`,
      (x) => {
        const b = bucketOf(x, x.f.bucket, x.op);
        for (const k of BLOCK) b.pab[k] = false;
        x.w.emit(`S3 ${b.name}: Block Public Access = ✗✗✗✗`, "WARN");
        return {};
      },
      ["bucket"],
    ],
    "get-bucket-policy": [
      `bucket: expected-bucket-owner: ${PAGES}`,
      (x) => {
        const b = bucketOf(x, x.f.bucket, x.op);
        if (!b.policyPublic && !b.policy) throw refused("NoSuchBucketPolicy", x.op, "The bucket policy does not exist");
        const Resource = `arn:aws:s3:::${b.name}/*`;
        const open = { Sid: "PublicRead", Effect: "Allow", Principal: "*", Action: "s3:GetObject", Resource };
        return { Policy: JSON.stringify(b.policy || { Version: "2012-10-17", Statement: [open] }) };
      },
      ["bucket"],
    ],
    "get-bucket-policy-status": [
      `bucket: expected-bucket-owner: ${PAGES}`,
      (x) => ({ PolicyStatus: { IsPublic: x.A.bucketPublic(bucketOf(x, x.f.bucket, x.op)) } }),
      ["bucket"],
    ],
    "delete-bucket-policy": [
      `bucket: expected-bucket-owner: ${PAGES}`,
      (x) => {
        const b = bucketOf(x, x.f.bucket, x.op);
        Object.assign(b, { policyPublic: false, policy: null });
        x.w.emit(`S3 ${b.name}: bucket policy deleted`);
        return {};
      },
      ["bucket"],
    ],
    "list-buckets": [
      `prefix: ${PAGES}`,
      (x) => ({
        Buckets: Object.values(x.A.buckets).map((b) => ({ Name: b.name, CreationDate: stamp(b.created) })),
        Owner: { DisplayName: x.A.userName, ID: U.hex("owner", 64) },
        Prefix: null,
      }),
    ],
    "list-objects-v2": [
      `bucket: prefix: delimiter: ${PAGES}`,
      (x) => {
        const b = bucketOf(x, x.f.bucket, x.op);
        const keys = Object.keys(b.objects).filter((k) => k.startsWith(x.f.prefix || "")).sort(); // prettier-ignore
        const Contents = keys.map((k) => ({ Key: k, LastModified: stamp(changed(b, k)), ETag: `"${IG.hash.md5(b.objects[k])}"`, Size: bytes(b.objects[k]), StorageClass: "STANDARD" })); // prettier-ignore
        return { ...(keys.length ? { Contents } : {}), RequestCharged: null, Prefix: "" };
      },
      ["bucket"],
    ],
  };

  IG.awsKit.services.s3api = S3API;
  IG.awsKit.s3 = s3;
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
