/**
 * Reads the SQL of a data lake step, for two things: where the values go, and
 * what the query does to which tables. Pure. It is not a parser of each
 * system's SQL: what it can't read for sure, it refuses.
 *
 * The rights of the account in the cloud are the real limit. This keeps
 * mistakes and foreign data out of the SQL.
 */
export type Dialect =
  "bigquery" | "athena" | "maxcompute" | "databricks" | "trino" | "fabric";

/** Their schemas are in catalogs: a database of a step is `catalog.schema`. */
export const HasCatalogs = (dialect: Dialect): boolean =>
  dialect === "databricks" || dialect === "trino";

/** Where double quotes hold a name; elsewhere they hold a text. */
const QUOTED_NAMES: Dialect[] = ["athena", "trino", "fabric"];

type Token = {
  type: "word" | "name" | "string" | "number" | "parameter" | "symbol";
  /** Without its quotes for a name; as written for the others. */
  text: string;
  /** Where it is in the SQL, from and to. */
  from: number;
  to: number;
};

export class SqlError extends Error {}

const WORD = /[\p{L}_][\p{L}\p{N}_$]*/uy;
const NUMBER = /\d[\w.]*/y;
const PARAMETER = /:([A-Za-z_][A-Za-z0-9_]{0,63})/y;

const match = (pattern: RegExp, sql: string, at: number) => {
  pattern.lastIndex = at;
  return pattern.exec(sql);
};

const read = (sql: string, dialect: Dialect): Token[] => {
  const tokens: Token[] = [];
  let at = 0;
  while (at < sql.length) {
    const char = sql[at];
    const pair = sql.slice(at, at + 2);
    if (/\s/.test(char)) {
      at++;
      continue;
    }
    if (pair === "--" || pair === "/*") {
      const end = sql.indexOf(pair === "--" ? "\n" : "*/", at + 2);
      if (end < 0 && pair === "/*") {
        throw new SqlError("A comment has no end.");
      }
      at = end < 0 ? sql.length : end + (pair === "--" ? 1 : 2);
      continue;
    }
    const add = (type: Token["type"], text: string, to: number) => {
      tokens.push({ type, text, from: at, to });
      at = to;
    };
    const isBracket = char === "[" && dialect === "fabric";
    if (char === "'" || char === '"' || char === "`" || isBracket) {
      const end = sql.indexOf(isBracket ? "]" : char, at + 1);
      if (end < 0) {
        throw new SqlError(`A ${char} has no end.`);
      }
      const inside = sql.slice(at + 1, end);
      // Its meaning is another one in each system.
      if (inside.includes("\\")) {
        throw new SqlError(
          "No backslash between quotes: use a value, such as :pattern.",
        );
      }
      const isName =
        char === "`" ||
        isBracket ||
        (char === '"' && QUOTED_NAMES.includes(dialect));
      add(
        isName ? "name" : "string",
        isName ? inside : sql.slice(at, end + 1),
        end + 1,
      );
      continue;
    }
    const before = sql[at - 1] ?? " ";
    const parameter =
      char === ":" && !/[:\p{L}\p{N}_)\]'"`]/u.test(before)
        ? match(PARAMETER, sql, at)
        : null;
    if (parameter) {
      add("parameter", parameter[1], at + parameter[0].length);
      continue;
    }
    const word = match(WORD, sql, at);
    if (word) {
      add("word", word[0], at + word[0].length);
      continue;
    }
    const number = match(NUMBER, sql, at);
    if (number) {
      add("number", number[0], at + number[0].length);
      continue;
    }
    if (/[#\\\p{Cc}]/u.test(char)) {
      throw new SqlError(`"${char}" can't be used outside of quotes.`);
    }
    add("symbol", char, at + 1);
  }
  // One at the end is fine, more statements aren't.
  if (tokens[tokens.length - 1]?.text === ";") {
    tokens.pop();
  }
  if (tokens.some((t) => t.type === "symbol" && t.text === ";")) {
    throw new SqlError("Use one statement: there is a ; in the middle.");
  }
  if (!tokens.length) {
    throw new SqlError("The SQL is empty.");
  }
  return tokens;
};

/** The SQL in parts: texts, and between them the names of the values. */
export const SplitSql = (
  sql: string,
  dialect: Dialect,
): (string | { value: string })[] => {
  const parts: (string | { value: string })[] = [];
  let from = 0;
  const tokens = read(sql, dialect);
  for (const token of tokens.filter((t) => t.type === "parameter")) {
    parts.push(sql.slice(from, token.from), { value: token.text });
    from = token.to;
  }
  parts.push(sql.slice(from, tokens[tokens.length - 1].to));
  return parts.filter((part) => part !== "");
};

