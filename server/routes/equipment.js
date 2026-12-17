const express = require('express');
const { db } = require('../db');
const { authenticate, requireAdmin } = require('../middleware/auth');
const { notifyEquipmentCreated, notifyEquipmentDeleted } = require('../notify');

const router = express.Router();

function isUniqueViolation(err) {
  return typeof err?.code === 'string' && err.code.startsWith('SQLITE_CONSTRAINT');
}

router.get('/', authenticate, (req, res) => {
  const { search, type_id, status_id, user_id, location } = req.query;
  let sql = `
    SELECT e.*, et.name as type_name, s.name as status_name, s.color as status_color,
           u.full_name as assigned_user_name, u.id as assigned_user_id
    FROM equipment e
    LEFT JOIN equipment_types et ON e.type_id = et.id
    LEFT JOIN statuses s ON e.status_id = s.id
    LEFT JOIN users u ON e.assigned_user_id = u.id
    WHERE 1=1
  `;
  const params = [];

  if (req.user.role !== 'admin') {
    sql += ' AND e.assigned_user_id = ?';
    params.push(req.user.id);
  } else if (user_id) {
    sql += ' AND e.assigned_user_id = ?';
    params.push(user_id);
  }

  if (type_id) { sql += ' AND e.type_id = ?'; params.push(type_id); }
  if (status_id) { sql += ' AND e.status_id = ?'; params.push(status_id); }

  sql += ' ORDER BY e.id DESC';

  const items = db.prepare(sql).all(...params);

  // SQLite LIKE не регистронезависим для кириллицы — поиск и фильтр расположения
  // выполняются на стороне Node с toLocaleLowerCase('ru-RU')
  let result = items;
  if (search) {
    const needle = String(search).toLocaleLowerCase('ru-RU');
    const norm = (v) => String(v == null ? '' : v).toLocaleLowerCase('ru-RU');
    result = result.filter((it) =>
      norm(it.name).includes(needle) ||
      norm(it.barcode).includes(needle) ||
      norm(it.serial_number).includes(needle) ||
      norm(it.inventory_number).includes(needle)
    );
  }
  if (location) {
    const needle = String(location).toLocaleLowerCase('ru-RU');
    result = result.filter((it) => String(it.location || '').toLocaleLowerCase('ru-RU').includes(needle));
  }

  if (req.query.limit) {
    const n = parseInt(req.query.limit, 10);
    if (n > 0) result = result.slice(0, n);
  }

  res.json(result);
});

router.get('/:id', authenticate, (req, res) => {
  const item = db.prepare(`
    SELECT e.*, et.name as type_name, s.name as status_name, s.color as status_color,
           u.full_name as assigned_user_name, u.id as assigned_user_id
    FROM equipment e
    LEFT JOIN equipment_types et ON e.type_id = et.id
    LEFT JOIN statuses s ON e.status_id = s.id
    LEFT JOIN users u ON e.assigned_user_id = u.id
    WHERE e.id = ?
  `).get(req.params.id);

  if (!item) return res.status(404).json({ error: 'Оборудование не найдено' });
  if (req.user.role !== 'admin' && item.assigned_user_id !== req.user.id) {
    return res.status(403).json({ error: 'Доступ запрещён' });
  }

  res.json(item);
});

