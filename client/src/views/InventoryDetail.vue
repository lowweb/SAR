<script setup>
import { ref, computed, onMounted, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import api from '../api';
import { useAuthStore } from '../stores/auth';
import SearchableSelect from '../components/SearchableSelect.vue';

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const inv = ref(null);
const items = ref([]);
const loading = ref(true);
const error = ref('');
const savingIds = ref(new Set());

// Search & filters (case-insensitive, RU)
const search = ref('');
const filterMark = ref('');
const filterType = ref('');
const filterStatus = ref('');

// Sorting
const sortKey = ref('name');
const sortDir = ref(1);

const MARKS = {
  present:  { label: 'В наличии',    color: '#198754' },
  shortage: { label: 'Недостача',    color: '#fd7e14' },
  writeoff: { label: 'На списание',  color: '#dc3545' },
  clarify:  { label: 'На уточнении', color: '#6f42c1' }
};

const norm = (v) => String(v == null ? '' : v).toLocaleLowerCase('ru-RU');

const typeOptions = computed(() =>
  [...new Set(items.value.map(i => i.type_name).filter(Boolean))].map(t => ({ value: t, label: t }))
);
const statusOptions = computed(() =>
  [...new Set(items.value.map(i => i.status_name).filter(Boolean))].map(s => ({ value: s, label: s }))
);
const markOptions = Object.entries(MARKS).map(([key, m]) => ({ value: key, label: m.label }));
markOptions.unshift({ value: 'unchecked', label: 'Без отметки' });

const checkedCount = computed(() => items.value.filter(i => i.mark).length);

const visibleItems = computed(() => {
  let list = items.value;
  const q = norm(search.value.trim());
  if (q) {
    list = list.filter(it =>
      norm(it.name).includes(q) ||
      norm(it.barcode).includes(q) ||
      norm(it.serial_number).includes(q) ||
      norm(it.inventory_number).includes(q) ||
      norm(it.location).includes(q) ||
      norm(it.assigned_user_name).includes(q)
    );
  }
  if (filterMark.value === 'unchecked') list = list.filter(it => !it.mark);
  else if (filterMark.value) list = list.filter(it => it.mark === filterMark.value);
  if (filterType.value) list = list.filter(it => it.type_name === filterType.value);
  if (filterStatus.value) list = list.filter(it => it.status_name === filterStatus.value);

  const k = sortKey.value, dir = sortDir.value;
  return [...list].sort((a, b) => {
    let va = a[k], vb = b[k];
    if (k === 'mark') { va = a.mark ? MARKS[a.mark].label : ''; vb = b.mark ? MARKS[b.mark].label : ''; }
    const na = norm(va), nb = norm(vb);
    if (na < nb) return -1 * dir;
    if (na > nb) return 1 * dir;
    return 0;
  });
});

function setSort(key) {
  if (sortKey.value === key) sortDir.value = -sortDir.value;
  else { sortKey.value = key; sortDir.value = 1; }
}

function sortIcon(key) {
  if (sortKey.value !== key) return 'bi-arrow-down-up text-secondary';
  return sortDir.value === 1 ? 'bi-sort-down' : 'bi-sort-up';
}

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const { data } = await api.get(`/inventories/${route.params.id}`);
    inv.value = data;
    items.value = data.items;
    invComment.value = data.comment || '';
  } catch (e) {
    error.value = e.response?.data?.error || 'Ошибка загрузки инвентаризации';
  } finally {
    loading.value = false;
  }
}

// --- Общий комментарий к ведомости ---
const invComment = ref('');
const savingInvComment = ref(false);
let invCommentTimer = null;

function onInvCommentInput() {
  clearTimeout(invCommentTimer);
  invCommentTimer = setTimeout(async () => {
    savingInvComment.value = true;
    try {
      await api.put(`/inventories/${inv.value.id}`, { comment: invComment.value });
    } catch (e) {
      alert(e.response?.data?.error || 'Ошибка сохранения комментария');
    } finally {
      savingInvComment.value = false;
    }
  }, 600);
}

// --- Add equipment to inventory (surplus / late-found positions) ---
const addModalOpen = ref(false);
const addSearch = ref('');
const addResults = ref([]);
const addSelected = ref(new Set());
const addLoading = ref(false);
const addSaving = ref(false);

