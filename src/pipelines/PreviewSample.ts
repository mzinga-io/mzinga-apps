/** Where the data for an expression comes from. Also used in the admin UI: no imports. */
export type SampleSource = {
  /** `start`, or the step whose result the expression gets. */
  source: string;
  /** Inside "for each": the expression gets one item of that. */
  isItem: boolean;
};

/** `path` of the field in the form, `steps`: how many the pipeline has. */
export const WhereIsSample = (path: string, steps: number): SampleSource => {
  const after = (index: number) => (index > 0 ? `step${index}` : "start");
  const step = /^steps\.(\d+)\.(steps\.\d+\.)?/.exec(path);
  if (step) {
    return { source: after(Number(step[1])), isItem: Boolean(step[2]) };
  }
  return {
    source: path.startsWith("publications.") ? after(steps) : "start",
    isItem: false,
  };
};

/** Something to begin with, until there is data of a run. */
export const SampleEvent = (
  source: string,
  trigger?: string,
  collection?: string,
): string => {
  const sample =
    source !== "start"
      ? {}
      : trigger === "event"
        ? {
            subject: `${collection || "collection"}/1`,
            data: {
              operation: "update",
              doc: { id: "1" },
              previousDoc: { id: "1" },
            },
          }
        : trigger === "schedule"
          ? { scheduledAt: "2027-01-15T02:00:00.000Z" }
          : {};
  return JSON.stringify(sample, null, 2);
};
