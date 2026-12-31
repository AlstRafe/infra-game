/* The aws command (CLI v2) for what sim/aws.js holds. Options, their mistakes, the short form of structures
 * (Name=tag:Name,Values=web-01), profiles in ~/.aws, --query (sim/jmespath.js) and --output (sim/awsprint.js) as the
 * real one has them. An operation that AWS has and this one does not says so instead of "Invalid choice". */
(function (IG) {
  "use strict";
  const U = IG.util;
  const { VFS } = IG;
  const { FORMATS, print } = IG.awsPrint;

  class Stop extends Error {
    constructor(text, code = 255) {
      super(text);
      this.code = code;
    }
  }
  const USAGE = "\nusage: aws [options] <command> <subcommand> [<subcommand> ...] [parameters]\nTo see help text, you can run:\n\n  aws help\n  aws <command> help\n  aws <command> <subcommand> help\n\n"; // prettier-ignore
  const usage = (text) => new Stop(`${USAGE}aws: error: ${text}`, 252);
  const refused = (code, op, text) =>
    new Stop(`\nAn error occurred (${code}) when calling the ${op} operation: ${text}`, 254);
  /** describe-instances → DescribeInstances */
  const camel = (op) => op.replace(/(^|-)([a-z])/g, (m, _, c) => c.toUpperCase());

  /* ================================================================ words */
  /** "output: filters+ debug" → {output: ":", filters: "+", debug: ""} */
  const spec = (text) =>
    Object.fromEntries(
      text
        .split(" ")
        .filter(Boolean)
        .map((w) => (/[:+]$/.test(w) ? [w.slice(0, -1), w.slice(-1)] : [w, ""])),
    );
  const GLOBALS = spec("output: query: region: profile: endpoint-url: color: ca-bundle: cli-read-timeout: cli-connect-timeout: cli-binary-format: debug no-cli-pager no-paginate no-verify-ssl no-sign-request cli-auto-prompt no-cli-auto-prompt"); // prettier-ignore
  const PAGES = "max-items: page-size: starting-token: cli-input-json: cli-input-yaml: generate-cli-skeleton";
  const near = (word, all) => {
    const like = (a, b) => 1 - U.distance(a, b) / Math.max(a.length, b.length);
    return all.filter((x) => like(word, x) >= 0.75).sort((a, b) => like(word, b) - like(word, a)).slice(0, 3); // prettier-ignore
  };
  function choice(what, word, all) {
    const rows = [];
    for (let i = 0; i < all.length; i += 2) rows.push(all.slice(i, i + 2).map((x) => x.padEnd(40)).join(" | ")); // prettier-ignore
    const close = near(word, all);
    const maybe = close.length ? `\n\n\nInvalid choice: '${word}', maybe you meant:\n\n${close.map((x) => `  * ${x}`).join("\n")}` : ""; // prettier-ignore
    return usage(`argument ${what}: Invalid choice, valid choices are:\n\n${rows.join("\n")}${maybe}`);
  }
  /** Takes the options that `known` names out of the words. What is left stays in its order. */
  function options(argv, known, { all = false, places = 0 } = {}) {
    const f = {};
    const rest = [];
    const pos = [];
    for (let i = 0; i < argv.length; i++) {
      const [, word, value] = /^--([A-Za-z][\w-]*)(?:=([\s\S]*))?$/.exec(argv[i]) || [];
      // --instance-id stands for --instance-ids when no other option begins like that
      const like = word === undefined || word in known ? [] : Object.keys(known).filter((k) => k.startsWith(word));
      const name = all && like.length === 1 ? like[0] : word;
      if (word === undefined && all && pos.length < places) pos.push(argv[i]);
      else if (word === undefined || !(name in known)) rest.push(argv[i]);
      else if (known[name] === "") f[name] = true;
      else {
        const values = value === undefined ? [] : [value];
        const more = () => argv[i + 1] !== undefined && !/^--?[A-Za-z]/.test(argv[i + 1]);
        if (known[name] === "+") while (more()) values.push(argv[++i]);
        else if (!values.length && more()) values.push(argv[++i]);
        if (!values.length)
          throw usage(`argument --${name}: expected ${known[name] === "+" ? "at least one" : "one"} argument`);
        f[name] = known[name] === "+" ? values : values[0];
      }
    }
    return { f, pos, rest };
  }

  /* ---------------------------------------------------------------- Name=a,Values=b,c */
  /** The short form of a structure, or its JSON. */
  function struct(text, flag) {
    if (/^\s*[[{]/.test(text)) {
      try {
        return JSON.parse(text);
      } catch (e) {
        throw new Stop(
          `\nError parsing parameter '--${flag}': Invalid JSON: ${jsonError(text)}\nJSON received: ${text}`,
          252,
        );
      }
    }
    let i = 0;
    const wrong = (want, got) => {
      const from = text.lastIndexOf("\n", i - 1) + 1;
      return new Stop(
        `\nError parsing parameter '--${flag}': Expected: '${want}', received: '${got}' for input:\n${text}\n${" ".repeat(i - from)}^`,
        252,
      );
    };
    const blank = () => {
      while (/\s/.test(text[i] || "")) i++;
    };
    const expect = (c) => {
      blank();
      if (text[i] !== c) throw wrong(c, i >= text.length ? "EOF" : text[i]);
      i++;
      blank();
    };
    const key = () => {
      const [k] = /^[\w.#/:-]*/.exec(text.slice(i));
      i += k.length;
      return k;
    };
    const quoted = () => {
      const m = (text[i] === "'" ? /^'(?:\\'|[^'])*'/ : /^"(?:\\"|[^"])*"/).exec(text.slice(i));
      if (!m) throw wrong(text[i] === "'" ? "<singled quoted>" : "<double quoted>", "<none>");
      i += m[0].length;
      return m[0].slice(1, -1).replace(/\\(['"\\])/g, "$1");
    };
    const plain = (inside) => {
      if (text[i] === "'" || text[i] === '"') return quoted();
      const [v] = (inside ? /^(?:\\,|[^\s,\]}])(?:\\,|[^,\]}])*/ : /^(?:\\,|[^,])*/).exec(text.slice(i)) || [""];
      i += v.length;
      return v.replace(/\\,/g, ",").trimEnd();
    };
    const one = () => (text[i] === "[" ? list() : text[i] === "{" ? hash() : plain(true));
    const list = () => {
      const out = [];
      expect("[");
      while (text[i] !== "]") {
        out.push(one());
        blank();
        if (text[i] !== "]") expect(",");
      }
      i++;
      return out;
    };
    const hash = () => {
      const out = {};
      expect("{");
      while (text[i] !== "}") {
        const k = key();
        expect("=");
        out[k] = one();
        blank();
        if (text[i] !== "}") expect(",");
      }
      i++;
      return out;
    };
    const out = {};
    for (;;) {
      const k = key();
      expect("=");
      if (text[i] === "[") out[k] = list();
      else if (text[i] === "{") out[k] = hash();
      else {
        // a,b,c up to the next name=
        const values = [plain()];
        blank();
        while (text[i] === "," && !/^,\s*[\w.#/:-]+\s*=/.test(text.slice(i))) {
          i++;
          blank();
          if (i >= text.length) throw wrong("<second>", "<none>");
          values.push(plain());
          blank();
        }
        out[k] = values.length > 1 ? values : values[0];
      }
      blank();
      if (i >= text.length) return out;
      expect(",");
    }
  }
  /** What Python's json module says about a text that is no JSON. */
  function jsonError(text) {
    const at = (why, i) => `${why}: line ${text.slice(0, i).split("\n").length} column ${i - text.lastIndexOf("\n", i - 1)} (char ${i})`; // prettier-ignore
    const m = /^\s*[[{][\s\S]*?([{,]\s*)([^\s"}])/.exec(text);
    if (m) return at("Expecting property name enclosed in double quotes", m[0].length - 1);
    return at("Expecting value", text.length);
  }
  /** The structures of a list option, as one list. Their names are checked. */
  function structs(values, flag, param, names) {
    const all = (values || []).flatMap((v) => struct(v, flag));
    all.forEach((o, k) => {
      for (const n of Object.keys(o))
        if (!names.includes(n))
          throw new Stop(
            `\nParameter validation failed:\nUnknown parameter in ${param}[${k}]: "${n}", must be one of: ${names.join(", ")}`,
            252,
          );
    });
    return all;
  }
  const listOf = (v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

  /* ================================================================ ~/.aws */
  const FILES = { config: "config", credentials: "credentials" };
  /** The sections of a file: Map of name → Map of key → value */
  function ini(text) {
    const out = new Map();
    let now = null;
    for (const line of String(text || "").split("\n")) {
      const [, head] = /^\s*\[([^\]]+)\]/.exec(line) || [];
      const [, k, v] = /^\s*([^#;=\s][^=]*?)\s*=\s*(.*?)\s*$/.exec(line) || [];
      if (head) out.set(head.trim(), (now = out.get(head.trim()) || new Map()));
      else if (k && now) now.set(k, v);
    }
    return out;
  }
  class Config {
    constructor(ctx, profile) {
      this.ctx = ctx;
      this.dir = `${ctx.env.HOME || "/"}/.aws`;
      const { env } = ctx;
      this.given = profile || env.AWS_PROFILE || env.AWS_DEFAULT_PROFILE;
      this.profile = this.given || "default";
    }
    path(file) {
      return this.ctx.env[file === "config" ? "AWS_CONFIG_FILE" : "AWS_SHARED_CREDENTIALS_FILE"] || `${this.dir}/${FILES[file]}`; // prettier-ignore
    }
    read(file) {
      const p = this.ctx.resolve(this.path(file));
      return this.ctx.vfs.exists(p) && this.ctx.shell.canRead(p) ? ini(this.ctx.vfs.read(p)) : new Map();
    }
    section(file) {
      return file === "config" && this.profile !== "default" ? `profile ${this.profile}` : this.profile;
    }
    get(key, file = "config") {
      const own = this.read(file).get(this.section(file));
      return own && own.get(key);
    }
    get exists() {
      return this.read("config").has(this.section("config")) || this.read("credentials").has(this.profile);
    }
    get names() {
      const of = [...this.read("config").keys()].map((n) => n.replace(/^profile /, ""));
      return [...new Set([...this.read("credentials").keys(), ...of])];
    }
    /** Writes a value where it stands, or below its section, and leaves the rest of the file as it is. */
    set(key, value, file = "config") {
      const { vfs, resolve, host, user } = this.ctx;
      const p = resolve(this.path(file));
      const no = IG.cannotWrite(this.ctx, p);
      if (no && vfs.exists(VFS.parent(p))) throw new Stop(`\n[Errno 13] Permission denied: '${p}'`);
      const lines = vfs.exists(p) ? vfs.read(p).replace(/\n$/, "").split("\n") : [];
      const head = `[${this.section(file)}]`;
      const from = lines.findIndex((l) => l.trim() === head);
      const line = `${key} = ${value}`;
      if (from < 0) lines.push(head, line);
      else {
        const next = lines.findIndex((l, i) => i > from && /^\s*\[/.test(l));
        const end = next < 0 ? lines.length : next;
        const at = lines.findIndex((l, i) => i > from && i < end && l.split("=")[0].trim() === key);
        if (at < 0) lines.splice(end, 0, line);
        else lines[at] = line;
      }
      const own = { owner: user, group: host.primaryGroup(user) };
      if (!vfs.exists(VFS.parent(p))) vfs.mkdirp(VFS.parent(p), { ...own, mode: 0o755 });
      vfs.write(p, lines.filter((l, i) => l || i).join("\n") + "\n", vfs.exists(p) ? {} : { ...own, mode: 0o600 });
    }
    /** {value, type, where} of the region, a key …, as `configure list` shows it. */
    find(name) {
      const { env } = this.ctx;
      const [file, key, vars] = {
        region: ["config", "region", ["AWS_REGION", "AWS_DEFAULT_REGION"]],
        output: ["config", "output", ["AWS_DEFAULT_OUTPUT"]],
        access_key: ["credentials", "aws_access_key_id", ["AWS_ACCESS_KEY_ID"]],
        secret_key: ["credentials", "aws_secret_access_key", ["AWS_SECRET_ACCESS_KEY"]],
      }[name];
      const from = vars.find((v) => env[v]);
      if (from) return { value: env[from], type: "env", where: name.endsWith("key") ? "" : from };
      const value = this.get(key, file) || (file === "credentials" && this.get(key));
      if (!value) return null;
      const home = this.path("config").replace(new RegExp(`^${env.HOME}(?=/)`), "~");
      return { value, type: file === "config" ? "config-file" : "shared-credentials-file", where: file === "config" ? home : "" }; // prettier-ignore
    }
  }
  const masked = (v) => "*".repeat(16) + v.slice(-4);

  function* configure(cfg) {
    const ASK = [
      ["aws_access_key_id", "AWS Access Key ID", "credentials"],
      ["aws_secret_access_key", "AWS Secret Access Key", "credentials"],
      ["region", "Default region name", "config"],
      ["output", "Default output format", "config"],
    ];
    const typed = [];
    for (const [key, question, file] of ASK) {
      const now = cfg.get(key, file);
      const shown = !now ? "None" : file === "credentials" ? masked(now) : now;
      const v = yield { ask: `${question} [${shown}]: ` };
      if (v === null) return { stdout: "\n", code: 255 };
      if (v.trim()) typed.push([key, v.trim(), file]);
    }
    for (const t of typed) cfg.set(...t);
    return "";
  }
  /** aws configure set profile.dev.region us-west-2 */
  const placed = (x, name) => {
    const [, profile, key] = /^profile\.([^.]+)\.(.+)$/.exec(name) || [];
    return profile ? [new Config(x.ctx, profile), key] : [x.cfg, name.replace(/^default\./, "")];
  };
  const KEY_FILE = (key) => (/^aws_(access_key_id|secret_access_key|session_token)$/.test(key) ? "credentials" : "config"); // prettier-ignore
  function configuration(x, argv) {
    const { cfg } = x;
    if (!argv.length) return IG.dialog(x.ctx, "aws configure", configure(cfg));
    const [op, ...rest] = argv;
    const { pos, rest: odd } = options(rest, {}, { all: true, places: 2 });
    if (odd.length) throw unknown(odd);
    switch (op) {
      case "list": {
        const row = (name, v) => `${name.padStart(10)} ${(v ? v.value : "<not set>").padStart(24)} ${(v ? v.type : "None").padStart(16)}    ${v ? v.where : "None"}`; // prettier-ignore
        const hide = (v) => v && { ...v, value: masked(v.value) };
        return [
          "      Name                    Value             Type    Location",
          "      ----                    -----             ----    --------",
          row("profile", cfg.given ? { value: cfg.profile, type: x.g.profile ? "manual" : "env", where: x.g.profile ? "--profile" : "AWS_PROFILE" } : null), // prettier-ignore
          row("access_key", hide(cfg.find("access_key"))),
          row("secret_key", hide(cfg.find("secret_key"))),
          row("region", x.g.region ? { value: x.g.region, type: "manual", where: "--region" } : cfg.find("region")),
        ].join("\n");
      }
      case "list-profiles":
        return cfg.names.join("\n");
      case "get": {
        if (!pos.length) throw usage("the following arguments are required: varname");
        const [c, key] = placed(x, pos[0]);
        const v = c.get(key, KEY_FILE(key)) ?? c.get(key);
        return v === undefined ? { code: 1 } : v;
      }
      case "set": {
        if (pos.length < 2) throw usage(`the following arguments are required: ${pos.length ? "value" : "varname, value"}`); // prettier-ignore
        const [c, key] = placed(x, pos[0]);
        c.set(key, pos[1], KEY_FILE(key));
        return "";
      }
      default:
        throw choice("subcommand", op, ["list", "get", "set", "list-profiles"]);
    }
  }

  /* ================================================================ aws <service> <operation> */
  /** What cmd/awsops.js and cmd/awss3.js add. */
  const SERVICES = {};
  const HERE = ["configure", "ec2", "eks", "s3", "s3api", "sts"];
  // what AWS has as well: a learner who tries one is told that it is not here, not that it does not exist
  const OTHERS = "accessanalyzer account acm amp amplify apigateway apigatewayv2 appconfig application-autoscaling apprunner appsync athena auditmanager autoscaling autoscaling-plans backup batch bedrock bedrock-runtime budgets ce cloud9 cloudcontrol cloudformation cloudfront cloudhsmv2 cloudtrail cloudwatch codeartifact codebuild codecommit codedeploy codepipeline cognito-identity cognito-idp comprehend compute-optimizer connect cur databrew datasync dax deploy detective devicefarm devops-guru directconnect dlm dms docdb ds dynamodb dynamodbstreams ebs ec2-instance-connect ecr ecr-public ecs efs eks-auth elasticache elasticbeanstalk elb elbv2 emr emr-containers es events firehose fis fms forecast fsx glacier globalaccelerator glue grafana greengrass guardduty health iam imagebuilder importexport inspector inspector2 iot ivs kafka kendra keyspaces kinesis kms lakeformation lambda lex-models license-manager lightsail location logs macie2 mediaconvert memorydb mq mwaa neptune network-firewall networkmanager oam opensearch opensearchserverless organizations outposts personalize pi pinpoint pipes polly pricing proton qldb quicksight ram rbin rds rds-data redshift redshift-data rekognition resiliencehub resource-explorer-2 resource-groups resourcegroupstaggingapi rolesanywhere route53 route53domains route53resolver rum s3control sagemaker savingsplans scheduler schemas sdb secretsmanager securityhub securitylake serverlessrepo service-quotas servicecatalog servicediscovery ses sesv2 shield signer sms sns sqs ssm ssm-incidents sso sso-admin sso-oidc stepfunctions storagegateway support swf synthetics textract timestream-query timestream-write transcribe transfer translate trustedadvisor verifiedpermissions vpc-lattice waf waf-regional wafv2 wellarchitected workdocs workmail workspaces xray history login logout ddb cli-dev".split(" "); // prettier-ignore
  const VERBS = /^(accept|add|advertise|allocate|apply|assign|associate|attach|authorize|bundle|cancel|complete|confirm|copy|create|delete|deploy|deprovision|deregister|describe|detach|disable|disassociate|enable|export|get|head|import|invoke|list|lock|modify|monitor|move|provision|purchase|put|reject|release|replace|request|reset|restore|revoke|run|search|select|send|start|stop|tag|terminate|unassign|unlock|unmonitor|untag|update|upload|wait|withdraw)(-|$)/; // prettier-ignore
  const unsupported = (what, may) => ({
    stderr: IG.t("ℹ {0} はこのシミュレータでは未対応です（使えるもの: {1}）。\n", { 0: what, 1: may.join(" / ") }),
    code: 252,
  });
  const unknown = (words) => new Stop(`${USAGE}Unknown options: ${words.join(", ")}`, 252);
  const SAY = {
    ec2: ["AuthFailure", "AWS was not able to validate the provided access credentials"],
    s3: ["InvalidAccessKeyId", "The AWS Access Key Id you provided does not exist in our records."],
    s3api: ["InvalidAccessKeyId", "The AWS Access Key Id you provided does not exist in our records."],
    eks: ["UnrecognizedClientException", "The security token included in the request is invalid."],
    sts: ["InvalidClientTokenId", "The security token included in the request is invalid."],
  };
  const S3_CALL = { ls: "ListBuckets", mb: "CreateBucket", rb: "DeleteBucket", cp: "PutObject", mv: "PutObject", rm: "DeleteObject", sync: "ListObjectsV2" }; // prettier-ignore

  const stamp = (t) => new Date(t).toISOString().replace(/\.\d+Z$/, "+00:00");
  /** @type {any} */
  const kit = { PAGES, Stop, choice, listOf, options, refused, services: SERVICES, spec, stamp, struct, structs, unknown, unsupported, usage }; // prettier-ignore
  IG.awsKit = kit;

  const HELP = () =>
    IG.t("AWS CLI（このシミュレータで使えるもの）\n\n{0}\n\n共通のオプション: --query '<JMESPath>'  --output json|text|table|yaml  --region <リージョン>  --profile <名前>\n操作ごとのオプションは Tab キーで補完できます。", { 0: [["configure", "list | get | set | list-profiles"], ["s3", "ls | cp | mv | rm | sync | mb | rb"], ...Object.entries(SERVICES).map(([s, ops]) => [s, Object.keys(ops).join(" | ")])].map(([s, ops]) => `  aws ${s} ${ops}`).join("\n") }); // prettier-ignore

  function run(argv, ctx) {
    const w = ctx.world;
    const A = w.aws;
    if (argv.includes("--version")) return "aws-cli/2.18.5 Python/3.12.6 Linux/5.15.0-1066-aws exe/x86_64.ubuntu.22";
    if (!A || !A.enabled)
      throw new Stop(`\nUnable to locate credentials. You can configure credentials by running "aws configure".\n\n${IG.t("ℹ このミッションでは AWS を使いません。")}`, 253); // prettier-ignore
    const { f: g, rest: words } = options(argv, GLOBALS);
    const [service, ...rest] = words;
    if (g.output !== undefined && !FORMATS.includes(g.output)) throw choice("--output", g.output, FORMATS);
    if (service === undefined || service.startsWith("-")) throw usage("the following arguments are required: command");
    if (service === "help") return HELP();
    if (OTHERS.includes(service)) return unsupported(`aws ${service}`, HERE);
    if (!HERE.includes(service)) throw choice("command", service, HERE);
    let query = null;
    if (g.query !== undefined)
      try {
        query = IG.jmespath.compile(g.query);
      } catch (e) {
        throw new Stop(`\nBad value for --query ${g.query}: ${e.message}`, 252);
      }
    const cfg = new Config(ctx, g.profile);
    /** @type {any} */
    const x = { ctx, w, A, g, cfg };
    if (service === "configure") return configuration(x, rest);
    if (cfg.given && !cfg.exists) throw new Stop(`\nThe config profile (${cfg.profile}) could not be found`);
    const format = g.output || (cfg.find("output") || {}).value || "json";
    if (!FORMATS.includes(format) && service !== "s3") throw new Stop(`\nUnknown output type: ${format}`, 252);
    const region = g.region || (cfg.find("region") || {}).value;

    const ops = SERVICES[service];
    const [op, ...args] = rest;
    if (op === "help") return HELP();
    if (op === undefined && service !== "s3") throw usage("the following arguments are required: operation");
    if (ops && op === "wait") return waited(x, service, args, region);
    if (ops && !ops[op])
      if (VERBS.test(op) && !near(op, Object.keys(ops)).length)
        return unsupported(`aws ${service} ${op}`, Object.keys(ops)); // prettier-ignore
      else throw choice("operation", op, Object.keys(ops));
    // needs: --options and words that must be there (outfile)
    const [known, does, needs = [], places = []] = ops ? ops[op] : [];
    x.op = ops ? camel(op) : S3_CALL[op] || "ListBuckets";
    if (ops) {
      const { f, pos, rest: odd } = options(args, spec(known), { all: true, places: places.length });
      const missing = [...needs.filter((n) => f[n] === undefined).map((n) => `--${n}`), ...places.slice(pos.length)];
      if (missing.length) throw usage(`the following arguments are required: ${missing.join(", ")}`);
      if (odd.length) throw unknown(odd);
      const made = ["generate-cli-skeleton", "cli-input-json", "cli-input-yaml"].find((n) => f[n] !== undefined);
      if (made) return unsupported(`--${made}`, needs.length ? needs.map((n) => `--${n}`) : ["--filters", "--query"]);
      for (const n of Object.keys(f)) f[n] = Array.isArray(f[n]) ? f[n].map((v) => param(ctx, n, v)) : param(ctx, n, f[n]); // prettier-ignore
      x.f = Object.assign(f, Object.fromEntries(places.map((n, i) => [n, pos[i]])));
    }
    if (g["endpoint-url"] && !/^https?:\/\/[^/]*\.amazonaws\.com(\/|$)/.test(g["endpoint-url"]))
      throw new Stop(`\nCould not connect to the endpoint URL: "${g["endpoint-url"].replace(/\/*$/, "/")}"`);
    // the request itself: a region, credentials that the account knows
    if (!region && !["s3", "s3api", "sts"].includes(service))
      throw new Stop(
        '\nYou must specify a region. You can also configure your region by running "aws configure".',
        253,
      );
    if (region && !/^[a-z]{2}(-[a-z]+)+-\d$/.test(region))
      throw new Stop(`\nCould not connect to the endpoint URL: "https://${service}.${region}.amazonaws.com/"`);
    if (!g["no-sign-request"]) {
      const [id, secret] = [cfg.find("access_key"), cfg.find("secret_key")];
      if (!id || !secret)
        throw new Stop(
          '\nUnable to locate credentials. You can configure credentials by running "aws configure".',
          253,
        );
      if (A.keys[id.value] === undefined) throw refused(SAY[service][0], x.op, SAY[service][1]);
      if (A.keys[id.value] !== secret.value)
        throw refused(service === "ec2" ? "AuthFailure" : "SignatureDoesNotMatch", x.op, service === "ec2" ? SAY.ec2[1] : "The request signature we calculated does not match the signature you provided. Check your key and signing method."); // prettier-ignore
    }
    Object.assign(x, { region: region || "us-east-1", here: region === A.region });
    if (service === "s3") return kit.s3(x, rest);
    if (x.f["dry-run"] && service === "ec2")
      throw refused("DryRunOperation", x.op, "Request would have succeeded, but DryRun flag is set.");
    const answer = does(x);
    if (answer && "stdout" in answer) return answer;
    let value = paged(answer, x.f);
    try {
      if (query) value = query(JSON.parse(JSON.stringify(value)));
      return { stdout: print(value, { format, title: x.op, columns: ctx.shell.columns }) };
    } catch (e) {
      throw new Stop(`\n${e.message}`);
    }
  }
  /** file://policy.json: the value stands in a file. */
  function param(ctx, name, value) {
    const [, path] = /^fileb?:\/\/(.*)$/s.exec(value) || [];
    if (path === undefined) return value;
    const p = ctx.resolve(path.replace(/^~(?=\/|$)/, ctx.env.HOME || "/"));
    const why = !ctx.vfs.exists(p) ? "[Errno 2] No such file or directory" : ctx.vfs.isDir(p) ? "[Errno 21] Is a directory" : ctx.shell.canRead(p) ? "" : "[Errno 13] Permission denied"; // prettier-ignore
    if (why) throw new Stop(`\nError parsing parameter '--${name}': Unable to load paramfile ${value}: ${why}: '${path}'`, 252); // prettier-ignore
    return ctx.vfs.read(p);
  }
  /** --max-items 1: the first ones of the list, and a token to go on from there with --starting-token. */
  function paged(answer, f) {
    const key = Object.keys(answer).find((k) => Array.isArray(answer[k]));
    const n = Number(f["max-items"]);
    let from = 0;
    if (f["starting-token"])
      try {
        from = JSON.parse(U.unb64(f["starting-token"])).boto_truncate_amount || 0;
      } catch (e) {
        throw new Stop(`\nBad starting token: ${f["starting-token"]}`);
      }
    if (!key || (!n && !from)) return answer;
    const all = answer[key];
    const to = n ? from + n : all.length;
    const next = to < all.length && U.b64(`{"ContinuationToken": null, "boto_truncate_amount": ${to}}`);
    return { ...answer, [key]: all.slice(from, to), ...(next ? { NextToken: next } : {}) };
  }
  /** aws ec2 wait instance-running: the machines here are there at once, so only a wrong wish fails. */
  function waited(x, service, args, region) {
    const WAITS = { "instance-running": "running", "instance-stopped": "stopped", "instance-terminated": "terminated", "instance-exists": "", "instance-status-ok": "running" }; // prettier-ignore
    const [name, ...rest] = args;
    if (service !== "ec2") return unsupported(`aws ${service} wait`, Object.keys(SERVICES[service]));
    if (name === undefined) throw usage("the following arguments are required: subcommand");
    if (!(name in WAITS)) throw choice("subcommand", name, Object.keys(WAITS));
    const { f, rest: odd } = options(rest, spec(`instance-ids+ filters+ ${PAGES}`), { all: true });
    if (odd.length) throw unknown(odd);
    const { A } = x;
    const list = kit.wanted({ ...x, f, op: "DescribeInstances", here: region === A.region });
    const say = { "instance-running": "InstanceRunning", "instance-stopped": "InstanceStopped", "instance-terminated": "InstanceTerminated", "instance-status-ok": "InstanceStatusOk" }[name]; // prettier-ignore
    if (!WAITS[name] || list.every((i) => i.state === WAITS[name])) return "";
    x.ctx.shell.pass(40 * 15e3);
    throw new Stop(`\nWaiter ${say} failed: Max attempts exceeded`);
  }

  IG.commands.aws = (argv, ctx) => {
    try {
      return run(argv, ctx);
    } catch (e) {
      if (!(e instanceof Stop)) throw e;
      return { stdout: "", stderr: e.message + "\n", code: e.code };
    }
  };

  /** Tab: the services, their operations, their options, and what an option may name. */
  IG.awsWords = (prev, cur, ctx) => {
    const { rest } = options(
      prev.filter((p, i) => i < prev.length - 1 || !GLOBALS[p.replace(/^--/, "")]),
      GLOBALS,
    );
    const words = rest.filter((p) => !p.startsWith("-"));
    const last = prev[prev.length - 1] || "";
    const A = ctx.world.aws;
    const [service, op] = words;
    if (last === "--output") return FORMATS;
    if (last === "--region") return kit.REGIONS;
    if (last === "--profile") return new Config(ctx).names;
    const ops = SERVICES[service];
    if (cur.startsWith("-")) {
      const own = ops && ops[op] ? Object.keys(spec(ops[op][0])).filter((k) => !PAGES.includes(k)) : [];
      return [...own, ...Object.keys(GLOBALS)].map((k) => `--${k}`);
    }
    if (service === undefined) return HERE;
    if (op === undefined)
      return ops ? Object.keys(ops) : service === "s3" ? ["ls", "cp", "mv", "rm", "sync", "mb", "rb"] : ["list", "get", "set", "list-profiles"]; // prettier-ignore
    if (!A) return null;
    if (/^--instance-ids?$/.test(last)) return A.instances.map((i) => i.id);
    if (/^--group-ids?$/.test(last)) return Object.keys(A.sgs);
    if (last === "--bucket") return Object.keys(A.buckets);
    if (last === "--name" && service === "eks") return Object.keys(A.eks);
    return null;
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
