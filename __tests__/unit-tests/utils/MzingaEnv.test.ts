import { reportDeprecatedEnv, resetEnvDeprecationWarnings } from "mzinga/dist/utilities/env";
import {
  ApplyMzingaEnvAliases,
  MarkAliasesReported,
} from "../../../src/utils/MzingaEnv";

describe("ApplyMzingaEnvAliases", () => {
  it("copies MZINGA_* variables to their PAYLOAD_* names", () => {
    const env: Record<string, string> = {
      MZINGA_SECRET: "s",
      MZINGA_PUBLIC_SERVER_URL: "https://cms.example.com",
    };
    const result = ApplyMzingaEnvAliases(env);
    expect(env.PAYLOAD_SECRET).toBe("s");
    expect(env.PAYLOAD_PUBLIC_SERVER_URL).toBe("https://cms.example.com");
    expect(result.aliased.sort()).toEqual(["PAYLOAD_PUBLIC_SERVER_URL", "PAYLOAD_SECRET"]);
    expect(result.conflicts).toEqual([]);
  });

  it("keeps PAYLOAD_* variables that have no MZINGA_* counterpart", () => {
    const env: Record<string, string> = { PAYLOAD_SECRET: "old" };
    expect(ApplyMzingaEnvAliases(env)).toEqual({ aliased: [], conflicts: [] });
    expect(env.PAYLOAD_SECRET).toBe("old");
  });

  it("prefers the MZINGA_* value and reports a conflict when both differ", () => {
    const env: Record<string, string> = { MZINGA_SECRET: "new", PAYLOAD_SECRET: "old" };
    const result = ApplyMzingaEnvAliases(env);
    expect(env.PAYLOAD_SECRET).toBe("new");
    expect(result.conflicts).toEqual(["MZINGA_SECRET"]);
  });

  it("ignores empty MZINGA_* values and equal pairs", () => {
    const env: Record<string, string> = {
      MZINGA_LOG_LEVEL: "",
      PAYLOAD_LOG_LEVEL: "info",
      MZINGA_SECRET: "same",
      PAYLOAD_SECRET: "same",
    };
    expect(ApplyMzingaEnvAliases(env)).toEqual({ aliased: [], conflicts: [] });
    expect(env.PAYLOAD_LOG_LEVEL).toBe("info");
  });
});

describe("MarkAliasesReported", () => {
  afterEach(() => resetEnvDeprecationWarnings());

  it("keeps core from reporting the copies as deprecated names", () => {
    const env: Record<string, string> = {
      MZINGA_SECRET: "s",
      MZINGA_PUBLIC_SERVER_URL: "http://localhost:3000",
      PAYLOAD_CONFIG_PATH: "dist/mzinga.config.js",
    };
    const { aliased } = ApplyMzingaEnvAliases(env);
    MarkAliasesReported(aliased);
    const logger = { warn: jest.fn() };
    const reported = reportDeprecatedEnv(logger, env);
    expect(reported.map((r) => r.name)).toEqual(["PAYLOAD_CONFIG_PATH"]);
  });
});
