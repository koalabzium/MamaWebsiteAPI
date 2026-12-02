const express = require("express");
const router = express.Router();
const bcrypt = require("bcrypt");
const { verifyToken, requireAdmin, signToken } = require("../utils/AuthUtils");
const { generateId } = require("../utils/IdUtils");
const { roleOf } = require("../utils/roles");
const { passwordProblem, hashPassword } = require("../utils/passwords");
const { sendWelcomeEmail, sendEmailChangedNotice } = require("../utils/mailer");
const {
  users,
  normalizeEmail,
  isValidEmail,
  findUserByName,
  findUserByEmail,
  publicUser,
  currentSessionCutoff,
} = require("../utils/UserUtils");

router.get("/me", verifyToken, async (req, res) => {
  const doc = await users().doc(req.user.id).get();
  res.json(publicUser(doc));
});

// Change your own password. Logs out your other sessions and returns a
// fresh token for this one.
router.put("/me/password", verifyToken, async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (typeof currentPassword !== "string" || !currentPassword) {
    return res.status(400).json({ message: "Podaj obecne hasło." });
  }
  const problem = passwordProblem(newPassword);
  if (problem) return res.status(400).json({ message: problem });

  if (!req.user.password || !(await bcrypt.compare(currentPassword, req.user.password))) {
    return res.status(400).json({ message: "Obecne hasło jest nieprawidłowe." });
  }

  await users().doc(req.user.id).update({
    password: await hashPassword(newPassword),
    tokensValidAfter: currentSessionCutoff(),
  });
  res.json({ signedToken: signToken(req.user.id, req.user) });
});

// Change your own email. Needs the current password, since the email is
// where password reset links go.
router.put("/me/email", verifyToken, async (req, res) => {
  const { currentPassword, email: rawEmail } = req.body || {};
  const email = normalizeEmail(rawEmail);
  if (typeof currentPassword !== "string" || !currentPassword) {
    return res.status(400).json({ message: "Podaj obecne hasło." });
  }
  if (!isValidEmail(email)) {
    return res.status(400).json({ message: "Podaj poprawny adres e-mail." });
  }
  if (!req.user.password || !(await bcrypt.compare(currentPassword, req.user.password))) {
    return res.status(400).json({ message: "Obecne hasło jest nieprawidłowe." });
  }

  const oldEmail = req.user.email || null;
  if (email !== oldEmail) {
    const owner = await findUserByEmail(email);
    if (owner && owner.id !== req.user.id) {
      return res.status(409).json({ message: "Konto z tym adresem e-mail już istnieje." });
    }
    await users().doc(req.user.id).update({
      email,
      // A reset link already sent to the old address stops working.
      resetTokenHash: null,
      resetTokenExpiresAt: null,
    });
    if (oldEmail) {
      // Best effort: tells the owner of the old address, in case this
      // wasn't them.
      sendEmailChangedNotice(oldEmail, req.user.name, email).catch((err) =>
        console.error("Sending the email-changed notice failed", err)
      );
    }
  }
  res.json(publicUser(await users().doc(req.user.id).get()));
});

router.get("", requireAdmin, async (req, res) => {
  const result = await users().get();
  const list = result.docs.map(publicUser);
  list.sort((a, b) => (a.name || "").localeCompare(b.name || "", "pl"));
  res.json(list);
});

// Admins create accounts; there's no self sign-up yet. New accounts are
// readers. With sendEmail the login details are emailed to the new user;
// otherwise the admin (who typed or generated the password) passes them on.
router.post("", requireAdmin, async (req, res) => {
  const { name: rawName, email: rawEmail, password, sendEmail } = req.body || {};
  const name = typeof rawName === "string" ? rawName.trim() : "";
  const email = normalizeEmail(rawEmail);

  if (!name) {
    return res.status(400).json({ message: "Podaj nazwę użytkownika." });
  }
  // Login accepts a username or an email, so usernames can't look like one.
  if (name.includes("@")) {
    return res.status(400).json({ message: "Nazwa użytkownika nie może zawierać znaku @." });
  }
  if (!isValidEmail(email)) {
    return res.status(400).json({ message: "Podaj poprawny adres e-mail." });
  }
  const problem = passwordProblem(password);
  if (problem) return res.status(400).json({ message: problem });

  if (await findUserByName(name)) {
    return res.status(409).json({ message: "Użytkownik o tej nazwie już istnieje." });
  }
  if (await findUserByEmail(email)) {
    return res.status(409).json({ message: "Konto z tym adresem e-mail już istnieje." });
  }

  const id = generateId();
  await users().doc(id).set({
    id,
    name,
    email,
    password: await hashPassword(password),
    role: "reader",
    createdAt: new Date().toISOString(),
    createdBy: req.user.id,
  });
  const created = publicUser(await users().doc(id).get());

  let emailSent = false;
  if (sendEmail === true) {
    try {
      await sendWelcomeEmail(email, name, password);
      emailSent = true;
    } catch (err) {
      console.error("Sending the welcome email failed", err);
    }
  }

  res.status(201).json({ user: created, emailSent });
});

const ASSIGNABLE_ROLES = ["reader", "admin"];

// Admins can promote a reader to admin; only the superadmin can take admin
// away. Superadmins can't be changed here at all (only in the Firestore
// console), which also stops the superadmin from demoting themselves.
router.post("/:id/role", requireAdmin, async (req, res) => {
  const { role } = req.body || {};
  if (!ASSIGNABLE_ROLES.includes(role)) {
    return res.status(400).json({ message: "Nieprawidłowa rola." });
  }

  const doc = await users().doc(req.params.id).get();
  if (!doc.exists) {
    return res.status(404).json({ message: "Nie znaleziono użytkownika." });
  }
  const currentRole = roleOf(doc.data());
  if (currentRole === "superadmin") {
    return res.status(403).json({ message: "Nie można zmienić roli superadministratora." });
  }
  if (currentRole === "admin" && role === "reader" && roleOf(req.user) !== "superadmin") {
    return res.status(403).json({ message: "Tylko superadministrator może odebrać uprawnienia admina." });
  }

  if (currentRole !== role) {
    await users().doc(doc.id).update({ role });
  }
  res.json(publicUser(await users().doc(doc.id).get()));
});

module.exports = router;
