const request = require("supertest");
const router = require("../../services/BorrowingsService");
const fakeDb = require("../helpers/fakeFirestore");
const { buildApp, authHeader } = require("./simpleCrud.shared");

describe("BorrowingsService", () => {
  let app;

  beforeEach(() => {
    app = buildApp(router, "/borrowings");
  });

  describe("POST /borrowings", () => {
    test("400s when the book does not exist (regression: TDZ ReferenceError on borrowing.bookId)", async () => {
      const res = await request(app)
        .post("/borrowings")
        .set("Authorization", authHeader())
        .send({
          bookId: "missing",
          readerId: "r1",
          readerName: "Ann",
          date: "2024-01-01",
          quantity: 1,
        });

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/missing/);
    });

    test("creates a borrowing and decrements the book's availability", async () => {
      fakeDb.__seed("books", "b1", {
        id: "b1",
        title: "Hobbit",
        author: "Tolkien",
        available: 3,
        quantity: 3,
      });

      const res = await request(app)
        .post("/borrowings")
        .set("Authorization", authHeader())
        .send({
          bookId: "b1",
          readerId: "r1",
          readerName: "Ann",
          date: "2024-01-01",
          quantity: 2,
        });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        bookId: "b1",
        readerId: "r1",
        quantity: 2,
        active: true,
      });

      const storedBook = await fakeDb.collection("books").doc("b1").get();
      expect(storedBook.data().available).toBe(1);
    });

    const seedBook = (available = 2) =>
      fakeDb.__seed("books", "b1", {
        id: "b1",
        title: "Hobbit",
        author: "Tolkien",
        available,
        quantity: 2,
      });

    const borrow = (body) =>
      request(app)
        .post("/borrowings")
        .set("Authorization", authHeader())
        .send({ bookId: "b1", readerId: "r1", readerName: "Ann", date: "2024-01-01", ...body });

    test.each([
      ["missing", undefined],
      ["non-numeric", "abc"],
      ["zero", 0],
      ["negative", -5],
      ["fractional", 1.5],
    ])("400s on a %s quantity and leaves the book untouched", async (_label, quantity) => {
      seedBook(2);

      const res = await borrow({ quantity });

      expect(res.status).toBe(400);
      const storedBook = await fakeDb.collection("books").doc("b1").get();
      expect(storedBook.data().available).toBe(2);
      const { docs } = await fakeDb.collection("borrowings").get();
      expect(docs).toHaveLength(0);
    });

    test("accepts a numeric-string quantity", async () => {
      seedBook(2);
      const res = await borrow({ quantity: "2" });
      expect(res.status).toBe(200);
      expect(res.body.quantity).toBe(2);
    });

    test("400s on a missing bookId", async () => {
      const res = await borrow({ bookId: undefined, quantity: 1 });
      expect(res.status).toBe(400);
    });

    test("400s and writes nothing when not enough copies are available", async () => {
      seedBook(1);

      const res = await borrow({ quantity: 2 });

      expect(res.status).toBe(400);
      const storedBook = await fakeDb.collection("books").doc("b1").get();
      expect(storedBook.data().available).toBe(1);
      const { docs } = await fakeDb.collection("borrowings").get();
      expect(docs).toHaveLength(0);
    });

    test("treats a corrupt (non-numeric) availability as nothing available", async () => {
      seedBook(NaN);
      const res = await borrow({ quantity: 1 });
      expect(res.status).toBe(400);
    });

    test("only updates the availability counter, not other book fields", async () => {
      seedBook(2);
      // Simulates a concurrent edit landing between our read and write: the
      // old code wrote back its whole stale copy of the book and undid it.
      const realRunTransaction = fakeDb.runTransaction;
      jest.spyOn(fakeDb, "runTransaction").mockImplementation(async (fn) =>
        realRunTransaction(async (tx) => {
          const result = await fn(tx);
          await fakeDb.collection("books").doc("b1").update({ title: "Edited" });
          return result;
        })
      );

      const res = await borrow({ quantity: 1 });

      expect(res.status).toBe(200);
      const stored = (await fakeDb.collection("books").doc("b1").get()).data();
      expect(stored).toMatchObject({ title: "Edited", available: 1 });
    });

    test("rejects requests without a token", async () => {
      const res = await request(app).post("/borrowings").send({});
      expect(res.status).toBe(403);
    });
  });

  describe("POST /borrowings/:id/cancel", () => {
    test("restores the book's availability and deactivates the borrowing", async () => {
      fakeDb.__seed("books", "b1", {
        id: "b1",
        title: "Hobbit",
        author: "Tolkien",
        available: 1,
        quantity: 3,
      });
      fakeDb.__seed("borrowings", "bor1", {
        id: "bor1",
        bookId: "b1",
        quantity: 2,
        active: true,
      });

      const res = await request(app)
        .post("/borrowings/bor1/cancel")
        .set("Authorization", authHeader());

      expect(res.status).toBe(200);

      const storedBook = await fakeDb.collection("books").doc("b1").get();
      expect(storedBook.data().available).toBe(3);

      const storedBorrowing = await fakeDb.collection("borrowings").doc("bor1").get();
      expect(storedBorrowing.data().active).toBe(false);
    });

    test("400s on a second cancel and doesn't restore copies twice", async () => {
      fakeDb.__seed("books", "b1", { id: "b1", available: 3, quantity: 3 });
      fakeDb.__seed("borrowings", "bor1", { id: "bor1", bookId: "b1", quantity: 2, active: false });

      const res = await request(app)
        .post("/borrowings/bor1/cancel")
        .set("Authorization", authHeader());

      expect(res.status).toBe(400);
      const storedBook = await fakeDb.collection("books").doc("b1").get();
      expect(storedBook.data().available).toBe(3);
    });

    test("still closes the borrowing when its book was deleted", async () => {
      fakeDb.__seed("borrowings", "bor1", { id: "bor1", bookId: "gone", quantity: 1, active: true });

      const res = await request(app)
        .post("/borrowings/bor1/cancel")
        .set("Authorization", authHeader());

      expect(res.status).toBe(200);
      const stored = await fakeDb.collection("borrowings").doc("bor1").get();
      expect(stored.data().active).toBe(false);
      const book = await fakeDb.collection("books").doc("gone").get();
      expect(book.exists).toBe(false);
    });

    test("400s when the borrowing does not exist", async () => {
      const res = await request(app)
        .post("/borrowings/missing/cancel")
        .set("Authorization", authHeader());
      expect(res.status).toBe(400);
    });

    test("rejects requests without a token", async () => {
      const res = await request(app).post("/borrowings/bor1/cancel");
      expect(res.status).toBe(403);
    });
  });

  describe("PATCH /borrowings/:id", () => {
    test("merges the update into the existing document", async () => {
      fakeDb.__seed("borrowings", "bor1", {
        id: "bor1",
        bookId: "b1",
        quantity: 1,
        active: true,
      });

      const res = await request(app)
        .patch("/borrowings/bor1")
        .set("Authorization", authHeader())
        .send({ readerName: "Updated Name" });

      expect(res.status).toBe(200);
      const stored = await fakeDb.collection("borrowings").doc("bor1").get();
      expect(stored.data()).toMatchObject({ readerName: "Updated Name", bookId: "b1" });
    });

    test("ignores fields that drive the book's availability", async () => {
      fakeDb.__seed("borrowings", "bor1", { id: "bor1", bookId: "b1", quantity: 1, active: true });

      const res = await request(app)
        .patch("/borrowings/bor1")
        .set("Authorization", authHeader())
        .send({ active: false, quantity: 5, bookId: "b2", readerName: "New" });

      expect(res.status).toBe(200);
      const stored = await fakeDb.collection("borrowings").doc("bor1").get();
      expect(stored.data()).toEqual({
        id: "bor1",
        bookId: "b1",
        quantity: 1,
        active: true,
        readerName: "New",
      });
    });

    test("succeeds without writing when nothing editable is sent", async () => {
      fakeDb.__seed("borrowings", "bor1", { id: "bor1", bookId: "b1", quantity: 1, active: true });
      const res = await request(app)
        .patch("/borrowings/bor1")
        .set("Authorization", authHeader())
        .send({ active: false });
      expect(res.status).toBe(200);
    });

    test("404s when the borrowing does not exist", async () => {
      const res = await request(app)
        .patch("/borrowings/missing")
        .set("Authorization", authHeader())
        .send({ readerName: "X" });
      expect(res.status).toBe(404);
    });
  });
});