async function openAddModal() {
  addModalOpen.value = true;
  addSearch.value = '';
  addSelected.value = new Set();
  await searchEquipmentToAdd();
}

async function searchEquipmentToAdd() {
  addLoading.value = true;
  try {
    const params = { limit: 50 };
    if (addSearch.value.trim()) params.search = addSearch.value.trim();
    const { data } = await api.get('/equipment', { params });
    const list = Array.isArray(data) ? data : (data.items || data.data || []);
    const inInv = new Set(items.value.map(i => i.equipment_id));
    addResults.value = list.filter(e => !inInv.has(e.id));
  } catch (e) {
    alert(e.response?.data?.error || 'Ошибка поиска оборудования');
  } finally {
    addLoading.value = false;
  }
}

function toggleAdd(id) {
  const s = new Set(addSelected.value);
  s.has(id) ? s.delete(id) : s.add(id);
  addSelected.value = s;
}

async function confirmAdd() {
  if (!addSelected.value.size) return;
  addSaving.value = true;
  let added = 0, failed = 0;
  for (const id of addSelected.value) {
    try {
      await api.post(`/inventories/${inv.value.id}/items`, { equipment_id: id });
      added++;
    } catch (e) { failed++; }
  }
  addSaving.value = false;
  addModalOpen.value = false;
  if (failed) alert(`Добавлено: ${added}, ошибок: ${failed}`);
  await load();
}

let saveTimers = {};
async function setMark(item, mark) {
  const newMark = item.mark === mark ? null : mark;
  item.mark = newMark;
  // debounce persistence
  clearTimeout(saveTimers[item.equipment_id]);
  saveTimers[item.equipment_id] = setTimeout(async () => {
    savingIds.value = new Set([...savingIds.value, item.equipment_id]);
    try {
      await api.put(`/inventories/${inv.value.id}`, {
        marks: [{ equipment_id: item.equipment_id, mark: newMark, comment: item.comment ?? '' }]
      });
    } catch (e) {
      alert(e.response?.data?.error || 'Ошибка сохранения отметки');
    } finally {
      const s = new Set(savingIds.value);
      s.delete(item.equipment_id);
      savingIds.value = s;
    }
  }, 250);
}

let commentTimers = {};
function onCommentInput(item) {
  clearTimeout(commentTimers[item.equipment_id]);
  commentTimers[item.equipment_id] = setTimeout(async () => {
    savingIds.value = new Set([...savingIds.value, item.equipment_id]);
    try {
      await api.put(`/inventories/${inv.value.id}`, {
        marks: [{ equipment_id: item.equipment_id, mark: item.mark || null, comment: item.comment ?? '' }]
      });
    } catch (e) {
      alert(e.response?.data?.error || 'Ошибка сохранения комментария');
    } finally {
      const s = new Set(savingIds.value);
      s.delete(item.equipment_id);
      savingIds.value = s;
    }
  }, 600);
}

async function complete() {
  const unchecked = items.value.length - checkedCount.value;
  const msg = unchecked > 0
    ? `Проставлено ${checkedCount.value} из ${items.value.length} позиций (${unchecked} без отметки).\nЗавершить инвентаризацию?`
    : 'Все позиции проверены. Завершить инвентаризацию?';
  if (!confirm(msg)) return;
  try {
    await api.post(`/inventories/${inv.value.id}/complete`);
    await load();
  } catch (e) {
    alert(e.response?.data?.error || 'Ошибка завершения');
  }
}

async function reopen() {
  try {
    await api.post(`/inventories/${inv.value.id}/reopen`);
    await load();
  } catch (e) {
    alert(e.response?.data?.error || 'Ошибка');
  }
}

function resetFilters() {
  search.value = '';
  filterMark.value = '';
  filterType.value = '';
  filterStatus.value = '';
}

onMounted(load);
watch(() => route.params.id, load);
</script>

