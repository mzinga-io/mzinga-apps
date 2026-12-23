import {
  Error as FieldError,
  FieldDescription,
  Label,
  useField,
  useFormFields,
} from "mzinga/components/forms";
import React, { useCallback } from "react";

type Props = {
  path?: string;
  name: string;
  label?: string;
  admin?: { description?: string };
};

const SAVED = "••••••••";

/** `password`, or `loginFields.username` for a row of a list. */
const storedName = (path: string, rowName: unknown): string => {
  const [list, index] = path.split(".");
  return index === undefined ? path : `${list}.${rowName ?? ""}`;
};

/**
 * A secret that can be written, never read: the server doesn't return it, only
 * that it has a value (`storedSecrets`). Empty leaves it as it is.
 */
const SecretValueField: React.FC<Props> = (props) => {
  const { name, label, admin } = props;
  const path = props.path || name;
  const { value, setValue, showError, errorMessage } = useField<string>({
    path,
    validate: useCallback(() => true as const, []),
  });
  const rowName = useFormFields(
    ([fields]) => fields[path.replace(/[^.]+$/, "name")]?.value,
  );
  const stored = useFormFields(([fields]) => fields.storedSecrets?.value);
  const hasValue =
    Array.isArray(stored) && stored.includes(storedName(path, rowName));
  const id = `field-${path.replace(/\./g, "__")}`;

  return (
    <div className="field-type text">
      <FieldError message={errorMessage} showError={showError} />
      <Label htmlFor={id} label={label || "Value"} />
      <input
        id={id}
        name={path}
        type="password"
        // Browsers offer the user's own password with any other value.
        autoComplete="new-password"
        value={value || ""}
        placeholder={hasValue ? SAVED : ""}
        onChange={(e) => setValue(e.target.value || undefined)}
      />
      <p role="status" style={{ margin: "4px 0" }}>
        {value
          ? hasValue
            ? "Replaces the saved value."
            : "Not saved yet."
          : hasValue
            ? "Has a value. Leave empty to keep it."
            : "No value yet."}
      </p>
      <FieldDescription value={value} description={admin?.description} />
    </div>
  );
};

export default SecretValueField;
