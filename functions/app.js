// The Express app, separate from index.js so tests can mount it with
// supertest without going through firebase-functions. Requires
// firebase-admin's initializeApp() to have run first (utils/db.js grabs the
// Firestore handle at require time); index.js takes care of that.
const express = require("express");
const cors = require("cors");
const morgan = require("morgan");

const app = express();
app.use(express.json());
app.use(cors({ origin: true }));
app.use(morgan("common"));

app.get("/", async (req, res) => {
  res.json({
    kocham: "Damsa",
    boJest: "super",
  });
});

app.use("/books", require("./services/BooksService"));
app.use("/categories", require("./services/CategoriesService"));
app.use("/places", require("./services/PlacesService"));
app.use("/readers", require("./services/ReadersService"));
app.use("/borrowings", require("./services/BorrowingsService"));
app.use("/login", require("./services/LoginService"));
app.use("/password-reset", require("./services/PasswordResetService"));
app.use("/users", require("./services/UsersService"));

// Last-resort handler for anything a route didn't catch itself. Express 5
// forwards rejected promises from async handlers here; on Express 4 they
// were unhandled and the request hung until the function timed out.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return;
  // body-parser errors (malformed JSON etc.) carry their own 4xx status.
  const status = err.status >= 400 && err.status < 500 ? err.status : 500;
  res.status(status).json({ error: status === 500 ? "Internal error" : err.message });
});

module.exports = app;
