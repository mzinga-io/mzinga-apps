import type { PipelinePages } from "../PipelineModel";

/** A setting of an operation. In JSONata its value is `$f_<name>`. */
export type ConnectorField = {
  name: string;
  label: string;
  description?: string;
  required?: boolean;
  /**
   * list: a text with commas, or JSONata that returns a list; object: only
   * JSONata; long: more than one line.
   */
  kind?: "text" | "long" | "list" | "object" | "choice";
  options?: string[];
};

/**
 * One request. `path`, `query` and `body` are JSONata: objects in them are
 * written as `(0).{ … }`, because Kestra turns an empty list next to an object
 * into `[null]`.
 */
export type ConnectorOperation = {
  label: string;
  description?: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Fixed ones, added to those of the system. */
  headers?: Record<string, string>;
  fields: ConnectorField[];
  path?: string;
  query?: string;
  body?: string;
  contentType?: "application/json" | "application/json-patch+json";
  /** When the answer may not be JSON. */
  answer?: "text";
  /** Reads every page; the answer is then one list. */
  pages?: PipelinePages;
};

export type Connector = {
  label: string;
  /** Used when the address is left empty. */
  defaultUrl?: string;
  urlHelp: string;
  /** Which credential it needs. */
  signIn: string;
  headers?: Record<string, string>;
  /** JSONata on the answer (`body`): why it failed although the status is 200. */
  failure?: string;
  operations: Record<string, ConnectorOperation>;
};

/** A part of a path: encoded, and never a step up. */
export const part = (field: string): string => `$part($f_${field})`;

export const field = (
  name: string,
  label: string,
  more: Omit<ConnectorField, "name" | "label"> = {},
): ConnectorField => ({ name, label, ...more });

export const needed = (
  name: string,
  label: string,
  more: Omit<ConnectorField, "name" | "label" | "required"> = {},
): ConnectorField => ({ name, label, required: true, ...more });
