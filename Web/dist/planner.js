function shiftedDay(day, offset) {
  const result = new Date(day);
  result.setDate(result.getDate() + offset);
  return result;
}

function reviewSchedule(exam, today) {
  const stages = [
    { days: 14, name: 'Organizar', steps: ['Enumerar los temas', 'Localizar ejercicios y apuntes'] },
    { days: 7, name: 'Recordar', steps: ['Explicar los conceptos sin mirar', 'Anotar las dudas'] },
    { days: 3, name: 'Practicar', steps: ['Hacer un simulacro cronometrado', 'Corregir los errores'] },
    { days: 1, name: 'Repasar', steps: ['Resolver las dudas pendientes', 'Repetir los ejercicios difíciles'] }
  ];
  const start = dateKey(today);
  const candidates = stages.map((stage, index) => ({
    ...stage, source: 'exam:' + exam.id + ':' + index, day: dateKey(shiftedDay(exam.date, -stage.days))
  }));
  const sessions = candidates.filter(stage => stage.day >= start);
  if (!sessions.length && exam.date >= today) sessions.push({ ...candidates[3], day: start });
  return sessions;
}

function taskMatches(task, filter, today) {
  if (filter === 'all') return true;
  if (filter === 'done') return task.done;
  if (task.done) return false;
  const key = dateKey(today);
  switch (filter) {
    case 'today': return task.day === key;
    case 'soon': return task.day >= key && task.day < dateKey(shiftedDay(today, 7)) &&
      (!task.time || new Date(task.day + 'T' + task.time) >= today);
    case 'late': return new Date(task.day + 'T' + (task.time || '23:59:59.999')) < today;
    case 'short': return task.minutes > 0 && task.minutes <= 25;
    case 'high': return task.priority === 'Alta';
    default: return true;
  }
}

function firstLesson(item, from) {
  const first = new Date((item.day > from ? item.day : from) + 'T' + item.start);
  return shiftedDay(first, (item.weekday - first.getDay() + 7) % 7);
}

function planEvents(items, from, until) {
  const result = [];
  for (const item of items) {
    if (item.kind === 'grade') continue;
    if (item.kind === 'task') {
      if (item.day >= from && item.day <= until) {
        result.push({ ...item, planId: item.id, date: new Date(item.day + 'T' + (item.time || '12:00')),
          allDay: !item.time, title: (item.done ? '✓ ' : '') + item.title });
      }
      continue;
    }
    const last = item.until < until ? item.until : until;
    for (let day = firstLesson(item, from);
      dateKey(day) <= last; day = shiftedDay(day, 7)) {
      result.push({ ...item, planId: item.id, date: day, course: item.room });
    }
  }
  return result;
}

function gradeAverage(grades) {
  const weight = grades.reduce((sum, item) => sum + item.weight, 0);
  return grades.reduce((sum, item) => sum + item.weight * item.score, 0) / weight;
}

function requiredGrade(grades, target, weight) {
  const deficit = grades.reduce((sum, item) => sum + (target - item.score) * item.weight, 0);
  return Math.ceil((target + deficit / weight) * 100 - 1e-8) / 100;
}

// PostgreSQL jsonb can return keys in a different order after a lost response.
function samePlan(left, right) {
  function sorted(key, value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a],[b]) => a.localeCompare(b)));
  }
  return JSON.stringify(left, sorted) === JSON.stringify(right, sorted);
}

