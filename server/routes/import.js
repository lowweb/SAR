const express = require('express');
const bcrypt = require('bcryptjs');
const { db } = require('../db');
const { authenticate, requireAdmin } = require('../middleware/auth');
const { notifyEquipmentMovement } = require('../notify');
const { normalizePerson, normalizeText, parseMol, detectType, suggestLogin } = require('../importUtils');

const router = express.Router();

function getStatuses() {
  return db.prepare("SELECT id, name FROM statuses WHERE scope = 'equipment'").all();
}

// Статусы, в которых позиция уже списана / помечена на списание —
// повторно предлагать её к удалению не нужно.
const WRITEOFF_STATUS_NAMES = ['Списано', 'Склад списание', 'На списание'];

function findWriteoffTarget(statuses) {
  return statuses.find((s) => s.name === 'На списание') || statuses.find((s) => s.name === 'Списано') || null;
}

// Анализ файла импорта: неизвестные МОЛ, новые позиции, изменения.
// Ничего не записывает в базу.
router.post('/equipment/preview', authenticate, requireAdmin, (req, res) => {
  const rows = Array.isArray(req.body.rows) ? req.body.rows : [];

  const users = db.prepare('SELECT id, full_name FROM users').all();
  const userMap = new Map(users.map((u) => [normalizePerson(u.full_name), u]));
  const types = db.prepare('SELECT id, name FROM equipment_types ORDER BY name').all();
  const statuses = getStatuses();
  const inUse = statuses.find((s) => s.name === 'В использовании') || statuses[0];
  const writeoff = statuses.find((s) => s.name === 'Склад списание');

  const unknownMols = [];
  const unknownKeys = new Set();
  const creates = [];
  const seenInventory = new Set();
  const seenEquipment = new Set();
  const updates = [];
  // Обратная проверка: что есть в базе у МОЛ из файла, но в самом файле отсутствует.
  const matchedIds = new Set();
  const fileMolIds = new Set();
  let skipped = 0;
  let waitingMol = 0;

  const findExisting = db.prepare(`
    SELECT e.id, e.name, e.inventory_number, e.barcode, e.status_id, e.assigned_user_id,
           s.name AS status_name, u.full_name AS assigned_user_name
    FROM equipment e
    LEFT JOIN statuses s ON e.status_id = s.id
    LEFT JOIN users u ON e.assigned_user_id = u.id
    WHERE e.inventory_number = ?
  `);

  rows.forEach((row, index) => {
    const inventoryNumber = String(row?.inventory_number ?? '').replace(/\u00A0/g, ' ').trim();
    const name = String(row?.name ?? '').replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim();
    if (!inventoryNumber || !name) {
      skipped++;
      return;
    }

    const existing = findExisting.get(inventoryNumber);
    if (existing) matchedIds.add(existing.id);

    const mol = parseMol(row?.mol);
    const molUser = userMap.get(normalizePerson(mol.name));
    if (!molUser) {
      waitingMol++;
      const key = normalizePerson(mol.name);
      if (!unknownKeys.has(key)) {
        unknownKeys.add(key);
        unknownMols.push({
          raw: String(row?.mol ?? '').trim(),
          name: mol.name,
          position: mol.position,
          suggested_login: suggestLogin(mol.name)
        });
      }
      return;
    }

    fileMolIds.add(molUser.id);

    if (!existing) {
      if (seenInventory.has(inventoryNumber)) {
        skipped++;
        return;
      }
      seenInventory.add(inventoryNumber);

      const type = detectType(name, types);
      const barcode = String(row?.barcode ?? '').replace(/\u00A0/g, ' ').trim();
      creates.push({
        row_index: index,
        name,
        inventory_number: inventoryNumber,
        barcode: barcode || `null-${inventoryNumber}`,
        characteristics: String(row?.characteristics ?? '').trim(),
        accept_date: String(row?.date ?? '').trim(),
        assigned_user_id: molUser.id,
        assigned_user_name: molUser.full_name,
        type_id: type ? type.id : null,
        type_name: type ? type.name : null,
        status_id: inUse ? inUse.id : null,
        status_name: inUse ? inUse.name : null
      });
      return;
    }

    const changes = [];
    if (normalizeText(existing.name) !== normalizeText(name)) changes.push('rename');
    const isWriteoff = writeoff && existing.status_id === writeoff.id;
    if (existing.assigned_user_id !== molUser.id && !isWriteoff) changes.push('mol');

    const barcode = String(row?.barcode ?? '').replace(/\u00A0/g, ' ').trim();
    const currentBarcode = existing.barcode ? String(existing.barcode).trim() : '';
    if (barcode && barcode !== currentBarcode) changes.push('barcode');

    if (!changes.length) {
      skipped++;
      return;
    }

    // Одна и та же позиция может встретиться в файле несколько раз —
    // вторую и последующие строки не показываем.
    if (seenEquipment.has(existing.id)) {
      skipped++;
      return;
    }
    seenEquipment.add(existing.id);

    updates.push({
      row_index: index,
      equipment_id: existing.id,
      inventory_number: inventoryNumber,
      current_name: existing.name,
      new_name: changes.includes('rename') ? name : existing.name,
      current_user_id: existing.assigned_user_id,
      current_user_name: existing.assigned_user_name || null,
      new_user_id: molUser.id,
      new_user_name: molUser.full_name,
      current_barcode: currentBarcode || null,
      new_barcode: changes.includes('barcode') ? barcode : currentBarcode || null,
      status_name: existing.status_name,
      changes
    });
  });

  // Позиции в базе у МОЛ из файла, которых в файле нет: их предлагаем пометить на удаление.
  const writeoffIds = new Set(statuses.filter((s) => WRITEOFF_STATUS_NAMES.includes(s.name)).map((s) => s.id));
  const missing = [];
  if (fileMolIds.size > 0) {
    const placeholders = [...fileMolIds].map(() => '?').join(',');
    const dbItems = db.prepare(`
      SELECT e.id, e.name, e.inventory_number, e.barcode, e.status_id,
             s.name AS status_name, u.full_name AS assigned_user_name
      FROM equipment e
      LEFT JOIN statuses s ON e.status_id = s.id
      LEFT JOIN users u ON e.assigned_user_id = u.id
      WHERE e.assigned_user_id IN (${placeholders})
      ORDER BY e.name COLLATE NOCASE
    `).all(...fileMolIds);

    for (const eq of dbItems) {
      if (matchedIds.has(eq.id)) continue;
      if (writeoffIds.has(eq.status_id)) continue;
      missing.push({
        equipment_id: eq.id,
        name: eq.name,
        inventory_number: eq.inventory_number,
        barcode: eq.barcode,
        status_name: eq.status_name,
        assigned_user_name: eq.assigned_user_name
      });
    }
  }

  const writeoffTarget = findWriteoffTarget(statuses);

  res.json({
    total: rows.length,
    creates,
    updates,
    missing,
    writeoff_target: writeoffTarget ? { id: writeoffTarget.id, name: writeoffTarget.name } : null,
    skipped,
    waiting_mol: waitingMol,
    unknown_mols: unknownMols
  });
});

