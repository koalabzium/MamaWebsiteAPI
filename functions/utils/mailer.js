const nodemailer = require("nodemailer");

// Mail goes out through a Gmail account using an App Password
// (GMAIL_USER / GMAIL_APP_PASSWORD, written into the env file by the deploy
// workflows). Without them, sending fails, except in the emulator or where
// MAIL_FALLBACK_TO_LOG=true (staging), where the message is logged instead
// so the flows can be tested before a mail account exists. Never set that
// flag in production: the log would contain reset links and passwords.

let transporter = null;

const getTransporter = () => {
  const user = process.env.GMAIL_USER;
  // Google shows App Passwords in groups of four with spaces; accept either.
  const pass = (process.env.GMAIL_APP_PASSWORD || "").replace(/\s+/g, "");
  if (!user || !pass) return null;
  if (!transporter) {
    transporter = nodemailer.createTransport({ service: "gmail", auth: { user, pass } });
  }
  return transporter;
};

const mayLogInsteadOfSending = () =>
  process.env.FUNCTIONS_EMULATOR === "true" || process.env.MAIL_FALLBACK_TO_LOG === "true";

const sendMail = async ({ to, subject, text }) => {
  const t = getTransporter();
  if (!t) {
    if (mayLogInsteadOfSending()) {
      console.log(`[mailer] Mail is not configured; not sending.\nTo: ${to}\nSubject: ${subject}\n\n${text}`);
      return;
    }
    throw new Error("Mail is not configured (GMAIL_USER / GMAIL_APP_PASSWORD missing)");
  }
  await t.sendMail({ from: `"Biblioteka Zosi" <${process.env.GMAIL_USER}>`, to, subject, text });
};

// The frontend uses a HashRouter, so app routes live after "#".
const frontendLink = (route) => {
  const base = (process.env.FRONTEND_URL || "http://localhost:3000").replace(/\/+$/, "");
  return `${base}/#${route}`;
};

const sendPasswordResetEmail = (to, token) =>
  sendMail({
    to,
    subject: "Biblioteka Zosi: ustawienie nowego hasła",
    text: [
      "Dzień dobry,",
      "",
      "ktoś (miejmy nadzieję, że Ty) poprosił o ustawienie nowego hasła do konta w Bibliotece Zosi.",
      "Aby ustawić nowe hasło, otwórz ten link w ciągu godziny:",
      "",
      frontendLink(`/reset-password/${token}`),
      "",
      "Jeśli to nie Ty, zignoruj tę wiadomość. Twoje hasło się nie zmieni.",
    ].join("\n"),
  });

const sendWelcomeEmail = (to, name, password) =>
  sendMail({
    to,
    subject: "Biblioteka Zosi: Twoje nowe konto",
    text: [
      "Dzień dobry,",
      "",
      "założyliśmy dla Ciebie konto w Bibliotece Zosi.",
      "",
      `Nazwa użytkownika: ${name}`,
      `Hasło: ${password}`,
      "",
      `Zaloguj się tutaj: ${frontendLink("/admin")}`,
      "",
      "Po zalogowaniu zmień hasło na własne w zakładce „Moje konto”.",
    ].join("\n"),
  });

// Sent to the previous address, so a hijacked session can't quietly move
// the account (and its password resets) to someone else's inbox.
const sendEmailChangedNotice = (to, name, newEmail) =>
  sendMail({
    to,
    subject: "Biblioteka Zosi: zmiana adresu e-mail",
    text: [
      "Dzień dobry,",
      "",
      `adres e-mail konta „${name}” w Bibliotece Zosi został zmieniony na ${newEmail}.`,
      "",
      "Jeśli to nie Ty, skontaktuj się z administratorką biblioteki.",
    ].join("\n"),
  });

module.exports = { sendPasswordResetEmail, sendWelcomeEmail, sendEmailChangedNotice };
