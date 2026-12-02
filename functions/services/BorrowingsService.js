const express = require('express');
const router = express.Router();
const db = require("../utils/db");
const {generateId} = require('../utils/IdUtils');
const { requireAdmin } = require("../utils/AuthUtils");

// Admin-only list of borrowings (they carry reader names, so unlike most GET
// routes this one requires a token). ?active=true limits it to borrowings
// that haven't been returned yet. Each borrowing is enriched with its book's
// current place (bookPlace) so the admin screen can filter by location —
// borrowings don't store it themselves.
router.get("", requireAdmin, async (req, res) => {
    try {
        let query = db.collection("borrowings");
        if (req.query.active === "true") {
            query = query.where("active", "==", true);
        }
        const snapshot = await query.get();
        const borrowings = snapshot.docs.map((d) => d.data());

        const bookIds = [...new Set(borrowings.map((b) => b.bookId).filter(Boolean))];
        const bookDocs = bookIds.length
            ? await db.getAll(...bookIds.map((id) => db.collection("books").doc(id)))
            : [];
        const placeByBook = new Map(
            bookDocs.filter((d) => d.exists).map((d) => [d.id, d.data().place || null])
        );

        res.json(borrowings.map((b) => ({...b, bookPlace: placeByBook.get(b.bookId) || null})));
    } catch (e) {
        res.status(500).json({error: e.message});
    }
});

// Thrown inside a transaction to abort it with a specific HTTP response.
class RequestError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

const sendError = (res, e) => {
    if (e instanceof RequestError) {
        return res.status(e.status).json({message: e.message});
    }
    return res.status(500).json({error: e.message});
};

// Borrowing a book and returning it each touch two documents (the borrowing
// and the book's `available` counter). Both run in a Firestore transaction so
// concurrent requests can't interleave read-check-write and lose an update,
// and a failure halfway can't leave the two documents disagreeing.
router.post("", requireAdmin, async (req, res) => {
    const {bookId, readerId, readerName, date} = req.body;
    const quantity = Number(req.body.quantity);

    if (typeof bookId !== "string" || !bookId) {
        return res.status(400).json({message: "Brak identyfikatora książki."});
    }
    if (!Number.isInteger(quantity) || quantity < 1) {
        return res.status(400).json({message: "Liczba egzemplarzy musi być dodatnią liczbą całkowitą."});
    }

    try {
        const bookRef = db.collection("books").doc(bookId);
        const borrowing = await db.runTransaction(async (tx) => {
            const bookDoc = await tx.get(bookRef);
            if (!bookDoc.exists) {
                throw new RequestError(400, `Book with this ID does not exist: ${bookId}`);
            }
            const book = bookDoc.data();
            const available = parseInt(book.available, 10);
            // `!(a >= b)` rather than `a < b` so a corrupt (NaN) counter is
            // treated as "nothing available" instead of letting it through.
            if (!(available >= quantity)) {
                throw new RequestError(400, "Brak dostępnych egzemplarzy tej książki.");
            }

            const newBorrowing = {
                id: generateId(),
                bookId,
                readerId,
                readerName,
                date,
                active: true,
                quantity,
                bookTitle: book.title,
                bookAuthor: book.author,
            };
            tx.set(db.collection("borrowings").doc(newBorrowing.id), newBorrowing);
            tx.update(bookRef, {available: available - quantity});
            return newBorrowing;
        });

        res.json(borrowing);
    } catch (e) {
        sendError(res, e);
    }
});

router.post("/:id/cancel", requireAdmin, async (req, res) => {
    const {id: borrowingId} = req.params;

    try {
        await db.runTransaction(async (tx) => {
            const borrowingRef = db.collection("borrowings").doc(borrowingId);
            const borrowingDoc = await tx.get(borrowingRef);
            if (!borrowingDoc.exists) {
                throw new RequestError(400, `Borrowing with this id does not exist: ${borrowingId}`);
            }

            const {quantity, bookId, active} = borrowingDoc.data();

            // Without this, cancelling twice (double click, two tabs) would add
            // the copies back to the book's availability a second time.
            if (!active) {
                throw new RequestError(400, "To wypożyczenie zostało już zakończone.");
            }

            const bookRef = db.collection("books").doc(bookId);
            const bookDoc = await tx.get(bookRef);

            tx.update(borrowingRef, {active: false});
            // If the book was deleted meanwhile there's no counter to restore;
            // still close the borrowing rather than leaving it stuck active.
            if (bookDoc.exists) {
                const prevAvailable = parseInt(bookDoc.data().available, 10) || 0;
                tx.update(bookRef, {available: prevAvailable + parseInt(quantity, 10)});
            }
        });

        res.json({
            message: `Canceled borrowing with ID: ${borrowingId}`
        });
    } catch (e) {
        sendError(res, e);
    }
});

// Only descriptive fields are editable here. `active`, `quantity` and
// `bookId` drive the book's availability counter, so changing them must go
// through POST "" / POST /:id/cancel, which keep both documents in sync.
const EDITABLE_BORROWING_FIELDS = ["readerId", "readerName", "date"];

router.patch("/:id", requireAdmin, async (req, res) => {
    const update = {};
    for (const field of EDITABLE_BORROWING_FIELDS) {
        if (req.body[field] !== undefined) update[field] = req.body[field];
    }

    try {
        const ref = db.collection("borrowings").doc(req.params.id);
        const doc = await ref.get();
        if (!doc.exists) {
            return res.status(404).json({message: `Borrowing with this id does not exist: ${req.params.id}`});
        }
        if (Object.keys(update).length) await ref.update(update);
        res.json({
            message: "Updated",
        });
    } catch (err) {
        res.status(500).json({error: err.message});
    }
});

module.exports = router;