const CHANGES = ["INSERT", "UPDATE", "DELETE", "MERGE"];
/** Each is followed by a table. */
const BEFORE_TABLE = [
  "FROM",
  "JOIN",
  "INTO",
  "TABLE",
  "OVERWRITE",
  "USING",
  ...CHANGES,
];
const AFTER_FROM = [
  "WHERE",
  "GROUP",
  "ORDER",
  "HAVING",
  "LIMIT",
  "UNION",
  "EXCEPT",
  "INTERSECT",
  "SELECT",
  "SET",
  "VALUES",
  "WINDOW",
  "QUALIFY",
];
/** Words in front of a bracket that aren't functions. */
const NOT_FUNCTIONS = [
  ...BEFORE_TABLE,
  ...AFTER_FROM,
  "AS",
  "IN",
  "EXISTS",
  "ANY",
  "ALL",
  "SOME",
  "AND",
  "OR",
  "NOT",
  "ON",
  "BY",
  "WITH",
  "WHEN",
  "THEN",
  "ELSE",
  "LATERAL",
  "DISTINCT",
];
/** The only ones that may stand where a table does: others can read elsewhere. */
const ROW_FUNCTIONS = ["UNNEST", "EXPLODE", "POSEXPLODE", "SEQUENCE"];

/**
 * T-SQL runs one statement after the other without a ; between them. Each of
 * these is a reserved word that begins one, so as a name it is in brackets.
 */
const T_SQL_REFUSED = [
  "ALTER",
  "BACKUP",
  "BEGIN",
  "BULK",
  "CLOSE",
  "COMMIT",
  "CREATE",
  "DBCC",
  "DEALLOCATE",
  "DECLARE",
  "DENY",
  "DROP",
  "EXEC",
  "EXECUTE",
  "FETCH",
  "GOTO",
  "GRANT",
  "IF",
  "KILL",
  "OPEN",
  "PRINT",
  "RAISERROR",
  "RECONFIGURE",
  "RESTORE",
  "RETURN",
  "REVERT",
  "REVOKE",
  "ROLLBACK",
  "SAVE",
  "SETUSER",
  "SHUTDOWN",
  "TRUNCATE",
  "USE",
  "WAITFOR",
  "WHILE",
];

export type SqlUse = {
  changes: boolean;
  /** Tables without anything in front, which aren't names of this statement. */
  bare: string[];
  /** Tables with a dataset, database or project: the parts of each name. */
  tables: string[][];
};

