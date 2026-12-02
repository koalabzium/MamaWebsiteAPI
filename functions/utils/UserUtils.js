const db = require("./db");
const { roleOf } = require("./roles");

const users = () => db.collection("users");

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Emails are stored and matched lower-cased so login and password reset
// don't depend on how someone capitalised their address.
const normalizeEmail = (email) =>
  typeof email === "string" ? email.trim().toLowerCase() : "";

const isValidEmail = (email) => EMAIL_PATTERN.test(email);

const findOneWhere = async (field, value) => {
  const result = await users().where(field, "==", value).get();
  return result.docs[0] || null;
};

const findUserByName = (name) => findOneWhere("name", name);
const findUserByEmail = (email) => findOneWhere("email", normalizeEmail(email));

// What the API is allowed to reveal about a user: never the password hash,
// reset token or other internal fields.
const publicUser = (doc) => {
  const data = doc.data();
  return {
    id: doc.id,
    name: data.name,
    email: data.email || null,
    role: roleOf(data),
  };
};

// Sessions issued before this moment stop working (see AuthUtils). Rounded
// down to the second because a JWT's `iat` only has second precision, so a
// token signed right after this call still counts as newer.
const currentSessionCutoff = () => Math.floor(Date.now() / 1000) * 1000;

module.exports = {
  users,
  normalizeEmail,
  isValidEmail,
  findUserByName,
  findUserByEmail,
  publicUser,
  currentSessionCutoff,
};
