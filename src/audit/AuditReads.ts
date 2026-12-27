import { RecordAudit } from "./AuditLog";

/**
 * Reads in the audit log (decision AO9): off unless AUDIT_LOG_READS is true,
 * because opening one page of the backoffice reads many collections.
 */
export const AUDIT_READ_ACTION = "read";
/** Ids kept of a list, so that an entry stays small. */
export const MAX_READ_IDS = 100;

export const AreReadsAudited = (
  env: { [key: string]: string | undefined } = process.env,
): boolean =>
  ["true", "1", "yes", "on"].includes(
    String(env.AUDIT_LOG_READS ?? "")
      .trim()
      .toLowerCase(),
  );

/** Names of the fields a filter uses. The values can be personal data. */
export const FilterFields = (where: unknown): string[] => {
  const fields = new Set<string>();
  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") {
      return;
    }
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (["and", "or"].includes(key.toLowerCase())) {
        // A query string can give an object with the keys 0, 1, …
        Object.values((value as object) || {}).forEach(visit);
      } else {
        fields.add(key);
      }
    }
  };
  visit(where);
  return [...fields].sort();
};

/**
 * One entry for each request of a logged-in caller. Not recorded: anonymous
 * reads, Mzinga's own (Local API with full access) and the related records
 * that core loads for a request, which carry a depth.
 */
export const CreateAfterRead =
  (slug: string) =>
  async ({ args, operation, req, result }: any) => {
    const request = req || args?.req;
    if (
      !["find", "findByID"].includes(operation) ||
      !request?.user ||
      args.overrideAccess ||
      args.currentDepth !== undefined
    ) {
      return result;
    }
    const one = operation === "findByID";
    const { user } = request;
    // The backoffice reads the caller's own account on every page (/me)
    if (
      one &&
      slug === user.collection &&
      String(args.id) === String(user.id)
    ) {
      return result;
    }
    const docs: any[] = result?.docs || [];
    const filter = one ? [] : FilterFields(args.where);
    await RecordAudit(
      request.payload,
      {
        action: AUDIT_READ_ACTION,
        collection: slug,
        documentId: one ? (result?.id ?? args.id) : undefined,
        administration: false,
        details: one
          ? undefined
          : {
              returned: docs.length,
              total: result?.totalDocs ?? docs.length,
              ...(filter.length ? { filter } : {}),
              ids: docs.slice(0, MAX_READ_IDS).map(({ id }) => String(id)),
            },
      },
      { req: request, context: request.context },
    );
    return result;
  };
