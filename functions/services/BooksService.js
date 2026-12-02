const express = require("express");
const router = express.Router();
const db = require("../utils/db");
const { generateId } = require("../utils/IdUtils");
const { requireAdmin } = require("../utils/AuthUtils");

router.post("", requireAdmin, (req, res) => {
  const {
    title,
    author,
    description,
    link,
    image,
    location,
    quantity = 1,
    category,
    place,
  } = req.body;

  if (!(typeof title === "string" && title.trim())) {
    return res
      .status(400)
      .json({ message: "Książka nie może mieć pustego tytułu." });
  }

  if (!(typeof author === "string" && author.trim())) {
    return res
      .status(400)
      .json({ message: "Książka nie może mieć pustego autora." });
  }

  // Same rule as PUT /:id: a positive whole number. parseInt used to let
  // "abc" (stored as NaN), 0 and negative counts through.
  const copies = Number(quantity);
  if (!(Number.isInteger(copies) && copies >= 1)) {
    return res
      .status(400)
      .json({ message: "Liczba egzemplarzy musi być dodatnią liczbą całkowitą." });
  }

  const book = {
    id: generateId(),
    title: title,
    author: author,
    description: description,
    link: link,
    image: image,
    location: location,
    available: copies,
    borrowing: [],
    quantity: copies,
    category: category,
    place: place,
  };

  db.collection("books")
    .doc(book.id)
    .set(book)
    .then(() => res.json(book))
    .catch((err) => {
      res.status(500).json({
        error: err.message,
      });
    });
});

// Default page size, overridable per request with ?pageSize= (clamped).
// The response echoes the size actually used so clients don't have to
// hard-code it. The default stays at the historical 10 so a client that
// doesn't send pageSize (an older frontend build) still gets the page size
// it assumes; the current frontend asks for more explicitly.
const DEFAULT_PAGE_SIZE = 10;
const MAX_PAGE_SIZE = 100;

const parsePageSize = (raw) => {
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1) return DEFAULT_PAGE_SIZE;
  return Math.min(n, MAX_PAGE_SIZE);
};

const SORTABLE_FIELDS = ["title", "author"];

router.get("", async (req, res) => {
  const {
    page = 1,
    search,
    categoryId,
    placeId,
    order = "asc",
  } = req.query;
  // Only text fields can be sorted (the sorter lowercases them); anything
  // else, e.g. ?sortBy=quantity, used to crash with a 500. Unknown values
  // fall back to title rather than erroring, so old links still work.
  const sortBy = SORTABLE_FIELDS.includes(req.query.sortBy) ? req.query.sortBy : "title";
  const pageSize = parsePageSize(req.query.pageSize);

  try {
    let booksQuery = db.collection("books");

    const pageInt = parseInt(page);

    if (categoryId) {
      booksQuery = booksQuery.where("category", "==", categoryId);
    }

    if (placeId) {
      booksQuery = booksQuery.where("place", "==", placeId);
    }

    const { docs } = await booksQuery.get();

    const bookSorter = (field, order) => (a, b) =>
      ((a, b) => order * (a > b ? 1 : a < b ? -1 : 0))(
        (a[field] || "").toLowerCase(),
        (b[field] || "").toLowerCase()
      );

    const books = docs
      .map((x) => x.data())
      .filter(({ title, author }) =>
        search
          ? title.toLowerCase().includes(search.toLowerCase()) ||
            author.toLowerCase().includes(search.toLowerCase())
          : true
      );

    console.log(`Sorting by: ${sortBy} in order: ${order}`);

    const sortedBooks = books.sort(bookSorter(sortBy, order === "desc" ? -1 : 1));
    const booksPerPage = sortedBooks.slice(
      (page - 1) * pageSize,
      page * pageSize
    );

    res.send({
      results: booksPerPage,
      page: pageInt,
      pageSize,
      totalCount: sortedBooks.length,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/:id", (req, res) => {
  const { id } = req.params;
  let bookRef = db.collection("books").doc(id);
  bookRef
    .get()
    .then((doc) => {
      if (!doc.exists) {
        console.log("No such document!");
        res.status(404).json({
          message: `Could not find book with ID: ${id}`,
        });
      } else {
        console.log("Document data:", doc.data());
        res.send(doc.data());
      }
    })
    .catch((err) => {
      console.log("Error getting document", err);
      res.status(500).json({ error: err.message });
    });
});

// Borrowings carry reader names, so this needs the admin token (as does
// GET /borrowings) even though the rest of the book routes are public.
router.get("/:id/borrowings", requireAdmin, async (req, res) => {
  try {
    const borrowings = db.collection("borrowings");

    const booksBorrowings = await borrowings
      .where("bookId", "==", req.params.id)
      .where("active", "==", true)
      .get();

    const results = booksBorrowings.docs.map((x) => x.data());
    res.send(results);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/:id", requireAdmin, (req, res) => {
  db.collection("books")
    .doc(req.params.id)
    .delete()
    .then(() =>
      res.json({
        message: "Deleted " + req.params.id,
      })
    )
    .catch((err) => {
      res.status(500).json({
        error: err.message,
      });
    });
});

// Fields a client may change directly. `available` is deliberately absent:
// it's derived from quantity minus copies lent out, and only the server can
// compute that consistently (see the quantity handling below and
// BorrowingsService). `id` is the document key and never changes.
const EDITABLE_BOOK_FIELDS = [
  "title",
  "author",
  "description",
  "link",
  "image",
  "location",
  "category",
  "place",
];

router.put("/:id", requireAdmin, async (req, res) => {
  const update = {};
  for (const field of EDITABLE_BOOK_FIELDS) {
    if (req.body[field] !== undefined) update[field] = req.body[field];
  }

  for (const field of ["title", "author"]) {
    if (field in update && !(typeof update[field] === "string" && update[field].trim())) {
      return res
        .status(400)
        .json({ message: `Książka nie może mieć pustego pola: ${field}.` });
    }
  }

  const hasQuantity = req.body.quantity !== undefined;
  const quantity = Number(req.body.quantity);
  if (hasQuantity && !(Number.isInteger(quantity) && quantity >= 1)) {
    return res
      .status(400)
      .json({ message: "Liczba egzemplarzy musi być dodatnią liczbą całkowitą." });
  }

  try {
    const bookRef = db.collection("books").doc(req.params.id);
    const status = await db.runTransaction(async (tx) => {
      const doc = await tx.get(bookRef);
      if (!doc.exists) return 404;

      if (hasQuantity) {
        // Shift availability by the change in quantity, so copies currently
        // lent out stay accounted for. Read inside the transaction so a
        // borrowing made while the edit form was open isn't lost.
        const current = doc.data();
        const lentOut =
          (parseInt(current.quantity, 10) || 0) - (parseInt(current.available, 10) || 0);
        if (quantity < lentOut) return 409;
        update.quantity = quantity;
        update.available = quantity - lentOut;
      }

      if (Object.keys(update).length) tx.update(bookRef, update);
      return 200;
    });

    if (status === 404) {
      return res
        .status(404)
        .json({ message: `Could not find book with ID: ${req.params.id}` });
    }
    if (status === 409) {
      return res.status(409).json({
        message: "Nie można zmniejszyć liczby egzemplarzy poniżej liczby wypożyczonych.",
      });
    }
    res.json({ message: "Updated" });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;
