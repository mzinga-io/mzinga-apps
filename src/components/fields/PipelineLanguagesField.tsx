import {
  Error as FieldError,
  FieldDescription,
  Label,
  useField,
} from "mzinga/components/forms";
import { useConfig } from "mzinga/components/utilities";
import ReactSelect from "mzinga/dist/admin/components/elements/ReactSelect";
import React from "react";

type Props = {
  path?: string;
  name: string;
  label?: string;
  /** A list, or one language. */
  hasMany?: boolean;
  admin?: { description?: string };
};

/** The languages of this Mzinga; not shown when there is only one. */
const PipelineLanguagesField: React.FC<Props> = (props) => {
  const { name, label, admin, hasMany } = props;
  const path = props.path || name;
  const { value, setValue, showError, errorMessage } = useField<
    string[] | string
  >({
    path,
  });
  const { localization } = useConfig();
  const chosen = Array.isArray(value) ? value : value ? [value] : [];
  const known = (localization ? localization.locales : []).map((locale) => ({
    value: locale.code,
    label:
      typeof locale.label === "string" && locale.label !== locale.code
        ? `${locale.label} (${locale.code})`
        : locale.code,
  }));
  if (known.length < 2 && !chosen.length) {
    return null;
  }
  // A language that was removed from Mzinga stays visible, to take it out.
  const options = [
    ...known,
    ...chosen
      .filter((code) => !known.some((option) => option.value === code))
      .map((code) => ({ value: code, label: code })),
  ];
  return (
    <div
      className="field-type select"
      id={`field-${path.replace(/\./g, "__")}`}
    >
      <FieldError message={errorMessage} showError={showError} />
      <Label
        htmlFor={path}
        label={label || (hasMany ? "Languages" : "Language")}
      />
      <ReactSelect
        isClearable
        isMulti={hasMany}
        isSearchable
        onChange={(selected: any) =>
          setValue(
            hasMany
              ? (selected || []).map((option: any) => option.value)
              : selected?.value || null,
          )
        }
        options={options}
        showError={showError}
        value={
          (hasMany
            ? options.filter((option) => chosen.includes(option.value))
            : options.find((option) => option.value === chosen[0]) ||
              null) as any
        }
      />
      <FieldDescription value={value} description={admin?.description} />
    </div>
  );
};

export default PipelineLanguagesField;
