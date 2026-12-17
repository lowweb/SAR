// Троттлинг-дебаунс для поиска: склеивает серию быстрых вводов в один запрос,
// но при непрерывном наборе всё равно отпускает запрос не реже maxWait,
// поддерживает немедленный flush (Enter, сканер ШК) и отмену.
export function createSearchDebounce(callback, { wait = 400, maxWait = 1500 } = {}) {
  let timer = null;
  let pending = false;
  let burstStart = 0;
  let lastRunAt = 0;

  function invoke() {
    timer = null;
    if (!pending) return;
    pending = false;
    lastRunAt = Date.now();
    callback();
  }

  function schedule() {
    if (!pending) burstStart = Date.now();
    pending = true;
    const anchor = Math.max(burstStart, lastRunAt);
    const delay = Math.min(wait, Math.max(0, maxWait - (Date.now() - anchor)));
    clearTimeout(timer);
    timer = setTimeout(invoke, delay);
  }

  schedule.flush = () => {
    clearTimeout(timer);
    invoke();
  };

  schedule.cancel = () => {
    clearTimeout(timer);
    timer = null;
    pending = false;
  };

  return schedule;
}