// Создание недостающих МОЛ (пользователей программы).
router.post('/equipment/mols', authenticate, requireAdmin, (req, res) => {
  const mols = Array.isArray(req.body.mols) ? req.body.mols : [];
  if (!mols.length) return res.status(400).json({ error: 'Нет МОЛ для создания' });

  const existingUsers = db.prepare('SELECT id, login, full_name FROM users').all();
  const existingLogins = new Set(existingUsers.map((u) => u.login.toLowerCase()));
  const existingNames = new Set(existingUsers.map((u) => normalizePerson(u.full_name)));

  const insert = db.prepare("INSERT INTO users (login, password_hash, full_name, role) VALUES (?, ?, ?, 'user')");
  const created = [];

  const createAll = db.transaction(() => {
    for (const mol of mols) {
      const fullName = String(mol?.full_name ?? '').replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim();
      if (!fullName) continue;

      const key = normalizePerson(fullName);
      if (existingNames.has(key)) continue;

      const base = String(mol?.login || suggestLogin(fullName)).toLowerCase().trim() || suggestLogin(fullName);
      let login = base;
      let i = 2;
      while (existingLogins.has(login)) {
        login = `${base}${i++}`;
      }

      const hash = bcrypt.hashSync(String(mol?.password || '123456'), 10);
      const r = insert.run(login, hash, fullName);
      existingLogins.add(login);
      existingNames.add(key);
      created.push({ id: r.lastInsertRowid, full_name: fullName, login });
    }
  });

  createAll();
  res.json({ created });
});

