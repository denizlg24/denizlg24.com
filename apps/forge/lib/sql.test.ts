import { describe, expect, it } from "bun:test";

import {
  applySuggestion,
  qualified,
  queryHref,
  quoteIdent,
  type SqlSuggestion,
  type SqlTable,
  sqlSuggestions,
  starterQuery,
  statementAt,
  wordAt,
} from "./sql";

function atEnd(text: string): [string, number] {
  return [text, text.length];
}

function inserts(suggestions: readonly SqlSuggestion[]): string[] {
  return suggestions.map((suggestion) => suggestion.insert);
}

describe("quoteIdent", () => {
  it.each(["users", "_tmp", "order_items2", "a", "x_1_y"])(
    "leaves the plain identifier %s unquoted",
    (name) => {
      expect(quoteIdent(name)).toBe(name);
    },
  );

  it.each([
    ["Users", '"Users"'],
    ["createdAt", '"createdAt"'],
    ["my table", '"my table"'],
    ["1st", '"1st"'],
    ["user-events", '"user-events"'],
    ["ação", '"ação"'],
  ])("quotes %s as %s", (name, quoted) => {
    expect(quoteIdent(name)).toBe(quoted);
  });

  it("doubles a double quote inside the identifier", () => {
    expect(quoteIdent('My"T')).toBe('"My""T"');
    expect(quoteIdent('a"b"c')).toBe('"a""b""c"');
  });
});

describe("qualified", () => {
  it("leaves a table with no schema unqualified", () => {
    expect(qualified({ name: "users" })).toBe("users");
  });

  it("leaves a public table unqualified", () => {
    expect(qualified({ name: "users", schema: "public" })).toBe("users");
  });

  it("qualifies a table in another schema", () => {
    expect(qualified({ name: "events", schema: "audit" })).toBe("audit.events");
  });

  it("quotes each part that needs it", () => {
    expect(qualified({ name: "Events", schema: "Audit" })).toBe(
      '"Audit"."Events"',
    );
    expect(qualified({ name: "Users", schema: "public" })).toBe('"Users"');
  });
});

describe("starterQuery", () => {
  const tables: SqlTable[] = [
    { name: "small", sizeBytes: 8_192 },
    { name: "big", schema: "audit", sizeBytes: 9_000_000 },
    { name: "medium", schema: "public", sizeBytes: 500_000 },
  ];

  it("selects from the largest table, qualified", () => {
    const sql = starterQuery(tables);
    expect(sql).toMatch(/^\s*select\s+\*\s+from\s+audit\.big\b/i);
  });

  it("limits the starter query to 50 rows", () => {
    expect(starterQuery(tables)).toMatch(/\blimit\s+50\b/i);
  });

  it("does not depend on the order the tables come in", () => {
    const reversed = [...tables].reverse();
    expect(starterQuery(reversed)).toMatch(/\bfrom\s+audit\.big\b/i);
  });

  it("quotes a largest table that needs quoting", () => {
    expect(
      starterQuery([
        { name: "Orders", sizeBytes: 100 },
        { name: "tiny", sizeBytes: 1 },
      ]),
    ).toMatch(/\bfrom\s+"Orders"/i);
  });

  it("reads the catalogue when there are no tables", () => {
    expect(starterQuery([])).toMatch(/information_schema\.tables/i);
  });
});

describe("queryHref", () => {
  const tables: SqlTable[] = [{ name: "users", sizeBytes: 10 }];

  it("points at the postgres query page with the database and query", () => {
    const href = queryHref("app", tables, "select 1");
    expect(href.startsWith("/engines/postgres/query?")).toBe(true);
    const params = new URL(href, "http://forge.local").searchParams;
    expect(params.get("db")).toBe("app");
    expect(params.get("sql")).toBe("select 1");
  });

  it("defaults the query to the starter query", () => {
    const params = new URL(queryHref("app", tables), "http://forge.local")
      .searchParams;
    expect(params.get("sql")).toBe(starterQuery(tables));
  });

  it("round-trips a database name and query with reserved characters", () => {
    const sql = "select * from users where name = 'a&b' and id = 1 -- #x?";
    const params = new URL(
      queryHref("my db&x=1", tables, sql),
      "http://forge.local",
    ).searchParams;
    expect(params.get("db")).toBe("my db&x=1");
    expect(params.get("sql")).toBe(sql);
  });
});

