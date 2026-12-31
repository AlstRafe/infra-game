/* aws ec2, eks and sts: the operations that this simulator has. Each is [its options, what it answers, the options it
 * cannot do without]; how they are read is in cmd/aws.js. */
(function (IG) {
  "use strict";
  const U = IG.util;
  const { PAGES, Stop, listOf, refused, stamp, structs } = IG.awsKit;

  /* ================================================================ EC2 */
  const VPC = "vpc-0a1b2c3d4e5f60718";
  const SUBNET = "subnet-0f1e2d3c4b5a69788";
  const CODES = { "pending": 0, "running": 16, "shutting-down": 32, "terminated": 48, "stopping": 64, "stopped": 80 };
  const tagsOf = (o, name) => [...(name === undefined ? [] : [{ Key: "Name", Value: name }]), ...(o.tags || [])];
  function instanceJson(A, i) {
    const on = i.state === "running";
    const off = i.state === "terminated";
    return {
      Architecture: "x86_64",
      SecurityGroups: off ? [] : i.sgIds.map((id) => ({ GroupId: id, GroupName: A.sgs[id] ? A.sgs[id].name : id })),
      Tags: tagsOf(i, i.name),
      InstanceId: i.id,
      ImageId: i.ami,
      State: { Code: CODES[i.state], Name: i.state },
      PrivateDnsName: off ? "" : `ip-${String(i.privateIp).replace(/\./g, "-")}.${A.region}.compute.internal`,
      PublicDnsName: on ? i.publicDns : "",
      InstanceType: i.type,
      LaunchTime: stamp(i.launched),
      Placement: { AvailabilityZone: i.az, GroupName: "", Tenancy: "default" },
      Monitoring: { State: "disabled" },
      SubnetId: off ? undefined : SUBNET,
      VpcId: off ? undefined : VPC,
      PrivateIpAddress: off ? undefined : i.privateIp,
      PublicIpAddress: on ? i.publicIp : undefined,
    };
  }
  function groupJson(A, sg) {
    const range = (r) => ({
      IpProtocol: r.proto,
      FromPort: r.proto === "-1" ? undefined : r.from,
      ToPort: r.proto === "-1" ? undefined : r.to,
      UserIdGroupPairs: [],
      IpRanges: r.cidrs.map((c) => (r.desc ? { Description: r.desc, CidrIp: c } : { CidrIp: c })),
      Ipv6Ranges: [],
      PrefixListIds: [],
    });
    return {
      GroupId: sg.id,
      IpPermissionsEgress: [range({ proto: "-1", cidrs: ["0.0.0.0/0"] })],
      Tags: tagsOf(sg, sg.name),
      VpcId: sg.vpc,
      SecurityGroupArn: A.arn("ec2", `security-group/${sg.id}`),
      OwnerId: A.account,
      GroupName: sg.name,
      Description: sg.description,
      IpPermissions: sg.ingress.map(range),
    };
  }
  /** --filters: what each name looks at, for an object as it is answered. */
  const FILTERS = {
    DescribeInstances: {
      "architecture": (o) => o.Architecture,
      "availability-zone": (o) => o.Placement.AvailabilityZone,
      "dns-name": (o) => o.PublicDnsName,
      "group-id": (o) => o.SecurityGroups.map((g) => g.GroupId),
      "group-name": (o) => o.SecurityGroups.map((g) => g.GroupName),
      "image-id": (o) => o.ImageId,
      "instance-id": (o) => o.InstanceId,
      "instance-state-code": (o) => o.State.Code,
      "instance-state-name": (o) => o.State.Name,
      "instance-type": (o) => o.InstanceType,
      "instance.group-id": (o) => o.SecurityGroups.map((g) => g.GroupId),
      "instance.group-name": (o) => o.SecurityGroups.map((g) => g.GroupName),
      "ip-address": (o) => o.PublicIpAddress,
      "launch-time": (o) => o.LaunchTime,
      "private-dns-name": (o) => o.PrivateDnsName,
      "private-ip-address": (o) => o.PrivateIpAddress,
      "subnet-id": (o) => o.SubnetId,
      "vpc-id": (o) => o.VpcId,
    },
    DescribeSecurityGroups: {
      "description": (o) => o.Description,
      "group-id": (o) => o.GroupId,
      "group-name": (o) => o.GroupName,
      "ip-permission.cidr": (o) => o.IpPermissions.flatMap((r) => r.IpRanges.map((c) => c.CidrIp)),
      "ip-permission.from-port": (o) => o.IpPermissions.map((r) => r.FromPort),
      "ip-permission.protocol": (o) => o.IpPermissions.map((r) => r.IpProtocol),
      "ip-permission.to-port": (o) => o.IpPermissions.map((r) => r.ToPort),
      "owner-id": () => null,
      "vpc-id": (o) => o.VpcId,
    },
    DescribeVpcs: { "cidr": (o) => o.CidrBlock, "is-default": (o) => o.IsDefault, "state": (o) => o.State, "vpc-id": (o) => o.VpcId }, // prettier-ignore
    DescribeSubnets: { "availability-zone": (o) => o.AvailabilityZone, "cidr-block": (o) => o.CidrBlock, "state": (o) => o.State, "subnet-id": (o) => o.SubnetId, "vpc-id": (o) => o.VpcId }, // prettier-ignore
    DescribeInstanceStatus: { "availability-zone": (o) => o.AvailabilityZone, "instance-state-name": (o) => o.InstanceState.Name, "instance-status.status": (o) => o.InstanceStatus.Status }, // prettier-ignore
    DescribeAvailabilityZones: { "region-name": (o) => o.RegionName, "state": (o) => o.State, "zone-name": (o) => o.ZoneName }, // prettier-ignore
    DescribeRegions: { "endpoint": (o) => o.Endpoint, "region-name": (o) => o.RegionName },
  };
  function filtered(x, op, list) {
    const all = structs(x.f.filters, "filters", "Filters", ["Name", "Values"]);
    const tests = all.map(({ Name = "", Values }) => {
      const [, tag] = /^tag:(.*)$/s.exec(Name) || [];
      const of = tag !== undefined ? (o) => (o.Tags || []).filter((t) => t.Key === tag).map((t) => t.Value) : Name === "tag-key" ? (o) => (o.Tags || []).map((t) => t.Key) : FILTERS[op][Name]; // prettier-ignore
      if (!of) throw refused("InvalidParameterValue", op, `The filter '${Name}' is invalid`);
      if (Values === undefined) throw refused("InvalidParameterValue", op, "The filter 'null' is invalid");
      // * and ? stand for any letters
      const likes = listOf(Values).map((v) => new RegExp(`^${String(v).replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "s")); // prettier-ignore
      return (o) => listOf(of(o) ?? undefined).some((v) => likes.some((re) => re.test(String(v))));
    });
    return list.filter((o) => tests.every((t) => t(o)));
  }
  const wanted = (x) => {
    const ids = x.f["instance-ids"];
    const all = x.here ? x.A.instances : [];
    if (!ids) return all;
    for (const id of ids)
      if (!/^i-([\da-f]{8}|[\da-f]{17})$/.test(id) && !all.some((i) => i.id === id))
        throw refused("InvalidInstanceID.Malformed", x.op, `Invalid id: "${id}"`);
    const none = ids.filter((id) => !all.some((i) => i.id === id));
    if (none.length)
      throw refused("InvalidInstanceID.NotFound", x.op, `The instance ID${none.length > 1 ? "s" : ""} '${none.join(", ")}' do${none.length > 1 ? "" : "es"} not exist`); // prettier-ignore
    return all.filter((i) => ids.includes(i.id));
  };
  const groupOf = (x) => {
    const id = x.f["group-id"];
    const name = x.f["group-name"];
    if (!id && !name)
      throw refused("MissingParameter", x.op, "The request must contain the parameter groupName or groupId");
    const sg = x.here && (id ? x.A.sgs[id] : Object.values(x.A.sgs).find((g) => g.name === name));
    if (id && !sg && !/^sg-/.test(id))
      throw refused("InvalidGroupId.Malformed", x.op, `Invalid id: "${id}" (expecting "sg-...")`);
    if (!sg) throw refused("InvalidGroup.NotFound", x.op, id ? `The security group '${id}' does not exist` : `The security group '${name}' does not exist in default VPC '${VPC}'`); // prettier-ignore
    return sg;
  };
  /** The rules that --protocol, --port and --cidr, or --ip-permissions describe. */
  function rulesOf(x) {
    const { f } = x;
    const { from, to } = x.f["port"] === undefined ? {} : ports(f.port);
    const raw = f["ip-permissions"]
      ? structs(f["ip-permissions"], "ip-permissions", "IpPermissions", ["IpProtocol", "FromPort", "ToPort", "UserIdGroupPairs", "IpRanges", "Ipv6Ranges", "PrefixListIds"]) // prettier-ignore
      : [{ IpProtocol: f.protocol, FromPort: from, ToPort: to, IpRanges: f.cidr === undefined ? [] : [{ CidrIp: f.cidr }] }]; // prettier-ignore
    return raw.map((r) => {
      const proto = String(r.IpProtocol ?? "").toLowerCase().replace(/^all$/, "-1"); // prettier-ignore
      if (!proto) throw refused("MissingParameter", x.op, "The request must contain the parameter ipProtocol");
      const ranges = listOf(r.IpRanges);
      if (!ranges.length && !r.UserIdGroupPairs)
        throw refused("InvalidParameterCombination", x.op, "Either 'ipPermissions' or 'groupId' and a source must be specified."); // prettier-ignore
      for (const { CidrIp: cidr } of ranges) {
        const [net, bits] = String(cidr).split("/");
        const good = /^(\d{1,3})(\.\d{1,3}){3}$/.test(net) && net.split(".").every((n) => Number(n) < 256) && /^\d+$/.test(bits || "") && Number(bits) <= 32; // prettier-ignore
        if (!good) throw refused("InvalidParameterValue", x.op, `CIDR block ${cidr} is malformed`);
      }
      const [low, high] = [Number(r.FromPort), Number(r.ToPort)];
      if (proto !== "-1" && (Number.isNaN(low) || Number.isNaN(high)))
        throw refused("InvalidParameterValue", x.op, `Invalid value 'Must specify both from and to ports with TCP/UDP.' for portRange.`); // prettier-ignore
      if (proto !== "-1" && (low > high || high > 65535 || low < -1))
        throw refused("InvalidParameterValue", x.op, low > high ? `Invalid TCP range` : `Invalid value '${high}' for ToPort. Port must be between 0 and 65535`); // prettier-ignore
      return { proto, from: proto === "-1" ? 0 : low, to: proto === "-1" ? 65535 : high, ranges };
    });
  }
  function ports(text) {
    const [, from, to] = /^(-?\d+)(?:-(\d+))?$/.exec(text) || [];
    if (from === undefined)
      throw new Stop("\nport parameter should be of the form <from[-to]> (e.g. 22 or 22-25)", 252);
    return { from: Number(from), to: Number(to ?? from) };
  }
  const RULES = "group-id: group-name: protocol: port: cidr: ip-permissions+ tag-specifications+ source-group: group-owner:"; // prettier-ignore
  function changeRules(x, allow) {
    const { A, w } = x;
    const sg = groupOf(x);
    const rules = rulesOf(x);
    const same = (a, b) => a.proto === b.proto && a.from === b.from && a.to === b.to;
    const made = [];
    for (const r of rules)
      for (const { CidrIp: cidr, Description } of r.ranges) {
        const old = sg.ingress.find((o) => same(o, r) && o.cidrs.includes(cidr));
        const what = `${r.proto === "-1" ? "ALL" : `${r.proto}/${r.from === r.to ? r.from : `${r.from}-${r.to}`}`}`;
        if (allow && old)
          throw refused("InvalidPermission.Duplicate", x.op, `the specified rule "peer: ${cidr}, ${r.proto === "-1" ? "ALL" : r.proto.toUpperCase()}, from port: ${r.from}, to port: ${r.to}, ALLOW" already exists`); // prettier-ignore
        if (!allow && !old)
          throw refused(
            "InvalidPermission.NotFound",
            x.op,
            "The specified rule does not exist in this security group.",
          );
        if (allow) {
          const { proto, from, to } = r;
          sg.ingress.push({ proto, from, to, cidrs: [cidr], ...(Description ? { desc: Description } : {}) });
          w.emit(`SG ${sg.id}: allow ${what} from ${cidr}`, cidr === "0.0.0.0/0" && r.from <= 22 && r.to >= 22 ? "WARN" : "INFO"); // prettier-ignore
        } else {
          old.cidrs = old.cidrs.filter((c) => c !== cidr);
          sg.ingress = sg.ingress.filter((o) => o.cidrs.length);
          w.emit(`SG ${sg.id}: revoked ${what} from ${cidr}`);
        }
        const id = `sgr-${U.hex(sg.id + r.proto + r.from + cidr, 17)}`;
        made.push({
          SecurityGroupRuleId: id,
          GroupId: sg.id,
          ...(allow ? { GroupOwnerId: A.account } : {}),
          IsEgress: false,
          IpProtocol: r.proto,
          FromPort: r.proto === "-1" ? -1 : r.from,
          ToPort: r.proto === "-1" ? -1 : r.to,
          CidrIpv4: cidr,
          Description,
          ...(allow ? { SecurityGroupRuleArn: A.arn("ec2", `security-group-rule/${id}`) } : {}),
        });
      }
    return { Return: true, [allow ? "SecurityGroupRules" : "RevokedSecurityGroupRules"]: made };
  }
  /** start, stop and terminate: the answer has the state before and the one on the way. */
  function changeState(x, state, on, key) {
    const list = wanted(x);
    const from = list.map((i) => i.state);
    const gone = list.find((i) => i.state === "terminated");
    if (gone && state !== "terminated")
      throw refused("IncorrectInstanceState", x.op, `The instance '${gone.id}' is not in a state from which it can be ${state === "running" ? "started" : "stopped"}.`); // prettier-ignore
    const next = (was) => (was === state ? state : on);
    list.forEach((i) => {
      if (i.state !== state) x.w.emit(`EC2 ${i.id} ${state}`);
      i.state = state;
    });
    const named = (s) => ({ Code: CODES[s], Name: s });
    return {
      [key]: list.map((i, k) => ({ InstanceId: i.id, CurrentState: named(next(from[k])), PreviousState: named(from[k]) })), // prettier-ignore
    };
  }
  const zonesOf = (region) => ["a", "c", "d"].map((z) => region + z);
  const REGIONS = "ap-south-1 eu-north-1 eu-west-3 eu-west-2 eu-west-1 ap-northeast-3 ap-northeast-2 ap-northeast-1 ca-central-1 sa-east-1 ap-southeast-1 ap-southeast-2 eu-central-1 us-east-1 us-east-2 us-west-1 us-west-2".split(" "); // prettier-ignore

  const EC2 = {
    "describe-instances": [
      `instance-ids+ filters+ max-results: next-token: dry-run no-dry-run ${PAGES}`,
      (x) => {
        const list = wanted(x);
        const shown = filtered(
          x,
          x.op,
          list.map((i) => instanceJson(x.A, i)),
        );
        return {
          Reservations: shown.map((o) => ({
            ReservationId: `r-${U.hex(o.InstanceId, 17)}`,
            OwnerId: x.A.account,
            Groups: [],
            Instances: [o],
          })),
        };
      },
    ],
    "describe-security-groups": [
      `group-ids+ group-names+ filters+ max-results: next-token: dry-run no-dry-run ${PAGES}`,
      (x) => {
        const { "group-ids": ids, "group-names": names } = x.f;
        let list = x.here ? Object.values(x.A.sgs) : [];
        const none = (ids || []).find((id) => !list.some((g) => g.id === id));
        if (none) throw refused("InvalidGroup.NotFound", x.op, `The security group '${none}' does not exist`);
        const noName = (names || []).find((n) => !list.some((g) => g.name === n));
        if (noName) throw refused("InvalidGroup.NotFound", x.op, `The security group '${noName}' does not exist in default VPC '${VPC}'`); // prettier-ignore
        if (ids) list = list.filter((g) => ids.includes(g.id));
        if (names) list = list.filter((g) => names.includes(g.name));
        x.w.flags.sgDescribed = true;
        return { SecurityGroups: filtered(x, x.op, list.map((g) => groupJson(x.A, g))) }; // prettier-ignore
      },
    ],
    "authorize-security-group-ingress": [`${RULES} dry-run no-dry-run ${PAGES}`, (x) => changeRules(x, true)],
    "revoke-security-group-ingress": [`${RULES} security-group-rule-ids+ dry-run no-dry-run ${PAGES}`, (x) => changeRules(x, false)], // prettier-ignore
    "create-security-group": [
      `group-name: description: vpc-id: tag-specifications+ dry-run no-dry-run ${PAGES}`,
      (x) => {
        const { "group-name": name, description, "vpc-id": vpc = VPC } = x.f;
        if (Object.values(x.A.sgs).some((g) => g.name === name))
          throw refused("InvalidGroup.Duplicate", x.op, `The security group '${name}' already exists for VPC '${vpc}'`);
        if (vpc !== VPC) throw refused("InvalidVpcID.NotFound", x.op, `The vpc ID '${vpc}' does not exist`);
        const id = `sg-${U.hex(`sg ${name} ${x.w.now()}`, 17)}`;
        x.A.addSG({ id, name, description, vpc });
        x.w.emit(`SG ${id} (${name}) created`);
        return { GroupId: id, SecurityGroupArn: x.A.arn("ec2", `security-group/${id}`) };
      },
      ["description", "group-name"],
    ],
    "delete-security-group": [
      `group-id: group-name: dry-run no-dry-run ${PAGES}`,
      (x) => {
        const sg = groupOf(x);
        if (x.A.instances.some((i) => i.state !== "terminated" && i.sgIds.includes(sg.id)))
          throw refused("DependencyViolation", x.op, `resource ${sg.id} has a dependent object`);
        delete x.A.sgs[sg.id];
        x.w.emit(`SG ${sg.id} deleted`);
        return { Return: true, GroupId: sg.id };
      },
    ],
    "start-instances": [`instance-ids+ dry-run no-dry-run ${PAGES}`, (x) => changeState(x, "running", "pending", "StartingInstances"), ["instance-ids"]], // prettier-ignore
    "stop-instances": [`instance-ids+ hibernate force dry-run no-dry-run ${PAGES}`, (x) => changeState(x, "stopped", "stopping", "StoppingInstances"), ["instance-ids"]], // prettier-ignore
    "terminate-instances": [`instance-ids+ dry-run no-dry-run ${PAGES}`, (x) => changeState(x, "terminated", "shutting-down", "TerminatingInstances"), ["instance-ids"]], // prettier-ignore
    "reboot-instances": [
      `instance-ids+ dry-run no-dry-run ${PAGES}`,
      (x) => {
        const off = wanted(x).find((i) => i.state !== "running");
        if (off) throw refused("IncorrectState", x.op, `The instance '${off.id}' is not in a state from which it can be rebooted.`); // prettier-ignore
        return {};
      },
      ["instance-ids"],
    ],
    "describe-instance-status": [
      `instance-ids+ filters+ include-all-instances no-include-all-instances dry-run no-dry-run ${PAGES}`,
      (x) => {
        const seen = (on) => ({ Details: on ? [{ Name: "reachability", Status: "passed" }] : [], Status: on ? "ok" : "not-applicable" }); // prettier-ignore
        const list = wanted(x)
          .filter((i) => i.state === "running" || x.f["include-all-instances"])
          .map((i) => ({
            AvailabilityZone: i.az,
            InstanceId: i.id,
            InstanceState: { Code: CODES[i.state], Name: i.state },
            InstanceStatus: seen(i.state === "running"),
            SystemStatus: seen(i.state === "running"),
          }));
        return { InstanceStatuses: filtered(x, x.op, list) };
      },
    ],
    "describe-vpcs": [
      `vpc-ids+ filters+ dry-run no-dry-run ${PAGES}`,
      (x) => {
        const ids = x.f["vpc-ids"];
        const none = (ids || []).find((id) => id !== VPC || !x.here);
        if (none) throw refused("InvalidVpcID.NotFound", x.op, `The vpc ID '${none}' does not exist`);
        const vpc = { OwnerId: x.A.account, InstanceTenancy: "default", IsDefault: true, VpcId: VPC, State: "available", CidrBlock: "10.0.0.0/16", DhcpOptionsId: "dopt-0c1d2e3f405162738" }; // prettier-ignore
        return { Vpcs: filtered(x, x.op, x.here ? [vpc] : []) };
      },
    ],
    "describe-subnets": [
      `subnet-ids+ filters+ dry-run no-dry-run ${PAGES}`,
      (x) => {
        const ids = x.f["subnet-ids"];
        const none = (ids || []).find((id) => id !== SUBNET || !x.here);
        if (none) throw refused("InvalidSubnetID.NotFound", x.op, `The subnet ID '${none}' does not exist`);
        const subnet = { OwnerId: x.A.account, SubnetArn: x.A.arn("ec2", `subnet/${SUBNET}`), SubnetId: SUBNET, State: "available", VpcId: VPC, CidrBlock: "10.0.1.0/24", AvailableIpAddressCount: 251 - x.A.instances.length, AvailabilityZone: x.A.region + "a", DefaultForAz: true, MapPublicIpOnLaunch: true }; // prettier-ignore
        return { Subnets: filtered(x, x.op, x.here ? [subnet] : []) };
      },
    ],
    "describe-regions": [
      `region-names+ filters+ all-regions no-all-regions dry-run no-dry-run ${PAGES}`,
      (x) => ({
        Regions: filtered(
          x,
          x.op,
          REGIONS.filter((r) => !x.f["region-names"] || x.f["region-names"].includes(r)).map((r) => ({
            OptInStatus: "opt-in-not-required",
            RegionName: r,
            Endpoint: `ec2.${r}.amazonaws.com`,
          })),
        ),
      }),
    ],
    "describe-availability-zones": [
      `zone-names+ filters+ dry-run no-dry-run ${PAGES}`,
      (x) => ({
        AvailabilityZones: filtered(
          x,
          x.op,
          zonesOf(x.region)
            .filter((z) => !x.f["zone-names"] || x.f["zone-names"].includes(z))
            .map((z) => ({ OptInStatus: "opt-in-not-required", Messages: [], RegionName: x.region, ZoneName: z, GroupName: x.region, NetworkBorderGroup: x.region, ZoneType: "availability-zone", State: "available" })), // prettier-ignore
        ),
      }),
    ],
    "create-tags": [
      `resources+ tags+ dry-run no-dry-run ${PAGES}`,
      (x) => {
        const tags = structs(x.f.tags, "tags", "Tags", ["Key", "Value"]);
        const found = x.f.resources.map((id) => [
          id,
          x.here && (x.A.instances.find((i) => i.id === id) || x.A.sgs[id]),
        ]);
        const [none] = found.find(([, o]) => !o) || [];
        if (none) throw refused(none.startsWith("sg-") ? "InvalidGroup.NotFound" : "InvalidInstanceID.NotFound", x.op, `The ${none.startsWith("sg-") ? "security group" : "instance ID"} '${none}' does not exist`); // prettier-ignore
        for (const [, o] of found)
          for (const { Key, Value = "" } of tags)
            if (Key === "Name" && x.A.instances.includes(o)) o.name = Value;
            else o.tags = [...(o.tags || []).filter((t) => t.Key !== Key), { Key, Value }];
        return {};
      },
      ["resources", "tags"],
    ],
  };

  /* ================================================================ EKS and STS */
  const EKS = {
    "list-clusters": [`include+ ${PAGES}`, (x) => ({ clusters: x.here ? Object.keys(x.A.eks) : [] })],
    "describe-cluster": [
      `name: ${PAGES}`,
      (x) => {
        const c = x.here && x.A.eks[x.f.name];
        if (!c) throw refused("ResourceNotFoundException", x.op, `No cluster found for name: ${x.f.name}.`);
        return {
          cluster: {
            name: c.name,
            arn: x.A.arn("eks", `cluster/${c.name}`),
            version: c.version,
            endpoint: c.endpoint,
            resourcesVpcConfig: { subnetIds: [SUBNET], securityGroupIds: [], vpcId: VPC, endpointPublicAccess: false, endpointPrivateAccess: true, publicAccessCidrs: [] }, // prettier-ignore
            status: c.status,
            platformVersion: "eks.12",
          },
        };
      },
      ["name"],
    ],
    "update-kubeconfig": [
      "name: kubeconfig: role-arn: dry-run verbose alias: user-alias:",
      (x) => {
        const { A, ctx, w, f } = x;
        const c = x.here && A.eks[f.name];
        if (!c) throw refused("ResourceNotFoundException", "DescribeCluster", `No cluster found for name: ${f.name}.`);
        const arn = A.arn("eks", `cluster/${f.name}`);
        const name = f.alias || arn;
        const existed = !!w.kube.contexts[name];
        const args = ["--region", x.region, "eks", "get-token", "--cluster-name", f.name, "--output", "json"];
        const file = IG.yaml.stringify({
          "apiVersion": "v1",
          "kind": "Config",
          "clusters": [{ cluster: { "server": c.endpoint, "certificate-authority-data": "LS0tLS1CRUdJTi...(training)" }, name: arn }], // prettier-ignore
          "contexts": [{ context: { cluster: arn, user: arn }, name }],
          "current-context": name,
          "users": [{ name: arn, user: { exec: { apiVersion: "client.authentication.k8s.io/v1beta1", command: "aws", args } } }], // prettier-ignore
        });
        if (f["dry-run"]) return { stdout: file };
        w.addContext(name, c.clusterName, "default", arn);
        const path = `${ctx.env.HOME || ctx.host.home}/.kube/config`;
        ctx.vfs.write(path, file, { mkdirs: true });
        w.emit(`kubeconfig updated for EKS ${f.name}`);
        return { stdout: `${existed ? "Updated context" : "Added new context"} ${name} to ${path}\n` };
      },
      ["name"],
    ],
    "get-token": [
      "cluster-name: cluster-id: role-arn:",
      (x) => ({
        kind: "ExecCredential",
        apiVersion: "client.authentication.k8s.io/v1beta1",
        spec: {},
        status: { expirationTimestamp: new Date(x.w.now() + 14 * 60e3).toISOString().replace(/\.\d+Z$/, "Z"), token: `k8s-aws-v1.${U.hex(`token ${x.w.now()}`, 64)}` }, // prettier-ignore
      }),
    ],
  };
  const STS = {
    "get-caller-identity": [
      PAGES,
      (x) => {
        x.w.flags.awsWhoami = true;
        const { account, userName } = x.A;
        return { UserId: `AIDA${U.hex("uid", 17).toUpperCase()}`, Account: account, Arn: `arn:aws:iam::${account}:user/${userName}` }; // prettier-ignore
      },
    ],
  };

  Object.assign(IG.awsKit.services, { ec2: EC2, eks: EKS, sts: STS });
  Object.assign(IG.awsKit, { REGIONS, wanted });
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
