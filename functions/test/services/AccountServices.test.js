const request = require("supertest");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const fakeDb = require("../helpers/fakeFirestore");

jest.mock("../../utils/mailer", () => ({
  sendPasswordResetEmail: jest.fn().mockResolvedValue(undefined),
  sendWelcomeEmail: jest.fn().mockResolvedValue(undefined),
  sendEmailChangedNotice: jest.fn().mockResolvedValue(undefined),
}));
const mailer = require("../../utils/mailer");
const app = require("../../app");
const { signToken } = require("../../utils/AuthUtils");

const HASH = bcrypt.hashSync("old-password", 4);
const seedUser = (id, data = {}) =>
  fakeDb.__seed("users", id, { name: id, password: HASH, ...data });
const authFor = (id) => `Bearer ${signToken(id, {})}`;
const userDoc = async (id) => (await fakeDb.collection("users").doc(id).get()).data();

beforeEach(() => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  mailer.sendPasswordResetEmail.mockClear();
  mailer.sendWelcomeEmail.mockClear();
  mailer.sendEmailChangedNotice.mockClear();
});

describe("POST /login", () => {
  beforeEach(() => seedUser("u1", { name: "zosia", email: "zosia@example.com", role: "admin" }));

  test("accepts the username", async () => {
    const res = await request(app).post("/login").send({ name: "zosia", password: "old-password" });
    expect(res.status).toBe(200);
    expect(jwt.decode(res.body.signedToken)).toMatchObject({ sub: "u1", role: "admin" });
    expect(res.body.user).toEqual({ id: "u1", name: "zosia", email: "zosia@example.com", role: "admin" });
  });

  test("accepts the email, case-insensitively", async () => {
    const res = await request(app)
      .post("/login")
      .send({ name: " Zosia@Example.com ", password: "old-password" });
    expect(res.status).toBe(200);
  });

  test("rejects a wrong password given the email", async () => {
    const res = await request(app).post("/login").send({ name: "zosia@example.com", password: "nope" });
    expect(res.status).toBe(403);
  });
});

describe("password reset", () => {
  const requestReset = (email) => request(app).post("/password-reset/request").send({ email });
  const lastToken = () => mailer.sendPasswordResetEmail.mock.calls.at(-1)[1];

  beforeEach(() => seedUser("u1", { email: "zosia@example.com" }));

  test("emails a link and stores only a hash of the token", async () => {
    const res = await requestReset("ZOSIA@example.com");
    expect(res.status).toBe(200);
    expect(mailer.sendPasswordResetEmail).toHaveBeenCalledWith("zosia@example.com", expect.any(String));
    const stored = await userDoc("u1");
    expect(stored.resetTokenHash).toBe(crypto.createHash("sha256").update(lastToken()).digest("hex"));
    expect(JSON.stringify(stored)).not.toContain(lastToken());
  });

  test("answers the same for an unknown email and sends nothing", async () => {
    const known = await requestReset("zosia@example.com");
    const unknown = await requestReset("nobody@example.com");
    expect(unknown.status).toBe(200);
    expect(unknown.body).toEqual(known.body);
    expect(mailer.sendPasswordResetEmail).toHaveBeenCalledTimes(1);
  });

  test("still answers generically when sending fails", async () => {
    mailer.sendPasswordResetEmail.mockRejectedValueOnce(new Error("smtp down"));
    const res = await requestReset("zosia@example.com");
    expect(res.status).toBe(200);
  });

  test("ignores a repeat request within the cooldown", async () => {
    await requestReset("zosia@example.com");
    await requestReset("zosia@example.com");
    expect(mailer.sendPasswordResetEmail).toHaveBeenCalledTimes(1);
  });

  test("400s on an invalid email", async () => {
    expect((await requestReset("not-an-email")).status).toBe(400);
  });

  test("confirm sets the new password, works once, and logs out old sessions", async () => {
    await requestReset("zosia@example.com");
    const token = lastToken();
    const oldSession = jwt.sign({ sub: "u1", iat: Math.floor(Date.now() / 1000) - 5 }, "test-secret");

    const res = await request(app).post("/password-reset/confirm").send({ token, password: "new-password" });
    expect(res.status).toBe(200);
    expect(await bcrypt.compare("new-password", (await userDoc("u1")).password)).toBe(true);

    const again = await request(app).post("/password-reset/confirm").send({ token, password: "another-one" });
    expect(again.status).toBe(400);

    const me = await request(app).get("/users/me").set("Authorization", `Bearer ${oldSession}`);
    expect(me.status).toBe(403);
    const login = await request(app).post("/login").send({ name: "u1", password: "new-password" });
    expect(login.status).toBe(200);
  });

  test("confirm rejects an expired token", async () => {
    await requestReset("zosia@example.com");
    await fakeDb.collection("users").doc("u1").update({ resetTokenExpiresAt: Date.now() - 1 });
    const res = await request(app)
      .post("/password-reset/confirm")
      .send({ token: lastToken(), password: "new-password" });
    expect(res.status).toBe(400);
  });

  test("confirm rejects a short password and a made-up token", async () => {
    await requestReset("zosia@example.com");
    const short = await request(app).post("/password-reset/confirm").send({ token: lastToken(), password: "short" });
    expect(short.status).toBe(400);
    const fake = await request(app).post("/password-reset/confirm").send({ token: "abc", password: "new-password" });
    expect(fake.status).toBe(400);
  });
});