describe("wordAt", () => {
  it("returns the identifier fragment ending at the caret and where it starts", () => {
    expect(wordAt(...atEnd("select na"))).toEqual({ word: "na", start: 7 });
  });

  it("counts only the part of a word before the caret", () => {
    expect(wordAt("select name from users", 9)).toEqual({
      word: "na",
      start: 7,
    });
  });

  it("includes dots, so a qualified name is one word", () => {
    expect(wordAt(...atEnd("select u.na"))).toEqual({ word: "u.na", start: 7 });
  });

  it("includes underscores and digits", () => {
    expect(wordAt(...atEnd("select created_at2"))).toEqual({
      word: "created_at2",
      start: 7,
    });
  });

  it("includes parentheses and stars", () => {
    expect(wordAt(...atEnd("select count(*"))).toEqual({
      word: "count(*",
      start: 7,
    });
  });

  it("stops at a comma", () => {
    expect(wordAt(...atEnd("select a,b"))).toEqual({ word: "b", start: 9 });
  });

  it("stops at an operator", () => {
    expect(wordAt(...atEnd("where id=fo"))).toEqual({ word: "fo", start: 9 });
  });

  it("is empty after whitespace", () => {
    expect(wordAt(...atEnd("select "))).toEqual({ word: "", start: 7 });
  });

  it("is empty at the start of the text", () => {
    expect(wordAt("", 0)).toEqual({ word: "", start: 0 });
    expect(wordAt("select", 0)).toEqual({ word: "", start: 0 });
  });

  it("takes the whole text when it is one word", () => {
    expect(wordAt(...atEnd("sel"))).toEqual({ word: "sel", start: 0 });
  });
});