// Добавление новых позиций одним пакетом.
router.post('/equipment/creates', authenticate, requireAdmin, (req, res) => {
  const rows = Array.isArray(req.body.rows) ? req.body.rows : [];
  const statuses = getStatuses();
  const inUse = statuses.find((s) => s.name === 'В использовании') || statuses[0];
  if (!inUse) return res.status(400).json({ error: 'Справочник статусов пуст' });

  const findByInventory = db.prepare('SELECT id FROM equipment WHERE inventory_number = ?');
  const findType = db.prepare('SELECT id FROM equipment_types WHERE id = ?');
  const findUser = db.prepare('SELECT id FROM users WHERE id = ?');
  const findTypeByName = db.prepare('SELECT id FROM equipment_types WHERE name = ?');
  const insertType = db.prepare('INSERT INTO equipment_types (name) VALUES (?)');
  const allTypes = db.prepare('SELECT id, name FROM equipment_types').all();
  const insertEquipment = db.prepare(`
    INSERT INTO equipment (name, serial_number, inventory_number, barcode, type_id, status_id, assigned_user_id, location, notes)
    VALUES (?, NULL, ?, ?, ?, ?, ?, NULL, ?)
  `);
  const insertMovement = db.prepare(`
    INSERT INTO movement_history (equipment_id, from_user_id, to_user_id, from_status_id, to_status_id, from_location, to_location, comment, moved_by)
    VALUES (?, NULL, ?, NULL, ?, NULL, NULL, 'Импорт из файла', ?)
  `);

  let created = 0;
  const errors = [];

  const apply = db.transaction(() => {
    for (const row of rows) {
      const inventoryNumber = String(row?.inventory_number ?? '').trim();
      const name = String(row?.name ?? '').replace(/\s+/g, ' ').trim();
      if (!inventoryNumber || !name) continue;
      if (findByInventory.get(inventoryNumber)) {
        errors.push({ inventory_number: inventoryNumber, error: 'Позиция уже существует' });
        continue;
      }

      let typeId = Number(row?.type_id) || null;
      if (!typeId || !findType.get(typeId)) {
        const detected = detectType(name, allTypes);
        typeId = detected ? detected.id : null;
        if (!typeId) {
          const other = findTypeByName.get('Прочее');
          typeId = other ? other.id : insertType.run('Прочее').lastInsertRowid;
          allTypes.push({ id: typeId, name: 'Прочее' });
        }
      }

      const userId = row?.assigned_user_id ? Number(row.assigned_user_id) : null;
      if (userId && !findUser.get(userId)) {
        errors.push({ inventory_number: inventoryNumber, error: 'МОЛ не найден' });
        continue;
      }

      const noteParts = [];
      if (row?.characteristics) noteParts.push(`Характеристики: ${row.characteristics}`);
      if (row?.accept_date) noteParts.push(`Дата принятия к учету: ${row.accept_date}`);
      const notes = noteParts.length ? `Импорт из файла. ${noteParts.join('; ')}` : 'Импорт из файла';

      const barcode = String(row?.barcode ?? '').trim() || `null-${inventoryNumber}`;
      try {
        const r = insertEquipment.run(name, inventoryNumber, barcode, typeId, inUse.id, userId, notes);
        insertMovement.run(r.lastInsertRowid, userId, inUse.id, req.user.id);
        created++;
      } catch (err) {
        if (typeof err?.code === 'string' && err.code.startsWith('SQLITE_CONSTRAINT')) {
          errors.push({ inventory_number: inventoryNumber, error: 'Инвентарный номер уже используется' });
          continue;
        }
        throw err;
      }
    }
  });

  apply();
  res.json({ created, errors });
});

