import { beforeChange } from "mzinga/dist/fields/hooks/beforeChange";
import { beforeValidate } from "mzinga/dist/fields/hooks/beforeValidate";
import type { PayloadRequest } from "mzinga/types";

type Hook = (args: any) => unknown;
type Checks = {
  /** Mzinga's own hooks of the collection, which only check and clean. */
  beforeValidate: Hook[];
  beforeChange: Hook[];
};

/**
 * Without the hooks of the fields: event subscriptions add some, and nothing
 * may be sent for a change that isn't made.
 */
const withoutHooks = (fields: any[]): any[] =>
  fields.map((field) => ({
    ...field,
    ...(field.hooks ? { hooks: {} } : {}),
    ...(field.fields ? { fields: withoutHooks(field.fields) } : {}),
    ...(field.tabs ? { tabs: withoutHooks(field.tabs) } : {}),
    ...(field.blocks ? { blocks: withoutHooks(field.blocks) } : {}),
  }));

/**
 * The checks of a save, in the order in which core makes them, without saving.
 * Gives the document as it would be saved; throws what the save would throw.
 */
export const DryRun = async (
  req: PayloadRequest,
  slug: string,
  sent: Record<string, any>,
  original: Record<string, any> | null,
  checks: Checks,
): Promise<Record<string, any>> => {
  const { config } = (req.payload.collections as any)[slug];
  const collection = { ...config, fields: withoutHooks(config.fields) };
  const doc = original ? structuredClone(original) : {};
  const common = {
    collection,
    context: req.context,
    global: null as any,
    operation: (original ? "update" : "create") as "create" | "update",
    req,
    ...(original ? { id: original.id } : {}),
  };
  let data: any = await beforeValidate({
    ...common,
    data: structuredClone(sent),
    doc,
    overrideAccess: false,
  } as any);
  for (const hook of [...checks.beforeValidate, ...checks.beforeChange]) {
    data =
      (await hook({
        ...common,
        data,
        ...(original ? { originalDoc: doc } : {}),
      })) || data;
  }
  return beforeChange({
    ...common,
    data,
    doc,
    docWithLocales: structuredClone(doc),
    skipValidation: false,
  } as any);
};
