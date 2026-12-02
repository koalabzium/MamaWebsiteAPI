const express = require("express");
const router = express.Router();
const crypto = require("crypto");
const { sendPasswordResetEmail } = require("../utils/mailer");
const { passwordProblem, hashPassword } = require("../utils/passwords");
const {
  users,
  normalizeEmail,
  isValidEmail,
  findUserByEmail,
  currentSessionCutoff,
} = require("../utils/UserUtils");

const TOKEN_LIFETIME_MS = 60 * 60 * 1000;
// Ignore repeat requests for the same account within this window, so the
// form can't be used to flood someone's inbox.
const RESEND_COOLDOWN_MS = 60 * 1000;

// Only a hash of the token is stored, so someone who can read the database
// still can't use a pending reset link.
const hashToken = (token) => crypto.createHash("sha256").update(token).digest("hex");

const GENERIC_RESPONSE = {
  message:
    "Jeśli konto z tym adresem istnieje, wysłaliśmy na niego link do ustawienia nowego hasła.",
};

// Answers the same way whether or not the email belongs to an account, so
// the form can't be used to find out who has one.
router.post("/request", async (req, res) => {
  const email = normalizeEmail((req.body || {}).email);
  if (!isValidEmail(email)) {
    return res.status(400).json({ message: "Podaj poprawny adres e-mail." });
  }

  const doc = await findUserByEmail(email);
  const now = Date.now();
  if (doc && !(doc.data().resetRequestedAt > now - RESEND_COOLDOWN_MS)) {
    const token = crypto.randomBytes(32).toString("hex");
    await users().doc(doc.id).update({
      resetTokenHash: hashToken(token),
      resetTokenExpiresAt: now + TOKEN_LIFETIME_MS,
      resetRequestedAt: now,
    });
    try {
      await sendPasswordResetEmail(email, token);
    } catch (err) {
      // Still answer generically: an error here would reveal that the
      // account exists.
      console.error("Sending the password reset email failed", err);
    }
  }

  res.json(GENERIC_RESPONSE);
});

router.post("/confirm", async (req, res) => {
  const { token, password } = req.body || {};
  if (typeof token !== "string" || !token) {
    return res.status(400).json({ message: "Link jest nieprawidłowy lub wygasł." });
  }
  const problem = passwordProblem(password);
  if (problem) return res.status(400).json({ message: problem });

  const result = await users().where("resetTokenHash", "==", hashToken(token)).get();
  const doc = result.docs[0];
  if (!doc || !(doc.data().resetTokenExpiresAt > Date.now())) {
    return res.status(400).json({ message: "Link jest nieprawidłowy lub wygasł." });
  }

  await users().doc(doc.id).update({
    password: await hashPassword(password),
    // Single use: the link stops working once it has been used.
    resetTokenHash: null,
    resetTokenExpiresAt: null,
    // Log out every existing session, in case the old password leaked.
    tokensValidAfter: currentSessionCutoff(),
  });

  res.json({ message: "Hasło zostało zmienione. Możesz się teraz zalogować." });
});

module.exports = router;
