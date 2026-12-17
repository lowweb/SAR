const express = require('express');
const { db } = require('../db');
const { authenticate, requireAdmin } = require('../middleware/auth');

const router = express.Router();

const MARKS = ['present', 'shortage', 'writeoff', 'clarify'];

// --- Journal list ---
router.get('/', authenticate, (req, res) => {
  const items = db.prepare(`
    SELECT i.*, u.full_name as mol_name, d.name as department_name, cu.full_name as created_by_name,
      (SELECT COUNT(*) FROM inventory_items ii WHERE ii.inventory_id = i.id) as total_items,
      (SELECT COUNT(*) FROM inventory_items ii WHERE ii.inventory_id = i.id AND ii.mark IS NOT NULL) as checked_items,
      (SELECT COUNT(*) FROM inventory_items ii WHERE ii.inventory_id = i.id AND ii.mark = 'present') as present_count,
      (SELECT COUNT(*) FROM inventory_items ii WHERE ii.inventory_id = i.id AND ii.mark = 'shortage') as shortage_count,
      (SELECT COUNT(*) FROM inventory_items ii WHERE ii.inventory_id = i.id AND ii.mark = 'writeoff') as writeoff_count,
      (SELECT COUNT(*) FROM inventory_items ii WHERE ii.inventory_id = i.id AND ii.mark = 'clarify') as clarify_count
    FROM inventories i
    LEFT JOIN users u ON i.mol_user_id = u.id
    LEFT JOIN departments d ON u.department_id = d.id
    LEFT JOIN users cu ON i.created_by = cu.id
    ORDER BY i.id DESC
  `).all();
  res.json(items);
});

// --- Single inventory with items ---
router.get('/:id', authenticate, (req, res) => {
  const inv = db.prepare(`
    SELECT i.*, u.full_name as mol_name, d.name as department_name,
      (SELECT COUNT(*) FROM inventory_items ii WHERE ii.inventory_id = i.id) as total_items,
      (SELECT COUNT(*) FROM inventory_items ii WHERE ii.inventory_id = i.id AND ii.mark IS NOT NULL) as checked_items
    FROM inventories i
    LEFT JOIN users u ON i.mol_user_id = u.id
    LEFT JOIN departments d ON u.department_id = d.id
    WHERE i.id = ?
  `).get(req.params.id);
  if (!inv) return res.status(404).json({ error: 'Инвентаризация не найдена' });

  const items = db.prepare(`
    SELECT ii.id, ii.equipment_id, ii.mark, ii.comment, ii.marked_at,
           e.name, e.barcode, e.serial_number, e.inventory_number, e.location, e.notes,
           et.name as type_name, s.name as status_name, s.color as status_color,
           u.full_name as assigned_user_name
    FROM inventory_items ii
    JOIN equipment e ON ii.equipment_id = e.id
    LEFT JOIN equipment_types et ON e.type_id = et.id
    LEFT JOIN statuses s ON e.status_id = s.id
    LEFT JOIN users u ON e.assigned_user_id = u.id
    WHERE ii.inventory_id = ?
    ORDER BY e.name COLLATE NOCASE
  `).all(req.params.id);

  res.json({ ...inv, items });
});

// --- Create new inventory: snapshot of MOL's equipment balances ---
router.post('/', authenticate, requireAdmin, (req, res) => {
  const { mol_user_id, title } = req.body;
  if (!mol_user_id) return res.status(400).json({ error: 'Выберите материально ответственное лицо' });

  const mol = db.prepare('SELECT id FROM users WHERE id = ?').get(mol_user_id);
  if (!mol) return res.status(400).json({ error: 'МОЛ не найден' });

  const open = db.prepare("SELECT id FROM inventories WHERE mol_user_id = ? AND status = 'open'").get(mol_user_id);
  if (open) return res.status(400).json({ error: 'Для этого МОЛ уже есть незавершённая инвентаризация', inventory_id: open.id });

  const balances = db.prepare('SELECT id FROM equipment WHERE assigned_user_id = ?').all(mol_user_id);

  const create = db.transaction(() => {
    const r = db.prepare('INSERT INTO inventories (mol_user_id, title, created_by) VALUES (?, ?, ?)')
      .run(mol_user_id, title || null, req.user.id);
    const insertItem = db.prepare('INSERT INTO inventory_items (inventory_id, equipment_id) VALUES (?, ?)');
    balances.forEach(b => insertItem.run(r.lastInsertRowid, b.id));
    return r.lastInsertRowid;
  });

  res.status(201).json({ id: create() });
});

