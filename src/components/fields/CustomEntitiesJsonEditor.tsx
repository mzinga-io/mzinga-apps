import { useField } from "mzinga/components/forms";
import { useConfig } from "mzinga/components/utilities";
import { CodeEditor } from "mzinga/dist/admin/components/elements/CodeEditor";
import Error from "mzinga/dist/admin/components/forms/Error";
import SelectInput from "mzinga/dist/admin/components/forms/field-types/Select/Input";
import Label from "mzinga/dist/admin/components/forms/Label";
import { json } from "mzinga/dist/fields/validations";
import React, { useCallback, useEffect, useState } from "react";
import { Slugs } from "../../collections/Slugs";
import {
  CustomEntityTemplates,
  GetCustomEntityTemplate,
} from "../../statics/custom-entities";
const baseClass = "json-field";
const CustomEntitiesJsonEditorCell = function ({ cellData }) {
  return cellData ? (
    <span>
      {cellData.kind ? (
        <>
          Kind: &quot;{cellData.kind}&quot;
          <br />
        </>
      ) : null}
      Slug: &quot;{cellData.json?.slug || cellData.json?.extends?.slug}&quot;
    </span>
  ) : (
    <span>{`<Unknown value>`}</span>
  );
};
declare type JSONDefinition = {
  /** Missing when the definition came through the API or from a file. */
  kind?: string;
  extensionCollection?: string;
  json: any;
};
const CustomEntitiesJsonEditorField = function (props) {
  // Deep copy, so edits (e.g. choosing the collection to extend) never change
  // the shared template objects.
  const toJSON = (value) => JSON.parse(JSON.stringify(value));
  const config = useConfig();
  const getExtensionCollection = (kind, extensionCollection) => {
    return kind?.toLowerCase() === "extensionentity"
      ? extensionCollection
      : undefined;
  };

  const fallbackEditorValue = {
    kind: "",
    json: {},
  };
  const [kind, setKind] = useState("");
  const [extensionCollection, setExtensionCollection] = useState("");
  // Stays true while the text is empty during an edit.
  const [hasDefinition, setHasDefinition] = useState(false);
  const { path: pathFromProps, name, required, validate = json } = props;
  const path = pathFromProps || name;
  const [jsonError, setJsonError] = useState<string>();
  const memoizedValidate = useCallback(
    (value, options) => {
      return validate(value, { ...options, required, jsonError });
    },
    [validate, required, jsonError]
  );
  const { value, showError, errorMessage, setValue } = useField<JSONDefinition>(
    { path, validate: memoizedValidate }
  );
  useEffect(() => {
    if (value) {
      setKind(value.kind);
      const extended =
        value.extensionCollection || value.json?.extends?.collection;
      if (extended) {
        setExtensionCollection(extended);
      }
      if (Object.keys(value.json || {}).length) {
        setHasDefinition(true);
      }
      delete value.json?.slug;
      return;
    }
    setValue(fallbackEditorValue);
  }, [fallbackEditorValue, value, setExtensionCollection, setKind]);
  const onExtensionSelectChange = useCallback(
    (option) => {
      setExtensionCollection(option.value);
      const _extensionCollection = option.value;
      const { json, kind: _kind } = value || {};
      if (json?.extends) {
        json.extends.collection = option.value;
      }
      setValue({
        kind: _kind,
        extensionCollection: getExtensionCollection(
          _kind,
          _extensionCollection
        ),
        json,
      });
    },
    [setValue, setExtensionCollection, getExtensionCollection]
  );
  const onSelectChange = useCallback(
    (option) => {
      const { value: val } = option;
      const template = GetCustomEntityTemplate(val);
      const editorValue = template
        ? toJSON(template.definition)
        : fallbackEditorValue.json;
      setKind(val);
      const _extensionCollection = getExtensionCollection(
        val,
        extensionCollection
      );
      setExtensionCollection(_extensionCollection);
      setValue({
        kind: val,
        extensionCollection: _extensionCollection,
        json: editorValue,
      });
    },
    [setValue, toJSON, setExtensionCollection, getExtensionCollection, setKind]
  );
  const onEditorChange = useCallback(
    (editorValue) => {
      try {
        const jsonValue = JSON.parse(editorValue.trim() || "{}");
        setValue({
          kind,
          extensionCollection: getExtensionCollection(
            kind,
            extensionCollection
          ),
          json: jsonValue,
        });
        setJsonError(undefined);
      } catch (e) {
        setJsonError(e);
      }
    },
    [setValue, kind, extensionCollection]
  );
  const classes = [baseClass, "field-type", showError && "error"]
    .filter(Boolean)
    .join(" ");
  return (
    <>
      <SelectInput
        {...{
          path: `${path}-kind`,
          name: `${path}-kind`,
          label: "Kind",
          hasMany: false,
          isClearable: false,
          isSortable: false,
          value: kind,
          onChange: onSelectChange,
          options: CustomEntityTemplates.map(({ label, value }) => ({
            label,
            value,
          })),
        }}
      ></SelectInput>
      {GetCustomEntityTemplate(kind) ? (
        <div className="field-description">
          {GetCustomEntityTemplate(kind).description} Staff means the admin
          and editor roles.
        </div>
      ) : hasDefinition ? (
        <div className="field-description">
          This definition wasn&apos;t made from one of the templates. Choosing a
          kind replaces it with a template.
        </div>
      ) : null}
      {kind === "ExtensionEntity" ? (
        <SelectInput
          {...{
            path: `${path}-extension`,
            name: `${path}-extension`,
            label: "Which custom entity you want to extend?",
            hasMany: false,
            isClearable: false,
            isSortable: false,
            value: extensionCollection,
            onChange: onExtensionSelectChange,
            options: config.collections
              .filter(
                (c) =>
                  c.slug !== Slugs.CustomEntities &&
                  !c.slug.startsWith("payload-")
              )
              .map((c) => {
                return { label: c.slug, value: c.slug };
              }),
          }}
        />
      ) : null}
      {hasDefinition ||
      (kind && (kind !== "ExtensionEntity" || extensionCollection)) ? (
        <div className={classes}>
          <Error showError={showError} message={errorMessage} />
          <Label htmlFor={`field-${path}`} label="JSON definition" />

          <CodeEditor
            defaultLanguage="json"
            height={"70vh"}
            value={JSON.stringify((value || fallbackEditorValue).json, null, 2)}
            path={path}
            onChange={onEditorChange}
            options={{
              autoClosingBrackets: "always",
              language: "json",
              "semanticHighlighting.enabled": false,
              autoSurround: "quotes",
              autoClosingQuotes: "always",
              formatOnPaste: true,
              formatOnType: true,
            }}
          />
        </div>
      ) : null}
    </>
  );
};

export { CustomEntitiesJsonEditorCell, CustomEntitiesJsonEditorField };
