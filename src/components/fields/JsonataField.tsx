import {
  Error as FieldError,
  FieldDescription,
  Label,
  useField,
} from "mzinga/components/forms";
import { CodeEditor } from "mzinga/dist/admin/components/elements/CodeEditor";
import React, { useCallback } from "react";
import { ValidateJsonata } from "../../pipelines/PipelineModel";
import JsonataTryIt from "./JsonataTryIt";

type Props = {
  path?: string;
  name: string;
  label?: string;
  required?: boolean;
  validate?: (value: unknown, options: unknown) => string | true;
  admin?: { description?: string; readOnly?: boolean };
};

const LINE_PX = 20;
const MIN_LINES = 4;
const MAX_LINES = 24;

/** An editor as tall as its JSONata, which says at once what isn't valid. */
const JsonataField: React.FC<Props> = (props) => {
  const { name, label, required, validate, admin } = props;
  const path = props.path || name;
  const { value, setValue, showError, errorMessage } = useField<string>({
    path,
    validate: useCallback(
      (value: unknown, options: unknown) =>
        validate ? validate(value, options) : true,
      [validate],
    ),
  });
  const lines = Math.min(
    MAX_LINES,
    Math.max(MIN_LINES, (value || "").split("\n").length + 1),
  );
  const syntax = value ? ValidateJsonata(value) : true;

  return (
    <div className="field-type code-field">
      <FieldError message={errorMessage} showError={showError} />
      <Label htmlFor={`field-${path}`} label={label} required={required} />
      <CodeEditor
        height={`${lines * LINE_PX}px`}
        defaultLanguage="plaintext"
        options={{
          lineNumbers: "off",
          folding: false,
          minimap: { enabled: false },
          scrollBeyondLastLine: false,
          wordWrap: "on",
        }}
        value={value || ""}
        onChange={(text) => setValue(text || null)}
        readOnly={admin?.readOnly}
      />
      {syntax !== true && !showError && (
        <p role="status" style={{ color: "var(--theme-warning-600)" }}>
          {syntax}
        </p>
      )}
      <FieldDescription value={value} description={admin?.description} />
      <JsonataTryIt path={path} expression={value} />
    </div>
  );
};

export default JsonataField;
