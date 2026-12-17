<script setup>
import { ref, computed, onMounted, watch } from 'vue';
import * as XLSX from 'xlsx';
import api from '../api';

const fileName = ref('');
const rows = ref([]);
const parseError = ref('');
const message = ref('');
const busy = ref(false);

const analyzed = ref(false);
const unknownMols = ref([]);
const molForms = ref([]);
const creates = ref([]);
const updates = ref([]);
const missing = ref([]);
const writeoffTarget = ref(null);
const missingMarkedCount = ref(0);
const skipped = ref(0);
const waitingMol = ref(0);

const createdCount = ref(0);
const molChangedCount = ref(0);
const renamedCount = ref(0);
const barcodeChangedCount = ref(0);

const pendingUpdates = computed(() => updates.value.filter(u => u.state === 'pending').length);
const missingPending = computed(() => missing.value.filter(m => m.state === 'pending' || m.state === 'error').length);
const molPending = computed(() => updates.value.filter(u => u.state === 'pending' && u.changes.includes('mol')).length);
const renamePending = computed(() => updates.value.filter(u => u.state === 'pending' && u.changes.includes('rename')).length);
const barcodePending = computed(() => updates.value.filter(u => u.state === 'pending' && u.changes.includes('barcode')).length);
const allDone = computed(() => analyzed.value && !unknownMols.value.length && !creates.value.length && !pendingUpdates.value && !missingPending.value && !waitingMol.value);

// Состояние анализа переживает переход в карточку оборудования и обратно.
const STORAGE_KEY = 'sar:equipment-import-state';

function saveState() {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({
      fileName: fileName.value,
      rows: rows.value,
      analyzed: analyzed.value,
      unknownMols: unknownMols.value,
      molForms: molForms.value,
      creates: creates.value,
      updates: updates.value,
      missing: missing.value,
      writeoffTarget: writeoffTarget.value,
      skipped: skipped.value,
      waitingMol: waitingMol.value,
      createdCount: createdCount.value,
      molChangedCount: molChangedCount.value,
      renamedCount: renamedCount.value,
      barcodeChangedCount: barcodeChangedCount.value,
      missingMarkedCount: missingMarkedCount.value
    }));
  } catch {
    // превышен лимит хранилища — анализ просто не переживёт переход
  }
}

function restoreState() {
  let saved = null;
  try { saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || 'null'); } catch { saved = null; }
  if (!saved || !Array.isArray(saved.rows)) return;
  fileName.value = saved.fileName || '';
  rows.value = saved.rows;
  analyzed.value = !!saved.analyzed;
  unknownMols.value = saved.unknownMols || [];
  molForms.value = saved.molForms || [];
  creates.value = saved.creates || [];
  updates.value = saved.updates || [];
  missing.value = saved.missing || [];
  writeoffTarget.value = saved.writeoffTarget || null;
  skipped.value = saved.skipped || 0;
  waitingMol.value = saved.waitingMol || 0;
  createdCount.value = saved.createdCount || 0;
  molChangedCount.value = saved.molChangedCount || 0;
  renamedCount.value = saved.renamedCount || 0;
  barcodeChangedCount.value = saved.barcodeChangedCount || 0;
  missingMarkedCount.value = saved.missingMarkedCount || 0;
}

onMounted(restoreState);

watch(
  [fileName, rows, analyzed, unknownMols, molForms, creates, updates, missing, writeoffTarget,
   skipped, waitingMol, createdCount, molChangedCount, renamedCount, barcodeChangedCount, missingMarkedCount],
  saveState,
  { deep: true }
);

const HEADER_DEFS = [
  { key: 'name', test: h => h.includes('наименование') },
  { key: 'characteristics', test: h => h.includes('характеристик') },
  { key: 'mol', test: h => h.includes('цмо') || h.includes('мол') },
  { key: 'date', test: h => h.includes('дат') },
  { key: 'inventory_number', test: h => h.includes('инвентарн') },
  { key: 'barcode', test: h => h.includes('штрих') }
];

