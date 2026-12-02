const jwt = require("jsonwebtoken");
const db = require("./db");
const { hasRole, roleOf } = require("./roles");

// functions.config() is permanently gone (the Runtime Configurator API it
// depended on was shut down), so the secret comes from the environment
// instead: functions/.env's JWT_SECRET, loaded locally via dotenv
// (index.js) and auto-injected by Firebase's deploy pipeline in production.
const getSecret = () => {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error("Missing JWT_SECRET environment variable");
  }
  return secret;
};

// Tokens used to be issued without an expiry, so a leaked one worked
// forever. Signing now sets `exp`, and verifying also enforces maxAge against
// `iat` (which jsonwebtoken always sets), so tokens issued before this change
// stop working once they're older than the same limit.
const TOKEN_LIFETIME = "30d";
const ALGORITHM = "HS256";

// Checks the token and loads the user it belongs to into req.user.
//
// The token only identifies the user (`sub` = users doc id). Permissions
// come from the user document on every request, not from the token, so
// demoting an admin takes effect immediately instead of when their 30-day
// token runs out. Tokens from before roles existed carry no `sub` and are
// rejected, which just means logging in again.
// Not logged in (no token, bad/expired/revoked token, unknown user) is 401;
// logged in but without the needed role is 403 (requireRole). The frontend
// logs the user out on 401 only, so keep the two apart.
const verifyToken = async (req, res, next) => {
  const authHeader = req.headers["authorization"];
  if (typeof authHeader !== "string") return res.sendStatus(401);
  const token = authHeader.split(" ")[1];
  const secret = getSecret();

  let payload;
  try {
    payload = jwt.verify(token, secret, { algorithms: [ALGORITHM], maxAge: TOKEN_LIFETIME });
  } catch {
    return res.sendStatus(401);
  }
  if (typeof payload.sub !== "string" || !payload.sub) return res.sendStatus(401);

  const doc = await db.collection("users").doc(payload.sub).get();
  if (!doc.exists) return res.sendStatus(401);
  const user = { id: doc.id, ...doc.data() };

  // Set when the password changes, to log out every older session.
  if (user.tokensValidAfter && payload.iat * 1000 < user.tokensValidAfter) {
    return res.sendStatus(401);
  }

  req.authData = payload;
  req.user = user;
  next();
};

// Route middleware: a valid token for a user with at least `minimumRole`.
// Express accepts an array of handlers wherever it accepts one.
const requireRole = (minimumRole) => [
  verifyToken,
  (req, res, next) => (hasRole(req.user, minimumRole) ? next() : res.sendStatus(403)),
];

const requireAdmin = requireRole("admin");

// `role` in the token is only a hint for the frontend (which screens to
// show); the backend never trusts it, see verifyToken.
const signToken = (userId, user) => {
  return jwt.sign({ sub: userId, role: roleOf(user) }, getSecret(), {
    algorithm: ALGORITHM,
    expiresIn: TOKEN_LIFETIME,
  });
};

module.exports = {
  verifyToken,
  requireRole,
  requireAdmin,
  signToken,
};
