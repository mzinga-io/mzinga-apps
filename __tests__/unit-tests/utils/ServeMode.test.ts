import { ServeModes } from "../../../src/utils/ServeMode";
import { RealtimeSettings } from "../../../src/realtime/RealtimeOptions";

describe("ServeModes", () => {
  it("defaults to backoffice and accepts the three modes in any case", () => {
    expect(ServeModes.Get({})).toBe("backoffice");
    expect(ServeModes.Get({ MZINGA_MODE: " API " })).toBe("api");
    expect(ServeModes.Get({ MZINGA_MODE: "realtime" })).toBe("realtime");
  });

  it("stops on an unknown mode", () => {
    expect(() => ServeModes.Get({ MZINGA_MODE: "websocket" })).toThrow(
      /MZINGA_MODE="websocket" is not valid/,
    );
  });

  it("gives each mode only its surface (RT2)", () => {
    const surface = (mode: "backoffice" | "api" | "realtime") => [
      ServeModes.ServesAdmin(mode),
      ServeModes.ServesManagementApi(mode),
      ServeModes.ServesHttpApi(mode),
      ServeModes.ServesRealtime(mode),
    ];
    expect(surface("backoffice")).toEqual([true, true, true, false]);
    expect(surface("api")).toEqual([false, false, true, false]);
    expect(surface("realtime")).toEqual([false, false, false, true]);
  });
});

describe("RealtimeSettings", () => {
  it("has defaults", () => {
    expect(RealtimeSettings.Parse({})).toEqual({
      collections: [],
      defaultCollections: [],
      allowedOrigins: [],
      authRecheckSeconds: 60,
      warmupLimit: 1000,
      visibleCacheSize: 10000,
      readDelayMs: 2000,
      path: "/socket.io",
    });
  });

  it("reads lists and ignores invalid numbers", () => {
    const settings = RealtimeSettings.Parse({
      REALTIME_COLLECTIONS: "alerts, stories,",
      REALTIME_DEFAULT_COLLECTIONS: "alerts",
      REALTIME_ALLOWED_ORIGINS: "https://a.example.com",
      REALTIME_AUTH_RECHECK_SECONDS: "-5",
      REALTIME_WARMUP_LIMIT: "50",
    });
    expect(settings.collections).toEqual(["alerts", "stories"]);
    expect(settings.defaultCollections).toEqual(["alerts"]);
    expect(settings.allowedOrigins).toEqual(["https://a.example.com"]);
    expect(settings.authRecheckSeconds).toBe(60);
    expect(settings.warmupLimit).toBe(50);
  });

  it("accepts a read delay of 0 and ignores invalid ones", () => {
    expect(
      RealtimeSettings.Parse({ REALTIME_READ_DELAY_MS: "0" }).readDelayMs,
    ).toBe(0);
    expect(
      RealtimeSettings.Parse({ REALTIME_READ_DELAY_MS: "500" }).readDelayMs,
    ).toBe(500);
    expect(
      RealtimeSettings.Parse({ REALTIME_READ_DELAY_MS: "-1" }).readDelayMs,
    ).toBe(2000);
    expect(
      RealtimeSettings.Parse({ REALTIME_READ_DELAY_MS: "soon" }).readDelayMs,
    ).toBe(2000);
  });
});