function resetAnalysis() {
  analyzed.value = false;
  unknownMols.value = [];
  molForms.value = [];
  creates.value = [];
  updates.value = [];
  missing.value = [];
  writeoffTarget.value = null;
  missingMarkedCount.value = 0;
  skipped.value = 0;
  waitingMol.value = 0;
  createdCount.value = 0;
  molChangedCount.value = 0;
  renamedCount.value = 0;
  barcodeChangedCount.value = 0;
  message.value = '';
}

function onFile(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  parseError.value = '';
  resetAnalysis();
  fileName.value = '';
  rows.value = [];

  const reader = new FileReader();
  reader.onload = (ev) => {
    try {
      const wb = XLSX.read(ev.target.result, { type: 'array' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const matrix = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' });
      const parsed = parseMatrix(matrix);
      rows.value = parsed;
      fileName.value = file.name;
      if (!parsed.length) parseError.value = 'В файле не найдены данные для импорта (не найдена строка заголовков)';
    } catch (err) {
      parseError.value = 'Не удалось прочитать файл: ' + (err.message || err);
    }
  };
  reader.onerror = () => { parseError.value = 'Ошибка чтения файла'; };
  reader.readAsArrayBuffer(file);
}

function parseMatrix(matrix) {
  const norm = v => String(v ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

  let headerIndex = -1;
  let columns = null;
  for (let i = 0; i < Math.min(matrix.length, 20); i++) {
    const row = matrix[i] || [];
    const map = {};
    row.forEach((cell, idx) => {
      const h = norm(cell);
      if (!h) return;
      for (const def of HEADER_DEFS) {
        if (map[def.key] === undefined && def.test(h)) map[def.key] = idx;
      }
    });
    if (map.inventory_number !== undefined && map.name !== undefined) {
      headerIndex = i;
      columns = map;
      break;
    }
  }
  if (headerIndex === -1) return [];

  const out = [];
  for (let i = headerIndex + 1; i < matrix.length; i++) {
    const row = matrix[i] || [];
    const get = key => columns[key] === undefined ? '' : String(row[columns[key]] ?? '').replace(/\u00A0/g, ' ').trim();
    const item = {
      name: get('name'),
      characteristics: get('characteristics'),
      mol: get('mol'),
      date: get('date'),
      inventory_number: get('inventory_number'),
      barcode: get('barcode')
    };
    if (!item.name && !item.inventory_number && !item.barcode) continue;
    out.push(item);
  }
  return out;
}

async function analyze() {
  if (!rows.value.length || busy.value) return;
  busy.value = true;
  message.value = '';
  try {
    const { data } = await api.post('/import/equipment/preview', { rows: rows.value });
    unknownMols.value = data.unknown_mols || [];
    molForms.value = unknownMols.value.map(m => ({
      raw: m.raw,
      position: m.position,
      full_name: m.name,
      login: m.suggested_login,
      password: '123456'
    }));
    creates.value = data.creates || [];
    updates.value = (data.updates || []).map(u => ({ ...u, state: 'pending', error: '' }));
    missing.value = (data.missing || []).map(m => ({ ...m, state: 'pending', error: '' }));
    writeoffTarget.value = data.writeoff_target || null;
    skipped.value = data.skipped || 0;
    waitingMol.value = data.waiting_mol || 0;
    analyzed.value = true;
  } catch (e) {
    message.value = e.response?.data?.error || 'Ошибка анализа файла';
  } finally {
    busy.value = false;
  }
}

async function createMols() {
  if (busy.value) return;
  busy.value = true;
  message.value = '';
  try {
    await api.post('/import/equipment/mols', {
      mols: molForms.value.map(m => ({ full_name: m.full_name, login: m.login, password: m.password }))
    });
    await analyze();
  } catch (e) {
    message.value = e.response?.data?.error || 'Ошибка создания МОЛ';
  } finally {
    busy.value = false;
  }
}

async function applyCreates() {
  if (!creates.value.length || busy.value) return;
  if (!confirm(`Добавить ${creates.value.length} новых позиций со статусом «В использовании»?`)) return;
  busy.value = true;
  message.value = '';
  try {
    const sent = creates.value;
    const { data } = await api.post('/import/equipment/creates', { rows: sent });
    createdCount.value += data.created;
    const errors = data.errors || [];
    if (errors.length) {
      const errorByInventory = new Map(errors.map(e => [String(e.inventory_number), e.error]));
      creates.value = sent
        .filter(c => errorByInventory.has(String(c.inventory_number)))
        .map(c => ({ ...c, error: errorByInventory.get(String(c.inventory_number)) || 'Не добавлено' }));
    } else {
      creates.value = [];
    }
    message.value = `Добавлено новых позиций: ${data.created}` + (errors.length ? `, с ошибкой: ${errors.length}` : '');
  } catch (e) {
    message.value = e.response?.data?.error || 'Ошибка добавления позиций';
  } finally {
    busy.value = false;
  }
}

async function sendUpdate(u) {
  u.error = '';
  try {
    const { data } = await api.post('/import/equipment/apply-update', {
      equipment_id: u.equipment_id,
      name: u.new_name,
      barcode: u.new_barcode,
      assigned_user_id: u.new_user_id
    });
    if (data.renamed) renamedCount.value++;
    if (data.barcode_changed) barcodeChangedCount.value++;
    if (data.mol_changed) molChangedCount.value++;
    u.state = 'applied';
    return true;
  } catch (e) {
    u.error = e.response?.data?.error || 'Ошибка сохранения';
    u.state = 'error';
    return false;
  }
}

async function confirmUpdate(u) {
  if (busy.value) return;
  busy.value = true;
  await sendUpdate(u);
  busy.value = false;
}

async function confirmAll() {
  const list = updates.value.filter(u => u.state === 'pending' || u.state === 'error');
  if (busy.value || !list.length) return;
  if (!confirm(`Применить изменения для ${list.length} позиций?`)) return;
  busy.value = true;
  message.value = '';
  let failed = 0;
  for (const u of list) {
    if (!(await sendUpdate(u))) failed++;
  }
  busy.value = false;
  message.value = `Применено изменений: ${list.length - failed}` + (failed ? `, с ошибкой: ${failed}` : '');
}

function skipUpdate(u) {
  u.state = 'skipped';
}

async function sendMissing(m) {
  m.error = '';
  try {
    const { data } = await api.post('/import/equipment/mark-missing', { equipment_id: m.equipment_id });
    if (data.status_name) m.status_name = data.status_name;
    m.state = 'applied';
    missingMarkedCount.value++;
    return true;
  } catch (e) {
    m.error = e.response?.data?.error || 'Ошибка пометки';
    m.state = 'error';
    return false;
  }
}

async function confirmMissing(m) {
  if (busy.value) return;
  busy.value = true;
  await sendMissing(m);
  busy.value = false;
}

async function confirmAllMissing() {
  const list = missing.value.filter(m => m.state === 'pending' || m.state === 'error');
  if (busy.value || !list.length) return;
  const target = writeoffTarget.value?.name || 'На списание';
  if (!confirm(`Пометить на удаление ${list.length} позиций из базы, которых нет в файле?\nСтатус станет «${target}».`)) return;
  busy.value = true;
  message.value = '';
  let failed = 0;
  for (const m of list) {
    if (!(await sendMissing(m))) failed++;
  }
  busy.value = false;
  message.value = `Помечено на удаление: ${list.length - failed}` + (failed ? `, с ошибкой: ${failed}` : '');
}

function skipMissing(m) {
  m.state = 'skipped';
}
</script>

<template>
  <div>
    <div class="top-bar">
      <h1><i class="bi bi-file-earmark-arrow-up"></i> Импорт оборудования</h1>
      <button class="btn btn-outline-secondary btn-sm" @click="$router.push('/')">
        <i class="bi bi-arrow-left"></i> К оборудованию
      </button>
    </div>

    <div v-if="message" class="alert alert-info py-2 small">{{ message }}</div>

    <!-- Шаг 1: файл -->
    <div class="card p-4 mb-3">
      <h5 class="mb-2">1. Файл импорта (xlsx)</h5>
      <input type="file" class="form-control" accept=".xlsx,.xls" @change="onFile">
      <div class="form-text">
        Колонки файла: «Наименование», «Характеристики», «ЦМО», «Дата принятия к учету»,
        «Инвентарный номер», «Штрихкод». Позиции с пустым штрих-кодом получают штрих-код «null-инвентарный номер».
      </div>
      <div v-if="fileName" class="mt-2 small">
        <i class="bi bi-file-earmark-spreadsheet"></i> {{ fileName }} — строк: <strong>{{ rows.length }}</strong>
      </div>
      <div v-if="parseError" class="alert alert-danger small py-2 mt-2 mb-0">{{ parseError }}</div>
      <div class="mt-3">
        <button class="btn btn-primary btn-sm" :disabled="!rows.length || busy" @click="analyze">
          <span v-if="busy" class="spinner-border spinner-border-sm"></span>
          <span v-else><i class="bi bi-search"></i> Анализировать</span>
        </button>
      </div>
    </div>

    <!-- Шаг 2: неизвестные МОЛ -->
    <div v-if="unknownMols.length" class="card border-warning mb-3">
      <div class="card-header bg-warning-subtle fw-medium d-flex justify-content-between align-items-center flex-wrap gap-2">
        <span>
          <i class="bi bi-exclamation-triangle"></i>
          Неизвестные МОЛ — создайте их в справочнике, чтобы продолжить импорт
        </span>
        <span class="badge bg-warning text-dark">строк ждут МОЛ: {{ waitingMol }}</span>
      </div>
      <div class="card-body">
        <div v-for="(m, i) in molForms" :key="i" class="row g-2 align-items-end border-bottom pb-2 mb-2">
          <div class="col-md-4">
            <div class="small text-muted">В файле</div>
            <div class="small">{{ m.raw }}</div>
          </div>
          <div class="col-md-3">
            <label class="form-label small mb-0">ФИО</label>
            <input v-model="m.full_name" class="form-control form-control-sm">
          </div>
          <div class="col-md-3">
            <label class="form-label small mb-0">Логин</label>
            <input v-model="m.login" class="form-control form-control-sm">
          </div>
          <div class="col-md-2">
            <label class="form-label small mb-0">Пароль</label>
            <input v-model="m.password" class="form-control form-control-sm">
          </div>
        </div>
        <button class="btn btn-warning btn-sm" :disabled="busy" @click="createMols">
          <span v-if="busy" class="spinner-border spinner-border-sm"></span>
          <span v-else>Создать МОЛ и продолжить</span>
        </button>
      </div>
    </div>

    <!-- Шаг 3: результаты анализа -->
    <template v-if="analyzed && !unknownMols.length">
      <div class="d-flex justify-content-end mb-2">
        <button class="btn btn-outline-secondary btn-sm" :disabled="busy" @click="analyze">
          <i class="bi bi-arrow-clockwise"></i> Обновить анализ
        </button>
      </div>
      <div class="row g-3 mb-3">
        <div class="col-6 col-md-4 col-xl">
          <div class="card text-center p-3 h-100">
            <div class="fs-3 fw-bold text-success">{{ creates.length }}</div>
            <div class="small text-muted">новых позиций</div>
          </div>
        </div>
        <div class="col-6 col-md-4 col-xl">
          <div class="card text-center p-3 h-100">
            <div class="fs-3 fw-bold text-primary">{{ molPending }}</div>
            <div class="small text-muted">смен МОЛ</div>
          </div>
        </div>
        <div class="col-6 col-md-4 col-xl">
          <div class="card text-center p-3 h-100">
            <div class="fs-3 fw-bold text-warning">{{ renamePending }}</div>
            <div class="small text-muted">переименований</div>
          </div>
        </div>
        <div class="col-6 col-md-4 col-xl">
          <div class="card text-center p-3 h-100">
            <div class="fs-3 fw-bold text-info">{{ barcodePending }}</div>
            <div class="small text-muted">смен штрих-кода</div>
          </div>
        </div>
        <div class="col-6 col-md-4 col-xl">
          <div class="card text-center p-3 h-100">
            <div class="fs-3 fw-bold text-secondary">{{ skipped }}</div>
            <div class="small text-muted">без изменений</div>
          </div>
        </div>
        <div class="col-6 col-md-4 col-xl">
          <div class="card text-center p-3 h-100">
            <div class="fs-3 fw-bold text-danger">{{ missing.length }}</div>
            <div class="small text-muted">нет в файле</div>
          </div>
        </div>
      </div>

      <!-- Новые позиции -->
      <div v-if="creates.length" class="card mb-3">
        <div class="card-header fw-medium d-flex justify-content-between align-items-center flex-wrap gap-2">
          <span><i class="bi bi-plus-circle text-success"></i> Новые позиции — {{ creates.length }}</span>
          <button class="btn btn-success btn-sm" :disabled="busy" @click="applyCreates">
            <span v-if="busy" class="spinner-border spinner-border-sm"></span>
            <span v-else>Добавить новые позиции ({{ creates.length }})</span>
          </button>
        </div>
        <div class="table-responsive">
          <table class="table table-sm mb-0 align-middle">
            <thead>
              <tr>
                <th>Наименование</th>
                <th>Инв. номер</th>
                <th>Штрих-код</th>
                <th>Тип</th>
                <th>МОЛ</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="c in creates" :key="c.row_index" :class="{ 'table-danger': c.error }">
                <td class="small">
                  {{ c.name }}
                  <div v-if="c.error" class="text-danger small">{{ c.error }}</div>
                </td>
                <td class="font-monospace small">{{ c.inventory_number }}</td>
                <td class="font-monospace small">{{ c.barcode }}</td>
                <td class="small">
                  <span v-if="c.type_name">{{ c.type_name }}</span>
                  <span v-else class="text-muted">не определён</span>
                </td>
                <td class="small">{{ c.assigned_user_name }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
      <div v-else-if="createdCount" class="alert alert-success py-2 small">
        <i class="bi bi-check-circle"></i> Добавлено новых позиций: <strong>{{ createdCount }}</strong>
      </div>

      <!-- Изменения: построчное подтверждение -->
      <div v-if="updates.length" class="card mb-3">
        <div class="card-header fw-medium d-flex justify-content-between align-items-center flex-wrap gap-2">
          <span><i class="bi bi-pencil-square text-primary"></i> Изменения существующих позиций — подтвердите каждую строку</span>
          <button v-if="pendingUpdates" class="btn btn-primary btn-sm" :disabled="busy" @click="confirmAll">
            <span v-if="busy" class="spinner-border spinner-border-sm"></span>
            <span v-else>Подтвердить все ({{ pendingUpdates }})</span>
          </button>
        </div>
        <div class="table-responsive">
          <table class="table table-sm mb-0 align-middle">
            <thead>
              <tr>
                <th>Инв. номер</th>
                <th>Изменение</th>
                <th class="text-end">Действия</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="u in updates" :key="u.row_index" :class="{ 'table-success': u.state === 'applied', 'table-light text-muted': u.state === 'skipped' }">
                <td class="font-monospace small">{{ u.inventory_number }}</td>
                <td class="small">
                  <div v-if="u.changes.includes('rename')">
                    <span class="text-muted">Название:</span>
                    <span class="text-decoration-line-through text-muted">{{ u.current_name }}</span>
                    <i class="bi bi-arrow-right"></i> <strong>{{ u.new_name }}</strong>
                  </div>
                  <div v-if="u.changes.includes('mol')">
                    <span class="text-muted">МОЛ:</span>
                    <span class="text-decoration-line-through text-muted">{{ u.current_user_name || 'не назначен' }}</span>
                    <i class="bi bi-arrow-right"></i> <strong>{{ u.new_user_name }}</strong>
                    <span class="text-muted">(статус: {{ u.status_name }})</span>
                  </div>
                  <div v-if="u.changes.includes('barcode')">
                    <span class="text-muted">Штрих-код:</span>
                    <span class="text-decoration-line-through text-muted font-monospace">{{ u.current_barcode || 'пусто' }}</span>
                    <i class="bi bi-arrow-right"></i> <strong class="font-monospace">{{ u.new_barcode }}</strong>
                  </div>
                  <div v-if="u.error" class="text-danger">{{ u.error }}</div>
                </td>
                <td class="text-end">
                  <template v-if="u.state === 'pending' || u.state === 'error'">
                    <button class="btn btn-primary btn-sm me-1" :disabled="busy" @click="confirmUpdate(u)">Подтвердить</button>
                    <button class="btn btn-outline-secondary btn-sm" :disabled="busy" @click="skipUpdate(u)">Пропустить</button>
                  </template>
                  <span v-else-if="u.state === 'applied'" class="badge bg-success">Сохранено</span>
                  <span v-else-if="u.state === 'skipped'" class="badge bg-secondary">Пропущено</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Обратная проверка: есть в базе, нет в файле -->
      <div v-if="missing.length" class="card border-danger mb-3">
        <div class="card-header bg-danger-subtle fw-medium d-flex justify-content-between align-items-center flex-wrap gap-2">
          <span><i class="bi bi-box-arrow-down text-danger"></i> Есть в базе, отсутствует в файле — {{ missing.length }}</span>
          <button v-if="missingPending" class="btn btn-danger btn-sm" :disabled="busy" @click="confirmAllMissing">
            <span v-if="busy" class="spinner-border spinner-border-sm"></span>
            <span v-else>Пометить на удаление все ({{ missingPending }})</span>
          </button>
        </div>
        <div class="card-body py-2 small text-muted">
          Позиции закреплены за МОЛ, которые есть в файле, но самих позиций в файле нет.
          Подтвердите каждую строку — статус сменится на «{{ writeoffTarget?.name || 'На списание' }}», карточка останется в базе.
        </div>
        <div class="table-responsive">
          <table class="table table-sm mb-0 align-middle">
            <thead>
              <tr>
                <th>Наименование</th>
                <th>Инв. номер</th>
                <th>Штрих-код</th>
                <th>МОЛ</th>
                <th>Текущий статус</th>
                <th class="text-end">Действия</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="m in missing" :key="m.equipment_id"
                  :class="{ 'table-success': m.state === 'applied', 'table-light text-muted': m.state === 'skipped' }">
                <td class="small">
                  <RouterLink :to="{ path: `/equipment/${m.equipment_id}`, query: { from: 'import' } }">{{ m.name }}</RouterLink>
                  <div v-if="m.error" class="text-danger small">{{ m.error }}</div>
                </td>
                <td class="font-monospace small">{{ m.inventory_number || '—' }}</td>
                <td class="font-monospace small">{{ m.barcode || '—' }}</td>
                <td class="small">{{ m.assigned_user_name || '—' }}</td>
                <td class="small">{{ m.status_name || '—' }}</td>
                <td class="text-end">
                  <template v-if="m.state === 'pending' || m.state === 'error'">
                    <button class="btn btn-danger btn-sm me-1" :disabled="busy" @click="confirmMissing(m)">На удаление</button>
                    <button class="btn btn-outline-secondary btn-sm" :disabled="busy" @click="skipMissing(m)">Пропустить</button>
                  </template>
                  <span v-else-if="m.state === 'applied'" class="badge bg-danger">Помечено на удаление</span>
                  <span v-else-if="m.state === 'skipped'" class="badge bg-secondary">Пропущено</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Итоги -->
      <div class="card p-3">
        <h6 class="mb-2"><i class="bi bi-clipboard-data"></i> Итоги импорта</h6>
        <div class="d-flex flex-wrap gap-3 small">
          <span>Добавлено новых: <strong class="text-success">{{ createdCount }}</strong></span>
          <span>Изменено МОЛ: <strong class="text-primary">{{ molChangedCount }}</strong></span>
          <span>Изменено названий: <strong class="text-warning">{{ renamedCount }}</strong></span>
          <span>Изменено штрих-кодов: <strong class="text-info">{{ barcodeChangedCount }}</strong></span>
          <span>Нет в файле: <strong class="text-danger">{{ missing.length }}</strong></span>
          <span v-if="missingMarkedCount" class="text-danger">Помечено на удаление: <strong>{{ missingMarkedCount }}</strong></span>
          <span v-if="pendingUpdates" class="text-muted">Ожидают подтверждения: {{ pendingUpdates }}</span>
          <span v-if="waitingMol" class="text-muted">Строк без МОЛ: {{ waitingMol }}</span>
        </div>
        <div v-if="allDone" class="alert alert-success py-2 small mt-3 mb-0">
          <i class="bi bi-check-circle"></i> Импорт завершён
        </div>
      </div>
    </template>
  </div>
</template>
