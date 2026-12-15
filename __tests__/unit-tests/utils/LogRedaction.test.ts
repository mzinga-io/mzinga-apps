import { describe, expect, it } from "@jest/globals";
import { RedactUrlCredentials, SafeUrl } from "../../../src/utils/LogRedaction";

describe("LogRedaction", () => {
  describe("RedactUrlCredentials", () => {
    it("masks the password and keeps the user, host, port and vhost", () => {
      expect(
        RedactUrlCredentials("amqp://mzinga:s3cr3t@rabbitmq:5672/tenant"),
      ).toBe("amqp://mzinga:***@rabbitmq:5672/tenant");
    });

    it("drops the query string and fragment", () => {
      const out = RedactUrlCredentials(
        "amqps://u:p@broker.example.com/vh?password=s3cr3t#frag",
      );
      expect(out).toBe("amqps://u:***@broker.example.com/vh");
      expect(out).not.toContain("s3cr3t");
    });

    it("leaves URLs without credentials unchanged", () => {
      expect(RedactUrlCredentials("amqp://localhost:5672")).toBe(
        "amqp://localhost:5672",
      );
      expect(RedactUrlCredentials("amqp://guest@localhost/")).toBe(
        "amqp://guest@localhost/",
      );
    });

    it("never echoes an unparseable value", () => {
      expect(RedactUrlCredentials("user:s3cr3t not a url")).toBe(
        "<invalid url>",
      );
      // No "//": URL() reads "user:" as the scheme and the rest as the path.
      expect(RedactUrlCredentials("user:s3cr3t@rabbitmq:5672")).toBe(
        "<invalid url>",
      );
    });
  });

  describe("SafeUrl", () => {
    it("keeps scheme, host and path only", () => {
      expect(
        SafeUrl("https://u:s3cr3t@hooks.example.com/in/path?token=s3cr3t#x"),
      ).toBe("https://hooks.example.com/in/path");
    });

    it("never echoes an unparseable value", () => {
      expect(SafeUrl("token=s3cr3t")).toBe("<invalid url>");
      expect(SafeUrl("user:s3cr3t@hooks.example.com")).toBe("<invalid url>");
    });
  });
});
