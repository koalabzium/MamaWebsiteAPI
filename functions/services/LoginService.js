const express = require("express");
const router = express.Router();
const bcrypt = require("bcrypt");
const db = require("../utils/db");
const { signToken } = require("../utils/AuthUtils");

router.post("", async (req, res) => {
  const { name, password } = req.body || {};

  // Firestore throws on where("name", "==", undefined), and bcrypt throws
  // on a non-string password, so reject those up front with a clear 400.
  if (typeof name !== "string" || !name || typeof password !== "string" || !password) {
    return res.status(400).json({ message: "Podaj nazwę użytkownika i hasło." });
  }

  const result = await db.collection("users").where("name", "==", name).get();
  const hash = result.docs.map((x) => x.data().password)[0];
  // Async compare: compareSync blocks the event loop for the whole hash.
  if (hash && (await bcrypt.compare(password, hash))) {
    res.json({
      signedToken: signToken({ userName: name }),
    });
  } else {
    res.sendStatus(403);
  }
});

module.exports = router;
