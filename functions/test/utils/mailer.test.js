const mockSendMail = jest.fn().mockResolvedValue({});
jest.mock("nodemailer", () => ({ createTransport: jest.fn(() => ({ sendMail: mockSendMail })) }));
const nodemailer = require("nodemailer");

const ENV_KEYS = ["GMAIL_USER", "GMAIL_APP_PASSWORD", "FUNCTIONS_EMULATOR", "MAIL_FALLBACK_TO_LOG", "FRONTEND_URL"];

const loadMailer = (env) => {
  ENV_KEYS.forEach((k) => delete process.env[k]);
  Object.assign(process.env, env);
  // The mailer reads the env on every send, so one instance serves all tests.
  return require("../../utils/mailer");
};

afterAll(() => ENV_KEYS.forEach((k) => delete process.env[k]));
beforeEach(() => {
  mockSendMail.mockClear();
  nodemailer.createTransport.mockClear();
});

test("sends through Gmail, strips spaces from the app password, links via the hash route", async () => {
  const mailer = loadMailer({
    GMAIL_USER: "lib@gmail.com",
    GMAIL_APP_PASSWORD: "abcd efgh ijkl mnop",
    FRONTEND_URL: "https://example.org/app/",
  });
  await mailer.sendPasswordResetEmail("zosia@example.com", "tok123");
  expect(nodemailer.createTransport).toHaveBeenCalledWith({
    service: "gmail",
    auth: { user: "lib@gmail.com", pass: "abcdefghijklmnop" },
  });
  const message = mockSendMail.mock.calls[0][0];
  expect(message.to).toBe("zosia@example.com");
  expect(message.text).toContain("https://example.org/app/#/reset-password/tok123");
});

test("throws when not configured in production", async () => {
  const mailer = loadMailer({});
  await expect(mailer.sendWelcomeEmail("a@b.co", "a", "pw")).rejects.toThrow(/not configured/);
});

test("logs instead of sending when not configured on staging or in the emulator", async () => {
  const log = jest.spyOn(console, "log").mockImplementation(() => {});
  for (const env of [{ MAIL_FALLBACK_TO_LOG: "true" }, { FUNCTIONS_EMULATOR: "true" }]) {
    const mailer = loadMailer(env);
    await expect(mailer.sendWelcomeEmail("a@b.co", "a", "pw")).resolves.toBeUndefined();
  }
  expect(log).toHaveBeenCalledTimes(2);
  expect(mockSendMail).not.toHaveBeenCalled();
});
