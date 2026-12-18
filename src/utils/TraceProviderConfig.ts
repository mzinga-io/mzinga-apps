import {
  context,
  propagation,
  trace,
  type ContextManager,
  type TextMapPropagator,
  type TracerProvider,
} from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  CompositePropagator,
  W3CBaggagePropagator,
  W3CTraceContextPropagator,
} from "@opentelemetry/core";

/** Undefined registers the default, null registers nothing. */
export type SDKRegistrationConfig = {
  contextManager?: ContextManager | null;
  propagator?: TextMapPropagator | null;
};

const traceProviderConfig = {} as SDKRegistrationConfig;

/**
 * Registers the provider globally, as NodeTracerProvider.register() did before
 * OpenTelemetry 3: AsyncLocalStorage context manager and W3C trace context and
 * baggage propagators by default.
 */
const registerTracerProvider = (
  tracerProvider: TracerProvider,
  config: SDKRegistrationConfig = traceProviderConfig,
): void => {
  trace.setGlobalTracerProvider(tracerProvider);
  if (config.contextManager !== null) {
    const contextManager =
      config.contextManager ?? new AsyncLocalStorageContextManager();
    contextManager.enable();
    context.setGlobalContextManager(contextManager);
  }
  if (config.propagator !== null) {
    propagation.setGlobalPropagator(
      config.propagator ??
        new CompositePropagator({
          propagators: [
            new W3CTraceContextPropagator(),
            new W3CBaggagePropagator(),
          ],
        }),
    );
  }
};

export { registerTracerProvider, traceProviderConfig };
