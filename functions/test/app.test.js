const request = require("supertest");
const bcrypt = require("bcrypt");
const app = require("../app");
const fakeDb = require("./helpers/fakeFirestore");

describe("app", () => {
  beforeEach(() => {
    // Keep morgan/console.error output out of the test log.
    jest.spyOn(console, "error").mockImplementation(() => {});
  });

  describe("POST /login", () => {
    beforeEach(() => {
      fakeDb.__seed("users", "u1", { name: "admin", password: bcrypt.hashSync("secret", 4) });
    });

    test("returns a token for the right password", async () => {
      const res = await request(app).post("/login").send({ name: "admin", password: "secret" });
      expect(res.status).toBe(200);
      expect(res.body.signedToken).toBeTruthy();
    });

    test("403s on a wrong password", async () => {
      const res = await request(app).post("/login").send({ name: "admin", password: "nope" });
      expect(res.status).toBe(403);
    });

    test("403s on an unknown user", async () => {
      const res = await request(app).post("/login").send({ name: "ghost", password: "secret" });
      expect(res.status).toBe(403);
    });

    test.each([
      ["no body", undefined],
      ["missing name", { password: "secret" }],
      ["missing password", { name: "admin" }],
      ["non-string password", { name: "admin", password: 123 }],
    ])("400s on %s instead of hanging", async (_label, body) => {
      const res = await request(app).post("/login").send(body);
      expect(res.status).toBe(400);
    });
  });

  test("an error thrown in an async handler becomes a 500 response", async () => {
    jest.spyOn(fakeDb, "collection").mockImplementation(() => {
      throw new Error("Firestore down");
    });

    const res = await request(app).post("/login").send({ name: "admin", password: "x" });

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: "Internal error" });
  });

  test("malformed JSON gets a 400, not a 500", async () => {
    const res = await request(app)
      .post("/login")
      .set("Content-Type", "application/json")
      .send("{not json");
    expect(res.status).toBe(400);
  });
});