/** What a statement does, and to which tables. */
export const ReadSql = (sql: string, dialect: Dialect): SqlUse => {
  const tokens = read(sql, dialect);
  const wordAt = (i: number): string =>
    tokens[i]?.type === "word" ? tokens[i].text.toUpperCase() : "";
  const isSymbol = (i: number, text: string) =>
    tokens[i]?.type === "symbol" && tokens[i].text === text;

  const first = wordAt(tokens.findIndex((_, i) => !isSymbol(i, "(")));
  if (!["SELECT", "WITH", ...CHANGES].includes(first)) {
    throw new SqlError(
      "Start with SELECT, WITH, INSERT, UPDATE, DELETE or MERGE. Create and change tables in the data lake itself.",
    );
  }

  type Level = {
    inFrom: boolean;
    wantsTable: boolean;
    isFunction: boolean;
    /** The table is written: its columns can follow in brackets. */
    isTarget?: boolean;
  };
  const levels: Level[] = [
    { inFrom: false, wantsTable: false, isFunction: false },
  ];
  const tables: string[][] = [];
  const aliases = new Set<string>();
  const given = new Set<string>();
  const bare: { name: string; isTarget?: boolean }[] = [];
  let changes = false;

  // WITH name AS (...): a name of this statement, not a table.
  const named = new Set(
    tokens
      .filter(
        (t, i) =>
          ["word", "name"].includes(t.type) &&
          wordAt(i + 1) === "AS" &&
          isSymbol(i + 2, "("),
      )
      .map((t) => t.text.toLowerCase()),
  );
  if (dialect === "fabric") {
    tokens.forEach((_, i) => {
      const word = wordAt(i);
      if (isSymbol(i - 1, ".")) {
        return;
      }
      if (
        T_SQL_REFUSED.includes(word) ||
        (word === "COPY" && wordAt(i + 1) === "INTO") ||
        (word === "SET" &&
          !tokens.slice(0, i).some((t) => /^(UPDATE|MERGE)$/i.test(t.text)))
      ) {
        throw new SqlError(
          `${word} can't be used here. When it is a name, write [${tokens[i].text}].`,
        );
      }
      if (word === "INTO" && !["INSERT", "MERGE"].includes(wordAt(i - 1))) {
        throw new SqlError("SELECT INTO can't be used: it makes a table.");
      }
    });
  }

  for (let i = 0; i < tokens.length; i++) {
    const level = levels[levels.length - 1];
    const token = tokens[i];
    const word = wordAt(i);

    if (isSymbol(i, "(")) {
      const before = wordAt(i - 1);
      const isFunction =
        !level.wantsTable &&
        Boolean(
          (before && !NOT_FUNCTIONS.includes(before)) ||
          tokens[i - 1]?.type === "name",
        ) &&
        !["SELECT", "WITH"].includes(wordAt(i + 1));
      levels.push({
        inFrom: level.wantsTable,
        wantsTable: level.wantsTable,
        isFunction,
      });
      level.wantsTable = false;
      continue;
    }
    if (isSymbol(i, ")")) {
      if (levels.length === 1) {
        throw new SqlError("A ) has no beginning.");
      }
      levels.pop();
      continue;
    }
    if (isSymbol(i, ",")) {
      level.wantsTable = level.inFrom;
      level.isTarget = false;
      continue;
    }

    const isColumn = isSymbol(i - 1, ".");
    if (word && !isColumn && !level.isFunction) {
      if (CHANGES.includes(word)) {
        changes = true;
      }
      if (BEFORE_TABLE.includes(word)) {
        // "a IS DISTINCT FROM b" compares two values.
        const compares =
          word === "FROM" &&
          wordAt(i - 1) === "DISTINCT" &&
          ["IS", "NOT"].includes(wordAt(i - 2));
        if (!compares) {
          level.wantsTable = true;
          level.isTarget = !["FROM", "JOIN", "USING"].includes(word);
          level.inFrom =
            word === "FROM" ||
            (["JOIN", "USING"].includes(word) && level.inFrom);
        }
        continue;
      }
      if (AFTER_FROM.includes(word)) {
        level.inFrom = false;
        level.wantsTable = false;
        continue;
      }
      if (level.wantsTable && word === "LATERAL") {
        continue;
      }
    }
    if (!level.wantsTable) {
      continue;
    }

    // A table, or a function that gives rows.
    level.wantsTable = false;
    if (token.type !== "word" && token.type !== "name") {
      throw new SqlError(
        token.type === "parameter"
          ? `:${token.text} is a value: it can't be the name of a table.`
          : `There should be the name of a table instead of ${token.text}`,
      );
    }
    let name = token.text;
    let end = i;
    // my-project.dataset.table, without quotes, in BigQuery.
    while (
      tokens[end + 1] &&
      (isSymbol(end + 1, ".") ||
        (dialect === "bigquery" &&
          isSymbol(end + 1, "-") &&
          tokens[end + 1].from === tokens[end].to))
    ) {
      const next = tokens[end + 2];
      if (!next || !["word", "name", "number"].includes(next.type)) {
        throw new SqlError(`The name of a table isn't complete: ${name}`);
      }
      name += tokens[end + 1].text + next.text;
      end += 2;
    }
    const parts = name.split(".").map((part) => part.trim());
    if (parts.some((part) => !part)) {
      throw new SqlError(`The name of a table isn't complete: ${name}`);
    }
    if (isSymbol(end + 1, "(") && !(level.isTarget && changes)) {
      if (parts.length > 1 || !ROW_FUNCTIONS.includes(name.toUpperCase())) {
        throw new SqlError(`The function ${name} can't be used as a table.`);
      }
    } else if (parts.length > 1 && !aliases.has(parts[0].toLowerCase())) {
      // Otherwise it is a list inside a row of a table before: FROM t, t.items
      tables.push(parts);
    }
    if (parts.length > 0 && !isSymbol(end + 1, "(")) {
      aliases.add(parts[parts.length - 1].toLowerCase());
      const as = wordAt(end + 1) === "AS" ? end + 2 : end + 1;
      if (["word", "name"].includes(tokens[as]?.type)) {
        aliases.add(tokens[as].text.toLowerCase());
        given.add(tokens[as].text.toLowerCase());
      }
      if (parts.length === 1 && !named.has(name.toLowerCase())) {
        bare.push({ name, isTarget: level.isTarget });
      }
    }
    i = end;
  }
  if (levels.length > 1) {
    throw new SqlError("A ( has no end.");
  }
  return {
    changes,
    tables,
    // UPDATE o SET ... FROM sales.orders AS o
    bare: bare
      .filter((t) => !(t.isTarget && given.has(t.name.toLowerCase())))
      .map((t) => t.name),
  };
};

/**
 * Why a step may not run this SQL, or null. `scopes` are the datasets,
 * databases or projects of the credential; `project` is the project (BigQuery)
 * or catalog that is meant when a name has none.
 */