// Построчное применение изменений к существующей позиции
// (смена МОЛ и/или названия после подтверждения пользователя).
router.post('/equipment/apply-update', authenticate, requireAdmin, (req, res) => {
  const { equipment_id, name, assigned_user_id } = req.body;
  const equipment = db.prepare('SELECT * FROM equipment WHERE id = ?').get(equipment_id);
  if (!equipment) return res.status(404).json({ error: 'Оборудование не найдено' });

  const sets = [];
  const params = [];
  let renamed = false;
  let molChanged = false;
  let barcodeChanged = false;

  const newName = String(name ?? '').trim();
  if (newName && newName !== equipment.name) {
    sets.push('name = ?');
    params.push(newName);
    renamed = true;
  }

  const newBarcode = req.body.barcode === undefined ? undefined : String(req.body.barcode ?? '').trim();
  if (newBarcode && newBarcode !== String(equipment.barcode ?? '').trim()) {
    sets.push('barcode = ?');
    params.push(newBarcode);
    barcodeChanged = true;
  }

  const newUserId = assigned_user_id ? Number(assigned_user_id) : null;
  if (newUserId && newUserId !== equipment.assigned_user_id) {
    const user = db.prepare('SELECT id FROM users WHERE id = ?').get(newUserId);
    if (!user) return res.status(400).json({ error: 'МОЛ не найден' });
    sets.push('assigned_user_id = ?');
    params.push(newUserId);
    molChanged = true;
  }

  if (!sets.length) {
    return res.json({ success: true, renamed: false, mol_changed: false, barcode_changed: false });
  }

  sets.push("updated_at = datetime('now')");
  params.push(equipment.id);

  const apply = db.transaction(() => {
    if (molChanged) {
      db.prepare(`
        INSERT INTO movement_history (equipment_id, from_user_id, to_user_id, from_status_id, to_status_id, from_location, to_location, comment, moved_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'Импорт из файла: смена МОЛ', ?)
      `).run(
        equipment.id,
        equipment.assigned_user_id,
        newUserId,
        equipment.status_id,
        equipment.status_id,
        equipment.location,
        equipment.location,
        req.user.id
      );
    }
    db.prepare(`UPDATE equipment SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  });
  apply();

  if (molChanged) {
    notifyEquipmentMovement({
      itemName: renamed ? newName : equipment.name,
      barcode: equipment.barcode,
      inventoryNumber: equipment.inventory_number,
      fromUserId: equipment.assigned_user_id,
      toUserId: newUserId,
      fromStatusId: equipment.status_id,
      toStatusId: equipment.status_id,
      location: equipment.location,
      comment: 'Импорт из файла: смена МОЛ',
      moverId: req.user.id
    });
  }

  res.json({ success: true, renamed, mol_changed: molChanged, barcode_changed: barcodeChanged });
});

// Пометка на удаление позиции, которой нет в файле (построчное подтверждение).
router.post('/equipment/mark-missing', authenticate, requireAdmin, (req, res) => {
  const equipment = db.prepare('SELECT * FROM equipment WHERE id = ?').get(req.body?.equipment_id);
  if (!equipment) return res.status(404).json({ error: 'Оборудование не найдено' });

  const target = findWriteoffTarget(getStatuses());
  if (!target) return res.status(400).json({ error: 'В справочнике статусов нет статуса «На списание»' });

  if (equipment.status_id === target.id) {
    return res.json({ success: true, changed: false, status_name: target.name });
  }

  const apply = db.transaction(() => {
    db.prepare("UPDATE equipment SET status_id = ?, updated_at = datetime('now') WHERE id = ?")
      .run(target.id, equipment.id);
    db.prepare(`
      INSERT INTO movement_history (equipment_id, from_user_id, to_user_id, from_status_id, to_status_id, from_location, to_location, comment, moved_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'Импорт из файла: позиция отсутствует в файле — помечено на удаление (списание)', ?)
    `).run(
      equipment.id,
      equipment.assigned_user_id,
      equipment.assigned_user_id,
      equipment.status_id,
      target.id,
      equipment.location,
      equipment.location,
      req.user.id
    );
  });
  apply();

  res.json({ success: true, changed: true, status_name: target.name, status_id: target.id });
});

module.exports = router;
