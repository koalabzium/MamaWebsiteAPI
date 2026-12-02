const express = require("express");
const router = express.Router();
const db = require("../utils/db");
const { requireAdmin } = require("../utils/AuthUtils");
const { generateId } = require("../utils/IdUtils");

router.get("", async (req, res) => {
  try {
    const places = db.collection("places");
    const result = await places.get();
    const result_list = result.docs.map((x) => x.data());
    res.send(result_list);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("", requireAdmin, (req, res) => {
  const place = {
    id: generateId(),
    name: req.body.name,
  };

  db.collection("places")
    .doc(place.id)
    .set(place)
    .then(() => res.json(place))
    .catch((err) => {
      res.status(500).json({
        error: err.message,
      });
    });
});

router.delete("/:id", requireAdmin, (req, res) => {
  db.collection("places")
    .doc(req.params.id)
    .delete()
    .then(() =>
      res.json({
        message: "Deleted place " + req.params.id,
      })
    )
    .catch((err) => {
      res.status(500).json({
        error: err.message,
      });
    });
});

router.put("/:id", requireAdmin, (req, res) => {
  const place = {
    id: req.params.id,
    name: req.body.name,
  };

  db.collection("places")
    .doc(req.params.id)
    .set(place)
    .then(() =>
      res.json({
        message: "Updated a place ",
        place,
      })
    )
    .catch((err) => {
      res.status(500).json({
        error: err.message,
      });
    });
});

module.exports = router;
