// One operation per run, chosen by OP (list | dump). Credentials arrive in the
// environment, never on a command line. Output is tab-separated lines.
const env = process.env;
const uri = env.M_URI;
const conn = connect(uri).getMongo();
if (env.M_USER) {
  if (!conn.getDB(env.M_AUTHDB || "admin").auth(env.M_USER, env.M_PASS))
    throw new Error("authentication failed");
}

const SKIP_DBS = ["admin", "local", "config"];

const sortKeys = (value) => {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort())
      out[key] = sortKeys(value[key]);
    return out;
  }
  return value;
};

const listAll = () => {
  const names = conn
    .getDB("admin")
    .runCommand({ listDatabases: 1, nameOnly: true });
  if (names.ok !== 1) throw new Error("listDatabases: " + (names.errmsg || ""));
  for (const { name } of names.databases) {
    if (SKIP_DBS.includes(name)) continue;
    const cols = conn
      .getDB(name)
      .getCollectionInfos({ type: "collection" }, true);
    for (const { name: coll } of cols) {
      if (coll.startsWith("system.")) continue;
      print(name + "\t" + coll);
    }
  }
};

const dump = () => {
  const crypto = require("crypto");
  const cursor = conn
    .getDB(env.M_DB)
    .getCollection(env.M_COLL)
    .find({})
    .batchSize(1000);
  while (cursor.hasNext()) {
    const doc = cursor.next();
    const key = JSON.stringify(
      sortKeys(EJSON.serialize({ _id: doc._id }, { relaxed: true })._id),
    );
    const canonical = JSON.stringify(
      sortKeys(EJSON.serialize(doc, { relaxed: false })),
    );
    print(
      key +
        "\t" +
        crypto.createHash("sha256").update(canonical, "utf8").digest("hex"),
    );
  }
};

if (env.OP === "list") listAll();
else if (env.OP === "dump") dump();
else throw new Error("unknown OP " + env.OP);
