/**
 * The filters above the audit log (decision AO7), kept in the address of the
 * list in the shape of core's own filters, so both can be used together.
 */
export type AuditFilterValues = {
  collections: string[];
  actions: string[];
  administration: boolean;
};

type Condition = Record<string, Record<string, unknown>>;
type Where = { or?: { and?: Condition[] }[]; and?: Condition[] };

/** Every action, grouped as shown in the filter. */
export const AUDIT_ACTION_GROUPS: { label: string; actions: string[] }[] = [
  { label: "Changes", actions: ["create", "update", "delete", "restore"] },
  { label: "Reads (when recorded)", actions: ["read"] },
  {
    label: "Accounts",
    actions: [
      "login",
      "login-failed",
      "login-failed-skipped",
      "logout",
      "password-changed",
      "password-reset-requested",
      "password-reset",
      "account-unlocked",
      "second-step-on",
      "second-step-off",
      "second-step-reset",
      "recovery-code-used",
      "session-ended",
      "all-sessions-ended",
      "confirmation-failed",
    ],
  },
  {
    label: "Operations",
    actions: [
      "restart-instance",
      "rotate-secret",
      "send-test-event",
      "read-delivery-body",
      "replay-delivery",
      "replay-deliveries",
      "run",
      "replay",
      "restart",
      "kill",
    ],
  },
];

const list = (value: unknown): string[] =>
  (Array.isArray(value) ? value : String(value ?? "").split(","))
    .map((v) => String(v).trim())
    .filter(Boolean);

const OWN: [string, string][] = [
  ["collectionSlug", "in"],
  ["action", "in"],
  ["administration", "equals"],
];
const isOwn = (condition: Condition) =>
  OWN.some(([field, operator]) => condition?.[field]?.[operator] !== undefined);

/** Conditions of an address with one group; more groups are left to core. */
const conditionsOf = (where?: Where): Condition[] =>
  (where?.or?.length === 1 ? where.or[0].and : where?.and) || [];

export const ReadAuditFilters = (where?: unknown): AuditFilterValues => {
  const conditions = conditionsOf(where as Where);
  const valueOf = (field: string, operator: string) =>
    conditions.find((c) => c?.[field]?.[operator] !== undefined)?.[field][
      operator
    ];
  return {
    collections: list(valueOf("collectionSlug", "in")),
    actions: list(valueOf("action", "in")),
    administration: String(valueOf("administration", "equals")) === "true",
  };
};

/**
 * The `where` of the address with these filters; other conditions stay. Not
 * under `or`: half a second after the list opens, core's filter builder clears
 * the `or` conditions it didn't find in the address at first.
 */
export const WriteAuditFilters = (
  where: unknown,
  { collections, actions, administration }: AuditFilterValues,
): Where | undefined => {
  const and = [
    ...conditionsOf(where as Where).filter((c) => !isOwn(c)),
    ...(collections.length
      ? [{ collectionSlug: { in: collections.join(",") } }]
      : []),
    ...(actions.length ? [{ action: { in: actions.join(",") } }] : []),
    ...(administration ? [{ administration: { equals: "true" } }] : []),
  ];
  return and.length ? { and } : undefined;
};

const flatten = (
  key: string,
  value: unknown,
  add: (key: string, value: string) => void,
) => {
  if (value && typeof value === "object") {
    for (const [name, inner] of Object.entries(value)) {
      flatten(key ? `${key}[${name}]` : name, inner, add);
    }
  } else if (value !== undefined && value !== null) {
    add(key, String(value));
  }
};

/** Query of the list with other filters: back to page 1, the rest stays. */
export const AuditSearch = (
  params: Record<string, unknown>,
  filters: AuditFilterValues,
): string => {
  const search = new URLSearchParams();
  const kept: Record<string, unknown> = {
    ...params,
    where: WriteAuditFilters(params.where, filters),
  };
  delete kept.page;
  flatten("", kept, (k, v) => search.append(k, v));
  const text = search.toString();
  return text ? `?${text}` : "";
};
