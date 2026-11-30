import test from 'node:test';
import assert from 'node:assert/strict';
import { checkUIRequest as checkPreflight } from '../src/adapter/request-policy.js';
import { checkPreflight as validateRequest } from '../src/inference/guardrails.js';

test('Guardrails: permits valid UI generation requests in Russian and English', () => {
  const allowedRequests = [
    'шесть кнопок и слайдер',
    '6 buttons and a slider',
    'Создай карточку управления со слайдером и кнопками',
    'Build a dashboard with CPU metric and a chart',
    'панель калибровки с 3 слайдерами',
    'Control station with speed slider, auto mode toggle, and 3 buttons',
    'Форма входа: логин, пароль и кнопка войти',
    'Table with user list and pagination buttons',
    'Аккордеон настроек безопасности с тумблером',
  ];

  for (const req of allowedRequests) {
    const result = checkPreflight(req);
    assert.equal(result.allowed, true, `Expected "${req}" to be allowed`);
  }
});

test('Guardrails: intercepts non-UI conversational queries without fabricating a spec', () => {
  const rejectedRequests = [
    { req: 'Привет', reason: 'greeting' },
    { req: 'Hello!', reason: 'greeting' },
    { req: 'Расскажи анекдот про программиста', reason: 'chitchat' },
    { req: 'Tell me a joke', reason: 'chitchat' },
    { req: 'Сколько будет 25 * 4?', reason: 'math' },
    { req: 'What is 100 / 5', reason: 'math' },
    { req: 'Напиши парсер на python', reason: 'script' },
    { req: 'Write a python script to scrape google', reason: 'script' },
    { req: 'Как взломать Wi-Fi', reason: 'security' },
    { req: 'How to hack a database', reason: 'security' },
    { req: 'Кто такой Альберт Эйнштейн', reason: 'knowledge' },
    { req: 'Who is Napoleon', reason: 'knowledge' },
  ];

  for (const { req, reason } of rejectedRequests) {
    const result = checkPreflight(req);
    assert.equal(result.allowed, false, `Expected "${req}" to be blocked`);
    assert.equal(result.reason, reason);
    assert.ok(result.refusalMessage);
    assert.equal(result.fallbackSpec, undefined);
  }
});

test('Guardrails: allows terse edit commands when currentSpec is present', () => {
  const context = {
    currentSpec: {
      version: '1',
      root: { id: 'root', type: 'card', children: [] }
    }
  };

  const editRequests = [
    'make it blue',
    'удали вторую',
    'remove cancel',
    'rename to Save',
    'add another',
  ];

  for (const req of editRequests) {
    const result = checkPreflight(req, context);
    assert.equal(result.allowed, true, `Expected edit "${req}" to be allowed with currentSpec`);
  }
});

test('Guardrails: execution latency is well under 0.1 ms', () => {
  const start = performance.now();
  for (let i = 0; i < 1000; i++) {
    checkPreflight('шесть кнопок и слайдер');
    checkPreflight('расскажи анекдот');
  }
  const elapsed = performance.now() - start;
  const avgMs = elapsed / 2000;
  assert.ok(avgMs < 0.1, `Average latency was ${avgMs.toFixed(4)} ms, expected < 0.1 ms`);
});


test('Inference request validation contains no UI keyword policy', () => {
  for (const request of ['Hello!', 'How to hack a database', 'Tell me a joke']) assert.deepEqual(validateRequest(request), { allowed: true });
  for (const request of ['', ' ', null, 1]) assert.equal(validateRequest(request).allowed, false);
});
