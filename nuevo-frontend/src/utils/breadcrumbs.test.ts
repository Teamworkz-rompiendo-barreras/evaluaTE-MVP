import test from 'node:test';
import assert from 'node:assert/strict';
import { scrubBreadcrumbMessage } from './breadcrumbs.ts';

test('el rastro de clics no lleva textos de la persona', () => {
  assert.equal(
    scrubBreadcrumbMessage('div.card > button.btn[aria-label="Quitar cv-ana-perez.pdf"][type="button"]'),
    'div.card > button.btn[type="button"]',
  );
  assert.equal(scrubBreadcrumbMessage('input#firstName[name="firstName"][title="Ana"]'), 'input#firstName');
  assert.equal(scrubBreadcrumbMessage('main > h1'), 'main > h1');
});