function createPlanner() {
  const dialog = get('plan-dialog');
  const list = get('plan-list');
  const search = get('plan-search');
  const filter = get('plan-filter');
  const status = get('plan-sync');
  const field = name => get('plan-' + name);
  const value = name => field(name).value.trim();
  const names = { task: 'tarea', lesson: 'clase', grade: 'nota' };
  const dayName = new Intl.DateTimeFormat('es-ES', { weekday: 'long' });
  const brief = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short' });
  const decimal = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 2 });
  const normalize = text => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  let view = 'week';
  let chosenDay = new Date();
  let allWeek = false;
  let lastToday = dateKey(chosenDay);
  let external = [];
  let storageKey;
  let raw;
  let state;
  let conflict;
  let running = false;
  let queued = false;
  let editing;
  let currentAccount;
  let unavailable = false;

  function load() {
    raw = localStorage.getItem(storageKey);
    state = raw ? JSON.parse(raw) : { revision: 0, items: [], dirty: false };
    if (!Array.isArray(state.items)) throw new Error('Plan inválido');
    conflict = null;
    field('conflict').hidden = true;
    status.textContent = activeAccount ? 'Pendiente de sincronización' : 'Guardado en este navegador';
  }

  function store(next) {
    try {
      if (localStorage.getItem(storageKey) !== raw) {
        load();
        render();
        throw new Error('Otra pestaña ha cambiado el plan. Revisa los cambios y vuelve a intentarlo.');
      }
      const json = JSON.stringify(next);
      localStorage.setItem(storageKey, json);
      raw = json;
      state = next;
      return true;
    } catch (error) {
      const message = error.message.startsWith('Otra pestaña') ? error.message : 'No se pudo guardar. Comprueba el espacio del navegador.';
      if (dialog.open) field('error').textContent = message;
      else alert(message);
      return false;
    }
  }

  async function sync() {
    const account = activeAccount;
    if (unavailable || !account || account !== currentAccount || conflict || !state) return;
    if (running) { queued = true; return; }
    running = true;
    const before = state;
    const input = { revision: before.revision };
    if (before.dirty) input.items = before.items;
    status.textContent = 'Sincronizando…';
    try {
      const response = await fetch(publicMoodleServer + '/api/planner', {
        method: 'POST', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(20000),
        headers: { Authorization: 'Bearer ' + account.token, 'Content-Type': 'application/json' },
        body: JSON.stringify(input)
      });
      const data = await response.json();
      if (account !== activeAccount || account !== currentAccount || unavailable) return;
      if ((!response.ok && response.status !== 409) || !Number.isSafeInteger(data.revision)) throw new Error();
      const changed = before !== state;
      if (changed && (!state.dirty || !before.dirty || before.revision !== state.revision)) { queued = true; return; }
      if (data.conflict && !samePlan(data.items, before.items)) {
        conflict = data;
        field('conflict').hidden = false;
        status.textContent = 'Cambios simultáneos. Elige una versión.';
        return;
      }
      const items = before.dirty ? state.items : data.items;
      if (!Array.isArray(items)) throw new Error();
      if (!before.dirty && data.revision < before.revision) {
        status.textContent = 'El servidor tiene una versión anterior. Se conserva tu copia local.';
        return;
      }
      if (before.dirty || data.revision !== before.revision) {
        if (!store({ items, dirty: changed, revision: data.revision })) return;
        render();
      }
      status.textContent = changed ? 'Cambios pendientes' : account.localOnly ? 'Plan guardado en este equipo' : 'Plan sincronizado';
    } catch {
      if (account === currentAccount) status.textContent = 'Copia local · Sincronización pendiente';
    } finally {
      running = false;
      if (queued) { queued = false; sync(); }
    }
  }

  function resolve(useLocal) {
    if (!conflict || !confirm(useLocal ? '¿Sustituir la versión del servidor por la local?' : '¿Sustituir tu plan local por el del servidor?')) return;
    if (!store({ items: useLocal ? state.items : conflict.items, revision: conflict.revision, dirty: useLocal })) return;
    conflict = null;
    field('conflict').hidden = true;
    render();
    sync();
  }
  field('local').onclick = () => resolve(true);
  field('remote').onclick = () => resolve(false);
  field('refresh').onclick = sync;
  window.addEventListener('online', sync);
  window.addEventListener('focus', sync);
  window.addEventListener('storage', event => {
    if (event.key === storageKey || event.key === null) {
      try {
        if (unavailable || event.key === null) storageKey = undefined;
        else {
          load();
          dismissUndo();
          if (dialog.open) stale();
          if (state.dirty) queueMicrotask(sync);
          else if (activeAccount) status.textContent = 'Actualizado desde otra pestaña';
        }
      } catch { storageKey = undefined; }
      render();
    }
  });

  let undo;
  let undoTimeout;
  function dismissUndo() {
    clearTimeout(undoTimeout);
    undo = null;
    get('undo-bar').hidden = true;
  }
  function offerUndo(previous, items, label) {
    dismissUndo();
    undo = { previous, items };
    get('undo-label').textContent = label;
    get('undo-bar').hidden = false;
    undoTimeout = setTimeout(dismissUndo, 10000);
  }
  get('undo-close').onclick = dismissUndo;
  get('undo-action').onclick = () => {
    if (!undo) return;
    if (!samePlan(undo.items, state.items)) {
      dismissUndo();
      status.textContent = 'El plan cambió en otro dispositivo. Revisa la versión actual.';
      return;
    }
    if (change(undo.previous, null)) dismissUndo();
  };

  function change(items, label = 'Plan actualizado') {
    if (items.length > 1000 || new Blob([JSON.stringify(items)]).size > 450000) {
      field('error').textContent = 'Plan lleno. Elimina registros antiguos o reduce el texto.';
      if (!dialog.open) alert(field('error').textContent);
      return;
    }
    const previous = state.items;
    if (!store({ ...state, items, dirty: true })) return false;
    if (label) offerUndo(previous, items, label);
    if (dialog.open) dialog.close();
    render();
    sync();
    return true;
  }

  function replace(item) {
    change(state.items.map(row => row.id === item.id ? item : row));
  }

  const weekdays = [1,2,3,4,5,6,0].map(weekday => {
    const label = nodes('label', '');
    const input = nodes('input', '');
    input.type = 'checkbox';
    input.value = weekday;
    label.append(input, dayName.format(new Date(2024, 0, 7 + weekday)));
    get('lesson-days').append(label);
    return input;
  });

  function openEditor(kind, item, day = new Date()) {
    editing = { kind, item };
    field('form').reset();
    field('error').textContent = '';
    field('editor-heading').textContent = (item ? 'Editar ' : 'Añadir ') + names[kind];
    field('title-label').textContent = kind === 'lesson' ? 'Asignatura' : 'Título';
    get('lesson-repeat').hidden = Boolean(item);
    get('lesson-one').hidden = !item;
    for (const box of weekdays) box.checked = Number(box.value) === day.getDay();
    field('date-label').textContent = kind === 'lesson' ? 'A partir del' : 'Fecha límite';
    field('remove').hidden = !item;
    field('subject').hidden = kind === 'lesson';
    field('course').required = kind === 'grade';
    field('date').hidden = kind === 'grade';
    field('day').required = kind !== 'grade';
    for (const type of Object.keys(names)) {
      field(type).hidden = field(type).disabled = kind !== type;
    }
    const defaults = { day: dateKey(day), until: dateKey(shiftedDay(day, 112)), weekday: day.getDay(),
      start: '08:00', end: '09:00', ...item };
    for (const key of ['day','until','weekday','start','end','room','score','weight','priority','course','title']) {
      if (defaults[key] !== undefined) field(key).value = defaults[key];
    }
    field('minutes').value = item?.minutes ?? '';
    field('time').value = item?.time || '';
    field('note').value = item?.note || '';
    field('steps').value = item?.steps?.map(step => step.text).join('\n') || '';
    const courses = new Set([...state.items, ...external].map(row => row.kind === 'lesson' ? row.title : row.course).filter(Boolean));
    field('courses').replaceChildren(...Array.from(courses, course => new Option(course, course)));
    dialog.showModal();
  }

  function stale() {
    if (!editing.item) return false;
    const current = state.items.find(row => row.id === editing.item.id);
    if (current && samePlan([current], [editing.item])) return false;
    field('error').textContent = 'Este registro ha cambiado. Cierra el editor y vuelve a abrirlo.';
    return true;
  }
  field('cancel').onclick = () => dialog.close();
  field('remove').onclick = () => {
    if (!stale() && confirm('¿Eliminar «' + editing.item.title + '»' + (editing.kind === 'lesson' ? ' de todas las semanas' : '') + '?')) {
      change(state.items.filter(row => row.id !== editing.item.id));
    }
  };
  field('form').onsubmit = event => {
    event.preventDefault();
    if (stale()) return;
    const { kind, item } = editing;
    const fail = message => { field('error').textContent = message; };
    const id = item?.id || Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
    const row = { id, kind, title: value('title'), course: value('course') };
    if (!row.title || (kind === 'grade' && !row.course)) return fail('Completa los campos obligatorios.');
    if (kind === 'grade') {
      row.score = Number(value('score'));
      row.weight = Number(value('weight'));
    } else row.day = value('day');
    let additions = [row];
    if (kind === 'lesson') {
      Object.assign(row, { weekday: Number(value('weekday')), start: value('start'), end: value('end'),
        room: value('room'), until: value('until') });
      if (row.end <= row.start) return fail('La clase debe terminar después de empezar.');
      if (!item) {
        additions = weekdays.filter(box => box.checked).map(box =>
          ({ ...row, id: crypto.randomUUID(), weekday: Number(box.value) }));
        if (!additions.length) return fail('Elige al menos un día de clase.');
      }
      const conflicts = new Set();
      for (const lesson of additions) {
        const name = dayName.format(new Date(2024, 0, 7 + lesson.weekday));
        if (dateKey(firstLesson(lesson, lesson.day)) > lesson.until) {
          return fail('El intervalo no incluye ningún ' + name + '. Revisa las fechas.');
        }
        for (const other of state.items) {
          if (other.kind !== 'lesson' || other.id === lesson.id || other.weekday !== lesson.weekday ||
              other.start >= lesson.end || other.end <= lesson.start) continue;
          if (dateKey(firstLesson(other, lesson.day)) <= (lesson.until < other.until ? lesson.until : other.until)) {
            conflicts.add(name + ' · ' + other.title + ' (' + other.start + '–' + other.end + ')');
          }
        }
      }
      if (conflicts.size && !confirm('Coincide con estas clases\n' + [...conflicts].join('\n') +
        '\n¿Guardar igualmente?')) return;
    }
    if (kind === 'task') {
      row.priority = value('priority');
      if (value('minutes')) row.minutes = Number(value('minutes'));
      if (value('time')) row.time = value('time');
      if (value('note')) row.note = value('note');
      if (item?.source || editing.source) row.source = item?.source || editing.source;
      if (editing.source && state.items.some(entry => entry.source === editing.source)) {
        return fail('Ya existe una tarea para esta entrega. Ábrela desde Mi plan.');
      }
      row.done = item?.done || false;
      const lines = value('steps').split('\n').map(line => line.trim()).filter(Boolean);
      if (lines.length > 30 || lines.some(line => line.length > 150)) return fail('Admite hasta 30 pasos de 150 caracteres cada uno.');
      const previous = [...(item?.steps || [])];
      row.steps = lines.map(text => {
        const index = previous.findIndex(step => step.text === text);
        return index < 0 ? { text, done: false } : previous.splice(index, 1)[0];
      });
    }
    if (item) replace(row);
    else {
      if (get('plan').hidden && (get('calendar').hidden || kind !== 'task')) {
        document.querySelector('[data-page="plan"]').click();
      }
      if (!get('plan').hidden && (view !== 'week' || kind !== 'task')) show(kind);
      if (view === 'week' && kind === 'task' && !get('plan').hidden) {
        chosenDay = new Date(row.day + 'T12:00');
        search.value = '';
      }
      change([...state.items, ...additions], additions.length > 1 ? additions.length + ' clases añadidas' : 'Plan actualizado');
    }
  };

  const gradeGoal = get('goal-dialog');
  const targetInput = get('goal-target');
  const weightInput = get('goal-weight');
  let goalCourse;
  function calculateGoal() {
    const grades = state.items.filter(row => row.kind === 'grade' && row.course === goalCourse);
    if (!grades.length) return gradeGoal.close();
    const total = grades.reduce((sum, row) => sum + row.weight, 0);
    get('goal-course').textContent = goalCourse + ' · Media ' + decimal.format(gradeAverage(grades)) +
      '/10 · Peso acumulado ' + decimal.format(total);
    const result = get('goal-result');
    if (!targetInput.checkValidity() || !weightInput.checkValidity()) {
      result.textContent = 'Introduce una media de 0 a 10 y un peso de 0,01 a 100.';
      return;
    }
    const weight = Number(weightInput.value);
    const needed = requiredGrade(grades, Number(targetInput.value), weight);
    const best = gradeAverage([...grades, { score: 10, weight }]);
    result.textContent = needed <= 0 ? 'Incluso con un 0 alcanzarías tu objetivo.' :
      needed > 10 ? 'Con un 10 llegarías a una media de ' + decimal.format(Math.floor(best * 100 + 1e-8) / 100) +
        '. Necesitarías más pruebas para alcanzar tu objetivo.' :
      'Necesitas al menos un ' + decimal.format(needed) + ' sobre 10.';
  }
  targetInput.oninput = weightInput.oninput = calculateGoal;
  get('goal-close').onclick = () => gradeGoal.close();

  const reviewDialog = get('review-dialog');
  let reviewing;
  let slots = [];

  function review(exam) {
    reviewing = exam;
    const container = get('review-sessions');
    container.replaceChildren();
    get('review-exam').textContent = exam.title + ' · ' + shortDate.format(exam.date);
    slots = reviewSchedule(exam, new Date()).map(session => {
      const row = nodes('div', '', 'review-slot');
      const label = nodes('label', '');
      const check = nodes('input', '');
      check.type = 'checkbox';
      const saved = state.items.find(item => item.source === session.source);
      check.disabled = !!saved;
      check.checked = !saved;
      label.append(check, nodes('span', session.name + (saved ? ' · En tu plan' : '')));
      const date = nodes('input', '');
      date.type = 'date';
      date.min = dateKey(new Date());
      date.max = dateKey(exam.date);
      date.value = saved?.day || session.day;
      date.required = true;
      date.disabled = !!saved;
      date.setAttribute('aria-label', 'Fecha · ' + session.name);
      check.onchange = () => {
        date.disabled = !check.checked;
        reviewSummary();
      };
      row.append(label, date);
      container.append(row);
      return { session, check, date };
    });
    reviewSummary();
    reviewDialog.showModal();
  }

  function reviewSummary() {
    const count = slots.filter(slot => slot.check.checked).length;
    get('review-submit').disabled = count === 0;
    get('review-summary').textContent = count ? count + ' × 25 min · ' + (count * 25) + ' minutos en total' :
      slots.every(slot => slot.check.disabled) ? 'Ya has añadido estos repasos.' : 'Selecciona al menos un repaso.';
  }

  get('review-close').onclick = () => reviewDialog.close();
  get('review-form').onsubmit = event => {
    event.preventDefault();
    const exam = external.find(item => item.kind === 'exam' && item.id === reviewing.id);
    const error = text => { get('review-summary').textContent = text; };
    if (!exam || +exam.date !== +reviewing.date || isPast(exam)) {
      return error('El examen ha cambiado o ya ha pasado. Vuelve a abrir el plan de repaso.');
    }
    const additions = [];
    for (const { session, check, date } of slots) {
      if (!check.checked || state.items.some(task => task.source === session.source)) continue;
      if (date.value < dateKey(new Date()) || date.value > dateKey(exam.date)) return error('Revisa las fechas de repaso.');
      additions.push({
        id: crypto.randomUUID(), kind: 'task', title: (session.name + ' · ' + exam.title).slice(0, 120),
        course: exam.course, priority: 'Normal', done: false, day: date.value, minutes: 25,
        ...(date.value === dateKey(exam.date) ? { time: [exam.date.getHours(), exam.date.getMinutes()]
          .map(n => String(n).padStart(2, '0')).join(':') } : {}),
        source: session.source, steps: session.steps.map(text => ({ text, done: false }))
      });
    }
    if (!additions.length) return error('No hay nuevos repasos que añadir.');
    if (!change([...state.items, ...additions], 'Repasos añadidos')) return;
    reviewDialog.close();
    show('task');
    document.querySelector('[data-page="plan"]').click();
    field('views').scrollIntoView({ block: 'center' });
  };

  function prepare(task) {
    const source = 'moodle:' + task.assignmentId;
    const existing = state.items.find(item => item.source === source);
    if (existing) return openEditor('task', existing);
    const day = task.date && !isPast(task) ? task.date : new Date();
    openEditor('task', null, day);
    editing.source = source;
    field('editor-heading').textContent = 'Preparar entrega de Moodle';
    field('title').value = ('Preparar · ' + task.title).slice(0, 120);
    field('course').value = (task.course || '').slice(0, 80);
    field('minutes').value = '25';
    if (task.date && !task.allDay && !isPast(task)) {
      field('time').value = [task.date.getHours(), task.date.getMinutes()].map(n => String(n).padStart(2, '0')).join(':');
    }
    field('steps').value = 'Revisar el enunciado\nCompletar la actividad\nEnviar y comprobar la entrega en Moodle';
  }

  function show(next) {
    view = next;
    search.value = '';
    filter.value = 'open';
    for (const button of field('views').children) button.setAttribute('aria-pressed', String(button.dataset.view === view));
    field('week').hidden = view !== 'week';
    filter.hidden = view !== 'task';
    draw();
  }
  for (const button of field('views').children) button.onclick = () => show(button.dataset.view);
  for (const kind of Object.keys(names)) {
    get('new-' + kind).onclick = () => {
      const day = !get('calendar').hidden ? selected :
        !get('plan').hidden && view === 'week' ? chosenDay : new Date();
      openEditor(kind, null, day);
    };
  }
  get('day-task').onclick = () => openEditor('task', null, selected);
  get('week-prev').onclick = () => { chosenDay = shiftedDay(chosenDay, -7); draw(); };
  get('week-next').onclick = () => { chosenDay = shiftedDay(chosenDay, 7); draw(); };
  get('week-all').onclick = () => { allWeek = !allWeek; draw(); };
  get('week-now').onclick = () => {
    chosenDay = new Date();
    allWeek = false;
    search.value = '';
    draw();
  };
  search.oninput = filter.onchange = draw;

  function drawRow(item) {
    const row = nodes('div', '', 'plan-row');
    const article = nodes('article', '');
    const time = item.date && !item.allDay ? item.date.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }) : '';
    let details = [time, item.course, item.kind === 'exam' ? 'Examen' :
      item.kind === 'moodle' && !item.assignmentId ? 'Evento de Moodle' : 'Entrega'];
    const original = item.planId ? state.items.find(entry => entry.id === item.planId) : item;
    article.append(nodes('strong', item.title));
    if (item.kind === 'lesson') {
      details = [dayName.format(new Date(2024, 0, 7 + item.weekday)), item.start + '–' + item.end, item.room,
        view === 'lesson' && brief.format(new Date(item.day + 'T12:00')) + ' – ' + brief.format(new Date(item.until + 'T12:00'))];
    } else if (item.kind === 'grade') {
      details = [decimal.format(item.score) + '/10', 'Peso ' + decimal.format(item.weight)];
    } else if (item.kind === 'task') {
      const due = new Date(item.day + 'T' + (item.time || '23:59:59.999'));
      const late = !item.done && due < new Date();
      const completed = item.steps.filter(step => step.done).length;
      details = [item.course, brief.format(due), item.time, item.minutes && item.minutes + ' min', 'Prioridad ' + item.priority,
        late && 'Vencida', item.steps.length && completed + '/' + item.steps.length + ' pasos'];
      article.className = item.done ? 'finished' : late || item.priority === 'Alta' ? 'urgent' : '';
    } else if (item.state && (item.assignmentId || item.kind === 'classroom')) details.push(taskBadge(item).label);
    article.append(nodes('small', details.filter(Boolean).join(' · ')));
    row.append(article);
    function action(text, handler) {
      const button = nodes('button', text);
      button.setAttribute('aria-label', text + ' · ' + item.title);
      button.onclick = handler;
      row.append(button);
    }
    if (item.kind === 'task') {
      if (item.note) article.append(nodes('p', item.note, 'task-note'));
      if (/^moodle:[0-9]{1,18}$/.test(item.source)) {
        const link = nodes('a', 'Abrir entrega en Moodle ↗');
        link.href = 'https://educacionadistancia.juntadeandalucia.es/centros/sevilla/mod/assign/view.php?id=' + item.source.slice(7);
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        article.append(link);
        const remote = studyTasks.find(task => 'moodle:' + task.assignmentId === item.source);
        if (remote?.state === 'submitted') {
          article.append(nodes('span', 'Moodle · Entregada', 'linked-deadline'));
        } else if (remote?.date) {
          const planned = new Date(item.day + 'T' + (item.time || '23:59:59.999'));
          const after = remote.allDay ? item.day > dateKey(remote.date) :
            Math.floor(+planned / 60000) > Math.floor(+remote.date / 60000);
          const warn = after && !item.done;
          const text = 'Moodle · ' + (remote.allDay ? fullDate : shortDate).format(remote.date);
          article.append(nodes('span', text + (warn ? ' · La entrega vence antes de tu fecha prevista.' : ''),
            'linked-deadline' + (warn ? ' changed' : '')));
          if (warn && !isPast(remote)) action('Ajustar al plazo', () => {
            const updated = { ...original, day: dateKey(remote.date) };
            if (!remote.allDay) updated.time = [remote.date.getHours(), remote.date.getMinutes()]
              .map(n => String(n).padStart(2, '0')).join(':');
            replace(updated);
          });
        }
      }
      item.steps.forEach((step, index) => {
        const label = nodes('label', '');
        const check = nodes('input', '');
        check.type = 'checkbox';
        check.checked = step.done;
        check.onchange = () => {
          const steps = original.steps.map((entry, i) => i === index ? { ...entry, done: check.checked } : entry);
          replace({ ...original, steps });
        };
        label.append(check, nodes(step.done ? 's' : 'span', step.text));
        article.append(label);
      });
      action(item.done ? 'Reabrir' : 'Completar', () => replace({ ...original, done: !item.done }));
      if (!item.done && item.day < dateKey(shiftedDay(new Date(), 1))) action('Mañana', () => {
        const day = dateKey(shiftedDay(new Date(), 1));
        const source = item.source || '';
        const linked = source.startsWith('moodle:') ? studyTasks.find(task => 'moodle:' + task.assignmentId === source) :
          source.startsWith('exam:') ? external.find(event => event.kind === 'exam' && event.id === source.split(':')[1]) : null;
        if (linked?.date && (linked.allDay ? day > dateKey(linked.date) :
          new Date(day + 'T' + (item.time || '23:59:59')) >= linked.date) &&
          !confirm('Podrías superar el plazo de «' + linked.title + '». ¿Aplazar igualmente?')) return;
        replace({ ...original, day });
      });
    }
    if (item.kind === 'task' && !item.done) action('Estudiar', () => study(item));
    if (Object.hasOwn(names, item.kind)) action('Editar', () => openEditor(original.kind, original));
    else action('Ver día', () => {
      selected = item.date;
      month = new Date(selected.getFullYear(), selected.getMonth(), 1);
      get('personal-view').checked = true;
      changeAgendaView();
      document.querySelector('[data-page="calendar"]').click();
      get('selected-date').scrollIntoView({ block: 'center' });
    });
    list.append(row);
  }

  function draw() {
    const today = new Date();
    const key = dateKey(today);
    const tasks = state.items.filter(item => item.kind === 'task');
    const done = tasks.filter(task => task.done).length;
    const pending = tasks.filter(task => !task.done);
    const late = pending.filter(task => taskMatches(task, 'late', today)).length;
    if (lastToday !== key && dateKey(chosenDay) === lastToday) chosenDay = today;
    lastToday = key;
    field('today').textContent = fullDate.format(today);
    const hour = today.getHours();
    field('heading').textContent = hour < 6 || hour >= 21 ? 'Buenas noches' : hour < 14 ? 'Buenos días' : 'Buenas tardes';
    const examBox = get('next-exams');
    examBox.replaceChildren();
    const upcoming = external.filter(item => item.kind === 'exam' && item.date >= today)
      .sort((a,b) => a.date - b.date).slice(0, 3);
    for (const exam of upcoming) {
      examBox.append(nodes('strong', exam.title), nodes('small', shortDate.format(exam.date)));
    }
    if (!upcoming.length) examBox.append(nodes('p', 'No tienes exámenes programados.'));
    get('go-exams').textContent = upcoming.length ? 'Ver exámenes →' : '+ Añadir examen';
    get('go-exams').onclick = () => {
      document.querySelector('[data-page="exams"]').click();
      if (!upcoming.length && get('exam-form').hidden) get('add').click();
    };
    field('progress').max = tasks.length || 1;
    field('progress').value = done;
    field('progress').hidden = !tasks.length;
    field('total').textContent = !tasks.length ? '' : done + ' de ' + tasks.length + ' tareas completadas' + (late ? ' · ' + late + ' vencidas' : '');
    const horizon = dateKey(shiftedDay(today, 30));
    const next = [...external, ...planEvents(state.items, key, horizon)]
      .filter(item => !item.done && item.state !== 'submitted' && dateKey(item.date) <= horizon && !isPast(item, today))
      .sort((a,b) => a.date - b.date)[0];
    field('next').textContent = next ? 'Próximo · ' + next.title + ' · ' +
      (next.allDay ? brief : shortDate).format(next.date) : 'Tu agenda está despejada. ¿Qué quieres organizar hoy?';
    const query = normalize(search.value.trim());
    const matches = item => normalize([item.title, item.course, item.room, item.note, ...(item.steps || []).map(step => step.text)].join(' ')).includes(query);
    const items = state.items.filter(item => item.kind === view && matches(item));
    list.replaceChildren();
    if (view === 'week') {
      const start = shiftedDay(chosenDay, -(chosenDay.getDay() - Number(get('week-start').value) + 7) % 7);
      const end = shiftedDay(start, 6);
      get('week-range').textContent = brief.format(start) + ' – ' + brief.format(end) + ' · ' + end.getFullYear();
      const events = [...planEvents(state.items, dateKey(start), dateKey(end)), ...external]
        .filter(matches).sort((a,b) => a.date - b.date);
      get('week-all').setAttribute('aria-pressed', String(allWeek));
      const weekTasks = pending.filter(task => task.day >= dateKey(start) && task.day <= dateKey(end));
      const minutes = weekTasks.reduce((sum, task) => sum + (task.minutes || 0), 0);
      const load = get('study-load');
      load.replaceChildren();
      if (weekTasks.length) load.append(nodes('strong', weekTasks.length + (weekTasks.length === 1 ? ' tarea personal' : ' tareas personales')));
      if (minutes) load.append(nodes('span', minutes + ' min previstos'));
      const strip = get('week-days');
      strip.replaceChildren();
      for (let i = 0; i < 7; i++) {
        const day = shiftedDay(start, i);
        const dayKey = dateKey(day);
        const rows = events.filter(item => dateKey(item.date) === dayKey);
        const current = dayKey === dateKey(chosenDay);
        const button = nodes('button', '');
        button.setAttribute('aria-pressed', String(current));
        button.setAttribute('aria-label', fullDate.format(day) + ', ' + rows.length + ' actividades');
        if (dayKey === key) button.setAttribute('aria-current', 'date');
        const effort = weekTasks.filter(task => task.day === dayKey).reduce((sum, task) => sum + (task.minutes || 0), 0);
        button.dataset.busy = String(effort >= 90);
        button.title = rows.length + ' actividades' + (effort ? ' · ' + effort + ' min previstos' : '');
        const dot = nodes('i', rows.length ? ' ' : '');
        button.append(nodes('span', dayName.format(day).slice(0, 3)), nodes('b', day.getDate()), dot);
        button.onclick = () => {
          chosenDay = day;
          allWeek = false;
          search.value = '';
          draw();
          get('week-days').children[i].focus();
        };
        strip.append(button);
        if (query || allWeek ? !rows.length : !current) continue;
        const heading = nodes('div', '', 'day-heading');
        const label = dayKey === key ? 'Agenda de hoy' : dayName.format(day) + ' ' + brief.format(day);
        heading.append(nodes('h3', label.charAt(0).toUpperCase() + label.slice(1)));
        const add = nodes('button', '+ Tarea');
        add.setAttribute('aria-label', 'Añadir tarea · ' + fullDate.format(day));
        add.onclick = () => openEditor('task', null, day);
        if (rows.length) heading.append(add);
        list.append(heading);
        if (!rows.length) {
          const empty = nodes('div', '', 'free-day');
          add.textContent = '+ Añadir tarea';
          empty.append(nodes('strong', 'Día libre'), nodes('p', 'Sin clases, exámenes ni tareas para este día.'), add);
          list.append(empty);
        }
        rows.forEach(drawRow);
      }
    } else if (view === 'task') {
      const priorities = ['Alta', 'Normal', 'Baja'];
      items.filter(item => taskMatches(item, filter.value, today))
        .sort((a,b) => a.day.localeCompare(b.day) ||
          (a.time || '24:00').localeCompare(b.time || '24:00') || priorities.indexOf(a.priority) - priorities.indexOf(b.priority))
        .forEach(drawRow);
    } else if (view === 'lesson') {
      const order = item => (item.weekday - Number(get('week-start').value) + 7) % 7;
      items.sort((a,b) => order(a) - order(b) || a.start.localeCompare(b.start)).forEach(drawRow);
    } else {
      for (const course of new Set(items.map(item => item.course))) {
        const grades = state.items.filter(item => item.kind === 'grade' && item.course === course);
        const head = nodes('div', '', 'bar grade-head');
        const simulate = nodes('button', '¿Qué nota necesito?');
        simulate.onclick = () => {
          goalCourse = course;
          targetInput.value = '5';
          weightInput.value = grades.at(-1).weight;
          calculateGoal();
          gradeGoal.showModal();
        };
        head.append(nodes('h3', course + ' · Media ponderada ' + decimal.format(gradeAverage(grades)) + '/10'), simulate);
        list.append(head);
        grades.filter(matches).forEach(drawRow);
      }
    }
    if (!list.children.length) {
      const empty = nodes('div', '', 'free-day');
      if (query) empty.append(nodes('strong', 'Sin coincidencias'));
      else if (view === 'week') {
        const add = nodes('button', '+ Añadir tarea');
        add.onclick = () => openEditor('task', null, chosenDay);
        empty.append(nodes('p', 'Esta semana está libre.'), add);
      }
      else if (view === 'task' && items.length) empty.append(nodes('strong', 'No hay tareas con este estado.'));
      else {
        const prompts = { task: 'Organiza tus tareas', lesson: 'Crea tu horario semanal', grade: 'Calcula tu media ponderada' };
        const add = nodes('button', '+ Añadir ' + names[view]);
        add.onclick = () => openEditor(view);
        empty.append(nodes('p', prompts[view]), add);
      }
      list.append(empty);
    }
    field('export').disabled = !state.items.length;
    field('ical').disabled = !state.items.some(item => item.kind !== 'grade') && !external.some(item => item.kind === 'exam');
  }

  field('export').onclick = () => {
    const headers = ['Tipo','Título','Asignatura','Fecha','Prioridad','Hecha','Pasos','Día','Inicio','Fin','Hasta','Aula','Nota','Peso','Hora límite','Minutos','Apuntes'];
    const rows = state.items.map(item => [names[item.kind], item.title, item.course, item.day, item.priority,
      item.kind === 'task' ? (item.done ? 'Sí' : 'No') : '', item.steps?.map(step => (step.done ? '✓ ' : '○ ') + step.text).join('\n'),
      item.kind === 'lesson' ? dayName.format(new Date(2024, 0, 7 + item.weekday)) : '', item.start, item.end,
      item.until, item.room, item.score, item.weight, item.time, item.minutes, item.note]);
    function quote(cell) {
      const text = String(cell ?? '').replaceAll('"','""');
      return '"' + (/^\s*[=+@-]/.test(text) ? "'" : '') + text + '"';
    }
    const csv = [headers, ...rows].map(row => row.map(quote).join(';')).join('\r\n');
    download('\ufeff' + csv, 'text/csv', 'csv');
  };
  field('ical').onclick = () => {
    const exams = external.filter(item => item.kind === 'exam');
    download(calendarFile(state.items, exams), 'text/calendar', 'ics');
  };
  function download(content, type, extension) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([content], { type: type + ';charset=utf-8' }));
    link.download = 'mi-plan-' + dateKey(new Date()) + '.' + extension;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 5000);
  }

  const mode = get('focus-mode');
  const toggle = get('focus-toggle');
  const goal = get('focus-goal');
  const jump = get('focus-jump');
  let clockKey;
  let clock;
  let timer;

  function newClock(minutes = 25) {
    return { minutes, remaining: minutes * 60000, deadline: 0, target: '', goal: 50, totals: {} };
  }

  function persistClock() {
    try { localStorage.setItem(clockKey, JSON.stringify(clock)); }
    catch { get('focus-result').textContent = 'El temporizador solo se conservará en esta pestaña.'; }
  }

  function updateStats() {
    const today = new Date();
    const minutes = clock.totals[dateKey(today)] || 0;
    let week = 0;
    for (let day = 0; day < 7; day++) week += clock.totals[dateKey(shiftedDay(today, -day))] || 0;
    get('focus-stats').textContent = 'Hoy · ' + minutes + ' de ' + clock.goal + ' min · Últimos 7 días · ' + week + ' min';
    get('focus-goal-progress').max = clock.goal;
    get('focus-goal-progress').value = Math.min(clock.goal, minutes);
  }

  function tick() {
    const remaining = clock.deadline ? Math.max(0, clock.deadline - Date.now()) : clock.remaining;
    if (clock.deadline && !remaining) {
      clearInterval(timer);
      if (clock.minutes >= 25) {
        const finished = dateKey(new Date(clock.deadline));
        clock.totals[finished] = (clock.totals[finished] || 0) + clock.minutes;
      }
      clock.deadline = 0;
      clock.remaining = 0;
      clock.target = '';
      for (const day of Object.keys(clock.totals)) {
        if (day < dateKey(shiftedDay(new Date(), -30))) delete clock.totals[day];
      }
      persistClock();
      updateStats();
    }
    const seconds = Math.ceil(remaining / 1000);
    const label = [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
    if (get('focus-time').textContent !== label) get('focus-time').textContent = label;
    get('dial').style.setProperty('--fraction', remaining / (clock.minutes * 600) + '%');
    const active = remaining > 0 && (clock.deadline || remaining < clock.minutes * 60000);
    mode.disabled = Boolean(active);
    toggle.textContent = clock.deadline ? 'Pausar' : active ? 'Continuar' : 'Iniciar';
    jump.hidden = !active;
    jump.textContent = (clock.deadline ? 'En curso · ' : 'En pausa · ') + label;
    get('focus-target').textContent = clock.target;
    if (!remaining) get('focus-result').textContent = clock.minutes >= 25 ? 'Sesión terminada. Toca descansar.' : 'Descanso terminado.';
  }

  function loadClock() {
    clearInterval(timer);
    clockKey = storageKey + ':focus';
    clock = newClock();
    try {
      const saved = JSON.parse(localStorage.getItem(clockKey));
      if (saved && [5,15,25,50].includes(saved.minutes) && Number.isFinite(saved.deadline) &&
          Number.isFinite(saved.remaining) && saved.remaining >= 0 && saved.totals &&
          [25,50,75,100,150].includes(saved.goal)) clock = saved;
    } catch {}
    goal.value = String(clock.goal);
    mode.value = String(clock.minutes);
    get('focus-result').textContent = '';
    tick();
    updateStats();
    if (clock.deadline) timer = setInterval(tick, 1000);
  }

  function reset() {
    clearInterval(timer);
    clock = { ...newClock(Number(mode.value)), totals: clock.totals, goal: clock.goal };
    get('focus-result').textContent = '';
    persistClock();
    tick();
  }
  mode.onchange = get('focus-reset').onclick = reset;
  goal.onchange = () => {
    clock.goal = Number(goal.value);
    persistClock();
    updateStats();
  };
  toggle.onclick = () => {
    if (clock.deadline) {
      tick();
      if (!clock.deadline) return;
      clearInterval(timer);
      clock.remaining = Math.max(1, clock.deadline - Date.now());
      clock.deadline = 0;
    } else {
      if (!clock.remaining) reset();
      clock.deadline = Date.now() + clock.remaining;
      timer = setInterval(tick, 1000);
    }
    persistClock();
    tick();
  };
  function revealClock() {
    if (get('plan').hidden) document.querySelector('[data-page="plan"]').click();
    toggle.focus();
    toggle.scrollIntoView({ block: 'center' });
  }
  jump.onclick = revealClock;
  function study(item) {
    if (clock.deadline || (clock.remaining > 0 && clock.remaining < clock.minutes * 60000)) {
      if (!confirm('¿Reiniciar la sesión actual para estudiar «' + item.title + '»?')) return;
    }
    mode.value = item.minutes >= 50 ? '50' : '25';
    reset();
    clock.target = item.title;
    toggle.click();
    revealClock();
  }
  window.addEventListener('storage', event => {
    if (event.key === clockKey) loadClock();
  });

  const finder = get('finder');
  const input = get('finder-input');
  const matches = get('finder-results');

  function runSearch() {
    const query = normalize(input.value.trim());
    const words = query.split(/\s+/);
    const labels = { ...names, exam: 'Examen', moodle: 'Moodle', classroom: 'Classroom' };
    const candidates = [...state.items, ...external, ...studyTasks.filter(task => !task.date)];
    const results = candidates.filter(item => {
      const text = normalize([item.title, item.course, item.room, item.note, labels[item.kind],
        ...(item.steps || []).map(step => step.text)].join(' '));
      return words.every(word => text.includes(word));
    });
    const dateOf = item => item.date || (item.day ? new Date(item.day + 'T12:00') : null);
    const now = new Date();
    const rank = item => {
      if (item.done || item.state === 'submitted') return 3;
      const date = dateOf(item);
      if (!date) return 2;
      return dateKey(date) < dateKey(now) ? 1 : 0;
    };
    results.sort((a,b) => rank(a) - rank(b) || (rank(a) === 1 ? dateOf(b) - dateOf(a) : dateOf(a) - dateOf(b)));
    matches.replaceChildren();
    const count = results.length;
    get('finder-count').textContent = !count ? 'Sin coincidencias' :
      count > 40 ? '40 de ' + count + ' resultados. Afina la búsqueda.' : count + (count === 1 ? ' resultado' : ' resultados');
    for (const item of results.slice(0,40)) {
      const link = item.assignmentId ? 'https://educacionadistancia.juntadeandalucia.es/centros/sevilla/mod/assign/view.php?id=' + item.assignmentId :
        item.kind === 'classroom' && item.link?.startsWith('https://classroom.google.com/') ? item.link : '';
      const button = nodes(link ? 'a' : 'button', '');
      const date = dateOf(item);
      const detail = [labels[item.kind], item.course, item.room, date && brief.format(date),
        item.done && 'Hecha', item.state && taskBadge(item).label].filter(Boolean).join(' · ');
      button.append(nodes('strong', item.title), nodes('small', detail));
      if (link) {
        button.href = link;
        button.target = '_blank';
        button.rel = 'noopener noreferrer';
      }
      button.onclick = () => {
        finder.close();
        if (link) return;
        if (Object.hasOwn(names, item.kind)) openEditor(item.kind, item);
        else if (date) {
          get('personal-view').checked = true;
          changeAgendaView();
          document.querySelector('[data-page="calendar"]').click();
          selectCalendarDate(date);
        } else {
          document.querySelector('[data-page="tasks"]').click();
          get('delivery-clear').click();
          get('delivery-search').value = item.title;
          render();
        }
      };
      matches.append(button);
    }
  }

  get('find-any').onclick = () => {
    input.value = '';
    runSearch();
    finder.showModal();
    input.focus();
  };
  get('finder-close').onclick = () => finder.close();
  input.oninput = runSearch;
  finder.onkeydown = event => {
    const buttons = Array.from(matches.children);
    if (!buttons.length) return;
    if (event.key === 'Enter' && event.target === input && !event.isComposing) {
      event.preventDefault();
      buttons[0].click();
    }
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    const next = buttons.indexOf(event.target) + (event.key === 'ArrowDown' ? 1 : -1);
    (buttons[next] || input).focus();
  };
  window.addEventListener('keydown', event => {
    if (event.repeat || event.isComposing || event.altKey || document.querySelector('dialog[open]')) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      get('find-any').click();
    }
  });

  function update(events, month) {
    external = events;
    const key = activeAccount || rememberedAccount ? personalKey('agenda-campus-plan-v1') : 'agenda-campus-plan-v1';
    if (storageKey !== key || currentAccount !== activeAccount) {
      if (dialog.open) dialog.close();
      dismissUndo();
      if (finder.open) finder.close();
      if (gradeGoal.open) gradeGoal.close();
      if (reviewDialog.open) reviewDialog.close();
      storageKey = key;
      loadClock();
      currentAccount = activeAccount;
      search.value = '';
      chosenDay = new Date();
      allWeek = false;
      field('refresh').hidden = !activeAccount;
      unavailable = false;
      for (const kind of Object.keys(names)) get('new-' + kind).disabled = false;
      get('plan').querySelectorAll('button').forEach(button => button.disabled = false);
      get('day-task').disabled = false;
      try { load(); }
      catch {
        unavailable = true;
        state = { items: [], revision: 0, dirty: false };
        field('conflict').hidden = true;
        draw();
        status.textContent = 'No se pudo leer el plan local.';
        get('plan').querySelectorAll('button').forEach(button => button.disabled = true);
        get('day-task').disabled = true;
        for (const kind of Object.keys(names)) get('new-' + kind).disabled = true;
        return [];
      }
      queueMicrotask(sync);
    }
    updateStats();
    draw();
    if (gradeGoal.open) calculateGoal();
    if (finder.open) runSearch();
    return planEvents(state.items, dateKey(month), dateKey(new Date(month.getFullYear(), month.getMonth() + 1, 0)));
  }
  function nextDeadline(now) {
    let next = Infinity;
    for (const row of state.items) {
      if (row.kind !== 'task' || row.done || !row.time) continue;
      const time = +new Date(row.day + 'T' + row.time);
      if (time >= now) next = Math.min(next, time);
    }
    return next;
  }
  return { update, sync, review, prepare, nextDeadline, recordGrade(exam) {
    openEditor('grade', null);
    field('title').value = exam.title;
    field('course').value = exam.course || '';
    field(exam.course ? 'score' : 'course').focus();
  }, edit(id) {
    const item = state.items.find(entry => entry.id === id);
    if (item) openEditor(item.kind, item);
  } };
}

