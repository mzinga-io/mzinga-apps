import {
  Error as FieldError,
  FieldDescription,
  Label,
  useField,
  useFormFields,
} from "mzinga/components/forms";
import ReactSelect from "mzinga/dist/admin/components/elements/ReactSelect";
import React, { useCallback } from "react";
import { ConnectorOf, OperationOf } from "../../pipelines/connectors";

type Props = {
  path?: string;
  name: string;
  label?: string;
  validate?: (value: unknown, options: unknown) => string | true;
};

/** The operations of the work tool chosen above, and how to connect to it. */
const PipelineOperationField: React.FC<Props> = (props) => {
  const { name, label, validate } = props;
  const path = props.path || name;
  const { value, setValue, showError, errorMessage } = useField<string>({
    path,
    validate: useCallback(
      (value: unknown, options: unknown) =>
        validate ? validate(value, options) : true,
      [validate],
    ),
  });
  const system = useFormFields(
    ([fields]) =>
      fields[path.replace(/[^.]+$/, "system")]?.value as string | undefined,
  );
  const connector = ConnectorOf({ system });
  const operation = OperationOf({ system, operation: value });
  const options = Object.entries(connector?.operations || {}).map(
    ([value, { label }]) => ({ label, value }),
  );

  return (
    <div
      className="field-type select"
      id={`field-${path.replace(/\./g, "__")}`}
    >
      <FieldError message={errorMessage} showError={showError} />
      <Label htmlFor={path} label={label || "Operation"} required />
      <ReactSelect
        disabled={!connector}
        isSearchable
        onChange={(option: any) => setValue(option?.value || null)}
        options={options}
        showError={showError}
        value={options.find((option) => option.value === value)}
      />
      <FieldDescription
        value={value}
        description={
          connector ? operation?.description : "Choose the system first."
        }
      />
      {connector && (
        <ul style={{ margin: "8px 0 0", paddingLeft: 20 }}>
          <li>Address: {connector.urlHelp}</li>
          <li>Credential: {connector.signIn}</li>
        </ul>
      )}
    </div>
  );
};

export default PipelineOperationField;
