import sgMail from "@sendgrid/mail";
import nodemailerSendgrid from "@newesissrl/nodemailer-sendgrid";
import nodemailer from "nodemailer";

// The transport calls the CommonJS @sendgrid/mail module directly.
jest.mock("@sendgrid/mail", () => ({
  setApiKey: jest.fn(),
  send: jest.fn((_msg, callback) => callback(null, [{ statusCode: 202 }])),
}));

// server.ts hands this transport to Mzinga, which builds it with nodemailer.
describe("SendGrid email transport", () => {
  it("turns a nodemailer message into a SendGrid request", async () => {
    const transport = nodemailer.createTransport(
      nodemailerSendgrid({ apiKey: "test-key" }),
    );
    expect(sgMail.setApiKey).toHaveBeenCalledWith("test-key");

    await transport.sendMail({
      from: '"Mzinga" <admin@example.com>',
      to: "user@example.com",
      cc: ["one@example.com", "two@example.com"],
      subject: "Hello",
      text: "Plain body",
      html: "<p>HTML body</p>",
      attachments: [{ filename: "a.txt", content: "attached" }],
    });

    expect(sgMail.send).toHaveBeenCalledTimes(1);
    const msg = (sgMail.send as jest.Mock).mock.calls[0][0];
    expect(msg.from).toEqual({ name: "Mzinga", email: "admin@example.com" });
    expect(msg.to).toEqual([{ name: "", email: "user@example.com" }]);
    expect(msg.cc.map((c) => c.email)).toEqual([
      "one@example.com",
      "two@example.com",
    ]);
    expect(msg.subject).toBe("Hello");
    expect(msg.text).toBe("Plain body");
    expect(msg.html).toBe("<p>HTML body</p>");
    expect(msg.attachments).toHaveLength(1);
    expect(msg.attachments[0]).toMatchObject({
      filename: "a.txt",
      disposition: "attachment",
    });
  });
});