describe("sqlSuggestions", () => {
  const tables: SqlTable[] = [
    { name: "users", sizeBytes: 100 },
    { name: "user_events", schema: "audit", sizeBytes: 50 },
    { name: "orders", sizeBytes: 300 },
    { name: "customer_orders", sizeBytes: 10 },
    { name: "Invoices", sizeBytes: 5 },
  ];
  const columns: Record<string, readonly string[]> = {
    users: ["id", "name", "nickname", "CreatedAt", "username"],
    orders: ["id", "user_id", "total", "named_by"],
    customer_orders: ["id", "nameplate"],
  };

  it("suggests nothing when the caret is not in a word", () => {
    expect(sqlSuggestions(...atEnd("select "), tables, columns)).toEqual([]);
    expect(sqlSuggestions("", 0, tables, columns)).toEqual([]);
  });

  it("puts tables first after FROM", () => {
    const suggestions = sqlSuggestions(
      ...atEnd("select * from us"),
      tables,
      columns,
    );
    expect(
      suggestions.slice(0, 2).map((suggestion) => suggestion.kind),
    ).toEqual(["table", "table"]);
    expect(inserts(suggestions)).toContain("users");
    expect(inserts(suggestions)).toContain("audit.user_events");
  });

  it("puts tables first after JOIN", () => {
    const [first] = sqlSuggestions(
      ...atEnd("select * from users join ord"),
      tables,
      columns,
    );
    expect(first?.kind).toBe("table");
    expect(first?.insert).toBe("orders");
  });

  it("puts tables first after INTO and UPDATE", () => {
    expect(
      sqlSuggestions(...atEnd("insert into ord"), tables, columns)[0]?.kind,
    ).toBe("table");
    expect(
      sqlSuggestions(...atEnd("update ord"), tables, columns)[0]?.kind,
    ).toBe("table");
  });

  it("puts every table suggestion before any other kind after FROM", () => {
    const kinds = sqlSuggestions(
      ...atEnd("select * from or"),
      tables,
      columns,
      20,
    ).map((suggestion) => suggestion.kind);
    const lastTable = kinds.lastIndexOf("table");
    const firstOther = kinds.findIndex((kind) => kind !== "table");
    expect(lastTable).toBeGreaterThanOrEqual(0);
    if (firstOther !== -1) expect(firstOther).toBeGreaterThan(lastTable);
  });

  it("ranks a prefix match above a substring match", () => {
    const suggestions = inserts(
      sqlSuggestions(...atEnd("select * from ord"), tables, columns),
    );
    expect(suggestions).toContain("orders");
    expect(suggestions).toContain("customer_orders");
    expect(suggestions.indexOf("orders")).toBeLessThan(
      suggestions.indexOf("customer_orders"),
    );
  });

  it("matches case-insensitively", () => {
    expect(
      inserts(sqlSuggestions(...atEnd("select * from ORD"), tables, columns)),
    ).toContain("orders");
    expect(
      inserts(sqlSuggestions(...atEnd("select * from inv"), tables, columns)),
    ).toContain('"Invoices"');
  });

  it("inserts the qualified name for a table", () => {
    const suggestion = sqlSuggestions(
      ...atEnd("select * from user_e"),
      tables,
      columns,
    ).find((candidate) => candidate.kind === "table");
    expect(suggestion?.insert).toBe("audit.user_events");
  });

  it("puts columns of the tables in the query first outside FROM", () => {
    const text = "select na from users";
    const suggestions = sqlSuggestions(text, 9, tables, columns);
    expect(suggestions[0]?.kind).toBe("column");
    expect(suggestions[0]?.insert).toBe("name");
  });

  it("suggests columns of every table the query names", () => {
    const text = "select na from users join orders on true";
    const found = inserts(sqlSuggestions(text, 9, tables, columns, 20));
    expect(found).toContain("name");
    expect(found).toContain("named_by");
  });

  it("ranks columns of the named tables above columns of other tables", () => {
    const text = "select na from users";
    const found = inserts(sqlSuggestions(text, 9, tables, columns, 50));
    const named = ["name", "nickname", "username"].map((name) =>
      found.indexOf(name),
    );
    for (const index of named) expect(index).toBeGreaterThanOrEqual(0);
    const lastNamed = Math.max(...named);
    for (const other of ["named_by", "nameplate"]) {
      const index = found.indexOf(other);
      if (index !== -1) expect(index).toBeGreaterThan(lastNamed);
    }
  });

  it("inserts a column as a quoted identifier when it needs quoting", () => {
    const text = "select cre from users";
    const suggestion = sqlSuggestions(text, 10, tables, columns).find(
      (candidate) => candidate.kind === "column",
    );
    expect(suggestion?.insert).toBe('"CreatedAt"');
  });

  it("ranks a prefix column above a substring column", () => {
    const text = "select name from users";
    const found = inserts(sqlSuggestions(text, 10, tables, columns, 20));
    // "nam": "name" is a prefix, "nickname" and "username" only contain it.
    expect(found.indexOf("name")).toBeGreaterThanOrEqual(0);
    expect(found.indexOf("nickname")).toBeGreaterThan(found.indexOf("name"));
    expect(found.indexOf("username")).toBeGreaterThan(found.indexOf("name"));
  });

  it("does not suggest an exact match of the whole word", () => {
    const found = inserts(
      sqlSuggestions(...atEnd("select * from users"), tables, columns, 50),
    );
    expect(found).not.toContain("users");
  });

  it("still suggests longer names that start with the exact word", () => {
    const withArchive: SqlTable[] = [...tables, { name: "users_archive" }];
    const found = inserts(
      sqlSuggestions(...atEnd("select * from users"), withArchive, columns),
    );
    expect(found).toContain("users_archive");
    expect(found).not.toContain("users");
  });

  it("suggests keywords", () => {
    const limit = sqlSuggestions(
      ...atEnd("select * from users where id = 1 lim"),
      tables,
      columns,
    ).find((candidate) => candidate.kind === "keyword");
    expect(limit?.insert.toLowerCase()).toBe("limit");

    const sel = sqlSuggestions(...atEnd("sel"), tables, columns).find(
      (candidate) => candidate.kind === "keyword",
    );
    expect(sel?.insert.toLowerCase()).toBe("select");
  });

  it("suggests multi-word keywords such as order by", () => {
    const found = sqlSuggestions(
      ...atEnd("select * from users where id = 1 orde"),
      tables,
      columns,
    )
      .filter((candidate) => candidate.kind === "keyword")
      .map((candidate) => candidate.insert.toLowerCase());
    expect(found).toContain("order by");
  });

  it("never suggests the same insert twice", () => {
    const text =
      "select i from users join orders on true join customer_orders on true";
    const found = inserts(sqlSuggestions(text, 8, tables, columns, 50));
    expect(found).toContain("id");
    expect(new Set(found).size).toBe(found.length);
  });

  it("returns at most eight suggestions by default", () => {
    const many: SqlTable[] = Array.from({ length: 30 }, (_, index) => ({
      name: `t${index}`,
    }));
    const found = sqlSuggestions(...atEnd("select * from t"), many, {});
    expect(found).toHaveLength(8);
  });

  it("returns at most the given limit", () => {
    const many: SqlTable[] = Array.from({ length: 30 }, (_, index) => ({
      name: `t${index}`,
    }));
    expect(
      sqlSuggestions(...atEnd("select * from t"), many, {}, 3),
    ).toHaveLength(3);
  });

  it("suggests nothing that does not contain the word", () => {
    const found = sqlSuggestions(
      ...atEnd("select * from ord"),
      tables,
      columns,
      50,
    );
    for (const suggestion of found) {
      expect(suggestion.insert.toLowerCase()).toContain("ord");
    }
  });
});