<template>
  <div v-if="loading" class="text-center py-5"><div class="spinner-border text-primary"></div></div>
  <div v-else-if="error" class="alert alert-danger">{{ error }}</div>
  <div v-else-if="inv">
    <div class="top-bar">
      <h1><i class="bi bi-clipboard-check"></i> Инвентаризация №{{ inv.id }}</h1>
      <div class="d-flex gap-2 flex-wrap">
        <button v-if="inv.status !== 'completed' && auth.isAdmin" class="btn btn-outline-primary btn-sm" @click="openAddModal">
          <i class="bi bi-plus-lg"></i> Добавить оборудование
        </button>
        <button class="btn btn-outline-secondary btn-sm" @click="router.push('/inventory')">
          <i class="bi bi-arrow-left"></i> К журналу
        </button>
      </div>
    </div>

    <div class="card mb-3">
      <div class="card-body py-3">
        <div class="row g-2 align-items-center">
          <div class="col-md-3">
            <div class="small text-muted">МОЛ</div>
            <div class="fw-medium">{{ inv.mol_name }}</div>
            <div class="small text-muted">{{ inv.department_name || '' }}</div>
          </div>
          <div class="col-md-2">
            <div class="small text-muted">Дата начала</div>
            <div>{{ inv.started_at }}</div>
          </div>
          <div class="col-md-2">
            <div class="small text-muted">Завершена</div>
            <div>{{ inv.completed_at || '—' }}</div>
          </div>
          <div class="col-md-3">
            <div class="small text-muted">Проверено позиций</div>
            <div class="fw-medium">{{ checkedCount }} / {{ items.length }}</div>
            <div class="progress mt-1" style="height:6px">
              <div class="progress-bar bg-success" :style="{ width: (items.length ? Math.round(checkedCount * 100 / items.length) : 0) + '%' }"></div>
            </div>
          </div>
          <div class="col-md-2 text-md-end">
            <span v-if="inv.status === 'completed'" class="status-badge" style="background:#198754">Завершена</span>
            <span v-else class="status-badge" style="background:#0d6efd">В процессе</span>
          </div>
        </div>
      </div>
    </div>

    <!-- Общий комментарий к ведомости -->
    <div class="card mb-3">
      <div class="card-body py-3">
        <div class="d-flex justify-content-between align-items-center mb-1">
          <label class="small fw-medium mb-0">
            <i class="bi bi-chat-left-text"></i> Общий комментарий к ведомости
          </label>
          <span v-if="savingInvComment" class="small text-muted"><i class="bi bi-arrow-repeat spin"></i> сохранение…</span>
        </div>
        <textarea v-if="inv.status !== 'completed' && auth.isAdmin"
                  v-model="invComment" class="form-control form-control-sm" rows="2" maxlength="1000"
                  placeholder="Комментарий ко всей инвентаризационной ведомости..."
                  @input="onInvCommentInput"></textarea>
        <div v-else class="small" :class="invComment ? '' : 'text-muted'">{{ invComment || '—' }}</div>
      </div>
    </div>

    <!-- Search & filters -->
    <div class="filter-bar mb-3">
      <div class="row g-2 align-items-end">
        <div class="col-md-4">
          <label class="form-label small fw-medium mb-1">Поиск</label>
          <input v-model="search" type="text" class="form-control form-control-sm"
                 placeholder="Название, штрих-код, серийный, инв. номер...">
        </div>
        <div class="col-md-2">
          <label class="form-label small fw-medium mb-1">Отметка</label>
          <SearchableSelect v-model="filterMark" :options="markOptions" />
        </div>
        <div class="col-md-2">
          <label class="form-label small fw-medium mb-1">Тип</label>
          <SearchableSelect v-model="filterType" :options="typeOptions" />
        </div>
        <div class="col-md-2">
          <label class="form-label small fw-medium mb-1">Статус</label>
          <SearchableSelect v-model="filterStatus" :options="statusOptions" />
        </div>
        <div class="col-md-2">
          <button class="btn btn-sm btn-outline-secondary w-100" @click="resetFilters">Сбросить</button>
        </div>
      </div>
    </div>

    <!-- Table -->
    <div class="card p-0 overflow-hidden mb-4">
      <div class="table-responsive">
        <table class="table table-hover mb-0 align-middle">
          <thead>
            <tr>
              <th style="cursor:pointer" @click="setSort('name')">Название <i class="bi" :class="sortIcon('name')"></i></th>
              <th style="cursor:pointer" @click="setSort('barcode')">Штрих-код <i class="bi" :class="sortIcon('barcode')"></i></th>
              <th style="cursor:pointer" @click="setSort('inventory_number')">Инв. номер <i class="bi" :class="sortIcon('inventory_number')"></i></th>
              <th style="cursor:pointer" @click="setSort('serial_number')">Серийный № <i class="bi" :class="sortIcon('serial_number')"></i></th>
              <th style="cursor:pointer" @click="setSort('type_name')">Тип <i class="bi" :class="sortIcon('type_name')"></i></th>
              <th style="cursor:pointer" @click="setSort('status_name')">Статус <i class="bi" :class="sortIcon('status_name')"></i></th>
              <th style="cursor:pointer" @click="setSort('assigned_user_name')">Владелец <i class="bi" :class="sortIcon('assigned_user_name')"></i></th>
              <th style="cursor:pointer" @click="setSort('location')">Расположение <i class="bi" :class="sortIcon('location')"></i></th>
              <th style="cursor:pointer" @click="setSort('mark')">Отметка <i class="bi" :class="sortIcon('mark')"></i></th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="!visibleItems.length">
              <td colspan="9" class="text-center py-5 text-muted">Позиции не найдены</td>
            </tr>
            <tr v-for="item in visibleItems" :key="item.equipment_id"
                :class="{ 'row-checked': !!item.mark }" :style="item.mark ? 'opacity:.55' : ''">
              <td class="fw-medium cursor-pointer" data-label="Название" @click="router.push(`/equipment/${item.equipment_id}`)">
                {{ item.name }}
                <i v-if="savingIds.has(item.equipment_id)" class="bi bi-arrow-repeat spin small text-primary ms-1"></i>
              </td>
              <td class="font-monospace small" data-label="Штрих-код">{{ item.barcode }}</td>
              <td class="font-monospace small" data-label="Инв. номер">{{ item.inventory_number || '—' }}</td>
              <td class="small" data-label="Серийный №">{{ item.serial_number || '—' }}</td>
              <td data-label="Тип">{{ item.type_name }}</td>
              <td data-label="Статус">
                <span class="status-badge" :style="{ background: item.status_color }">{{ item.status_name }}</span>
              </td>
              <td data-label="Владелец">{{ item.assigned_user_name || '—' }}</td>
              <td data-label="Расположение"><small>{{ item.location || '—' }}</small></td>
              <td class="mark-cell" data-label="Отметка" @click.stop>
                <template v-if="inv.status !== 'completed'">
                  <div class="d-flex align-items-center gap-1">
                    <div class="btn-group btn-group-sm mark-btns">
                      <button v-for="(m, key) in MARKS" :key="key"
                              class="btn"
                              :class="item.mark === key ? 'btn-light' : 'btn-outline-secondary'"
                              :style="item.mark === key ? { background: m.color, borderColor: m.color, color: '#fff' } : {}"
                              @click="setMark(item, key)">
                        {{ m.label }}
                      </button>
                    </div>
                    <button v-if="item.mark" class="btn btn-sm btn-outline-danger unmark-btn"
                            title="Снять отметку" @click="setMark(item, item.mark)">
                      <i class="bi bi-x-lg"></i>
                    </button>
                  </div>
                  <input v-model="item.comment" type="text" class="form-control form-control-sm mt-1 comment-input"
                         maxlength="200" placeholder="Комментарий..."
                         @input="onCommentInput(item)" @click.stop>
                </template>
                <template v-else>
                  <span v-if="item.mark" class="badge" :style="{ background: MARKS[item.mark].color }">{{ MARKS[item.mark].label }}</span>
                  <span v-else class="text-muted small">без отметки</span>
                  <div v-if="item.comment" class="small text-muted mt-1"><i class="bi bi-chat-left-text"></i> {{ item.comment }}</div>
                </template>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="d-flex justify-content-between align-items-center mb-5">
      <div class="small text-muted">
        Проверено {{ checkedCount }} из {{ items.length }}
        <template v-if="inv.status === 'completed' && inv.completed_at"> · Завершена {{ inv.completed_at }}</template>
      </div>
      <div class="d-flex gap-2">
        <button v-if="inv.status === 'completed' && auth.isAdmin" class="btn btn-outline-warning btn-sm" @click="reopen">
          <i class="bi bi-arrow-counterclockwise"></i> Возобновить (редактировать)
        </button>
        <button v-if="inv.status !== 'completed' && auth.isAdmin" class="btn btn-success btn-lg" @click="complete">
          <i class="bi bi-check2-circle"></i> Завершить инвентаризацию
        </button>
      </div>
    </div>
  </div>

  <!-- Add equipment modal -->
  <div v-if="addModalOpen" class="modal-overlay" @click.self="addModalOpen = false">
    <div class="modal-panel card">
      <div class="card-header d-flex justify-content-between align-items-center">
        <span class="fw-medium"><i class="bi bi-plus-circle"></i> Добавить оборудование в ведомость</span>
        <button class="btn-close" @click="addModalOpen = false"></button>
      </div>
      <div class="card-body">
        <div class="input-group input-group-sm mb-2">
          <input v-model="addSearch" type="text" class="form-control"
                 placeholder="Поиск по названию, штрих-коду, инв. номеру..."
                 @keyup.enter="searchEquipmentToAdd">
          <button class="btn btn-outline-primary" @click="searchEquipmentToAdd">
            <i class="bi bi-search"></i>
          </button>
        </div>
        <div class="small text-muted mb-2">
          Выбрано: {{ addSelected.size }} · Показано: {{ addResults.length }}
        </div>
        <div v-if="addLoading" class="text-center py-4"><div class="spinner-border spinner-border-sm text-primary"></div></div>
        <div v-else-if="!addResults.length" class="text-center py-4 text-muted">Ничего не найдено</div>
        <div v-else class="add-list">
          <label v-for="e in addResults" :key="e.id" class="add-item d-flex align-items-center gap-2">
            <input type="checkbox" class="form-check-input"
                   :checked="addSelected.has(e.id)" @change="toggleAdd(e.id)">
            <span class="fw-medium">{{ e.name }}</span>
            <span class="font-monospace small text-muted ms-auto">{{ e.barcode || e.inventory_number || '' }}</span>
          </label>
        </div>
      </div>
      <div class="card-footer d-flex justify-content-end gap-2">
        <button class="btn btn-sm btn-outline-secondary" @click="addModalOpen = false">Отмена</button>
        <button class="btn btn-sm btn-primary" :disabled="!addSelected.size || addSaving" @click="confirmAdd">
          <span v-if="addSaving" class="spinner-border spinner-border-sm me-1"></span>
          Добавить ({{ addSelected.size }})
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.spin {
  display: inline-block;
  animation: spin 1s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }
