type Step = () => unknown;

const STEPS_MS = 2_000;
const LAST_STEPS_MS = 5_000;

const steps: Step[] = [];
const lastSteps: Step[] = [];
let listening = false;

const runAll = (list: Step[], limitMs: number): Promise<unknown> =>
  Promise.race([
    Promise.allSettled(list.map(async (step) => step())),
    new Promise((resolve) => setTimeout(resolve, limitMs)),
  ]);

const listen = () => {
  if (listening) {
    return;
  }
  listening = true;
  process.once("SIGTERM", () => void Shutdown.Run());
};

/**
 * What to do when Kubernetes stops the pod (SIGTERM). One handler for the whole
 * process: a second one that exits would cut the others off.
 */
export const Shutdown = {
  /** Hands over what other pods wait for. At most two seconds for all steps. */
  Add(step: Step): void {
    steps.push(step);
    listen();
  },
  /** After the other steps, for example to send the last traces. */
  AddLast(step: Step): void {
    lastSteps.push(step);
    listen();
  },
  async Run(exit: (code: number) => unknown = process.exit): Promise<void> {
    await runAll(steps, STEPS_MS);
    await runAll(lastSteps, LAST_STEPS_MS);
    exit(0);
  },
};