// --- Update mark / add item / edit title ---
router.put('/:id', authenticate, requireAdmin, (req, res) => {
  const inv = db.prepare('SELECT * FROM inventories WHERE id = ?').get(req.params.id);
  if (!inv) return res.status(404).json({ error: 'Инвентаризация не найдена' });
  if (inv.status === 'completed') return res.status(400).json({ error: 'Инвентаризация уже завершена' });

  const { marks, title, comment } = req.body;

  if (title !== undefined) {
    db.prepare('UPDATE inventories SET title = ? WHERE id = ?').run(title || null, req.params.id);
  }

  if (comment !== undefined) {
    db.prepare('UPDATE inventories SET comment = ? WHERE id = ?').run(
      typeof comment === 'string' ? comment.trim().slice(0, 1000) || null : null,
      req.params.id
    );
  }

  if (marks && Array.isArray(marks)) {
    const upd = db.prepare("UPDATE inventory_items SET mark = ?, comment = COALESCE(?, comment), marked_at = datetime('now') WHERE inventory_id = ? AND equipment_id = ?");
    const clr = db.prepare("UPDATE inventory_items SET mark = NULL, comment = NULL, marked_at = NULL WHERE inventory_id = ? AND equipment_id = ?");
    const clrKeepComment = db.prepare("UPDATE inventory_items SET mark = NULL, marked_at = NULL, comment = ? WHERE inventory_id = ? AND equipment_id = ?");
    const apply = db.transaction(() => {
      for (const m of marks) {
        if (!m || !m.equipment_id) continue;
        const comment = typeof m.comment === 'string' ? m.comment.trim().slice(0, 500) : null;
        if (m.mark === null || m.mark === '' || m.mark === undefined) {
          if (comment) clrKeepComment.run(comment, req.params.id, m.equipment_id);
          else clr.run(req.params.id, m.equipment_id);
        } else if (MARKS.includes(m.mark)) {
          upd.run(m.mark, comment, req.params.id, m.equipment_id);
        }
      }
    });
    apply();
  }

  res.json({ success: true });
});

// --- Add an equipment position to the inventory (e.g. surplus / "излишек") ---
router.post('/:id/items', authenticate, requireAdmin, (req, res) => {
  const inv = db.prepare('SELECT * FROM inventories WHERE id = ?').get(req.params.id);
  if (!inv) return res.status(404).json({ error: 'Инвентаризация не найдена' });
  if (inv.status === 'completed') return res.status(400).json({ error: 'Инвентаризация уже завершена' });

  const { equipment_id, mark } = req.body;
  const eq = db.prepare('SELECT id FROM equipment WHERE id = ?').get(equipment_id);
  if (!eq) return res.status(400).json({ error: 'Оборудование не найдено' });

  const exists = db.prepare('SELECT id FROM inventory_items WHERE inventory_id = ? AND equipment_id = ?').get(req.params.id, equipment_id);
  if (exists) return res.status(400).json({ error: 'Позиция уже в списке' });

  const validMark = MARKS.includes(mark) ? mark : null;
  db.prepare("INSERT INTO inventory_items (inventory_id, equipment_id, mark, marked_at) VALUES (?, ?, ?, CASE WHEN ? IS NULL THEN NULL ELSE datetime('now') END)")
    .run(req.params.id, equipment_id, validMark, validMark);

  res.status(201).json({ success: true });
});

// --- Complete inventory ---
router.post('/:id/complete', authenticate, requireAdmin, (req, res) => {
  const inv = db.prepare('SELECT * FROM inventories WHERE id = ?').get(req.params.id);
  if (!inv) return res.status(404).json({ error: 'Инвентаризация не найдена' });
  if (inv.status === 'completed') return res.status(400).json({ error: 'Инвентаризация уже завершена' });

  db.prepare("UPDATE inventories SET status = 'completed', completed_at = datetime('now') WHERE id = ?").run(req.params.id);
  res.json({ success: true });
});

// --- Reopen (edit completed) ---
router.post('/:id/reopen', authenticate, requireAdmin, (req, res) => {
  const inv = db.prepare('SELECT * FROM inventories WHERE id = ?').get(req.params.id);
  if (!inv) return res.status(404).json({ error: 'Инвентаризация не найдена' });
  db.prepare("UPDATE inventories SET status = 'open', completed_at = NULL WHERE id = ?").run(req.params.id);
  res.json({ success: true });
});

// --- Delete inventory ---
router.delete('/:id', authenticate, requireAdmin, (req, res) => {
  const inv = db.prepare('SELECT * FROM inventories WHERE id = ?').get(req.params.id);
  if (!inv) return res.status(404).json({ error: 'Инвентаризация не найдена' });
  db.prepare('DELETE FROM inventory_items WHERE inventory_id = ?').run(req.params.id);
  db.prepare('DELETE FROM inventories WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

module.exports = router;
