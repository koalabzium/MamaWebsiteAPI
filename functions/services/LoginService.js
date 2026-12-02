const express = require("express");
const router = express.Router();
const bcrypt = require("bcrypt");
const { signToken } = require("../utils/AuthUtils");
const { findUserByName, findUserByEmail, publicUser } = require("../utils/UserUtils");

// `name` accepts either the username or the email address. Usernames can't
// contain "@" (see UsersService), so the two never collide.
router.post("", async (req, res) => {
  const { name, password } = req.body || {};

  // Firestore throws on where("name", "==", undefined), and bcrypt throws
  // on a non-string password, so reject those up front with a clear 400.
  if (typeof name !== "string" || !name.trim() || typeof password !== "string" || !password) {
    return res.status(400).json({ message: "Podaj nazwę użytkownika lub e-mail i hasło." });
  }

  const login = name.trim();
  const doc =
    (await findUserByName(login)) || (login.includes("@") ? await findUserByEmail(login) : null);
  const hash = doc && doc.data().password;
  // Async compare: compareSync blocks the event loop for the whole hash.
  if (hash && (await bcrypt.compare(password, hash))) {
    res.json({
      signedToken: signToken(doc.id, doc.data()),
      user: publicUser(doc),
    });
  } else {
    res.sendStatus(403);
  }
});

module.exports = router;
