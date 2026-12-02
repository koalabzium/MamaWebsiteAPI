const express = require("express");
const request = require("supertest");
const router = require("../../services/BooksService");
const fakeDb = require("../helpers/fakeFirestore");
const { buildApp, authHeader } = require("./simpleCrud.shared");

const book = (overrides = {}) => ({
  id: "1",
  title: "Hobbit",
  author: "Tolkien",
  available: 2,
  quantity: 2,
  category: "cat-1",
  place: "place-1",
  ...overrides,
});

describe("BooksService", () => {
  let app;

  beforeEach(() => {
    app = buildApp(router, "/books");
  });

  describe("POST /books", () => {
    test("rejects a missing title", async () => {
      const res = await request(app)
        .post("/books")
        .set("Authorization", authHeader())
        .send({ author: "Tolkien" });
      expect(res.status).toBe(400);
    });

    test("rejects a missing author", async () => {
      const res = await request(app)
        .post("/books")
        .set("Authorization", authHeader())
        .send({ title: "Hobbit" });
      expect(res.status).toBe(400);
    });

    test.each([["abc"], [0], [-2], [1.5], [""]])(
      "rejects quantity %p",
      async (quantity) => {
        const res = await request(app)
          .post("/books")
          .set("Authorization", authHeader())
          .send({ title: "Hobbit", author: "Tolkien", quantity });
        expect(res.status).toBe(400);
      }
    );

    test("accepts quantity sent as a numeric string", async () => {
      const res = await request(app)
        .post("/books")
        .set("Authorization", authHeader())
        .send({ title: "Hobbit", author: "Tolkien", quantity: "2" });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ quantity: 2, available: 2 });
    });

    test("rejects a non-string title", async () => {
      const res = await request(app)
        .post("/books")
        .set("Authorization", authHeader())
        .send({ title: 42, author: "Tolkien" });
      expect(res.status).toBe(400);
    });

    test("rejects requests without a token", async () => {
      const res = await request(app)
        .post("/books")
        .send({ title: "Hobbit", author: "Tolkien" });
      expect(res.status).toBe(401);
    });

    test("creates a book with available defaulted to quantity", async () => {
      const res = await request(app)
        .post("/books")
        .set("Authorization", authHeader())
        .send({ title: "Hobbit", author: "Tolkien", quantity: 3 });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        title: "Hobbit",
        author: "Tolkien",
        available: 3,
        quantity: 3,
      });
    });
  });

  describe("GET /books/:id", () => {
    test("404s when the book does not exist", async () => {
      const res = await request(app).get("/books/missing");
      expect(res.status).toBe(404);
    });

    test("returns the book when it exists", async () => {
      fakeDb.__seed("books", "1", book());

      const res = await request(app).get("/books/1");

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ id: "1", title: "Hobbit" });
    });
  });

  describe("GET /books", () => {
    beforeEach(() => {
      fakeDb.__seed("books", "1", book({ id: "1", title: "Hobbit", author: "Tolkien" }));
      fakeDb.__seed(
        "books",
        "2",
        book({ id: "2", title: "Silmarillion", author: "Tolkien" })
      );
      fakeDb.__seed("books", "3", book({ id: "3", title: "Dune", author: "Herbert" }));
    });

    test("filters by search across title and author", async () => {
      const res = await request(app).get("/books").query({ search: "dune" });

      expect(res.status).toBe(200);
      expect(res.body.results.map((b) => b.id)).toEqual(["3"]);
      expect(res.body.totalCount).toBe(1);
    });

    test("sorts by title ascending by default", async () => {
      const res = await request(app).get("/books");
      expect(res.body.results.map((b) => b.title)).toEqual([
        "Dune",
        "Hobbit",
        "Silmarillion",
      ]);
    });

    test("sorts descending when order=desc", async () => {
      const res = await request(app).get("/books").query({ order: "desc" });
      expect(res.body.results.map((b) => b.title)).toEqual([
        "Silmarillion",
        "Hobbit",
        "Dune",
      ]);
    });

    test("sorts by author when asked", async () => {
      const res = await request(app).get("/books").query({ sortBy: "author" });
      expect(res.body.results[0].author).toBe("Herbert");
    });

    test("falls back to title for a field it can't sort by", async () => {
      const res = await request(app).get("/books").query({ sortBy: "quantity" });
      expect(res.status).toBe(200);
      expect(res.body.results.map((b) => b.title)).toEqual([
        "Dune",
        "Hobbit",
        "Silmarillion",
      ]);
    });

    test("reports totalCount and page for the full result set", async () => {
      const res = await request(app).get("/books").query({ page: 1 });
      // The default page size (10) fits all 3 seeded books on page 1.
      expect(res.body.results).toHaveLength(3);
      expect(res.body.totalCount).toBe(3);
      expect(res.body.page).toBe(1);
      expect(res.body.pageSize).toBe(10);
    });

    test("pages by ?pageSize and echoes it back", async () => {
      const res = await request(app).get("/books").query({ page: 2, pageSize: 2 });
      expect(res.body.results.map((b) => b.title)).toEqual(["Silmarillion"]);
      expect(res.body.totalCount).toBe(3);
      expect(res.body.pageSize).toBe(2);
    });

    test("falls back to the default for an invalid pageSize and caps large ones", async () => {
      const bad = await request(app).get("/books").query({ pageSize: "abc" });
      expect(bad.body.pageSize).toBe(10);
      const huge = await request(app).get("/books").query({ pageSize: 5000 });
      expect(huge.body.pageSize).toBe(100);
    });
  });

  describe("GET /books/:id/borrowings", () => {
    test("returns only active borrowings for that book", async () => {
      fakeDb.__seed("borrowings", "b1", { id: "b1", bookId: "1", active: true });
      fakeDb.__seed("borrowings", "b2", { id: "b2", bookId: "1", active: false });
      fakeDb.__seed("borrowings", "b3", { id: "b3", bookId: "2", active: true });

      const res = await request(app)
        .get("/books/1/borrowings")
        .set("Authorization", authHeader());

      expect(res.status).toBe(200);
      expect(res.body).toEqual([{ id: "b1", bookId: "1", active: true }]);
    });
  });

  test("GET /books/:id/borrowings without a token is rejected", async () => {
    const res = await request(app).get("/books/1/borrowings");
    expect(res.status).toBe(401);
  });

  describe("DELETE /books/:id", () => {
    test("rejects requests without a token", async () => {
      const res = await request(app).delete("/books/1");
      expect(res.status).toBe(401);
    });

    test("deletes the book and sends a single response", async () => {
      fakeDb.__seed("books", "1", book());
      const jsonSpy = jest.spyOn(express.response, "json");

      const res = await request(app)
        .delete("/books/1")
        .set("Authorization", authHeader());

      expect(res.status).toBe(200);
      expect(jsonSpy).toHaveBeenCalledTimes(1);
      const stored = await fakeDb.collection("books").doc("1").get();
      expect(stored.exists).toBe(false);
    });
  });

  describe("PUT /books/:id", () => {
    test("merges the update into the existing document", async () => {
      fakeDb.__seed("books", "1", book());

      const res = await request(app)
        .put("/books/1")
        .set("Authorization", authHeader())
        .send({ title: "The Hobbit" });

      expect(res.status).toBe(200);
      const stored = await fakeDb.collection("books").doc("1").get();
      expect(stored.data()).toMatchObject({ title: "The Hobbit", author: "Tolkien" });
    });

    const put = (body) =>
      request(app).put("/books/1").set("Authorization", authHeader()).send(body);
    const stored = async () => (await fakeDb.collection("books").doc("1").get()).data();

    test("ignores client-sent available, id and unknown fields", async () => {
      fakeDb.__seed("books", "1", book({ available: 1, quantity: 2 }));

      const res = await put({ available: 99, id: "hijack", junk: true, title: "X" });

      expect(res.status).toBe(200);
      const data = await stored();
      expect(data).toMatchObject({ id: "1", available: 1, quantity: 2, title: "X" });
      expect(data).not.toHaveProperty("junk");
    });

    test("shifts availability by the change in quantity", async () => {
      // 3 copies, 1 lent out -> raising to 5 leaves 4 available.
      fakeDb.__seed("books", "1", book({ available: 2, quantity: 3 }));

      const res = await put({ quantity: "5", available: 2 });

      expect(res.status).toBe(200);
      expect(await stored()).toMatchObject({ quantity: 5, available: 4 });
    });

    test("409s when lowering quantity below the copies lent out", async () => {
      fakeDb.__seed("books", "1", book({ available: 0, quantity: 2 }));

      const res = await put({ quantity: 1 });

      expect(res.status).toBe(409);
      expect(await stored()).toMatchObject({ quantity: 2, available: 0 });
    });

    test.each([0, -1, "abc", 1.5])("400s on quantity %p", async (quantity) => {
      fakeDb.__seed("books", "1", book());
      const res = await put({ quantity });
      expect(res.status).toBe(400);
    });

    test("400s on an emptied title", async () => {
      fakeDb.__seed("books", "1", book());
      const res = await put({ title: "  " });
      expect(res.status).toBe(400);
    });

    test("succeeds without writing when nothing editable is sent", async () => {
      fakeDb.__seed("books", "1", book());
      const res = await put({ available: 5 });
      expect(res.status).toBe(200);
      expect(await stored()).toEqual(book());
    });

    test("404s instead of creating a book that doesn't exist", async () => {
      const res = await put({ title: "Ghost" });
      expect(res.status).toBe(404);
      const doc = await fakeDb.collection("books").doc("1").get();
      expect(doc.exists).toBe(false);
    });
  });
});
