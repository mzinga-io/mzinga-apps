import { ANONYMOUS, Credentials } from "../../../src/realtime/Credentials";

describe("Credentials.FromHandshake", () => {
  const allowed = ["https://site.example.com"];

  it("is anonymous without a credential", () => {
    expect(Credentials.FromHandshake({ auth: {}, headers: {} }, allowed)).toBe(
      ANONYMOUS,
    );
  });

  it("uses auth.token first, then the Authorization header", () => {
    const fromAuth = Credentials.FromHandshake(
      {
        auth: { token: "JWT abc" },
        headers: { authorization: "api-clients API-Key k" },
      },
      allowed,
    );
    expect(fromAuth.headers).toEqual({ authorization: "JWT abc" });
    const fromHeader = Credentials.FromHandshake(
      { headers: { authorization: "api-clients API-Key k" } },
      allowed,
    );
    expect(fromHeader.headers).toEqual({
      authorization: "api-clients API-Key k",
    });
    expect(fromHeader.anonymous).toBe(false);
  });

  it("never puts the credential in the audience key", () => {
    const audience = Credentials.FromHandshake(
      { auth: { token: "JWT secret-token" } },
      allowed,
    );
    expect(audience.key).not.toContain("secret");
    expect(audience.key).toBe(
      Credentials.FromHandshake(
        { auth: { token: "JWT secret-token" } },
        allowed,
      ).key,
    );
    expect(audience.key).not.toBe(
      Credentials.FromHandshake({ auth: { token: "JWT other" } }, allowed).key,
    );
  });

  it("uses cookies only from an allowed origin", () => {
    const cookie = "payload-token=abc";
    expect(
      Credentials.FromHandshake(
        { headers: { cookie, origin: "https://evil.example.com" } },
        allowed,
      ),
    ).toBe(ANONYMOUS);
    expect(Credentials.FromHandshake({ headers: { cookie } }, allowed)).toBe(
      ANONYMOUS,
    );
    expect(
      Credentials.FromHandshake(
        { headers: { cookie, origin: allowed[0] } },
        [],
      ),
    ).toBe(ANONYMOUS);
    const ok = Credentials.FromHandshake(
      { headers: { cookie, origin: allowed[0] } },
      allowed,
    );
    expect(ok.headers).toEqual({ cookie, origin: allowed[0] });
  });

  it("ignores empty and non-string tokens", () => {
    expect(Credentials.FromHandshake({ auth: { token: "  " } }, allowed)).toBe(
      ANONYMOUS,
    );
    expect(Credentials.FromHandshake({ auth: { token: 42 } }, allowed)).toBe(
      ANONYMOUS,
    );
  });
});
