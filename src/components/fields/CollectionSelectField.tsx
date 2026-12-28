import { useField } from "mzinga/components/forms";
import { useAuth, useConfig } from "mzinga/components/utilities";
import SelectInput from "mzinga/dist/admin/components/forms/field-types/Select/Input";
import React, { useCallback, useMemo } from "react";

type Props = {
  path?: string;
  name: string;
  label?: string;
  required?: boolean;
  validate?: (value: unknown, options: unknown) => string | true;
  /** `adminOnly`: offered to admins only; `withFiles`: only those with files. */
  custom?: { exclude?: string[]; adminOnly?: string[]; withFiles?: boolean };
  admin?: { description?: string; readOnly?: boolean };
};

/**
 * Chooses a collection among the ones in the admin UI's config: built-in,
 * plugin and custom entities. The stored value is the slug.
 */
const CollectionSelectField: React.FC<Props> = (props) => {
  const { name, label, required, validate, custom, admin } = props;
  const path = props.path || name;
  const config = useConfig();
  const { user } = useAuth();
  const isAdmin = Boolean((user as any)?.roles?.includes("admin"));
  const memoizedValidate = useCallback(
    (value: unknown, options: unknown) =>
      validate ? validate(value, options) : true,
    [validate],
  );
  const { value, setValue, showError, errorMessage } = useField<string>({
    path,
    validate: memoizedValidate,
  });
  const options = useMemo(() => {
    const exclude = new Set([
      ...(custom?.exclude || []),
      ...(isAdmin ? [] : custom?.adminOnly || []),
    ]);
    const list = config.collections
      .filter(
        (c) =>
          !exclude.has(c.slug) &&
          !c.slug.startsWith("payload-") &&
          (!custom?.withFiles || Boolean(c.upload)),
      )
      .map((c) => {
        const plural = c.labels?.plural;
        const text = typeof plural === "string" ? plural : c.slug;
        return {
          label: text === c.slug ? c.slug : `${text} (${c.slug})`,
          value: c.slug,
        };
      })
      .sort((a, b) => a.label.localeCompare(b.label));
    // A slug saved earlier for a collection this tab doesn't know stays visible.
    if (value && !list.some((o) => o.value === value)) {
      list.unshift({ label: value, value });
    }
    return list;
  }, [
    config.collections,
    custom?.exclude,
    custom?.adminOnly,
    custom?.withFiles,
    isAdmin,
    value,
  ]);

  return (
    <SelectInput
      {...({
        path,
        name,
        label,
        required,
        hasMany: false,
        isClearable: !required,
        isSortable: false,
        readOnly: admin?.readOnly,
        description: admin?.description,
        showError,
        errorMessage,
        value: value || "",
        options,
        onChange: (option: { value?: string } | null) =>
          setValue(option?.value || null),
      } as any)}
    />
  );
};

export default CollectionSelectField;
