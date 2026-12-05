export const taskListRoutes = `import { Router } from 'express';
import { databasePath, withDatabase } from './sqlite.js';

const titleOf = (value: unknown) => typeof value === 'string' && value.trim().length <= 120 ? value.trim() : '';
const taskId = (value: string) => /^[1-9]\\d*$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : undefined;
type TaskRow = { id: number; title: string; completed: number };
const asTask = (row: TaskRow) => ({ ...row, completed: Boolean(row.completed) });

export function taskRouter(file = databasePath) {
  const router = Router();
  router.get('/', (_request, response) => {
    const tasks = withDatabase(file, true, database =>
      database.prepare('SELECT id, title, completed FROM tasks ORDER BY id DESC').all() as TaskRow[]);
    response.json(tasks.map(asTask));
  });
  router.post('/', (request, response) => {
    const title = titleOf(request.body?.title);
    if (!title) { response.status(400).json({ error: 'Enter a title between 1 and 120 characters.' }); return; }
    const task = withDatabase(file, false, database => database.prepare(
      'INSERT INTO tasks (title) VALUES (?) RETURNING id, title, completed').get(title) as TaskRow);
    response.status(201).json(asTask(task));
  });
  router.patch('/:id', (request, response) => {
    const id = taskId(request.params.id);
    const raw = request.body;
    const title = raw?.title === undefined ? null : titleOf(raw.title);
    const completed = raw?.completed;
    if (!id || title === '' || completed !== undefined && typeof completed !== 'boolean' || title === null && completed === undefined) {
      response.status(400).json({ error: 'Enter a valid task ID and a title or completion state.' }); return;
    }
    const task = withDatabase(file, false, database => database.prepare(
      'UPDATE tasks SET title=COALESCE(?, title), completed=COALESCE(?, completed) WHERE id=? RETURNING id, title, completed'
    ).get(title, completed === undefined ? null : Number(completed), id) as TaskRow | undefined);
    if (!task) { response.status(404).json({ error: 'Task not found.' }); return; }
    response.json(asTask(task));
  });
  router.delete('/:id', (request, response) => {
    const id = taskId(request.params.id);
    if (!id) { response.status(400).json({ error: 'Enter a valid task ID.' }); return; }
    const result = withDatabase(file, false, database => database.prepare('DELETE FROM tasks WHERE id=?').run(id));
    if (!result.changes) { response.status(404).json({ error: 'Task not found.' }); return; }
    response.status(204).end();
  });
  return router;
}
`;

export const taskListApiTest = `import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import express from 'express';
import { initializeDatabase } from '../dist/sqlite.js';
import { taskRouter } from '../dist/tasks.js';

test('validates and persists tasks through the HTTP API', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'task-list-test-'));
  const file = join(directory, 'test.sqlite');
  initializeDatabase(file);
  const app = express();
  app.use(express.json(), taskRouter(file));
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const request = (route = '/', method = 'GET', body) => fetch('http://127.0.0.1:' + server.address().port + route, {
    method, signal: AbortSignal.timeout(5000), ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  });
  assert.equal((await request('/', 'POST', { title: '  ' })).status, 400);
  const created = await request('/', 'POST', { title: 'A task' });
  assert.equal(created.status, 201);
  const task = await created.json();
  assert.deepEqual(await (await request()).json(), [task]);
  const path = '/' + task.id;
  assert.equal((await request(path, 'PATCH', { completed: 'yes' })).status, 400);
  const updated = { ...task, title: 'Updated task', completed: true };
  assert.deepEqual(await (await request(path, 'PATCH', { title: updated.title, completed: true })).json(), updated);
  assert.deepEqual(await (await request()).json(), [updated]);
  assert.equal((await request(path, 'DELETE')).status, 204);
  assert.equal((await request(path, 'DELETE')).status, 404);
  assert.deepEqual(await (await request()).json(), []);
});
`;