describe("applySuggestion", () => {
  it("replaces the word at the caret and puts the caret after the insertion", () => {
    expect(applySuggestion("select na from users", 9, "name")).toEqual({
      text: "select name from users",
      caret: 11,
    });
  });

  it("works at the end of the text", () => {
    expect(applySuggestion(...atEnd("select * from us"), "users")).toEqual({
      text: "select * from users",
      caret: 19,
    });
  });

  it("inserts at the caret when there is no word there", () => {
    expect(applySuggestion("select  from users", 7, "*")).toEqual({
      text: "select * from users",
      caret: 8,
    });
  });

  it("replaces a qualified fragment whole", () => {
    expect(
      applySuggestion(...atEnd("select * from audit.us"), "audit.user_events"),
    ).toEqual({
      text: "select * from audit.user_events",
      caret: 31,
    });
  });

  it("preserves the text after the caret", () => {
    const text = "select cr from users;\nselect 2";
    const result = applySuggestion(text, 9, '"CreatedAt"');
    expect(result.text).toBe('select "CreatedAt" from users;\nselect 2');
    expect(result.caret).toBe(18);
  });
});

describe("statementAt", () => {
  const three = "select 1; select 2; select 3";

  it("returns a single statement trimmed", () => {
    expect(statementAt("  select 1  \n", 4)).toBe("select 1");
  });

  it("returns the statement the caret is in", () => {
    expect(statementAt(three, 0)).toBe("select 1");
    expect(statementAt(three, 4)).toBe("select 1");
    expect(statementAt(three, 14)).toBe("select 2");
    expect(statementAt(three, 25)).toBe("select 3");
    expect(statementAt(three, three.length)).toBe("select 3");
  });

  it("gives a caret right after a semicolon to the statement before it", () => {
    expect(statementAt(three, 9)).toBe("select 1");
    expect(statementAt(three, 19)).toBe("select 2");
  });

  it("gives a caret at the start of the next statement's text to that statement", () => {
    expect(statementAt(three, 10)).toBe("select 2");
  });

  it("gives a caret in trailing whitespace to the last statement", () => {
    const text = "select 1;\nselect 2;\n\n   ";
    expect(statementAt(text, text.length)).toBe("select 2");
    expect(statementAt(text, text.length - 2)).toBe("select 2");
  });

  it("keeps multi-line statements whole", () => {
    const text = "select *\nfrom users\nwhere id = 1;\nselect 2";
    expect(statementAt(text, 12)).toBe("select *\nfrom users\nwhere id = 1");
  });
});
