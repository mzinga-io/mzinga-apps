import { Button } from "mzinga/components";
import {
  useConfig,
  useDocumentInfo,
  useLocale,
} from "mzinga/components/utilities";
import React, { useCallback, useEffect, useState } from "react";
import { toast } from "react-toastify";
import type { LanguageState } from "../../publishing/PublishByLanguage";

type State = {
  languages: { code: string; label: unknown; state: LanguageState }[];
  sharedChanges: boolean;
};

const LOOK: Record<LanguageState, { label: string; color: string }> = {
  published: { label: "Published", color: "var(--theme-success-600)" },
  changed: {
    label: "Published, with changes",
    color: "var(--theme-warning-600)",
  },
  draft: { label: "Draft", color: "var(--theme-elevation-500)" },
  empty: { label: "Not written", color: "var(--theme-elevation-250)" },
};

/** The label from the config, or the name of the language: "Italian" for `it`. */
export const LanguageLabel = ({
  code = "",
  label,
}: {
  code?: string;
  label?: unknown;
}): string => {
  if (typeof label === "string" && label && label !== code) {
    return label;
  }
  try {
    return (
      new Intl.DisplayNames(["en"], { type: "language" }).of(
        code.replace("_", "-"),
      ) || code
    );
  } catch {
    return code;
  }
};

/** In the sidebar: which languages of the document are on the site. */
const LanguagesField: React.FC = () => {
  const { routes, serverURL } = useConfig();
  const { id, collection, getVersions, publishedDoc, unpublishedVersions } =
    useDocumentInfo();
  const locale = useLocale();
  const [state, setState] = useState<State | null>(null);
  const [isAsking, setIsAsking] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const base = `${serverURL}${routes.api}/${collection?.slug}/${id}`;

  const read = useCallback(
    async (signal?: AbortSignal) => {
      if (!id) {
        return;
      }
      try {
        const res = await fetch(`${base}/languages`, {
          credentials: "include",
          signal,
        });
        setState(res.ok ? await res.json() : null);
      } catch {
        // The next save reads it again.
      }
    },
    [base, id],
  );
  // Core reads both again after each save.
  useEffect(() => {
    const controller = new AbortController();
    void read(controller.signal);
    return () => controller.abort();
  }, [read, publishedDoc, unpublishedVersions]);

  const remove = async () => {
    setIsBusy(true);
    try {
      const res = await fetch(
        `${base}?locale=${locale.code}&depth=0&fallback-locale=null&publish=remove`,
        {
          method: "PATCH",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ _status: "published" }),
        },
      );
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        toast.success(`${LanguageLabel(locale)} is no longer on the site.`);
        setIsAsking(false);
        await getVersions();
        await read();
      } else {
        toast.error(body?.errors?.[0]?.message || "It couldn't be changed.");
      }
    } finally {
      setIsBusy(false);
    }
  };

  const current = state?.languages.find((l) => l.code === locale.code);
  const isOnSite =
    current?.state === "published" || current?.state === "changed";
  return (
    <div className="field-type" aria-live="polite">
      <div className="field-label">Languages on the site</div>
      {state ? (
        <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {state.languages.map((language) => (
            <li key={language.code} data-language-state={language.state}>
              <span aria-hidden style={{ color: LOOK[language.state].color }}>
                ●
              </span>{" "}
              {LanguageLabel(language)}: {LOOK[language.state].label}
            </li>
          ))}
        </ul>
      ) : (
        <p>Each language is published on its own.</p>
      )}
      {state?.sharedChanges && (
        <p>
          Layout, images or other content without a language have changes. They
          are published with the next language.
        </p>
      )}
      {isOnSite && !isAsking && (
        <Button
          id="action-remove-language"
          buttonStyle="none"
          type="button"
          onClick={() => setIsAsking(true)}
        >
          Take {LanguageLabel(locale)} off the site
        </Button>
      )}
      {isOnSite && isAsking && (
        <div role="alert">
          <p>
            The page won&apos;t be available in {LanguageLabel(locale)}. The
            text stays here as a draft. Save changes in the form first.
          </p>
          <Button
            id="confirm-remove-language"
            size="small"
            type="button"
            disabled={isBusy}
            onClick={() => void remove()}
          >
            Take it off
          </Button>{" "}
          <Button
            buttonStyle="secondary"
            size="small"
            type="button"
            disabled={isBusy}
            onClick={() => setIsAsking(false)}
          >
            Cancel
          </Button>
        </div>
      )}
    </div>
  );
};

export default LanguagesField;