export function taskListFrontend(name) {
  return {
    'frontend/src/App.vue': `<script setup lang="ts">
import { nextTick, onMounted, ref } from 'vue';

type Task = { id: number; title: string; completed: boolean };
const tasks = ref<Task[]>([]);
const title = ref('');
const editTitle = ref('');
const editing = ref<number>();
const busy = ref(true);
const error = ref('');

async function request<T>(path: string, method = 'GET', body?: object): Promise<T> {
  const response = await fetch('/api/tasks' + path, {
    method, signal: AbortSignal.timeout(5000), ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error('Task request failed');
  return (response.status === 204 ? undefined : await response.json()) as T;
}

async function run(action: () => Promise<void>) {
  busy.value = true;
  error.value = '';
  try { await action(); }
  catch { error.value = 'Could not update the task list. Check that the API is running and try again.'; }
  finally { busy.value = false; }
}

const refresh = () => run(async () => { tasks.value = await request<Task[]>(''); });
onMounted(refresh);

async function add() {
  if (busy.value || !title.value.trim()) return;
  await run(async () => {
    const task = await request<Task>('', 'POST', { title: title.value.trim() });
    tasks.value.unshift(task);
    title.value = '';
  });
}

async function update(task: Task, fields: Partial<Pick<Task, 'title' | 'completed'>>) {
  if (busy.value) return;
  await run(async () => {
    const updated = await request<Task>('/' + task.id, 'PATCH', fields);
    tasks.value = tasks.value.map(item => item.id === task.id ? updated : item);
    editing.value = undefined;
  });
}

async function edit(task: Task) {
  editing.value = task.id;
  editTitle.value = task.title;
  await nextTick();
  document.getElementById('edit-' + task.id)?.focus();
}

function toggle(task: Task, event: Event) {
  (event.currentTarget as HTMLInputElement).checked = task.completed;
  void update(task, { completed: !task.completed });
}

async function remove(task: Task) {
  if (busy.value) return;
  await run(async () => {
    await request('/' + task.id, 'DELETE');
    tasks.value = tasks.value.filter(item => item.id !== task.id);
  });
}
</script>

<template>
  <main>
    <header><h1>Task list</h1><p>${name}</p></header>
    <form class="entry" @submit.prevent="add">
      <label for="task-title">New task</label>
      <div class="controls"><input id="task-title" v-model="title" maxlength="120" required>
        <button class="primary" :disabled="busy || !title.trim()">Add task</button></div>
    </form>
    <p v-if="error" role="alert">{{ error }} <button type="button" :disabled="busy" @click="refresh">Reload tasks</button></p>
    <p v-if="!tasks.length" class="empty" role="status">{{ busy ? 'Loading tasks…' : 'No tasks yet.' }}</p>
    <ul v-else aria-label="Tasks" :aria-busy="busy">
      <li v-for="task in tasks" :key="task.id">
        <form v-if="editing === task.id" class="entry" @submit.prevent="update(task, { title: editTitle.trim() })">
          <label :for="'edit-' + task.id">Edit task</label>
          <div class="controls"><input :id="'edit-' + task.id" v-model="editTitle" maxlength="120" required>
            <button class="primary" :disabled="busy || !editTitle.trim()">Save</button>
            <button type="button" @click="editing = undefined">Cancel</button></div>
        </form>
        <div v-else class="task">
          <label :class="{ completed: task.completed }">
            <input type="checkbox" :checked="task.completed" :disabled="busy"
              @change="toggle(task, $event)">
            <span>{{ task.title }}</span>
          </label>
          <div class="actions">
            <button type="button" :disabled="busy" :aria-label="'Edit ' + task.title" @click="edit(task)">Edit</button>
            <button type="button" :disabled="busy" :aria-label="'Delete ' + task.title" @click="remove(task)">Delete</button>
          </div>
        </div>
      </li>
    </ul>
  </main>
</template>
`,
    'frontend/src/App.test.ts': `import { expect, test } from 'vitest';
import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import App from './App.vue';

test('makes task entry available with an accessible label', async () => {
  const html = await renderToString(createSSRApp(App));
  expect(html).toContain('<h1>Task list</h1>');
  expect(html).toContain('<label for="task-title">New task</label>');
});
`,
    'frontend/src/style.css': `:root { font-family: system-ui, sans-serif; color: #1d2d26; background: #f4f6f1; }
* { box-sizing: border-box; }
body { margin: 0; }
main { width: min(100% - 32px, 44rem); margin: clamp(32px, 8vw, 88px) auto; }
header { padding-bottom: 22px; border-bottom: 1px solid #bcc8be; }
h1 { font-size: clamp(2.3rem, 7vw, 3.5rem); letter-spacing: -.035em; margin: 0; }
header p { color: #495d51; margin: 4px 0 0; overflow-wrap: anywhere; }
.entry { display: grid; gap: 8px; }
main > .entry { margin: 24px 0 20px; }
.entry label { font-weight: 650; }
.controls, .task, .actions { display: flex; gap: 8px; align-items: center; }
input, button { font: inherit; }
input:not([type=checkbox]) { min-width: 0; flex: 1; padding: 10px; border: 1px solid #8f9f92; border-radius: 6px; background: #fff; }
button { min-height: 40px; padding: 9px 12px; border: 1px solid #8f9f92; border-radius: 6px; background: #fff; color: inherit; white-space: nowrap; }
button:enabled { cursor: pointer; }
.primary { background: #245540; color: #fff; border-color: #245540; }
button:enabled:hover { filter: brightness(.93); }
button:disabled { opacity: .65; }
:focus-visible { outline: 2px solid #245540; outline-offset: 3px; }
ul { list-style: none; margin: 0; padding: 0; border-top: 1px solid #bcc8be; }
li { padding: 12px 0; border-bottom: 1px solid #bcc8be; }
.task { justify-content: space-between; }
.task label { display: flex; align-items: flex-start; gap: 8px; overflow-wrap: anywhere; }
input[type=checkbox] { width: 18px; height: 18px; flex: none; margin: 2px 0 0; accent-color: #245540; }
.completed span { text-decoration: line-through; color: #495d51; }
.empty { color: #495d51; }
[role=alert] { color: #8b332a; }
@media (max-width: 360px) { .task, .controls { flex-wrap: wrap; } .actions { margin-left: 26px; } }
`
  };
}