.cursor-pointer { cursor: pointer; }
tr.row-checked td { transition: opacity .2s ease; }
.unmark-btn { line-height: 1; }

/* --- Modal --- */
.modal-overlay {
  position: fixed; inset: 0; z-index: 1050;
  background: rgba(0,0,0,.5);
  display: flex; align-items: center; justify-content: center;
  padding: 1rem;
}
.modal-panel { max-width: 640px; width: 100%; max-height: 85vh; display: flex; flex-direction: column; }
.add-list { overflow-y: auto; max-height: 50vh; }
.add-item {
  padding: .45rem .5rem; border-radius: .375rem; cursor: pointer;
}
.add-item:hover { background: var(--bs-primary-bg-subtle, #eef4ff); }

/* --- Mobile / adaptive layout for inventory --- */
@media (max-width: 768px) {
  .top-bar { flex-wrap: wrap; gap: .5rem; }
  .top-bar h1 { font-size: 1.15rem; }
  .filter-bar .row > [class*="col-md"] { flex: 0 0 100%; max-width: 100%; }

  .table-responsive thead { display: none; }
  .table-responsive table,
  .table-responsive tbody,
  .table-responsive tr,
  .table-responsive td { display: block; width: 100%; }
  .table-responsive tr {
    border: 1px solid var(--bs-border-color, #dee2e6);
    border-radius: .5rem; margin-bottom: .6rem; padding: .35rem .6rem;
    background: #fff;
  }
  .table-responsive td {
    display: flex; align-items: center; justify-content: space-between; gap: .75rem;
    border: none !important; padding: .3rem 0 !important; text-align: right;
  }
  .table-responsive td::before {
    content: attr(data-label);
    font-weight: 600; color: var(--bs-secondary-color, #6c757d);
    text-align: left; flex: 0 0 auto;
  }
  .table-responsive td.mark-cell { display: block; text-align: left; }
  .table-responsive td.mark-cell::before { display: block; margin-bottom: .3rem; }
  .mark-btns { display: flex; flex-wrap: wrap; flex: 1 1 auto; }
  .mark-btns .btn { flex: 1 1 auto; font-size: .75rem; padding: .25rem .4rem; }
  .unmark-btn { flex: 0 0 auto; padding: .25rem .45rem; }
  .comment-input { font-size: .85rem; }
}
</style>
