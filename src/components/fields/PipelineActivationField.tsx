import {
  useAuth,
  useConfig,
  useDocumentInfo,
} from "mzinga/components/utilities";
import React, { useEffect, useState } from "react";
import { PIPELINES_SLUG } from "../../pipelines/PipelineModel";
import type { Activation } from "../../pipelines/PipelineState";
import { KestraUiAccess } from "../../pipelines/ui/KestraUiAccess";

const REFRESH_MS = 3_000;

const LOOK: Record<Activation["status"], { label: string; color: string }> = {
  active: { label: "Active", color: "var(--theme-success-600)" },
  disabled: { label: "Disabled", color: "var(--theme-elevation-500)" },
  pending: { label: "Waiting for Kestra", color: "var(--theme-warning-600)" },
  error: { label: "Error", color: "var(--theme-error-500)" },
};

const Badge: React.FC<{ activation?: Activation | null }> = ({
  activation,
}) => {
  const look = LOOK[activation?.status as Activation["status"]];
  return look ? (
    <span
      style={{ whiteSpace: "nowrap" }}
      data-activation={activation?.status}
      title={activation?.message}
    >
      <span aria-hidden style={{ color: look.color }}>
        ●
      </span>{" "}
      {look.label}
    </span>
  ) : null;
};

/** In the list. */
export const PipelineActivationCell: React.FC<{ cellData?: Activation }> = ({
  cellData,
}) => <Badge activation={cellData} />;

/** In the form: follows what happens after a save, without a reload. */
const PipelineActivationField: React.FC = () => {
  const config = useConfig();
  const { id } = useDocumentInfo();
  const { user } = useAuth();
  const [activation, setActivation] = useState<Activation | null>(null);
  const url = `${config.serverURL}${config.routes.api}/${PIPELINES_SLUG}/${id}?depth=0`;

  useEffect(() => {
    if (!id) {
      return undefined;
    }
    const controller = new AbortController();
    const read = async () => {
      if (document.visibilityState !== "visible") {
        return;
      }
      try {
        const res = await fetch(url, {
          credentials: "include",
          signal: controller.signal,
        });
        if (res.ok) {
          setActivation((await res.json()).activation);
        }
      } catch {
        // The next one may succeed.
      }
    };
    void read();
    const timer = setInterval(() => void read(), REFRESH_MS);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [id, url]);

  return (
    <div className="field-type" aria-live="polite">
      <div className="field-label">State</div>
      {id ? (
        <>
          <Badge activation={activation} />
          {activation?.message && (
            <p
              role={activation.status === "error" ? "alert" : undefined}
              style={{ overflowWrap: "anywhere" }}
            >
              {activation.message}
            </p>
          )}
          {["active", "disabled"].includes(activation?.status || "") &&
            KestraUiAccess.CanOpen(user) && (
              <p>
                <a
                  className="btn btn--style-secondary btn--size-small"
                  href={`${config.serverURL}${KestraUiAccess.PipelinePath(id)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Open in Kestra
                </a>
              </p>
            )}
        </>
      ) : (
        <p>A pipeline starts to work after you save it with Enabled on.</p>
      )}
    </div>
  );
};

export default PipelineActivationField;
