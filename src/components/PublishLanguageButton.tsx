import type { CustomPublishButtonType } from "mzinga/dist/admin/components/elements/types";
import { Button } from "mzinga/components";
import { useForm } from "mzinga/components/forms";
import {
  useConfig,
  useDocumentInfo,
  useLocale,
} from "mzinga/components/utilities";
import React, { useCallback } from "react";
import { LanguageLabel } from "./fields/LanguagesField";

/** "Publish Italian", and next to it all languages at once. */
const PublishLanguageButton: CustomPublishButtonType = ({
  DefaultButton,
  canPublish,
  disabled,
  ...props
}: any) => {
  const { routes, serverURL } = useConfig();
  const { id, collection } = useDocumentInfo();
  const { submit } = useForm();
  const locale = useLocale();
  const publishAll = useCallback(() => {
    void submit({
      action: `${serverURL}${routes.api}/${collection?.slug}/${id}?locale=${locale.code}&depth=0&fallback-locale=null&publish=all`,
      overrides: { _status: "published" },
    });
  }, [submit, serverURL, routes.api, collection?.slug, id, locale.code]);

  if (!canPublish) {
    return null;
  }
  return (
    <>
      {id && (
        <Button
          id="action-publish-all"
          buttonStyle="secondary"
          size="small"
          type="button"
          disabled={disabled}
          onClick={publishAll}
        >
          Publish all languages
        </Button>
      )}
      <DefaultButton
        {...props}
        canPublish={canPublish}
        disabled={disabled}
        label={`Publish ${LanguageLabel(locale)}`}
      />
    </>
  );
};

export default PublishLanguageButton;
