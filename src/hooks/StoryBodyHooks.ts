type Row = Record<string, any>;

const sameRows = (a: unknown, b: unknown): boolean =>
  Array.isArray(a) &&
  Array.isArray(b) &&
  a.length === b.length &&
  a.every(
    (row, i) =>
      row?.blockType === b[i]?.blockType &&
      (row?.columns?.length || 0) === (b[i]?.columns?.length || 0),
  );

const withIds = (rows: Row[], existing: Row[]): Row[] =>
  rows.map((row, i) => ({
    ...row,
    id: row.id ?? existing[i].id,
    ...(Array.isArray(row.columns)
      ? { columns: withIds(row.columns, existing[i].columns) }
      : {}),
  }));

const hasId = (row: Row): boolean =>
  Boolean(row?.id) || (row?.columns || []).some(hasId);

/**
 * All languages share the blocks of a story, and a block is known by its ID. A
 * program that writes one language and sends the same blocks without IDs would
 * otherwise replace them, with the texts of the other languages.
 */
export const KeepBlockIds = async ({
  data,
  originalDoc,
}: {
  data?: any;
  originalDoc?: any;
}) => {
  const before = originalDoc?.body;
  return sameRows(data?.body, before) && !data.body.some(hasId)
    ? { ...data, body: withIds(data.body, before) }
    : data;
};
