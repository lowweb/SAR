<script setup>
import { ref, computed, onMounted, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import api from '../api';
import { useAuthStore } from '../stores/auth';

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
  present:  { label: 'В наличии',   color: '#198754' },
  shortage: { label: 'Недостача',   color: '#fd7e14' },
  writeoff: { label: 'На списание', color: '#dc3545' }
};

const norm = (v) => String(v == null ? '' : v).toLocaleLowerCase('ru-RU');

const typeOptions = computed(() =>
  [...new Set(items.value.map(i => i.type_name).filter(Boolean))]
);
const statusOptions = computed(() =>
  [...new Set(items.value.map(i => i.status_name).filter(Boolean))]
);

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
  } catch (e) {
    error.value = e.response?.data?.error || 'Ошибка загрузки инвентаризации';
  } finally {
    loading.value = false;
  }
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
        marks: [{ equipment_id: item.equipment_id, mark: newMark }]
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
      <button class="btn btn-outline-secondary btn-sm" @click="router.push('/inventory')">
        <i class="bi bi-arrow-left"></i> К журналу
      </button>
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
          <select v-model="filterMark" class="form-select form-select-sm">
            <option value="">Все</option>
            <option value="unchecked">Без отметки</option>
            <option value="present">В наличии</option>
            <option value="shortage">Недостача</option>
            <option value="writeoff">На списание</option>
          </select>
        </div>
        <div class="col-md-2">
          <label class="form-label small fw-medium mb-1">Тип</label>
          <select v-model="filterType" class="form-select form-select-sm">
            <option value="">Все</option>
            <option v-for="t in typeOptions" :key="t" :value="t">{{ t }}</option>
          </select>
        </div>
        <div class="col-md-2">
          <label class="form-label small fw-medium mb-1">Статус</label>
          <select v-model="filterStatus" class="form-select form-select-sm">
            <option value="">Все</option>
            <option v-for="s in statusOptions" :key="s" :value="s">{{ s }}</option>
          </select>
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
              <td class="fw-medium cursor-pointer" @click="router.push(`/equipment/${item.equipment_id}`)">
                {{ item.name }}
                <i v-if="savingIds.has(item.equipment_id)" class="bi bi-arrow-repeat spin small text-primary ms-1"></i>
              </td>
              <td class="font-monospace small">{{ item.barcode }}</td>
              <td class="font-monospace small">{{ item.inventory_number || '—' }}</td>
              <td class="small">{{ item.serial_number || '—' }}</td>
              <td>{{ item.type_name }}</td>
              <td>
                <span class="status-badge" :style="{ background: item.status_color }">{{ item.status_name }}</span>
              </td>
              <td>{{ item.assigned_user_name || '—' }}</td>
              <td><small>{{ item.location || '—' }}</small></td>
              <td @click.stop>
                <div v-if="inv.status !== 'completed'" class="btn-group btn-group-sm">
                  <button v-for="(m, key) in MARKS" :key="key"
                          class="btn"
                          :class="item.mark === key ? 'btn-light' : 'btn-outline-secondary'"
                          :style="item.mark === key ? { background: m.color, borderColor: m.color, color: '#fff' } : {}"
                          @click="setMark(item, key)">
                    {{ m.label }}
                  </button>
                </div>
                <span v-else-if="item.mark" class="badge" :style="{ background: MARKS[item.mark].color }">{{ MARKS[item.mark].label }}</span>
                <span v-else class="text-muted small">без отметки</span>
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
</template>

<style scoped>
.spin {
  display: inline-block;
  animation: spin 1s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }
.cursor-pointer { cursor: pointer; }
tr.row-checked td { transition: opacity .2s ease; }
</style>
