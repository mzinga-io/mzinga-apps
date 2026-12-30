import {
  Label,
  useField,
  useForm,
  useFormFields,
} from "mzinga/components/forms";
import { useDocumentInfo } from "mzinga/components/utilities";
import ReactSelect from "mzinga/dist/admin/components/elements/ReactSelect";
import React, { useCallback, useEffect } from "react";
import { useLocation } from "react-router";
import {
  FormValuesOf,
  MANUAL_SYSTEMS,
  ManualSystemOf,
} from "../../pipelines/setup/ManualSystems";
import RichText from "../RichText";

const OPTIONS = MANUAL_SYSTEMS.map(({ id, label }) => ({ label, value: id }));

/**
 * Chooses the system of a new credential, and fills in what follows from it.
 * The form lays out a description as a row, so its text is in one element.
 */
const CredentialSystemField: React.FC<{ path?: string; name: string }> = ({
  path,
  name,
}) => {
  const { value, setValue } = useField<string>({ path: path || name });
  const { dispatchFields } = useForm();
  const { id } = useDocumentInfo();
  const { search } = useLocation();
  const type = useFormFields(([fields]) => fields.type?.value);
  const chosen = ManualSystemOf(value);

  const choose = useCallback(
    (next: string | null) => {
      const values = FormValuesOf(ManualSystemOf(next), ManualSystemOf(value));
      for (const [field, fieldValue] of Object.entries(values)) {
        dispatchFields({ type: "UPDATE", path: field, value: fieldValue });
      }
      setValue(next);
    },
    [dispatchFields, setValue, value],
  );

  // `?system=gitlab-server`, from a guide
  const asked = id ? undefined : new URLSearchParams(search).get("system");
  useEffect(() => {
    if (ManualSystemOf(asked)) {
      choose(asked);
    }
    // Once: after that, the person chooses.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked]);

  if (id && !chosen) {
    return null;
  }
  return (
    <div className="field-type select" id={`field-${name}`}>
      <Label htmlFor={name} label="System" />
      <ReactSelect
        // The type can't be changed later, and it follows from this.
        disabled={Boolean(id)}
        isClearable
        isSearchable
        onChange={(option: any) => choose(option?.value || null)}
        options={OPTIONS}
        placeholder="Choose one, or leave it empty for any other system"
        value={chosen ? { label: chosen.label, value: chosen.id } : undefined}
      />
      {chosen && type !== chosen.type ? (
        <p className="field-description">
          The type below isn&apos;t the usual one for this system. That is fine
          if yours needs it.
        </p>
      ) : chosen ? (
        <p className="field-description">
          <span>
            <RichText text={chosen.note} />
          </span>
        </p>
      ) : (
        <p className="field-description">
          Sets the type and says what to enter, also for Jira, GitLab, GitHub or
          Azure DevOps on your own server.
        </p>
      )}
      {chosen?.isOwnServer && (
        <p className="field-description">
          <span>
            <strong>Is the server only in your own network?</strong> Then
            whoever installed Mzinga must allow pipelines to reach it: Kestra
            refuses private addresses until then.
          </span>
        </p>
      )}
    </div>
  );
};

export default CredentialSystemField;
