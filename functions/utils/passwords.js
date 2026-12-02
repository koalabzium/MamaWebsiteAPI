const bcrypt = require("bcrypt");

const MIN_PASSWORD_LENGTH = 8;
const BCRYPT_ROUNDS = 10;

// Returns an error message (Polish, shown to the user) or null if valid.
const passwordProblem = (password) => {
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
    return `Hasło musi mieć co najmniej ${MIN_PASSWORD_LENGTH} znaków.`;
  }
  return null;
};

const hashPassword = (password) => bcrypt.hash(password, BCRYPT_ROUNDS);

module.exports = { MIN_PASSWORD_LENGTH, passwordProblem, hashPassword };
