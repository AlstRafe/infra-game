/* How disks are divided: fdisk, sfdisk and parted with the questions they ask, growpart, partprobe and partx. Their words
 * were compared with the real programs (util-linux 2.37, parted 3.4 of Ubuntu and 3.5 of RHEL). The disks themselves and
 * what is on them: storage.js.
 *
 * fdisk works on a copy of the partition table (Table) and writes it at the end; parted writes after every command. What
 * stood at the beginning of a partition stays on the disk when the partition is deleted (disk.traces): a new one that
 * begins at the same sector finds the file system again, which is how a partition is made larger by hand. */
(function (IG) {
  "use strict";
  const U = IG.util;
  const C = (IG.commands = IG.commands || {});
  const K = IG.storageKit;
  const { st, vols, findVol, inUse, newId, pname, hum1, humIEC, compact, protectedDev, PROTECTED, fail, root } = K;
  const SEC = 2048; // sectors in one MiB
  const MODEL = "Amazon Elastic Block Store";
  const sectors = (d) => Math.round(d.mib * SEC);
  const from = (p) => Math.round(p.start * SEC);
  const to = (p) => Math.round(p.end * SEC) - 1; // its last sector
  const volOf = (h, p) => vols(h).find((v) => v.o === p);
  const up = (n) => Math.ceil(n / SEC) * SEC;
  const nearest = (n) => Math.round(n / SEC) * SEC;
  const release = (h) => (h.os === "rhel" ? "2.37.4" : "2.37.2");

  /* ---------------------------------------------------------------- types */
  const MBR =
    "0 Empty|1 FAT12|2 XENIX root|3 XENIX usr|4 FAT16 <32M|5 Extended|6 FAT16|7 HPFS/NTFS/exFAT|8 AIX|9 AIX bootable|a OS/2 Boot Manager|b W95 FAT32|c W95 FAT32 (LBA)|e W95 FAT16 (LBA)|f W95 Ext'd (LBA)|10 OPUS|11 Hidden FAT12|12 Compaq diagnostics|14 Hidden FAT16 <32M|16 Hidden FAT16|17 Hidden HPFS/NTFS|18 AST SmartSleep|1b Hidden W95 FAT32|1c Hidden W95 FAT32 (LBA)|1e Hidden W95 FAT16 (LBA)|24 NEC DOS|27 Hidden NTFS WinRE|39 Plan 9|3c PartitionMagic recovery|40 Venix 80286|41 PPC PReP Boot|42 SFS|4d QNX4.x|4e QNX4.x 2nd part|4f QNX4.x 3rd part|50 OnTrack DM|51 OnTrack DM6 Aux1|52 CP/M|53 OnTrack DM6 Aux3|54 OnTrackDM6|55 EZ-Drive|56 Golden Bow|5c Priam Edisk|61 SpeedStor|63 GNU HURD or SysV|64 Novell Netware 286|65 Novell Netware 386|70 DiskSecure Multi-Boot|75 PC/IX|80 Old Minix|81 Minix / old Linux|82 Linux swap / Solaris|83 Linux|84 OS/2 hidden or Intel hibernation|85 Linux extended|86 NTFS volume set|87 NTFS volume set|88 Linux plaintext|8e Linux LVM|93 Amoeba|94 Amoeba BBT|9f BSD/OS|a0 IBM Thinkpad hibernation|a5 FreeBSD|a6 OpenBSD|a7 NeXTSTEP|a8 Darwin UFS|a9 NetBSD|ab Darwin boot|af HFS / HFS+|b7 BSDI fs|b8 BSDI swap|bb Boot Wizard hidden|bc Acronis FAT32 LBA|be Solaris boot|bf Solaris|c1 DRDOS/sec (FAT-12)|c4 DRDOS/sec (FAT-16 < 32M)|c6 DRDOS/sec (FAT-16)|c7 Syrinx|da Non-FS data|db CP/M / CTOS / ...|de Dell Utility|df BootIt|e1 DOS access|e3 DOS R/O|e4 SpeedStor|ea Linux extended boot|eb BeOS fs|ee GPT|ef EFI (FAT-12/16/32)|f0 Linux/PA-RISC boot|f1 SpeedStor|f4 SpeedStor|f2 DOS secondary|fb VMware VMFS|fc VMware VMKCORE|fd Linux raid autodetect|fe LANstep|ff BBT"
      .split("|")
      .map((l) => [l.slice(0, l.indexOf(" ")), l.slice(l.indexOf(" ") + 1)]);
  const GPT =
    "EFI System=C12A7328-F81F-11D2-BA4B-00A0C93EC93B|MBR partition scheme=024DEE41-33E7-11D3-9D69-0008C781F39F|Intel Fast Flash=D3BFE2DE-3DAF-11DF-BA40-E3A556D89593|BIOS boot=21686148-6449-6E6F-744E-656564454649|Sony boot partition=F4019732-066E-4E12-8273-346C5641494F|Lenovo boot partition=BFBFAFE7-A34F-448A-9A5B-6213EB736C22|PowerPC PReP boot=9E1A2D38-C612-4316-AA26-8B49521E5A8B|ONIE boot=7412F7D5-A156-4B13-81DC-867174929325|ONIE config=D4E6E2CD-4469-46F3-B5CB-1BFF57AFC149|Microsoft reserved=E3C9E316-0B5C-4DB8-817D-F92DF00215AE|Microsoft basic data=EBD0A0A2-B9E5-4433-87C0-68B6B72699C7|Microsoft LDM metadata=5808C8AA-7E8F-42E0-85D2-E1E90434CFB3|Microsoft LDM data=AF9B60A0-1431-4F62-BC68-3311714A69AD|Windows recovery environment=DE94BBA4-06D1-4D40-A16A-BFD50179D6AC|IBM General Parallel Fs=37AFFC90-EF7D-4E96-91C3-2D7AE055B174|Microsoft Storage Spaces=E75CAF8F-F680-4CEE-AFA3-B001E56EFC2D|HP-UX data=75894C1E-3AEB-11D3-B7C1-7B03A0000000|HP-UX service=E2A1E728-32E3-11D6-A682-7B03A0000000|Linux swap=0657FD6D-A4AB-43C4-84E5-0933C84B4F4F|Linux filesystem=0FC63DAF-8483-4772-8E79-3D69D8477DE4|Linux server data=3B8F8425-20E0-4F3B-907F-1A25A76F98E8|Linux root (x86)=44479540-F297-41B2-9AF7-D131D5F0458A|Linux root (x86-64)=4F68BCE3-E8CD-4DB1-96E7-FBCAF984B709|Linux root (ARM)=69DAD710-2CE4-4E3C-B16C-21A1D49ABED3|Linux root (ARM-64)=B921B045-1DF0-41C3-AF44-4C6F280D3FAE|Linux root (IA-64)=993D8D3D-F80E-4225-855A-9DAF8ED7EA97|Linux reserved=8DA63339-0007-60C0-C436-083AC8230908|Linux home=933AC7E1-2EB4-4F13-B844-0E14E2AEF915|Linux RAID=A19D880F-05FC-4D3B-A006-743F0F84911E|Linux LVM=E6D6D379-F507-44C2-A23C-238F2A3DF928|Linux variable data=4D21B016-B534-45C2-A9FB-5C16E091FD2D|Linux temporary data=7EC6F557-3BC5-4ACA-B293-16EF5DF639D1|Linux /usr (x86)=75250D76-8CC6-458E-BD66-BD47CC81A812|Linux /usr (x86-64)=8484680C-9521-48C6-9C11-B0720656F69E|Linux /usr (ARM)=7D0359A3-02B3-4F0A-865C-654403E70625|Linux /usr (ARM-64)=B0E01050-EE5F-4390-949A-9101B17104E9|Linux /usr (IA-64)=4301D2A6-4E3B-4B2A-BB94-9E0B2C4225EA|Linux root verity (x86)=D13C5D3B-B5D1-422A-B29F-9454FDC89D76|Linux root verity (x86-64)=2C7357ED-EBD2-46D9-AEC1-23D437EC2BF5|Linux root verity (ARM)=7386CDF2-203C-47A9-A498-F2ECCE45A2D6|Linux root verity (ARM-64)=DF3300CE-D69F-4C92-978C-9BFB0F38D820|Linux root verity (IA-64)=86ED10D5-B607-45BB-8957-D350F23D0571|Linux /usr verity (x86)=8F461B0D-14EE-4E81-9AA9-049B6FB97ABD|Linux /usr verity (x86-64)=77FF5F63-E7B6-4633-ACF4-1565B864C0E6|Linux /usr verity (ARM)=C215D751-7BCD-4649-BE90-6627490A4C05|Linux /usr verity (ARM-64)=6E11A4E7-FBCA-4DED-B9E9-E1A512BB664E|Linux /usr verity (IA-64)=6A491E03-3BE7-4545-8E38-83320E0EA880|Linux extended boot=BC13C2FF-59E6-4262-A352-B275FD6F7172|Linux user's home=773f91ef-66d4-49b5-bd83-d683bf40ad16|FreeBSD data=516E7CB4-6ECF-11D6-8FF8-00022D09712B|FreeBSD boot=83BD6B9D-7F41-11DC-BE0B-001560B84F0F|FreeBSD swap=516E7CB5-6ECF-11D6-8FF8-00022D09712B|FreeBSD UFS=516E7CB6-6ECF-11D6-8FF8-00022D09712B|FreeBSD ZFS=516E7CBA-6ECF-11D6-8FF8-00022D09712B|FreeBSD Vinum=516E7CB8-6ECF-11D6-8FF8-00022D09712B|Apple HFS/HFS+=48465300-0000-11AA-AA11-00306543ECAC|Apple APFS=7C3457EF-0000-11AA-AA11-00306543ECAC|Apple UFS=55465300-0000-11AA-AA11-00306543ECAC|Apple RAID=52414944-0000-11AA-AA11-00306543ECAC|Apple RAID offline=52414944-5F4F-11AA-AA11-00306543ECAC|Apple boot=426F6F74-0000-11AA-AA11-00306543ECAC|Apple label=4C616265-6C00-11AA-AA11-00306543ECAC|Apple TV recovery=5265636F-7665-11AA-AA11-00306543ECAC|Apple Core storage=53746F72-6167-11AA-AA11-00306543ECAC|Solaris boot=6A82CB45-1DD2-11B2-99A6-080020736631|Solaris root=6A85CF4D-1DD2-11B2-99A6-080020736631|Solaris /usr & Apple ZFS=6A898CC3-1DD2-11B2-99A6-080020736631|Solaris swap=6A87C46F-1DD2-11B2-99A6-080020736631|Solaris backup=6A8B642B-1DD2-11B2-99A6-080020736631|Solaris /var=6A8EF2E9-1DD2-11B2-99A6-080020736631|Solaris /home=6A90BA39-1DD2-11B2-99A6-080020736631|Solaris alternate sector=6A9283A5-1DD2-11B2-99A6-080020736631|Solaris reserved 1=6A945A3B-1DD2-11B2-99A6-080020736631|Solaris reserved 2=6A9630D1-1DD2-11B2-99A6-080020736631|Solaris reserved 3=6A980767-1DD2-11B2-99A6-080020736631|Solaris reserved 4=6A96237F-1DD2-11B2-99A6-080020736631|Solaris reserved 5=6A8D2AC7-1DD2-11B2-99A6-080020736631|NetBSD swap=49F48D32-B10E-11DC-B99B-0019D1879648|NetBSD FFS=49F48D5A-B10E-11DC-B99B-0019D1879648|NetBSD LFS=49F48D82-B10E-11DC-B99B-0019D1879648|NetBSD concatenated=2DB519C4-B10E-11DC-B99B-0019D1879648|NetBSD encrypted=2DB519EC-B10E-11DC-B99B-0019D1879648|NetBSD RAID=49F48DAA-B10E-11DC-B99B-0019D1879648|ChromeOS kernel=FE3A2A5D-4F32-41A7-B725-ACCC3285A309|ChromeOS root fs=3CB8E202-3B7E-47DD-8A3C-7FF2A13CFCEC|ChromeOS reserved=2E0A753D-9E48-43B0-8337-B15192CB1B5E|MidnightBSD data=85D5E45A-237C-11E1-B4B3-E89A8F7FC3A7|MidnightBSD boot=85D5E45E-237C-11E1-B4B3-E89A8F7FC3A7|MidnightBSD swap=85D5E45B-237C-11E1-B4B3-E89A8F7FC3A7|MidnightBSD UFS=0394EF8B-237E-11E1-B4B3-E89A8F7FC3A7|MidnightBSD ZFS=85D5E45D-237C-11E1-B4B3-E89A8F7FC3A7|MidnightBSD Vinum=85D5E45C-237C-11E1-B4B3-E89A8F7FC3A7|Ceph Journal=45B0969E-9B03-4F30-B4C6-B4B80CEFF106|Ceph Encrypted Journal=45B0969E-9B03-4F30-B4C6-5EC00CEFF106|Ceph OSD=4FBD7E29-9D25-41B8-AFD0-062C0CEFF05D|Ceph crypt OSD=4FBD7E29-9D25-41B8-AFD0-5EC00CEFF05D|Ceph disk in creation=89C57F98-2FE5-4DC0-89C1-F3AD0CEFF2BE|Ceph crypt disk in creation=89C57F98-2FE5-4DC0-89C1-5EC00CEFF2BE|VMware VMFS=AA31E02A-400F-11DB-9590-000C2911D1B8|VMware Diagnostic=9D275380-40AD-11DB-BF97-000C2911D1B8|VMware Virtual SAN=381CFCCC-7288-11E0-92EE-000C2911D0B2|VMware Virsto=77719A0C-A4A0-11E3-A47E-000C29745A24|VMware Reserved=9198EFFC-31C0-11DB-8F78-000C2911D1B8|OpenBSD data=824CC7A0-36A8-11E3-890A-952519AD3F61|QNX6 file system=CEF5A9AD-73BC-4601-89F3-CDEEEEE321A1|Plan 9 partition=C91818F9-8025-47AF-89D2-F030D7000C2C|HiFive FSBL=5B193300-FC78-40CD-8002-E86C45580B47|HiFive BBL=2E54B353-1271-4842-806F-E436D6AF6985"
      .split("|")
      .map((l) => l.split("=").reverse());
  const guid = (name) => GPT.find(([, n]) => n === name)[0];
  const LINUX = guid("Linux filesystem"),
    SWAP = guid("Linux swap"),
    LVM = guid("Linux LVM"),
    RAID = guid("Linux RAID"),
    ESP = guid("EFI System"),
    HOME = guid("Linux home");
  const ALIAS = {
    gpt: { linux: LINUX, swap: SWAP, home: HOME, uefi: ESP, raid: RAID, lvm: LVM },
    msdos: { linux: "83", swap: "82", extended: "5", uefi: "ef", raid: "fd", lvm: "8e", linuxex: "85" },
  };
  // what a script of sfdisk may write for a type
  const LETTER = {
    gpt: { L: LINUX, S: SWAP, H: HOME, U: ESP, R: RAID, V: LVM },
    msdos: { L: "83", S: "82", E: "5", X: "85", U: "ef", R: "fd", V: "8e" },
  };
  const typeName = (label, type) => {
    const known = (label === "gpt" ? GPT : MBR).find(([code]) => code.toLowerCase() === String(type).toLowerCase());
    return known ? known[1] : "unknown";
  };
  const usual = (label) => (label === "gpt" ? LINUX : "83");
  const isExt = (p) => /^(5|f|85)$/.test(p.type);
  /** Which type somebody means: a code, a number of the list, an alias, a name. null: none. */
  function typeFrom(label, text) {
    const s = text.trim();
    const alias = ALIAS[label][s.toLowerCase()];
    if (alias) return alias;
    if (label === "gpt") {
      if (/^\d+$/.test(s)) return (GPT[Number(s) - 1] || [null])[0];
      return /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(s) ? s.toUpperCase() : null;
    }
    return /^[\da-f]{1,2}$/i.test(s) ? parseInt(s, 16).toString(16) : null;
  }

  /* ---------------------------------------------------------------- the table */
  const { SIGN } = K;
  /** What is written at the beginning of a partition: it stays there when the partition goes. */
  const signOf = (h, p) => {
    const pv = st(h).pvs["/dev/" + p.name];
    if (!p.fs && !pv) return null;
    return { first: from(p), pv: pv || null, ...Object.fromEntries(SIGN.map((k) => [k, p[k]])) };
  };
  const kindOf = (sign) => (sign.pv ? "LVM2_member" : sign.fs);
  /** The table that is on the disk: the kernel goes on with an older one while a partition of it is in use. */
  const onDisk = (d) => d.next || d;
  const ids = {
    gpt: (h) => newId(h, "pt").toUpperCase(),
    msdos: (h, d) => "0x" + U.hex(h.name + d.name + st(h).seq++, 8),
  };

  /** Cylinders, heads and sectors as the kernel tells them for NVMe (fdisk), and as parted reckons. */
  const GEO = { heads: 64, sectors: 32 };
  const BIOS = { heads: 255, sectors: 63 };

  class Table {
    constructor(h, d) {
      const now = onDisk(d);
      this.h = h;
      this.d = d;
      this.label = now.pt;
      this.id = now.ptuuid || null;
      this.size = sectors(d);
      this.adding = false; // sfdisk -a: the partitions of before stay
      this.parts = now.parts.map((p) => ({
        num: p.num,
        first: from(p),
        last: to(p),
        type: p.type,
        name: p.pname || "",
        boot: !!p.boot,
        attrs: p.attrs || [],
        uuid: p.partuuid,
      }));
    }
    get gpt() {
      return this.label === "gpt";
    }
    get highest() {
      return this.size - (this.gpt ? 34 : 1);
    }
    get extended() {
      return this.gpt ? null : this.parts.find((p) => p.num < 5 && isExt(p)) || null;
    }
    find(num) {
      return this.parts.find((p) => p.num === num);
    }
    create(label) {
      this.label = label;
      this.parts = [];
      this.id = ids[label](this.h, this.d);
      return label === "gpt"
        ? `Created a new GPT disklabel (GUID: ${this.id}).`
        : `Created a new DOS disklabel with disk identifier ${this.id}.`;
    }
    /** What is free, from the front to the back. Within the extended partition every logical one needs room before it. */
    areas(inside = false, lowest = SEC) {
      const ext = this.extended;
      const gap = inside ? SEC : 0;
      const res = [];
      let at = inside ? ext.first + gap : lowest;
      const end = inside ? ext.last : this.highest;
      const taken = this.parts.filter((p) => this.gpt || p.num > 4 === inside).sort((a, b) => a.first - b.first);
      for (const p of taken) {
        if (p.first - gap > at) res.push({ first: at, last: p.first - gap - 1 });
        at = Math.max(at, p.last + 1 + gap);
      }
      if (at <= end) res.push({ first: at, last: end });
      return res;
    }
    /** What parted calls free. In front of a logical partition it keeps the rest of the cylinder for its table. */
    rests() {
      const { extended: ext } = this;
      const res = this.areas(false, this.gpt ? 34 : BIOS.sectors);
      if (!ext) return res;
      const round = BIOS.heads * BIOS.sectors;
      const inner = this.parts.filter((p) => p.num > 4).sort((a, b) => a.first - b.first);
      let before = ext.first; // the last sector that is taken
      let at = ext.first + BIOS.sectors;
      for (const p of inner) {
        let keep = Math.max(Math.floor((p.first - 1) / round) * round, before + 1);
        if (p.num === 5 && p.first - keep < BIOS.sectors) keep = p.first;
        if (keep > at) res.push({ first: at, last: keep - 1 });
        before = p.last;
        at = p.last + 1;
      }
      if (at <= ext.last) res.push({ first: at, last: ext.last });
      return res;
    }
    /** The numbers that a new partition may have. */
    free() {
      const all = Array.from({ length: this.gpt ? 128 : 4 }, (_, i) => i + 1);
      return all.filter((n) => !this.find(n));
    }
    add(num, first, last, x = {}) {
      const p = {
        num,
        first,
        last,
        type: x.type || usual(this.label),
        name: x.name || "",
        boot: !!x.boot,
        attrs: x.attrs || [],
        uuid: x.uuid || (this.gpt ? newId(this.h, "pu").toUpperCase() : null),
        wipe: false,
      };
      this.parts.push(p);
      this.parts.sort((a, b) => a.num - b.num);
      return p;
    }
    /** Without the extended partition its logical ones are gone too; behind a logical one the numbers move up. */
    remove(num) {
      const gone = this.find(num);
      this.parts = this.parts.filter((p) => p !== gone && !(gone.num < 5 && !this.gpt && isExt(gone) && p.num > 4));
      if (!this.gpt && num > 4) for (const p of this.parts) if (p.num > num) p.num--;
      return gone;
    }
    /** The file system or volume that begins at a sector of the disk. */
    signAt(first) {
      const { d, h } = this;
      const p = d.parts.find((x) => from(x) === first);
      return (p && signOf(h, p)) || (d.traces || []).find((x) => x.first === first) || null;
    }
    get sorted() {
      const by = [...this.parts].sort((a, b) => a.first - b.first).map((p) => p.num);
      const order = this.gpt ? by : [...by.filter((n) => n < 5), ...by.filter((n) => n > 4)];
      return order.join() === this.parts.map((p) => p.num).join();
    }
    /** Writes it. Returns the numbers of the partitions that are in use and were not left as they are, or with whole all
     *  that are in use: the kernel then keeps the old table until the next boot. */
    write(whole = false) {
      const { h, d } = this;
      const now = d.next ? this.asParts(d.next.parts) : this.asParts(d.parts);
      const held = d.parts.filter((p) => {
        const v = volOf(h, p);
        const same = now.find((x) => x.num === p.num && x.start === p.start && x.end >= p.end);
        return v && inUse(h, v) && (whole || !same);
      });
      if (held.length) d.next = { pt: this.label, ptuuid: this.id, parts: now };
      else settle(h, d, { pt: this.label, ptuuid: this.id, parts: now });
      return held.map((p) => p.num);
    }
    asParts(old) {
      const { h, d } = this;
      return this.parts.map((p) => {
        const before = old.find((x) => from(x) === p.first) || d.parts.find((x) => from(x) === p.first) || {};
        return {
          num: p.num,
          name: pname(d, p.num),
          start: p.first / SEC,
          end: (p.last + 1) / SEC,
          minor: before.minor || st(h).minor++,
          pname: p.name,
          type: p.type,
          boot: p.boot,
          attrs: p.attrs,
          wipe: !!p.wipe,
          partuuid: this.gpt ? p.uuid.toLowerCase() : `${this.id.slice(2)}-${String(p.num).padStart(2, "0")}`,
        };
      });
    }
  }
  /** The kernel takes over a table: what was at the beginning of a new partition is in it. */
  function settle(h, d, table) {
    const s = st(h);
    const old = d.parts;
    const traces = (d.traces || []).slice();
    for (const p of old) {
      const sign = signOf(h, p);
      const at = traces.findIndex((x) => x.first === from(p));
      if (at >= 0) traces.splice(at, 1);
      if (sign) traces.push(sign);
      delete s.pvs["/dev/" + p.name];
    }
    d.parts = table.parts.map((p) => {
      const at = traces.findIndex((x) => x.first === from(p));
      const sign = at >= 0 ? traces.splice(at, 1)[0] : null;
      const before = old.find((x) => from(x) === from(p));
      const keep = before && !p.wipe ? before : { mount: null };
      const res = Object.assign(keep, { fs: null, uuid: null }, p);
      delete res.wipe;
      if (sign && !p.wipe) {
        for (const k of SIGN) res[k] = sign[k];
        res.broken = !!sign.fs && sign.fs !== "swap" && sign.fsMiB > res.end - res.start + 0.01;
        if (sign.pv) s.pvs["/dev/" + p.name] = sign.pv;
      }
      return res;
    });
    // a whole disk that carried a file system or a volume of LVM has a partition table now
    if (d.fs || s.pvs["/dev/" + d.name]) {
      delete s.pvs["/dev/" + d.name];
      for (const k of SIGN) d[k] = null;
    }
    Object.assign(d, { pt: table.pt, ptuuid: table.ptuuid, traces, next: null });
    K.nodes(h);
  }
  /** The table of a disk goes. What its partitions held stays where it is, unless the whole disk is discarded. */
  IG.undivide = (h, d, discard) => {
    const none = { pt: null, ptuuid: null, parts: [] };
    if (d.parts.some((p) => inUse(h, volOf(h, p)))) d.next = none;
    else settle(h, d, none);
    if (discard) d.traces = [];
  };
  /** mkfs discards all blocks of a partition: what an older one held there is gone. */
  IG.discard = (d, p) => {
    d.traces = (d.traces || []).filter((x) => x.first < from(p) || x.first > to(p));
  };
  /** After a restart, or when nothing is in use any more, the table on the disk counts. */
  IG.partitionsBoot = (h) => {
    for (const d of h.disks || []) if (d.next) settle(h, d, d.next);
  };
  /** For missions: a disk that has been divided already. */
  IG.partition = (h, name, label, parts) => {
    st(h);
    const t = new Table(
      h,
      h.disks.find((d) => d.name === name),
    );
    t.create(label);
    for (const p of parts) t.add(p.num, p.first, p.last, p);
    t.write();
  };

  /* ---------------------------------------------------------------- what fdisk and sfdisk print */
  const grid = (rows, left, least = {}) => {
    const w = rows[0].map((_, k) => Math.max(least[k] || 0, ...rows.map((r) => r[k].length)));
    return rows
      .map((r) =>
        r
          .map((c, k) => (left.includes(k) ? c.padEnd(w[k]) : c.padStart(w[k])))
          .join(" ")
          .trimEnd(),
      )
      .join("\n");
  };
  const chs = (n) => {
    const { heads, sectors: track } = GEO;
    const c = Math.floor(n / (heads * track));
    return c > 1023 ? `1023/${heads - 1}/${track}` : `${c}/${Math.floor(n / track) % heads}/${(n % track) + 1}`;
  };
  /** … as `file` shows it: 0x2,0,33 */
  K.chsHex = (n) => {
    const [c, head, sector] = chs(n).split("/");
    return `0x${Number(c).toString(16)},${head},${sector}`;
  };
  const attrsOf = (p) =>
    ["RequiredPartition", "NoBlockIOProtocol", "LegacyBIOSBootable"].filter((a) => p.attrs.includes(a)).join(" ") +
    (p.attrs.some((a) => /^\d/.test(a)) ? ` GUID:${p.attrs.filter((a) => /^\d/.test(a)).join(",")}` : "");
  const cylinder = (n) => Math.floor(n / (GEO.heads * GEO.sectors)) + 1;
  const COLUMN = {
    "Device": (t, p) => "/dev/" + pname(t.d, p.num),
    "Boot": (t, p) => (p.boot ? "*" : ""),
    "Start": (t, p) => String(p.first),
    "End": (t, p) => String(p.last),
    "Sectors": (t, p) => String(p.last - p.first + 1),
    "Cylinders": (t, p) => String(cylinder(p.last - p.first + 1)),
    "Size": (t, p) => hum1((p.last - p.first + 1) * 512),
    "Id": (t, p) => p.type,
    "Type": (t, p) => typeName(t.label, p.type),
    "Type-UUID": (t, p) => p.type,
    "UUID": (t, p) => String(p.uuid).toUpperCase(),
    "Name": (t, p) => p.name,
    "Attrs": (t, p) => (t.gpt ? attrsOf(p).trim() : p.boot ? "80" : ""),
    "Start-C/H/S": (t, p) => chs(p.shown ?? p.first),
    "End-C/H/S": (t, p) => chs(p.last),
  };
  const LEFT = ["Device", "Boot", "Type", "Type-UUID", "UUID", "Name", "Attrs"];
  const COLUMNS = {
    gpt: ["Device", "Start", "End", "Sectors", "Size", "Type"],
    msdos: ["Device", "Boot", "Start", "End", "Sectors", "Size", "Id", "Type"],
  };
  const DETAILS = {
    gpt: ["Device", "Start", "End", "Sectors", "Type-UUID", "UUID", "Name", "Attrs"],
    msdos: ["Device", "Boot", "Start", "End", "Sectors", "Id", "Type", "Start-C/H/S", "End-C/H/S", "Attrs"],
  };
  /** -o size,type: the names of the columns are taken in any case */
  const columnOf = (name) => Object.keys(COLUMN).find((c) => c.toLowerCase() === name.toLowerCase());
  function tableText(t, o = {}) {
    if (!t.parts.length) return "";
    let cols = o.cols ? o.cols.map(columnOf) : (o.details ? DETAILS : COLUMNS)[t.label];
    if (cols.includes(undefined)) return "";
    if (o.cylinders) cols = cols.map((c) => (c === "Sectors" && !t.gpt ? "Cylinders" : c));
    const size = (p, c) =>
      c === "Size" && o.bytes
        ? String((p.last - p.first + 1) * 512)
        : o.cylinders && (c === "Start" || c === "End")
          ? String(cylinder(c === "Start" ? p.first : p.last))
          : COLUMN[c](t, p);
    const rows = [cols, ...t.parts.map((p) => cols.map((c) => size(p, c)))];
    const left = cols.map((c, k) => (LEFT.includes(c) ? k : -1));
    return `\n${grid(rows, left, { [cols.indexOf("Device")]: 10 })}\n${t.sorted ? "" : "\nPartition table entries are not in disk order.\n"}`;
  }
  const headOf = (name, mib, model) =>
    `Disk ${name}: ${humIEC(mib * 1048576)}, ${Math.round(mib * 1048576)} bytes, ${Math.round(mib * SEC)} sectors\n${model ? `Disk model: ${MODEL.padEnd(40)}\n` : ""}Units: sectors of 1 * 512 = 512 bytes\nSector size (logical/physical): 512 bytes / 512 bytes\nI/O size (minimum/optimal): ${model ? "4096 bytes / 4096 bytes" : "512 bytes / 512 bytes"}\n`;
  const labelText = (t) =>
    t.label ? `Disklabel type: ${t.gpt ? "gpt" : "dos"}\nDisk identifier: ${t.id || "0x00000000"}\n` : "";
  /** The disk with its table: o.cylinders and o.compatible (-c=dos) are the old ways of counting. */
  function headText(t, o = {}) {
    let head = headOf("/dev/" + t.d.name, t.d.mib, true);
    const round = GEO.heads * GEO.sectors;
    if (o.cylinders || o.compatible)
      head = head.replace(
        /^Units: .*\n/m,
        (units) =>
          `Geometry: ${GEO.heads} heads, ${GEO.sectors} sectors/track, ${Math.floor(t.size / round)} cylinders\n` +
          (o.cylinders ? `Units: cylinders of ${round} * 512 = ${round * 512} bytes\n` : units),
      );
    return o.only && o.only !== t.label ? head : head + labelText(t) + moreText(t, o);
  }
  const moreText = (t, o) =>
    o.details && t.gpt
      ? `First LBA: 2048\nLast LBA: ${t.highest}\nAlternative LBA: ${t.size - 1}\nPartition entries LBA: 2\nAllocated partition entries: 128\n`
      : "";
  const human2 = (b) => {
    let i = 0;
    while (b >= 1024 && i < 4) [b, i] = [b / 1024, i + 1];
    return `${Number(b.toFixed(2))} ${["B", "KiB", "MiB", "GiB", "TiB"][i]}`;
  };
  /** fdisk's F: what is free and large enough for a partition. */
  function freeText(t) {
    const areas = (t.label ? [...t.areas(), ...(t.extended ? t.areas(true) : [])] : [{ first: SEC, last: t.size - 1 }])
      .filter((a) => a.last - a.first + 1 >= SEC)
      .sort((a, b) => a.first - b.first);
    const size = (a) => a.last - a.first + 1;
    const all = areas.reduce((n, a) => n + size(a), 0);
    const rows = [["Start", "End", "Sectors", "Size"]].concat(
      areas.map((a) => [String(a.first), String(a.last), String(size(a)), hum1(size(a) * 512)]),
    );
    return `Unpartitioned space /dev/${t.d.name}: ${human2(all * 512)}, ${all * 512} bytes, ${all} sectors\nUnits: sectors of 1 * 512 = 512 bytes\nSector size (logical/physical): 512 bytes / 512 bytes\n${areas.length ? `\n${grid(rows, [])}\n` : ""}`;
  }
  /** fdisk's v */
  function verdict(t) {
    const size = (p) => p.last - p.first + 1;
    if (t.gpt) {
      const areas = t.areas();
      const all = areas.reduce((n, a) => n + size(a), 0);
      const largest = humIEC(Math.max(0, ...areas.map(size)) * 512);
      return `No errors detected.\nHeader version: 1.0\nUsing ${t.parts.length} out of 128 partitions.\nA total of ${all} free sectors is available in ${areas.length} segment${areas.length === 1 ? "" : `s (the largest is ${largest})`}.`;
    }
    const one = t.find(1);
    const used =
      1 +
      (one && !isExt(one) ? one.first - 1 : 0) +
      t.parts.filter((p) => p.num > 4 || !isExt(p)).reduce((n, p) => n + size(p) + (p.num > 4 ? 1 : 0), 0);
    return used > t.size
      ? `No errors detected.\nTotal allocated sectors ${used} greater than the maximum ${t.size}.`
      : `No errors detected.\nRemaining ${t.size - used} unallocated 512-byte sectors.`;
  }
  function typeList(label, h) {
    const own = (name) => (h.os === "rhel" ? name.replace("HiFive ", "HiFive Unleashed ") : name); // 2.37.4
    const names = Object.entries(ALIAS[label])
      .map(([n, code]) => `   ${n.padEnd(14)} - ${label === "gpt" ? code : code.toUpperCase().padStart(2, "0")}\n`)
      .join("");
    if (label === "gpt")
      return `${GPT.map(([code, name], i) => `${String(i + 1).padStart(3)} ${own(name).padEnd(30)} ${code}\n`).join("")}\nAliases:\n${names}`;
    const rows = Math.ceil(MBR.length / 4);
    let text = "\n";
    for (let r = 0; r < rows; r++)
      text +=
        [0, 1, 2, 3]
          .map((c) => MBR[c * rows + r])
          .filter(Boolean)
          .map(([code, name]) => `${code.padStart(2, "0")} ${name.slice(0, 15).padEnd(15)}`)
          .join("  ")
          .trimEnd() + "\n";
    return `${text}\nAliases:\n${names}`;
  }
  /** The table as text for sfdisk. */
  function dump(t) {
    const w = String(t.size).length + 4;
    const rows = t.parts.map(
      (p) =>
        `/dev/${pname(t.d, p.num)} : start=${String(p.first).padStart(w)}, size=${String(p.last - p.first + 1).padStart(w)}, type=${p.type}${
          t.gpt
            ? `, uuid=${p.uuid.toUpperCase()}${p.name ? `, name="${p.name}"` : ""}${p.attrs.length ? `, attrs="${attrsOf(p).trim()}"` : ""}`
            : p.boot
              ? ", bootable"
              : ""
        }\n`,
    );
    return `label: ${t.gpt ? "gpt" : "dos"}\nlabel-id: ${t.id}\ndevice: /dev/${t.d.name}\nunit: sectors\n${t.gpt ? `first-lba: 2048\nlast-lba: ${t.highest}\n` : ""}sector-size: 512\n${rows.length ? "\n" + rows.join("") : ""}`;
  }

  /* ---------------------------------------------------------------- scripts of sfdisk */
  const SIZE = /^([+-]?)(\d+(?:\.\d+)?)\s*(?:([kmgtp])(i?b)?)?$/i;
  /** A size in sectors, or null. bare: how many sectors a number without a letter stands for */
  const amount = (n, letter, unit) => {
    if (!letter) return Number(n);
    const power = "kmgtp".indexOf(letter.toLowerCase()) + 1;
    return Math.round((Number(n) * (/^b$/i.test(unit || "") ? 1000 : 1024) ** power) / 512);
  };
  /** One line of a script: {first, size, type, boot, name, uuid, num}, or an error in words. */
  function scriptLine(t, line, label) {
    const x = {};
    const at = /^\s*(\S*\D(\d+))?\s*:\s*(.*)$/.exec(line);
    let rest = line.trim();
    if (at && /=/.test(at[3])) [x.num, rest] = [Number(at[2]) || undefined, at[3]];
    const spot = (s, key) => {
      if (!s || s === "-" || s === "+") return true;
      const m = SIZE.exec(s);
      if (!m) return false;
      x[key] = amount(m[2], m[3], m[4]);
      x[key + "Rounded"] = !!m[3];
      return true;
    };
    const kind = (s) => {
      if (!s || s === "-") return true;
      x.type = LETTER[label][s] || typeFrom(label, s);
      return !!x.type;
    };
    if (/=/.test(rest)) {
      for (const part of rest.match(/(?:[^,"]|"[^"]*")+/g) || []) {
        const [key, value = ""] = part.trim().split(/\s*=\s*/);
        const v = value.replace(/^"(.*)"$/, "$1");
        if (key === "start") spot(v, "first");
        else if (key === "size") spot(v, "size");
        else if (key === "type" || key === "Id") {
          if (!kind(v)) return "unsupported command";
        } else if (key === "uuid") x.uuid = v;
        else if (key === "name") x.name = v;
        else if (key === "bootable") x.boot = true;
        else if (key === "attrs")
          x.attrs = v.split(/[\s,]+/).flatMap((a) => (a.startsWith("GUID:") ? a.slice(5).split(",") : [a]));
        else return "unsupported command";
      }
      return x;
    }
    const f = (/,/.test(rest) ? rest.split(",") : rest.split(/\s+/)).map((s) => s.trim());
    if (!spot(f[0], "first") || !spot(f[1], "size")) return "unsupported command";
    if (!kind(f[2])) return "type";
    x.boot = f[3] === "*";
    return x;
  }
  /** Adds what a line of a script asks for. Returns the new partition, or null where there is no room. */
  function addScripted(t, x) {
    const inside = !t.gpt && (x.num ? x.num > 4 : t.free().length === 0) && !!t.extended;
    const num = x.num || (inside ? 5 + t.parts.filter((p) => p.num > 4).length : t.free()[0]);
    if (!num || t.find(num)) return null;
    const areas = t.areas(inside, x.first < SEC ? Math.max(1, x.first) : SEC);
    const area =
      x.first !== undefined
        ? areas.find((a) => x.first >= a.first && x.first <= a.last)
        : areas.find((a) => up(a.first) + (x.size || 1) - 1 <= a.last);
    if (!area) return null;
    const first = x.first ?? up(area.first);
    let last = x.size ? first + x.size - 1 : area.last;
    if (x.size && x.sizeRounded) last = nearest(first + x.size) - 1;
    if (last > area.last) return null;
    return t.add(num, first, last, x);
  }
  const HEADER = /^(label|label-id|device|unit|first-lba|last-lba|table-length|sector-size|grain)\s*:\s*(.*)$/;
  const made = (t, p) =>
    `Created a new partition ${p.num} of type '${typeName(t.label, p.type)}' and of size ${humIEC((p.last - p.first + 1) * 512)}.`;
  /** The lines of a whole script, one after the other. say(prefix, text) */
  function applyScript(t, text, say) {
    let label = null,
      id = null,
      fresh = false;
    const begin = () => {
      if (fresh) return;
      fresh = true;
      const words = t.create(label || t.label || "msdos");
      if (id) t.id = t.gpt ? id.toUpperCase() : id;
      say(">>> ", id ? words.replace(/(GUID: |identifier )[^).]+/, `$1${t.id}`) : words);
    };
    let n = 0;
    for (const raw of text.split("\n")) {
      n++;
      const line = raw.replace(/#.*$/, "").trim();
      if (!line) continue;
      const head = HEADER.exec(line);
      if (head) {
        if (head[1] === "label") label = head[2] === "gpt" ? "gpt" : "msdos";
        if (head[1] === "label-id") id = head[2];
        say(">>> ", "Script header accepted.");
        continue;
      }
      const x = scriptLine(t, line, label || t.label || "msdos");
      if (x === "unsupported command") return `>>> line ${n}: unsupported command`;
      if (!t.adding) begin();
      const node = `/dev/${pname(t.d, (typeof x === "object" && x.num) || t.free()[0] || t.parts.length + 1)}`;
      if (typeof x === "string") return `${node}: Failed to add #${t.parts.length + 1} partition: Invalid argument`;
      const p = addScripted(t, x);
      if (!p)
        return `${node}: No free sectors available.\n${node}: Failed to add #${t.parts.length + 1} partition: No space left on device`;
      say(`/dev/${pname(t.d, p.num)}: `, made(t, p));
    }
    if (label && !fresh) begin();
    say(`/dev/${pname(t.d, t.parts.length + 1)}: `, "Done.");
    return null;
  }

  /* ---------------------------------------------------------------- fdisk */
  const MENU = {
    top: {
      msdos:
        "  DOS (MBR)\n   a   toggle a bootable flag\n   b   edit nested BSD disklabel\n   c   toggle the dos compatibility flag\n",
      gpt: "  GPT\n   M   enter protective/hybrid MBR\n",
    },
    rest: "\n  Generic\n   d   delete a partition\n   F   list free unpartitioned space\n   l   list known partition types\n   n   add a new partition\n   p   print the partition table\n   t   change a partition type\n   v   verify the partition table\n   i   print information about a partition\n\n  Misc\n   m   print this menu\n{units}   x   extra functionality (experts only)\n\n  Script\n   I   load disk layout from sfdisk script file\n   O   dump disk layout to sfdisk script file\n\n  Save & Exit\n   w   write table to disk and exit\n   q   quit without saving changes\n\n  Create a new label\n   g   create a new empty GPT partition table\n   G   create a new empty SGI (IRIX) partition table\n   o   create a new empty DOS partition table\n   s   create a new empty Sun partition table\n\n",
    expert: {
      msdos:
        "  DOS (MBR)\n   b   move beginning of data in a partition\n   i   change the disk identifier\n\n  Geometry (for the current label)\n   c   change number of cylinders\n   h   change number of heads\n   s   change number of sectors/track\n",
      gpt: "  GPT\n   i   change disk GUID\n   n   change partition name\n   u   change partition UUID\n   l   change table length\n   M   enter protective/hybrid MBR\n\n   A   toggle the legacy BIOS bootable flag\n   B   toggle the no block IO protocol flag\n   R   toggle the required partition flag\n   S   toggle the GUID specific bits\n",
    },
    expertRest:
      "\n  Generic\n   p   print the partition table\n   v   verify the partition table\n   d   print the raw data of the first sector from the device\n   D   print the raw data of the disklabel from the device\n   f   fix partitions order\n   m   print this menu\n\n  Save & Exit\n   q   quit without saving changes\n   r   return to main menu\n\n",
  };
  /** 1-3,5,6: the numbers somebody may type */
  const ranges = (list) => {
    const runs = [];
    for (const n of list) {
      const run = runs[runs.length - 1];
      if (run && run[run.length - 1] === n - 1) run.push(n);
      else runs.push([n]);
    }
    return runs.map((r) => (r.length > 2 ? `${r[0]}-${r[r.length - 1]}` : r.join(","))).join(",");
  };
  const GUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;
  function* fdiskTalk(ctx, h, d, opt) {
    const t = new Table(h, d);
    const hands = !!(ctx.io.stdin && ctx.io.stdin.tty); // somebody types
    let told = 0; // the first of several notes stands after an empty line
    let changed = false;
    const note = (text) => ctx.out((told++ ? "" : "\n") + text + "\n");
    const warn = (text) => {
      told = 0;
      ctx.err(text + "\n");
    };
    const reply = function* (text) {
      const typed = yield* ctx.ask(text, { again: true });
      return typeof typed === "string" ? typed.trim() : null;
    };
    const number = function* (query, lo, hi, usually, range = `${lo}-${hi}`, may = (n) => n >= lo && n <= hi) {
      told = 0;
      for (;;) {
        const text = yield* reply(`${query} (${range}, default ${usually}): `);
        if (text === null) return null;
        if (!text) return usually;
        const n = /^\d+$/.test(text) ? Number(text) : 0;
        if (may(n)) return n;
        warn("Value out of range.");
      }
    };
    /** Which partition is meant; of one there is no question. fresh: a number for a new one */
    const which = function* (fresh) {
      const list = fresh ? t.free() : t.parts.map((p) => p.num);
      if (!list.length) {
        warn(fresh ? "All partitions are already in use." : "No partition is defined yet!");
        return null;
      }
      if (list.length === 1) {
        note(`Selected partition ${list[0]}`);
        return list[0];
      }
      const last = list[list.length - 1];
      return yield* number("Partition number", list[0], last, fresh ? list[0] : last, ranges(list), (n) =>
        list.includes(n),
      );
    };
    const lastSector = function* (first, limit) {
      told = 0;
      for (;;) {
        const text = yield* reply(
          `Last sector, +/-sectors or +/-size{K,M,G,T,P} (${first}-${limit}, default ${limit}): `,
        );
        if (text === null) return null;
        if (!text) return limit;
        const m = SIZE.exec(text);
        if (!m) continue; // asked again, without a word
        const size = amount(m[2], m[3], m[4]);
        const n = m[1] === "+" ? first + size : m[1] === "-" ? limit - size : m[3] ? Infinity : size;
        if (n < first || n > limit) {
          warn("Value out of range.");
          continue;
        }
        return m[1] && m[3] ? Math.min(limit, Math.max(first + 1, nearest(n)) - 1) : n;
      }
    };
    const place = function* (num, inside, type) {
      const areas = t.areas(inside);
      if (!areas.length) return warn("No free sectors available.");
      const lo = areas[0].first,
        hi = areas[areas.length - 1].last;
      const good = areas.find((a) => up(a.first) <= a.last);
      let first, area;
      for (;;) {
        first = yield* number("First sector", lo, hi, good ? up(good.first) : lo);
        if (first === null) return;
        area = areas.find((a) => first >= a.first && first <= a.last);
        if (area) break;
        if (t.gpt) warn(`Sector ${first} already used.`);
        else note(`Sector ${first} is already allocated.`);
      }
      const last = yield* lastSector(first, area.last);
      if (last === null) return;
      const p = t.add(num, first, last, { type });
      changed = true;
      note(made(t, p));
      const sign = t.signAt(first);
      if (!sign || !hands || opt.wipeParts === "never") return;
      note(`Partition #${num} contains a ${kindOf(sign)} signature.`);
      ctx.out("\n");
      let said = opt.wipeParts === "always" ? "y" : "";
      while (!/^[yn]/i.test(said)) {
        const text = yield* reply("Do you want to remove the signature? [Y]es/[N]o: ");
        if (text === null) return;
        said = text;
      }
      told = 0;
      if (/^n/i.test(said)) return;
      p.wipe = true;
      note("The signature will be removed by a write command.");
    };
    const add = function* () {
      if (t.gpt) {
        const num = yield* which(true);
        if (num !== null) yield* place(num, false);
        return;
      }
      const own = t.parts.filter((p) => p.num < 5);
      const ext = t.extended;
      const free = 4 - own.length;
      let room = false; // of 1 MiB, before or between the primary ones in the order of their numbers, or behind them
      let at = SEC;
      for (const p of own) {
        if (at + SEC <= p.first) room = true;
        at = p.last + 1;
      }
      if (at + SEC <= t.size) room = true;
      const logical = function* () {
        const num = 5 + t.parts.length - own.length;
        note(`Adding logical partition ${num}`);
        yield* place(num, true);
      };
      if (!free || !room) {
        if (!ext)
          return note(
            free
              ? "All space for primary partitions is in use."
              : "To create more partitions, first replace a primary with an extended partition.",
          );
        note(free ? "All space for primary partitions is in use." : "All primary partitions are in use.");
        return yield* logical();
      }
      const usually = free === 1 && !ext ? "e" : "p";
      const items = {
        p: `primary (${own.length - (ext ? 1 : 0)} primary, ${ext ? 1 : 0} extended, ${free} free)`,
        ...(ext ? { l: "logical (numbered from 5)" } : { e: "extended (container for logical partitions)" }),
      };
      const menu = Object.entries(items)
        .map(([key, text]) => `   ${key}   ${text}\n`)
        .join("");
      told = 0;
      ctx.out("Partition type\n");
      let kind;
      do {
        ctx.out(menu);
        const text = yield* reply(`Select (default ${usually}): `);
        if (text === null) return;
        if (!text) note(`Using default response ${usually}.`);
        kind = (text || usually)[0].toLowerCase();
        if (!items[kind]) warn("Value out of range.");
      } while (!items[kind]);
      if (kind === "l") return yield* logical();
      const num = yield* which(true);
      if (num !== null) yield* place(num, false, kind === "e" ? "5" : undefined);
    };
    const collide = () => {
      const pv = st(h).pvs["/dev/" + d.name];
      const there = pv ? "LVM2_member" : d.fs || (onDisk(d).pt === "msdos" ? "dos" : onDisk(d).pt);
      if (!there || there === (t.gpt ? "gpt" : t.label ? "dos" : "") || opt.wipe === "never") return;
      warn(
        `The device contains '${there}' signature and it will be removed by a write command. See fdisk(8) man page and --wipe option for more details.`,
      );
    };
    const setType = function* () {
      const num = yield* which();
      if (num === null) return;
      const p = t.find(num);
      const old = typeName(t.label, p.type);
      for (;;) {
        const text = yield* reply(
          t.gpt ? "Partition type or alias (type L to list all): " : "Hex code or alias (type L to list all): ",
        );
        if (text === null) return;
        if (/^l$/i.test(text)) {
          ctx.out(typeList(t.label, h));
          continue;
        }
        if (!text) continue;
        let type = typeFrom(t.label, text);
        if (!type && t.gpt) return note(`Type of partition ${num} is unchanged: ${old}.`);
        if (!type || type === "0") {
          warn("Type 0 means free space to many systems. Having partitions of type 0 is probably unwise.");
          type = "0";
        }
        if (type !== p.type) changed = true;
        p.type = type;
        return note(`Changed type of partition '${old}' to '${type === "0" ? "unknown" : typeName(t.label, type)}'.`);
      }
    };
    const about = function* () {
      const num = yield* which();
      if (num === null) return;
      const p = t.find(num);
      const cols = t.gpt
        ? ["Device", "Start", "End", "Sectors", "Size", "Type", "Type-UUID", "UUID", "Name", "Attrs"]
        : "Device,Boot,Start,End,Sectors,Cylinders,Size,Id,Type,Start-C/H/S,End-C/H/S,Attrs".split(",");
      note(
        cols
          .map((c) => [c, COLUMN[c](t, p)])
          .filter(([, v]) => v !== "")
          .map(([c, v]) => `${c.padStart(15)}: ${v}`)
          .join("\n"),
      );
    };
    const asked = function* (query) {
      told = 0;
      return yield* reply(`\n${query}: `);
    };
    const write = () => {
      if (d.ro) return warn("fdisk: failed to write disklabel: Operation not permitted");
      const used = !!inUse(h, volOf(h, d) || { o: d, kind: "disk" });
      const held = t.write();
      note("The partition table has been altered.");
      if (!used) note("Calling ioctl() to re-read partition table.");
      for (const n of held) warn(`Failed to remove partition ${n} from system: Device or resource busy`);
      if (held.length)
        note("The kernel still uses the old partitions. The new table will be used at the next reboot. ");
      note("Syncing disks.");
      ctx.out("\n");
      return 0;
    };
    const expert = function* (key) {
      switch (key) {
        case "m":
          return ctx.out(`\nHelp (expert commands):\n\n${MENU.expert[t.label]}${MENU.expertRest}`);
        case "p":
          note((headText(t, { details: true }) + tableText(t, { details: true })).replace(/\n$/, ""));
          return;
        case "v":
          return note(verdict(t));
        case "f": {
          if (t.sorted) return note("Nothing to do. Ordering is correct already.");
          changed = true;
          const nums = t.parts.map((p) => p.num);
          t.parts.sort((a, b) => a.first - b.first).forEach((p, i) => (p.num = nums[i]));
          return note("Done.");
        }
        case "i": {
          const text = yield* asked(
            t.gpt ? "Enter new disk UUID (in 8-4-4-4-12 format)" : "Enter the new disk identifier",
          );
          if (!text) return;
          if (t.gpt ? !GUID.test(text) : !/^(0x)?[\da-f]{1,8}$/i.test(text))
            return warn(t.gpt ? "Failed to parse your UUID." : "Incorrect value.");
          const id = t.gpt
            ? text.toUpperCase()
            : "0x" +
              (/^0x/i.test(text) ? parseInt(text, 16) : Number(text) || parseInt(text, 16))
                .toString(16)
                .padStart(8, "0");
          note(`Disk identifier changed from ${t.id} to ${id}.`);
          t.id = id;
          changed = true;
          return;
        }
      }
      const own = t.gpt ? "nuABRS" : "b";
      if (!own.includes(key)) {
        if ((t.gpt ? "lMdD" : "chsdD").includes(key)) return warn(IG.t("ℹ この操作は再現していません。"));
        return warn(`${key}: unknown command`);
      }
      const num = yield* which();
      if (num === null) return;
      const p = t.find(num);
      if (key === "b") {
        const before = t.parts.filter((x) => x.last < p.first).map((x) => x.last + 1);
        const first = yield* number("New beginning of data", Math.max(0, ...before), p.last, p.first);
        if (first === null) return;
        p.shown ??= p.first; // cylinder, head and sector stay as they were written
        p.first = first;
        changed = true;
        return;
      }
      if (key === "n") {
        const text = yield* asked("New name");
        if (text === null) return;
        note(`Partition name changed from '${p.name}' to '${text.slice(0, 36)}'.`);
        p.name = text.slice(0, 36);
        changed = true;
        return;
      }
      if (key === "u") {
        const text = yield* asked("New UUID (in 8-4-4-4-12 format)");
        if (!text) return;
        if (!GUID.test(text)) return warn("Failed to parse your UUID.");
        note(`Partition UUID changed from ${p.uuid.toUpperCase()} to ${text.toUpperCase()}.`);
        p.uuid = text;
        changed = true;
        return;
      }
      let flag = { A: "LegacyBIOSBootable", B: "NoBlockIOProtocol", R: "RequiredPartition" }[key];
      if (key === "S") {
        const bit = yield* number("Enter GUID specific bit", 48, 63, 48);
        if (bit === null) return;
        flag = String(bit);
      }
      const on = !p.attrs.includes(flag);
      p.attrs = on ? [...p.attrs, flag] : p.attrs.filter((a) => a !== flag);
      changed = true;
      note(
        `The ${key === "S" ? `GUID specific bit ${flag}` : `${flag} flag`} on partition ${num} is ${on ? "enabled" : "disabled"} now.`,
      );
    };

    note(`Welcome to fdisk (util-linux ${release(h)}).`);
    note(
      "Changes will remain in memory only, until you decide to write them.\nBe careful before using the write command.\n",
    );
    if (inUse(h, volOf(h, d) || { o: d, kind: "disk" }))
      warn(
        "This disk is currently in use - repartitioning is probably a bad idea.\nIt's recommended to umount all file systems, and swapoff all swap\npartitions on this disk.\n",
      );
    if (!t.label) {
      collide();
      note("Device does not contain a recognized partition table.");
      note(t.create("msdos"));
      changed = true;
    }
    let deep = false; // x: the commands for experts
    for (;;) {
      ctx.out("\n");
      const text = yield* reply(deep ? "Expert command (m for help): " : "Command (m for help): ");
      const key = text === null ? "q" : text[0] || "";
      if (text === null && hands && changed) {
        const sure = yield* reply("\nAll unwritten changes will be lost, do you really want to quit? ");
        if (sure === null || /^n/i.test(sure)) continue;
      }
      if (key === "q") {
        ctx.out("\n");
        return 0;
      }
      if (deep) {
        if (key === "r") deep = false;
        else if (key) yield* expert(key);
        else warn("");
        continue;
      }
      switch (key) {
        case "":
          warn("");
          break;
        case "m":
          ctx.out(
            `\nHelp:\n\n${MENU.top[t.label]}${MENU.rest.replace("{units}", t.gpt ? "" : "   u   change display/entry units\n")}`,
          );
          break;
        case "p":
          note((headText(t, opt) + tableText(t, opt)).replace(/\n$/, ""));
          break;
        case "l":
          ctx.out(typeList(t.label, h));
          break;
        case "F":
          note(freeText(t).replace(/\n$/, ""));
          break;
        case "v":
          note(verdict(t));
          break;
        case "n":
          yield* add();
          break;
        case "d": {
          const num = yield* which();
          if (num === null) break;
          t.remove(num);
          changed = true;
          note(`Partition ${num} has been deleted.`);
          break;
        }
        case "t":
          yield* setType();
          break;
        case "i":
          yield* about();
          break;
        case "x":
          deep = true;
          break;
        case "w":
          return write();
        case "g":
        case "o":
          note(t.create(key === "g" ? "gpt" : "msdos"));
          changed = true;
          collide();
          break;
        case "I": {
          const name = yield* asked("Enter script file name");
          if (!name) break;
          const path = ctx.resolve(name);
          if (!ctx.vfs.isFile(path)) {
            warn(`Cannot open ${name}: No such file or directory`);
            break;
          }
          const bad = applyScript(t, ctx.vfs.read(path), (_, words) => /header|^Done/.test(words) || note(words));
          changed = true;
          if (bad) warn(`Failed to apply script ${name}: Invalid argument`);
          else note("Script successfully applied.");
          break;
        }
        case "O": {
          const name = yield* asked("Enter script file name");
          if (!name) break;
          const path = ctx.resolve(name);
          const no = IG.cannotWrite(ctx, path);
          if (no) {
            warn(`Cannot open ${name}: ${no}`);
            break;
          }
          ctx.vfs.write(path, dump(t), ctx.vfs.exists(path) ? {} : { owner: ctx.user, group: ctx.user });
          note("Script successfully saved.");
          break;
        }
        case "G":
        case "s":
        case "M":
        case "b":
          if ((key === "M") === t.gpt || key === "G" || key === "s") {
            warn(IG.t("ℹ この操作は再現していません。"));
            break;
          }
          warn(`${key}: unknown command`);
          break;
        case "a": {
          if (t.gpt) {
            warn("a: unknown command");
            break;
          }
          const num = yield* which();
          if (num === null) break;
          const p = t.find(num);
          p.boot = !p.boot;
          changed = true;
          note(`The bootable flag on partition ${num} is ${p.boot ? "enabled" : "disabled"} now.`);
          break;
        }
        case "u":
          if (!t.gpt) {
            opt.cylinders = !opt.cylinders;
            note(`Changing display/entry units to ${opt.cylinders ? "cylinders (DEPRECATED!)" : "sectors"}.`);
            break;
          }
          warn("u: unknown command");
          break;
        case "c":
          if (!t.gpt) {
            opt.compatible = !opt.compatible;
            note(`DOS Compatibility flag is ${opt.compatible ? "set (DEPRECATED!)" : "not set"}`);
            break;
          }
          warn("c: unknown command");
          break;
        default:
          warn(`${key}: unknown command`);
      }
    }
  }
  const FDISK_HELP =
    "\nUsage:\n fdisk [options] <disk>         change partition table\n fdisk [options] -l [<disk>...] list partition table(s)\n\nDisplay or manipulate a disk partition table.\n\nOptions:\n -b, --sector-size <size>      physical and logical sector size\n -B, --protect-boot            don't erase bootbits when creating a new label\n -c, --compatibility[=<mode>]  mode is 'dos' or 'nondos' (default)\n -L, --color[=<when>]          colorize output (auto, always or never)\n                                 colors are enabled by default\n -l, --list                    display partitions and exit\n -x, --list-details            like --list but with more details\n -n, --noauto-pt               don't create default partition table on empty devices\n -o, --output <list>           output columns\n -t, --type <type>             recognize specified partition table type only\n -u, --units[=<unit>]          display units: 'cylinders' or 'sectors' (default)\n -s, --getsz                   display device size in 512-byte sectors [DEPRECATED]\n     --bytes                   print SIZE in bytes rather than in human readable format\n     --lock[=<mode>]           use exclusive device lock (yes, no or nonblock)\n -w, --wipe <mode>             wipe signatures (auto, always or never)\n -W, --wipe-partitions <mode>  wipe signatures from new partitions (auto, always or never)\n\n -C, --cylinders <number>      specify the number of cylinders\n -H, --heads <number>          specify the number of heads\n -S, --sectors <number>        specify the number of sectors per track\n\n -h, --help                    display this help\n -V, --version                 display version\n\nAvailable output columns:\n gpt: Device Start End Sectors Size Type Type-UUID Attrs Name UUID\n dos: Device Start End Sectors Cylinders Size Type Id Attrs Boot End-C/H/S\n      Start-C/H/S\n bsd: Slice Start End Sectors Cylinders Size Type Bsize Cpg Fsize\n sgi: Device Start End Sectors Cylinders Size Type Id Attrs\n sun: Device Start End Sectors Cylinders Size Type Id Flags\n\nFor more details see fdisk(8).\n";
  /** The disk that the system itself is on. It is shown, never changed. */
  function rootText(h) {
    const g = h.diskGiB,
      sec = g * 2097152;
    const parts =
      h.os === "rhel"
        ? `Device           Start       End   Sectors  Size Type\n/dev/nvme0n1p1    2048   1230847   1228800  600M EFI System\n/dev/nvme0n1p2 1230848   3327999   2097152    1G Linux filesystem\n/dev/nvme0n1p3 3328000 ${sec - 34} ${sec - 34 - 3328000 + 1} ${hum1((sec - 3328000) * 512)} Linux LVM\n`
        : `Device           Start       End   Sectors  Size Type\n/dev/nvme0n1p1  227328 ${sec - 34} ${sec - 227362} ${(g - 0.1).toFixed(1)}G Linux filesystem\n/dev/nvme0n1p14   2048     10239      8192    4M BIOS boot\n/dev/nvme0n1p15  10240    227327    217088  106M EFI System\n\nPartition table entries are not in disk order.\n`;
    return `${headOf("/dev/nvme0n1", g * 1024, true)}Disklabel type: gpt\nDisk identifier: 8D6B5A4E-1C2B-4E87-9C0E-6E2F7B3A1D44\n\n${parts}`;
  }
  /** What is shown of a disk, a partition or a volume; null where there is nothing of that name. */
  function listed(h, dev, o) {
    if (dev === "/dev/nvme0n1") return rootText(h);
    const d = h.disks.find((x) => "/dev/" + x.name === dev);
    if (d) {
      const t = new Table(h, d);
      return headText(t, o) + (o.only && o.only !== t.label ? "" : tableText(t, o));
    }
    const v = findVol(h, dev);
    return v ? headOf(v.mapper || v.dev, v.mib, false) : null;
  }
  const allDisks = (h) => ["/dev/nvme0n1", ...h.disks.map((d) => "/dev/" + d.name)];
  const mappers = (h) => vols(h).flatMap((v) => (v.kind === "lvm" ? [v.mapper] : []));
  const missing = (prog, dev) => fail(`${prog}: cannot open ${dev}: No such file or directory`);
  /** fdisk -l, sfdisk -l: every disk that is named, or all there are */
  function showTables(ctx, prog, devs, o) {
    const h = ctx.host;
    let code = 0;
    const no = (dev, why) => {
      ctx.err(`${prog}: cannot open ${dev}: ${why}\n`);
      code = 1;
    };
    const every = root(ctx) ? [...allDisks(h), ...mappers(h)] : allDisks(h);
    (devs.length ? devs : every).forEach((dev, i) => {
      const shown = listed(h, dev, o);
      if (shown === null) return no(dev, "No such file or directory");
      if (!root(ctx)) return no(dev, "Permission denied");
      ctx.out((i ? "\n\n" : "") + shown);
      const label = /^Disklabel type: (\w+)/m.exec(shown);
      const odd = (o.cols || []).find((c) => !columnOf(c));
      if (!odd || !label) return undefined;
      ctx.err(`${prog}: ${label[1]} unknown column: ${odd}\n`);
      code = 1;
      return undefined;
    });
    return { stdout: "", stderr: "", code };
  }
  C.fdisk = function* (argv, ctx) {
    const h = ctx.host;
    st(h);
    const got = IG.getopt(argv, "b:Bc::C:hH:lL::no:sS:t:u::vVw:W:x", { "bytes": "", "color": "L", "compatibility": "c", "cylinders": "C", "heads": "H", "sectors": "S", "getsz": "s", "help": "h", "list": "l", "list-details": "x", "lock": "?", "noauto-pt": "n", "sector-size": "b", "type": "t", "units": "u", "version": "V", "output": "o", "protect-boot": "B", "wipe": "w", "wipe-partitions": "W" }); // prettier-ignore
    if (got.bad) return fail(`fdisk: ${got.bad}\nTry 'fdisk --help' for more information.`);
    const { f, pos } = got;
    if (f.h) return FDISK_HELP;
    if (f.V || f.v) return `fdisk from util-linux ${release(h)}\n`;
    for (const [key, what] of [
      ["w", "wipe"],
      ["W", "wipe"],
    ])
      if (f[key] && !/^(auto|always|never)$/.test(f[key])) return fail(`fdisk: unsupported ${what} mode`);
    const mode = (v) => String(v === true ? "" : v || "").replace(/^=/, "");
    const o = {
      details: !!f.x,
      bytes: !!f.bytes,
      cols: f.o ? String(f.o).split(",") : null,
      only: f.t ? { dos: "msdos", mbr: "msdos" }[f.t] || String(f.t) : null,
      cylinders: !!f.u && !/^sectors?$/.test(mode(f.u)) && /^(cylinders?|)$/.test(mode(f.u)) && mode(f.u) !== "",
      compatible: f.c !== undefined && mode(f.c) !== "nondos",
      wipe: f.w,
      wipeParts: f.W,
    };
    if (f.l || f.x) return showTables(ctx, "fdisk", pos, o);
    if (f.s) {
      const res = IG.cliOut();
      for (const dev of pos) {
        const v = findVol(h, dev);
        if (v) res.o(`${pos.length > 1 ? dev + ": " : ""}${Math.round(v.mib * 1024)}\n`);
        else res.e(`fdisk: cannot open ${dev}: No such file or directory`);
      }
      return res.r();
    }
    if (pos.length !== 1) return fail("fdisk: bad usage\nTry 'fdisk --help' for more information.");
    const dev = pos[0];
    const hello = `\nWelcome to fdisk (util-linux ${release(h)}).\nChanges will remain in memory only, until you decide to write them.\nBe careful before using the write command.\n\n`;
    const cannot = (why) => fail(`fdisk: cannot open ${dev}: ${why}`, 1, hello);
    if (!root(ctx) && dev.startsWith("/dev/")) return cannot("Permission denied");
    if (protectedDev(dev)) return fail(PROTECTED(dev));
    const d = h.disks.find((x) => "/dev/" + x.name === dev);
    if (!d)
      return cannot(
        findVol(h, dev)
          ? "Inappropriate ioctl for device"
          : ctx.vfs.isDir(ctx.resolve(dev))
            ? "Is a directory"
            : ctx.vfs.isFile(ctx.resolve(dev))
              ? "Invalid argument"
              : "No such file or directory",
      );
    return yield* fdiskTalk(ctx, h, d, o);
  };

  /* ---------------------------------------------------------------- sfdisk */
  const SFDISK_HELP =
    "\nUsage:\n sfdisk [options] <dev> [[-N] <part>]\n sfdisk [options] <command>\n\nDisplay or manipulate a disk partition table.\n\nCommands:\n -A, --activate <dev> [<part> ...] list or set bootable (P)MBR partitions\n -d, --dump <dev>                  dump partition table (usable for later input)\n -J, --json <dev>                  dump partition table in JSON format\n -g, --show-geometry [<dev> ...]   list geometry of all or specified devices\n -l, --list [<dev> ...]            list partitions of each device\n -F, --list-free [<dev> ...]       list unpartitioned free areas of each device\n -r, --reorder <dev>               fix partitions order (by start offset)\n -s, --show-size [<dev> ...]       list sizes of all or specified devices\n -T, --list-types                  print the recognized types (see -X)\n -V, --verify [<dev> ...]          test whether partitions seem correct\n     --delete <dev> [<part> ...]   delete all or specified partitions\n\n --part-label <dev> <part> [<str>] print or change partition label\n --part-type <dev> <part> [<type>] print or change partition type\n --part-uuid <dev> <part> [<uuid>] print or change partition uuid\n --part-attrs <dev> <part> [<str>] print or change partition attributes\n\n --disk-id <dev> [<str>]           print or change disk label ID (UUID)\n --relocate <oper> <dev>           move partition header\n\nArguments:\n <dev>                     device (usually disk) path\n <part>                    partition number\n <type>                    partition type, GUID for GPT, hex for MBR\n\nOptions:\n -a, --append              append partitions to existing partition table\n -b, --backup              backup partition table sectors (see -O)\n     --bytes               print SIZE in bytes rather than in human readable format\n     --move-data[=<typescript>] move partition data after relocation (requires -N)\n     --move-use-fsync      use fsync after each write when move data\n -f, --force               disable all consistency checking\n     --color[=<when>]      colorize output (auto, always or never)\n                             colors are enabled by default\n     --lock[=<mode>]       use exclusive device lock (yes, no or nonblock)\n -N, --partno <num>        specify partition number\n -n, --no-act              do everything except write to device\n     --no-reread           do not check whether the device is in use\n     --no-tell-kernel      do not tell kernel about changes\n -O, --backup-file <path>  override default backup file name\n -o, --output <list>       output columns\n -q, --quiet               suppress extra info messages\n -w, --wipe <mode>         wipe signatures (auto, always or never)\n -W, --wipe-partitions <mode>  wipe signatures from new partitions (auto, always or never)\n -X, --label <name>        specify label type (dos, gpt, ...)\n -Y, --label-nested <name> specify nested label type (dos, bsd)\n\n -G, --show-pt-geometry    deprecated, alias to --show-geometry\n -L, --Linux               deprecated, only for backward compatibility\n -u, --unit S              deprecated, only sector unit is supported\n\n -h, --help                display this help\n -v, --version             display version\n\nAvailable output columns:\n gpt: Device Start End Sectors Size Type Type-UUID Attrs Name UUID\n dos: Device Start End Sectors Cylinders Size Type Id Attrs Boot End-C/H/S\n      Start-C/H/S\n bsd: Slice Start End Sectors Cylinders Size Type Bsize Cpg Fsize\n sgi: Device Start End Sectors Cylinders Size Type Id Attrs\n sun: Device Start End Sectors Cylinders Size Type Id Flags\n\nFor more details see sfdisk(8).\n";
  C.sfdisk = function* (argv, ctx) {
    const h = ctx.host;
    st(h);
    const got = IG.getopt(argv, "aAbcdfFgGhJlLo:O:nN:qrsTu:vVX:Y:w:W:", { "activate": "A", "append": "a", "backup": "b", "backup-file": "O", "bytes": "", "color": "?", "lock": "?", "delete": "", "dump": "d", "help": "h", "force": "f", "json": "J", "label": "X", "label-nested": "Y", "list": "l", "list-free": "F", "list-types": "T", "no-act": "n", "no-reread": "", "no-tell-kernel": "", "move-data": "?", "move-use-fsync": "", "output": "o", "partno": "N", "reorder": "r", "show-geometry": "g", "quiet": "q", "verify": "V", "version": "v", "wipe": "w", "wipe-partitions": "W", "relocate": "?", "part-uuid": "", "part-label": "", "part-type": "", "part-attrs": "", "disk-id": "", "show-size": "s" }); // prettier-ignore
    if (got.bad) return fail(`sfdisk: ${got.bad}\nTry 'sfdisk --help' for more information.`);
    const { f, pos } = got;
    const o = IG.cliOut();
    if (f.h) return SFDISK_HELP;
    if (f.v) return `sfdisk from util-linux ${release(h)}\n`;
    const denied = (dev) => fail(`sfdisk: cannot open ${dev}: Permission denied`);
    const one = (dev) => {
      if (!dev) return fail("sfdisk: no disk device specified");
      if (!root(ctx)) return denied(dev);
      if (protectedDev(dev)) return fail(PROTECTED(dev));
      const d = h.disks.find((x) => "/dev/" + x.name === dev);
      return d || missing("sfdisk", dev);
    };
    if (f.T) {
      const label = f.X === "gpt" ? "gpt" : "msdos";
      return `Id  Name\n\n${label === "gpt" ? GPT.map(([c, n]) => `${c}  ${n}\n`).join("") : MBR.map(([c, n]) => `${c.padStart(2)}  ${n}\n`).join("")}`;
    }
    if (f.l) return showTables(ctx, "sfdisk", pos, { bytes: !!f.bytes, cols: f.o ? String(f.o).split(",") : null });
    if (f.s) return yield* C.fdisk(["-s", ...(pos.length ? pos : allDisks(h))], ctx);
    const reading = ["d", "J", "V", "F"].some((k) => f[k]);
    const part = ["part-type", "part-uuid", "part-label", "part-attrs", "delete", "disk-id", "A", "r"].find((k) => f[k]); // prettier-ignore
    if (reading && !pos.length && (f.F || f.V)) pos.push(...h.disks.map((x) => "/dev/" + x.name));
    const d = one(pos[0]);
    if ("code" in d && "stderr" in d) return d;
    const dev = "/dev/" + d.name;
    const t = new Table(h, d);
    if (reading) {
      if (f.F) return pos.map((x) => freeText(new Table(h, h.disks.find((y) => "/dev/" + y.name === x) || d))).join("\n"); // prettier-ignore
      if (!t.label) return fail(`sfdisk: ${dev}: does not contain a recognized partition table`);
      if (f.V) return `${dev}:\n${verdict(t)}\n`;
      if (f.d) return dump(t);
      const rows = t.parts.map((p) => {
        const x = [
          ["node", "/dev/" + pname(d, p.num)],
          ["start", p.first],
          ["size", p.last - p.first + 1],
          ["type", p.type],
          ...(t.gpt ? [["uuid", p.uuid.toUpperCase()], ...(p.name ? [["name", p.name]] : [])] : []),
          ...(p.boot ? [["bootable", true]] : []),
        ];
        return `{\n${x.map(([k, v]) => `            "${k}": ${JSON.stringify(v)}`).join(",\n")}\n         }`;
      });
      const head = [
        ["label", t.gpt ? "gpt" : "dos"],
        ["id", t.id],
        ["device", dev],
        ["unit", "sectors"],
        ...(t.gpt
          ? [
              ["firstlba", 2048],
              ["lastlba", t.highest],
            ]
          : []),
        ["sectorsize", 512],
      ];
      return `{\n   "partitiontable": {\n${head.map(([k, v]) => `      "${k}": ${JSON.stringify(v)}`).join(",\n")}${rows.length ? `,\n      "partitions": [\n         ${rows.join(",")}\n      ]` : ""}\n   }\n}\n`;
    }
    const done = () => {
      const held = t.write(true);
      const old =
        "Re-reading the partition table failed.: Device or resource busy\nThe kernel still uses the old table. The new table will be used at the next reboot or after you run partprobe(8) or partx(8).\n";
      return `\nThe partition table has been altered.\nCalling ioctl() to re-read partition table.\n${held.length ? old : ""}Syncing disks.\n`;
    };
    if (part) {
      if (!t.label) return fail(`sfdisk: ${dev}: does not contain a recognized partition table`);
      if (part === "disk-id") {
        if (!pos[1]) return t.id + "\n";
        const old = t.id;
        t.id = pos[1];
        return `Disk identifier changed from ${old} to ${t.id}.\n${done()}`;
      }
      if (part === "delete") {
        const nums = pos.length > 1 ? pos.slice(1).map(Number) : t.parts.map((p) => p.num);
        for (const n of nums.sort((a, b) => b - a)) {
          if (!t.find(n)) return fail(`sfdisk: ${dev}: partition ${n}: failed to delete`);
          t.remove(n);
        }
        return done();
      }
      if (part === "r") {
        if (t.sorted) return "Nothing to do. Ordering is correct already.\n";
        const nums = t.parts.map((p) => p.num);
        t.parts.sort((a, b) => a.first - b.first).forEach((p, i) => (p.num = nums[i]));
        return "Done.\n" + done();
      }
      if (part === "A") {
        if (pos.length < 2) return t.parts.filter((p) => p.boot).map((p) => `/dev/${pname(d, p.num)}\n`).join(""); // prettier-ignore
        for (const p of t.parts) p.boot = pos.slice(1).map(Number).includes(p.num);
        return `The bootable flag on partition ${pos[1]} is enabled now.\n${done()}`;
      }
      if (!pos[1]) return fail("sfdisk: no partition number specified");
      const p = t.find(Number(pos[1]));
      if (!p)
        return fail(`sfdisk: ${dev}: partition ${pos[1]}: partition table contains only ${t.parts.length} partitions`);
      const key = { "part-type": "type", "part-uuid": "uuid", "part-label": "name", "part-attrs": "attrs" }[part];
      if (pos.length < 3)
        return `${key === "attrs" ? attrsOf(p).trim() : key === "uuid" ? p.uuid.toUpperCase() : p[key]}\n`;
      const old = p[key];
      if (key === "type") {
        const type = LETTER[t.label][pos[2]] || typeFrom(t.label, pos[2]);
        if (!type) return fail(`sfdisk: failed to parse ${t.gpt ? "GPT" : "DOS"} partition type '${pos[2]}'`);
        p.type = type;
        return done();
      }
      p[key] = key === "attrs" ? pos[2].split(/[\s,]+/) : pos[2];
      return `${key === "name" ? `Partition name changed from '${old}' to '${pos[2]}'.\n` : key === "uuid" ? `Partition UUID changed from ${old.toUpperCase()} to ${pos[2].toUpperCase()}.\n` : ""}${done()}`;
    }
    const hands = !!(ctx.io.stdin && ctx.io.stdin.tty);
    const quiet = !!f.q;
    const say = (text) => quiet || ctx.out(text);
    if (hands)
      ctx.out(
        `\nWelcome to sfdisk (util-linux ${release(h)}).\nChanges will remain in memory only, until you decide to write them.\nBe careful before using the write command.\n\n`,
      );
    const busy = !!inUse(h, volOf(h, d) || { o: d, kind: "disk" });
    if (!(f.n || f["no-reread"] || f.f)) {
      say(`Checking that no-one is using this disk right now ... ${busy ? "FAILED" : "OK"}\n`);
      if (busy) say("\n");
      if (busy)
        return fail(
          "This disk is currently in use - repartitioning is probably a bad idea.\nUmount all file systems, and swapoff all swap partitions on this disk.\nUse the --no-reread flag to suppress this check.\n\nsfdisk: Use the --force flag to overrule all checks.",
        );
      say("\n");
    }
    say(headText(t));
    if (t.label) say(`\nOld situation:\n${tableText(t)}`);
    t.adding = !!f.a;
    const only = f.N;
    if (only && t.find(Number(only))) t.parts = t.parts.filter((p) => p.num !== Number(only));
    if (only) t.adding = true;
    let bad = null;
    let sure = !hands; // "write" asks nothing, "quit" and the end of the input do
    if (hands) {
      ctx.out("\nType 'help' to get more information.\n\n");
      let fresh = t.adding;
      let label = null;
      for (;;) {
        const node = "/dev/" + pname(d, t.free()[0] || t.parts.length + 1);
        const typed = yield* ctx.ask(fresh ? `${node}: ` : ">>> ", { again: true });
        const line = typeof typed === "string" ? typed.trim() : null;
        if (line === null) {
          ctx.out("Done.\n");
          break;
        }
        if (line === "write") sure = true;
        if (line === "write" || line === "quit") break;
        if (line === "abort") return "Leaving.\n\n";
        if (line === "print") {
          ctx.out(`\n${headText(t)}${tableText(t)}`);
          continue;
        }
        if (line === "help") {
          ctx.out(
            "\n Commands:\n   write    write table to disk and exit\n   quit     show new situation and wait for user's feedback before write\n   abort    exit sfdisk shell\n   print    display the partition table\n   help     show this help text\n\n   Ctrl-D   the same as 'quit' command\n\n Input format:\n   <start>, <size>, <type>, <bootable>\n\n   <start>  Beginning of the partition in sectors, or bytes if\n            specified in the format <number>{K,M,G,T,P,E,Z,Y}.\n            The default is the first free space.\n\n   <size>   Size of the partition in sectors, or bytes if\n            specified in the format <number>{K,M,G,T,P,E,Z,Y}.\n            The default is all available space.\n\n   <type>   The partition type.  Default is a Linux data partition.\n            MBR: hex or L,S,E,X,U,R,V shortcuts.\n            GPT: UUID or L,S,H,U,R,V shortcuts.\n\n   <bootable>  Use '*' to mark an MBR partition as bootable.\n\n Example:\n   , 4G     Creates a 4GiB partition at default start offset.\n",
          );
          continue;
        }
        if (!line) continue;
        const head = HEADER.exec(line);
        if (head) {
          if (head[1] === "label") label = head[2] === "gpt" ? "gpt" : "msdos";
          ctx.out("Script header accepted.\n");
          continue;
        }
        const x = scriptLine(t, line, label || t.label || "msdos");
        if (typeof x === "string") {
          ctx.err("unsupported command\n");
          continue;
        }
        if (!fresh) {
          fresh = true;
          ctx.out(t.create(label || t.label || "msdos") + "\n");
        }
        const p = addScripted(t, x);
        if (!p) {
          ctx.err(
            `No free sectors available.\nFailed to add #${t.parts.length + 1} partition: No space left on device\n`,
          );
          continue;
        }
        ctx.out(
          `${made(t, p)}\n   /dev/${pname(d, p.num)} : ${String(p.first).padStart(12)} ${String(p.last).padStart(12)} (${hum1((p.last - p.first + 1) * 512)}) ${typeName(t.label, p.type)}\n`,
        );
      }
    } else {
      say("\n");
      bad = applyScript(t, String(ctx.stdin), (prefix, text) => say(`${prefix}${text}\n`));
      if (bad) ctx.err(bad + "\n");
    }
    if (bad && !/^>>>/.test(bad)) return { stdout: "Leaving.\n\n", stderr: "", code: 1 };
    say(`\nNew situation:\n${labelText(t)}${tableText(t)}`);
    if (bad) return { stdout: "Leaving.\n\n", stderr: "", code: 1 };
    if (f.n) {
      say("The partition table is unchanged (--no-act).\n");
      return 0;
    }
    if (!sure) {
      let said = "";
      ctx.out("\n");
      while (!/^[yn]/i.test(said)) {
        const typed = yield* ctx.ask("Do you want to write this to disk? [Y]es/[N]o: ", { again: true });
        said = typeof typed === "string" ? typed.trim() : "n";
      }
      if (/^n/i.test(said)) return "Leaving.\n";
    }
    if (d.ro) return 1; // without a word
    say(done());
    return o.r();
  };

  /* ---------------------------------------------------------------- parted */
  const SCALE = { s: 512, b: 1, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4 }; // prettier-ignore
  const UNIT = ["s", "B", "kB", "MB", "GB", "TB", "compact", "cyl", "chs", "%", "kiB", "MiB", "GiB", "TiB"];
  const FSTYPES =
    "zfs, udf, btrfs, nilfs2, ext4, ext3, ext2, f2fs, fat32, fat16, hfsx, hfs+, hfs, jfs, swsusp, linux-swap(v1), linux-swap(v0), ntfs, reiserfs, freebsd-ufs, hp-ufs, sun-ufs, xfs, apfs2, apfs1, asfs, amufs5, amufs4, amufs3, amufs2, amufs1, amufs0, amufs, affs7, affs6, affs5, affs4, affs3, affs2, affs1, affs0, linux-swap, linux-swap(new), linux-swap(old)";
  const fsTypes = (rhel) => FSTYPES.split(", ").filter((x) => !rhel || !/^(zfs|freebsd-ufs)$/.test(x));
  const FLAG = {
    gpt: {
      boot: ESP,
      swap: SWAP,
      raid: RAID,
      lvm: LVM,
      msftres: guid("Microsoft reserved"),
      msftdata: guid("Microsoft basic data"),
      diag: guid("Windows recovery environment"),
      bios_grub: guid("BIOS boot"),
      prep: guid("PowerPC PReP boot"),
      esp: ESP,
      chromeos_kernel: guid("ChromeOS kernel"),
      bls_boot: guid("Linux extended boot"),
      hidden: "attr",
      legacy_boot: "attr",
      no_automount: "attr",
    },
    msdos: { boot: "attr", raid: "fd", lvm: "8e", swap: "82", lba: "", hidden: "", esp: "ef", prep: "41", diag: "12" },
  };
  const ATTR = { legacy_boot: "LegacyBIOSBootable", hidden: "RequiredPartition", no_automount: "63" };
  const flagsOf = (label, p) =>
    label === "gpt"
      ? [
          ...(p.type === ESP ? ["boot"] : []),
          ...Object.entries(FLAG.gpt)
            .filter(([n, code]) => n !== "boot" && code === p.type)
            .map(([n]) => n),
          ...Object.keys(ATTR).filter((n) => (p.attrs || []).includes(ATTR[n])),
        ]
      : [
          ...(p.boot ? ["boot"] : []),
          ...Object.entries(FLAG.msdos)
            .filter(([n, code]) => n !== "boot" && code && code === p.type)
            .map(([n]) => n),
          ...(/^(c|e|f)$/.test(p.type) ? ["lba"] : []),
        ];
  /** Sizes in the unit that somebody has chosen: 1049kB, 5120MiB, 0.98MiB, 2048s */
  function inUnit(bytes, unit, total) {
    const u = unit.toLowerCase();
    if (u === "compact") return compact(bytes);
    if (u === "s") return `${Math.floor(bytes / 512)}s`;
    if (u === "b") return `${Math.round(bytes)}B`;
    const { heads, sectors: track } = BIOS;
    if (u === "cyl") return `${Math.floor(bytes / 512 / heads / track)}cyl`;
    if (u === "chs") {
      const n = Math.floor(bytes / 512);
      return `${Math.floor(n / heads / track)},${Math.floor(n / track) % heads},${n % track}`;
    }
    const v = u === "%" ? (bytes * 100) / total : bytes / SCALE[u];
    const near = v < 10 ? v + 0.005 : v < 100 ? v + 0.05 : v + 0.5;
    return `${v.toFixed(near < 10 ? 2 : near < 100 ? 1 : 0)}${unit}`;
  }
  /* A place on the disk as somebody types it: the sector, and how far away from it is still what was meant. Units of a
   * power of two (4MiB) are exact, others (4MB) leave room. */
  const PUNCT = /[!-/:-@[-`{-~]/g;
  function spot(text, d, unit) {
    const total = sectors(d);
    const clip = (n) => Math.min(total - 1, Math.max(0, n));
    const outside = `Error: The location ${text} is outside of the device /dev/${d.name}.`;
    const copy = text.replace(/\s/g, "");
    if ((copy.match(PUNCT) || []).length === 2) {
      // 10,0,1: cylinder, head and sector
      const words = copy.replace(PUNCT, " ");
      const m = /^\s*(\d+)\s+(\d+)\s+(\d+)/.exec(words);
      if (!m) return `Error: "${words}" has invalid syntax for locations.`;
      const [c, h, s] = m.slice(1).map(Number);
      if (h >= BIOS.heads) return `Error: The maximum head value is ${BIOS.heads - 1}.`;
      if (s >= BIOS.sectors) return `Error: The maximum sector value is ${BIOS.sectors - 1}.`;
      const at = (c * BIOS.heads + h) * BIOS.sectors + s;
      return at >= total ? outside : { at, lo: at, hi: at, iec: false };
    }
    const [, number, end] = /^([\d,.-]*)(.*)$/.exec(copy);
    const n = parseFloat(number);
    if (Number.isNaN(n)) return "Error: Invalid number.";
    if (n > 0 && n < 1) return "Error: Use a smaller unit instead of a value < 1";
    const low = end.toLowerCase();
    const u =
      (low[1] === "i"
        ? /^[kmgt]/.test(low) && low[0] + "ib"
        : { "s": "s", "b": "b", "k": "kb", "m": "mb", "g": "gb", "t": "tb", "c": "cyl", "%": "%" }[low[0]]) ||
      { compact: "mb", chs: "s" }[unit.toLowerCase()] ||
      unit.toLowerCase();
    const size = u === "%" ? Math.floor((total * 512) / 100) : u === "cyl" ? BIOS.heads * BIOS.sectors * 512 : SCALE[u];
    const iec = /ib$/.test(u);
    const reach = iec ? 0 : Math.max(0, Math.floor(Math.ceil(size / 512) / 2) - 1);
    const at = Math.trunc((n * size) / 512) + (copy[0] === "-" ? total : 0);
    if (at - clip(at + reach) > reach || clip(at - reach) - at > reach) return outside;
    return { at: clip(at), lo: clip(at - reach), hi: clip(at + reach), iec };
  }
  const HELP = (rhel) => [
    ["align-check TYPE N", "check partition N for TYPE(min|opt) alignment"],
    ["help [COMMAND]", "print general help, or help on COMMAND"],
    ["mklabel,mktable LABEL-TYPE", "create a new disklabel (partition table)"],
    ["mkpart PART-TYPE [FS-TYPE] START END", "make a partition"],
    ["name NUMBER NAME", "name partition NUMBER as NAME"],
    rhel
      ? [
          "print [devices|free|list,all]",
          "display the partition table, or available devices, or free space, or all found partitions",
        ]
      : [
          "print [devices|free|list,all|NUMBER]",
          "display the partition table, available devices, free space, all found partitions, or a particular partition",
        ],
    ["quit", "exit program"],
    ["rescue START END", "rescue a lost partition near START and END"],
    ["resizepart NUMBER END", "resize partition NUMBER"],
    ["rm NUMBER", "delete partition NUMBER"],
    ["select DEVICE", "choose the device to edit"],
    ["disk_set FLAG STATE", "change the FLAG on selected device"],
    ["disk_toggle [FLAG]", "toggle the state of FLAG on selected device"],
    ["set NUMBER FLAG STATE", "change the FLAG on partition NUMBER"],
    ["toggle [NUMBER [FLAG]]", "toggle the state of FLAG on partition NUMBER"],
    ...(rhel ? [["type NUMBER TYPE-ID or TYPE-UUID", "type set TYPE-ID or TYPE-UUID of partition NUMBER"]] : []),
    ["unit UNIT", "set the default unit to UNIT"],
    ["version", "display the version number and copyright information of GNU Parted"],
  ];
  const helpOf = (h) => HELP(h.os === "rhel");
  const helpLine = (about, wide) => `  ${wrap([`${about[0].padEnd(40)} ${about[1]}`], wide, 2, 8)}\n`;
  const helpText = (h, wide) =>
    helpOf(h)
      .map((x) => helpLine(x, wide))
      .join("");
  const NUMBER_IS =
    "NUMBER is the partition number used by Linux.  On MS-DOS disk labels, the primary partitions number from 1 to 4, logical partitions from 5 onwards.\n";
  const PLACES_ARE =
    "START and END are disk locations, such as 4GB or 10%.  Negative values count from the end of the disk.  For example, -1s specifies exactly the last sector.\n";
  const STATE_IS = "STATE is one of: on, off\n";
  const LABELS = "aix amiga bsd dvh gpt mac msdos pc98 sun atari loop".split(" ");
  const DISK_FLAGS = "FLAG is one of: cylinder_alignment, pmbr_boot\n";
  const MORE = (rhel) => {
    const flags = `FLAG is one of: boot, root, swap, hidden, raid, lvm, lba, hp-service, palo, prep, msftres, bios_grub, atvrecv, diag, legacy_boot, msftdata, irst, esp, chromeos_kernel, bls_boot${rhel ? ", linux-home" : ""}\n`;
    return {
      "align-check": [NUMBER_IS, "desired alignment: minimum or optimal"],
      "mklabel": [`LABEL-TYPE is one of: ${LABELS.join(", ")}\n`],
      "mkpart": [
        "PART-TYPE is one of: primary, logical, extended\n",
        `FS-TYPE is one of: ${fsTypes(rhel).join(", ")}\n`,
        PLACES_ARE,
        "\n",
        "'mkpart' makes a partition without creating a new file system on the partition.  FS-TYPE may be specified to set an appropriate partition ID.\n",
      ],
      "name": [NUMBER_IS, "NAME is any word you want\n"],
      "print": [
        "Without arguments, 'print' displays the entire partition table. However with the following arguments it performs various other actions.\n",
        "  devices   : display all active block devices\n",
        "  free      : display information about free unpartitioned space on the current block device\n",
        "  list, all : display the partition tables of all active block devices\n",
        ...(rhel ? [] : ["  NUMBER    : display more detailed information about this particular partition\n"]),
      ],
      "rescue": [PLACES_ARE],
      "resize": ["The resize command was removed in parted 3.0\n"],
      "resizepart": [
        NUMBER_IS,
        PLACES_ARE.replace("START and END are disk locations", "END is disk location").replace("values count", "value counts"), // prettier-ignore
      ],
      "rm": [NUMBER_IS],
      "select": ["DEVICE is usually /dev/hda or /dev/sda\n"],
      "disk_set": [DISK_FLAGS, STATE_IS],
      "disk_toggle": [DISK_FLAGS],
      "set": [NUMBER_IS, flags, STATE_IS],
      "toggle": [NUMBER_IS, flags],
      "type": [NUMBER_IS, "TYPE_ID is a value between 0x01 and 0xff, TYPE_UUID is a UUID\n"],
      "unit": [`UNIT is one of: ${UNIT.join(", ")}\n`],
      "version": ["'version' displays copyright and version information corresponding to this copy of GNU Parted\n"],
    };
  };
  const versionText = (h) =>
    `${h.os === "rhel" ? "3.5\nCopyright (C) 2022" : "3.4\nCopyright (C) 2021"} Free Software Foundation, Inc.\nLicense GPLv3+: GNU GPL version 3 or later <https://gnu.org/licenses/gpl.html>.\nThis is free software: you are free to change and redistribute it.\nThere is NO WARRANTY, to the extent permitted by law.\n\nWritten by <http://git.debian.org/?p=parted/parted.git;a=blob_plain;f=AUTHORS>.\n`;
  /** Breaks texts at spaces like parted: `offset` columns of the first line are in use, the others begin with `indent`. */
  function wrap(texts, width, offset = 0, indent = 0) {
    let res = "",
      left = width - offset;
    texts.forEach((text, k) => {
      while (left < text.length || text.includes("\n")) {
        let cut = Math.min(left - 1, text.length - 1);
        if (text[cut + 1] === " ") cut++;
        while (cut > 0 && !/\s/.test(text[cut])) cut--;
        while (cut > 0 && text[cut] === " ") cut--;
        const at = text.slice(0, cut + 1).indexOf("\n");
        if (at >= 0) cut = at - 1;
        let next = cut + (at >= 0 ? 2 : 1);
        while (text[next] === " ") next++;
        if (cut > 0) res += text.slice(0, cut + 1);
        text = text.slice(next);
        left = width - indent;
        if (text || k < texts.length - 1) res += "\n" + " ".repeat(indent);
        else if (at >= 0) res += "\n";
      }
      res += text;
      left -= text.length;
    });
    return res;
  }

  /** One run of parted: `words` is what is left of its command line. */
  class Parted {
    constructor(ctx, d, o, words) {
      this.ctx = ctx;
      this.h = ctx.host;
      this.d = d;
      this.o = o;
      this.words = words;
      this.over = false;
      this.unit = "compact";
      this.touched = false; // something was written: /etc/fstab may need a look
      this.hints = new Map(); // the file system somebody named for a new partition, until the disk is read again
      this.hands = !o.script && !!(ctx.io.stdin && ctx.io.stdin.tty);
      this.wide = o.script ? Infinity : (ctx.io.fd[1] && ctx.io.fd[1].term && ctx.shell.columns) || 80;
    }
    say(text) {
      this.ctx.out(text);
    }
    /** An error or a warning; with several answers it is a question. Returns the answer, null without one. */
    *tell(text, ...answers) {
      this.ctx.err(wrap([text], this.wide) + "\n");
      if (answers.length < 2) return answers[0] || null;
      if (this.o.script || !this.hands) return null;
      return yield* this.word("", null, answers);
    }
    /** The next word of the line, or an answer to `prompt`. */
    *word(prompt, usually, list, rest = false) {
      const match = (w) => {
        const low = w.toLowerCase();
        const near = list.filter((x) => x.toLowerCase().startsWith(low));
        return list.find((x) => x.toLowerCase() === low) || (near.length === 1 ? near[0] : null);
      };
      if (list && list.length === 1) usually ??= list[0];
      const shown =
        list && list.length > 1 && list.length < 6
          ? `${prompt ? prompt + "  " : ""}${list.map((x) => (x === usually ? `[${x}]` : x)).join("/")}? `
          : `${prompt}${usually !== null && usually !== undefined ? `  [${usually}]? ` : " "}`;
      for (;;) {
        if (this.words.length) {
          const w = this.words.shift();
          if (!list) return w;
          const hit = match(w);
          if (hit) return hit;
          this.ctx.err(`parted: invalid token: ${w}\n`);
          this.words.length = 0;
          if (this.o.script) return null;
        }
        if (this.o.script) return usually ?? null;
        const typed = yield* this.ctx.ask(shown, { again: true });
        if (typeof typed !== "string") {
          this.over = !this.hands; // no more input
          return null;
        }
        const text = typed.trim();
        if (!text) {
          if (usually !== null && usually !== undefined) return usually;
          continue;
        }
        this.words = rest ? [text] : text.match(/"[^"]*"|'[^']*'|\S+/g).map((w) => w.replace(/^(["'])(.*)\1$/, "$2"));
      }
    }
    get table() {
      return new Table(this.h, this.d);
    }
    *write(t) {
      if (this.d.ro) {
        yield* this.tell(`Error: Operation not permitted during write on /dev/${this.d.name}`, "Cancel");
        return false;
      }
      t.write();
      this.touched = true;
      return true;
    }
    /** The table, or null after the words that there is none. */
    *read() {
      const t = this.table;
      if (t.label) return t;
      yield* this.tell(`Error: /dev/${this.d.name}: unrecognised disk label`, "Cancel");
      return null;
    }
    *partition(t, prompt = "Partition number?") {
      const w = yield* this.word(prompt);
      const n = w === null ? null : parseInt(w, 10) || 0;
      if (n === null || n < 0) {
        yield* this.tell("Error: Expecting a partition number.", "Cancel");
        return null;
      }
      const p = t.find(n);
      if (!p) yield* this.tell("Error: Partition doesn't exist.", "Cancel");
      return p || null;
    }
    /** May a partition that is mounted be changed? */
    *mayTouch(p) {
      const own = this.d.parts.find((x) => x.num === p.num);
      if (!own || !inUse(this.h, volOf(this.h, own))) return true;
      const words = `Warning: Partition /dev/${own.name} is being used. Are you sure you want to continue?`;
      return (yield* this.tell(words, "Yes", "No")) === "Yes";
    }
    *place(prompt, usually) {
      const w = yield* this.word(prompt, usually);
      if (w === null) return null;
      const at = spot(w, this.d, this.unit);
      if (typeof at !== "string") return at;
      yield* this.tell(at, "Cancel");
      return null;
    }
    info() {
      const { d, unit } = this;
      const bytes = sectors(d) * 512;
      const label = onDisk(d).pt;
      const flags = label === "gpt" && d.pmbrBoot ? "pmbr_boot" : "";
      return this.o.machine
        ? `BYT;\n/dev/${d.name}:${inUnit(bytes, unit, bytes)}:nvme:512:512:${label || "unknown"}:${MODEL}:${flags};\n`
        : `Model: ${MODEL} (nvme)\nDisk /dev/${d.name}: ${inUnit(bytes, unit, bytes)}\nSector size (logical/physical): 512B/512B\nPartition Table: ${label || "unknown"}\nDisk Flags: ${flags}\n`;
    }
    listing(withFree) {
      const { d, unit } = this;
      const t = this.table;
      const total = sectors(d) * 512;
      const f = (n) => inUnit(n, unit, total);
      const own = d.next ? [] : d.parts;
      const rows = t.parts.map((p) => {
        const real = own.find((x) => x.num === p.num) || {};
        const fresh = this.hints.get(p.first) || {};
        const fs = real.fs === "swap" ? "linux-swap(v1)" : real.fs || fresh.fs || "";
        const flags = flagsOf(t.label, p);
        if (fresh.lba && !flags.includes("lba")) flags.push("lba");
        return {
          first: p.first,
          last: p.last,
          num: String(p.num),
          kind: p.num > 4 && !t.gpt ? "logical" : isExt(p) ? "extended" : "primary",
          fs,
          name: p.name,
          flags: flags.join(", "),
        };
      });
      if (withFree) {
        rows.push(
          ...t.rests().map((a) => ({ ...a, num: "", kind: "", fs: "Free Space", name: "", flags: "", free: true })),
        );
      }
      rows.sort((a, b) => a.first - b.first || b.last - a.last);
      const sizes = (r) => [f(r.first * 512), f((r.last + 1) * 512 - 1), f((r.last - r.first + 1) * 512)];
      if (this.o.json) return this.asJson(t, rows, sizes);
      if (this.o.machine)
        return rows
          .map((r) =>
            r.free
              ? `1:${sizes(r).join(":")}:free;\n`
              : `${r.num}:${sizes(r).join(":")}:${r.fs}:${t.gpt ? r.name : ""}:${r.flags};\n`,
          )
          .join("");
      const all = [
        [
          "Number",
          "Start",
          "End",
          "Size",
          ...(t.gpt ? [] : ["Type"]),
          "File system",
          ...(t.gpt ? ["Name"] : []),
          "Flags",
        ],
        ...rows.map((r) => [
          r.num.padStart(2) + " ",
          ...sizes(r),
          ...(t.gpt ? [] : [r.kind]),
          r.fs,
          ...(t.gpt ? [r.name] : []),
          r.flags,
        ]),
      ];
      const w = all[0].map((_, k) => Math.max(...all.map((r) => r[k].length)));
      return `\n${all
        .map((r) =>
          r
            .map((c, k) => c.padEnd(w[k]))
            .join("  ")
            .trimEnd(),
        )
        .join("\n")}\n\n`;
    }
    /** parted -j (3.5) */
    asJson(t, rows, sizes) {
      const { d, unit } = this;
      const bytes = sectors(d) * 512;
      const disk = {
        "path": "/dev/" + d.name,
        "size": inUnit(bytes, unit, bytes),
        "model": MODEL,
        "transport": "nvme",
        "logical-sector-size": 512,
        "physical-sector-size": 512,
        "label": t.label,
        "max-partitions": t.gpt ? 128 : 4,
        ...(t.gpt && d.pmbrBoot ? { flags: ["pmbr_boot"] } : {}),
        "partitions": rows.map((r) => {
          const [start, end, size] = sizes(r);
          if (r.free) return { number: 0, start, end, size, type: "free" };
          const p = t.find(Number(r.num));
          return {
            number: p.num,
            start,
            end,
            size,
            type: r.kind,
            ...(t.gpt ? { "type-uuid": p.type.toLowerCase() } : { "type-id": "0x" + p.type.padStart(2, "0") }),
            ...(r.name ? { name: r.name } : {}),
            ...(r.fs ? { filesystem: r.fs } : {}),
            ...(r.flags ? { flags: r.flags.split(", ") } : {}),
          };
        }),
      };
      // its own way of writing: the flags stand one step further to the right, partitions follow without a line break
      return (
        JSON.stringify({ disk }, null, 3)
          .replace(/^( {12}"flags": \[\n)([^\]]*)^/gm, (_, a, b) => a + b.replace(/^ {15}/gm, " ".repeat(16)) + "")
          .replace(/\},\n {9}\{/g, "},{") + "\n"
      );
    }
    *print() {
      const next = this.words[0];
      if (next && /^(devices|free|list|all|\d+)$/.test(next)) {
        this.words.shift();
        if (next === "devices") {
          this.say(
            `/dev/nvme0n1 (${compact(this.h.diskGiB * 1024 ** 3)})\n${this.h.disks.map((x) => `/dev/${x.name} (${compact(sectors(x) * 512)})\n`).join("")}`,
          );
          return true;
        }
        if (next === "list" || next === "all") {
          this.say(allText(this.h, this.o));
          return true;
        }
        if (next !== "free") {
          const t = yield* this.read();
          if (!t) return false;
          if (t.find(Number(next))) return true;
          yield* this.tell("Error: Partition doesn't exist.", "Cancel");
          return false;
        }
      }
      if (!this.table.label) {
        yield* this.read();
        this.say(this.info());
        return false;
      }
      this.say((this.o.json ? "" : this.info()) + this.listing(next === "free"));
      return true;
    }
    *mklabel() {
      const type = yield* this.word("New disk label type?", null, ["aix", "amiga", "atari", "bsd", "dvh", "gpt", "loop", "mac", "msdos", "pc98", "sun"]); // prettier-ignore
      if (!type) {
        yield* this.tell("Error: Expecting a disk label type.", "Cancel");
        return false;
      }
      if (type !== "gpt" && type !== "msdos") {
        this.ctx.err(IG.t("ℹ このディスクラベルは再現していません。gpt か msdos を使ってください。") + "\n");
        return false;
      }
      const { d, h } = this;
      if (inUse(h, volOf(h, d) || { o: d, kind: "disk" })) {
        const words = `Partition(s) on /dev/${d.name} are being used.`;
        const go = yield* this.tell(`${this.o.script ? "Error" : "Warning"}: ${words}`, "Ignore", "Cancel");
        if (go !== "Ignore") return false;
      }
      const t = this.table;
      if (t.label && !this.o.script) {
        const words = `Warning: The existing disk label on /dev/${d.name} will be destroyed and all data on this disk will be lost. Do you want to continue?`;
        if ((yield* this.tell(words, "Yes", "No")) !== "Yes") return false;
      }
      t.create(type);
      return yield* this.write(t);
    }
    *mkpart() {
      const t = yield* this.read();
      if (!t) return false;
      const { d } = this;
      let kind = "normal",
        name = "";
      if (!t.gpt) {
        const own = t.parts.filter((p) => p.num < 5).length;
        const list = [
          ...(own < 4 ? ["primary"] : []),
          ...(own < 4 && !t.extended ? ["extended"] : []),
          ...(t.extended ? ["logical"] : []),
        ];
        if (!list.length) {
          yield* this.tell("Error: Can't create any more partitions.", "Cancel");
          return false;
        }
        kind = list.length === 1 && !this.words.length ? list[0] : yield* this.word("Partition type?", null, list);
        if (!kind) {
          yield* this.tell("Error: Expecting a partition type.", "Cancel");
          return false;
        }
      } else name = (yield* this.word("Partition name?", "")) ?? "";
      let fs = null;
      if (kind !== "extended" && !/^[-\d]/.test(this.words[0] || "")) {
        if (this.o.script && !this.words.length) return false;
        fs = yield* this.word("File system type?", "ext2", fsTypes(this.h.os === "rhel"));
        if (!fs) {
          yield* this.tell("Error: Expecting a file system type.", "Cancel");
          return false;
        }
      }
      const s = yield* this.place("Start?");
      if (!s) return false;
      const e = yield* this.place("End?");
      if (!e) return false;
      if (e.iec && e.at !== s.at) [e.at, e.lo, e.hi] = [e.at - 1, e.lo - 1, e.hi - 1];
      if (e.at < s.at) {
        yield* this.tell(
          `Error: Can't have the end before the start! (start sector=${s.at} length=${e.at - s.at + 1})`,
          "Cancel",
        );
        return false;
      }
      const [asked, until] = [s.at, e.at];
      const inside = kind === "logical";
      const areas = t.areas(inside, t.gpt ? 34 : BIOS.sectors);
      const all = [...areas, ...t.parts.filter((p) => t.gpt || p.num > 4 === inside)].sort((a, b) => a.first - b.first);
      // a border of a partition that is near enough is what was meant
      const within = (x, n) => n >= x.lo && n <= x.hi;
      const near = (x, list) =>
        list.filter((n) => within(x, n)).sort((a, b) => Math.abs(a - x.at) - Math.abs(b - x.at))[0] ?? x.at;
      const start = near(s, all.map((a) => a.first)); // prettier-ignore
      const end = near(e, all.map((a) => a.last)); // prettier-ignore
      const fit = (a) => {
        const lo = Math.max(a.first, s.lo),
          hi = Math.min(a.last, e.hi);
        const first = [nearest(start), up(lo), up(start)].find((n) => n >= lo && n <= s.hi && n <= a.last);
        const last = [nearest(end + 1) - 1, Math.floor((hi + 1) / SEC) * SEC - 1].find(
          (n) => n >= Math.max(e.lo, a.first) && n <= hi,
        );
        return first !== undefined && last !== undefined && first <= last ? { first, last } : null;
      };
      let got = this.o.align === "none" ? null : areas.map(fit).find(Boolean) || null;
      if (!got) {
        const best = areas
          .map((a) => ({
            first: Math.max(a.first, Math.min(start, a.last)),
            last: Math.min(a.last, Math.max(end, a.first)),
          }))
          .filter((a) => a.first <= a.last)
          .sort((a, b) => Math.abs(a.first - start) - Math.abs(b.first - start))[0];
        if (!best || (best.first > end && best.last > end)) {
          yield* this.tell(
            areas.length
              ? "Error: Can't have overlapping partitions."
              : "Error: Unable to satisfy all constraints on the partition.",
            "Cancel",
          );
          return false;
        }
        got = best;
        const f = (n) => inUnit(n * 512, this.unit, sectors(d) * 512);
        if (!within(s, got.first) || !within(e, got.last)) {
          const words = `You requested a partition from ${f(asked)} to ${f(until)} (sectors ${asked}..${until}).\nThe closest location we can manage is ${f(got.first)} to ${f(got.last)} (sectors ${got.first}..${got.last}).`;
          if (this.o.script) {
            yield* this.tell(`Error: ${words}`, "Cancel");
            return false;
          }
          if ((yield* this.tell(`Warning: ${words}\nIs this still acceptable to you?`, "Yes", "No")) !== "Yes")
            return false;
        }
        if (this.o.align !== "none" && got.first % SEC) {
          const words = `Warning: The resulting partition is not properly aligned for best performance: ${got.first}s % 2048s != 0s`;
          if (this.o.script) yield* this.tell(words, "OK");
          else if ((yield* this.tell(words, "Ignore", "Cancel")) !== "Ignore") return false;
        }
      }
      const num = inside ? 5 + t.parts.filter((p) => p.num > 4).length : t.free()[0];
      if (!num) {
        yield* this.tell(`Error: Too many ${t.gpt ? "" : "primary "}partitions.`, "Cancel");
        return false;
      }
      const swap = fs && /^linux-swap/.test(fs);
      const type =
        kind === "extended" ? "f" : swap ? (t.gpt ? SWAP : "82") : /^(fat|ntfs)/.test(fs || "") ? (t.gpt ? guid("Microsoft basic data") : fs === "ntfs" ? "7" : "c") : undefined; // prettier-ignore
      t.add(num, got.first, got.last, { type, name });
      this.hints.set(got.first, {
        fs: swap ? "linux-swap(v1)" : fs,
        lba: !t.gpt && this.h.os !== "rhel", // parted 3.4 shows it until it reads the disk again
      });
      return yield* this.write(t);
    }
    *resizepart() {
      const t = yield* this.read();
      const p = t && (yield* this.partition(t));
      if (!p) return false;
      const words = this.words;
      this.words = [];
      if (!(yield* this.mayTouch(p))) return false;
      this.words = words;
      const total = sectors(this.d) * 512;
      const e = yield* this.place("End?", inUnit((p.last + 1) * 512 - 1, this.unit, total));
      if (!e) return false;
      const same = !words.length && e.at === (spot(inUnit((p.last + 1) * 512 - 1, this.unit, total), this.d, this.unit) || {}).at; // prettier-ignore
      let last = same ? p.last : e.iec ? e.at - 1 : e.at;
      if (last < p.first) {
        yield* this.tell(`Error: Can't have the end before the start! (start sector=${p.first} length=${last - p.first + 1})`, "Cancel"); // prettier-ignore
        return false;
      }
      const next = Math.min(...t.parts.filter((x) => x.first > p.last && (t.gpt || x.num > 4 === p.num > 4)).map((x) => x.first)); // prettier-ignore
      const limit = Math.min(t.highest, p.num > 4 && t.extended ? t.extended.last : Infinity);
      if (last > next - 1 && e.lo <= next - 1) last = next - 1;
      if (last >= next) {
        yield* this.tell("Error: Can't have overlapping partitions.", "Cancel");
        return false;
      }
      last = Math.min(last, limit);
      if (last < p.last) {
        const words2 = "Warning: Shrinking a partition can cause data loss, are you sure you want to continue?";
        if ((yield* this.tell(words2, "Yes", "No")) !== "Yes") return false;
      }
      p.last = last;
      return yield* this.write(t);
    }
    *rm() {
      const t = yield* this.read();
      const p = t && (yield* this.partition(t));
      if (!p || !(yield* this.mayTouch(p))) return false;
      t.remove(p.num);
      return yield* this.write(t);
    }
    *name() {
      const t = yield* this.read();
      if (!t) return false;
      if (!t.gpt) {
        yield* this.tell("Error: msdos disk labels do not support partition name.", "Cancel");
        return false;
      }
      const p = yield* this.partition(t);
      if (!p) return false;
      const name = yield* this.word("Partition name?", p.name, undefined, true);
      if (name === null) return false;
      p.name = name;
      return yield* this.write(t);
    }
    *set(toggle) {
      const t = yield* this.read();
      const p = t && (yield* this.partition(t));
      if (!p) return false;
      const known = FLAG[t.label];
      const list = Object.keys(known);
      const now = flagsOf(t.label, p);
      const flag = yield* this.word("Flag to Invert?", null, list);
      if (!flag) return false;
      let on = !now.includes(flag);
      if (!toggle) {
        const said = yield* this.word("New state?", on ? "on" : "off", ["on", "off"]);
        if (!said) return false;
        on = said === "on";
      }
      const code = known[flag];
      if (code === "attr") {
        if (flag === "boot") {
          if (on) for (const x of t.parts) x.boot = false; // only one is active
          p.boot = on;
        } else p.attrs = p.attrs.filter((a) => a !== ATTR[flag]).concat(on ? [ATTR[flag]] : []);
      } else if (code) {
        if (on) p.type = code;
        else if (p.type === code) p.type = usual(t.label);
      }
      return yield* this.write(t);
    }
    /** type (parted 3.5): the number or the GUID of what a partition is for */
    *setType() {
      const t = yield* this.read();
      const p = t && (yield* this.partition(t));
      if (!p) return false;
      const now = t.gpt ? p.type.toLowerCase() : "0x" + p.type.padStart(2, "0");
      const w = yield* this.word(t.gpt ? "Partition type-uuid?" : "Partition type-id?", now);
      if (w === null) return false;
      const id = parseInt(w, 16);
      const code = t.gpt
        ? /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(w) && w.toUpperCase()
        : id > 0 && id < 256 && id.toString(16);
      if (!code) {
        yield* this.tell(t.gpt ? "Error: Invalid type-uuid." : "Error: Invalid type-id.", "Cancel");
        return false;
      }
      p.type = code;
      return yield* this.write(t);
    }
    /** The flags of the whole disk */
    *setDisk(toggle) {
      const t = yield* this.read();
      if (!t) return false;
      const flag = yield* this.word("Flag to Invert?", null, [t.gpt ? "pmbr_boot" : "cylinder_alignment"]);
      if (!flag) return false;
      let on = t.gpt ? !this.d.pmbrBoot : this.o.align !== "cylinder";
      if (!toggle) {
        const said = yield* this.word("New state?", on ? "on" : "off", ["on", "off"]);
        if (!said) return false;
        on = said === "on";
      }
      if (t.gpt) this.d.pmbrBoot = on;
      return yield* this.write(t);
    }
    /** Looks for the file system of a partition that was deleted, and puts it into the table again. */
    *rescue() {
      const t = yield* this.read();
      const s = t && (yield* this.place("Start?"));
      const e = s && (yield* this.place("End?"));
      if (!e) return false;
      const fuzz = SEC * 16;
      const [from0, to] = [Math.max(s.at - fuzz, 0), Math.min(e.at + fuzz, t.size) - 1];
      const inside = t.extended && (from0 + to) / 2 >= t.extended.first && (from0 + to) / 2 <= t.extended.last;
      const lost = (this.d.traces || []).filter((x) => x.fs && x.first >= from0 && x.first < s.at + fuzz);
      for (const x of lost.sort((a, b) => a.first - b.first)) {
        const last = x.first + Math.round((x.fsMiB || 0) * SEC) - 1;
        const area = t.areas(!!inside, 1).find((a) => x.first >= a.first && last <= a.last);
        if (!area || last > to || last <= x.first) continue;
        const f = (n) => inUnit(n, this.unit, t.size * 512);
        const fs = { swap: "linux-swap(v1)", vfat: "fat32" }[x.fs] || x.fs;
        const words = `Information: A ${fs} ${inside ? "logical" : "primary"} partition was found at ${f(x.first * 512)} -> ${f((last + 1) * 512 - 1)}.  Do you want to add it to the partition table?`; // prettier-ignore
        const go = yield* this.tell(words, "Yes", "No", "Cancel");
        if (go === "Cancel") return true;
        if (go === "No") continue;
        const num = inside ? 5 + t.parts.filter((p) => p.num > 4).length : t.free()[0];
        if (!num) return false;
        t.add(num, x.first, last, x.fs === "swap" ? { type: t.gpt ? SWAP : "82" } : {});
        return yield* this.write(t);
      }
      return true;
    }
    *align() {
      const t = yield* this.read();
      if (!t) return false;
      const kind = yield* this.word("alignment type(min/opt)", "optimal", ["optimal", "minimal"]);
      if (!kind) return false;
      const p = yield* this.partition(t);
      if (!p) return false;
      const step = kind === "optimal" ? SEC : 8;
      const good = p.first % step === 0;
      if (this.o.script) return good;
      this.say(good ? `${p.num} aligned\n` : `${p.num} not aligned: ${p.first}s % ${step}s != 0s\n`);
      return true;
    }
    *setUnit() {
      const unit = yield* this.word("Unit?", this.unit, UNIT);
      if (unit) this.unit = unit;
      return !!unit;
    }
    *select() {
      const dev = yield* this.word("New device?", "/dev/" + this.d.name);
      if (dev === null) return false;
      const d = this.h.disks.find((x) => "/dev/" + x.name === dev);
      if (!d) {
        if (protectedDev(dev)) this.ctx.err(PROTECTED(dev) + "\n");
        else yield* this.tell(`Error: Could not stat device ${dev} - No such file or directory.`, "Retry", "Cancel");
        return false;
      }
      this.d = d;
      this.say(`Using ${dev}\n`);
      return true;
    }
    help(topic) {
      if (!topic) return this.say(helpText(this.h, this.wide));
      const cmd = this.command(topic);
      if (!cmd) return;
      const about = helpOf(this.h).find(([name]) => name.split(/[ ,]/).includes(cmd));
      const more = MORE(this.h.os === "rhel")[cmd === "mktable" ? "mklabel" : cmd];
      this.say((about ? helpLine(about, this.wide) : "") + (more ? `\n\t${wrap(more, this.wide, 8, 8)}` : ""));
    }
    /** The name of a command may be cut short as long as only one begins like that. */
    command(word) {
      const names = "align-check help mklabel mktable mkpart name print quit rescue resizepart rm select disk_set disk_toggle set toggle unit version resize".split(" "); // prettier-ignore
      if (this.h.os === "rhel") names.push("type");
      const near = names.filter((n) => n.startsWith(word));
      return names.includes(word) ? word : near.length === 1 ? near[0] : null;
    }
    /** Carries out one command; false: it failed. */
    *run(word) {
      const cmd = this.command(word);
      switch (cmd) {
        case "print":
          return yield* this.print();
        case "mklabel":
        case "mktable":
          return yield* this.mklabel();
        case "mkpart":
          return yield* this.mkpart();
        case "resizepart":
          return yield* this.resizepart();
        case "rm":
          return yield* this.rm();
        case "name":
          return yield* this.name();
        case "set":
        case "toggle":
          return yield* this.set(cmd === "toggle");
        case "align-check":
          return yield* this.align();
        case "unit":
          return yield* this.setUnit();
        case "select":
          return yield* this.select();
        case "help":
          this.help(this.words.shift());
          return true;
        case "version":
          this.say(`GNU Parted ${versionText(this.h)}`);
          return true;
        case "quit":
          this.over = true;
          return true;
        case "resize":
          yield* this.tell("Error: The resize command has been removed in parted 3.0", "Cancel");
          return false;
        case "rescue":
          return yield* this.rescue();
        case "type":
          return yield* this.setType();
        case "disk_set":
        case "disk_toggle":
          return yield* this.setDisk(cmd === "disk_toggle");
      }
      return undefined; // no such command
    }
    *talk() {
      this.say(
        `GNU Parted ${this.h.os === "rhel" ? "3.5" : "3.4"}\nUsing /dev/${this.d.name}\nWelcome to GNU Parted! Type 'help' to view a list of commands.\n`,
      );
      while (!this.over) {
        const typed = this.words.length ? null : yield* this.ctx.ask("(parted) ", { again: true });
        if (typed !== null || !this.words.length) {
          if (typeof typed !== "string") {
            this.say(this.ctx.shell.tty.stopped ? "\n\n" : "\n");
            return 0;
          }
          this.words = (typed.match(/"[^"]*"|'[^']*'|\S+/g) || []).map((w) => w.replace(/^(["'])(.*)\1$/, "$2"));
          if (!this.words.length) continue;
        }
        const good = yield* this.run(this.words.shift());
        if (good === undefined)
          this.help(); // and the next word may be a command
        else if (!good) {
          this.words.length = 0;
          this.hints.clear(); // the disk is read again
        }
      }
      this.leave();
      return 0;
    }
    leave() {
      if (this.touched && !this.o.script) this.say("Information: You may need to update /etc/fstab.\n\n");
    }
    *once() {
      while (this.words.length && !this.over) {
        const good = yield* this.run(this.words.shift());
        if (good === undefined) {
          this.say(usageText(this.h, this.wide));
          break;
        }
        if (!good) return 1;
      }
      this.leave();
      return 0;
    }
  }
  const usageText = (h, wide) =>
    `Usage: parted [OPTION]... [DEVICE [COMMAND [PARAMETERS]...]...]\nApply COMMANDs with PARAMETERS to DEVICE.  If no COMMAND(s) are given, run in\ninteractive mode.\n\nOPTIONs:\n  -h, --help                      displays this help message\n  -l, --list                      lists partition layout on all block devices\n  -m, --machine                   displays machine parseable output\n${h.os === "rhel" ? "  -j, --json                      displays JSON output\n" : ""}  -s, --script                    never prompts for user intervention\n${h.os === "rhel" ? "  -f, --fix                       in script mode, fix instead of abort when asked\n" : ""}  -v, --version                   displays the version\n  -a, --align=[none|cyl|min|opt]  alignment for new partitions\n\nCOMMANDs:\n${helpText(h, wide)}\nReport bugs to bug-parted@gnu.org\n`;
  /** parted -l: every disk, that of the system first. */
  function allText(h, o) {
    const size = compact(h.diskGiB * 1024 ** 3);
    const own = `Model: ${MODEL} (nvme)\nDisk /dev/nvme0n1: ${size}\nSector size (logical/physical): 512B/512B\nPartition Table: gpt\nDisk Flags: \n\n${
      h.os === "rhel"
        ? `Number  Start   End     Size    File system  Name                  Flags\n 1      1049kB  630MB   629MB   fat16        EFI System Partition  boot, esp\n 2      630MB   1704MB  1074MB  xfs\n 3      1704MB  ${size}  ${compact(h.diskGiB * 1024 ** 3 - 1704e6)}                                     lvm\n`
        : `Number  Start   End     Size    File system  Name  Flags\n14      1049kB  5243kB  4194kB                     bios_grub\n15      5243kB  116MB   111MB   fat32              boot, esp\n 1      116MB   ${size}  ${compact(h.diskGiB * 1024 ** 3 - 116e6)}  ext4\n`
    }\n\n`;
    const quiet = { host: h, io: { fd: {} }, shell: {} };
    return (
      own +
      h.disks
        .map((d) => {
          const p = new Parted(quiet, d, o, []);
          return onDisk(d).pt
            ? `${p.info()}${p.listing()}\n`
            : `Error: /dev/${d.name}: unrecognised disk label\n${p.info()}\n`;
        })
        .join("")
    );
  }
  C.parted = function* (argv, ctx) {
    const h = ctx.host;
    st(h);
    const o = { script: false, machine: false, json: false, align: "optimal" };
    const args = [];
    const short = h.os === "rhel" ? "[-hlmsfv]" : "[-hlmsv]";
    let list = false;
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      if (args.length || !/^-./.test(a)) args.push(a);
      else if (a === "--") continue;
      else if (/^(-a|--align)$/.test(a)) o.align = argv[++i];
      else if (/^(-a|--align=)./.test(a)) o.align = a.replace(/^(-a|--align=)/, "");
      else if (a === "--script") o.script = true;
      else if (a === "--machine") o.machine = true;
      else if (a === "--list") list = true;
      else if (a === "--json" && h.os === "rhel") o.json = true;
      else if (a === "--fix" && h.os === "rhel") continue;
      else if (a === "--help") return usageText(h, 80);
      else if (a === "--version") return `parted (GNU parted) ${versionText(h)}`;
      else if (a.startsWith("--"))
        return fail(
          `parted: unrecognized option '${a}'\nUsage: parted ${short} [-a<align>] [DEVICE [COMMAND [PARAMETERS]]...]`,
        );
      else
        for (const c of a.slice(1)) {
          if (c === "s") o.script = true;
          else if (c === "m") o.machine = true;
          else if (c === "l") list = true;
          else if (c === "h") return usageText(h, 80);
          else if (c === "v") return `parted (GNU parted) ${versionText(h)}`;
          else if (c === "j" && h.os === "rhel") o.json = o.script = true;
          else if (c !== "f" || h.os !== "rhel")
            return fail(
              `parted: invalid option -- '${c}'\nUsage: parted ${short} [-a<align>] [DEVICE [COMMAND [PARAMETERS]]...]`,
            );
        }
    }
    if (o.align && /^o/.test(o.align)) o.align = "optimal";
    if (!root(ctx) && (list || !args.length)) return list ? "" : fail("Error: No device found");
    if (list) return allText(h, o);
    const dev = args.shift() || (h.disks[0] ? "/dev/" + h.disks[0].name : "/dev/nvme0n1");
    if (!root(ctx) && dev.startsWith("/dev/")) {
      const words = `Error opening ${dev}: Permission denied`;
      return findVol(h, dev) || protectedDev(dev)
        ? fail(`Error: ${words}`)
        : fail(`Error: Could not stat device ${dev} - No such file or directory.`);
    }
    if (protectedDev(dev)) {
      const looks = args.every((c) => /^(print|unit|free|s|b|kb|mb|gb|kib|mib|gib|compact|%)$/i.test(c));
      if (!looks || (!args.length && !o.script)) return fail(PROTECTED(dev));
      return allText(h, o).split("\n\n\n")[0] + "\n\n";
    }
    const d = h.disks.find((x) => "/dev/" + x.name === dev);
    if (!d)
      return fail(
        findVol(h, dev)
          ? `Error: ${dev}: unrecognised disk label`
          : `Error: Could not stat device ${dev} - No such file or directory.`,
      );
    // a word in quotes is one argument of the shell, and parted cuts it up again
    const p = new Parted(
      ctx,
      d,
      o,
      args.flatMap((a) => a.split(/\s+/).filter(Boolean)),
    );
    if (args.length) return yield* p.once();
    return o.script ? 0 : yield* p.talk();
  };

  /* ---------------------------------------------------------------- the kernel and the table */
  C.partprobe = (argv, ctx) => {
    const got = IG.getopt(argv, "dhsv", { "dry-run": "d", "help": "h", "summary": "s", "version": "v" });
    const h = ctx.host;
    st(h);
    if (got.bad) return fail(`partprobe: ${got.bad}\nTry \`partprobe --help' for more information.`);
    const { f, pos } = got;
    if (f.h)
      return "Usage: partprobe [OPTION] [DEVICE]...\nInform the operating system about partition table changes.\n\n  -d, --dry-run    do not actually inform the operating system\n  -s, --summary    print a summary of contents\n  -h, --help       display this help and exit\n  -v, --version    output version information and exit\n\nWhen no DEVICE is given, probe all partitions.\n\nReport bugs to <bug-parted@gnu.org>.\n";
    if (f.v) return `partprobe (GNU parted) ${versionText(h)}`;
    if (!root(ctx))
      return fail(
        pos.length
          ? `Error: Error opening ${pos[0]}: Permission denied`
          : "Error: Error opening /dev/nvme0n1: Permission denied",
      );
    const o = IG.cliOut();
    for (const dev of pos.length ? pos : allDisks(h)) {
      const d = h.disks.find((x) => "/dev/" + x.name === dev);
      if (!d) {
        if (!findVol(h, dev) && !protectedDev(dev))
          o.e(`Error: Could not stat device ${dev} - No such file or directory.`);
        continue;
      }
      if (f.s && onDisk(d).pt) {
        const { pt, parts } = onDisk(d);
        const inner = parts.filter((p) => pt === "msdos" && p.num > 4).map((p) => p.num);
        const outer = parts.filter((p) => !inner.includes(p.num)).map((p) => p.num);
        const ext = parts.some((p) => pt === "msdos" && p.num < 5 && isExt(p));
        o.o(`${dev}: ${pt} partitions${outer.map((n) => " " + n).join("")}${ext ? ` <${inner.join(" ")}>` : ""}\n`);
      }
      if (d.next && !f.d) {
        const held = d.parts.filter((p) => inUse(h, volOf(h, p)));
        if (held.length)
          o.e(
            `Error: Partition(s) ${held.map((p) => p.num).join(", ")} on ${dev} have been written, but we have been unable to inform the kernel of the change, probably because it/they are in use.  As a result, the old partition(s) will remain in use.  You should reboot now before making further changes.`,
          );
        else settle(h, d, d.next);
      }
    }
    return o.r();
  };
  /* The kernel is told of single partitions, whatever the table on the disk says: that one stays in d.next until both are
   * the same again. */
  function known(h, d, parts) {
    const { pt, ptuuid, parts: all } = onDisk(d);
    const disk = { pt, ptuuid, parts: all };
    settle(h, d, { pt, ptuuid, parts: parts.sort((a, b) => a.num - b.num) });
    const text = (list) => list.map((p) => [p.num, p.start, p.end].join()).join(";");
    d.next = text(d.parts) === text(all) ? null : disk;
  }
  /** "errors on 1-2 and 5": numbers that follow each other are one line */
  function runs(nums, line) {
    const res = [];
    for (const n of nums) {
      const last = res[res.length - 1];
      if (last && last[1] === n - 1) last[1] = n;
      else res.push([n, n]);
    }
    return res.map(([a, b]) => line(a === b ? ` ${a}` : `s ${a}-${b}`)).join("");
  }
  const PARTX_HELP =
    '\nUsage:\n partx [-a|-d|-s|-u] [--nr <n:m> | <partition>] <disk>\n\nTell the kernel about the presence and numbering of partitions.\n\nOptions:\n -a, --add            add specified partitions or all of them\n -d, --delete         delete specified partitions or all of them\n -u, --update         update specified partitions or all of them\n -s, --show           list partitions\n\n -b, --bytes          print SIZE in bytes rather than in human readable format\n -g, --noheadings     don\'t print headings for --show\n -n, --nr <n:m>       specify the range of partitions (e.g. --nr 2:4)\n -o, --output <list>  define which output columns to use\n     --output-all     output all columns\n -P, --pairs          use key="value" output format\n -r, --raw            use raw output format\n -S, --sector-size <num>  overwrite sector size\n -t, --type <type>    specify the partition type\n     --list-types     list supported partition types and exit\n -v, --verbose        verbose mode\n\n -h, --help           display this help\n -V, --version        display version\n\nAvailable output columns:\n         NR  partition number\n      START  start of the partition in sectors\n        END  end of the partition in sectors\n    SECTORS  number of sectors\n       SIZE  human readable size\n       NAME  partition name\n       UUID  partition UUID\n       TYPE  partition type (a string, a UUID, or hex)\n      FLAGS  partition flags\n     SCHEME  partition table type (dos, gpt, ...)\n\nFor more details see partx(8).\n';
  C.partx = (argv, ctx) => {
    const h = ctx.host;
    st(h);
    const got = IG.getopt(argv, "abdglrsuvn:t:o:PS:hV", { "bytes": "b", "noheadings": "g", "raw": "r", "list": "l", "show": "s", "add": "a", "delete": "d", "update": "u", "type": "t", "nr": "n", "output": "o", "output-all": "", "pairs": "P", "sector-size": "S", "verbose": "v", "help": "h", "version": "V" }); // prettier-ignore
    const more = "\nTry 'partx --help' for more information.";
    if (got.bad) return fail(`partx: ${got.bad}${more}`);
    const { f, pos } = got;
    if (f.h) return PARTX_HELP;
    if (f.V) return `partx from util-linux ${release(h)}\n`;
    let dev = pos[pos.length - 1];
    if (!dev) return fail(`partx: bad usage${more}`);
    const range = /^(-?\d*)(?:([:-])(-?\d*))?$/.exec(f.n || ":");
    if (!range) return fail("partx: failed to parse --nr <M-N> range");
    let [lo, hi] = [Number(range[1]), range[2] ? Number(range[3]) : Number(range[1])];
    if (protectedDev(dev) && !(f.a || f.d || f.u)) return rootText(h).split("\n\n")[1] + "\n";
    if (!root(ctx)) return fail(`partx: cannot open ${dev}: Permission denied`);
    let d = h.disks.find((x) => "/dev/" + x.name === dev);
    if (!d) {
      // a partition of the disk: that one alone
      d = h.disks.find((x) => dev.startsWith(`/dev/${x.name}p`) && x.parts.some((p) => "/dev/" + p.name === dev));
      if (!d) return fail(`partx: stat of ${dev} failed: No such file or directory`);
      lo = hi = Number(dev.slice(`/dev/${d.name}p`.length));
      dev = "/dev/" + d.name;
    }
    const table = onDisk(d);
    const most = Math.max(0, ...table.parts.concat(d.parts).map((p) => p.num));
    if (lo < 0) lo += most + 1;
    if (hi < 0) hi += most + 1;
    const wanted = (p) => p.num >= (lo || 1) && p.num <= (hi || Infinity);
    const failed = (nums, what) => ({
      stdout: "",
      stderr: runs(nums, (text) => `partx: ${dev}: error ${what} partition${text}\n`),
      code: nums.length ? 1 : 0,
    });
    const busy = (p) => inUse(h, volOf(h, p));
    if (f.d) {
      const held = d.parts.filter((p) => wanted(p) && busy(p));
      known(h, d, d.parts.filter((p) => !wanted(p) || held.includes(p))); // prettier-ignore
      return failed(held.map((p) => p.num), "deleting"); // prettier-ignore
    }
    if (!table.pt) return fail(`partx: ${dev}: failed to read partition table`);
    if (f.a) {
      const twice = d.parts.filter((p) => wanted(p) && table.parts.some((x) => x.num === p.num));
      const fresh = table.parts.filter((p) => wanted(p) && !twice.some((x) => x.num === p.num));
      known(h, d, [...d.parts, ...fresh]);
      return failed(twice.map((p) => p.num), "adding"); // prettier-ignore
    }
    if (f.u) {
      const bad = [];
      const parts = d.parts.filter((p) => !table.parts.some((x) => x.num === p.num));
      for (const p of table.parts) {
        const old = d.parts.find((x) => x.num === p.num);
        const moved = old && busy(old) && old.start !== p.start; // in use it can only become longer or shorter
        if (moved) bad.push(p.num);
        if (moved || !wanted(p)) parts.push(...(old ? [old] : []));
        else parts.push(p);
      }
      known(h, d, parts);
      return failed(bad, "updating");
    }
    const t = new Table(h, d);
    const shown = t.parts.filter(wanted);
    const size = (p) => p.last - p.first + 1;
    if (f.l)
      return shown
        .map((p) => {
          const n = (x) => String(x).padStart(9);
          return `#${String(p.num).padStart(2)}: ${n(p.first)}-${n(p.last)} (${n(size(p))} sectors, ${String(Math.floor((size(p) * 512) / 1e6)).padStart(6)} MB)\n`;
        })
        .join("");
    /** @type {Record<string, (p: any) => string>} */
    const cells = {
      NR: (p) => String(p.num),
      START: (p) => String(p.first),
      END: (p) => String(p.last),
      SECTORS: (p) => String(size(p)),
      SIZE: (p) => (f.b ? String(size(p) * 512) : hum1(size(p) * 512)),
      NAME: (p) => p.name,
      UUID: (p) => (table.parts.find((x) => x.num === p.num) || {}).partuuid || "",
      TYPE: (p) => (t.gpt ? p.type.toLowerCase() : "0x" + p.type),
      FLAGS: (p) => (t.gpt ? "0x0" : p.boot ? "0x80" : "0x0"),
      SCHEME: () => (t.gpt ? "gpt" : "dos"),
    };
    const all = Object.keys(cells);
    const cols = f["output-all"] ? all : f.o ? String(f.o).toUpperCase().split(",") : all.slice(0, 7);
    const odd = cols.find((c) => !cells[c]);
    if (odd) return fail(`partx: unknown column: ${String(f.o).split(",")[cols.indexOf(odd)]}`);
    const rows = shown.map((p) => cols.map((c) => cells[c](p)));
    if (f.P) return rows.map((r) => r.map((x, k) => `${cols[k]}="${x}"`).join(" ") + "\n").join("");
    if (!rows.length) return "";
    const lines = [cols, ...rows];
    const left = cols.map((c, k) => (/^(NAME|UUID|FLAGS|SCHEME)$/.test(c) ? k : -1));
    const text = f.r ? lines.map((r) => r.join(" ")).join("\n") : grid(lines, left, { [cols.indexOf("NR")]: 2 });
    return (f.g ? text.replace(/^.*\n/, "") : text) + "\n";
  };
  C.growpart = (argv, ctx) => {
    const h = ctx.host;
    st(h);
    const [dev, n] = argv.filter((a) => !a.startsWith("-"));
    if (!dev || !n)
      return fail(
        "growpart disk partition\n   rewrite partition table so that partition takes up all the space it can\n   options:\n    -h | --help       print Usage and exit\n    -N | --dry-run    only report what would be done, show new 'sfdisk -d'\n\n   Example:\n    - growpart /dev/sda 1\n      Resize partition 1 on /dev/sda",
        2,
      );
    if (!root(ctx))
      return fail(`sfdisk: cannot open ${dev}: Permission denied\nFAILED: failed to dump sfdisk info for ${dev}`);
    const unchanged = (size) => ({
      stdout: `NOCHANGE: partition ${n} is size ${size}. it cannot be grown\n`,
      stderr: "",
      code: 1,
    });
    if (/^\/dev\/(nvme0n1|xvda|sda)$/.test(dev))
      return unchanged(Math.round(h.diskGiB * 2097152 - (h.os === "rhel" ? 3328000 : 227362)));
    const d = h.disks.find((x) => "/dev/" + x.name === dev);
    if (!d) return fail(`FAILED: ${dev}: does not exist`);
    const t = new Table(h, d);
    const p = t.find(Number(n));
    if (!p) return fail(`WARN: unknown label\nFAILED: failed to get start and size for ${pname(d, n)}`);
    const next = t.parts.filter((x) => x.first > p.last && x.num < 5 === p.num < 5).map((x) => x.first);
    const last = Math.min(t.highest, ...next.map((x) => x - 1));
    if (last - p.last < SEC) return unchanged(p.last - p.first + 1);
    const old = [p.last - p.first + 1, p.last];
    p.last = last;
    if (!argv.includes("-N") && !argv.includes("--dry-run")) t.write();
    return `CHANGED: partition=${n} start=${p.first} old: size=${old[0]} end=${old[1]} new: size=${last - p.first + 1} end=${last}\n`;
  };
})((globalThis.IG = globalThis.IG || /** @type {CoreLab} */ ({})));
