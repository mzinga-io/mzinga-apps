/** The records of passwords in memory, with the updates that Mzinga uses. */
export const FakeHistory = (records: Map<string, any>): any => ({
  findOne: async ({ _id }: any) => records.get(_id) || null,
  deleteOne: async ({ _id }: any) => records.delete(_id),
  updateOne: async (
    { _id }: any,
    { $pull, $push, $set, $unset }: any,
    options: any,
  ) => {
    const record = records.get(_id) || (options?.upsert ? { _id } : null);
    if (!record) {
      return;
    }
    Object.assign(record, $set);
    if ($unset) {
      delete record.used;
    }
    if ($pull && record.used) {
      record.used = record.used.filter(
        ({ hash }: any) => hash !== $pull.used.hash,
      );
    }
    if ($push) {
      const { $each, $slice } = $push.used;
      record.used = [...$each, ...(record.used || [])].slice(0, $slice);
    }
    records.set(_id, record);
  },
});