router.post('/', authenticate, (req, res) => {
  const { name, serial_number, inventory_number, barcode, type_id, status_id, assigned_user_id, location, notes } = req.body;

  const finalInventoryNumber = inventory_number == null ? '' : String(inventory_number).trim();

  if (!name || !type_id || !status_id || !finalInventoryNumber) {
    return res.status(400).json({ error: 'Заполните обязательные поля: название, инвентарный номер, тип, статус' });
  }

  const duplicate = db.prepare('SELECT id FROM equipment WHERE inventory_number = ?').get(finalInventoryNumber);
  if (duplicate) {
    return res.status(409).json({ error: `Инвентарный номер ${finalInventoryNumber} уже используется` });
  }

  const finalBarcode = barcode ? String(barcode).trim() : null;
  const finalUserId = req.user.role === 'admin' ? (assigned_user_id || null) : req.user.id;

  let result;
  try {
    result = db.prepare(`
      INSERT INTO equipment (name, serial_number, inventory_number, barcode, type_id, status_id, assigned_user_id, location, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(name, serial_number || null, finalInventoryNumber, finalBarcode, type_id, status_id, finalUserId, location || null, notes || null);
  } catch (err) {
    if (isUniqueViolation(err)) {
      return res.status(409).json({ error: `Инвентарный номер ${finalInventoryNumber} уже используется` });
    }
    throw err;
  }

  // Log movement
  db.prepare(`
    INSERT INTO movement_history (equipment_id, from_user_id, to_user_id, from_status_id, to_status_id, from_location, to_location, comment, moved_by)
    VALUES (?, NULL, ?, NULL, ?, NULL, ?, 'Добавлено оборудование', ?)
  `).run(result.lastInsertRowid, finalUserId, status_id, location || null, req.user.id);

  const item = db.prepare('SELECT * FROM equipment WHERE id = ?').get(result.lastInsertRowid);

  notifyEquipmentCreated({
    itemName: item.name,
    barcode: item.barcode,
    inventoryNumber: item.inventory_number,
    statusId: item.status_id,
    typeId: item.type_id,
    location: item.location,
    assignedUserId: item.assigned_user_id,
    creatorId: req.user.id
  });

  res.status(201).json(item);
});

router.put('/:id', authenticate, requireAdmin, (req, res) => {
  const { name, serial_number, inventory_number, barcode, type_id, status_id, assigned_user_id, location, notes } = req.body;
  const existing = db.prepare('SELECT * FROM equipment WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Оборудование не найдено' });

  let finalInventoryNumber = existing.inventory_number;
  if (inventory_number !== undefined) {
    finalInventoryNumber = String(inventory_number ?? '').trim() || null;
    if (!finalInventoryNumber && existing.inventory_number) {
      return res.status(400).json({ error: 'Инвентарный номер не может быть пустым' });
    }
  }

  if (finalInventoryNumber) {
    const duplicate = db.prepare('SELECT id FROM equipment WHERE inventory_number = ? AND id <> ?')
      .get(finalInventoryNumber, existing.id);
    if (duplicate) {
      return res.status(409).json({ error: `Инвентарный номер ${finalInventoryNumber} уже используется` });
    }
  }

  try {
    db.prepare(`
      UPDATE equipment SET name=?, serial_number=?, inventory_number=?, barcode=?, type_id=?, status_id=?, assigned_user_id=?, location=?, notes=?, updated_at=datetime('now')
      WHERE id=?
    `).run(
      name || existing.name,
      serial_number !== undefined ? serial_number : existing.serial_number,
      finalInventoryNumber,
      barcode !== undefined ? (barcode ? String(barcode).trim() : null) : existing.barcode,
      type_id || existing.type_id,
      status_id || existing.status_id,
      assigned_user_id !== undefined ? assigned_user_id : existing.assigned_user_id,
      location !== undefined ? location : existing.location,
      notes !== undefined ? notes : existing.notes,
      req.params.id
    );
  } catch (err) {
    if (isUniqueViolation(err)) {
      return res.status(409).json({ error: `Инвентарный номер ${finalInventoryNumber} уже используется` });
    }
    throw err;
  }

  res.json({ success: true });
});

router.delete('/:id', authenticate, requireAdmin, (req, res) => {
  const existing = db.prepare('SELECT * FROM equipment WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Оборудование не найдено' });

  db.prepare('DELETE FROM movement_history WHERE equipment_id = ?').run(req.params.id);
  db.prepare('DELETE FROM equipment WHERE id = ?').run(req.params.id);

  notifyEquipmentDeleted({
    itemName: existing.name,
    barcode: existing.barcode,
    inventoryNumber: existing.inventory_number,
    statusId: existing.status_id,
    assignedUserId: existing.assigned_user_id,
    deletedById: req.user.id
  });

  res.json({ success: true });
});

module.exports = router;
