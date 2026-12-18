// One operation per run, chosen by OP. Connection details and arguments come
// from the environment so no secret ever sits on a command line. Output is
// key=value lines for the calling shell.
const env = process.env;
const uri =
  "mongodb://" +
  encodeURIComponent(env.M_USER) +
  ":" +
  encodeURIComponent(env.M_PASS) +
  "@" +
  env.M_HOST +
  ":" +
  env.M_PORT +
  "/admin?authSource=admin&directConnection=true";
const conn = connect(uri);
const admin = conn.getSiblingDB("admin");
const out = (key, value) => print(key + "=" + value);

const fail = (message) => {
  throw new Error(message);
};

const must = (result, what) => {
  if (result.ok !== 1)
    fail(what + ": " + (result.errmsg || JSON.stringify(result)));
  return result;
};

const config = () =>
  must(admin.runCommand({ replSetGetConfig: 1 }), "replSetGetConfig").config;

const reconfig = (cfg, force) => {
  cfg.version += 1;
  const command = { replSetReconfig: cfg };
  if (force) command.force = true;
  must(admin.runCommand(command), "replSetReconfig");
};

const isPrimary = () =>
  admin.runCommand({ hello: 1 }).isWritablePrimary === true;

const waitFor = (predicate, seconds, what) => {
  for (let i = 0; i < seconds; i++) {
    if (predicate()) return;
    sleep(1000);
  }
  fail("timed out waiting for " + what);
};

const isLocked = () => admin.runCommand({ currentOp: 1 }).fsyncLock === true;

const stamp = (ts) => (ts ? ts.t + ":" + ts.i : "-");

const operations = {
  ping() {
    out("ok", admin.runCommand({ ping: 1 }).ok);
  },

  status() {
    const status = admin.runCommand({ replSetGetStatus: 1 });
    if (status.ok !== 1) {
      out("state", "UNINITIALIZED");
      return;
    }
    const me = status.members.find((m) => m.self);
    out("state", me.stateStr);
    out("set", status.set);
    for (const m of status.members) {
      print(
        "member=" +
          [m.name, m.stateStr, stamp(m.optime && m.optime.ts), m.health].join(
            "|",
          ),
      );
    }
    const cfg = config();
    out("config_version", cfg.version);
    for (const m of cfg.members) {
      print(
        "config=" +
          [m._id, m.host, m.priority, m.votes, m.hidden === true].join("|"),
      );
    }
  },

  // Renames the primary's own member to an address its peers can resolve, then
  // adds the new member as hidden, priority 0, non-voting. Two reconfigs: a
  // host rename is never combined with another change.
  "ensure-member"() {
    let cfg = config();
    if (env.RENAME_TO) {
      const self = cfg.members.find(
        (m) => m.host === env.RENAME_FROM || m.host === env.RENAME_TO,
      );
      if (!self) fail("no member named " + env.RENAME_FROM);
      if (self.host !== env.RENAME_TO) {
        self.host = env.RENAME_TO;
        reconfig(cfg, false);
        cfg = config();
      }
    }
    if (cfg.members.some((m) => m.host === env.ADD_HOST)) {
      out("added", "present");
      return;
    }
    const nextId = Math.max(...cfg.members.map((m) => m._id)) + 1;
    cfg.members.push({
      _id: nextId,
      host: env.ADD_HOST,
      priority: 0,
      votes: 0,
      hidden: true,
    });
    reconfig(cfg, false);
    out("added", "new");
  },

  ttl() {
    must(
      admin.runCommand({
        setParameter: 1,
        ttlMonitorEnabled: env.ENABLED === "true",
      }),
      "ttlMonitorEnabled",
    );
    out("ttl", env.ENABLED);
  },

  lock() {
    if (!isLocked()) must(admin.fsyncLock(), "fsyncLock");
    out("locked", isLocked());
  },

  unlock() {
    for (let i = 0; i < 20 && isLocked(); i++) admin.fsyncUnlock();
    out("locked", isLocked());
  },

  locked() {
    out("locked", isLocked());
  },

  // A write under the fence must be refused or time out. If one lands, remove it
  // and say so.
  "probe-write"() {
    const probe = conn.getSiblingDB("flatten_fence");
    let result;
    try {
      result = probe.runCommand({
        insert: "probe",
        documents: [{ at: new Date() }],
        maxTimeMS: 2000,
      });
    } catch (error) {
      result = { ok: 0, code: error.code || 50 };
    }
    if (result.ok === 1) {
      probe.dropDatabase();
      out("write", "ACCEPTED");
    } else {
      out("write", "REFUSED:" + result.code);
    }
  },

  // The member list as the new primary will see it: only this host, under the
  // name the compose network resolves, electable. Forced because the old
  // primary is already stopped and there is no majority to ask.
  "promote-solo"() {
    const cfg = config();
    const me = cfg.members.find(
      (m) => m.host === env.MEMBER_NOW || m.host === env.SOLO_HOST,
    );
    if (!me) fail("no member named " + env.MEMBER_NOW);
    me.host = env.SOLO_HOST;
    me.priority = 1;
    me.votes = 1;
    me.hidden = false;
    cfg.members = [me];
    reconfig(cfg, true);
    waitFor(isPrimary, 90, "the member to become primary");
    out("primary", true);
  },

  // Rollback: the guest, alone again under its original name, after the host
  // member is dropped.
  "restore-single"() {
    waitFor(isPrimary, 90, "the guest to elect itself");
    let cfg = config();
    const keep = cfg.members.find(
      (m) => m.host === env.KEEP_HOST || m.host === env.SOLO_HOST,
    );
    if (!keep) fail("no member named " + env.KEEP_HOST);
    if (cfg.members.length > 1) {
      cfg.members = [keep];
      reconfig(cfg, false);
      cfg = config();
    }
    if (cfg.members[0].host !== env.SOLO_HOST) {
      cfg.members[0].host = env.SOLO_HOST;
      reconfig(cfg, false);
    }
    waitFor(isPrimary, 60, "primary after restore");
    out("primary", true);
  },

  sizes() {
    let bytes = 0;
    for (const entry of admin.runCommand({ listDatabases: 1, nameOnly: true })
      .databases) {
      if (["local", "config"].includes(entry.name)) continue;
      const stats = conn.getSiblingDB(entry.name).stats();
      bytes += stats.storageSize + stats.indexSize;
    }
    out("bytes", Math.round(bytes));
  },

  counts() {
    conn.getMongo().setReadPref("primaryPreferred");
    for (const entry of admin.runCommand({ listDatabases: 1, nameOnly: true })
      .databases) {
      if (["local", "config", "flatten_fence"].includes(entry.name)) continue;
      const handle = conn.getSiblingDB(entry.name);
      const collections = handle
        .getCollectionInfos({ type: "collection" })
        .map((c) => c.name)
        .filter((name) => !name.startsWith("system."))
        .sort();
      for (const name of collections) {
        print(
          "count=" +
            [
              entry.name,
              name,
              handle.getCollection(name).countDocuments({}),
            ].join("|"),
        );
      }
    }
  },
};

const operation = operations[env.OP];
if (!operation) fail("unknown OP " + env.OP);
operation();
