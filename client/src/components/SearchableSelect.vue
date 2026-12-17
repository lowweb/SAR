<script setup>
import { ref, computed, nextTick, onMounted, onBeforeUnmount } from 'vue';

const props = defineProps({
  modelValue: { type: [String, Number], default: '' },
  options: { type: Array, default: () => [] }, // [{ value, label }]
  size: { type: String, default: 'sm' } // sm | default
});
const emit = defineEmits(['update:modelValue', 'change']);

const open = ref(false);
const query = ref('');
const activeIndex = ref(0);
const root = ref(null);
const input = ref(null);
const listEl = ref(null);

const norm = (v) => String(v == null ? '' : v).toLocaleLowerCase('ru-RU');
const sameValue = (a, b) => a === b || String(a) === String(b);

const selectedLabel = computed(() => {
  if (props.modelValue === '' || props.modelValue == null) return 'Все';
  const o = props.options.find(o => sameValue(o.value, props.modelValue));
  return o ? o.label : String(props.modelValue);
});

const filteredOptions = computed(() => {
  const q = norm(query.value.trim());
  return q ? props.options.filter(o => norm(o.label).includes(q)) : props.options;
});

const allItems = computed(() => [
  { value: '', label: 'Все' },
  ...filteredOptions.value
]);

function openDropdown() {
  open.value = true;
  query.value = '';
  activeIndex.value = 0;
  nextTick(() => input.value && input.value.focus());
}

function toggle() {
  open.value ? close() : openDropdown();
}

function close() {
  open.value = false;
}

function select(opt) {
  emit('update:modelValue', opt.value);
  emit('change', opt.value);
  close();
}

function onKeydown(e) {
  if (!open.value) return;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    activeIndex.value = Math.min(activeIndex.value + 1, allItems.value.length - 1);
    scrollActiveIntoView();
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    activeIndex.value = Math.max(activeIndex.value - 1, 0);
    scrollActiveIntoView();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const opt = allItems.value[activeIndex.value];
    if (opt) select(opt);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    close();
  } else if (e.key === 'Tab') {
    close();
  }
}

function onQueryInput() {
  activeIndex.value = 0;
}

function scrollActiveIntoView() {
  nextTick(() => {
    const el = listEl.value && listEl.value.querySelector('.ss-option.active');
    if (el) el.scrollIntoView({ block: 'nearest' });
  });
}

function highlight(label) {
  const q = query.value.trim();
  if (!q) return [{ text: String(label), hit: false }];
  const idx = norm(label).indexOf(norm(q));
  if (idx === -1) return [{ text: String(label), hit: false }];
  return [
    { text: String(label).slice(0, idx), hit: false },
    { text: String(label).slice(idx, idx + q.length), hit: true },
    { text: String(label).slice(idx + q.length), hit: false }
  ];
}

function onOutsideClick(e) {
  if (root.value && !root.value.contains(e.target)) close();
}

onMounted(() => document.addEventListener('mousedown', onOutsideClick));
onBeforeUnmount(() => document.removeEventListener('mousedown', onOutsideClick));
</script>

<template>
  <div ref="root" class="searchable-select" @keydown="onKeydown">
    <button type="button"
            class="ss-toggle"
            :class="['form-control', 'form-control-' + size, size === 'default' ? 'form-control-lg' : '']"
            :aria-expanded="open"
            @click="toggle">
      <span class="ss-value" :class="{ 'text-muted': modelValue === '' || modelValue == null }">{{ selectedLabel }}</span>
      <i class="bi bi-chevron-down ss-caret"></i>
    </button>

    <div v-if="open" class="ss-dropdown card shadow-sm">
      <div class="ss-search">
        <input ref="input" v-model="query" type="text" class="form-control"
               placeholder="Поиск..." autocomplete="off"
               @input="onQueryInput">
      </div>
      <ul ref="listEl" class="ss-list list-unstyled mb-0">
        <li v-if="!allItems.length" class="ss-empty text-muted">Ничего не найдено</li>
        <li v-for="(opt, i) in allItems" :key="String(opt.value) + i"
            class="ss-option"
            :class="{ active: i === activeIndex, selected: sameValue(opt.value, modelValue) }"
            @mouseenter="activeIndex = i"
            @mousedown.prevent="select(opt)">
          <template v-for="(part, pi) in highlight(opt.label)" :key="pi">
            <mark v-if="part.hit" class="ss-hit">{{ part.text }}</mark>
            <span v-else>{{ part.text }}</span>
          </template>
          <i v-if="sameValue(opt.value, modelValue)" class="bi bi-check2 ms-auto"></i>
        </li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.searchable-select {
  position: relative;
}
.ss-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: .5rem;
  text-align: left;
  cursor: pointer;
  padding-right: 1.6rem;
  background-image: none; /* убираем стандартную стрелку Bootstrap */
}
.ss-value {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ss-caret {
  position: absolute;
  right: .6rem;
  font-size: .75rem;
  color: var(--bs-secondary-color, #6c757d);
  pointer-events: none;
}
.ss-dropdown {
  position: absolute;
  z-index: 1060;
  top: calc(100% + 2px);
  left: 0;
  right: 0;
  min-width: 100%;
  max-height: 300px;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--bs-border-color, #dee2e6);
}
.ss-search {
  padding: .35rem .5rem;
  border-bottom: 1px solid var(--bs-border-color, #dee2e6);
}
.ss-search .form-control {
  font-size: .85rem;
  padding: .2rem .5rem;
}
.ss-list {
  overflow-y: auto;
  max-height: 240px;
  padding: .25rem 0;
}
.ss-option {
  display: flex;
  align-items: center;
  gap: .25rem;
  padding: .3rem .6rem;
  font-size: .875rem;
  cursor: pointer;
}
.ss-option.active {
  background: var(--bs-secondary-bg, #f1f3f5);
}
.ss-option.selected {
  font-weight: 600;
}
.ss-hit {
  background: #fff3cd;
  padding: 0;
  border-radius: .15rem;
}
.ss-empty {
  padding: .5rem .6rem;
  font-size: .85rem;
  text-align: center;
}
</style>