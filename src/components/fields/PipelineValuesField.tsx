import {
  Error as FieldError,
  useField,
  useFormFields,
} from "mzinga/components/forms";
import React, { useCallback } from "react";
import { createUseStyles } from "react-jss";
import {
  ConnectorValue,
  JsonataOf,
  OperationOf,
} from "../../pipelines/connectors";
import type { ConnectorField } from "../../pipelines/connectors/Connector";
import { ValidateJsonata } from "../../pipelines/PipelineModel";

type Values = Record<string, ConnectorValue>;

type Props = {
  path?: string;
  name: string;
  validate?: (value: unknown, options: unknown) => string | true;
};

const useStyles = createUseStyles({
  row: { marginBottom: 20 },
  head: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "space-between",
    gap: "4px 16px",
    marginBottom: 5,
  },
  toggle: { display: "flex", alignItems: "center", gap: 6, cursor: "pointer" },
  input: {
    width: "100%",
    padding: "10px 12px",
    font: "inherit",
    color: "inherit",
    background: "var(--theme-input-bg)",
    border: "1px solid var(--theme-elevation-150)",
    resize: "vertical",
  },
  code: { fontFamily: "var(--font-mono)", fontSize: 13 },
  help: { margin: "5px 0 0", color: "var(--theme-elevation-500)" },
  warning: { margin: "5px 0 0", color: "var(--theme-warning-600)" },
});

const Row: React.FC<{
  field: ConnectorField;
  id: string;
  onChange: (value: ConnectorValue | undefined) => void;
  value: ConnectorValue | undefined;
}> = ({ field, id, onChange, value }) => {
  const classes = useStyles();
  const onlyJsonata = field.kind === "object";
  const jsonata = JsonataOf(value);
  const isJsonata = onlyJsonata || jsonata !== undefined;
  const text = (jsonata ?? value ?? "") as string;
  const change = (next: string) =>
    onChange(isJsonata ? { jsonata: next } : next || undefined);
  const syntax = isJsonata && text ? ValidateJsonata(text) : true;
  const common = {
    "aria-describedby": field.description ? `${id}-help` : undefined,
    "aria-required": field.required,
    className: `${classes.input} ${isJsonata ? classes.code : ""}`,
    id,
    onChange: ({ target }: { target: { value: string } }) =>
      change(target.value),
    value: text,
  };
  return (
    <div className={classes.row}>
      <div className={classes.head}>
        <label htmlFor={id}>
          {field.label}
          {field.required && <span aria-hidden> *</span>}
        </label>
        {onlyJsonata ? (
          <span>JSONata</span>
        ) : (
          <label className={classes.toggle}>
            <input
              aria-label={`${field.label}: JSONata`}
              checked={isJsonata}
              onChange={({ target }) =>
                onChange(target.checked ? { jsonata: text } : text)
              }
              type="checkbox"
            />
            JSONata
          </label>
        )}
      </div>
      {field.kind === "choice" && !isJsonata ? (
        <select {...common}>
          <option value="">–</option>
          {field.options?.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      ) : isJsonata || field.kind === "long" ? (
        <textarea {...common} rows={isJsonata ? 2 : 4} />
      ) : (
        <input {...common} type="text" />
      )}
      {syntax !== true && (
        <p className={classes.warning} role="status">
          {syntax}
        </p>
      )}
      {(field.description || (field.kind === "list" && !isJsonata)) && (
        <p className={classes.help} id={`${id}-help`}>
          {field.description}
          {field.kind === "list" && !isJsonata && " Separate with commas."}
        </p>
      )}
    </div>
  );
};

/** One input for each field of the chosen operation: a fixed text or JSONata. */
const PipelineValuesField: React.FC<Props> = (props) => {
  const { name, validate } = props;
  const path = props.path || name;
  const { value, setValue, showError, errorMessage } = useField<Values>({
    path,
    validate: useCallback(
      (value: unknown, options: unknown) =>
        validate ? validate(value, options) : true,
      [validate],
    ),
  });
  const sibling = (field: string) => path.replace(/[^.]+$/, field);
  const system = useFormFields(
    ([fields]) => fields[sibling("system")]?.value as string | undefined,
  );
  const chosen = useFormFields(
    ([fields]) => fields[sibling("operation")]?.value as string | undefined,
  );
  const operation = OperationOf({ system, operation: chosen });
  if (!operation) {
    return null;
  }
  const change = (field: string, next: ConnectorValue | undefined) => {
    // Values of an operation chosen before are left behind.
    const kept = Object.fromEntries(
      operation.fields.flatMap(({ name }) => {
        const current = name === field ? next : value?.[name];
        return current === undefined ? [] : [[name, current]];
      }),
    );
    setValue(kept);
  };
  return (
    <div className="field-type">
      <FieldError message={errorMessage} showError={showError} />
      {operation.fields.map((field) => (
        <Row
          field={field}
          id={`field-${path.replace(/\./g, "__")}__${field.name}`}
          key={`${system}.${chosen}.${field.name}`}
          onChange={(next) => change(field.name, next)}
          value={value?.[field.name]}
        />
      ))}
    </div>
  );
};

export default PipelineValuesField;
