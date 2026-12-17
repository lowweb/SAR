<script setup>
import { ref, onMounted } from 'vue';
import api from '../api';
import { useRouter } from 'vue-router';
import { useReferencesStore } from '../stores/references';
import { useAuthStore } from '../stores/auth';

const router = useRouter();
const refs = useReferencesStore();
const auth = useAuthStore();

const inventories = ref([]);
const loading = ref(true);
const error = ref('');

const showCreateModal = ref(false);
const createForm = ref({ mol_user_id: '', title: '' });
const createError = ref('');
const creating = ref(false);

function fmtDate(s) {
  if (!s) return '—';
  const d = new Date(String(s).replace(' ', 'T') + (String(s).includes('Z') || String(s).includes('+') ? '' : 'Z'));
  return isNaN(d) ? s : d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

async function load() {
  loading.value = true;
  error.value = '';
  try {
    await refs.loadAll();
    const { data } = await api.get('/inventories');
    inventories.value = data;
  } catch (e) {
    error.value = e.response?.data?.error || 'Ошибка загрузки журнала';
  } finally {
    loading.value = false;
  }
}

function openCreate() {
  createForm.value = { mol_user_id: '', title: '' };
  createError.value = '';
  showCreateModal.value = true;
}

async function createInventory() {
  createError.value = '';
  if (!createForm.value.mol_user_id) {
    createError.value = 'Выберите материально ответственное лицо';
    return;
  }
  creating.value = true;
  try {
    const { data } = await api.post('/inventories', {
      mol_user_id: Number(createForm.value.mol_user_id),
      title: createForm.value.title || undefined
    });
    showCreateModal.value = false;
    await load();
    router.push(`/inventory/${data.id}`);
  } catch (e) {
    createError.value = e.response?.data?.error || 'Ошибка создания инвентаризации';
    if (e.response?.data?.inventory_id) {
      showCreateModal.value = false;
      router.push(`/inventory/${e.response.data.inventory_id}`);
    }
  } finally {
    creating.value = false;
  }
}

async function removeInventory(inv) {
  if (!confirm(`Удалить инвентаризацию №${inv.id} (${inv.mol_name})?`)) return;
  try {
    await api.delete(`/inventories/${inv.id}`);
    await load();
  } catch (e) {
    alert(e.response?.data?.error || 'Ошибка удаления');
  }
}

onMounted(load);
</script>

<template>
  <div>
    <div class="top-bar">
      <h1><i class="bi bi-clipboard-check"></i> Инвентаризационная ведомость</h1>
      <button v-if="auth.isAdmin" class="btn btn-primary btn-sm create-btn" @click="openCreate">
        <i class="bi bi-plus-lg"></i> Новая инвентаризация
      </button>
    </div>

    <div v-if="error" class="alert alert-danger">{{ error }}</div>

    <div class="card p-0 overflow-hidden">
      <div class="table-responsive">
        <table class="table table-hover mb-0">
          <thead>
            <tr>
              <th>№</th>
              <th>МОЛ</th>
              <th>Подотчётное лицо / подразделение</th>
              <th>Дата начала</th>
              <th>Дата завершения</th>
              <th>Проверено позиций</th>
              <th>Результат</th>
              <th>Статус</th>
              <th v-if="auth.isAdmin"></th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="loading">
              <td colspan="9" class="text-center py-5"><div class="spinner-border text-primary"></div></td>
            </tr>
            <tr v-else-if="!inventories.length">
              <td colspan="9" class="text-center py-5 text-muted">Инвентаризаций ещё не проводилось</td>
            </tr>
            <tr v-for="inv in inventories" :key="inv.id" class="inv-row" style="cursor:pointer"
                @click="$router.push(`/inventory/${inv.id}`)">
              <td class="cell-id" data-label="№">{{ inv.id }}</td>
              <td class="fw-medium cell-mol" data-label="МОЛ">{{ inv.mol_name }}</td>
              <td class="cell-department" data-label="Подразделение"><small class="text-muted">{{ inv.department_name || '—' }}</small></td>
              <td class="cell-date" data-label="Дата начала">{{ fmtDate(inv.started_at) }}</td>
              <td class="cell-date" data-label="Завершена">{{ fmtDate(inv.completed_at) }}</td>
              <td class="cell-progress" data-label="Проверено">
                <span class="fw-medium">{{ inv.checked_items }}</span> / {{ inv.total_items }}
                <div class="progress" style="height:4px; width:80px;" v-if="inv.total_items">
                  <div class="progress-bar bg-success" :style="{ width: (inv.total_items ? Math.round(inv.checked_items * 100 / inv.total_items) : 0) + '%' }"></div>
                </div>
              </td>
              <td class="small cell-result" data-label="Результат">
                <span v-if="inv.present_count" class="badge bg-success-subtle text-success me-1">В наличии: {{ inv.present_count }}</span>
                <span v-if="inv.shortage_count" class="badge bg-warning-subtle text-warning-emphasis me-1">Недостача: {{ inv.shortage_count }}</span>
                <span v-if="inv.writeoff_count" class="badge bg-danger-subtle text-danger">На списание: {{ inv.writeoff_count }}</span>
                <span v-if="!inv.checked_items" class="text-muted">—</span>
              </td>
              <td class="cell-status" data-label="Статус">
                <span v-if="inv.status === 'completed'" class="status-badge" style="background:#198754">Завершена</span>
                <span v-else class="status-badge" style="background:#0d6efd">В процессе</span>
              </td>
              <td v-if="auth.isAdmin" class="cell-actions" data-label="Действия" @click.stop>
                <button class="btn btn-outline-danger btn-sm" @click="removeInventory(inv)" title="Удалить">
                  <i class="bi bi-trash"></i>
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- Create modal -->
    <div v-if="showCreateModal" class="modal show d-block" style="background:rgba(0,0,0,0.5)" @click.self="showCreateModal = false">
      <div class="modal-dialog modal-dialog-centered">
        <div class="modal-content">
          <div class="modal-header">
            <h5 class="modal-title">Новая инвентаризация</h5>
            <button type="button" class="btn-close" @click="showCreateModal = false"></button>
          </div>
          <div class="modal-body">
            <div v-if="createError" class="alert alert-danger small py-2">{{ createError }}</div>
            <div class="mb-3">
              <label class="form-label small fw-medium">Материально ответственное лицо *</label>
              <select v-model="createForm.mol_user_id" class="form-select form-select-sm">
                <option value="">Выберите МОЛ</option>
                <option v-for="u in refs.users" :key="u.id" :value="u.id">{{ u.full_name }}</option>
              </select>
            </div>
            <div class="mb-3">
              <label class="form-label small fw-medium">Название (необязательно)</label>
              <input v-model="createForm.title" class="form-control form-control-sm" placeholder="Например: Итоговая инвентаризация 2026">
            </div>
            <div class="alert alert-info small py-2 mb-0">
              При создании будет загружен список оборудования, закреплённого за выбранным МОЛ.
            </div>
          </div>
          <div class="modal-footer">
            <button class="btn btn-secondary btn-sm" @click="showCreateModal = false">Отмена</button>
            <button class="btn btn-primary btn-sm" @click="createInventory" :disabled="creating">
              <span v-if="creating" class="spinner-border spinner-border-sm me-1"></span>Создать
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.create-btn { white-space: nowrap; }

/* --- Мобильный вид: таблица превращается в карточки --- */
@media (max-width: 768px) {
  .create-btn { width: 100%; }

  .table-responsive { overflow: visible; }
  .table-responsive thead { display: none; }

  .table-responsive table,
  .table-responsive tbody,
  .table-responsive tr,
  .table-responsive td { display: block; width: 100%; }

  .table-responsive tr.inv-row {
    border: 1px solid var(--bs-border-color, #dee2e6);
    border-radius: .5rem;
    margin-bottom: .6rem;
    padding: .35rem .65rem;
    background: #fff;
  }
  .table-responsive tr.inv-row td {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: .75rem;
    border: none !important;
    padding: .28rem 0 !important;
    text-align: right;
    word-break: break-word;
  }
  .table-responsive tr.inv-row td::before {
    content: attr(data-label);
    font-weight: 600;
    color: var(--bs-secondary-color, #6c757d);
    flex: 0 0 auto;
    text-align: left;
  }

  .table-responsive tr.inv-row td.cell-id {
    padding-bottom: 0 !important;
    font-size: .8rem;
    color: var(--bs-secondary-color, #6c757d);
  }
  .table-responsive tr.inv-row td.cell-mol {
    padding-top: 0 !important;
    font-size: 1.05rem;
  }

  .table-responsive tr.inv-row td.cell-progress { flex-wrap: wrap; justify-content: flex-end; }
  .table-responsive tr.inv-row td.cell-progress::before { margin-right: auto; }

  .table-responsive tr.inv-row td.cell-result {
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: .3rem;
  }
  .table-responsive tr.inv-row td.cell-result::before { margin-right: auto; }

  .table-responsive tr.inv-row td.cell-actions { justify-content: flex-end; }
  .table-responsive tr.inv-row td.cell-actions::before { content: ''; }
  .table-responsive tr.inv-row td.cell-actions .btn { padding: .25rem .6rem; }
}
</style>
