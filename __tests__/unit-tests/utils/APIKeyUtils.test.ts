import { APIKeyUtils } from "../../../src/utils/APIKeyUtils";

describe("utils", () => {
  describe("APIKeyUtils.RequireEnabledAPIKey", () => {
    const run = (user: any) => {
      const req = { user };
      const next = jest.fn();
      APIKeyUtils.RequireEnabledAPIKey(req, {}, next);
      expect(next).toHaveBeenCalledTimes(1);
      return req.user;
    };

    it("keeps a user authenticated with an enabled API key", () => {
      const user = { id: "1", _strategy: "api-key", enableAPIKey: true };
      expect(run(user)).toBe(user);
    });
    it.each([false, null, undefined])(
      "drops a user authenticated with an API key when enableAPIKey is %s",
      (enableAPIKey) => {
        expect(run({ id: "1", _strategy: "api-key", enableAPIKey })).toBeNull();
      },
    );
    it("ignores users authenticated another way", () => {
      const user = { id: "1", _strategy: "local-jwt", enableAPIKey: false };
      expect(run(user)).toBe(user);
    });
    it("passes anonymous requests through", () => {
      expect(run(undefined)).toBeUndefined();
    });
  });
});
