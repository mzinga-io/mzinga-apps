import {
  Error as FieldError,
  FieldDescription,
  Label,
  useField,
  useFormFields,
} from "mzinga/components/forms";
import { useConfig } from "mzinga/components/utilities";
import ReactSelect from "mzinga/dist/admin/components/elements/ReactSelect";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AddressOf,
  CredentialDoc,
  CredentialMismatch,
  CredentialUse,
  FitsUse,
  PIPELINE_CREDENTIALS_SLUG,
} from "../../pipelines/CredentialModel";
import { ConnectorUrl } from "../../pipelines/connectors";
import { CONNECT_PATH } from "../../pipelines/setup/SetupGuides";

type Props = {
  path?: string;
  name: string;
  label?: string;
  validate?: (value: unknown, options: unknown) => string | true;
  /** What it is for; "trigger": the type of the trigger next to it. */
  custom?: { kind?: string; optional?: boolean };
  admin?: { description?: string };
};

/**
 * Shared by the fields of a form. Read again when the tab gets the focus, and
 * when somebody comes back to a form: a credential may be new in this tab.
 */
let shared: Promise<CredentialDoc[]> | null = null;
let fieldsShown = 0;

const load = (url: string): Promise<CredentialDoc[]> => {
  shared =
    shared ||
    fetch(url, { credentials: "include" }).then(async (res) => {
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      return (await res.json()).docs;
    });
  shared.catch(() => (shared = null));
  return shared;
};

/**
 * Chooses a pipeline credential that fits: the right kind and, for a request,
 * one that may be sent to its server. The stored value is the name.
 */
const PipelineCredentialField: React.FC<Props> = (props) => {
  const { name, label, validate, custom, admin } = props;
  const path = props.path || name;
  const config = useConfig();
  const [credentials, setCredentials] = useState<CredentialDoc[] | null>(null);
  const [failed, setFailed] = useState(false);
  const memoizedValidate = useCallback(
    (value: unknown, options: unknown) =>
      validate ? validate(value, options) : true,
    [validate],
  );
  const { value, setValue, showError, errorMessage } = useField<string>({
    path,
    validate: memoizedValidate,
  });
  const sibling = (field: string) => path.replace(/[^.]+$/, "").concat(field);
  const triggerType = useFormFields(
    ([fields]) => fields[sibling("type")]?.value as string,
  );
  const system = useFormFields(
    ([fields]) => fields[sibling("system")]?.value as string,
  );
  const ownUrl = useFormFields(
    ([fields]) => fields[sibling("url")]?.value as string,
  );
  // Of a work tool, the default address when none is given.
  const url = ConnectorUrl({ system, url: ownUrl });
  const bucket = useFormFields(
    ([fields]) => fields[sibling("bucket")]?.value as string,
  );
  const kind = custom?.kind === "trigger" ? triggerType : custom?.kind;
  // As text, so that the form draws this again only when one of them changes.
  const lakeStep = useFormFields(([fields]) =>
    kind === "lake"
      ? JSON.stringify(
          Object.fromEntries(
            ["task", "database", "sql", "source", "replace"].map((field) => [
              field,
              fields[sibling(field)]?.value,
            ]),
          ),
        )
      : "",
  );
  const list = `${config.serverURL}${config.routes.api}/${PIPELINE_CREDENTIALS_SLUG}?limit=0&pagination=false&depth=0&sort=name`;

  useEffect(() => {
    let isMounted = true;
    const read = () =>
      load(list).then(
        (docs) => {
          if (isMounted) {
            setCredentials(docs);
            setFailed(false);
          }
        },
        () => isMounted && setFailed(true),
      );
    // A credential made in another tab is there on return.
    const readAgain = () => {
      shared = null;
      void read();
    };
    fieldsShown += 1;
    void read();
    window.addEventListener("focus", readAgain);
    return () => {
      isMounted = false;
      window.removeEventListener("focus", readAgain);
      fieldsShown -= 1;
      if (!fieldsShown) {
        shared = null;
      }
    };
  }, [list]);

  const { options, warning } = useMemo(() => {
    const lake = lakeStep ? JSON.parse(lakeStep) : undefined;
    // Before the step says enough, every credential could fit.
    const isOpen =
      (kind === "http" && !url) ||
      (kind === "lake" &&
        (!lake?.database || (lake.task !== "load" && !lake.sql)));
    const problem = (credential: CredentialDoc) =>
      CredentialMismatch(
        {
          name: credential.name,
          kind,
          url: system ? AddressOf({ system, url: ownUrl }, credential) : url,
          bucket,
          lake,
          field: name,
        } as CredentialUse,
        credential,
      );
    const right = (credentials || []).filter((c) => FitsUse(c.type, kind));
    const fitting = right.filter((c) => isOpen || !problem(c));
    const chosen = credentials?.find((c) => c.name === value);
    return {
      options: fitting.map((c) => ({ label: c.name, value: c.name })),
      warning:
        value && credentials
          ? chosen
            ? isOpen && FitsUse(chosen.type, kind)
              ? null
              : problem(chosen)
            : `There is no credential "${value}" that you can use.`
          : custom?.optional || !credentials
            ? null
            : !right.length
              ? "There is no credential of this kind yet."
              : !fitting.length
                ? kind === "storage"
                  ? "No credential allows this bucket. Add it to a credential, or make a new one."
                  : kind === "lake"
                    ? problem(right[0])
                    : kind === "http"
                      ? "No credential may be sent to this server. Add the server to a credential, or make a new one."
                      : "No credential names models. Add them to a credential, or make a new one."
                : null,
    };
  }, [
    bucket,
    credentials,
    custom?.optional,
    kind,
    lakeStep,
    name,
    ownUrl,
    system,
    url,
    value,
  ]);

  return (
    <div
      className="field-type select"
      id={`field-${path.replace(/\./g, "__")}`}
    >
      <FieldError message={errorMessage} showError={showError} />
      <Label
        htmlFor={path}
        label={label || "Credential"}
        required={!custom?.optional}
      />
      <ReactSelect
        isClearable
        isSearchable
        isLoading={!credentials && !failed}
        showError={showError}
        onChange={(option: any) => setValue(option?.value || null)}
        options={options}
        value={value ? { label: value, value } : undefined}
      />
      {failed && (
        <p role="alert">
          The credentials can&apos;t be read. Reload the page to try again.
        </p>
      )}
      {warning && (
        <p role="status" style={{ color: "var(--theme-warning-600)" }}>
          {warning}
        </p>
      )}
      <FieldDescription value={value} description={admin?.description} />{" "}
      <a
        href={
          kind === "http"
            ? `${config.routes.admin}${CONNECT_PATH}`
            : `${config.routes.admin}/collections/${PIPELINE_CREDENTIALS_SLUG}/create`
        }
        target="_blank"
        rel="noreferrer"
      >
        {kind === "http" ? "Connect a system" : "New credential"} (opens in a
        new tab)
      </a>
    </div>
  );
};

export default PipelineCredentialField;
