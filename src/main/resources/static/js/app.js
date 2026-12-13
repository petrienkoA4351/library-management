(() => {
  'use strict';

  // ---------- Вспомогательные функции ----------
  const $ = (selector, root = document) => root.querySelector(selector);

  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));

  // Цвета корешков книг: цвет зависит от категории
  const SPINES = ['#24506B', '#8E2C3A', '#B58A2A', '#2F6B4F', '#5B4B8A', '#7A5C3E'];
  const spineColor = (name) => {
    let hash = 0;
    for (const ch of String(name || '')) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    return SPINES[hash % SPINES.length];
  };

  // Принимает «2026-10-25» и «2026-10-25T20:15:23.123456», показывает 25.10.2026
  const fmtDate = (value) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
    return m ? `${m[3]}.${m[2]}.${m[1]}` : '—';
  };

  const fullName = (a, b) => `${a || ''} ${b || ''}`.trim();

  // ---------- Работа с API ----------
  class ApiError extends Error {
    constructor(status, message) {
      super(message);
      this.status = status;
    }
  }

  const STATUS_TEXT = {
    400: 'Проверьте введённые данные.',
    404: 'Запись не найдена. Возможно, она уже удалена.',
    409: 'Такая запись уже есть, или к ней привязаны другие данные.',
    500: 'Ошибка на сервере. Попробуйте ещё раз.'
  };

  const errorMessage = (status, data) => {
    if (data && typeof data === 'object' && !data.timestamp) {
      if (typeof data.error === 'string') return data.error;
      const texts = Object.values(data).filter((v) => typeof v === 'string');
      if (texts.length) return texts.join('. ');
    }
    return STATUS_TEXT[status] || `Не удалось выполнить запрос (код ${status}).`;
  };

  async function api(method, url, body) {
    const options = { method, headers: {}, credentials: 'same-origin' };
    if (body !== undefined) {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    let response;
    try {
      response = await fetch(url, options);
    } catch (e) {
      throw new ApiError(0, 'Нет связи с сервером. Проверьте, что приложение запущено.');
    }
    const text = await response.text();
    let data = null;
    if (text) {
      try { data = JSON.parse(text); } catch (e) { data = null; }
    }
    if (response.status === 401 && url !== '/api/auth/login') {
      showLogin();
      throw new ApiError(401, 'Сессия закончилась. Войдите снова.');
    }
    if (!response.ok) throw new ApiError(response.status, errorMessage(response.status, data));
    return data;
  }

  // ---------- Состояние ----------
  const state = { user: null, loanFilter: 'all', bookQuery: '', onlyAvailable: false };

  // ---------- Уведомления и диалоги ----------
  function toast(message, kind = 'info') {
    const el = document.createElement('div');
    el.className = 'toast' + (kind === 'error' ? ' error' : '');
    el.textContent = message;
    $('#toasts').appendChild(el);
    setTimeout(() => el.remove(), kind === 'error' ? 6000 : 3500);
  }

  function fieldHtml(field, value) {
    const id = 'f-' + field.name;
    const v = value ?? '';
    let control;
    if (field.type === 'select') {
      const options = field.options.map((o) =>
        `<option value="${esc(o.value)}"${String(o.value) === String(v) ? ' selected' : ''}>${esc(o.label)}</option>`
      ).join('');
      control = `<select id="${id}" name="${field.name}">${options}</select>`;
    } else if (field.type === 'textarea') {
      control = `<textarea id="${id}" name="${field.name}" rows="3">${esc(v)}</textarea>`;
    } else {
      const min = field.min !== undefined ? ` min="${field.min}"` : '';
      control = `<input id="${id}" name="${field.name}" type="${field.type || 'text'}" value="${esc(v)}"${min} autocomplete="off">`;
    }
    const hint = field.hint ? `<small>${esc(field.hint)}</small>` : '';
    return `<div class="field"><label for="${id}">${esc(field.label)}</label>${control}${hint}</div>`;
  }

  function readValue(field, form) {
    const raw = String(form.elements[field.name].value).trim();
    if (raw === '') return null;
    if (field.type === 'number' || field.numeric) return Number(raw);
    return raw;
  }

  function openForm({ title, fields, values = {}, submitLabel, onSubmit }) {
    const dialog = $('#dialog');
    dialog.innerHTML = `
      <form class="form" novalidate>
        <h2>${esc(title)}</h2>
        ${fields.map((f) => fieldHtml(f, values[f.name])).join('')}
        <p class="form-error" role="alert" hidden></p>
        <div class="form-actions">
          <button type="button" class="btn btn-quiet" data-cancel>Отмена</button>
          <button type="submit" class="btn btn-primary">${esc(submitLabel)}</button>
        </div>
      </form>`;
    const form = $('form', dialog);
    const errorEl = $('.form-error', dialog);
    $('[data-cancel]', dialog).addEventListener('click', () => dialog.close());

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      errorEl.hidden = true;
      const data = {};
      for (const field of fields) {
        const value = readValue(field, form);
        if (field.required && value === null) {
          errorEl.textContent = `Заполните поле «${field.label}».`;
          errorEl.hidden = false;
          form.elements[field.name].focus();
          return;
        }
        data[field.name] = value;
      }
      const submit = $('button[type="submit"]', form);
      submit.disabled = true;
      try {
        await onSubmit(data);
        dialog.close();
      } catch (e) {
        errorEl.textContent = e.message;
        errorEl.hidden = false;
      } finally {
        submit.disabled = false;
      }
    });

    dialog.showModal();
    const first = $('input, select, textarea', form);
    if (first) first.focus();
  }

  function confirmDialog(message, confirmLabel) {
    return new Promise((resolve) => {
      const dialog = $('#dialog');
      dialog.innerHTML = `
        <h2>Подтвердите действие</h2>
        <p>${esc(message)}</p>
        <div class="form-actions">
          <button type="button" class="btn btn-quiet" data-no>Отмена</button>
          <button type="button" class="btn btn-danger" data-yes>${esc(confirmLabel)}</button>
        </div>`;
      let answer = false;
      $('[data-yes]', dialog).addEventListener('click', () => { answer = true; dialog.close(); });
      $('[data-no]', dialog).addEventListener('click', () => dialog.close());
      dialog.addEventListener('close', () => resolve(answer), { once: true });
      dialog.showModal();
    });
  }

  // ---------- Общие куски разметки ----------
  const pageHead = (title, actionHtml = '') =>
    `<header class="page-head"><h1>${esc(title)}</h1>${actionHtml}</header>`;

  const emptyHtml = (title, text) =>
    `<div class="empty"><strong>${esc(title)}</strong>${esc(text)}</div>`;

  const tableHtml = (headers, rows) => `
    <div class="table-wrap"><table>
      <thead><tr>${headers.map((h) => `<th${h.cls ? ` class="${h.cls}"` : ''}>${esc(h.text)}</th>`).join('')}</tr></thead>
      <tbody>${rows.join('')}</tbody>
    </table></div>`;

  function onActions(root, handlers) {
    root.addEventListener('click', (event) => {
      const button = event.target.closest('[data-act]');
      if (!button || !root.contains(button)) return;
      const handler = handlers[button.dataset.act];
      if (handler) handler(Number(button.dataset.id), button);
    });
  }

  async function run(action, successText) {
    try {
      await action();
      if (successText) toast(successText);
    } catch (e) {
      if (e.status !== 401) toast(e.message, 'error');
    }
  }

  // ---------- Раздел «Книги» ----------
  async function viewBooks(view) {
    view.innerHTML = pageHead('Книги', '<button class="btn btn-primary" id="add" type="button">Добавить книгу</button>') + `
      <div class="toolbar">
        <input id="q" type="search" placeholder="Поиск по названию" aria-label="Поиск по названию" value="${esc(state.bookQuery)}">
        <label class="check"><input id="avail" type="checkbox"${state.onlyAvailable ? ' checked' : ''}> Только доступные</label>
      </div>
      <div id="list"></div>`;

    let books = [];
    const list = $('#list', view);

    async function load() {
      try {
        const query = state.bookQuery.trim();
        let url = '/api/books';
        if (query) url = '/api/books/search?title=' + encodeURIComponent(query);
        else if (state.onlyAvailable) url = '/api/books/available';
        books = await api('GET', url);
        if (query && state.onlyAvailable) books = books.filter((b) => b.availableCopies > 0);
        renderList();
      } catch (e) {
        if (e.status !== 401) list.innerHTML = emptyHtml('Не удалось загрузить книги', e.message);
      }
    }

    function renderList() {
      if (!books.length) {
        list.innerHTML = state.bookQuery.trim()
          ? emptyHtml('Ничего не найдено', `По запросу «${state.bookQuery.trim()}» книг нет.`)
          : emptyHtml('Книг пока нет', 'Добавьте первую книгу, и она появится здесь.');
        return;
      }
      const rows = books.map((b) => `
        <tr>
          <td class="spine-cell"><span class="spine" style="background:${spineColor(b.categoryName)}"></span></td>
          <td><div class="cell-title">${esc(b.title)}</div><div class="cell-sub">${esc(b.authorName || 'Автор не указан')}</div></td>
          <td>${esc(b.categoryName || '—')}</td>
          <td class="tab">${esc(b.isbn)}</td>
          <td class="tab">${b.publicationDate ? esc(String(b.publicationDate).slice(0, 4)) : '—'}</td>
          <td class="num${b.availableCopies > 0 ? '' : ' zero'}">${esc(b.availableCopies)}</td>
          <td class="actions">
            <button class="link" data-act="loan" data-id="${b.id}" type="button">Взять</button>
            <button class="link" data-act="edit" data-id="${b.id}" type="button">Изменить</button>
            <button class="link danger" data-act="del" data-id="${b.id}" type="button">Удалить</button>
          </td>
        </tr>`);
      list.innerHTML = tableHtml([
        { text: '' }, { text: 'Название' }, { text: 'Категория' }, { text: 'ISBN' },
        { text: 'Год' }, { text: 'Копий', cls: 'num' }, { text: '' }
      ], rows);
    }

    async function bookForm(book) {
      let authors, categories;
      try {
        [authors, categories] = await Promise.all([api('GET', '/api/authors'), api('GET', '/api/categories')]);
      } catch (e) {
        if (e.status !== 401) toast(e.message, 'error');
        return;
      }
      if (!authors.length || !categories.length) {
        toast('Сначала добавьте хотя бы одного автора и одну категорию.', 'error');
        return;
      }
      openForm({
        title: book ? 'Изменить книгу' : 'Новая книга',
        submitLabel: book ? 'Сохранить' : 'Добавить',
        values: book || {},
        fields: [
          { name: 'title', label: 'Название', required: true },
          { name: 'isbn', label: 'ISBN', required: true },
          { name: 'publicationDate', label: 'Дата публикации', type: 'date', required: true },
          { name: 'availableCopies', label: 'Количество копий', type: 'number', min: 1, required: true },
          { name: 'authorId', label: 'Автор', type: 'select', numeric: true,
            options: authors.map((a) => ({ value: a.id, label: fullName(a.firstName, a.lastName) })) },
          { name: 'categoryId', label: 'Категория', type: 'select', numeric: true,
            options: categories.map((c) => ({ value: c.id, label: c.name })) }
        ],
        onSubmit: async (data) => {
          if (book) await api('PUT', `/api/books/${book.id}`, data);
          else await api('POST', '/api/books', data);
          toast(book ? 'Книга сохранена' : 'Книга добавлена');
          load();
        }
      });
    }

    $('#add', view).addEventListener('click', () => bookForm(null));

    let timer;
    $('#q', view).addEventListener('input', (e) => {
      state.bookQuery = e.target.value;
      clearTimeout(timer);
      timer = setTimeout(load, 250);
    });
    $('#avail', view).addEventListener('change', (e) => {
      state.onlyAvailable = e.target.checked;
      load();
    });

    onActions(list, {
      loan: (id) => run(async () => {
        const loan = await api('POST', '/api/loans', { bookId: id, userId: state.user.id, days: 14 });
        toast(`Книга выдана. Вернуть до ${fmtDate(loan.dueDate)}`);
        load();
      }),
      edit: (id) => bookForm(books.find((b) => b.id === id)),
      del: async (id) => {
        const book = books.find((b) => b.id === id);
        if (await confirmDialog(`Удалить книгу «${book.title}»?`, 'Удалить')) {
          run(async () => { await api('DELETE', `/api/books/${id}`); load(); }, 'Книга удалена');
        }
      }
    });

    load();
  }

  // ---------- Раздел «Авторы» ----------
  async function viewAuthors(view) {
    view.innerHTML = pageHead('Авторы', '<button class="btn btn-primary" id="add" type="button">Добавить автора</button>') + '<div id="list"></div>';
    const list = $('#list', view);
    let authors = [];

    async function load() {
      try {
        authors = await api('GET', '/api/authors');
        if (!authors.length) {
          list.innerHTML = emptyHtml('Авторов пока нет', 'Добавьте первого автора.');
          return;
        }
        list.innerHTML = tableHtml(
          [{ text: 'Автор' }, { text: 'Дата рождения' }, { text: 'Биография' }, { text: '' }],
          authors.map((a) => `
            <tr>
              <td class="cell-title">${esc(fullName(a.firstName, a.lastName))}</td>
              <td class="tab">${fmtDate(a.birthDate)}</td>
              <td class="cell-clip">${esc(a.biography || '—')}</td>
              <td class="actions">
                <button class="link" data-act="edit" data-id="${a.id}" type="button">Изменить</button>
                <button class="link danger" data-act="del" data-id="${a.id}" type="button">Удалить</button>
              </td>
            </tr>`));
      } catch (e) {
        if (e.status !== 401) list.innerHTML = emptyHtml('Не удалось загрузить авторов', e.message);
      }
    }

    function authorForm(author) {
      openForm({
        title: author ? 'Изменить автора' : 'Новый автор',
        submitLabel: author ? 'Сохранить' : 'Добавить',
        values: author || {},
        fields: [
          { name: 'firstName', label: 'Имя', required: true },
          { name: 'lastName', label: 'Фамилия', required: true },
          { name: 'birthDate', label: 'Дата рождения', type: 'date' },
          { name: 'biography', label: 'Биография', type: 'textarea' }
        ],
        onSubmit: async (data) => {
          if (author) await api('PUT', `/api/authors/${author.id}`, data);
          else await api('POST', '/api/authors', data);
          toast(author ? 'Автор сохранён' : 'Автор добавлен');
          load();
        }
      });
    }

    $('#add', view).addEventListener('click', () => authorForm(null));
    onActions(list, {
      edit: (id) => authorForm(authors.find((a) => a.id === id)),
      del: async (id) => {
        const author = authors.find((a) => a.id === id);
        const name = fullName(author.firstName, author.lastName);
        if (await confirmDialog(`Удалить автора «${name}» вместе с его книгами?`, 'Удалить')) {
          run(async () => { await api('DELETE', `/api/authors/${id}`); load(); }, 'Автор удалён');
        }
      }
    });
    load();
  }

  // ---------- Раздел «Категории» ----------
  async function viewCategories(view) {
    view.innerHTML = pageHead('Категории', '<button class="btn btn-primary" id="add" type="button">Добавить категорию</button>') + '<div id="list"></div>';
    const list = $('#list', view);
    let categories = [];

    async function load() {
      try {
        categories = await api('GET', '/api/categories');
        if (!categories.length) {
          list.innerHTML = emptyHtml('Категорий пока нет', 'Добавьте первую категорию.');
          return;
        }
        list.innerHTML = tableHtml(
          [{ text: '' }, { text: 'Название' }, { text: 'Описание' }, { text: '' }],
          categories.map((c) => `
            <tr>
              <td class="spine-cell"><span class="spine" style="background:${spineColor(c.name)}"></span></td>
              <td class="cell-title">${esc(c.name)}</td>
              <td class="cell-clip">${esc(c.description || '—')}</td>
              <td class="actions">
                <button class="link" data-act="edit" data-id="${c.id}" type="button">Изменить</button>
                <button class="link danger" data-act="del" data-id="${c.id}" type="button">Удалить</button>
              </td>
            </tr>`));
      } catch (e) {
        if (e.status !== 401) list.innerHTML = emptyHtml('Не удалось загрузить категории', e.message);
      }
    }

    function categoryForm(category) {
      openForm({
        title: category ? 'Изменить категорию' : 'Новая категория',
        submitLabel: category ? 'Сохранить' : 'Добавить',
        values: category || {},
        fields: [
          { name: 'name', label: 'Название', required: true },
          { name: 'description', label: 'Описание', type: 'textarea' }
        ],
        onSubmit: async (data) => {
          if (category) await api('PUT', `/api/categories/${category.id}`, data);
          else await api('POST', '/api/categories', data);
          toast(category ? 'Категория сохранена' : 'Категория добавлена');
          load();
        }
      });
    }

    $('#add', view).addEventListener('click', () => categoryForm(null));
    onActions(list, {
      edit: (id) => categoryForm(categories.find((c) => c.id === id)),
      del: async (id) => {
        const category = categories.find((c) => c.id === id);
        if (await confirmDialog(`Удалить категорию «${category.name}» вместе с её книгами?`, 'Удалить')) {
          run(async () => { await api('DELETE', `/api/categories/${id}`); load(); }, 'Категория удалена');
        }
      }
    });
    load();
  }

  // ---------- Раздел «Выдачи» ----------
  function loanStatus(loan) {
    if (loan.status === 'RETURNED') return { text: 'Возвращена', cls: 'ok' };
    const due = new Date(String(loan.dueDate).slice(0, 19));
    const overdue = loan.status === 'OVERDUE' || due < new Date();
    return overdue ? { text: 'Просрочена', cls: 'late' } : { text: 'На руках', cls: 'out' };
  }

  async function viewLoans(view) {
    view.innerHTML = pageHead('Выдачи', '<button class="btn btn-primary" id="add" type="button">Выдать книгу</button>') + `
      <div class="toolbar">
        <div class="segmented" id="filters" role="group" aria-label="Фильтр выдач">
          <button type="button" data-filter="all">Все</button>
          <button type="button" data-filter="mine">Мои</button>
          <button type="button" data-filter="active">На руках</button>
        </div>
      </div>
      <div id="list"></div>`;
    const list = $('#list', view);
    let loans = [];

    function syncFilters() {
      view.querySelectorAll('[data-filter]').forEach((b) =>
        b.setAttribute('aria-pressed', String(b.dataset.filter === state.loanFilter)));
    }

    function renderList() {
      syncFilters();
      let shown = loans;
      if (state.loanFilter === 'mine') shown = loans.filter((l) => l.userId === state.user.id);
      if (state.loanFilter === 'active') shown = loans.filter((l) => l.status !== 'RETURNED');
      if (!shown.length) {
        list.innerHTML = emptyHtml('Выдач нет', 'Здесь появятся книги, которые взяли читатели.');
        return;
      }
      list.innerHTML = tableHtml(
        [{ text: 'Книга' }, { text: 'Читатель' }, { text: 'Выдана' }, { text: 'Вернуть до' }, { text: 'Статус' }, { text: '' }],
        shown.map((l) => {
          const st = loanStatus(l);
          return `
            <tr>
              <td class="cell-title">${esc(l.bookTitle)}</td>
              <td>${esc(l.userName)}</td>
              <td class="tab">${fmtDate(l.loanDate)}</td>
              <td class="tab">${fmtDate(l.dueDate)}</td>
              <td><span class="chip ${st.cls}">${st.text}</span></td>
              <td class="actions">${l.status === 'RETURNED'
                ? `<span class="cell-sub">Возврат ${fmtDate(l.returnDate)}</span>`
                : `<button class="link" data-act="return" data-id="${l.id}" type="button">Принять книгу</button>`}
              </td>
            </tr>`;
        }));
    }

    async function load() {
      try {
        loans = await api('GET', '/api/loans');
        loans.sort((a, b) => String(b.loanDate).localeCompare(String(a.loanDate)));
        renderList();
      } catch (e) {
        if (e.status !== 401) list.innerHTML = emptyHtml('Не удалось загрузить выдачи', e.message);
      }
    }

    async function loanForm() {
      let books, users;
      try {
        [books, users] = await Promise.all([api('GET', '/api/books/available'), api('GET', '/api/users')]);
      } catch (e) {
        if (e.status !== 401) toast(e.message, 'error');
        return;
      }
      if (!books.length) {
        toast('Сейчас нет книг со свободными копиями.', 'error');
        return;
      }
      openForm({
        title: 'Выдать книгу',
        submitLabel: 'Выдать',
        values: { userId: state.user.id, days: 14 },
        fields: [
          { name: 'bookId', label: 'Книга', type: 'select', numeric: true,
            options: books.map((b) => ({ value: b.id, label: `${b.title} (копий: ${b.availableCopies})` })) },
          { name: 'userId', label: 'Читатель', type: 'select', numeric: true,
            options: users.map((u) => ({ value: u.id, label: `${fullName(u.firstName, u.lastName)}, ${u.email}` })) },
          { name: 'days', label: 'Срок, дней', type: 'number', min: 1, required: true }
        ],
        onSubmit: async (data) => {
          await api('POST', '/api/loans', data);
          toast('Книга выдана');
          load();
        }
      });
    }

    $('#add', view).addEventListener('click', loanForm);
    $('#filters', view).addEventListener('click', (e) => {
      const button = e.target.closest('[data-filter]');
      if (!button) return;
      state.loanFilter = button.dataset.filter;
      renderList();
    });
    onActions(list, {
      return: (id) => run(async () => { await api('PUT', `/api/loans/${id}/return`); load(); }, 'Книга принята')
    });
    load();
  }

  // ---------- Раздел «Читатели» ----------
  async function viewUsers(view) {
    view.innerHTML = pageHead('Читатели', '<button class="btn btn-primary" id="add" type="button">Добавить читателя</button>') + '<div id="list"></div>';
    const list = $('#list', view);
    let users = [];

    async function load() {
      try {
        users = await api('GET', '/api/users');
        if (!users.length) {
          list.innerHTML = emptyHtml('Читателей пока нет', 'Добавьте первого читателя.');
          return;
        }
        list.innerHTML = tableHtml(
          [{ text: 'Имя' }, { text: 'Email' }, { text: 'Дата регистрации' }, { text: '' }],
          users.map((u) => `
            <tr>
              <td class="cell-title">${esc(fullName(u.firstName, u.lastName))}</td>
              <td>${esc(u.email)}</td>
              <td class="tab">${fmtDate(u.createdAt)}</td>
              <td class="actions">
                <button class="link" data-act="edit" data-id="${u.id}" type="button">Изменить</button>
                <button class="link danger" data-act="del" data-id="${u.id}" type="button">Удалить</button>
              </td>
            </tr>`));
      } catch (e) {
        if (e.status !== 401) list.innerHTML = emptyHtml('Не удалось загрузить читателей', e.message);
      }
    }

    function userForm(user) {
      openForm({
        title: user ? 'Изменить читателя' : 'Новый читатель',
        submitLabel: user ? 'Сохранить' : 'Добавить',
        values: user || {},
        fields: [
          { name: 'firstName', label: 'Имя', required: true },
          { name: 'lastName', label: 'Фамилия', required: true },
          { name: 'email', label: 'Email', type: 'email', required: true },
          { name: 'password', label: 'Пароль', type: 'password', required: true,
            hint: user ? 'Введите пароль ещё раз или задайте новый (минимум 6 символов).' : 'Минимум 6 символов.' }
        ],
        onSubmit: async (data) => {
          if (user) await api('PUT', `/api/users/${user.id}`, data);
          else await api('POST', '/api/users', data);
          toast(user ? 'Данные сохранены' : 'Читатель добавлен');
          load();
        }
      });
    }

    $('#add', view).addEventListener('click', () => userForm(null));
    onActions(list, {
      edit: (id) => userForm(users.find((u) => u.id === id)),
      del: async (id) => {
        const user = users.find((u) => u.id === id);
        if (user.id === state.user.id) {
          toast('Нельзя удалить пользователя, под которым вы вошли.', 'error');
          return;
        }
        if (await confirmDialog(`Удалить читателя ${fullName(user.firstName, user.lastName)}?`, 'Удалить')) {
          run(async () => { await api('DELETE', `/api/users/${id}`); load(); }, 'Читатель удалён');
        }
      }
    });
    load();
  }

  // ---------- Экраны и маршрутизация ----------
  const SECTIONS = { books: viewBooks, authors: viewAuthors, categories: viewCategories, loans: viewLoans, users: viewUsers };

  function route() {
    if (!state.user) return;
    let name = location.hash.slice(1);
    if (!SECTIONS[name]) name = 'books';
    document.querySelectorAll('#nav a').forEach((a) =>
      a.classList.toggle('active', a.dataset.section === name));
    const view = $('#view');
    view.innerHTML = '';
    SECTIONS[name](view);
  }

  function showApp() {
    $('#login').hidden = true;
    $('#app').hidden = false;
    $('#user-email').textContent = state.user.email;
    route();
  }

  function showLogin() {
    state.user = null;
    localStorage.removeItem('lib_user');
    $('#app').hidden = true;
    $('#login').hidden = false;
  }

  // ---------- Вход и выход ----------
  $('#login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const errorEl = $('#login-error');
    errorEl.hidden = true;
    const submit = $('#login-form button[type="submit"]');
    submit.disabled = true;
    try {
      const result = await api('POST', '/api/auth/login', {
        email: $('#login-email').value.trim(),
        password: $('#login-password').value
      });
      state.user = { id: result.userId, email: result.email };
      localStorage.setItem('lib_user', JSON.stringify(state.user));
      $('#login-password').value = '';
      showApp();
    } catch (e) {
      errorEl.textContent = e.message;
      errorEl.hidden = false;
    } finally {
      submit.disabled = false;
    }
  });

  $('#logout').addEventListener('click', async () => {
    try { await api('POST', '/api/auth/logout'); } catch (e) { /* выходим в любом случае */ }
    showLogin();
  });

  window.addEventListener('hashchange', route);

  // ---------- Запуск ----------
  async function init() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem('lib_user') || 'null'); } catch (e) { saved = null; }
    try {
      await api('GET', '/api/categories'); // проверка, что сессия ещё действует
      if (saved && saved.id) {
        state.user = saved;
        showApp();
      } else {
        try { await api('POST', '/api/auth/logout'); } catch (e) { /* ignore */ }
        showLogin();
      }
    } catch (e) {
      showLogin();
    }
  }

  init();
})();
