/**
 * Building blocks shared by the custom entity templates. Templates are JSON
 * definitions, so access functions are strings (`safeAccess`).
 *
 * Every template sets each operation it needs explicitly, so it behaves the
 * same whatever CUSTOM_ENTITIES_DEFAULT_ACCESS is.
 */
export const STAFF_ROLES = ["admin", "editor"];

const isStaffExpression = `['admin','editor'].some((r) => req.user?.roles?.includes(r))`;

export const SafeFns = {
  anyone: "() => true",
  loggedIn: "({ req }) => Boolean(req.user)",
  staff: `({ req }) => ${isStaffExpression}`,
  adminOnly: "({ req }) => Boolean(req.user?.roles?.includes('admin'))",
  /** Staff see drafts; everyone else sees published records only. */
  publishedOrStaff: `({ req }) => { if (${isStaffExpression}) return true; return { _status: { equals: 'published' } }; }`,
  /**
   * Staff see everything; logged-in users see published records; anonymous
   * users see published records that aren't private.
   */
  publishedPublicOrStaff: `({ req }) => { if (${isStaffExpression}) return true; const published = { _status: { equals: 'published' } }; if (req.user) return published; return { and: [ published, { or: [ { isPrivate: { equals: false } }, { isPrivate: { exists: false } } ] } ] }; }`,
  /** Staff see everything; other logged-in users see their own records. */
  ownRecordsOrStaff: `({ req }) => { if (${isStaffExpression}) return true; return req.user ? { owner: { equals: req.user.id } } : false; }`,
};

/** Writes for staff only; deletes for admins only. */
export const staffWrites = {
  create: STAFF_ROLES,
  update: STAFF_ROLES,
  delete: ["admin"],
};

export const titleField = { name: "title", type: "text", required: true };
export const contentField = {
  name: "content",
  type: "textarea",
  localized: true,
};
export const isPrivateField = {
  name: "isPrivate",
  type: "checkbox",
  defaultValue: false,
  admin: {
    position: "sidebar",
    description:
      "Private records are visible to logged-in users only. This only takes effect because the read rule checks it.",
  },
};

export const customAdmin = { useAsTitle: "title", group: "Custom" };
