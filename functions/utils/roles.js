// Roles are ordered: each one can do everything the ones before it can.
// A user document with no role (or an unrecognised one) is treated as the
// lowest role, so a missing field can never grant admin access.
const ROLES = ["reader", "admin", "superadmin"];

const roleOf = (user) => (user && ROLES.includes(user.role) ? user.role : "reader");

const hasRole = (user, minimumRole) =>
  ROLES.indexOf(roleOf(user)) >= ROLES.indexOf(minimumRole);

module.exports = { ROLES, roleOf, hasRole };
