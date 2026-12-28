import { useFormFields } from "mzinga/components/forms";
import React from "react";
import type { TriggerType } from "../../pipelines/PipelineModel";

const code = (value: unknown) => JSON.stringify(value, null, 2);

const INPUT: Record<TriggerType, (collection: string) => string> = {
  event: (collection) =>
    code({
      id: "01KD…",
      time: "2027-01-15T09:30:00.000Z",
      subject: `${collection}/65a…`,
      locale: "it",
      data: {
        operation: "update",
        doc: { id: "65a…", "…": "the record now" },
        previousDoc: { id: "65a…", "…": "the record before" },
      },
    }),
  schedule: () => code({ scheduledAt: "2027-01-15T02:00:00.000Z" }),
  amqp: () => "The message, which must be JSON.",
  kafka: () => "The value of the message, which must be JSON.",
};

/** What the first expression can use, for the chosen trigger. */
const PipelineInputHelpField: React.FC = () => {
  const type = useFormFields(
    ([fields]) => fields["trigger.type"]?.value as TriggerType,
  );
  const collection = useFormFields(
    ([fields]) => fields["trigger.collectionSlug"]?.value as string,
  );
  const input = INPUT[type];
  return input ? (
    <details style={{ marginBottom: "24px" }}>
      <summary style={{ cursor: "pointer" }}>
        What the condition and the first step get
      </summary>
      <pre style={{ overflowX: "auto", padding: "12px 0" }}>
        {input(collection || "collection")}
      </pre>
      {type === "event" && (
        <p>
          For example <code>data.doc.title</code>. When a record is deleted,{" "}
          <code>data.doc</code> is the deleted record. <code>locale</code> is
          the language that was saved, or <code>all</code>.
        </p>
      )}
    </details>
  ) : null;
};

export default PipelineInputHelpField;