// RFC 5545 limits content lines to 75 octets, including continuation spaces.
function calendarFile(items, exams) {
  const utc = date => date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const compact = day => day.replaceAll('-', '');
  const escape = text => String(text).replace(/([\\;,])/g, '\\$1').replace(/\r?\n/g, '\\n');
  const stamp = utc(new Date());
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Agenda Campus//Mi plan//ES', 'CALSCALE:GREGORIAN'];
  for (const item of [...items, ...exams]) {
    if (item.kind === 'grade') continue;
    const label = [item.done ? '✓' : '', item.kind === 'exam' ? 'Examen ·' : '', item.title, item.course].filter(Boolean).join(' ');
    lines.push('BEGIN:VEVENT', 'UID:' + escape(item.id) + '@agenda-campus', 'DTSTAMP:' + stamp, 'SUMMARY:' + escape(label));
    if (item.kind === 'task') {
      if (item.time) lines.push('DTSTART:' + compact(item.day) + 'T' + item.time.replace(':', '') + '00');
      else lines.push('DTSTART;VALUE=DATE:' + compact(item.day));
      lines.push('TRANSP:TRANSPARENT');
      const description = [item.minutes && item.minutes + ' min previstos', item.note,
        ...item.steps.map(step => (step.done ? '✓ ' : '○ ') + step.text)].filter(Boolean);
      if (description.length) lines.push('DESCRIPTION:' + escape(description.join('\n')));
    } else if (item.kind === 'lesson') {
      // Floating local times preserve the wall clock hour through daylight saving changes.
      const start = compact(dateKey(firstLesson(item, item.day)));
      lines.push('DTSTART:' + start + 'T' + item.start.replace(':', '') + '00',
        'DTEND:' + start + 'T' + item.end.replace(':', '') + '00',
        'RRULE:FREQ=WEEKLY;UNTIL=' + compact(item.until) + 'T235959');
      if (item.room) lines.push('LOCATION:' + escape(item.room));
    } else lines.push('DTSTART:' + utc(item.date));
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  const encoder = new TextEncoder();
  return lines.map(line => {
    let output = '';
    let width = 0;
    for (const character of line) {
      const length = encoder.encode(character).length;
      if (width + length > 75) {
        output += '\r\n ';
        width = 1;
      }
      width += length;
      output += character;
    }
    return output;
  }).join('\r\n') + '\r\n';
}

function paintCampus() {
  const paths = {
    home: 'M3 10 12 3 21 10V21H15V14H9V21H3Z',
    check: 'M20 12V20H4V4H15 M9 10L12 13 21 4',
    calendar: 'M3 5H21V21H3Z M3 10H21M8 3V7M16 3V7M8 15H9M14 15H15',
    exam: 'M6 3H18V21H6Z M10 8H14M10 12H14M10 16H12',
    settings: 'M3 7H8M13 7H21M3 17H12M17 17H21M13 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M17 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
    timer: 'M20 14A8 8 0 1 1 4 14A8 8 0 1 1 20 14M10 2H14M12 2V6M12 14L15 10M18 8L20 6',
    reset: 'M3 10A9 9 0 1 1 5 18M3 4V10H9'
  };
  for (const element of document.querySelectorAll('.symbol')) {
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(icon.namespaceURI, 'path');
    path.setAttribute('d', paths[element.dataset.icon]);
    icon.append(path);
    element.append(icon);
  }

  // A fixed seed keeps the pine forest and paper grain stable between visits.
  const canvas = get('valley');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  let seed = 41;
  function random() {
    seed = seed * 16807 % 2147483647;
    return seed / 2147483647;
  }
  function shape(color, path) {
    ctx.fillStyle = color;
    ctx.fill(new Path2D(path));
  }
  function pine(x, y, height, ink) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(height / 100, height / 100);
    ctx.fillStyle = ink;
    ctx.fillRect(-1.3,-77,2.6,77);
    for (let i = 0; i < 10; i++) {
      const width = 4 + i * 1.32 + random() * 2;
      const tip = -100 + i * 7.6;
      shape(ink, 'M0 ' + tip + 'l' + width + ' 22 -' + width + ' -4 -' + width + ' 5Z');
    }
    ctx.restore();
  }
  const sky = ctx.createLinearGradient(0,0,0,300);
  sky.addColorStop(0, '#beded9');
  sky.addColorStop(1, '#fff0cc');
  ctx.fillStyle = sky;
  ctx.fillRect(0,0,1600,420);
  ctx.fillStyle = '#ffb16d';
  ctx.beginPath();
  ctx.arc(1070,141,83,0,Math.PI * 2);
  ctx.fill();
  shape('#fff5d9', 'M650 130Q690 120 733 122Q777 78 823 118Q870 116 905 130Z M1160 75Q1190 72 1206 64Q1255 37 1291 69L1365 75Z');
  shape('#98c1b5', 'M0 245L540 158L650 187L784 118L900 192L966 161L1110 231L1320 93L1440 157L1600 67V420H0Z');
  shape('#71a99c', 'M0 278Q510 118 760 196L868 165L1050 253L1140 218L1305 174L1490 109L1600 153V420H0Z');
  shape('#46877f', 'M0 224Q590 127 830 231Q970 277 1050 260Q1210 254 1372 167L1600 122V420H0Z');
  for (let x=1160; x<1600; x+=5) pine(x,267-(x-1160)*.32,12+random()*42,'#46877f');
  shape('#a3d4c7', 'M0 264H1600V420H0Z');
  for (let i=0; i<125; i++) {
    ctx.fillStyle = random() > .5 ? '#edf1d79c' : '#5aaca24d';
    ctx.fillRect(630+random()*880,270+random()*140,8+random()*90,1+random()*2);
  }
  shape('#306c61','M1600 195Q1450 206 1300 267L1112 292L1600 302Z');
  shape('#e7c37c','M1600 283Q1470 249 1340 293Q1230 315 1190 342L1600 420Z');
  for (const x of [1332,1378,1416,1480,1520,1550]) pine(x,299,110+random()*129,'#1b594f');
  shape('#ffe4b2','M1210 269L1268 229L1324 268V314H1210Z');
  shape('#e1a36f','M1268 229L1360 225L1401 269V306L1324 314V268Z');
  shape('#af4932','M1197 273L1267 212L1368 210L1418 266L1320 275L1267 231L1212 276Z');
  shape('#ee8155','M1267 212L1368 210L1418 266L1320 275Z');
  shape('#254b46','M1256 279H1276V314H1256Z M1232 279H1246V293H1232Z M1287 279H1301V293H1287Z M1342 279H1357V295H1342Z M1374 277H1387V293H1374Z');
  shape('#367c61','M1600 273Q1420 329 1265 317Q1070 310 947 420H1600Z');
  shape('#ffda94','M1256 314Q1120 344 1270 377L1300 420H1385Q1337 370 1238 349Q1194 339 1276 314Z');
  shape('#154c44','M0 263Q520 216 851 333L1139 420H0Z M1311 420Q1460 329 1600 293V420Z');
  for (let x=590; x<960; x+=13) pine(x,300+(x-590)*.23,24+random()*(990-x)*.41,'#154c44');
  for (let x=1390; x<1650; x+=21) pine(x,440-(x-1390)*.16,95+random()*177,'#103d38');
  for (const [x,y] of [[912,80],[965,56],[985,102]]) {
    ctx.strokeStyle = '#245b54';
    ctx.lineWidth = 3;
    ctx.stroke(new Path2D('M'+x+' '+y+'q12 -2 17 9q6 -13 19 -12'));
  }
  const pixels = ctx.getImageData(0,0,1600,420);
  for (let i=0; i<pixels.data.length; i+=4) {
    const grain = (random()-.5)*16;
    for (let c=0; c<3; c++) pixels.data[i+c] += grain;
  }
  ctx.putImageData(pixels,0,0);
}
