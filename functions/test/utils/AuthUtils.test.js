const express = require("express");
const request = require("supertest");
const jwt = require("jsonwebtoken");
const fakeDb = require("../helpers/fakeFirestore");
const { verifyToken, requireRole, signToken } = require("../../utils/AuthUtils");

const buildApp = () => {
  const app = express();
  app.get("/protected", verifyToken, (req, res) => {
    res.json({ authData: req.authData, userId: req.user.id });
  });
  app.get("/admin-only", requireRole("admin"), (req, res) => res.json({ ok: true }));
  app.get("/superadmin-only", requireRole("superadmin"), (req, res) => res.json({ ok: true }));
  return app;
};

const seedUser = (id, data = {}) => fakeDb.__seed("users", id, { name: id, ...data });
const bearer = (token) => `Bearer ${token}`;

describe("AuthUtils", () => {
  // Seeded so the rejection tests below fail for the reason they name, not
  // because the user is missing.
  beforeEach(() => seedUser("damian", { role: "admin" }));

  test("signToken produces a token verifyToken accepts", async () => {
    seedUser("damian", { role: "admin" });
    const token = signToken("damian", { role: "admin" });

    const res = await request(buildApp()).get("/protected").set("Authorization", bearer(token));

    expect(res.status).toBe(200);
    expect(res.body.userId).toBe("damian");
    expect(res.body.authData).toMatchObject({ sub: "damian", role: "admin" });
  });

  test("verifyToken rejects a pre-roles token that only carries userName", async () => {
    seedUser("damian", { role: "admin" });
    const legacy = jwt.sign({ userName: "damian" }, "test-secret");

    const res = await request(buildApp()).get("/protected").set("Authorization", bearer(legacy));

    expect(res.status).toBe(403);
  });

  test("verifyToken rejects a token for a user that no longer exists", async () => {
    const res = await request(buildApp())
      .get("/protected")
      .set("Authorization", bearer(signToken("gone", {})));

    expect(res.status).toBe(403);
  });

  test("verifyToken rejects tokens issued before tokensValidAfter", async () => {
    const issued = Math.floor(Date.now() / 1000) - 60;
    seedUser("damian", { tokensValidAfter: Date.now() });
    const old = jwt.sign({ sub: "damian", iat: issued }, "test-secret");

    const res = await request(buildApp()).get("/protected").set("Authorization", bearer(old));

    expect(res.status).toBe(403);
  });

  describe("requireRole", () => {
    test.each([
      ["reader", "/admin-only", 403],
      [undefined, "/admin-only", 403],
      ["something-made-up", "/admin-only", 403],
      ["admin", "/admin-only", 200],
      ["superadmin", "/admin-only", 200],
      ["admin", "/superadmin-only", 403],
      ["superadmin", "/superadmin-only", 200],
    ])("role %p on %s -> %i", async (role, path, status) => {
      seedUser("u", role === undefined ? {} : { role });
      const res = await request(buildApp()).get(path).set("Authorization", bearer(signToken("u", {})));
      expect(res.status).toBe(status);
    });

    test("uses the role in the database, not the one in the token", async () => {
      seedUser("u", { role: "reader" });
      const forged = signToken("u", { role: "superadmin" });
      const res = await request(buildApp()).get("/admin-only").set("Authorization", bearer(forged));
      expect(res.status).toBe(403);
    });
  });

  test("verifyToken rejects a missing Authorization header", async () => {
    const res = await request(buildApp()).get("/protected");
    expect(res.status).toBe(403);
  });

  test("verifyToken rejects an invalid token", async () => {
    const res = await request(buildApp())
      .get("/protected")
      .set("Authorization", "Bearer not-a-real-token");
    expect(res.status).toBe(403);
  });

  test("verifyToken rejects a token signed with a different secret", async () => {
    const wrongToken = jwt.sign({ sub: "damian" }, "wrong-secret");

    const res = await request(buildApp())
      .get("/protected")
      .set("Authorization", `Bearer ${wrongToken}`);

    expect(res.status).toBe(403);
  });

  test("signToken sets an expiry", () => {
    const { iat, exp } = jwt.decode(signToken("damian", {}));
    expect(exp - iat).toBe(30 * 24 * 60 * 60);
  });

  test("verifyToken rejects an expired token", async () => {
    const expired = jwt.sign({ sub: "damian" }, "test-secret", { expiresIn: -10 });

    const res = await request(buildApp())
      .get("/protected")
      .set("Authorization", `Bearer ${expired}`);

    expect(res.status).toBe(403);
  });

  test("verifyToken rejects an old token issued without an expiry", async () => {
    const issuedLongAgo = Math.floor(Date.now() / 1000) - 31 * 24 * 60 * 60;
    const legacy = jwt.sign({ sub: "damian", iat: issuedLongAgo }, "test-secret");

    const res = await request(buildApp())
      .get("/protected")
      .set("Authorization", `Bearer ${legacy}`);

    expect(res.status).toBe(403);
  });

  test("verifyToken rejects an unsigned (alg: none) token", async () => {
    const unsigned = jwt.sign({ sub: "damian" }, null, { algorithm: "none" });

    const res = await request(buildApp())
      .get("/protected")
      .set("Authorization", `Bearer ${unsigned}`);

    expect(res.status).toBe(403);
  });
});