export const SqlProblem = (
  sql: unknown,
  dialect: Dialect,
  {
    scopes,
    mayChange,
    project,
  }: { scopes: string[]; mayChange: boolean; project?: string },
): string | null => {
  if (typeof sql !== "string") {
    return "The SQL is empty.";
  }
  let use: SqlUse;
  try {
    use = ReadSql(sql, dialect);
  } catch (error) {
    if (error instanceof SqlError) {
      return error.message;
    }
    throw error;
  }
  if (use.changes && !mayChange) {
    return "The credential is only for reading: this SQL changes data.";
  }
  // Fabric has no setting for the schema that is meant: it takes dbo.
  if (
    dialect === "fabric" &&
    use.bare.length &&
    !scopes.some((scope) => scope.toLowerCase() === "dbo")
  ) {
    return `Write the schema in front of ${use.bare[0]}, e.g. ${scopes[0]}.${use.bare[0]}.`;
  }
  // Names in BigQuery depend on upper and lower case.
  const same = (scope: string) => {
    const full =
      project && !scope.includes(".") ? `${project}.${scope}` : scope;
    return dialect === "bigquery" ? full : full.toLowerCase();
  };
  const allowed = scopes.map(same);
  for (const parts of use.tables) {
    const about = parts.findIndex(
      (part) => part.toUpperCase() === "INFORMATION_SCHEMA",
    );
    const scope = parts.slice(0, about >= 0 ? about : -1).join(".");
    if (!scope || !allowed.includes(same(scope))) {
      return `The credential doesn't allow ${scope || parts.join(".")}. It allows: ${scopes.join(", ")}.`;
    }
  }
  return null;
};

/** How each system makes a text from Base64, whatever is in it. */
const DECODE: Record<Dialect, [string, string]> = {
  bigquery: ["SAFE_CONVERT_BYTES_TO_STRING(FROM_BASE64('", "'))"],
  athena: ["from_utf8(from_base64('", "'))"],
  maxcompute: ["CAST(UNBASE64('", "') AS STRING)"],
  databricks: ["CAST(UNBASE64('", "') AS STRING)"],
  trino: ["from_utf8(from_base64('", "'))"],
  fabric: ["CAST(BASE64_DECODE('", "') AS VARCHAR(MAX))"],
};

/**
 * JSONata: `$literal(value, name)` writes a value into SQL. The systems could
 * take values apart from the SQL, but Kestra's tasks can't send them. So only
 * numbers and plain texts are written as they are; any other text goes as
 * Base64, which can't end the quotes it is in.
 */
export const SqlLiteral = (dialect: Dialect): string => {
  const [open, close] = DECODE[dialect];
  // T-SQL has no words for them.
  const [yes, no] = dialect === "fabric" ? ["1", "0"] : ["TRUE", "FALSE"];
  return `$one := function($v, $n) { $type($v) = "null" ? "NULL" : $type($v) = "boolean" ? ($v ? "${yes}" : "${no}") : $type($v) = "number" ? $string($v) :
    $type($v) != "string" ? $error("The value of " & $n & " must be a text, a number, true, false or null, or a list of them.") :
    $length($v) <= 200 and $contains($v, /^[A-Za-z0-9 _.:@+\\/-]*$/) and $not($contains($v, "--")) ? "'" & $v & "'" : ${JSON.stringify(open)} & $base64encode($v) & ${JSON.stringify(close)} };
  $literal := function($v, $n) { $not($exists($v)) ? $error("There is no value for " & $n & ".") :
    $type($v) = "array" ? ($count($v) = 0 ? "(NULL)" : "(" & $join([$map($v, function($i) { $one($i, $n) })], ", ") & ")") : $one($v, $n) };`;
};

/** For a check of the pipeline before the credential, and so the system, is known. */
export const ChangesData = (sql: unknown): boolean => {
  try {
    return typeof sql === "string" && ReadSql(sql, "athena").changes;
  } catch {
    return false;
  }
};

/** Datasets, databases, schemas and projects, some with a project or catalog in front. */
export const ValidateDatasets = (value: unknown): true | string => {
  const list = Array.isArray(value) ? value : [];
  return list.length <= 50 &&
    list.every(
      (d) =>
        typeof d === "string" &&
        /^[A-Za-z0-9_-]{1,128}([.][A-Za-z0-9_-]{1,128}){0,2}$/.test(d),
    )
    ? true
    : "Name at most 50: letters, digits, _ and -, e.g. sales or my-project.sales.";
};

export const ValidateDatabase = (value: unknown): true | string =>
  typeof value === "string" &&
  /^[A-Za-z0-9_-]{1,128}([.][A-Za-z0-9_-]{1,128})?$/.test(value)
    ? true
    : "Use letters, digits, _ and -, e.g. sales, or main.sales in Databricks and Trino.";

export const ValidateTable = (value: unknown): true | string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value)
    ? true
    : "Use letters, digits, _ and -.";
