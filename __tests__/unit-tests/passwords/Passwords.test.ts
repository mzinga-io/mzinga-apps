import {
  AskNewPassword,
  ForgetMustChange,
  ForgetMustChangeAfterReset,
  SaveNewPassword,
} from "../../../src/passwords/NewPassword";
import {
  DescribeRules,
  PASSWORD_PARTS,
  PasswordProblem,
} from "../../../src/passwords/PasswordModel";
import {
  RandomPassword,
  RefuseWeakPassword,
  RulesFrom,
} from "../../../src/passwords/PasswordRules";

const DEFAULT = {
  minLength: 12,
  require: ["uppercase", "lowercase", "number"],
};
const GOOD = "Correct4Horses";

describe("the rules", () => {
  it.each([
    [{}, DEFAULT],
    [
      { PASSWORD_MIN_LENGTH: "16", PASSWORD_REQUIRE: "symbol, Number" },
      { minLength: 16, require: ["number", "symbol"] },
    ],
    [{ PASSWORD_REQUIRE: "none" }, { minLength: 12, require: [] }],
    // Never weaker by mistake.
    [{ PASSWORD_MIN_LENGTH: "3" }, { ...DEFAULT, minLength: 8 }],
    [{ PASSWORD_MIN_LENGTH: "1000" }, { ...DEFAULT, minLength: 64 }],
    [{ PASSWORD_MIN_LENGTH: "many", PASSWORD_REQUIRE: "digits" }, DEFAULT],
    [{ PASSWORD_MIN_LENGTH: "-1", PASSWORD_REQUIRE: "none,number" }, DEFAULT],
    [{ PASSWORD_MIN_LENGTH: "", PASSWORD_REQUIRE: "" }, DEFAULT],
  ])("come from %j", (env, rules) => {
    expect(RulesFrom(env)).toEqual(rules);
  });

  it("say what is missing", () => {
    const rules = RulesFrom({});
    expect(PasswordProblem(GOOD, rules)).toBeNull();
    expect(PasswordProblem("Über4Straßen", rules)).toBeNull();
    expect(PasswordProblem("abc", rules)).toBe(
      "Still needs 12+ characters, A-Z, 0-9.",
    );
    expect(PasswordProblem("😀😀😀😀😀😀aA1", rules)).toContain(
      "12+ characters",
    );
    expect(PasswordProblem({ $ne: "" }, rules)).toBe(
      "The password must be text.",
    );
    expect(
      PasswordProblem("a b", { minLength: 1, require: ["symbol"] }),
    ).toContain("a symbol");
    expect(DescribeRules(rules)).toBe(
      "At least 12 characters, with an uppercase letter, a lowercase letter and a number.",
    );
    expect(DescribeRules({ minLength: 8, require: [] })).toBe(
      "At least 8 characters.",
    );
  });

  it("are kept by a password that Mzinga makes", () => {
    expect(
      PasswordProblem(RandomPassword(), {
        minLength: 64,
        require: [...PASSWORD_PARTS],
      }),
    ).toBeNull();
    expect(RandomPassword()).not.toBe(RandomPassword());
  });
});

describe("setting a password", () => {
  const set = (operation: string, data: object, payloadAPI = "REST") => {
    try {
      return RefuseWeakPassword({ data, operation, req: { payloadAPI } });
    } catch (error) {
      return (error as any).data[0];
    }
  };

  it.each(["create", "update"])("refuses a weak one on %s", (operation) => {
    expect(set(operation, { password: "short" })).toMatchObject({
      field: "password",
      message: expect.stringContaining("12+ characters"),
    });
    expect(set(operation, { password: 123456789012 })).toMatchObject({
      field: "password",
    });
    expect(set(operation, { password: "short" }, "GraphQL")).toMatchObject({
      field: "password",
    });
    const data = { password: GOOD };
    expect(set(operation, data)).toBe(data);
  });

  it("leaves other changes and Mzinga's own accounts alone", () => {
    const data = { firstName: "New", password: "" };
    expect(set("update", data)).toBe(data);
    const own = { password: "no-digits-by-chance" };
    expect(set("create", own, "local")).toBe(own);
  });
});

describe("a password for one login", () => {
  const OLD = "Temporary4You";
  const user = { id: "u1", email: "one@example.com", mustChangePassword: true };
  const args = (body: object, who: object = user, context: object = {}) => {
    const update = jest.fn().mockResolvedValue({});
    return {
      update,
      hook: { req: { body, payload: { update } }, user: who, context },
    };
  };
  const refusal = (body: object) => {
    try {
      AskNewPassword(args(body).hook);
    } catch (error) {
      const { message, status, data } = error as any;
      return { message, status, data };
    }
    return null;
  };

  it("asks for a new one, with the rules", () => {
    expect(refusal({ password: OLD })).toEqual({
      message: expect.stringContaining("Choose a new password"),
      status: 401,
      data: { newPassword: { rules: DEFAULT } },
    });
  });

  it("refuses the same one, a weak one and what isn't text", () => {
    for (const newPassword of [OLD, "short", { $ne: "" }, "", null]) {
      expect(refusal({ password: OLD, newPassword })).toMatchObject({
        status: 401,
        data: { newPassword: { rules: DEFAULT } },
      });
    }
    // GraphQL has no password in the body: it can't be compared.
    expect(refusal({ query: "…", newPassword: GOOD })).not.toBeNull();
  });

  it("saves the new one and clears the setting", async () => {
    const { hook, update } = args({ password: OLD, newPassword: GOOD });
    expect(AskNewPassword(hook)).toBe(user);
    expect(update).not.toHaveBeenCalled();
    expect(await SaveNewPassword(hook)).toEqual({
      ...user,
      mustChangePassword: false,
    });
    expect(update.mock.calls[0][0]).toMatchObject({
      collection: "users",
      id: "u1",
      data: { mustChangePassword: false, password: GOOD },
    });
  });

  it("changes nothing for everybody else", async () => {
    // Nobody can set another password by adding it to a login.
    const other = { ...user, mustChangePassword: false };
    const { hook, update } = args({ password: OLD, newPassword: GOOD }, other);
    expect(AskNewPassword(hook)).toBe(other);
    expect(await SaveNewPassword(hook)).toBe(other);
    expect(update).not.toHaveBeenCalled();
  });

  it("isn't asked for when a logged-in person types the password again", () => {
    const { hook } = args({ password: OLD }, user, {
      mzingaPasswordCheck: true,
    });
    expect(AskNewPassword(hook)).toBe(user);
  });

  it("is over when the person sets the own password", () => {
    const own = {
      data: { password: GOOD },
      originalDoc: { id: "u1" },
      req: { user: { id: "u1", collection: "users" } },
      value: true,
    };
    expect(ForgetMustChange(own)).toBe(false);
    const admin = { user: { id: "boss", collection: "users" } };
    expect(ForgetMustChange({ ...own, req: admin })).toBe(true);
    // The ID of an API client could be the same.
    const client = { user: { id: "u1", collection: "api-clients" } };
    expect(ForgetMustChange({ ...own, req: client })).toBe(true);
    expect(ForgetMustChange({ ...own, data: {} })).toBe(true);
  });

  it("is over after a reset by email", async () => {
    const updateOne = jest.fn();
    const req = { payload: { db: { updateOne } } };
    await ForgetMustChangeAfterReset({ event: "login", req, user });
    expect(updateOne).not.toHaveBeenCalled();
    await ForgetMustChangeAfterReset({ event: "passwordReset", req, user });
    expect(updateOne.mock.calls[0][0]).toMatchObject({
      id: "u1",
      data: { mustChangePassword: false },
    });
  });
});