describe("/users", () => {
  beforeEach(() => {
    seedUser("boss", { role: "superadmin" });
    seedUser("adm", { role: "admin", email: "adm@example.com" });
    seedUser("rdr", { role: "reader" });
    seedUser("legacy"); // no role field: treated as a reader
  });

  test("GET /users/me returns the caller without secrets", async () => {
    const res = await request(app).get("/users/me").set("Authorization", authFor("adm"));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: "adm", name: "adm", email: "adm@example.com", role: "admin" });
  });

  test("GET /users is admin-only and never includes password hashes", async () => {
    expect((await request(app).get("/users").set("Authorization", authFor("rdr"))).status).toBe(403);
    const res = await request(app).get("/users").set("Authorization", authFor("adm"));
    expect(res.status).toBe(200);
    expect(res.body.map((u) => u.id).sort()).toEqual(["adm", "boss", "legacy", "rdr"]);
    expect(res.body.find((u) => u.id === "legacy").role).toBe("reader");
    expect(JSON.stringify(res.body)).not.toContain(HASH);
  });

  test("existing admin routes now reject readers", async () => {
    const res = await request(app).post("/categories").set("Authorization", authFor("rdr")).send({ name: "x" });
    expect(res.status).toBe(403);
  });

  describe("PUT /users/me/password", () => {
    const change = (id, body) =>
      request(app).put("/users/me/password").set("Authorization", authFor(id)).send(body);

    test("changes the password and returns a working token", async () => {
      const res = await change("rdr", { currentPassword: "old-password", newPassword: "brand-new-pw" });
      expect(res.status).toBe(200);
      expect(await bcrypt.compare("brand-new-pw", (await userDoc("rdr")).password)).toBe(true);
      const me = await request(app).get("/users/me").set("Authorization", `Bearer ${res.body.signedToken}`);
      expect(me.status).toBe(200);
    });

    test("rejects a wrong current password or a short new one", async () => {
      expect((await change("rdr", { currentPassword: "nope", newPassword: "brand-new-pw" })).status).toBe(400);
      expect((await change("rdr", { currentPassword: "old-password", newPassword: "short" })).status).toBe(400);
    });
  });

  describe("PUT /users/me/email", () => {
    const change = (id, body) =>
      request(app).put("/users/me/email").set("Authorization", authFor(id)).send(body);

    test("changes the email, cancels a pending reset, and notifies the old address", async () => {
      await fakeDb.collection("users").doc("adm").update({ resetTokenHash: "pending", resetTokenExpiresAt: Date.now() + 1000 });
      const res = await change("adm", { currentPassword: "old-password", email: " New@Example.com " });
      expect(res.status).toBe(200);
      expect(res.body.email).toBe("new@example.com");
      expect((await userDoc("adm")).resetTokenHash).toBeNull();
      expect(mailer.sendEmailChangedNotice).toHaveBeenCalledWith("adm@example.com", "adm", "new@example.com");
    });

    test("sets an email on an account that had none, without a notice", async () => {
      const res = await change("rdr", { currentPassword: "old-password", email: "rdr@example.com" });
      expect(res.status).toBe(200);
      expect(mailer.sendEmailChangedNotice).not.toHaveBeenCalled();
    });

    test("requires the right current password", async () => {
      const res = await change("adm", { currentPassword: "nope", email: "new@example.com" });
      expect(res.status).toBe(400);
      expect((await userDoc("adm")).email).toBe("adm@example.com");
    });

    test("rejects an invalid email or one used by another account", async () => {
      expect((await change("rdr", { currentPassword: "old-password", email: "nope" })).status).toBe(400);
      expect((await change("rdr", { currentPassword: "old-password", email: "ADM@example.com" })).status).toBe(409);
    });
  });

  describe("POST /users", () => {
    const create = (id, body) => request(app).post("/users").set("Authorization", authFor(id)).send(body);
    const valid = { name: "nowa", email: "Nowa@Example.com", password: "password123" };

    test("admins create readers who can then log in", async () => {
      const res = await create("adm", valid);
      expect(res.status).toBe(201);
      expect(res.body.user).toMatchObject({ name: "nowa", email: "nowa@example.com", role: "reader" });
      expect(res.body.emailSent).toBe(false);
      expect(mailer.sendWelcomeEmail).not.toHaveBeenCalled();
      const login = await request(app).post("/login").send({ name: "nowa@example.com", password: "password123" });
      expect(login.status).toBe(200);
    });

    test("sendEmail emails the login details", async () => {
      const res = await create("adm", { ...valid, sendEmail: true });
      expect(res.body.emailSent).toBe(true);
      expect(mailer.sendWelcomeEmail).toHaveBeenCalledWith("nowa@example.com", "nowa", "password123");
    });

    test("reports emailSent: false when sending fails, but keeps the account", async () => {
      mailer.sendWelcomeEmail.mockRejectedValueOnce(new Error("smtp down"));
      const res = await create("adm", { ...valid, sendEmail: true });
      expect(res.status).toBe(201);
      expect(res.body.emailSent).toBe(false);
    });

    test("readers can't create users", async () => {
      expect((await create("rdr", valid)).status).toBe(403);
    });

    test.each([
      ["missing name", { ...valid, name: " " }],
      ["@ in name", { ...valid, name: "a@b" }],
      ["bad email", { ...valid, email: "nope" }],
      ["short password", { ...valid, password: "short" }],
    ])("400s on %s", async (_label, body) => {
      expect((await create("adm", body)).status).toBe(400);
    });

    test("409s on a duplicate name or email", async () => {
      expect((await create("adm", { ...valid, name: "rdr" })).status).toBe(409);
      expect((await create("adm", { ...valid, email: "ADM@example.com" })).status).toBe(409);
    });
  });

  describe("POST /users/:id/role", () => {
    const setRole = (actor, target, role) =>
      request(app).post(`/users/${target}/role`).set("Authorization", authFor(actor)).send({ role });

    test("an admin can promote a reader", async () => {
      const res = await setRole("adm", "rdr", "admin");
      expect(res.status).toBe(200);
      expect(res.body.role).toBe("admin");
    });

    test("an admin can't demote an admin", async () => {
      seedUser("adm2", { role: "admin" });
      expect((await setRole("adm", "adm2", "reader")).status).toBe(403);
      expect((await setRole("adm", "adm", "reader")).status).toBe(403);
      expect((await userDoc("adm2")).role).toBe("admin");
    });

    test("the superadmin can demote an admin", async () => {
      const res = await setRole("boss", "adm", "reader");
      expect(res.status).toBe(200);
      expect((await userDoc("adm")).role).toBe("reader");
      // Takes effect at once, even on the still-valid token.
      const after = await request(app).get("/users").set("Authorization", authFor("adm"));
      expect(after.status).toBe(403);
    });

    test("nobody can change a superadmin, or make one", async () => {
      expect((await setRole("boss", "boss", "reader")).status).toBe(403);
      expect((await setRole("adm", "boss", "reader")).status).toBe(403);
      expect((await setRole("boss", "rdr", "superadmin")).status).toBe(400);
    });

    test("readers can't change roles; unknown users 404", async () => {
      expect((await setRole("rdr", "legacy", "admin")).status).toBe(403);
      expect((await setRole("adm", "ghost", "admin")).status).toBe(404);
    });
  });
});
